// src/excel.js
// Module thao tác file Excel bằng exceljs: khởi tạo, ghi chứng từ, xử lý merged cells, đọc báo cáo

import ExcelJS from 'exceljs';
import fs from 'fs';
import path from 'path';
import { normalizeWeight } from './classifier.js';
import { normalizePlate } from './formatters.js';

// Cấu hình các cột tiêu chuẩn theo yêu cầu nghiệp vụ:
// Bỏ cột: D (Tên hợp đồng), J (Số chứng từ), K (Phương pháp xử lý), O (Thời gian gửi)
export const EXCEL_COLUMNS = [
  { header: 'STT', key: 'stt', width: 7 },
  { header: 'Ngày tiếp nhận', key: 'ngay', width: 15 },
  { header: 'Giờ', key: 'gio', width: 9 },
  { header: 'Công ty', key: 'congTy', width: 26 },
  { header: 'Tên chất thải', key: 'tenChatThai', width: 36 },
  { header: 'Mã CTNH', key: 'maCtnh', width: 14 },
  { header: 'Khối lượng (kg)', key: 'khoiLuong', width: 17 },
  { header: 'Biển số xe', key: 'bienSoXe', width: 15 },
  { header: 'Ghi chú', key: 'ghiChu', width: 32 },
  // Các cột kỹ thuật phục vụ Bot (được ẩn đi)
  { header: 'Loại chứng từ', key: 'loaiChungTu', width: 16, hidden: true },
  { header: 'Người gửi', key: 'nguoiGui', width: 18, hidden: true },
  { header: 'Msg ID (dedup)', key: 'msgId', width: 22, hidden: true },
];

const HEADER_FILL = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FF1F4E79' }, // Navy blue chuẩn
};

export const SUSPECT_YELLOW_FILL = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FFFFFF66' }, // Vàng nổi bật cho dòng nghi ngờ / cần kiểm tra lại
};

/**
 * Bôi vàng toàn bộ các ô trên một dòng Excel
 * @param {ExcelJS.Row} row
 */
export function applyYellowHighlightToRow(row) {
  if (!row) return;
  row.eachCell({ includeEmpty: true }, (cell) => {
    cell.fill = SUSPECT_YELLOW_FILL;
  });
}

const HEADER_FONT = {
  name: 'Times New Roman',
  size: 11,
  bold: true,
  color: { argb: 'FFFFFFFF' },
};

const THIN_BORDER = {
  top: { style: 'thin', color: { argb: 'FFD9D9D9' } },
  left: { style: 'thin', color: { argb: 'FFD9D9D9' } },
  bottom: { style: 'thin', color: { argb: 'FFD9D9D9' } },
  right: { style: 'thin', color: { argb: 'FFD9D9D9' } },
};

const ALIGN_CENTER = { vertical: 'middle', horizontal: 'center' };
const ALIGN_LEFT = { vertical: 'middle', horizontal: 'left' };
const ALIGN_RIGHT = { vertical: 'middle', horizontal: 'right' };

/**
 * Khởi tạo hoặc tải workbook Excel từ đĩa
 * @param {string} filePath
 * @returns {Promise<ExcelJS.Workbook>}
 */
export async function initExcel(filePath) {
  const workbook = new ExcelJS.Workbook();

  if (fs.existsSync(filePath)) {
    try {
      await workbook.xlsx.readFile(filePath);
      return workbook;
    } catch (err) {
      console.error(`❌ Lỗi đọc file Excel đã tồn tại (${filePath}): ${err.message}`);
      throw err;
    }
  }

  // Tạo mới worksheet "DuLieu"
  const ws = workbook.addWorksheet('DuLieu', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });

  ws.columns = EXCEL_COLUMNS;

  // Định dạng hàng tiêu đề (Row 1)
  const headerRow = ws.getRow(1);
  headerRow.height = 28;
  headerRow.eachCell((cell) => {
    cell.fill = HEADER_FILL;
    cell.font = HEADER_FONT;
    cell.alignment = ALIGN_CENTER;
    cell.border = THIN_BORDER;
  });
  headerRow.commit();

  await saveExcel(workbook, filePath);
  return workbook;
}

/**
 * Định dạng ngày về chuỗi DD/MM/YYYY chuẩn, hỗ trợ cả 2 chữ số năm (VD: 28/10/26 -> 28/10/2026)
 * @param {string|Date|number} val
 * @returns {string}
 */
export function formatDateToDMY(val) {
  if (!val) {
    const now = new Date();
    return `${String(now.getDate()).padStart(2, '0')}/${String(now.getMonth() + 1).padStart(2, '0')}/${now.getFullYear()}`;
  }

  if (val instanceof Date) {
    const d = String(val.getDate()).padStart(2, '0');
    const m = String(val.getMonth() + 1).padStart(2, '0');
    const y = val.getFullYear();
    return `${d}/${m}/${y}`;
  }

  const str = String(val).trim();

  // Khớp DD/MM/YY hoặc DD/MM/YYYY
  const dmyMatch = str.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})$/);
  if (dmyMatch) {
    const d = dmyMatch[1].padStart(2, '0');
    const m = dmyMatch[2].padStart(2, '0');
    let y = parseInt(dmyMatch[3], 10);
    if (y < 100) y += 2000;
    return `${d}/${m}/${y}`;
  }

  // Khớp YYYY-MM-DD
  const isoMatch = str.match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})/);
  if (isoMatch) {
    const y = isoMatch[1];
    const m = isoMatch[2].padStart(2, '0');
    const d = isoMatch[3].padStart(2, '0');
    return `${d}/${m}/${y}`;
  }

  return str;
}

/**
 * Chọn worksheet tiêu chuẩn dùng chung cho append, read, update và revoke.
 * Quy định:
 * - Nếu workbook có cả hai sheet "Chat thai" và "DuLieu", bắt buộc phải THROW, không được tự chọn.
 * - Ưu tiên "Chat thai", sau đó "DuLieu", sau đó sheet đầu tiên (nếu có).
 * @param {ExcelJS.Workbook} workbook
 * @param {boolean} [createIfEmpty=false]
 * @returns {ExcelJS.Worksheet}
 */
export function getWorkingWorksheet(workbook, createIfEmpty = false) {
  if (!workbook) {
    throw new Error('Workbook không hợp lệ.');
  }

  const wsChatThai = workbook.getWorksheet('Chat thai');
  const wsDuLieu = workbook.getWorksheet('DuLieu');

  if (wsChatThai && wsDuLieu) {
    throw new Error('Workbook không hợp lệ: Chứa đồng thời cả 2 sheet "Chat thai" và "DuLieu".');
  }

  let ws = wsChatThai || wsDuLieu;
  if (!ws) {
    if (workbook.worksheets && workbook.worksheets.length > 0) {
      ws = workbook.worksheets[0];
    } else if (createIfEmpty) {
      ws = workbook.addWorksheet('DuLieu');
      ws.columns = EXCEL_COLUMNS;
    }
  }

  return ws;
}

/**
 * Ghi thêm danh sách bản ghi vào worksheet bằng cách map đúng tên cột dòng 1
 * @param {ExcelJS.Workbook} workbook
 * @param {Array<object>} records
 * @returns {number} Số lượng bản ghi đã thêm
 */
export async function appendRecords(workbook, records) {
  if (!records || records.length === 0) return 0;

  const ws = getWorkingWorksheet(workbook, true);
  if (!ws) {
    throw new Error('Không thể xác định worksheet để ghi dữ liệu.');
  }

  // Đọc danh sách header ở dòng 1 để map cột linh hoạt
  const headerRow = ws.getRow(1);
  const headers = [];
  headerRow.eachCell({ includeEmpty: true }, (c, colNum) => {
    headers[colNum] = String(c.value?.text || c.value || '').trim();
  });

  const colStt = findColIndex(headers, ['stt'], 1);
  const colNgay = findColIndex(headers, ['ngày tiếp nhận', 'ngày', 'date'], 2);
  const colGio = findColIndex(headers, ['giờ', 'gio', 'time'], 3);
  const colHopDong = findColIndex(headers, ['tên hợp đồng', 'hợp đồng'], 0);
  const colCongTy = findColIndex(headers, ['công ty', 'chủ nguồn thải', 'nguồn thải', 'nguon thai', 'bên giao'], 0);
  const colTen = findColIndex(headers, ['tên chất thải', 'ten chat thai', 'chất thải'], 4);
  const colMa = findColIndex(headers, ['mã ctnh', 'mã'], 0);
  const colKhoiLuong = findColIndex(headers, ['khối lượng', 'khoi luong', 'kg', 'sl'], 7);
  const colBienSo = findColIndex(headers, ['biển số xe', 'bien so xe', 'biển số', 'xe'], 8);
  const colSoPhieu = findColIndex(headers, ['số chứng từ', 'số phiếu', 'phiếu'], 0);
  const colPPXL = findColIndex(headers, ['phương pháp xử lý', 'phương pháp'], 0);
  const colLoaiChungTu = findColIndex(headers, ['loại chứng từ'], 0);
  const colGhiChu = findColIndex(headers, ['ghi chú', 'ghi chu', 'tin nhắn gốc'], 0);
  const colNguoiGui = findColIndex(headers, ['người gửi', 'nguoi gui'], 0);
  const colThoiGian = findColIndex(headers, ['thời gian gửi', 'thời gian'], 0);
  let colMsgId = findColIndex(headers, ['msg id', 'id'], 0);
  if (!colMsgId) colMsgId = 12;

  // Thu thập các dòng đã tồn tại theo msgId để chống nhân đôi đúng từng chuyến (hỗ trợ biên bản nhiều dòng chung 1 msgId)
  const existingRowsByMsgId = new Map();
  const extractRowKeyMeta = (row) => {
    const rawMsg = colMsgId ? getSafeCellValue(row, colMsgId) : '';
    const strVal = String(rawMsg?.text || rawMsg || '').trim();
    if (!strVal) return null;
    const parts = strVal.split('_');
    const cleanId = parts.length >= 3 ? parts[2] : strVal;
    const plateVal = colBienSo ? String(getSafeCellValue(row, colBienSo) || '').trim() : '';
    const plateDigits = plateVal ? normalizePlate(plateVal).replace(/[^0-9]/g, '') : '';
    const dateISO = colNgay ? normalizeDateToISO(getSafeCellValue(row, colNgay)) : '';
    const wasteName = colTen ? String(getSafeCellValue(row, colTen) || '').trim().toLowerCase() : '';
    const rawWt = colKhoiLuong ? getSafeCellValue(row, colKhoiLuong) : '';
    const weightVal = String(rawWt?.text !== undefined ? rawWt.text : (rawWt ?? '')).trim();
    return { strVal, cleanId, plateDigits, dateISO, wasteName, weightVal };
  };

  ws.eachRow((r, rowNum) => {
    if (rowNum > 1) {
      const meta = extractRowKeyMeta(r);
      if (meta) {
        for (const k of new Set([meta.strVal, meta.cleanId])) {
          if (!existingRowsByMsgId.has(k)) existingRowsByMsgId.set(k, []);
          existingRowsByMsgId.get(k).push(meta);
        }
      }
    }
  });

  let addedCount = 0;

  // Xóa các dòng trống ở cuối nếu có (như dòng 144 trống)
  while (ws.rowCount > 1) {
    const lastR = ws.getRow(ws.rowCount);
    let hasVal = false;
    lastR.eachCell(() => { hasVal = true; });
    if (!hasVal) {
      ws.spliceRows(ws.rowCount, 1);
    } else {
      break;
    }
  }

  // Tìm STT lớn nhất hiện tại
  let maxStt = 0;
  ws.eachRow((r, rowNum) => {
    if (rowNum > 1) {
      const val = parseInt(r.getCell(colStt).value, 10);
      if (!isNaN(val) && val > maxStt) maxStt = val;
    }
  });

  for (const rec of records) {
    // Chống nhân đôi dòng đã tồn tại trên đĩa theo msgId + chi tiết chuyến (cho phép nhiều dòng khác xe/khối lượng trên cùng 1 ảnh)
    let rawId = '';
    let cleanId = '';
    const recPlateDigits = rec.plateNumber ? normalizePlate(rec.plateNumber).replace(/[^0-9]/g, '') : '';
    const recDateISO = rec.date ? normalizeDateToISO(rec.date) : '';
    const recWaste = String(rec.wasteName || '').trim().toLowerCase();
    const recWeight = String(rec.weight ?? '').trim();

    if (rec.msgId) {
      rawId = String(rec.msgId).trim();
      const parts = rawId.split('_');
      cleanId = parts.length >= 3 ? parts[2] : rawId;
      const existingList = existingRowsByMsgId.get(rawId) || existingRowsByMsgId.get(cleanId) || [];
      const isDuplicate = existingList.some((ex) => {
        if (!recPlateDigits && !recDateISO) {
          return ex.weightVal === recWeight || !ex.plateDigits;
        }
        const samePlate = !recPlateDigits || !ex.plateDigits || ex.plateDigits === recPlateDigits;
        const sameDate = !recDateISO || !ex.dateISO || ex.dateISO === recDateISO;
        const sameWaste = !recWaste || !ex.wasteName || ex.wasteName === recWaste;
        const sameWeight = ex.weightVal === recWeight;
        return samePlate && sameDate && sameWaste && sameWeight;
      });
      if (isDuplicate) {
        continue;
      }
    }

    maxStt++;
    const newRowNum = ws.rowCount + 1;
    const row = ws.getRow(newRowNum);

    row.getCell(colStt).value = maxStt;
    row.getCell(colNgay).value = formatDateToDMY(rec.date);
    row.getCell(colGio).value = rec.time || '';
    if (colHopDong) row.getCell(colHopDong).value = rec.contractName || rec.source || '';
    if (colCongTy) row.getCell(colCongTy).value = rec.company || rec.source || '';
    if (!colHopDong && !colCongTy) {
      // Fallback
      row.getCell(5).value = rec.source || '';
    }
    row.getCell(colTen).value = rec.wasteName || '';
    if (colMa) row.getCell(colMa).value = rec.wasteCode || '';
    row.getCell(colKhoiLuong).value = rec.weight; // Số nguyên hoặc "R450"
    if (typeof rec.weight === 'number') row.getCell(colKhoiLuong).numFmt = '#,##0';
    row.getCell(colBienSo).value = rec.plateNumber ? normalizePlate(rec.plateNumber) : '';
    if (colLoaiChungTu) row.getCell(colLoaiChungTu).value = rec.docType || '';
    if (colSoPhieu) row.getCell(colSoPhieu).value = rec.docNumber || '';
    if (colPPXL) row.getCell(colPPXL).value = rec.method || 'XLNT';
    if (colGhiChu) row.getCell(colGhiChu).value = rec.text || rec.note || '';
    if (colNguoiGui) row.getCell(colNguoiGui).value = rec.sender || '';
    if (colThoiGian) row.getCell(colThoiGian).value = `${formatDateToDMY(rec.date)} ${rec.time || ''}`.trim();
    if (colMsgId) row.getCell(colMsgId).value = rec.msgId || '';

    row.height = 22;

    const shouldHighlightYellow = Boolean(
      rec.highlightYellow || rec.suspect || rec.verified || rec.needsReview || rec.isConfirmedFromTelegram
    );

    row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
      cell.border = THIN_BORDER;
      if (shouldHighlightYellow) {
        cell.fill = SUSPECT_YELLOW_FILL;
      }
      if ([colStt, colNgay, colGio, colBienSo, colLoaiChungTu].includes(colNumber)) {
        cell.alignment = ALIGN_CENTER;
      } else if (colNumber === colKhoiLuong) {
        cell.alignment = ALIGN_RIGHT;
      } else {
        cell.alignment = ALIGN_LEFT;
      }
    });

    row.commit();
    addedCount++;

    if (cleanId) {
      const addedMeta = {
        strVal: rawId,
        cleanId,
        plateDigits: recPlateDigits,
        dateISO: recDateISO,
        wasteName: recWaste,
        weightVal: recWeight,
      };
      for (const k of new Set([rawId, cleanId])) {
        if (!existingRowsByMsgId.has(k)) existingRowsByMsgId.set(k, []);
        existingRowsByMsgId.get(k).push(addedMeta);
      }
    }
  }

  return addedCount;
}

/**
 * Lưu file Excel với cơ chế retry nếu bị khoá bởi ứng dụng khác (VD: Excel đang mở)
 * @param {ExcelJS.Workbook} workbook
 * @param {string} filePath
 */
export async function saveExcel(workbook, filePath) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const maxRetries = 3;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      await workbook.xlsx.writeFile(filePath);
      syncDesktopExcel(filePath);
      return;
    } catch (err) {
      if (err.code === 'EBUSY' || err.code === 'EPERM') {
        console.warn(`[Excel] File đang mở hoặc bị khoá (lần ${attempt}/${maxRetries}), đợi 2s...`);
        if (attempt === maxRetries) {
          throw err;
        }
        await new Promise((r) => setTimeout(r, 2000));
      } else {
        throw err;
      }
    }
  }
}

/**
 * Đồng bộ file Excel sang Desktop người dùng mỗi khi cập nhật
 * @param {string} filePath
 */
export function syncDesktopExcel(filePath) {
  try {
    if (!filePath || typeof filePath !== 'string') return;
    const norm = path.resolve(filePath).toLowerCase();
    // TUYỆT ĐỐI KHÔNG sync file test hoặc file trong thư mục test / temp / scratch ra Desktop
    if (norm.includes('test') || norm.includes('temp') || norm.includes('scratch')) {
      return;
    }
    const desktopDir = path.join(process.env.USERPROFILE || 'C:\\Users\\LENOVO', 'Desktop');
    if (fs.existsSync(desktopDir) && fs.existsSync(filePath)) {
      const targetDesktopFile = path.join(desktopDir, 'Theo_doi_nuoc_thai_ve.xlsx');
      fs.copyFileSync(filePath, targetDesktopFile);

      // Tự động dọn dẹp file cũ XEM-SO-LIEU-CHAT-THAI.xlsx nếu còn sót lại trên Desktop
      const oldDesktopFile = path.join(desktopDir, 'XEM-SO-LIEU-CHAT-THAI.xlsx');
      if (fs.existsSync(oldDesktopFile)) {
        try { fs.unlinkSync(oldDesktopFile); } catch {}
      }
    }
  } catch (e) {
    // Không làm gián đoạn chương trình nếu file trên desktop đang mở bởi người dùng
  }
}

/**
 * Đánh dấu bản ghi đã bị thu hồi trong file Excel
 * - Tìm theo msgId (hoặc cleanId)
 * - Đổi giá trị Khối lượng thành "TH [cũ]" (hoặc gạch ngang)
 * - Đổi định dạng chữ sang màu đỏ và gạch ngang (strike-through)
 * - Thêm ghi chú vào cột Ghi chú
 * @param {string} filePath
 * @param {string} msgId
 * @param {string} reason
 * @returns {Promise<object|null>} Thông tin dòng đã thu hồi hoặc null nếu không tìm thấy
 */
export async function revokeRecordInExcel(filePath, msgId, reason = 'Lái xe thu hồi tin nhắn trên WhatsApp') {
  if (!fs.existsSync(filePath) || !msgId) return null;

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(filePath);

  const ws = getWorkingWorksheet(workbook);
  if (!ws) return null;

  const headerRow = ws.getRow(1);
  const headers = [];
  headerRow.eachCell({ includeEmpty: true }, (c, colNum) => {
    headers[colNum] = String(c.value?.text || c.value || '').trim();
  });

  const colNgay = findColIndex(headers, ['ngày tiếp nhận', 'ngày', 'date'], 2);
  const colGio = findColIndex(headers, ['giờ', 'gio', 'time'], 3);
  const colCongTy = findColIndex(headers, ['công ty', 'chủ nguồn thải', 'nguồn thải', 'nguon thai', 'bên giao'], 4);
  const colTen = findColIndex(headers, ['tên chất thải', 'ten chat thai', 'chất thải'], 5);
  const colKhoiLuong = findColIndex(headers, ['khối lượng', 'khoi luong', 'kg', 'sl'], 7);
  const colBienSo = findColIndex(headers, ['biển số xe', 'bien so xe', 'biển số', 'xe'], 8);
  const colGhiChu = findColIndex(headers, ['ghi chú', 'ghi chu', 'tin nhắn gốc'], 9);
  const colMsgId = findColIndex(headers, ['msg id', 'id'], 12);

  const cleanTargetId = String(msgId).split('_').length >= 3 ? String(msgId).split('_')[2] : String(msgId);

  let revokedInfo = null;

  ws.eachRow((row, rowNumber) => {
    if (rowNumber <= 1) return;

    const rowMsgId = colMsgId ? String(getSafeCellValue(row, colMsgId) || '').trim() : '';
    const cleanRowId = rowMsgId.split('_').length >= 3 ? rowMsgId.split('_')[2] : rowMsgId;

    if (rowMsgId && (rowMsgId === msgId || cleanRowId === cleanTargetId)) {
      const oldWeight = getSafeCellValue(row, colKhoiLuong);
      const oldWeightStr = String(oldWeight?.text || oldWeight || '').trim();
      const oldNote = colGhiChu ? String(getSafeCellValue(row, colGhiChu) || '').trim() : '';
      const rawCongTy = colCongTy ? getSafeCellValue(row, colCongTy) : '';
      const source = rawCongTy ? String(rawCongTy?.text || rawCongTy).trim() : (getSafeCellValue(row, 4) ? String(getSafeCellValue(row, 4)).trim() : '');

      revokedInfo = {
        rowNumber,
        date: parseDateSafe(getSafeCellValue(row, colNgay)),
        time: getSafeCellValue(row, colGio),
        wasteName: getSafeCellValue(row, colTen),
        source,
        oldWeight: oldWeightStr,
        plateNumber: getSafeCellValue(row, colBienSo),
      };

      // Đổi khối lượng thành "TH [oldWeight]" nếu chưa có TH
      if (!oldWeightStr.startsWith('TH')) {
        row.getCell(colKhoiLuong).value = `TH ${oldWeightStr}`;
      }

      // Đổi ghi chú
      const newNote = oldNote
        ? `${oldNote} | [ĐÃ THU HỒI: ${reason}]`
        : `[ĐÃ THU HỒI: ${reason}]`;
      if (colGhiChu) {
        row.getCell(colGhiChu).value = newNote;
      }

      // Tô màu đỏ + gạch ngang (strike-through)
      row.eachCell({ includeEmpty: false }, (cell) => {
        cell.font = {
          name: 'Calibri',
          size: 11,
          strike: true,
          color: { argb: 'FFCC0000' }, // Chữ đỏ gạch ngang
        };
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: 'FFFFECEC' }, // Nền hồng nhạt cảnh báo
        };
      });

      row.commit();
    }
  });

  if (revokedInfo) {
    await saveExcel(workbook, filePath);
    syncDesktopExcel(filePath);
  }

  return revokedInfo;
}

/**
 * Chuẩn hóa chuỗi ngày bất kỳ về định dạng ISO YYYY-MM-DD để so khớp chính xác
 * @param {any} dateVal
 * @returns {string}
 */
export function normalizeDateToISO(dateVal) {
  if (!dateVal) return '';
  const dStr = parseDateSafe(dateVal) || String(dateVal).trim();
  // Khớp YYYY-MM-DD
  const isoMatch = dStr.match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})/);
  if (isoMatch) {
    return `${isoMatch[1]}-${String(isoMatch[2]).padStart(2, '0')}-${String(isoMatch[3]).padStart(2, '0')}`;
  }
  // Khớp DD/MM/YYYY hoặc DD/MM/YY
  const dmyMatch = dStr.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})/);
  if (dmyMatch) {
    let y = parseInt(dmyMatch[3], 10);
    if (y < 100) y += 2000;
    return `${y}-${String(dmyMatch[2]).padStart(2, '0')}-${String(dmyMatch[1]).padStart(2, '0')}`;
  }
  return dStr;
}

/**
 * Tìm kiếm bản ghi trong Excel theo msgId hoặc biển số + ngày
 * @param {string} filePath
 * @param {object} criteria
 * @returns {Promise<object|null>}
 */
export async function findRecordInExcel(filePath, { msgId, plateNumber, tripDate, weight, wasteName } = {}) {
  if (!fs.existsSync(filePath)) return null;

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(filePath);

  const ws = getWorkingWorksheet(workbook);
  if (!ws) return null;

  const headerRow = ws.getRow(1);
  const headers = [];
  headerRow.eachCell({ includeEmpty: true }, (c, colNum) => {
    headers[colNum] = String(c.value?.text || c.value || '').trim();
  });

  const colNgay = findColIndex(headers, ['ngày tiếp nhận', 'ngày', 'date'], 2);
  const colTen = findColIndex(headers, ['tên chất thải', 'ten chat thai', 'chất thải'], 5);
  const colKhoiLuong = findColIndex(headers, ['khối lượng', 'khoi luong', 'kg', 'sl'], 7);
  const colBienSo = findColIndex(headers, ['biển số xe', 'bien so xe', 'biển số', 'xe'], 8);
  const colMsgId = findColIndex(headers, ['msg id', 'id'], 12);

  const cleanTargetId = msgId ? (String(msgId).split('_').length >= 3 ? String(msgId).split('_')[2] : String(msgId)) : '';
  const targetPlate = plateNumber ? normalizePlate(plateNumber).replace(/[^0-9]/g, '') : '';
  const normTargetDate = tripDate ? normalizeDateToISO(tripDate) : '';
  const targetWasteNorm = wasteName ? String(wasteName).trim().toLowerCase() : '';
  const hasTargetWeight = weight !== undefined && weight !== null && String(weight).trim() !== '';
  const targetWeightNum = hasTargetWeight ? parseInt(String(weight).replace(/\D/g, ''), 10) : NaN;

  let found = null;
  ws.eachRow((row, rowNumber) => {
    if (rowNumber <= 1 || found) return;

    const rowMsgId = colMsgId ? String(getSafeCellValue(row, colMsgId) || '').trim() : '';
    const cleanRowId = rowMsgId.split('_').length >= 3 ? rowMsgId.split('_')[2] : rowMsgId;
    const rowPlateRaw = String(getSafeCellValue(row, colBienSo) || '').trim();
    const rowPlateDigits = rowPlateRaw ? normalizePlate(rowPlateRaw).replace(/[^0-9]/g, '') : '';
    const rowDateISO = normalizeDateToISO(getSafeCellValue(row, colNgay));
    const rowWasteNorm = colTen ? String(getSafeCellValue(row, colTen) || '').trim().toLowerCase() : '';
    const rawWeight = getSafeCellValue(row, colKhoiLuong);
    const weightStr = String(rawWeight?.text || rawWeight || '').trim();
    const numWeight = parseInt(weightStr.replace(/\D/g, ''), 10);

    let matched = false;
    if (cleanTargetId && (rowMsgId === msgId || cleanRowId === cleanTargetId)) {
      const plateOk = !targetPlate || !rowPlateDigits || rowPlateDigits === targetPlate || rowPlateDigits.includes(targetPlate) || targetPlate.includes(rowPlateDigits);
      const dateOk = !normTargetDate || !rowDateISO || rowDateISO === normTargetDate;
      const wasteOk = !targetWasteNorm || !rowWasteNorm || rowWasteNorm === targetWasteNorm;
      const weightOk = !hasTargetWeight || isNaN(targetWeightNum) || numWeight === targetWeightNum;
      if (plateOk && dateOk && wasteOk && weightOk) {
        matched = true;
      }
    } else if (!cleanTargetId && targetPlate) {
      const dateOk = !normTargetDate || rowDateISO === normTargetDate;
      const wasteOk = !targetWasteNorm || !rowWasteNorm || rowWasteNorm === targetWasteNorm;
      const weightOk = !hasTargetWeight || isNaN(targetWeightNum) || numWeight === targetWeightNum;
      if (rowPlateDigits && rowPlateDigits.includes(targetPlate) && dateOk && wasteOk && weightOk) {
        matched = true;
      }
    }

    if (matched) {
      found = {
        rowNumber,
        msgId: rowMsgId,
        date: rowDateISO,
        weight: isNaN(numWeight) ? weightStr : numWeight,
        plateNumber: rowPlateRaw,
      };
    }
  });

  return found;
}

/**
 * Cập nhật khối lượng & ghi chú của một bản ghi trong Excel theo msgId hoặc biển số/ngày
 * @param {string} filePath
 * @param {object} params
 * @param {string} [params.msgId]
 * @param {string} [params.plateNumber]
 * @param {string} [params.tripDate]
 * @param {number|string} params.newWeight
 * @param {string} [params.newNote]
 * @param {string} [params.reason]
 * @returns {Promise<object|null>}
 */
export async function updateRecordInExcel(filePath, {
  msgId,
  plateNumber,
  source: targetSource,
  tripDate,
  tripTime,
  timeWindow,
  oldWeight: targetOldWeight,
  newWeight,
  newNote,
  highlightYellow = false,
  reason = '',
}) {
  if (!fs.existsSync(filePath)) return null;

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(filePath);

  const ws = getWorkingWorksheet(workbook);
  if (!ws) return null;

  const headerRow = ws.getRow(1);
  const headers = [];
  headerRow.eachCell({ includeEmpty: true }, (c, colNum) => {
    headers[colNum] = String(c.value?.text || c.value || '').trim();
  });

  const colNgay = findColIndex(headers, ['ngày tiếp nhận', 'ngày', 'date'], 2);
  const colGio = findColIndex(headers, ['giờ', 'gio', 'time'], 3);
  const colHopDong = findColIndex(headers, ['tên hợp đồng', 'hợp đồng'], 0);
  const colCongTy = findColIndex(headers, ['công ty', 'chủ nguồn thải', 'nguồn thải', 'nguon thai', 'bên giao'], 4);
  const colTen = findColIndex(headers, ['tên chất thải', 'ten chat thai', 'chất thải'], 5);
  const colKhoiLuong = findColIndex(headers, ['khối lượng', 'khoi luong', 'kg', 'sl'], 7);
  const colBienSo = findColIndex(headers, ['biển số xe', 'bien so xe', 'biển số', 'xe'], 8);
  const colGhiChu = findColIndex(headers, ['ghi chú', 'ghi chu', 'tin nhắn gốc'], 9);
  const colMsgId = findColIndex(headers, ['msg id', 'id'], 12);

  const cleanTargetId = msgId ? (String(msgId).split('_').length >= 3 ? String(msgId).split('_')[2] : String(msgId)) : '';
  const targetOldWeightNum = targetOldWeight ? parseInt(String(targetOldWeight).replace(/\D/g, ''), 10) : NaN;
  const targetSourceNorm = targetSource ? String(targetSource).trim().toLowerCase().replace(/\s+/g, ' ') : '';
  const targetTimeStr = tripTime ? String(tripTime).trim() : '';

  let updatedInfo = null;

  // Khi tìm theo tiêu chí (không có msgId), quét ngược từ dưới lên để ưu tiên sửa chuyến mới nhất
  const startRow = cleanTargetId ? 2 : ws.rowCount;
  const endRow = cleanTargetId ? ws.rowCount : 2;
  const step = cleanTargetId ? 1 : -1;

  for (let rowNumber = startRow; cleanTargetId ? rowNumber <= endRow : rowNumber >= endRow; rowNumber += step) {
    const row = ws.getRow(rowNumber);
    if (!row || !row.hasValues) continue;

    let matched = false;
    const rowMsgId = colMsgId ? String(getSafeCellValue(row, colMsgId) || '').trim() : '';
    const cleanRowId = rowMsgId.split('_').length >= 3 ? rowMsgId.split('_')[2] : rowMsgId;

    const rawHopDong = colHopDong ? getSafeCellValue(row, colHopDong) : '';
    const rawCongTy = colCongTy ? getSafeCellValue(row, colCongTy) : '';
    const rowSource = (rawCongTy ? String(rawCongTy?.text || rawCongTy).trim() : '') ||
      (rawHopDong ? String(rawHopDong?.text || rawHopDong).trim() : '') ||
      (getSafeCellValue(row, 4) ? String(getSafeCellValue(row, 4)).trim() : '');

    if (cleanTargetId && (rowMsgId === msgId || cleanRowId === cleanTargetId)) {
      matched = true;
    } else if (!cleanTargetId && (plateNumber || targetSourceNorm || tripDate || targetTimeStr)) {
      const rowPlate = normalizePlate(String(getSafeCellValue(row, colBienSo) || '')).replace(/[^0-9]/g, '');
      const targetPlate = plateNumber ? normalizePlate(String(plateNumber)).replace(/[^0-9]/g, '') : '';
      const plateOk = !targetPlate || (rowPlate && (rowPlate === targetPlate || rowPlate.includes(targetPlate)));

      const rowSourceNorm = rowSource.toLowerCase().replace(/\s+/g, ' ');
      const sourceOk = !targetSourceNorm || (rowSourceNorm && (
        rowSourceNorm.includes(targetSourceNorm) ||
        targetSourceNorm.includes(rowSourceNorm)
      ));

      const rowDateISO = normalizeDateToISO(getSafeCellValue(row, colNgay));
      const tripDateISO = tripDate ? normalizeDateToISO(tripDate) : '';
      const dateOk = !tripDateISO || rowDateISO === tripDateISO;

      const rawRowTime = getSafeCellValue(row, colGio);
      const rowTimeStr = String(rawRowTime?.text ?? rawRowTime ?? '').trim();
      const timeOk = !targetTimeStr || rowTimeStr === targetTimeStr || rowTimeStr.startsWith(targetTimeStr);

      let windowOk = true;
      if (Array.isArray(timeWindow) && timeWindow.length === 2) {
        const tm = rowTimeStr.match(/(\d{1,2}):(\d{2})/);
        if (tm) {
          const h = parseInt(tm[1], 10);
          windowOk = h >= timeWindow[0] && h <= timeWindow[1];
        }
      }

      const rawRowWeight = getSafeCellValue(row, colKhoiLuong);
      const rowWeightNum = parseInt(String(rawRowWeight?.text ?? rawRowWeight ?? '').replace(/\D/g, ''), 10);
      const oldWeightOk = isNaN(targetOldWeightNum) || rowWeightNum === targetOldWeightNum;

      if (plateOk && sourceOk && dateOk && timeOk && windowOk && oldWeightOk) {
        matched = true;
      }
    }

    if (matched && !updatedInfo) {
      const oldWeight = getSafeCellValue(row, colKhoiLuong);
      const oldNote = colGhiChu ? String(getSafeCellValue(row, colGhiChu) || '').trim() : '';

      updatedInfo = {
        rowNumber,
        msgId: rowMsgId,
        date: parseDateSafe(getSafeCellValue(row, colNgay)),
        time: getSafeCellValue(row, colGio),
        wasteName: getSafeCellValue(row, colTen),
        source: rowSource,
        oldWeight,
        newWeight,
        plateNumber: getSafeCellValue(row, colBienSo),
        highlightedYellow: Boolean(highlightYellow),
      };

      // Cập nhật khối lượng (số nguyên hoặc chuỗi)
      const parsedNum = typeof newWeight === 'number' ? newWeight : parseInt(String(newWeight).replace(/\D/g, ''), 10);
      row.getCell(colKhoiLuong).value = !isNaN(parsedNum) && !String(newWeight).startsWith('R') ? parsedNum : newWeight;

      // Cập nhật ghi chú
      if (colGhiChu && newNote) {
        if (!oldNote.includes(newNote)) {
          row.getCell(colGhiChu).value = oldNote ? `${oldNote} (${newNote})` : newNote;
        }
      }

      if (highlightYellow) {
        applyYellowHighlightToRow(row);
      }

      row.commit();
      break;
    }
  }

  if (updatedInfo) {
    await saveExcel(workbook, filePath);
    syncDesktopExcel(filePath);
  }

  return updatedInfo;
}

/**
 * Trích xuất an toàn giá trị ô Excel, xử lý Merged Cells
 * @param {ExcelJS.Row} row
 * @param {number} colNumber
 * @returns {any}
 */
export function getSafeCellValue(row, colNumber) {
  const cell = row.getCell(colNumber);
  if (cell.isMerged && cell.master) {
    return cell.master.value;
  }
  return cell.value;
}

/**
 * Chuyển đổi an toàn giá trị ô ngày sang chuỗi DD/MM/YYYY
 * @param {any} cellValue
 * @returns {string|null}
 */
export function parseDateSafe(cellValue) {
  if (cellValue == null) return null;

  if (cellValue instanceof Date) {
    return formatDateToDMY(cellValue);
  }

  if (typeof cellValue === 'number') {
    // Excel serial number
    const excelEpoch = new Date(1899, 11, 30);
    const dateObj = new Date(excelEpoch.getTime() + cellValue * 86400000);
    return formatDateToDMY(dateObj);
  }

  if (typeof cellValue === 'string') {
    return formatDateToDMY(cellValue);
  }

  if (typeof cellValue === 'object' && cellValue.text) {
    return formatDateToDMY(cellValue.text);
  }

  return null;
}

/**
 * Tìm chỉ số cột dựa theo danh sách từ khóa tiêu đề (header)
 * @param {Array<string>} headers
 * @param {Array<string>} keywords
 * @param {number} defaultCol
 * @returns {number}
 */
function findColIndex(headers, keywords, defaultCol) {
  for (let i = 1; i < headers.length; i++) {
    const h = (headers[i] || '').toLowerCase();
    for (const kw of keywords) {
      if (h.includes(kw.toLowerCase())) {
        return i;
      }
    }
  }
  return defaultCol;
}

/**
 * Đọc dữ liệu từ Excel để tính báo cáo theo khoảng ngày/giờ
 * Tự động phát hiện cột theo tên tiêu đề (hỗ trợ cả file cũ chat_thai_nguy_hai_2.xlsx và file mới)
 * Xử lý: ô gộp (merge cells), năm 2 chữ số, bỏ qua các ô rác có tiền tố "R"
 * @param {string} filePath
 * @param {Date} startDate
 * @param {Date} endDate
 * @returns {Promise<{ rows: Array, totalWaterWaste: number, totalTrips: number, entries: Array }>}
 */
export async function readExcelForReport(filePath, startDate, endDate) {
  if (!fs.existsSync(filePath)) {
    return { rows: [], totalWaterWaste: 0, totalTrips: 0, entries: [] };
  }

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(filePath);

  const ws = getWorkingWorksheet(workbook);
  if (!ws) {
    return { rows: [], totalWaterWaste: 0, totalTrips: 0, entries: [] };
  }

  // Đọc danh sách header ở dòng 1 để map cột linh hoạt
  const headerRow = ws.getRow(1);
  const headers = [];
  headerRow.eachCell({ includeEmpty: true }, (c, colNum) => {
    headers[colNum] = String(c.value?.text || c.value || '').trim();
  });

  const colNgay = findColIndex(headers, ['ngày tiếp nhận', 'ngày', 'date'], 2);
  const colGio = findColIndex(headers, ['giờ', 'gio', 'time'], 3);
  const colHopDong = findColIndex(headers, ['tên hợp đồng', 'hợp đồng'], 0);
  const colCongTy = findColIndex(headers, ['công ty', 'chủ nguồn thải', 'nguồn thải', 'nguon thai', 'bên giao'], 4);
  const colTen = findColIndex(headers, ['tên chất thải', 'ten chat thai', 'chất thải'], 5);
  const colKhoiLuong = findColIndex(headers, ['khối lượng', 'khoi luong', 'kg', 'sl'], 7);
  const colBienSo = findColIndex(headers, ['biển số xe', 'bien so xe', 'biển số', 'xe'], 8);
  const colGhiChu = findColIndex(headers, ['ghi chú', 'ghi chu', 'tin nhắn gốc'], 9);
  const colLoaiChungTu = findColIndex(headers, ['loại chứng từ'], 10);
  const colNguoiGui = findColIndex(headers, ['người gửi', 'nguoi gui'], 11);
  const colMsgId = findColIndex(headers, ['msg id', 'id'], 12);

  const rows = [];
  const entries = [];
  let totalWaterWaste = 0;
  let totalTrips = 0;

  ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (rowNumber <= 1) return; // Bỏ qua dòng tiêu đề

    const rawDate = getSafeCellValue(row, colNgay);
    const rawTime = getSafeCellValue(row, colGio);
    const wasteName = getSafeCellValue(row, colTen);
    const rawHopDong = colHopDong ? getSafeCellValue(row, colHopDong) : '';
    const rawCongTy = colCongTy ? getSafeCellValue(row, colCongTy) : '';
    const source = (rawCongTy ? String(rawCongTy?.text || rawCongTy).trim() : '') || (rawHopDong ? String(rawHopDong?.text || rawHopDong).trim() : '') || (getSafeCellValue(row, 4) ? String(getSafeCellValue(row, 4)).trim() : '');
    const rawWeight = getSafeCellValue(row, colKhoiLuong);
    const plate = getSafeCellValue(row, colBienSo);
    const docType = colLoaiChungTu ? getSafeCellValue(row, colLoaiChungTu) : '';
    const rawNote = colGhiChu ? getSafeCellValue(row, colGhiChu) : '';
    const note = rawNote ? String(rawNote?.text || rawNote).trim() : '';
    const sender = colNguoiGui ? getSafeCellValue(row, colNguoiGui) : '';
    const msgId = colMsgId ? getSafeCellValue(row, colMsgId) : '';

    const dateStr = parseDateSafe(rawDate);
    if (!dateStr) return;

    // Parse ngày & giờ thành đối tượng Date
    const parts = dateStr.split('/');
    if (parts.length < 3) return;
    const d = parseInt(parts[0], 10);
    const m = parseInt(parts[1], 10);
    let y = parseInt(parts[2], 10);
    if (y < 100) y += 2000;

    let hour = 0;
    let min = 0;
    let formattedTimeStr = '';

    const timeVal = rawTime?.text !== undefined ? rawTime.text : rawTime;

    if (timeVal instanceof Date) {
      hour = timeVal.getHours();
      min = timeVal.getMinutes();
      formattedTimeStr = `${String(hour).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
    } else if (typeof timeVal === 'number') {
      // Giờ Excel kiểu number là fraction-of-day (VD: 0.5 = 12:00)
      const fraction = timeVal >= 1 ? timeVal % 1 : timeVal;
      const totalMinutes = Math.round(fraction * 24 * 60);
      hour = Math.floor(totalMinutes / 60) % 24;
      min = totalMinutes % 60;
      formattedTimeStr = `${String(hour).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
    } else if (timeVal) {
      const timeStr = String(timeVal).trim();
      const tMatch = timeStr.match(/(\d{1,2}):(\d{2})/);
      if (tMatch) {
        hour = parseInt(tMatch[1], 10);
        min = parseInt(tMatch[2], 10);
        formattedTimeStr = `${String(hour).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
      } else {
        formattedTimeStr = timeStr;
      }
    }

    const rowDateTime = new Date(y, m - 1, d, hour, min, 0, 0);

    // Lọc theo khoảng thời gian báo cáo
    if (rowDateTime < startDate || rowDateTime > endDate) {
      return;
    }

    // Xử lý khối lượng nước thải:
    // Nếu khối lượng bắt đầu bằng "R" hoặc "r" (rác thải rắn) HOẶC bắt đầu bằng "TH" (đã thu hồi) -> bằng 0 trong báo cáo nước thải
    let waterWeight = 0;
    const weightVal = rawWeight?.text !== undefined ? rawWeight.text : rawWeight;
    const weightStr = String(weightVal == null ? '' : weightVal).trim();

    const isSolid = /^[Rr]/i.test(weightStr);
    const isRevoked = /^TH/i.test(weightStr) || /thu hồi/i.test(weightStr);

    if (isSolid || isRevoked) {
      waterWeight = 0; // Bỏ qua rác thải rắn hoặc bản ghi đã thu hồi
    } else if (typeof weightVal === 'number') {
      // Ô Excel kiểu number dùng trực tiếp giá trị số. 1250.5 không được thành 12505
      waterWeight = isFinite(weightVal) && weightVal > 0 ? Math.round(weightVal) : 0;
    } else {
      const normalized = normalizeWeight(weightStr);
      waterWeight = normalized > 0 ? normalized : 0;
    }

    // Nếu là chuyến nước thải hợp lệ (không phải rác, không thu hồi và khối lượng > 0)
    if (!isSolid && !isRevoked && waterWeight > 0) {
      totalWaterWaste += waterWeight;
      totalTrips++;
    }

    const item = {
      date: dateStr,
      time: formattedTimeStr || (rawTime ? String(rawTime?.text || rawTime).trim() : ''),
      wasteName: wasteName ? String(wasteName?.text || wasteName).trim() : '',
      source: source ? String(source?.text || source).trim() : '',
      weight: rawWeight?.text || rawWeight,
      waterWeight,
      plateNumber: plate ? normalizePlate(String(plate?.text || plate).trim()) : '',
      docType: docType ? String(docType?.text || docType).trim() : '',
      note,
      sender: sender ? String(sender?.text || sender).trim() : '',
      msgId: msgId ? String(msgId?.text || msgId).trim() : '',
      isRevoked,
      rowDateTime,
    };

    rows.push(item);
    if (waterWeight > 0) {
      entries.push(item);
    }
  });

  return {
    rows,
    totalWaterWaste,
    totalTrips,
    entries,
  };
}

export default {
  initExcel,
  appendRecords,
  saveExcel,
  revokeRecordInExcel,
  updateRecordInExcel,
  syncDesktopExcel,
  parseDateSafe,
  formatDateToDMY,
  getSafeCellValue,
  readExcelForReport,
  getWorkingWorksheet,
  normalizeDateToISO,
  findRecordInExcel,
  applyYellowHighlightToRow,
  SUSPECT_YELLOW_FILL,
  EXCEL_COLUMNS,
};
