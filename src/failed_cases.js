// src/failed_cases.js
// Cơ chế ghi nhận các trường hợp bị lỗi (Failed-Case Recorder), đóng gói hồ sơ kèm ảnh phiếu gốc,
// xuất bảng tổng hợp trực quan (DANH_SACH_LOI.html) và chạy lại kiểm chứng (Replay)

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

/**
 * Tạo bảng failed_cases trong SQLite nếu chưa tồn tại.
 * @param {import('better-sqlite3').Database} db
 */
export function ensureFailedCasesTable(db) {
  if (!db) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS failed_cases (
      id                    INTEGER PRIMARY KEY AUTOINCREMENT,
      case_key              TEXT UNIQUE NOT NULL,
      category              TEXT NOT NULL,
      source_module         TEXT NOT NULL,
      msg_id                TEXT,
      error_message         TEXT NOT NULL,
      error_stack           TEXT,
      input_payload         TEXT,
      expected_behavior     TEXT,
      status                TEXT DEFAULT 'open',
      occurrence_count      INTEGER DEFAULT 1,
      first_seen_at         TEXT DEFAULT CURRENT_TIMESTAMP,
      last_seen_at          TEXT DEFAULT CURRENT_TIMESTAMP,
      fixed_at              TEXT,
      last_replayed_at      TEXT,
      last_replay_result    TEXT,
      regression_test_file  TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_failed_cases_status ON failed_cases(status);
    CREATE INDEX IF NOT EXISTS idx_failed_cases_category ON failed_cases(category);
    CREATE INDEX IF NOT EXISTS idx_failed_cases_msg_id ON failed_cases(msg_id);
  `);
}

/**
 * Chuẩn hóa clean Msg ID từ chuỗi data-id WhatsApp Web.
 */
export function getCleanMsgId(rawId) {
  if (!rawId) return '';
  const s = String(rawId).trim();
  const parts = s.split('_');
  if (parts.length >= 3) return parts[2];
  return s;
}

/**
 * Tìm ảnh gốc của tin nhắn từ payload, đường dẫn có sẵn hoặc thư mục data/images.
 * @returns {{ sourcePath: string|null, base64Buffer: Buffer|null, ext: string }}
 */
export function resolveCaseImageSource(rawPayload = {}, imagesDir = null) {
  const candidatePath = rawPayload.imagePath || rawPayload.image_path || null;
  if (candidatePath && fs.existsSync(candidatePath)) {
    const ext = path.extname(candidatePath) || '.jpg';
    return { sourcePath: candidatePath, base64Buffer: null, ext };
  }

  const rawBase64 = rawPayload.imageBase64;
  if (typeof rawBase64 === 'string' && rawBase64.length > 50) {
    try {
      const cleanB64 = rawBase64.replace(/^data:image\/\w+;base64,/, '');
      const buf = Buffer.from(cleanB64, 'base64');
      if (buf.length > 100) {
        return { sourcePath: null, base64Buffer: buf, ext: '.jpg' };
      }
    } catch {
      // ignore invalid base64
    }
  }

  const msgId = rawPayload.msgId || rawPayload.msg_id || '';
  const cleanId = getCleanMsgId(msgId);
  if (imagesDir && fs.existsSync(imagesDir) && cleanId) {
    try {
      const files = fs.readdirSync(imagesDir);
      const matched = files.find((f) => f.includes(cleanId) && /\.(jpe?g|png|webp)$/i.test(f));
      if (matched) {
        const full = path.join(imagesDir, matched);
        return { sourcePath: full, base64Buffer: null, ext: path.extname(matched) || '.jpg' };
      }
    } catch {
      // ignore
    }
  }

  return { sourcePath: null, base64Buffer: null, ext: '.jpg' };
}

/**
 * Làm sạch payload đầu vào trước khi lưu: loại bỏ dữ liệu nhạy cảm và chuỗi base64 khổng lồ.
 * @param {any} raw
 * @returns {object}
 */
export function sanitizeInputPayload(raw) {
  if (!raw || typeof raw !== 'object') {
    return { rawValue: raw ?? null };
  }

  const secretKeyPattern = /(token|api_?key|secret|password|passcode|auth)/i;
  const cleaned = {};

  for (const [k, v] of Object.entries(raw)) {
    if (secretKeyPattern.test(k)) {
      cleaned[k] = '[REDACTED]';
      continue;
    }
    if (typeof v === 'function') {
      continue;
    }
    if (k === 'imageBase64' && typeof v === 'string') {
      cleaned.hasImageBase64 = v.length > 0;
      cleaned.imageBase64Length = v.length;
      continue;
    }
    if (Array.isArray(v)) {
      cleaned[k] = v.slice(0, 20).map((item) =>
        typeof item === 'object' && item !== null ? sanitizeInputPayload(item) : item
      );
      continue;
    }
    if (typeof v === 'object' && v !== null) {
      cleaned[k] = sanitizeInputPayload(v);
      continue;
    }
    if (typeof v === 'string' && v.length > 4000) {
      cleaned[k] = v.slice(0, 4000) + '...[TRUNCATED]';
      continue;
    }
    cleaned[k] = v;
  }

  return cleaned;
}

/**
 * Sinh khóa nhận diện ổn định (fingerprint) để gom nhóm lỗi lặp lại mà không tạo bản ghi rác.
 * @param {object} params
 * @returns {string}
 */
export function buildCaseKey({ category, sourceModule, msgId, errorMessage }) {
  const normMsg = String(errorMessage || '')
    .replace(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?/g, '<TS>')
    .slice(0, 200);
  const raw = `${category || 'unknown'}|${sourceModule || 'unknown'}|${msgId || ''}|${normMsg}`;
  return 'fc_' + crypto.createHash('sha256').update(raw).digest('hex').slice(0, 16);
}

function safeFolderSegment(str, maxLen = 36) {
  return String(str || '')
    .replace(/[^a-zA-Z0-9\-_]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, maxLen) || 'case';
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const CATEGORY_LABELS = {
  runtime_msg_error: 'Lỗi xử lý tin nhắn',
  image_decode_failed: 'Ảnh mờ / lỗi tải ảnh',
  fatal_pipeline_error: 'Lỗi nghiêm trọng hệ thống',
  suspect_needs_confirmation: 'Số liệu nghi ngờ / chờ xác nhận',
  suspect_weight_low: 'Khối lượng thấp (<= 35 kg)',
  solid_missing_r: 'Chất thải rắn thiếu chữ R (bị cộng nhầm vào nước thải)',
  ocr_year_mismatch: 'Lệch năm trích xuất OCR (ERR-10)',
  multi_item_collision: 'Nhiều chất thải chung Msg ID (ERR-09)',
  validation_review: 'Cần xem lại (Validator)',
  query_parser_bug: 'Lỗi phân tích câu hỏi',
  user_feedback_solid_r: 'Góp ý QL — Chất thải rắn thiếu chữ R',
  user_feedback_caption_ctnh_weight: 'Góp ý QL — Ghép tin dưới ảnh, Mã CTNH & Tải trọng',
  user_feedback_plate_alias: 'Góp ý QL — Đồng nhất biển số viết tắt / OCR lệch',
  user_feedback_bug: 'Góp ý QL — Lỗi nghiệp vụ khác',
};

/**
 * Tạo thư mục hồ sơ riêng cho 1 ca lỗi gồm: ảnh phiếu gốc, chi_tiet_loi.txt và case.json.
 * @param {object} caseInfo
 * @param {string} galleryDir - Thư mục gốc chứa toàn bộ hồ sơ lỗi (VD: data/ho_so_loi)
 * @param {object} [imageSource] - { sourcePath, base64Buffer, ext }
 * @returns {{ folderName: string, folderPath: string, imageFileName: string|null }}
 */
export function writeErrorCaseBundle(caseInfo, galleryDir, imageSource = null) {
  if (!caseInfo || !galleryDir) return null;
  fs.mkdirSync(galleryDir, { recursive: true });

  let payload = {};
  if (typeof caseInfo.input_payload === 'string') {
    try {
      payload = JSON.parse(caseInfo.input_payload);
    } catch {
      payload = { raw: caseInfo.input_payload };
    }
  } else if (caseInfo.inputPayload && typeof caseInfo.inputPayload === 'object') {
    payload = caseInfo.inputPayload;
  }

  const datePart = safeFolderSegment(payload.date || payload.msg_date || caseInfo.date || 'khong_ngay', 14);
  const cleanId = safeFolderSegment(getCleanMsgId(caseInfo.msg_id || caseInfo.msgId || ''), 24);
  const keyPart = safeFolderSegment(caseInfo.case_key || caseInfo.caseKey || '', 20);
  const folderName = `${datePart}_${cleanId}_${keyPart}`;
  const folderPath = path.join(galleryDir, folderName);
  fs.mkdirSync(folderPath, { recursive: true });

  // 1. Lưu / copy ảnh phiếu gốc vào ngay trong thư mục ca lỗi
  let imageFileName = null;
  if (imageSource && (imageSource.sourcePath || imageSource.base64Buffer)) {
    const ext = imageSource.ext || '.jpg';
    const destImgName = `anh_phieu${ext}`;
    const destImgPath = path.join(folderPath, destImgName);
    try {
      if (imageSource.sourcePath && fs.existsSync(imageSource.sourcePath)) {
        fs.copyFileSync(imageSource.sourcePath, destImgPath);
        imageFileName = destImgName;
      } else if (imageSource.base64Buffer) {
        fs.writeFileSync(destImgPath, imageSource.base64Buffer);
        imageFileName = destImgName;
      }
    } catch {
      imageFileName = null;
    }
  }

  // Nếu trước đó đã có ảnh trong thư mục ca lỗi thì giữ lại
  if (!imageFileName) {
    const existingImg = fs.readdirSync(folderPath).find((f) => /^anh_phieu\./i.test(f));
    if (existingImg) imageFileName = existingImg;
  }

  const categoryLabel = CATEGORY_LABELS[caseInfo.category] || caseInfo.category || 'Lỗi khác';
  const statusLabel = caseInfo.status === 'fixed' ? 'ĐÃ KHẮC PHỤC (fixed)' : 'CHƯA XỬ LÝ / ĐANG MỞ (open)';
  const sender = payload.sender || payload.source || 'Không rõ';
  const plate = payload.plateNumber || payload.plate_number || 'Không rõ';
  const wasteName = payload.wasteName || payload.waste_name || 'Không rõ';
  const extracted = payload.extractedSummary || (payload.weight != null ? `${payload.weight} kg` : 'Chưa trích xuất được');
  const rawText = payload.text || payload.note || '(Không có nội dung chữ)';

  // 2. Tạo file chi_tiet_loi.txt tiếng Việt dễ đọc bằng Notepad
  const txtLines = [
    '======================================================================',
    `HỒ SƠ CA LỖI: ${caseInfo.case_key || caseInfo.caseKey}`,
    '======================================================================',
    `Trạng thái         : ${statusLabel}`,
    `Phân loại          : ${categoryLabel} (${caseInfo.category})`,
    `Nguồn phát sinh    : ${caseInfo.source_module || caseInfo.sourceModule || 'unknown'}`,
    `Số lần gặp lỗi     : ${caseInfo.occurrence_count || caseInfo.occurrenceCount || 1}`,
    `Phát hiện lần đầu  : ${caseInfo.first_seen_at || caseInfo.firstSeenAt || ''}`,
    `Cập nhật gần nhất  : ${caseInfo.last_seen_at || caseInfo.lastSeenAt || ''}`,
    '----------------------------------------------------------------------',
    `Ngày / Giờ phiếu   : ${payload.date || payload.msg_date || ''} ${payload.time || payload.msg_time || ''}`.trim(),
    `Msg ID gốc         : ${caseInfo.msg_id || caseInfo.msgId || '(Không có)'}`,
    `Người gửi / Nguồn  : ${sender}`,
    `Biển số xe         : ${plate}`,
    `Tên chất thải      : ${wasteName}`,
    `Bot trích xuất     : ${extracted}`,
    `Tin nhắn gốc       : ${rawText}`,
    `Ảnh phiếu đính kèm : ${imageFileName || 'KHÔNG CÓ ẢNH (chưa tải được hoặc là tin nhắn chữ)'}`,
    '----------------------------------------------------------------------',
    'MÔ TẢ LỖI / LÝ DO CẦN KIỂM TRA:',
    String(caseInfo.error_message || caseInfo.errorMessage || ''),
    '',
    'KẾT QUẢ KỲ VỌNG:',
    String(caseInfo.expected_behavior || caseInfo.expectedBehavior || 'Xử lý đúng số liệu & ngày tháng của chứng từ'),
    '======================================================================',
  ];
  fs.writeFileSync(path.join(folderPath, 'chi_tiet_loi.txt'), txtLines.join('\n'), 'utf8');

  // 3. Lưu file case.json phục vụ replay tự động
  const caseJsonObj = {
    caseKey: caseInfo.case_key || caseInfo.caseKey,
    category: caseInfo.category,
    categoryLabel,
    sourceModule: caseInfo.source_module || caseInfo.sourceModule,
    msgId: caseInfo.msg_id || caseInfo.msgId || null,
    errorMessage: caseInfo.error_message || caseInfo.errorMessage,
    expectedBehavior: caseInfo.expected_behavior || caseInfo.expectedBehavior || null,
    status: caseInfo.status || 'open',
    occurrenceCount: caseInfo.occurrence_count || caseInfo.occurrenceCount || 1,
    firstSeenAt: caseInfo.first_seen_at || caseInfo.firstSeenAt || null,
    lastSeenAt: caseInfo.last_seen_at || caseInfo.lastSeenAt || null,
    imageFile: imageFileName,
    folderName,
    inputPayload: payload,
  };
  fs.writeFileSync(path.join(folderPath, 'case.json'), JSON.stringify(caseJsonObj, null, 2), 'utf8');

  return { folderName, folderPath, imageFileName, caseData: caseJsonObj };
}

/**
 * Quét toàn bộ thư mục con trong galleryDir (ho_so_loi) và tạo trang tổng hợp trực quan DANH_SACH_LOI.html
 * để người quản lý xem ảnh phiếu song song với thông tin lỗi của bot.
 * @param {string} galleryDir
 * @returns {string} Đường dẫn file HTML đã tạo
 */
export function buildErrorGalleryHtml(galleryDir) {
  fs.mkdirSync(galleryDir, { recursive: true });
  const entries = [];

  for (const dirEnt of fs.readdirSync(galleryDir, { withFileTypes: true })) {
    if (!dirEnt.isDirectory()) continue;
    const caseJsonPath = path.join(galleryDir, dirEnt.name, 'case.json');
    if (!fs.existsSync(caseJsonPath)) continue;
    try {
      const data = JSON.parse(fs.readFileSync(caseJsonPath, 'utf8'));
      const imgFile = data.imageFile && fs.existsSync(path.join(galleryDir, dirEnt.name, data.imageFile))
        ? data.imageFile
        : null;
      entries.push({ ...data, folderName: dirEnt.name, imageFile: imgFile });
    } catch {
      // bỏ qua thư mục hỏng
    }
  }

  // Sắp xếp: lỗi chưa sửa lên đầu, mới nhất trước
  entries.sort((a, b) => {
    if (a.status !== b.status) return a.status === 'open' ? -1 : 1;
    const da = String(a.inputPayload?.date || a.inputPayload?.msg_date || a.lastSeenAt || '');
    const db = String(b.inputPayload?.date || b.inputPayload?.msg_date || b.lastSeenAt || '');
    return db.localeCompare(da);
  });

  const totalCount = entries.length;
  const openCount = entries.filter((e) => e.status !== 'fixed').length;
  const fixedCount = entries.filter((e) => e.status === 'fixed').length;
  const withImageCount = entries.filter((e) => Boolean(e.imageFile)).length;
  const feedbackCount = entries.filter(
    (e) => String(e.category || '').startsWith('user_feedback')
      || String(e.caseKey || '').startsWith('uf_')
      || String(e.sourceModule || '').startsWith('user_feedback')
  ).length;

  const rowsHtml = entries.map((e, idx) => {
    const p = e.inputPayload || {};
    const dateStr = `${p.date || p.msg_date || 'Không rõ'} ${p.time || p.msg_time || ''}`.trim();
    const sender = p.sender || p.source || 'Không rõ';
    const plate = p.plateNumber || p.plate_number || '—';
    const waste = p.wasteName || p.waste_name || '—';
    const extracted = p.extractedSummary || (p.weight != null ? `${p.weight} kg` : 'Chưa trích xuất');
    const claudeText = p.claudeResult ? `<div class="sub"><b>Claude:</b> ${escapeHtml(p.claudeResult)}</div>` : '';
    const rawMsg = p.text || p.note || '';
    const isFeedback = String(e.category || '').startsWith('user_feedback')
      || String(e.caseKey || '').startsWith('uf_')
      || String(e.sourceModule || '').startsWith('user_feedback');
    const imgRel = e.imageFile ? `${encodeURIComponent(e.folderName)}/${encodeURIComponent(e.imageFile)}` : '';
    const folderRel = encodeURIComponent(e.folderName);
    const statusBadge = e.status === 'fixed'
      ? '<span class="badge fixed">Đã sửa</span>'
      : '<span class="badge open">Cần kiểm tra</span>';

    const imgCell = imgRel
      ? `<a href="${imgRel}" onclick="openZoom('${imgRel}', '${escapeHtml(dateStr)} — ${escapeHtml(sender)}'); return false;" title="Bấm để phóng to ảnh phiếu">
           <img src="${imgRel}" alt="Ảnh phiếu" class="thumb" loading="lazy" />
         </a>`
      : '<div class="no-img">Không có ảnh</div>';

    return `
      <tr class="case-row" data-status="${escapeHtml(e.status || 'open')}" data-hasimg="${imgRel ? '1' : '0'}" data-feedback="${isFeedback ? '1' : '0'}">
        <td class="col-idx">${idx + 1}</td>
        <td class="col-img">${imgCell}</td>
        <td>
          <div><b>${escapeHtml(dateStr)}</b></div>
          <div class="sub">${escapeHtml(sender)}</div>
          <div class="sub">Xe: <b>${escapeHtml(plate)}</b></div>
          <div class="sub mono">${escapeHtml(getCleanMsgId(e.msgId || e.caseKey))}</div>
        </td>
        <td>
          <div><span class="cat">${escapeHtml(e.categoryLabel || e.category)}</span> ${statusBadge}</div>
          <div class="err-box">${escapeHtml(e.errorMessage)}</div>
          ${e.expectedBehavior ? `<div class="sub"><b>Kỳ vọng chuẩn:</b> ${escapeHtml(e.expectedBehavior)}</div>` : ''}
          ${rawMsg ? `<div class="sub"><b>Tin nhắn / Góp ý:</b> ${escapeHtml(rawMsg)}</div>` : ''}
        </td>
        <td>
          <div><b>Chất thải:</b> ${escapeHtml(waste)}</div>
          <div><b>Bot đọc:</b> ${escapeHtml(extracted)}</div>
          ${claudeText}
          <div class="actions">
            <a href="${folderRel}/chi_tiet_loi.txt" target="_blank">📄 Chi tiết (.txt)</a>
            <a href="${folderRel}/" target="_blank">📁 Mở thư mục</a>
          </div>
        </td>
      </tr>
    `;
  }).join('\n');

  const html = `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8" />
  <title>Hồ sơ các trường hợp lỗi kèm ảnh phiếu — WhatsApp1</title>
  <style>
    body { font-family: 'Segoe UI', Arial, sans-serif; margin: 0; background: #f4f6f9; color: #1f2937; }
    header { background: #1e293b; color: #fff; padding: 18px 28px; }
    header h1 { margin: 0 0 6px 0; font-size: 20px; }
    header p { margin: 0; color: #cbd5e1; font-size: 13px; }
    .container { max-width: 1440px; margin: 20px auto; padding: 0 20px 40px; }
    .stats { display: flex; gap: 14px; flex-wrap: wrap; margin-bottom: 16px; }
    .card { background: #fff; border-radius: 8px; padding: 12px 18px; box-shadow: 0 1px 3px rgba(0,0,0,.08); min-width: 160px; }
    .card .num { font-size: 24px; font-weight: 700; color: #0f172a; }
    .card .lbl { font-size: 12px; color: #64748b; }
    .filters { margin-bottom: 14px; display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
    .filters button { border: 1px solid #cbd5e1; background: #fff; padding: 7px 14px; border-radius: 6px; cursor: pointer; font-weight: 600; font-size: 13px; }
    .filters button.active { background: #2563eb; color: #fff; border-color: #2563eb; }
    .filters input { margin-left: auto; padding: 7px 12px; border: 1px solid #cbd5e1; border-radius: 6px; min-width: 260px; font-size: 13px; }
    table { width: 100%; border-collapse: collapse; background: #fff; border-radius: 8px; overflow: hidden; box-shadow: 0 1px 4px rgba(0,0,0,.08); }
    th { background: #e2e8f0; text-align: left; padding: 10px 12px; font-size: 13px; color: #334155; }
    td { padding: 12px; border-top: 1px solid #e2e8f0; vertical-align: top; font-size: 13px; }
    .col-idx { width: 36px; text-align: center; font-weight: 600; color: #64748b; }
    .col-img { width: 190px; }
    .thumb { width: 175px; max-height: 150px; object-fit: cover; border-radius: 6px; border: 1px solid #cbd5e1; cursor: zoom-in; display: block; }
    .no-img { width: 175px; height: 90px; background: #f1f5f9; border: 1px dashed #cbd5e1; border-radius: 6px; display: flex; align-items: center; justify-content: center; color: #94a3b8; font-size: 12px; text-align: center; padding: 6px; box-sizing: border-box; }
    .sub { color: #475569; font-size: 12px; margin-top: 4px; }
    .mono { font-family: Consolas, monospace; font-size: 11px; color: #64748b; }
    .cat { display: inline-block; background: #eff6ff; color: #1d4ed8; padding: 2px 8px; border-radius: 4px; font-weight: 600; font-size: 12px; }
    .badge { display: inline-block; padding: 2px 8px; border-radius: 4px; font-weight: 600; font-size: 11px; margin-left: 4px; }
    .badge.open { background: #fef2f2; color: #b91c1c; }
    .badge.fixed { background: #ecfdf5; color: #047857; }
    .err-box { margin-top: 6px; background: #fff7ed; border-left: 3px solid #ea580c; padding: 6px 10px; white-space: pre-wrap; color: #7c2d12; font-size: 12.5px; }
    .actions { margin-top: 8px; display: flex; gap: 10px; }
    .actions a { font-size: 12px; color: #2563eb; text-decoration: none; font-weight: 600; }
    .actions a:hover { text-decoration: underline; }
    #zoomModal { display: none; position: fixed; inset: 0; background: rgba(0,0,0,.85); z-index: 9999; align-items: center; justify-content: center; flex-direction: column; padding: 20px; }
    #zoomModal img { max-width: 92vw; max-height: 85vh; border-radius: 6px; background: #fff; }
    #zoomModal .cap { color: #fff; margin-top: 10px; font-size: 14px; }
  </style>
</head>
<body>
  <header>
    <h1>📁 HỒ SƠ CÁC TRƯỜNG HỢP LỖI & CẦN ĐỐI CHIẾU KÈM ẢNH PHIẾU</h1>
    <p>Cập nhật lúc: ${escapeHtml(new Date().toLocaleString('vi-VN'))} — Bấm trực tiếp vào ảnh phiếu để phóng to đối chiếu chữ viết tay & số liệu bot đọc.</p>
  </header>
  <div class="container">
    <div class="stats">
      <div class="card"><div class="num">${totalCount}</div><div class="lbl">Tổng hồ sơ đã ghi nhận</div></div>
      <div class="card"><div class="num" style="color:#b91c1c">${openCount}</div><div class="lbl">Cần kiểm tra / Chưa sửa</div></div>
      <div class="card"><div class="num" style="color:#047857">${fixedCount}</div><div class="lbl">Đã khắc phục</div></div>
      <div class="card"><div class="num" style="color:#2563eb">${withImageCount}</div><div class="lbl">Hồ sơ có ảnh phiếu gốc</div></div>
    </div>
    <div class="filters">
      <button class="active" onclick="setFilter('all', this)">Tất cả (${totalCount})</button>
      <button onclick="setFilter('open', this)">Cần kiểm tra (${openCount})</button>
      <button onclick="setFilter('feedback', this)">Góp ý người dùng (${feedbackCount})</button>
      <button onclick="setFilter('hasimg', this)">Có ảnh phiếu (${withImageCount})</button>
      <button onclick="setFilter('fixed', this)">Đã sửa (${fixedCount})</button>
      <input type="text" id="searchBox" placeholder="Tìm theo ngày, xe, công ty, lỗi, Msg ID..." oninput="applyFilters()" />
    </div>
    <table>
      <thead>
        <tr>
          <th>#</th>
          <th>Ảnh phiếu gốc</th>
          <th>Thời gian / Xe / Nguồn</th>
          <th>Loại lỗi & Lý do chi tiết</th>
          <th>Kết quả bot đọc & Hồ sơ</th>
        </tr>
      </thead>
      <tbody>
        ${rowsHtml || '<tr><td colspan="5" style="text-align:center;padding:30px;color:#64748b;">Chưa có trường hợp lỗi nào được ghi nhận.</td></tr>'}
      </tbody>
    </table>
  </div>
  <div id="zoomModal" onclick="this.style.display='none'">
    <img id="zoomImg" src="" alt="Phóng to ảnh phiếu" />
    <div class="cap" id="zoomCap"></div>
  </div>
  <script>
    let currentFilter = 'all';
    function setFilter(mode, btn) {
      currentFilter = mode;
      document.querySelectorAll('.filters button').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      applyFilters();
    }
    function applyFilters() {
      const q = (document.getElementById('searchBox').value || '').toLowerCase();
      document.querySelectorAll('tr.case-row').forEach(tr => {
        const st = tr.getAttribute('data-status');
        const hasImg = tr.getAttribute('data-hasimg');
        const isFb = tr.getAttribute('data-feedback');
        const txt = tr.innerText.toLowerCase();
        let ok = true;
        if (currentFilter === 'open' && st === 'fixed') ok = false;
        if (currentFilter === 'fixed' && st !== 'fixed') ok = false;
        if (currentFilter === 'feedback' && isFb !== '1') ok = false;
        if (currentFilter === 'hasimg' && hasImg !== '1') ok = false;
        if (q && !txt.includes(q)) ok = false;
        tr.style.display = ok ? '' : 'none';
      });
    }
    function openZoom(src, cap) {
      document.getElementById('zoomImg').src = src;
      document.getElementById('zoomCap').textContent = cap;
      document.getElementById('zoomModal').style.display = 'flex';
    }
  </script>
</body>
</html>`;

  const htmlPath = path.join(galleryDir, 'DANH_SACH_LOI.html');
  fs.writeFileSync(htmlPath, html, 'utf8');
  return htmlPath;
}

/**
 * Ghi nhận một trường hợp bị lỗi vào SQLite và (nếu có fixtureDir / galleryDir) đóng gói thư mục kèm ảnh phiếu gốc.
 * Hàm được bọc an toàn: tuyệt đối không ném lỗi làm sập luồng chính.
 */
export function recordFailedCase(db, options = {}) {
  try {
    if (!db) return null;
    ensureFailedCasesTable(db);

    const category = String(options.category || 'runtime_error');
    const sourceModule = String(options.sourceModule || 'unknown');
    const msgId = options.msgId ? String(options.msgId) : null;
    const errObj = options.error instanceof Error ? options.error : null;
    const errorMessage = errObj
      ? errObj.message
      : String(options.errorMessage || options.error || 'Unknown error');
    const errorStack = errObj?.stack ? String(errObj.stack).slice(0, 4000) : (options.errorStack || null);

    const imageSource = resolveCaseImageSource(options.inputPayload || {}, options.imagesDir || null);
    const sanitizedPayload = sanitizeInputPayload(options.inputPayload || {});
    const payloadJson = JSON.stringify(sanitizedPayload);
    const expectedBehavior = options.expectedBehavior ? String(options.expectedBehavior) : null;
    const regressionTestFile = options.regressionTestFile ? String(options.regressionTestFile) : null;

    const caseKey = options.caseKey || buildCaseKey({ category, sourceModule, msgId, errorMessage });

    const existing = db.prepare('SELECT id, status, occurrence_count FROM failed_cases WHERE case_key = ?').get(caseKey);

    if (existing) {
      const nextStatus = existing.status === 'fixed' ? 'open' : existing.status;
      db.prepare(`
        UPDATE failed_cases
        SET occurrence_count = occurrence_count + 1,
            last_seen_at = CURRENT_TIMESTAMP,
            error_message = ?,
            error_stack = ?,
            input_payload = ?,
            status = ?,
            fixed_at = CASE WHEN ? = 'open' THEN NULL ELSE fixed_at END
        WHERE case_key = ?
      `).run(errorMessage, errorStack, payloadJson, nextStatus, nextStatus, caseKey);
    } else {
      db.prepare(`
        INSERT INTO failed_cases (
          case_key, category, source_module, msg_id, error_message, error_stack,
          input_payload, expected_behavior, status, regression_test_file
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)
      `).run(
        caseKey,
        category,
        sourceModule,
        msgId,
        errorMessage,
        errorStack,
        payloadJson,
        expectedBehavior,
        regressionTestFile
      );
    }

    const savedRow = db.prepare('SELECT * FROM failed_cases WHERE case_key = ?').get(caseKey);

    if (options.fixtureDir) {
      writeSingleFixtureFile(savedRow, options.fixtureDir);
    }

    if (options.galleryDir) {
      writeErrorCaseBundle(savedRow, options.galleryDir, imageSource);
      buildErrorGalleryHtml(options.galleryDir);
    }

    return caseKey;
  } catch (internalErr) {
    console.warn('[failed_cases] Không thể ghi nhận ca lỗi:', internalErr.message);
    return null;
  }
}

function writeSingleFixtureFile(row, fixtureDir) {
  if (!row || !fixtureDir) return null;
  fs.mkdirSync(fixtureDir, { recursive: true });
  const filePath = path.join(fixtureDir, `${row.case_key}.json`);
  let parsedPayload = {};
  try {
    parsedPayload = row.input_payload ? JSON.parse(row.input_payload) : {};
  } catch {
    parsedPayload = { raw: row.input_payload };
  }

  const fixtureObj = {
    caseKey: row.case_key,
    category: row.category,
    sourceModule: row.source_module,
    msgId: row.msg_id,
    errorMessage: row.error_message,
    inputPayload: parsedPayload,
    expectedBehavior: row.expected_behavior,
    status: row.status,
    occurrenceCount: row.occurrence_count,
    firstSeenAt: row.first_seen_at,
    lastSeenAt: row.last_seen_at,
    regressionTestFile: row.regression_test_file,
  };
  fs.writeFileSync(filePath, JSON.stringify(fixtureObj, null, 2), 'utf8');
  return filePath;
}

/**
 * Truy vấn danh sách các ca lỗi đã ghi nhận.
 */
export function listFailedCases(db, { status = null, category = null } = {}) {
  if (!db) return [];
  ensureFailedCasesTable(db);
  const where = [];
  const params = [];
  if (status) {
    where.push('status = ?');
    params.push(status);
  }
  if (category) {
    where.push('category = ?');
    params.push(category);
  }
  const sql = `SELECT * FROM failed_cases ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id ASC`;
  return db.prepare(sql).all(...params);
}

/**
 * Xuất các ca lỗi từ SQLite thành file JSON fixture để chạy hồi quy độc lập (offline).
 */
export function exportFailedCasesToFixtures(db, fixtureDir, { status = null } = {}) {
  const rows = listFailedCases(db, { status });
  const files = [];
  for (const r of rows) {
    const f = writeSingleFixtureFile(r, fixtureDir);
    if (f) files.push(f);
  }
  return files;
}

/**
 * Đánh dấu ca lỗi đã được khắc phục.
 */
export function markFailedCaseFixed(db, caseKey, replayResult = 'PASS') {
  if (!db || !caseKey) return false;
  ensureFailedCasesTable(db);
  const res = db.prepare(`
    UPDATE failed_cases
    SET status = 'fixed',
        fixed_at = CURRENT_TIMESTAMP,
        last_replayed_at = CURRENT_TIMESTAMP,
        last_replay_result = ?
    WHERE case_key = ?
  `).run(String(replayResult), caseKey);
  return res.changes > 0;
}

/**
 * Chạy lại (Replay) các ca lỗi đã lưu để xác minh code hiện tại đã khắc phục được hay chưa.
 */
export async function replayFailedCases(db, handlersByCategory = {}, options = {}) {
  if (!db) {
    return { total: 0, passed: 0, failed: 0, skipped: 0, results: [] };
  }
  ensureFailedCasesTable(db);

  const filterStatus = options.status !== undefined ? options.status : 'open';
  const cases = listFailedCases(db, { status: filterStatus });
  const results = [];
  let passed = 0;
  let failed = 0;
  let skipped = 0;

  for (const c of cases) {
    const handler = handlersByCategory[c.category] || handlersByCategory[c.source_module] || handlersByCategory['*'];
    if (typeof handler !== 'function') {
      skipped++;
      results.push({ caseKey: c.case_key, category: c.category, status: 'SKIPPED', reason: 'Không có handler replay phù hợp' });
      continue;
    }

    let payload = {};
    try {
      payload = c.input_payload ? JSON.parse(c.input_payload) : {};
    } catch {
      payload = {};
    }

    try {
      const outcome = await handler(payload, c);
      if (outcome && outcome.ok === false) {
        throw new Error(outcome.reason || 'Replay trả về ok=false');
      }

      passed++;
      if (options.autoMarkFixed) {
        markFailedCaseFixed(db, c.case_key, 'PASS');
      } else {
        db.prepare(`
          UPDATE failed_cases
          SET last_replayed_at = CURRENT_TIMESTAMP,
              last_replay_result = 'PASS'
          WHERE case_key = ?
        `).run(c.case_key);
      }
      results.push({ caseKey: c.case_key, category: c.category, status: 'PASS', outcome });
    } catch (err) {
      failed++;
      const failText = `FAIL: ${err.message}`.slice(0, 500);
      db.prepare(`
        UPDATE failed_cases
        SET status = 'open',
            fixed_at = NULL,
            last_replayed_at = CURRENT_TIMESTAMP,
            last_replay_result = ?
        WHERE case_key = ?
      `).run(failText, c.case_key);
      results.push({ caseKey: c.case_key, category: c.category, status: 'FAIL', error: err.message });
    }
  }

  return { total: cases.length, passed, failed, skipped, results };
}
