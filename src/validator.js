// src/validator.js - Kiểm tra hợp lệ (Rule-based Validation) + So sánh chéo + Ghi file can_xem_lai_2.xlsx
import ExcelJS from 'exceljs';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { parseVnNumber, normalizePlate } from './formatters.js';

export function runRuleValidation({ header, entries }) {
  const reasons = [];

  if (!header?.date) {
    if (header?.doc_type && header.doc_type !== 'text') {
      reasons.push('Không đọc được ngày tháng trên chứng từ (đã dùng ngày tin nhắn thay thế)');
    }
  } else {
    const d = new Date(header.date);
    if (!Number.isFinite(d.getTime())) {
      reasons.push(`Định dạng ngày không hợp lệ: "${header.date}"`);
    } else {
      const now = new Date();
      if (d.getTime() > now.getTime() + 24 * 3600 * 1000) {
        reasons.push(`Ngày trên chứng từ nằm trong tương lai: ${header.date}`);
      }
    }
  }

  for (let i = 0; i < (entries || []).length; i++) {
    const entry = entries[i];
    const label = entries.length > 1 ? ` (dòng ${i + 1})` : '';

    const w = parseVnNumber(entry.weight_kg, {
      docType: header?.doc_type,
      source: header?.source,
      wasteType: entry.waste_type,
    });

    if (w === null) {
      const rawTxt = entry.raw_weight_text ? ` (ghi: "${entry.raw_weight_text}")` : '';
      reasons.push(`Không đọc được chắc chắn số kg${label}${rawTxt}`);
    } else {
      if (w > 50000) {
        reasons.push(`Khối lượng bất thường quá cao${label}: ${w} kg`);
      }
      if (w < 10 && header?.doc_type !== 'text') {
        reasons.push(`Khối lượng bất thường quá thấp${label}: ${w} kg`);
      }
    }

    if (entry.row_needs_review) {
      reasons.push(`Dòng ${i + 1} cần kiểm tra lại số viết tay${entry.note ? `: ${entry.note}` : ''}`);
    }

    if (entry.license_plate) {
      const plate = normalizePlate(entry.license_plate);
      const vnPlateRe = /^\d{2}[A-Z]{1,2}\d?-\d{4,5}$/;
      if (!vnPlateRe.test(plate)) {
        reasons.push(`Biển số xe không đúng chuẩn VN${label}: "${entry.license_plate}"`);
      }
    }
  }

  return { suspicious: reasons.length > 0, reasons };
}

export function compareResults(geminiNormalized, claudeRaw) {
  if (!claudeRaw) return { match: true, diffs: [] };

  const diffs = [];
  const { header, entries } = geminiNormalized;

  if (claudeRaw.date && header?.date && claudeRaw.date !== header.date) {
    diffs.push(`Ngày: Gemini="${header.date}", Claude="${claudeRaw.date}"`);
  }

  const geminiTotal = (entries || []).reduce(
    (s, e) => s + (parseVnNumber(e.weight_kg, { docType: header?.doc_type }) || 0),
    0
  );
  const claudeTotal = (claudeRaw.entries || []).reduce(
    (s, e) => s + (parseVnNumber(e.weight_kg, { docType: claudeRaw.doc_type }) || 0),
    0
  );

  if (geminiTotal > 0 || claudeTotal > 0) {
    const diff = Math.abs(geminiTotal - claudeTotal);
    const pct = geminiTotal > 0 ? diff / geminiTotal : 1;
    if (pct > 0.02 || diff > 100) {
      diffs.push(
        `Tổng khối lượng lệch: Gemini=${geminiTotal.toLocaleString('vi-VN')} kg vs Claude=${claudeTotal.toLocaleString('vi-VN')} kg`
      );
    }
  }

  const geminiCount = (entries || []).length;
  const claudeCount = (claudeRaw.entries || []).length;
  if (geminiCount !== claudeCount && (geminiCount > 0 || claudeCount > 0)) {
    diffs.push(`Số dòng lệch: Gemini=${geminiCount}, Claude=${claudeCount}`);
  }

  return { match: diffs.length === 0, diffs };
}

const REVIEW_SHEET = 'Can xem lai';
const REVIEW_COLUMNS = [
  { header: 'Thời gian', key: 'detected_at', width: 20 },
  { header: 'Msg ID', key: 'msg_id', width: 28 },
  { header: 'File ảnh gốc', key: 'image_file', width: 35 },
  { header: 'Lý do cần kiểm tra', key: 'reason', width: 50 },
  { header: 'Gemini trích xuất', key: 'gemini_result', width: 50 },
  { header: 'Claude xác minh', key: 'claude_result', width: 45 },
  { header: 'Đã xem lại', key: 'reviewed', width: 14 },
];

export async function writeReviewLog({ msgId, imagePath, reasons, geminiNormalized, claudeRaw }) {
  const reviewPath = config.reviewExcelPath || path.join(path.dirname(config.excelPath), 'can_xem_lai_2.xlsx');
  fs.mkdirSync(path.dirname(reviewPath), { recursive: true });

  const wb = new ExcelJS.Workbook();
  let sheet;
  if (fs.existsSync(reviewPath)) {
    await wb.xlsx.readFile(reviewPath);
    sheet = wb.getWorksheet(REVIEW_SHEET);
    if (!sheet) sheet = wb.addWorksheet(REVIEW_SHEET);
  } else {
    sheet = wb.addWorksheet(REVIEW_SHEET);
  }

  if (sheet.rowCount === 0) {
    sheet.columns = REVIEW_COLUMNS;
    const hrow = sheet.getRow(1);
    hrow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    hrow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFC0392B' } };
    hrow.alignment = { vertical: 'middle', horizontal: 'center' };
    sheet.views = [{ state: 'frozen', ySplit: 1 }];
    sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: REVIEW_COLUMNS.length } };
  } else {
    sheet.columns = REVIEW_COLUMNS;
  }

  const geminiSummary =
    (geminiNormalized?.entries || [])
      .map((e, i) => {
        const parts = [];
        if (e.weight_kg != null) parts.push(`${e.weight_kg}kg`);
        else if (e.raw_weight_text) parts.push(`[Chưa rõ kg: "${e.raw_weight_text}"]`);
        if (e.license_plate) parts.push(e.license_plate);
        if (e.waste_type) parts.push(e.waste_type);
        return `[${i + 1}] ${parts.join(', ')}`;
      })
      .join('\n') || 'Không có entry';

  const claudeSummary = claudeRaw
    ? (claudeRaw.entries || [])
        .map((e, i) => {
          const parts = [];
          if (e.weight_kg != null) parts.push(`${e.weight_kg}kg`);
          if (e.license_plate) parts.push(e.license_plate);
          if (e.waste_type) parts.push(e.waste_type);
          return `[${i + 1}] ${parts.join(', ')}`;
        })
        .join('\n') || 'Không có entry'
    : 'Bỏ qua (không bật ANTHROPIC_API_KEY)';

  const imageName = imagePath ? path.basename(imagePath) : 'Tin nhắn văn bản';

  const row = sheet.addRow({
    detected_at: new Date().toLocaleString('vi-VN'),
    msg_id: String(msgId),
    image_file: imageName,
    reason: reasons.join('\n'),
    gemini_result: geminiSummary,
    claude_result: claudeSummary,
    reviewed: '',
  });
  row.alignment = { vertical: 'top', wrapText: true };
  row.height = Math.max(25, reasons.length * 18);

  await wb.xlsx.writeFile(reviewPath);
  console.log(`[validator] Đã ghi cảnh báo vào ${path.basename(reviewPath)}: msg ${msgId}`);
}
