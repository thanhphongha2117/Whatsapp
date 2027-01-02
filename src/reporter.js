// src/reporter.js
// Module tính toán báo cáo nước thải 2 ca/ngày từ file Excel và gửi qua WhatsApp
// Tích hợp: CHỐT CHẶN 4 — ĐỐI SOÁT 3 TẦNG CUỐI CA & BÁO CÁO MINH BẠCH

import { readExcelForReport } from './excel.js';
import { normalizePlate } from './formatters.js';
import config from './config.js';
import { initDB, getSessionAuditStats, getRevokedMessagesInShift } from './database.js';
import { spawn } from 'child_process';

/**
 * Ghi chuỗi văn bản UTF-8 vào Windows OS Clipboard
 * @param {string} text
 * @returns {Promise<boolean>}
 */
export function copyToWindowsClipboard(text) {
  return new Promise((resolve) => {
    try {
      const ps = spawn('powershell.exe', [
        '-NoProfile',
        '-Command',
        '[Console]::InputEncoding = [System.Text.Encoding]::UTF8; Set-Clipboard -Value ([Console]::In.ReadToEnd())',
      ]);
      ps.stdin.write(text, 'utf8');
      ps.stdin.end();
      ps.on('close', (code) => resolve(code === 0));
      ps.on('error', () => resolve(false));
    } catch {
      resolve(false);
    }
  });
}

/**
 * Nhận diện chất thải có phải là Nước thải bể phốt hay không
 * @param {string} wasteName
 * @param {string} [note]
 * @returns {boolean}
 */
export function isSepticWaste(wasteName, note = '') {
  const text = `${wasteName || ''} ${note || ''}`.toLowerCase();
  return /bể\s*phốt|be\s*phot|hút\s*bể|hầm\s*cầu|sinh\s*hoạt|\bsh\b|tách\s*mỡ|bể\s*mỡ/i.test(text);
}

/**
 * Định dạng số nguyên có dấu chấm phân cách hàng nghìn (VD: 45230 -> "45.230")
 * @param {number} num
 * @returns {string}
 */
export function formatNumber(num) {
  if (num == null || isNaN(num)) return '0';
  const rounded = Math.round(num);
  return rounded.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

/**
 * Quy đổi khối lượng kg sang m³ tạm tính (chia cho 1000) và định dạng 1 chữ số sau dấu phẩy (VD: 10000 -> "10,0", 700 -> "0,7")
 * @param {number} kg
 * @returns {string}
 */
export function formatEstimatedM3(kg) {
  if (kg == null || isNaN(kg)) return '0,0';
  const m3 = Math.max(0, Number(kg)) / 1000;
  const rounded = Math.round((m3 + Number.EPSILON) * 10) / 10;
  const [intPart, decPart = '0'] = rounded.toFixed(1).split('.');
  const formattedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${formattedInt},${decPart}`;
}

/**
 * Định dạng ngày ngắn gọn d/m (VD: "03/11" -> "3/11", "04/11" -> "4/11")
 * @param {string|Date} val
 * @returns {string}
 */
export function formatShortDate(val) {
  if (!val) return '';
  if (val instanceof Date) {
    return `${val.getDate()}/${val.getMonth() + 1}`;
  }
  const str = String(val).trim();
  const parts = str.split('/');
  if (parts.length >= 2) {
    const d = parseInt(parts[0], 10);
    const m = parseInt(parts[1], 10);
    if (!isNaN(d) && !isNaN(m)) {
      return `${d}/${m}`;
    }
  }
  return str;
}

/**
 * Tính toán báo cáo nước thải dựa trên giờ hệ thống và file Excel.
 * @param {string} [excelPath]
 * @param {Date} [customNow]
 * @param {object} [options]
 * @returns {Promise<object>}
 */
export async function calculateShiftReport(excelPath = config.EXCEL_PATH, customNow = new Date(), options = {}) {
  const now = customNow;
  const currentHour = now.getHours();

  let shiftName = '';
  let shiftStart = null;
  let shiftEnd = null;
  let periodText = '';

  if (currentHour < 12) {
    shiftName = 'Ca sáng';
    periodText = 'từ 8h sáng hôm qua đến 8h sáng nay';

    const yesterday8h = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 8, 0, 0, 0);
    const today8h = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 8, 0, 59, 999);

    shiftStart = yesterday8h;
    shiftEnd = options.upToNow ? now : today8h;
  } else {
    shiftName = 'Ca chiều';
    periodText = 'từ 8h sáng đến 14h chiều';

    const today8h01 = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 8, 1, 0, 0);
    const today14h = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 14, 0, 59, 999);

    shiftStart = today8h01;
    shiftEnd = options.upToNow ? now : today14h;
  }

  // 1. Dữ liệu trong ca
  const shiftReport = await readExcelForReport(excelPath, shiftStart, shiftEnd);

  // Phân loại trong ca: Nước thải bể phốt và Nước thải khác
  let shiftSepticTotal = 0;
  let shiftSepticTrips = 0;
  let shiftOtherTotal = 0;
  let shiftOtherTrips = 0;

  for (const item of shiftReport.entries || []) {
    if (isSepticWaste(item.wasteName, item.note)) {
      shiftSepticTotal += item.waterWeight;
      shiftSepticTrips++;
      item.isSeptic = true;
    } else {
      shiftOtherTotal += item.waterWeight;
      shiftOtherTrips++;
      item.isSeptic = false;
    }
  }

  // 2. Dữ liệu 7 ngày qua
  const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const sevenDayReport = await readExcelForReport(excelPath, sevenDaysAgo, now);

  let sevenDaySepticTotal = 0;
  let sevenDaySepticTrips = 0;
  let sevenDayOtherTotal = 0;
  let sevenDayOtherTrips = 0;

  for (const item of sevenDayReport.entries || []) {
    if (isSepticWaste(item.wasteName, item.note)) {
      sevenDaySepticTotal += item.waterWeight;
      sevenDaySepticTrips++;
    } else {
      sevenDayOtherTotal += item.waterWeight;
      sevenDayOtherTrips++;
    }
  }

  // 3. Dữ liệu 30 ngày qua
  const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  const thirtyDayReport = await readExcelForReport(excelPath, thirtyDaysAgo, now);

  let thirtyDaySepticTotal = 0;
  let thirtyDaySepticTrips = 0;
  let thirtyDayOtherTotal = 0;
  let thirtyDayOtherTrips = 0;

  for (const item of thirtyDayReport.entries || []) {
    if (isSepticWaste(item.wasteName, item.note)) {
      thirtyDaySepticTotal += item.waterWeight;
      thirtyDaySepticTrips++;
    } else {
      thirtyDayOtherTotal += item.waterWeight;
      thirtyDayOtherTrips++;
    }
  }

  // Chuỗi ngày hôm nay DD/MM và ngày hôm qua DD/MM
  const dd = String(now.getDate()).padStart(2, '0');
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const todayDateStr = `${dd}/${mm}`;

  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const ydd = String(yesterday.getDate()).padStart(2, '0');
  const ymm = String(yesterday.getMonth() + 1).padStart(2, '0');
  const yesterdayDateStr = `${ydd}/${ymm}`;

  // 4. Đối soát 3 tầng từ SQLite audit stats & tin thu hồi
  let audit = null;
  let revokedEntries = [];
  try {
    const db = options.db || (config.DB_PATH ? initDB(config.DB_PATH) : null);
    if (db) {
      const grp = options.groupName || options.group_name || null;
      audit = getSessionAuditStats(db, shiftStart, shiftEnd, grp);
      revokedEntries = getRevokedMessagesInShift(db, shiftStart, shiftEnd, grp);
    }
  } catch {
    // ignore
  }

  return {
    shiftName,
    dateStr: todayDateStr,
    todayDateStr,
    yesterdayDateStr,
    periodText,
    shiftStart,
    shiftEnd,
    shiftTotal: shiftReport.totalWaterWaste,
    shiftTrips: shiftReport.totalTrips,
    shiftEntries: shiftReport.entries,
    shiftSepticTotal,
    shiftSepticTrips,
    shiftOtherTotal,
    shiftOtherTrips,
    sevenDayTotal: sevenDayReport.totalWaterWaste,
    sevenDayTrips: sevenDayReport.totalTrips,
    sevenDaySepticTotal,
    sevenDaySepticTrips,
    sevenDayOtherTotal,
    sevenDayOtherTrips,
    thirtyDayTotal: thirtyDayReport.totalWaterWaste,
    thirtyDayTrips: thirtyDayReport.totalTrips,
    thirtyDaySepticTotal,
    thirtyDaySepticTrips,
    thirtyDayOtherTotal,
    thirtyDayOtherTrips,
    audit,
    revokedEntries,
  };
}

/**
 * Rút gọn tên công ty/chủ nguồn thải
 * @param {string} name
 * @returns {string}
 */
export function cleanCompanyName(name) {
  if (!name) return 'Không rõ nguồn';
  let s = String(name).trim();

  s = s.replace(/^(công\s*ty|cty)\s+(tnhh\s+mtv|tnhh\s+một\s+thành\s+viên|tnhh|cổ\s*phần|cp)\s+/i, '');
  s = s.replace(/^(công\s*ty|cty)\s+/i, '');
  s = s.replace(/^tnhh\s+/i, '');
  s = s.replace(/\s+tnhh$/i, '');
  s = s.trim();

  const words = s.split(/\s+/);
  const formattedWords = words.map((w) => {
    if (/^\([A-Za-z0-9]+\)$/.test(w) || /^(SEVT|ABB|CNC|TPNH|CTNH|VN)$/i.test(w)) {
      return w.toUpperCase();
    }
    if (w.length > 1 && w === w.toUpperCase()) {
      return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
    }
    return w;
  });

  return formattedWords.join(' ').trim();
}

/**
 * Tạo nội dung tin nhắn báo cáo chuẩn theo yêu cầu:
 * - Có cảnh báo nếu có ảnh chứng từ bị lỗi sau 3 chu kỳ làm lại
 * - Tiêu đề in đậm đúng mốc giờ
 * - Chi tiết từng chuyến xuống dòng có bullet tròn •
 * - Tổng 7 ngày & 30 ngày cùng phông thường
 * - Cuối tin nhắn: Kiểm chứng đối soát 3 tầng minh bạch
 * @param {object} reportData
 * @returns {string}
 */
export function formatReportMessage(reportData) {
  const {
    shiftName,
    dateStr,
    todayDateStr = dateStr,
    yesterdayDateStr,
    shiftTotal,
    shiftTrips,
    shiftEntries,
    shiftSepticTotal = 0,
    shiftSepticTrips = 0,
    shiftOtherTotal = 0,
    shiftOtherTrips = 0,
    sevenDayTotal,
    sevenDayTrips,
    sevenDaySepticTotal = 0,
    sevenDaySepticTrips = 0,
    sevenDayOtherTotal = 0,
    sevenDayOtherTrips = 0,
    thirtyDayTotal,
    thirtyDayTrips,
    thirtyDaySepticTotal = 0,
    thirtyDaySepticTrips = 0,
    thirtyDayOtherTotal = 0,
    thirtyDayOtherTrips = 0,
    audit,
    revokedEntries,
  } = reportData;

  const lines = [];

  // CHỐT CHẶN 4A: Cảnh báo đầu tin nhắn nếu còn ảnh chứng từ lỗi chưa đọc được
  if (audit && Array.isArray(audit.failedImages) && audit.failedImages.length > 0) {
    const times = audit.failedImages.map((f) => f.time || 'HH:MM').join(', ');
    lines.push(`⚠️ CẢNH BÁO: Có ${audit.failedImages.length} ảnh chứng từ (gửi lúc ${times}) chưa trích xuất được sau 3 lần thử, vui lòng kiểm tra thủ công!`);
    lines.push('');
  }

  // Tiêu đề in đậm theo từng ca
  let title = '';
  if (shiftName === 'Ca chiều') {
    title = `*Nước thải về từ 8h đến 14h hôm nay, ${todayDateStr}: ${formatNumber(shiftTotal)} kg (${shiftTrips} chuyến)*`;
  } else {
    const yStr = formatShortDate(yesterdayDateStr || dateStr);
    const tStr = formatShortDate(todayDateStr || dateStr);
    title = `*Nước thải về từ 8h ngày ${yStr} đến 8h ngày ${tStr}: ${formatNumber(shiftTotal)} kg (${shiftTrips} chuyến)*`;
  }
  lines.push(title);

  // Chi tiết từng chuyến trong ca (kèm mốc giờ để người dùng đối soát ngược 1:1 với Zalo/WhatsApp)
  if (shiftEntries && shiftEntries.length > 0) {
    for (const item of shiftEntries) {
      const source = cleanCompanyName(item.source);
      const weight = formatNumber(item.waterWeight);
      const plate = item.plateNumber ? ` (${item.plateNumber})` : '';
      const timeStr = item.time ? `${item.time} | ` : '';

      // Kiểm tra xem chuyến này có ghi chú đơn vị thể tích thực tế (m3/mét khối) hay không
      // Bỏ qua chuỗi cảnh báo đề xuất chưa xác nhận "Chưa rõ đơn vị (Đề xuất: 34 m³ = 34000 kg)"
      let volumeTag = '';
      const noteStr = `${item.note || ''} ${item.unitNote || ''}`
        .replace(/Chưa\s*rõ\s*đơn\s*vị\s*\([^)]*\)/gi, ' ')
        .replace(/Đề\s*xuất\s*:[^)]*/gi, ' ');
      const volMatch = noteStr.match(/(\d+(?:[.,]\d+)?\s*(?:m3|m³|khối|mét\s*khối))/i);
      if (volMatch) {
        const cleanVol = volMatch[1].replace(/mét\s*khối|khối/i, 'm³').replace(/\s+/g, ' ').trim();
        volumeTag = ` (${cleanVol})`;
      }

      const septicTag = isSepticWaste(item.wasteName, item.note) ? ' (bể phốt)' : '';

      lines.push(`• ${timeStr}${source}: ${weight} kg${plate}${volumeTag}${septicTag}`);
    }

    // Tách riêng phân loại Nước thải bể phốt và Nước thải khác trong ca
    if (shiftSepticTrips > 0 && shiftOtherTrips > 0) {
      lines.push('');
      lines.push(`👉 Phân loại trong ca: Bể phốt ${formatNumber(shiftSepticTotal)} kg (${shiftSepticTrips} chuyến) | Khác ${formatNumber(shiftOtherTotal)} kg (${shiftOtherTrips} chuyến)`);
    } else if (shiftSepticTrips > 0) {
      lines.push('');
      lines.push(`👉 Phân loại trong ca: 100% Nước thải bể phốt: ${formatNumber(shiftSepticTotal)} kg (${shiftSepticTrips} chuyến)`);
    }
  } else {
    lines.push('• Không phát sinh chuyến nước thải nào trong ca.');
  }

  // Thông báo các chuyến bị thu hồi (nếu có)
  if (revokedEntries && revokedEntries.length > 0) {
    for (const r of revokedEntries) {
      const name = cleanCompanyName(r.waste_name || r.sender || 'Không rõ');
      const timeStr = r.msg_time ? `${r.msg_time} | ` : '';
      lines.push(`🔄 Thu hồi: Đã loại trừ ${timeStr}${name} (${r.weight || ''}) do người gửi xóa tin nhắn.`);
    }
  }

  const appendPeriodSummary = (label, total, trips, septicTotal, septicTrips, otherTotal, otherTrips, days) => {
    lines.push(`${label}: ${formatNumber(total)} kg (${trips} chuyến)`);
    const otherAvgM3 = formatEstimatedM3(otherTotal / days);
    if (septicTrips > 0 && otherTrips > 0) {
      lines.push(
        `  + Bể phốt: ${formatNumber(septicTotal)} kg (${septicTrips} chuyến) | Khác: ${formatNumber(otherTotal)} kg (${otherTrips} chuyến, TB ${otherAvgM3} m³/ngày tạm tính)`
      );
    } else if (otherTrips > 0) {
      lines.push(`  + Nước thải khác: ${formatNumber(otherTotal)} kg (${otherTrips} chuyến, TB ${otherAvgM3} m³/ngày tạm tính)`);
    }
  };

  lines.push('');
  appendPeriodSummary(
    '- Tổng 7 ngày qua',
    sevenDayTotal,
    sevenDayTrips,
    sevenDaySepticTotal,
    sevenDaySepticTrips,
    sevenDayOtherTotal,
    sevenDayOtherTrips,
    7
  );
  appendPeriodSummary(
    'Tổng 30 ngày qua',
    thirtyDayTotal,
    thirtyDayTrips,
    thirtyDaySepticTotal,
    thirtyDaySepticTrips,
    thirtyDayOtherTotal,
    thirtyDayOtherTrips,
    30
  );

  // KIỂM SOÁT NGƯỢC 1: Đối soát 4 xe bồn của công ty Sao Sáng
  const tankerCodes = ['04155', '09755', '09228', '12650'];
  const tankerCounts = { '04155': 0, '09755': 0, '09228': 0, '12650': 0 };
  if (shiftEntries && shiftEntries.length > 0) {
    for (const item of shiftEntries) {
      const plate = normalizePlate(item.plateNumber || '').replace(/[^0-9]/g, '');
      for (const code of tankerCodes) {
        if (plate.includes(code)) {
          tankerCounts[code]++;
        }
      }
    }
  }
  const fleetSummary = tankerCodes.map((c) => `${c} (${tankerCounts[c]} chuyến)`).join(', ');

  // KIỂM SOÁT NGƯỢC 2: Phát hiện khoảng trống thời gian bất thường (> 3.5 tiếng trong ca ngày)
  let gapWarning = '';
  if (shiftEntries && shiftEntries.length >= 2) {
    // Sắp xếp các chuyến theo thứ tự thời gian tăng dần để đo chính xác khoảng cách giữa các chuyến liên tiếp
    const sortedByTime = [...shiftEntries]
      .filter((e) => e.rowDateTime)
      .sort((a, b) => a.rowDateTime.getTime() - b.rowDateTime.getTime());

    for (let i = 0; i < sortedByTime.length - 1; i++) {
      const diffHours = (sortedByTime[i + 1].rowDateTime.getTime() - sortedByTime[i].rowDateTime.getTime()) / (1000 * 60 * 60);
      if (diffHours >= 3.5) {
        const h1 = sortedByTime[i].time || 'HH:mm';
        const h2 = sortedByTime[i + 1].time || 'HH:mm';
        gapWarning = `⚠️ Cảnh báo khoảng trống: Từ ${h1} đến ${h2} (${diffHours.toFixed(1)}h) không có tin nhắn.`;
        break;
      }
    }
  }

  // CHỐT CHẶN 4B: Hiển thị kết quả kiểm chứng & đối soát ngược minh bạch ở cuối tin nhắn
  lines.push('');
  lines.push(`🔍 Kiểm soát xe bồn SS: ${fleetSummary}`);
  if (gapWarning) {
    lines.push(gapWarning);
  }

  // Câu "Đã rà soát đủ" CHỈ xuất hiện khi:
  // 1. downloadedImages === detectedImages (và detectedImages >= 0)
  // 2. Không có failedImages (mảng rỗng, không phải null)
  // 3. Có cờ scraper hoàn tất (isScraperComplete: true hoặc scraperCompleted: true hoặc quality.incomplete === false)
  const isComplete =
    audit &&
    audit.detectedImages === audit.downloadedImages &&
    Array.isArray(audit.failedImages) &&
    audit.failedImages.length === 0 &&
    (audit.isScraperComplete === true || audit.scraperCompleted === true || (audit.quality && audit.quality.incomplete === false));

  if (isComplete) {
    const totalMsgs = audit.totalMessages || shiftTrips;
    const totalImgs = audit.downloadedImages || 0;
    const totalRows = audit.extractedRows || shiftTrips;
    lines.push(`✅ Điểm danh: Đã rà soát đủ ${totalMsgs} tin nhắn (${totalImgs} ảnh chứng từ -> ${totalRows} dòng số liệu).`);
  }

  return lines.join('\n');
}

export const formatShiftReport = formatReportMessage;

/**
 * Kiểm tra xem một chuỗi văn bản có phải là tin nhắn báo cáo của ca tương ứng không.
 * @param {string} text
 * @param {string} shiftName 'Ca sáng' hoặc 'Ca chiều'
 * @returns {boolean}
 */
export function isReportMessageForShift(text, shiftName) {
  if (!text || typeof text !== 'string') return false;

  const isReport =
    text.includes('Nước thải về từ 8h') ||
    (text.includes('Tổng 7 ngày qua:') && text.includes('Tổng 30 ngày qua:'));
  if (!isReport) return false;

  const isMorning = (shiftName || '').toLowerCase().includes('sáng');
  if (isMorning) {
    return !/14h/i.test(text) && (/sáng nay|8h sáng|8h ngày.*đến 8h/i.test(text) || text.includes('đến 8h ngày'));
  } else {
    return /8h đến 14h|14h chiều|14h hôm nay/i.test(text);
  }
}

/**
 * Tự động tìm và xóa tin nhắn báo cáo của ca tương ứng ngày hôm trước trên WhatsApp
 * @param {import('puppeteer-core').Page} page
 * @param {string} shiftName 'Ca sáng' hoặc 'Ca chiều'
 * @returns {Promise<number>} Số lượng tin nhắn đã xóa
 */
export async function deletePreviousReportMessages(page, shiftName) {
  try {
    console.log(`🧹 Đang tìm tin nhắn báo cáo cũ tương ứng (${shiftName}) để xóa...`);

    const targetIds = await page.evaluate((shift) => {
      const isMorning = (shift || '').toLowerCase().includes('sáng');
      // Lấy các thẻ chứa data-id ở cấp cao nhất trong #main
      const allElements = Array.from(document.querySelectorAll('#main div[data-id]'));
      const rootMsgElements = allElements.filter((el) => !el.parentElement.closest('#main div[data-id]'));
      const matchedIds = [];

      for (const el of rootMsgElements) {
        const text = el.innerText || '';
        const isReport =
          text.includes('Nước thải về từ 8h') ||
          (text.includes('Tổng 7 ngày qua:') && text.includes('Tổng 30 ngày qua:'));
        if (!isReport) continue;

        let matchesShift = false;
        if (isMorning) {
          matchesShift = !/14h/i.test(text) && (/sáng nay|8h sáng|8h ngày.*đến 8h/i.test(text) || text.includes('đến 8h ngày'));
        } else {
          matchesShift = /8h đến 14h|14h chiều|14h hôm nay/i.test(text);
        }

        if (matchesShift) {
          const dataId = el.getAttribute('data-id');
          if (dataId && !matchedIds.includes(dataId)) {
            matchedIds.push(dataId);
          }
        }
      }
      return matchedIds;
    }, shiftName);

    if (!targetIds || targetIds.length === 0) {
      console.log(`ℹ️ Không có tin nhắn báo cáo ${shiftName} cũ nào cần xóa.`);
      return 0;
    }

    console.log(`🔍 Tìm thấy ${targetIds.length} tin nhắn báo cáo ${shiftName} cũ. Đang tiến hành xóa...`);
    let deletedCount = 0;

    for (const dataId of targetIds) {
      try {
        const msgSelector = `div[data-id="${dataId}"]`;
        const el = await page.$(msgSelector);
        if (!el) continue;

        // 1. Cuộn phần tử vào giữa màn hình và kích hoạt sự kiện hover
        await page.evaluate((sel) => {
          const m = document.querySelector(sel);
          if (m) {
            m.scrollIntoView({ behavior: 'smooth', block: 'center' });
            m.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
            m.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
          }
        }, msgSelector);
        await new Promise((r) => setTimeout(r, 600));

        // Hover chuột lên tin nhắn để hiện nút mũi tên context menu
        await page.hover(msgSelector);
        await new Promise((r) => setTimeout(r, 600));

        // 2. Click nút Open message options
        const optionsBtn = await page.$(
          `${msgSelector} [aria-label="Open message options"], ` +
          `${msgSelector} [aria-label*="options" i], ` +
          `${msgSelector} [aria-label*="tùy chọn" i], ` +
          `${msgSelector} [aria-label*="tác vụ" i], ` +
          `${msgSelector} span[data-icon="down-context"], ` +
          `${msgSelector} [data-icon="down-context"]`
        );

        if (!optionsBtn) {
          console.log(`⚠️ Không thấy nút menu cho tin nhắn ${dataId}`);
          continue;
        }

        await optionsBtn.click();
        await new Promise((r) => setTimeout(r, 800));

        // 3. Click mục Xóa / Delete trong menu ngữ cảnh
        const clickedDelete = await page.evaluate(() => {
          const items = Array.from(document.querySelectorAll(
            'div[role="application"] li, ' +
            'div[role="menu"] [role="menuitem"], ' +
            'button[role="menuitem"], ' +
            '[role="menuitem"], ' +
            'li[role="button"], ' +
            'div[role="button"]'
          ));
          const delBtn = items.find((it) => {
            const txt = (it.innerText || '').trim().toLowerCase();
            return (
              txt.startsWith('xóa') ||
              txt.startsWith('xoá') ||
              txt.startsWith('delete') ||
              /^(xóa|xoá|delete)(\s+(tin\s+nhắn|message))?$/i.test(txt)
            );
          });
          if (delBtn) {
            delBtn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
            delBtn.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
            delBtn.click();
            return true;
          }
          return false;
        });

        if (!clickedDelete) {
          console.log(`⚠️ Không tìm thấy mục "Xóa" trong menu ngữ cảnh`);
          await page.keyboard.press('Escape');
          continue;
        }
        await new Promise((r) => setTimeout(r, 800));

        // 4. Nếu WhatsApp chuyển sang thanh công cụ chọn tin (Selection Toolbar), bấm nút "Delete" (bỏ qua "Cancel delete")
        let hasModal = await page.$('div[role="dialog"], [data-animate-modal-body="true"], div[aria-modal="true"]');
        if (!hasModal) {
          const trashBtnHandle = await page.evaluateHandle(() => {
            const allBtns = Array.from(document.querySelectorAll('button, div[role="button"]'));
            return allBtns.find((b) => {
              const label = (b.getAttribute('aria-label') || '').trim();
              const icon = b.querySelector('[data-icon="delete"], [data-icon="trash"]');
              if (/cancel|hủy/i.test(label)) return false;
              return label === 'Delete' || label === 'Xóa' || label === 'Xoá' || icon != null;
            });
          });

          if (trashBtnHandle && trashBtnHandle.asElement()) {
            await trashBtnHandle.asElement().click();
            await new Promise((r) => setTimeout(r, 800));
          }
        }

        // 5. Xác nhận trong Modal Dialog ("Delete for everyone" / "Delete for me" / "Xóa ở mọi người" / "Xóa ở phía tôi")
        let confirmedText = null;
        const confirmStart = Date.now();
        while (Date.now() - confirmStart < 4000) {
          const confirmBtnHandle = await page.evaluateHandle(() => {
            const modal = document.querySelector('div[role="dialog"], [data-animate-modal-body="true"], div[aria-modal="true"]');
            if (!modal) return null;
            const btns = Array.from(modal.querySelectorAll('button, [role="button"]'));

            // Ưu tiên 1: "Delete for everyone" / "Xóa ở mọi người" / "Xóa cho mọi người" / "Xóa với mọi người"
            let target = btns.find((b) => {
              const t = (b.innerText || '').toLowerCase();
              if (t.includes('cancel') || t.includes('hủy') || t.includes('quay lại')) return false;
              return t.includes('everyone') || t.includes('mọi người') || t.includes('tất cả');
            });

            // Ưu tiên 2: "Delete for me" / "Xóa ở phía tôi" / "Xóa cho tôi"
            if (!target) {
              target = btns.find((b) => {
                const t = (b.innerText || '').toLowerCase();
                if (t.includes('cancel') || t.includes('hủy') || t.includes('quay lại')) return false;
                return (
                  t.includes('for me') ||
                  t.includes('cho tôi') ||
                  t.includes('phía tôi') ||
                  t.includes('ở tôi') ||
                  t === 'delete' ||
                  t === 'xóa' ||
                  t === 'xoá'
                );
              });
            }
            return target;
          });

          if (confirmBtnHandle && confirmBtnHandle.asElement()) {
            confirmedText = await page.evaluate((el) => el.innerText.trim(), confirmBtnHandle);
            await confirmBtnHandle.asElement().click();
            break;
          }
          await new Promise((r) => setTimeout(r, 400));
        }

        if (confirmedText) {
          console.log(`🗑️ Đã xóa thành công tin nhắn báo cáo cũ ("${confirmedText}")`);
          deletedCount++;
        } else {
          console.warn(`⚠️ Không tìm thấy nút xác nhận trong hộp thoại xóa`);
          await page.keyboard.press('Escape');
        }

        await new Promise((r) => setTimeout(r, 2000));
      } catch (itemErr) {
        console.warn(`⚠️ Bỏ qua lỗi khi xóa tin nhắn ${dataId}:`, itemErr.message);
        try { await page.keyboard.press('Escape'); } catch {}
      }
    }

    console.log(`✅ Hoàn tất dọn dẹp: Đã xóa ${deletedCount} tin nhắn báo cáo cũ.`);
    return deletedCount;
  } catch (err) {
    console.warn('⚠️ Lỗi trong quá trình tìm/xóa tin nhắn báo cáo cũ:', err.message);
    return 0;
  }
}

/**
 * Gửi tin nhắn báo cáo vào nhóm/chat riêng WhatsApp đang mở
 * @param {import('puppeteer-core').Page} page
 * @param {string} messageText
 */
export async function sendReportToWhatsApp(page, messageText) {
  console.log('📤 Đang chuẩn bị dán và gửi báo cáo vào ô chat WhatsApp...');
  await page.bringToFront();

  const selectors = [
    'footer div[contenteditable="true"]',
    'div[contenteditable="true"][data-tab="10"]',
    'div[contenteditable="true"][data-tab="6"]',
    '#main footer div[role="textbox"]',
  ];

  let inputBox = null;
  for (const sel of selectors) {
    inputBox = await page.$(sel);
    if (inputBox) break;
  }

  if (!inputBox) {
    try {
      inputBox = await page.waitForSelector('footer div[contenteditable="true"]', { timeout: 5000 });
    } catch {
      inputBox = await page.$('#main footer div[contenteditable="true"]');
    }
  }

  if (!inputBox) {
    throw new Error('Không tìm thấy ô nhập tin nhắn trong WhatsApp Web!');
  }

  await inputBox.click();
  await new Promise((r) => setTimeout(r, 400));

  // Nhập từng dòng kết hợp Shift + Enter để xuống dòng chuẩn xác
  console.log('✍️ Đang nhập từng dòng báo cáo kèm ngắt dòng Shift+Enter...');
  const lines = messageText.split('\n');

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (line.length > 0) {
      await page.evaluate((textToInsert) => {
        document.execCommand('insertText', false, textToInsert);
      }, line);
    }

    if (i < lines.length - 1) {
      await page.keyboard.down('Shift');
      await page.keyboard.press('Enter');
      await page.keyboard.up('Shift');
      await new Promise((r) => setTimeout(r, 40));
    }
  }

  await new Promise((r) => setTimeout(r, 800));

  // Nhấn Enter để gửi
  await page.keyboard.press('Enter');
  await new Promise((r) => setTimeout(r, 2000));

  console.log('✅ Đã gửi báo cáo thành công vào WhatsApp!');
}

export default {
  copyToWindowsClipboard,
  formatNumber,
  formatEstimatedM3,
  formatShortDate,
  cleanCompanyName,
  isSepticWaste,
  calculateShiftReport,
  formatReportMessage,
  isReportMessageForShift,
  deletePreviousReportMessages,
  sendReportToWhatsApp,
};
