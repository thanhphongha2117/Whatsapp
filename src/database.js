// src/database.js
// Quản lý cơ sở dữ liệu SQLite — Lưu trạng thái tin nhắn chống xử lý trùng lặp

import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';
import { ensureFailedCasesTable } from './failed_cases.js';

/**
 * Khởi tạo CSDL SQLite và tạo bảng nếu chưa có.
 * @param {string} dbPath
 * @returns {Database.Database}
 */
export function initDB(dbPath) {
  const dir = path.dirname(dbPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new Database(dbPath, { timeout: 5000 });
  try {
    db.pragma('journal_mode = DELETE');
    db.pragma('busy_timeout = 5000');
  } catch {
    // ignore
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS processed_messages (
      msg_id        TEXT PRIMARY KEY,
      processed_at  TEXT DEFAULT CURRENT_TIMESTAMP,
      group_name    TEXT,
      sender        TEXT,
      msg_date      TEXT,
      msg_time      TEXT,
      waste_name    TEXT,
      weight        TEXT,
      plate_number  TEXT,
      status        TEXT DEFAULT 'done'
    );

    CREATE INDEX IF NOT EXISTS idx_processed_msg_id ON processed_messages(msg_id);

    CREATE TABLE IF NOT EXISTS pending_confirmations (
      id                  INTEGER PRIMARY KEY AUTOINCREMENT,
      msg_id              TEXT,
      telegram_msg_id     INTEGER,
      trip_date           TEXT,
      trip_time           TEXT,
      waste_name          TEXT,
      source              TEXT,
      plate_number        TEXT,
      raw_weight          TEXT,
      proposed_weight     TEXT,
      proposed_unit_note  TEXT,
      reason              TEXT,
      status              TEXT DEFAULT 'pending',
      resolved_weight     TEXT,
      created_at          TEXT DEFAULT CURRENT_TIMESTAMP,
      resolved_at         TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_pending_msg_id ON pending_confirmations(msg_id);
    CREATE INDEX IF NOT EXISTS idx_pending_status ON pending_confirmations(status);

    CREATE TABLE IF NOT EXISTS telegram_trusted_users (
      chat_id     TEXT PRIMARY KEY,
      first_name  TEXT,
      username    TEXT,
      role        TEXT DEFAULT 'user',
      created_at  TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_trusted_chat_id ON telegram_trusted_users(chat_id);

    CREATE TABLE IF NOT EXISTS bot_state (
      key         TEXT PRIMARY KEY,
      value       TEXT,
      updated_at  TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS whatsapp_alert_queue (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      alert_key     TEXT,
      recipient     TEXT,
      message       TEXT NOT NULL,
      status        TEXT DEFAULT 'pending',
      error_detail  TEXT,
      created_at    TEXT DEFAULT CURRENT_TIMESTAMP,
      sent_at       TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_wa_alert_status ON whatsapp_alert_queue(status);

    CREATE TABLE IF NOT EXISTS ocr_corrections (
      id                INTEGER PRIMARY KEY AUTOINCREMENT,
      msg_id            TEXT,
      sender            TEXT,
      source            TEXT,
      waste_name        TEXT,
      plate_number      TEXT,
      image_path        TEXT,
      ai_wrong_weight   TEXT NOT NULL,
      corrected_weight  TEXT NOT NULL,
      note              TEXT,
      hit_count         INTEGER DEFAULT 1,
      created_at        TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at        TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_ocr_corr_sender ON ocr_corrections(sender);
    CREATE INDEX IF NOT EXISTS idx_ocr_corr_msg ON ocr_corrections(msg_id);
  `);

  
  // Đảm bảo các cột audit mở rộng tồn tại
  try {
    const cols = db.prepare('PRAGMA table_info(processed_messages)').all().map(c => c.name);
    if (!cols.includes('image_path')) db.exec('ALTER TABLE processed_messages ADD COLUMN image_path TEXT');
    if (!cols.includes('has_image')) db.exec('ALTER TABLE processed_messages ADD COLUMN has_image INTEGER DEFAULT 0');
    if (!cols.includes('visual_row_count')) db.exec('ALTER TABLE processed_messages ADD COLUMN visual_row_count INTEGER DEFAULT 0');
    if (!cols.includes('extracted_row_count')) db.exec('ALTER TABLE processed_messages ADD COLUMN extracted_row_count INTEGER DEFAULT 0');
    if (!cols.includes('suspect')) db.exec('ALTER TABLE processed_messages ADD COLUMN suspect INTEGER DEFAULT 0');
    if (!cols.includes('suspect_reason')) db.exec('ALTER TABLE processed_messages ADD COLUMN suspect_reason TEXT');
    if (!cols.includes('verified')) db.exec('ALTER TABLE processed_messages ADD COLUMN verified INTEGER DEFAULT 0');

    const pCols = db.prepare('PRAGMA table_info(pending_confirmations)').all().map(c => c.name);
    if (!pCols.includes('chat_id')) db.exec('ALTER TABLE pending_confirmations ADD COLUMN chat_id TEXT');
    if (!pCols.includes('doc_type')) db.exec('ALTER TABLE pending_confirmations ADD COLUMN doc_type TEXT');
    if (!pCols.includes('sender')) db.exec('ALTER TABLE pending_confirmations ADD COLUMN sender TEXT');
    if (!pCols.includes('note')) db.exec('ALTER TABLE pending_confirmations ADD COLUMN note TEXT');
  } catch (err) {
    // Bỏ qua nếu bảng chưa sẵn sàng
  }

  ensureFailedCasesTable(db);

  return db;
}

/**
 * Chuẩn hóa ID tin nhắn từ WhatsApp Web:
 * VD: "false_120363404450415552@g.us_3A730524B53E84AA653A_177520225869841@lid" -> "3A730524B53E84AA653A"
 * @param {string} rawId
 * @returns {string}
 */
export function extractCleanMsgId(rawId) {
  if (!rawId) return '';
  const parts = String(rawId).split('_');
  if (parts.length >= 3) {
    return parts[2];
  }
  return String(rawId);
}

/**
 * Kiểm tra tin nhắn đã từng được xử lý hay chưa
 * @param {Database.Database} db
 * @param {string} msgId
 * @returns {boolean}
 */
export function isProcessed(db, msgId) {
  if (!db || !msgId) return false;
  const cleanId = extractCleanMsgId(msgId);

  // 1. Kiểm tra trong processed_messages
  const row1 = db
    .prepare('SELECT status FROM processed_messages WHERE msg_id = ? OR msg_id = ?')
    .get(msgId, cleanId);
  if (row1) {
    if (row1.status === 'pending_excel') {
      return false; // Chưa xong, phải retry ở phiên tiếp theo
    }
    return true;
  }

  // 2. Kiểm tra trong bảng messages (kế thừa từ hệ thống cũ)
  try {
    const row2 = db
      .prepare('SELECT status FROM messages WHERE msg_id = ? OR msg_id = ?')
      .get(msgId, cleanId);
    if (row2) {
      if (row2.status === 'pending_excel') {
        return false;
      }
      return true;
    }
  } catch {
    // Bỏ qua nếu bảng không tồn tại
  }

  return false;
}

/**
 * Kiểm tra tính hợp lệ của ngày theo lịch dương thực tế.
 * Bác 31/02, 31/04, 31/11 và 29/02 năm không nhuận.
 * @param {number} year
 * @param {number} month
 * @param {number} day
 * @returns {boolean}
 */
export function isValidCalendarDate(year, month, day) {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    return false;
  }
  if (month < 1 || month > 12 || day < 1 || day > 31 || year < 1900 || year > 2100) {
    return false;
  }
  if ([4, 6, 9, 11].includes(month) && day > 30) {
    return false;
  }
  if (month === 2) {
    const isLeap = (year % 4 === 0 && year % 100 !== 0) || (year % 400 === 0);
    const maxDays = isLeap ? 29 : 28;
    if (day > maxDays) {
      return false;
    }
  }
  return true;
}

/**
 * Chuẩn hóa chuỗi ngày bất kỳ (YYYY-MM-DD hoặc DD/MM/YYYY) sang chuẩn ISO YYYY-MM-DD
 * @param {string|Date} dateVal
 * @returns {string|null}
 */
export function normalizeDateToISO(dateVal) {
  if (!dateVal) return null;
  if (dateVal instanceof Date) {
    const y = dateVal.getFullYear();
    const m = dateVal.getMonth() + 1;
    const d = dateVal.getDate();
    return isValidCalendarDate(y, m, d)
      ? `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
      : null;
  }
  const s = String(dateVal).trim();
  if (!s) return null;

  // YYYY-MM-DD or YYYY/MM/DD
  const isoMatch = s.match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})$/);
  if (isoMatch) {
    const y = parseInt(isoMatch[1], 10);
    const m = parseInt(isoMatch[2], 10);
    const d = parseInt(isoMatch[3], 10);
    if (isValidCalendarDate(y, m, d)) {
      return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
    return null;
  }

  // DD/MM/YYYY or DD-MM-YYYY
  const dmyMatch = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})$/);
  if (dmyMatch) {
    const d = parseInt(dmyMatch[1], 10);
    const m = parseInt(dmyMatch[2], 10);
    let y = parseInt(dmyMatch[3], 10);
    if (y < 100) y += 2000;
    if (isValidCalendarDate(y, m, d)) {
      return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
    return null;
  }

  return null;
}

/**
 * Chuyển đổi có kiểm soát dữ liệu ngày lịch sử dạng DD/MM/YYYY sang YYYY-MM-DD
 * Không đổi dòng đã là ISO hợp lệ, không xóa dữ liệu.
 * @param {Database.Database} db
 * @returns {{ migratedCount: number, totalChecked: number }}
 */
export function migrateHistoricalDates(db) {
  if (!db) return { migratedCount: 0, totalChecked: 0 };
  const rows = db.prepare(`SELECT rowid, msg_id, msg_date FROM processed_messages WHERE msg_date IS NOT NULL`).all();
  let migratedCount = 0;
  const updateStmt = db.prepare(`UPDATE processed_messages SET msg_date = ? WHERE rowid = ?`);
  const migrateTransaction = db.transaction(() => {
    for (const row of rows) {
      const d = String(row.msg_date).trim();
      // Nếu đã là ISO YYYY-MM-DD hợp lệ, tuyệt đối giữ nguyên không đổi
      if (/^\d{4}-\d{2}-\d{2}$/.test(d)) {
        continue;
      }
      const iso = normalizeDateToISO(d);
      if (iso && iso !== d) {
        updateStmt.run(iso, row.rowid);
        migratedCount++;
      }
    }
  });
  migrateTransaction();
  return { migratedCount, totalChecked: rows.length };
}

/**
 * Nạp danh sách msg_id từ file Excel vào DB để chống trùng lặp dữ liệu cũ
 * Ghi msg_date dạng ISO YYYY-MM-DD
 * @param {Database.Database} db
 * @param {Array<object>} excelRows
 */
export function seedFromExcel(db, excelRows) {
  if (!db || !excelRows || excelRows.length === 0) return 0;
  const insert = db.prepare(`
    INSERT OR IGNORE INTO processed_messages (
      msg_id, sender, msg_date, msg_time, waste_name, weight, plate_number, status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'seeded_from_excel')
  `);

  let count = 0;
  const insertMany = db.transaction((rows) => {
    for (const r of rows) {
      if (r.msgId) {
        const isoDate = normalizeDateToISO(r.date) || r.date || null;
        insert.run(
          r.msgId,
          r.sender || null,
          isoDate,
          r.time || null,
          r.wasteName || null,
          String(r.weight || ''),
          r.plateNumber || null
        );
        count++;

        const clean = extractCleanMsgId(r.msgId);
        if (clean && clean !== r.msgId) {
          insert.run(
            clean,
            r.sender || null,
            isoDate,
            r.time || null,
            r.wasteName || null,
            String(r.weight || ''),
            r.plateNumber || null
          );
        }
      }
    }
  });

  insertMany(excelRows);
  return count;
}

/**
 * Đánh dấu tin nhắn đã xử lý và lưu metadata.
 * Nếu bản ghi đã tồn tại, tiến hành UPDATE và bảo toàn các trường audit (image_path, visual_row_count,...).
 * Ghi msg_date dạng ISO YYYY-MM-DD.
 * @param {Database.Database} db
 * @param {string} msgId
 * @param {object} metadata
 * @param {object} [options]
 * @returns {{ success: boolean, updated: boolean, inserted: boolean, msgId: string }}
 */
export function markProcessed(db, msgId, metadata = {}, options = {}) {
  if (!db || !msgId) return false;

  const cleanId = extractCleanMsgId(msgId);
  const isUpdateOnly = Boolean(
    options.updateOnly || options.mustExist || metadata.updateOnly || metadata.mustExist
  );

  const runTx = db.transaction(() => {
    // 1. Kiểm tra bản ghi hiện có theo msgId hoặc cleanId
    const existing = db.prepare(`
      SELECT msg_id, processed_at, group_name, sender, msg_date, msg_time, waste_name, weight, plate_number, status,
             image_path, has_image, visual_row_count, extracted_row_count, suspect, suspect_reason, verified
      FROM processed_messages
      WHERE msg_id = ? OR msg_id = ?
    `).get(msgId, cleanId);

    if (existing) {
      // Bản ghi đã tồn tại -> Thực hiện UPDATE bảo toàn dữ liệu audit
      const rawDate = metadata.msg_date || metadata.date || null;
      const isoDate = rawDate ? (normalizeDateToISO(rawDate) || rawDate) : existing.msg_date;

      const groupName = metadata.group_name || metadata.groupName || existing.group_name;
      const sender = metadata.sender || existing.sender;
      const msgTime = metadata.msg_time || metadata.time || existing.msg_time;
      const wasteName = metadata.waste_name || metadata.wasteName || existing.waste_name;
      const weight = (metadata.weight !== undefined && metadata.weight !== null) ? String(metadata.weight) : existing.weight;
      const plateNumber = metadata.plate_number || metadata.plateNumber || existing.plate_number;
      const status = metadata.status || existing.status || 'done';

      // Bảo toàn các trường audit: chỉ cập nhật nếu metadata truyền giá trị mới rõ ràng
      const imagePath = metadata.image_path !== undefined
        ? metadata.image_path
        : (metadata.imagePath !== undefined ? metadata.imagePath : existing.image_path);

      const hasImage = metadata.has_image !== undefined
        ? (metadata.has_image ? 1 : 0)
        : (metadata.hasImage !== undefined ? (metadata.hasImage ? 1 : 0) : existing.has_image);

      const visualRowCount = metadata.visual_row_count !== undefined
        ? metadata.visual_row_count
        : (metadata.visualRowCount !== undefined ? metadata.visualRowCount : existing.visual_row_count);

      const extractedRowCount = metadata.extracted_row_count !== undefined
        ? metadata.extracted_row_count
        : (metadata.extractedRowCount !== undefined ? metadata.extractedRowCount : existing.extracted_row_count);

      const suspect = metadata.suspect !== undefined
        ? (metadata.suspect ? 1 : 0)
        : existing.suspect;

      const suspectReason = metadata.suspect_reason !== undefined
        ? metadata.suspect_reason
        : (metadata.suspectReason !== undefined ? metadata.suspectReason : existing.suspect_reason);

      const verified = metadata.verified !== undefined
        ? (metadata.verified ? 1 : 0)
        : existing.verified;

      const updateStmt = db.prepare(`
        UPDATE processed_messages
        SET group_name = ?,
            sender = ?,
            msg_date = ?,
            msg_time = ?,
            waste_name = ?,
            weight = ?,
            plate_number = ?,
            status = ?,
            image_path = ?,
            has_image = ?,
            visual_row_count = ?,
            extracted_row_count = ?,
            suspect = ?,
            suspect_reason = ?,
            verified = ?
        WHERE msg_id = ?
      `);

      updateStmt.run(
        groupName,
        sender,
        isoDate,
        msgTime,
        wasteName,
        weight,
        plateNumber,
        status,
        imagePath,
        hasImage,
        visualRowCount,
        extractedRowCount,
        suspect,
        suspectReason,
        verified,
        existing.msg_id
      );

      return { success: true, updated: true, inserted: false, msgId: existing.msg_id };
    }

    // 2. Bản ghi chưa tồn tại
    if (isUpdateOnly) {
      throw new Error(`Không tìm thấy bản ghi cần UPDATE với msg_id: "${msgId}". Dừng thao tác để tránh âm thầm tạo hoặc cập nhật nhầm.`);
    }

    // Thực hiện INSERT mới
    const rawDate = metadata.msg_date || metadata.date || null;
    const isoDate = rawDate ? (normalizeDateToISO(rawDate) || rawDate) : null;

    const insertStmt = db.prepare(`
      INSERT INTO processed_messages (
        msg_id, group_name, sender, msg_date, msg_time, waste_name, weight, plate_number, status,
        image_path, has_image, visual_row_count, extracted_row_count, suspect, suspect_reason, verified
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    insertStmt.run(
      msgId,
      metadata.group_name || metadata.groupName || null,
      metadata.sender || null,
      isoDate,
      metadata.msg_time || metadata.time || null,
      metadata.waste_name || metadata.wasteName || null,
      metadata.weight !== undefined && metadata.weight !== null ? String(metadata.weight) : null,
      metadata.plate_number || metadata.plateNumber || null,
      metadata.status || 'done',
      metadata.image_path || metadata.imagePath || null,
      metadata.has_image !== undefined ? (metadata.has_image ? 1 : 0) : (metadata.hasImage ? 1 : 0),
      metadata.visual_row_count || metadata.visualRowCount || 0,
      metadata.extracted_row_count || metadata.extractedRowCount || 0,
      metadata.suspect ? 1 : 0,
      metadata.suspect_reason || metadata.suspectReason || null,
      metadata.verified ? 1 : 0
    );

    return { success: true, updated: false, inserted: true, msgId };
  });

  return runTx();
}

/**
 * Cập nhật bản ghi đã tồn tại trong processed_messages (bắt buộc bản ghi phải tồn tại).
 * Ném lỗi nếu không tìm thấy bản ghi.
 * @param {Database.Database} db
 * @param {string} msgId
 * @param {object} metadata
 * @param {object} [options]
 * @returns {{ success: boolean, updated: boolean, inserted: boolean, msgId: string }}
 */
export function updateProcessedMessage(db, msgId, metadata = {}, options = {}) {
  return markProcessed(db, msgId, metadata, { ...options, updateOnly: true });
}

/**
 * Đánh dấu tin nhắn đã bị người gửi thu hồi trên WhatsApp
 * @param {Database.Database} db
 * @param {string} msgId
 * @param {string} reason
 * @returns {boolean}
 */
export function markRevoked(db, msgId, reason = 'Tin nhắn đã bị thu hồi trên WhatsApp') {
  if (!db || !msgId) return false;
  const cleanId = extractCleanMsgId(msgId);

  const existing = db.prepare(`
    SELECT msg_id, status, weight, waste_name, sender, msg_date, msg_time
    FROM processed_messages
    WHERE msg_id = ? OR msg_id = ?
  `).get(msgId, cleanId);

  if (!existing) return false;

  const oldWeightStr = String(existing.weight || '');
  const newWeight = (oldWeightStr && !oldWeightStr.startsWith('TH'))
    ? `TH ${oldWeightStr}`
    : oldWeightStr;

  const stmt = db.prepare(`
    UPDATE processed_messages
    SET status = 'revoked',
        suspect = 1,
        suspect_reason = ?,
        weight = ?
    WHERE msg_id = ? OR msg_id = ?
  `);
  stmt.run(reason, newWeight, msgId, cleanId);
  return true;
}

/**
 * Lấy danh sách các tin nhắn bị thu hồi trong ca
 * @param {Database.Database} db
 * @param {Date} startDate
 * @param {Date} endDate
 * @returns {Array<object>}
 */
export function getRevokedMessagesInShift(db, startDate, endDate, groupName = null) {
  if (!db) return [];
  const formatIsoLike = (d) => {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${y}-${m}-${day} ${hh}:${mm}`;
  };

  const startStr = formatIsoLike(startDate);
  const endStr = formatIsoLike(endDate);

  let query = `
    SELECT msg_id, group_name, sender, msg_date, msg_time, waste_name, weight, plate_number, suspect_reason
    FROM processed_messages
    WHERE status = 'revoked' AND msg_date IS NOT NULL
  `;
  const params = [];
  if (groupName) {
    query += ` AND group_name = ?`;
    params.push(groupName);
  }

  const allRevoked = db.prepare(query).all(...params);

  return allRevoked.filter((r) => {
    const iso = normalizeDateToISO(r.msg_date);
    if (!iso) return false;
    const timeStr = r.msg_time ? String(r.msg_time).trim() : '00:00';
    const dtStr = `${iso} ${timeStr}`;
    return dtStr >= startStr && dtStr <= endStr;
  });
}

/**
 * Đếm tổng số tin nhắn đã xử lý thành công
 * @param {Database.Database} db
 * @returns {number}
 */
export function getProcessedCount(db) {
  if (!db) return 0;
  const row = db.prepare('SELECT COUNT(*) AS cnt FROM processed_messages').get();
  return row ? row.cnt : 0;
}

/**
 * Đóng kết nối DB
 * @param {Database.Database} db
 */
export function close(db) {
  if (db && db.open) {
    db.close();
  }
}

// Aliases tương thích ngược
export const openDb = initDB;
export const alreadyExists = isProcessed;
export const saveMessage = markProcessed;

/**
 * Lấy mốc thời gian của tin nhắn cuối cùng đã xử lý thành công (status = 'done')
 * và lùi 30 phút để làm mốc gối đầu (T_start) chống sót.
 * @param {Database.Database} db
 * @returns {{ tStart: Date, lastTimestamp: Date, lastDateStr: string, lastTimeStr: string } | null}
 */
export function getLastSuccessfulMessageTimestamp(db) {
  if (!db) return null;
  // Sắp xếp theo ngày giờ thực tế của tin nhắn để đảm bảo tính thời gian luôn tịnh tiến chính xác
  const rows = db.prepare(`
    SELECT msg_date, msg_time, processed_at
    FROM processed_messages
    WHERE status = 'done' AND msg_date IS NOT NULL AND msg_time IS NOT NULL
    ORDER BY msg_date DESC, msg_time DESC
    LIMIT 10
  `).all();

  if (!rows || rows.length === 0) return null;

  let maxDt = null;
  let chosenRow = null;

  for (const row of rows) {
    const iso = normalizeDateToISO(row.msg_date);
    if (!iso) continue;
    const parts = iso.split('-');
    const y = parseInt(parts[0], 10);
    const m = parseInt(parts[1], 10) - 1;
    const d = parseInt(parts[2], 10);

    const timeParts = (row.msg_time || '00:00').split(':');
    const hh = parseInt(timeParts[0], 10) || 0;
    const mm = parseInt(timeParts[1], 10) || 0;

    const dt = new Date(y, m, d, hh, mm, 0, 0);
    if (!isNaN(dt.getTime())) {
      if (!maxDt || dt.getTime() > maxDt.getTime()) {
        maxDt = dt;
        chosenRow = row;
      }
    }
  }

  if (!maxDt || !chosenRow) return null;

  // Lùi 30 phút gối đầu
  const tStart = new Date(maxDt.getTime() - 30 * 60 * 1000);
  return {
    tStart,
    lastTimestamp: maxDt,
    lastDateStr: chosenRow.msg_date,
    lastTimeStr: chosenRow.msg_time,
  };
}

/**
 * Lấy danh sách các bản ghi đang chờ ghi vào Excel (pending_excel) để tự động xả kho
 * @param {Database.Database} db
 * @returns {Array}
 */
export function getPendingExcelMessages(db) {
  if (!db) return [];
  try {
    return db.prepare(`
      SELECT msg_id, group_name, sender, msg_date, msg_time, waste_name, weight, plate_number, image_path
      FROM processed_messages
      WHERE status = 'pending_excel'
    `).all();
  } catch {
    return [];
  }
}

/**
 * Thống kê kiểm chứng và đối soát 3 tầng cho ca chạy
 * @param {Database.Database} db
 * @param {Date} startDate
 * @param {Date} endDate
 */
export function getSessionAuditStats(db, startDate, endDate, groupName = null) {
  if (!db) {
    return {
      totalMessages: 0,
      detectedImages: 0,
      downloadedImages: 0,
      extractedImages: 0,
      nonWasteImages: 0,
      extractedRows: 0,
      suspectCount: 0,
      verifiedCount: 0,
      failedImages: [],
      isScraperComplete: false,
    };
  }

  // Chuyển startDate và endDate sang định dạng so sánh YYYY-MM-DD HH:mm
  const formatIsoLike = (d) => {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${y}-${m}-${day} ${hh}:${mm}`;
  };

  const startStr = formatIsoLike(startDate);
  const endStr = formatIsoLike(endDate);

  let query = `
    SELECT msg_id, group_name, status, has_image, image_path, visual_row_count, extracted_row_count, suspect, verified, msg_date, msg_time
    FROM processed_messages
    WHERE msg_date IS NOT NULL
  `;
  const params = [];
  if (groupName) {
    query += ` AND (group_name = ? OR group_name IS NULL)`;
    params.push(groupName);
  }

  const allRows = db.prepare(query).all(...params);

  const rows = allRows.filter((r) => {
    const iso = normalizeDateToISO(r.msg_date);
    if (!iso) return false;
    const timeStr = r.msg_time ? String(r.msg_time).trim() : '00:00';
    const dtStr = `${iso} ${timeStr}`;
    return dtStr >= startStr && dtStr <= endStr;
  });

  let totalMessages = rows.length;
  let detectedImages = 0;
  let downloadedImages = 0;
  let extractedImages = 0;
  let nonWasteImages = 0;
  let extractedRows = 0;
  let suspectCount = 0;
  let verifiedCount = 0;

  for (const r of rows) {
    if (r.has_image) {
      detectedImages++;
      if (r.image_path && fs.existsSync(r.image_path)) {
        downloadedImages++;
      }
      if (r.status === 'done') {
        extractedImages++;
      } else if (r.status === 'no_waste_data') {
        nonWasteImages++;
      }
    }
    extractedRows += (r.extracted_row_count || 0);
    if (r.suspect) suspectCount++;
    if (r.verified) verifiedCount++;
  }

  return {
    totalMessages,
    detectedImages,
    downloadedImages,
    extractedImages,
    nonWasteImages,
    extractedRows,
    suspectCount,
    verifiedCount,
    isBalanced: detectedImages === downloadedImages && downloadedImages === (extractedImages + nonWasteImages),
  };
}


export function createPendingConfirmation(db, data) {
  if (!db || !data) return null;

  // Chống nhân đôi pending nếu cùng tin nhắn VÀ cùng loại chất thải / biển số đang chờ xử lý
  // (hỗ trợ phiếu nhiều dòng chất thải chung 1 msg_id không bị nuốt mất các dòng từ thứ 2 trở đi)
  if (data.msgId) {
    const clean = extractCleanMsgId(data.msgId);
    const wasteNorm = String(data.wasteName || '').trim().toLowerCase();
    const plateNorm = String(data.plateNumber || '').trim().toLowerCase();
    const existing = wasteNorm
      ? db.prepare(`
          SELECT id FROM pending_confirmations 
          WHERE (msg_id = ? OR msg_id = ?)
            AND LOWER(TRIM(COALESCE(waste_name, ''))) = ?
            AND LOWER(TRIM(COALESCE(plate_number, ''))) = ?
            AND status IN ('pending', 'waiting_input')
          ORDER BY id DESC LIMIT 1
        `).get(data.msgId, clean, wasteNorm, plateNorm)
      : db.prepare(`
          SELECT id FROM pending_confirmations 
          WHERE (msg_id = ? OR msg_id = ?) AND status IN ('pending', 'waiting_input')
          ORDER BY id DESC LIMIT 1
        `).get(data.msgId, clean);
    if (existing) {
      return existing.id;
    }
  }

  const stmt = db.prepare(`
    INSERT INTO pending_confirmations (
      msg_id, trip_date, trip_time, waste_name, source, plate_number,
      raw_weight, proposed_weight, proposed_unit_note, reason, status,
      chat_id, doc_type, sender, note
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)
  `);
  const res = stmt.run(
    data.msgId || '',
    data.date || data.tripDate || '',
    data.time || data.tripTime || '',
    data.wasteName || '',
    data.source || '',
    data.plateNumber || '',
    String(data.rawWeight != null ? data.rawWeight : (data.weight != null ? data.weight : '')),
    String(data.proposedWeight != null ? data.proposedWeight : ''),
    data.proposedUnitNote || '',
    data.reason || '',
    data.chatId ? String(data.chatId) : null,
    data.docType || null,
    data.sender || null,
    data.note || null
  );
  return res.lastInsertRowid;
}

export function updatePendingTelegramMsgId(db, id, telegramMsgId) {
  db.prepare('UPDATE pending_confirmations SET telegram_msg_id = ? WHERE id = ?').run(telegramMsgId, id);
}

export function getPendingConfirmation(db, id) {
  return db.prepare('SELECT * FROM pending_confirmations WHERE id = ?').get(id);
}

export function getPendingByMsgId(db, msgId) {
  return db.prepare('SELECT * FROM pending_confirmations WHERE msg_id = ? ORDER BY id DESC LIMIT 1').get(msgId);
}

export function getWaitingInputConfirmation(db, chatId = null) {
  if (!db) return null;
  if (chatId) {
    return db.prepare("SELECT * FROM pending_confirmations WHERE status = 'waiting_input' AND chat_id = ? ORDER BY id DESC LIMIT 1").get(String(chatId));
  }
  return db.prepare("SELECT * FROM pending_confirmations WHERE status = 'waiting_input' ORDER BY id DESC LIMIT 1").get();
}

export function setPendingWaitingInput(db, id, chatId = null) {
  if (chatId) {
    db.prepare("UPDATE pending_confirmations SET status = 'waiting_input', chat_id = ? WHERE id = ?").run(String(chatId), id);
  } else {
    db.prepare("UPDATE pending_confirmations SET status = 'waiting_input' WHERE id = ?").run(id);
  }
}

export function resolvePendingConfirmation(db, id, { status, resolvedWeight }) {
  db.prepare(`
    UPDATE pending_confirmations 
    SET status = ?, resolved_weight = ?, resolved_at = CURRENT_TIMESTAMP 
    WHERE id = ?
  `).run(status, String(resolvedWeight || ''), id);
}

/**
 * Kiểm tra xem chat_id có nằm trong danh sách người dùng tin cậy không
 * @param {Database.Database} db
 * @param {string|number} chatId
 * @returns {boolean}
 */
export function isTrustedUser(db, chatId) {
  if (!chatId) return false;
  const row = db.prepare('SELECT chat_id FROM telegram_trusted_users WHERE chat_id = ?').get(String(chatId));
  return Boolean(row);
}

/**
 * Thêm người dùng vào danh sách tin cậy
 * @param {Database.Database} db
 * @param {{ chatId: string|number, firstName?: string, username?: string, role?: string }} user
 */
export function addTrustedUser(db, { chatId, firstName = '', username = '', role = 'user' }) {
  if (!chatId) return;
  db.prepare(`
    INSERT INTO telegram_trusted_users (chat_id, first_name, username, role, created_at)
    VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(chat_id) DO UPDATE SET
      first_name = excluded.first_name,
      username = excluded.username,
      role = excluded.role
  `).run(String(chatId), String(firstName || ''), String(username || ''), String(role || 'user'));
}

/**
 * Xóa người dùng khỏi danh sách tin cậy
 * @param {Database.Database} db
 * @param {string|number} chatId
 * @returns {boolean}
 */
export function removeTrustedUser(db, chatId) {
  if (!chatId) return false;
  const res = db.prepare('DELETE FROM telegram_trusted_users WHERE chat_id = ?').run(String(chatId));
  return res.changes > 0;
}

/**
 * Lấy danh sách toàn bộ người dùng tin cậy
 * @param {Database.Database} db
 * @returns {Array<object>}
 */
export function getTrustedUsers(db) {
  return db.prepare('SELECT * FROM telegram_trusted_users ORDER BY role DESC, created_at ASC').all();
}

/**
 * Lấy Telegram polling offset từ SQLite
 * @param {Database.Database} db
 * @returns {number}
 */
export function getTelegramOffset(db) {
  if (!db) return 0;
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS bot_state (
        key         TEXT PRIMARY KEY,
        value       TEXT,
        updated_at  TEXT DEFAULT CURRENT_TIMESTAMP
      )
    `);
    const row = db.prepare("SELECT value FROM bot_state WHERE key = 'telegram_offset'").get();
    if (row && row.value !== null && row.value !== undefined) {
      const val = parseInt(row.value, 10);
      return isNaN(val) ? 0 : val;
    }
  } catch (err) {
    console.warn('⚠️ Lỗi khi đọc telegram_offset từ SQLite:', err.message);
  }
  return 0;
}

/**
 * Lưu Telegram polling offset vào SQLite
 * @param {Database.Database} db
 * @param {number|string} offset
 */
export function setTelegramOffset(db, offset) {
  if (!db) return;
  const num = parseInt(offset, 10);
  if (isNaN(num)) return;
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS bot_state (
        key         TEXT PRIMARY KEY,
        value       TEXT,
        updated_at  TEXT DEFAULT CURRENT_TIMESTAMP
      )
    `);
    db.prepare(`
      INSERT INTO bot_state (key, value, updated_at)
      VALUES ('telegram_offset', ?, CURRENT_TIMESTAMP)
      ON CONFLICT(key) DO UPDATE SET
        value = excluded.value,
        updated_at = CURRENT_TIMESTAMP
    `).run(String(num));
  } catch (err) {
    console.warn('⚠️ Lỗi khi lưu telegram_offset vào SQLite:', err.message);
  }
}

/**
 * Đọc một khóa bất kỳ từ bảng bot_state
 * @param {Database.Database} db
 * @param {string} key
 * @param {any} [defaultValue]
 * @returns {string|null}
 */
export function getBotState(db, key, defaultValue = null) {
  if (!db || !key) return defaultValue;
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS bot_state (
        key         TEXT PRIMARY KEY,
        value       TEXT,
        updated_at  TEXT DEFAULT CURRENT_TIMESTAMP
      )
    `);
    const row = db.prepare('SELECT value FROM bot_state WHERE key = ?').get(String(key));
    if (row && row.value !== undefined && row.value !== null) {
      return row.value;
    }
  } catch (err) {
    console.warn(`⚠️ Lỗi khi đọc bot_state[${key}]:`, err.message);
  }
  return defaultValue;
}

/**
 * Ghi một khóa bất kỳ vào bảng bot_state
 * @param {Database.Database} db
 * @param {string} key
 * @param {string|number|boolean} value
 */
export function setBotState(db, key, value) {
  if (!db || !key) return;
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS bot_state (
        key         TEXT PRIMARY KEY,
        value       TEXT,
        updated_at  TEXT DEFAULT CURRENT_TIMESTAMP
      )
    `);
    db.prepare(`
      INSERT INTO bot_state (key, value, updated_at)
      VALUES (?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(key) DO UPDATE SET
        value = excluded.value,
        updated_at = CURRENT_TIMESTAMP
    `).run(String(key), String(value));
  } catch (err) {
    console.warn(`⚠️ Lỗi khi lưu bot_state[${key}]:`, err.message);
  }
}

/**
 * Cập nhật trạng thái sức khỏe (heartbeat) của Telegram Bot trong SQLite
 * @param {Database.Database} db
 * @param {object} info
 */
export function updateTelegramHealth(db, info = {}) {
  if (!db) return null;
  const nowMs = typeof info.nowMs === 'number' ? info.nowMs : Date.now();
  const prev = getTelegramHealth(db) || {};
  const ok = Boolean(info.ok);
  const next = {
    pid: info.pid || prev.pid || null,
    lastOkAt: ok ? nowMs : (prev.lastOkAt || null),
    lastErrorAt: ok ? (prev.lastErrorAt || null) : nowMs,
    lastError: ok ? null : (info.error ? String(info.error).slice(0, 300) : (prev.lastError || null)),
    consecutiveErrors: ok ? 0 : (typeof info.consecutiveErrors === 'number' ? info.consecutiveErrors : ((prev.consecutiveErrors || 0) + 1)),
    updatedAt: nowMs,
  };
  setBotState(db, 'telegram_health', JSON.stringify(next));
  return next;
}

/**
 * Đọc trạng thái sức khỏe (heartbeat) của Telegram Bot từ SQLite
 * @param {Database.Database} db
 * @returns {object|null}
 */
export function getTelegramHealth(db) {
  if (!db) return null;
  const raw = getBotState(db, 'telegram_health', null);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function ensureWhatsAppAlertQueueTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS whatsapp_alert_queue (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      alert_key     TEXT,
      recipient     TEXT,
      message       TEXT NOT NULL,
      status        TEXT DEFAULT 'pending',
      error_detail  TEXT,
      created_at    TEXT DEFAULT CURRENT_TIMESTAMP,
      sent_at       TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_wa_alert_status ON whatsapp_alert_queue(status);

    CREATE TABLE IF NOT EXISTS ocr_corrections (
      id                INTEGER PRIMARY KEY AUTOINCREMENT,
      msg_id            TEXT,
      sender            TEXT,
      source            TEXT,
      waste_name        TEXT,
      plate_number      TEXT,
      image_path        TEXT,
      ai_wrong_weight   TEXT NOT NULL,
      corrected_weight  TEXT NOT NULL,
      note              TEXT,
      hit_count         INTEGER DEFAULT 1,
      created_at        TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at        TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_ocr_corr_sender ON ocr_corrections(sender);
    CREATE INDEX IF NOT EXISTS idx_ocr_corr_msg ON ocr_corrections(msg_id);
  `);
}

/**
 * Đưa một thông báo dự phòng vào hàng đợi gửi qua WhatsApp (có chống trùng & cooldown)
 * @param {Database.Database} db
 * @param {object} params
 * @returns {number|null} ID bản ghi mới hoặc null nếu bị bỏ qua do trùng/cooldown
 */
export function enqueueWhatsAppAlert(db, {
  alertKey = '',
  recipient = 'Bố Công Gấu ôtô',
  message,
  cooldownMs = 0,
  nowMs = Date.now(),
} = {}) {
  if (!db || !message) return null;
  try {
    ensureWhatsAppAlertQueueTable(db);
    const keyStr = String(alertKey || '');
    if (keyStr) {
      const pendingDup = db.prepare(
        "SELECT id FROM whatsapp_alert_queue WHERE alert_key = ? AND status = 'pending' LIMIT 1"
      ).get(keyStr);
      if (pendingDup) return null;

      if (cooldownMs > 0) {
        const lastRaw = getBotState(db, `wa_alert_cooldown:${keyStr}`, null);
        const lastMs = lastRaw ? parseInt(lastRaw, 10) : 0;
        if (lastMs && nowMs - lastMs < cooldownMs) {
          return null;
        }
      }
    }

    const res = db.prepare(`
      INSERT INTO whatsapp_alert_queue (alert_key, recipient, message, status)
      VALUES (?, ?, ?, 'pending')
    `).run(keyStr, String(recipient || 'Bố Công Gấu ôtô'), String(message));

    if (keyStr) {
      setBotState(db, `wa_alert_cooldown:${keyStr}`, String(nowMs));
    }
    return Number(res.lastInsertRowid);
  } catch (err) {
    console.warn('⚠️ Lỗi khi đưa cảnh báo vào hàng đợi WhatsApp:', err.message);
    return null;
  }
}

/**
 * Lấy danh sách thông báo WhatsApp đang chờ gửi
 * @param {Database.Database} db
 * @returns {Array<object>}
 */
export function getPendingWhatsAppAlerts(db) {
  if (!db) return [];
  try {
    ensureWhatsAppAlertQueueTable(db);
    return db.prepare("SELECT * FROM whatsapp_alert_queue WHERE status = 'pending' ORDER BY id ASC").all();
  } catch (err) {
    console.warn('⚠️ Lỗi đọc hàng đợi WhatsApp:', err.message);
    return [];
  }
}

/**
 * Đánh dấu thông báo WhatsApp đã gửi thành công
 * @param {Database.Database} db
 * @param {number} id
 */
export function markWhatsAppAlertSent(db, id) {
  if (!db || !id) return;
  try {
    ensureWhatsAppAlertQueueTable(db);
    db.prepare(
      "UPDATE whatsapp_alert_queue SET status = 'sent', sent_at = CURRENT_TIMESTAMP, error_detail = NULL WHERE id = ?"
    ).run(id);
  } catch (err) {
    console.warn('⚠️ Lỗi cập nhật trạng thái đã gửi cảnh báo WhatsApp:', err.message);
  }
}

/**
 * Ghi nhận lỗi khi gửi thông báo WhatsApp (giữ pending nếu vẫn muốn thử lại hoặc đánh dấu failed)
 * @param {Database.Database} db
 * @param {number} id
 * @param {string} errorDetail
 * @param {boolean} [markFailed]
 */
export function markWhatsAppAlertFailed(db, id, errorDetail = '', markFailed = false) {
  if (!db || !id) return;
  try {
    ensureWhatsAppAlertQueueTable(db);
    const nextStatus = markFailed ? 'failed' : 'pending';
    db.prepare(
      'UPDATE whatsapp_alert_queue SET status = ?, error_detail = ? WHERE id = ?'
    ).run(nextStatus, String(errorDetail || '').slice(0, 500), id);
  } catch (err) {
    console.warn('⚠️ Lỗi ghi nhận lỗi gửi cảnh báo WhatsApp:', err.message);
  }
}

/**
 * Chuyển trạng thái các tin nhắn từ 'pending_excel' sang 'done' sau khi đã lưu Excel thành công
 * @param {Database.Database} db
 * @param {Array<string>} msgIds
 * @returns {number}
 */
export function markPendingExcelAsDone(db, msgIds) {
  if (!db || !msgIds || msgIds.length === 0) return 0;
  const stmt = db.prepare(`
    UPDATE processed_messages
    SET status = 'done'
    WHERE (msg_id = ? OR msg_id = ?) AND status = 'pending_excel'
  `);
  let count = 0;
  const runTx = db.transaction((ids) => {
    for (const raw of ids) {
      if (!raw) continue;
      const clean = extractCleanMsgId(raw);
      const res = stmt.run(raw, clean);
      count += res.changes;
    }
  });
  runTx(msgIds);
  return count;
}

function ensureOcrCorrectionsTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ocr_corrections (
      id                INTEGER PRIMARY KEY AUTOINCREMENT,
      msg_id            TEXT,
      sender            TEXT,
      source            TEXT,
      waste_name        TEXT,
      plate_number      TEXT,
      image_path        TEXT,
      ai_wrong_weight   TEXT NOT NULL,
      corrected_weight  TEXT NOT NULL,
      note              TEXT,
      hit_count         INTEGER DEFAULT 1,
      created_at        TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at        TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_ocr_corr_sender ON ocr_corrections(sender);
    CREATE INDEX IF NOT EXISTS idx_ocr_corr_msg ON ocr_corrections(msg_id);
  `);
}

/**
 * Lấy thông tin 1 tin nhắn đã xử lý theo msg_id (hỗ trợ cả raw data-id lẫn clean id)
 * @param {Database.Database} db
 * @param {string} msgId
 * @returns {object|null}
 */
export function getProcessedMessageById(db, msgId) {
  if (!db || !msgId) return null;
  try {
    const clean = extractCleanMsgId(msgId);
    return (
      db.prepare('SELECT * FROM processed_messages WHERE msg_id = ? OR msg_id = ? LIMIT 1').get(String(msgId), clean) ||
      null
    );
  } catch {
    return null;
  }
}

/**
 * Lưu lại kinh nghiệm từ một lần người dùng sửa số liệu AI đọc nhầm
 * @param {Database.Database} db
 * @param {object} params
 * @returns {number|null}
 */
export function recordOcrCorrection(db, {
  msgId = '',
  sender = '',
  source = '',
  wasteName = '',
  plateNumber = '',
  imagePath = '',
  aiWrongWeight,
  correctedWeight,
  note = '',
} = {}) {
  if (!db) return null;
  const wrongStr = String(aiWrongWeight ?? '').trim();
  const rightStr = String(correctedWeight ?? '').trim();
  if (!wrongStr || !rightStr || wrongStr === rightStr) return null;

  try {
    ensureOcrCorrectionsTable(db);
    const cleanId = msgId ? extractCleanMsgId(msgId) : '';
    let resolvedImage = imagePath || '';
    let resolvedSender = sender || '';
    if (msgId && (!resolvedImage || !resolvedSender)) {
      const pm = getProcessedMessageById(db, msgId);
      if (pm) {
        if (!resolvedImage && pm.image_path) resolvedImage = pm.image_path;
        if (!resolvedSender && pm.sender) resolvedSender = pm.sender;
      }
    }

    if (cleanId) {
      const existing = db.prepare(
        'SELECT id FROM ocr_corrections WHERE msg_id = ? AND ai_wrong_weight = ? AND corrected_weight = ? LIMIT 1'
      ).get(cleanId, wrongStr, rightStr);
      if (existing) {
        db.prepare(
          'UPDATE ocr_corrections SET hit_count = hit_count + 1, updated_at = CURRENT_TIMESTAMP, image_path = COALESCE(NULLIF(?, \'\'), image_path) WHERE id = ?'
        ).run(resolvedImage, existing.id);
        return existing.id;
      }
    }

    const res = db.prepare(`
      INSERT INTO ocr_corrections (
        msg_id, sender, source, waste_name, plate_number, image_path,
        ai_wrong_weight, corrected_weight, note
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      cleanId,
      String(resolvedSender || ''),
      String(source || ''),
      String(wasteName || ''),
      String(plateNumber || ''),
      String(resolvedImage || ''),
      wrongStr,
      rightStr,
      String(note || '').slice(0, 300)
    );
    return Number(res.lastInsertRowid);
  } catch (err) {
    console.warn('⚠️ Lỗi khi lưu kinh nghiệm sửa OCR:', err.message);
    return null;
  }
}

/**
 * Lấy tối đa N kinh nghiệm sửa OCR liên quan nhất (ưu tiên cùng người gửi/lái xe, rồi cùng nguồn thải)
 * @param {Database.Database} db
 * @param {object} [options]
 * @returns {Array<object>}
 */
export function getRelevantOcrCorrections(db, { sender = '', source = '', limit = 3 } = {}) {
  if (!db) return [];
  try {
    ensureOcrCorrectionsTable(db);
    const all = db.prepare('SELECT * FROM ocr_corrections ORDER BY id DESC LIMIT 50').all();
    if (!all || all.length === 0) return [];

    const sLower = String(sender || '').trim().toLowerCase();
    const srcLower = String(source || '').trim().toLowerCase();

    const scored = all.map((row) => {
      let score = 0;
      const rSender = String(row.sender || '').trim().toLowerCase();
      const rSource = String(row.source || '').trim().toLowerCase();
      if (sLower && rSender && (rSender === sLower || rSender.includes(sLower) || sLower.includes(rSender))) {
        score += 100;
      }
      if (srcLower && rSource && (rSource === srcLower || rSource.includes(srcLower) || srcLower.includes(rSource))) {
        score += 40;
      }
      if (row.image_path) score += 10;
      return { row, score };
    });

    scored.sort((a, b) => (b.score - a.score) || (b.row.id - a.row.id));
    return scored.slice(0, limit).map((s) => s.row);
  } catch (err) {
    console.warn('⚠️ Lỗi đọc kinh nghiệm sửa OCR:', err.message);
    return [];
  }
}

/**
 * Kiểm tra xem khối lượng mới trích xuất có trùng với một mẫu số AI từng đọc nhầm trước đây không
 * @param {Database.Database} db
 * @param {object} params
 * @returns {object|null}
 */
export function findOcrConfusionMatch(db, { sender = '', weight } = {}) {
  if (!db || weight === undefined || weight === null) return null;
  const num = parseInt(String(weight).replace(/\D/g, ''), 10);
  if (isNaN(num) || num <= 0) return null;

  try {
    ensureOcrCorrectionsTable(db);
    const rows = db.prepare('SELECT * FROM ocr_corrections ORDER BY id DESC LIMIT 50').all();
    const sLower = String(sender || '').trim().toLowerCase();
    let fallbackMatch = null;
    for (const row of rows) {
      const wrongNum = parseInt(String(row.ai_wrong_weight || '').replace(/\D/g, ''), 10);
      if (wrongNum !== num) continue;
      const rSender = String(row.sender || '').trim().toLowerCase();
      if (sLower && rSender && (rSender === sLower || rSender.includes(sLower) || sLower.includes(rSender))) {
        return row;
      }
      if (!fallbackMatch) fallbackMatch = row;
    }
    return fallbackMatch;
  } catch {
    return null;
  }
}

export default {
  initDB,
  isProcessed,
  markProcessed,
  updateProcessedMessage,
  markPendingExcelAsDone,
  markRevoked,
  getRevokedMessagesInShift,
  getProcessedCount,
  close,
  openDb,
  alreadyExists,
  saveMessage,
  createPendingConfirmation,
  updatePendingTelegramMsgId,
  getPendingConfirmation,
  getPendingByMsgId,
  getWaitingInputConfirmation,
  setPendingWaitingInput,
  resolvePendingConfirmation,
  isTrustedUser,
  addTrustedUser,
  removeTrustedUser,
  getTrustedUsers,
  getTelegramOffset,
  setTelegramOffset,
  getBotState,
  setBotState,
  updateTelegramHealth,
  getTelegramHealth,
  enqueueWhatsAppAlert,
  getPendingWhatsAppAlerts,
  markWhatsAppAlertSent,
  markWhatsAppAlertFailed,
  getProcessedMessageById,
  recordOcrCorrection,
  getRelevantOcrCorrections,
  findOcrConfusionMatch,
};
