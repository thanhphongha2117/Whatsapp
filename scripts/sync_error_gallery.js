// scripts/sync_error_gallery.js
// Gom toàn bộ các trường hợp lỗi / nghi ngờ (cả quá khứ lẫn mới phát sinh) vào một thư mục duy nhất
// data/ho_so_loi/ kèm ảnh phiếu gốc, chi_tiet_loi.txt và bảng tổng hợp trực quan DANH_SACH_LOI.html.
// Đảm bảo CHỈ ĐỌC đối với state_2.db, Theo_doi_nuoc_thai_ve.xlsx và can_xem_lai_2.xlsx.

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import ExcelJS from 'exceljs';
import { fileURLToPath } from 'url';

import config from '../src/config.js';
import { classifyWeight } from '../src/classifier.js';
import { initDB, close as closeDB } from '../src/database.js';
import {
  listFailedCases,
  resolveCaseImageSource,
  writeErrorCaseBundle,
  buildErrorGalleryHtml,
  getCleanMsgId,
} from '../src/failed_cases.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function stableKey(prefix, raw) {
  return prefix + '_' + crypto.createHash('sha256').update(String(raw)).digest('hex').slice(0, 12);
}

/**
 * Tổng hợp toàn bộ ca lỗi/nghi ngờ vào galleryDir (CHỈ ĐỌC nguồn dữ liệu gốc).
 */
export async function syncErrorGallery(options = {}) {
  const dataDir = options.dataDir || config.DATA_DIR;
  const dbPath = options.dbPath || config.DB_PATH;
  const excelPath = options.excelPath || config.EXCEL_PATH;
  const reviewExcelPath = options.reviewExcelPath || path.join(dataDir, 'can_xem_lai_2.xlsx');
  const imagesDir = options.imagesDir || config.IMAGES_DIR;
  const galleryDir = options.galleryDir || path.join(dataDir, 'ho_so_loi');
  const feedbackCasesPath = options.feedbackCasesPath === undefined
    ? path.resolve(__dirname, '../tests/user_feedback_cases.json')
    : options.feedbackCasesPath;

  fs.mkdirSync(galleryDir, { recursive: true });
  let exportedCount = 0;

  // 0. Đọc kho lỗi từ góp ý người dùng (tests/user_feedback_cases.json) -> ghi vào ho_so_loi/
  if (feedbackCasesPath && fs.existsSync(feedbackCasesPath)) {
    try {
      const fbRaw = JSON.parse(fs.readFileSync(feedbackCasesPath, 'utf8'));
      const fbCases = Array.isArray(fbRaw.cases) ? fbRaw.cases : [];
      for (const c of fbCases) {
        const imgSrc = resolveCaseImageSource({
          msgId: c.msgId,
          imagePath: c.imagePath,
        }, imagesDir);
        writeErrorCaseBundle({
          case_key: c.caseKey,
          category: c.category || 'user_feedback_bug',
          source_module: c.sourceModule || 'user_feedback',
          msg_id: c.msgId || null,
          error_message: c.errorMessage,
          expected_behavior: c.expectedBehavior,
          status: c.status || 'open',
          first_seen_at: c.feedbackDate || null,
          last_seen_at: c.feedbackDate || null,
          inputPayload: {
            date: c.date || c.feedbackDate || '',
            time: c.time || '',
            sender: c.sender || c.reportedBy || 'Quản lý',
            source: c.source || c.sender || '',
            plateNumber: c.plateNumber || '',
            wasteName: c.wasteName || '',
            extractedSummary: c.extractedSummary || '',
            text: c.text || '',
          },
        }, galleryDir, imgSrc);
        exportedCount++;
      }
    } catch (fbErr) {
      console.warn(`⚠️ Không đọc được ${feedbackCasesPath}:`, fbErr.message);
    }
  }

  // 1. Đọc từ bản sao tạm của SQLite (failed_cases + pending_confirmations + suspect/error rows)
  if (dbPath && fs.existsSync(dbPath)) {
    const tmpDb = path.join(galleryDir, `.tmp_sync_${Date.now()}.db`);
    fs.copyFileSync(dbPath, tmpDb);
    const db = initDB(tmpDb);
    try {
      // 1a. Bảng failed_cases
      const fcRows = listFailedCases(db, { status: null });
      for (const r of fcRows) {
        let payload = {};
        try { payload = r.input_payload ? JSON.parse(r.input_payload) : {}; } catch {}
        const imgSrc = resolveCaseImageSource({ ...payload, msgId: r.msg_id }, imagesDir);
        writeErrorCaseBundle(r, galleryDir, imgSrc);
        exportedCount++;
      }

      // 1b. Bảng pending_confirmations (nếu có)
      const pendingRows = db.prepare('SELECT * FROM pending_confirmations ORDER BY id DESC').all();
      for (const p of pendingRows) {
        const key = stableKey('pc', `${p.id}|${p.msg_id || ''}`);
        const imgSrc = resolveCaseImageSource({ msgId: p.msg_id }, imagesDir);
        writeErrorCaseBundle({
          case_key: key,
          category: 'suspect_needs_confirmation',
          source_module: 'pending_confirmations',
          msg_id: p.msg_id,
          error_message: p.reason || 'Số liệu cần quản lý xác nhận qua Telegram',
          status: p.status === 'pending' || p.status === 'waiting_input' ? 'open' : 'fixed',
          first_seen_at: p.created_at,
          last_seen_at: p.resolved_at || p.created_at,
          inputPayload: {
            date: p.trip_date,
            time: p.trip_time,
            sender: p.sender,
            source: p.source,
            plateNumber: p.plate_number,
            wasteName: p.waste_name,
            weight: p.raw_weight,
            extractedSummary: `Gốc: ${p.raw_weight} -> Đề xuất: ${p.proposed_weight || 'Chưa rõ'} | Đã chốt: ${p.resolved_weight || 'Chưa'}`,
            note: p.note,
          },
        }, galleryDir, imgSrc);
        exportedCount++;
      }

      // 1c. Các dòng suspect=1 hoặc suspect_reason trong processed_messages
      const suspectRows = db.prepare(`
        SELECT * FROM processed_messages
        WHERE suspect = 1 OR suspect_reason IS NOT NULL
           OR status IN ('pending_confirmation', 'pending_excel')
        ORDER BY msg_date DESC
      `).all();
      for (const s of suspectRows) {
        const key = stableKey('pm', s.msg_id);
        const imgSrc = resolveCaseImageSource({ image_path: s.image_path, msgId: s.msg_id }, imagesDir);
        writeErrorCaseBundle({
          case_key: key,
          category: s.status === 'pending_confirmation' ? 'suspect_needs_confirmation' : 'validation_review',
          source_module: 'processed_messages',
          msg_id: s.msg_id,
          error_message: s.suspect_reason || `Trạng thái: ${s.status}`,
          status: s.status === 'done' ? 'fixed' : 'open',
          first_seen_at: s.processed_at,
          last_seen_at: s.processed_at,
          inputPayload: {
            date: s.msg_date,
            time: s.msg_time,
            sender: s.sender,
            plateNumber: s.plate_number,
            wasteName: s.waste_name,
            weight: s.weight,
            extractedSummary: `${s.waste_name || 'N/A'} | ${s.weight || 'N/A'} kg | Xe: ${s.plate_number || 'Không'}`,
            imagePath: s.image_path,
          },
        }, galleryDir, imgSrc);
        exportedCount++;
      }
    } finally {
      closeDB(db);
      if (fs.existsSync(tmpDb)) fs.unlinkSync(tmpDb);
    }
  }

  // 2. Đọc file data/can_xem_lai_2.xlsx (23 ca lịch sử từng bị nghi ngờ/lệch Gemini-Claude)
  if (reviewExcelPath && fs.existsSync(reviewExcelPath)) {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(reviewExcelPath);
    const ws = wb.worksheets[0];
    if (ws) {
      ws.eachRow((row, idx) => {
        if (idx === 1) return;
        const detectedAt = String(row.getCell(1).value || '').trim();
        const msgId = String(row.getCell(2).value || '').trim();
        const reason = String(row.getCell(3).value || '').trim();
        const geminiRes = String(row.getCell(4).value || '').trim();
        const claudeRes = String(row.getCell(5).value || '').trim();
        const reviewed = String(row.getCell(6).value || '').trim();
        if (!msgId && !reason) return;

        const key = stableKey('rev', `${idx}|${msgId}|${detectedAt}`);
        const imgSrc = resolveCaseImageSource({ msgId }, imagesDir);
        writeErrorCaseBundle({
          case_key: key,
          category: 'validation_review',
          source_module: path.basename(reviewExcelPath),
          msg_id: msgId || `REVIEW_ROW_${idx}`,
          error_message: reason || 'Bị đánh dấu cần xem lại trong can_xem_lai_2.xlsx',
          status: reviewed ? 'fixed' : 'open',
          first_seen_at: detectedAt,
          last_seen_at: detectedAt,
          inputPayload: {
            date: detectedAt.split(' ').pop() || detectedAt,
            time: detectedAt.split(' ')[0] || '',
            extractedSummary: geminiRes,
            claudeResult: claudeRes,
          },
        }, galleryDir, imgSrc);
        exportedCount++;
      });
    }
  }

  // 3. Quét bất thường trong Excel sản xuất (CHỈ ĐỌC) có ảnh thật trong data/images/:
  //    - Lệch năm OCR (<= 2025 khi là tin WhatsApp có Msg ID)
  //    - Khối lượng <= 35 kg có ảnh thật
  //    - Nhiều chất thải dùng chung Msg ID (ERR-09) có ảnh thật
  if (excelPath && fs.existsSync(excelPath)) {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(excelPath);
    const ws = wb.getWorksheet('Chat thai') || wb.getWorksheet('DuLieu') || wb.worksheets[0];
    if (ws) {
      const byCleanId = new Map();
      ws.eachRow((row, idx) => {
        if (idx === 1) return;
        const dateVal = String(row.getCell(2).value || '').trim();
        const timeVal = String(row.getCell(3).value || '').trim();
        const sourceVal = String(row.getCell(4).value || '').trim();
        const wasteVal = String(row.getCell(5).value || '').trim();
        const weightVal = row.getCell(7).value;
        const plateVal = String(row.getCell(8).value || '').trim();
        const msgId = String(row.getCell(12).value || '').trim();
        const cleanId = getCleanMsgId(msgId);
        if (!cleanId || /^R\d+$/i.test(cleanId)) return;

        if (!byCleanId.has(cleanId)) byCleanId.set(cleanId, []);
        byCleanId.get(cleanId).push({
          row: idx,
          dateVal,
          timeVal,
          sourceVal,
          wasteVal,
          weightVal,
          plateVal,
          msgId,
        });
      });

      for (const [cleanId, items] of byCleanId.entries()) {
        const imgSrc = resolveCaseImageSource({ msgId: cleanId }, imagesDir);
        const hasRealImage = Boolean(imgSrc.sourcePath);

        // 3a. Lệch năm OCR (VD: 2024 trên phiếu 2026)
        const yearMismatchItems = items.filter((it) => /\/202[0-5]$|^202[0-5]-/.test(it.dateVal));
        if (yearMismatchItems.length > 0 && hasRealImage) {
          const first = yearMismatchItems[0];
          writeErrorCaseBundle({
            case_key: stableKey('err10', cleanId),
            category: 'ocr_year_mismatch',
            source_module: 'Excel:Theo_doi_nuoc_thai_ve.xlsx',
            msg_id: cleanId,
            error_message: `Ngày ghi trên Excel bị lệch năm (${first.dateVal} - dòng ${first.row}) do phôi phiếu cũ / OCR đọc nhầm năm.`,
            expectedBehavior: 'Ưu tiên lấy năm gửi tin nhắn WhatsApp khi năm trên phôi lệch quá 1 năm',
            status: 'open',
            inputPayload: {
              date: first.dateVal,
              time: first.timeVal,
              source: first.sourceVal,
              sender: first.sourceVal,
              plateNumber: first.plateVal,
              wasteName: first.wasteVal,
              weight: first.weightVal,
              extractedSummary: items.map((i) => `${i.wasteVal}: ${i.weightVal} kg (${i.dateVal})`).join(' | '),
            },
          }, galleryDir, imgSrc);
          exportedCount++;
        }

        // 3b. Khối lượng <= 35 kg (cần kiểm tra đối chiếu phiếu gốc)
        const lowWeightItems = items.filter((it) => typeof it.weightVal === 'number' && it.weightVal > 0 && it.weightVal <= 35);
        if (lowWeightItems.length > 0 && hasRealImage) {
          const first = lowWeightItems[0];
          writeErrorCaseBundle({
            case_key: stableKey('loww', cleanId),
            category: 'suspect_weight_low',
            source_module: 'Excel:Theo_doi_nuoc_thai_ve.xlsx',
            msg_id: cleanId,
            error_message: `Dòng ${first.row} có khối lượng nhỏ (${first.weightVal} kg <= 35 kg). Cần đối chiếu ảnh phiếu xem có bị đọc nhầm đơn vị tấn/m³ hay rác lẻ.`,
            expectedBehavior: 'Nếu là tấn/m³ phải quy đổi x1000 hoặc xác nhận qua Telegram trước khi vào Excel',
            status: 'open',
            inputPayload: {
              date: first.dateVal,
              time: first.timeVal,
              source: first.sourceVal,
              sender: first.sourceVal,
              plateNumber: first.plateVal,
              wasteName: first.wasteVal,
              weight: first.weightVal,
              extractedSummary: items.map((i) => `${i.wasteVal}: ${i.weightVal} kg`).join(' | '),
            },
          }, galleryDir, imgSrc);
          exportedCount++;
        }

        // 3d. Chất thải rắn bị thiếu tiền tố R (bị cộng nhầm vào tổng nước thải)
        const solidMissingItems = items.filter((it) => {
          if (typeof it.weightVal !== 'number' || it.weightVal <= 0) return false;
          const cls = classifyWeight(
            it.weightVal,
            it.wasteVal,
            it.plateVal,
            config.COMPANY_TANKERS,
            config.WASTE_KEYWORDS
          );
          return cls.isSolidWaste === true && String(cls.weight).startsWith('R');
        });
        if (solidMissingItems.length > 0) {
          const first = solidMissingItems[0];
          writeErrorCaseBundle({
            case_key: stableKey('solidr', cleanId),
            category: 'solid_missing_r',
            source_module: 'Excel:Theo_doi_nuoc_thai_ve.xlsx',
            msg_id: cleanId,
            error_message: `Chất thải rắn bị ghi thiếu chữ "R" trên Excel (dòng ${solidMissingItems.map((i) => `${i.row}: ${i.wasteVal}=${i.weightVal}`).join('; ')}) -> bị cộng nhầm vào tổng nước thải.`,
            expectedBehavior: 'Gắn tiền tố "R" cho chất thải rắn để tách khỏi tổng nước thải',
            status: 'open',
            inputPayload: {
              date: first.dateVal,
              time: first.timeVal,
              source: first.sourceVal,
              sender: first.sourceVal,
              plateNumber: first.plateVal,
              wasteName: solidMissingItems.map((i) => i.wasteVal).join(', '),
              weight: first.weightVal,
              extractedSummary: solidMissingItems.map((i) => `${i.wasteVal}: ${i.weightVal} (thiếu R)`).join(' | '),
            },
          }, galleryDir, hasRealImage ? imgSrc : null);
          exportedCount++;
        }

        // 3c. Nhiều chất thải dùng chung Msg ID (ERR-09)
        if (items.length > 1 && hasRealImage) {
          const first = items[0];
          writeErrorCaseBundle({
            case_key: stableKey('err09', cleanId),
            category: 'multi_item_collision',
            source_module: 'Excel:Theo_doi_nuoc_thai_ve.xlsx',
            msg_id: cleanId,
            error_message: `1 ảnh phiếu có ${items.length} loại chất thải (dòng ${items.map((i) => i.row).join(', ')}) đang dùng chung 1 Msg ID ở Cột 12 -> dễ gây lỗi cập nhật/tra cứu riêng từng dòng (ERR-09).`,
            expectedBehavior: 'Gắn hậu tố #1, #2... ở Cột 12 và lưu chi tiết từng item trong SQLite',
            status: 'open',
            inputPayload: {
              date: first.dateVal,
              time: first.timeVal,
              source: first.sourceVal,
              sender: first.sourceVal,
              plateNumber: first.plateVal,
              wasteName: items.map((i) => i.wasteVal).join(', '),
              extractedSummary: items.map((i, idx) => `[${idx + 1}] ${i.wasteVal}: ${i.weightVal} kg`).join(' | '),
            },
          }, galleryDir, imgSrc);
          exportedCount++;
        }
      }
    }
  }

  const htmlPath = buildErrorGalleryHtml(galleryDir);
  return { galleryDir, htmlPath, exportedCount };
}

const isDirect = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isDirect) {
  syncErrorGallery()
    .then((res) => {
      console.log(`✅ Đã đồng bộ ${res.exportedCount} hồ sơ lỗi vào thư mục: ${res.galleryDir}`);
      console.log(`🌐 Trang xem trực quan kèm ảnh phiếu: ${res.htmlPath}`);
    })
    .catch((err) => {
      console.error('❌ Lỗi đồng bộ hồ sơ lỗi:', err);
      process.exit(1);
    });
}
