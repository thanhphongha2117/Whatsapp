// src/query.js
// Module phân tích câu hỏi tự nhiên tiếng Việt và tra cứu số liệu chuyến xe từ Excel

import { readExcelForReport, parseDateSafe } from './excel.js';
import { cleanCompanyName, formatNumber, formatEstimatedM3, formatShortDate, isSepticWaste } from './reporter.js';
import { normalizePlate, normalizePlateDigitsForMatch } from './formatters.js';
import { callGeminiApi } from './processor.js';
import { parseWeightNumber } from './classifier.js';
import config from './config.js';

/**
 * Chuyển đổi chữ số tiếng Việt thành số nguyên (VD: "ba" -> 3, "bảy" -> 7)
 * @param {string} str
 * @returns {number|null}
 */
export function parseVietnameseNumber(str) {
  if (!str) return null;
  const num = parseInt(str, 10);
  if (!isNaN(num)) return num;
  const map = {
    'một': 1, 'mot': 1,
    'hai': 2,
    'ba': 3,
    'bốn': 4, 'bon': 4, 'tư': 4,
    'năm': 5, 'nam': 5,
    'sáu': 6, 'sau': 6,
    'bảy': 7, 'bay': 7,
    'tám': 8, 'tam': 8,
    'chín': 9, 'chin': 9,
    'mười': 10, 'muoi': 10,
  };
  return map[str.toLowerCase().trim()] || null;
}

/**
 * Phân tích ngày tương đối tiếng Việt dựa trên thời điểm tham chiếu (now / referenceDate)
 * Hiểu đầy đủ: "hôm kia", "hôm qua", "hôm nay", "tuần này", "tuần trước", "tháng này", "tháng trước",
 * "đầu tuần", "cuối tuần", "n ngày trước", "cách đây n ngày", "n ngày gần nhất"
 * @param {string} text
 * @param {Date} [referenceDate]
 * @returns {{ startDate: Date, endDate: Date, isRange: boolean, rangeDays?: number, label: string }|null}
 */
export function parseRelativeDate(text, referenceDate = new Date()) {
  if (!text || typeof text !== 'string') return null;
  const s = text.trim().toLowerCase();
  const now = referenceDate;
  const y = now.getFullYear();
  const m = now.getMonth();
  const d = now.getDate();

  const startOfDay = (year, month, day) => new Date(year, month, day, 0, 0, 0, 0);
  const endOfDay = (year, month, day) => new Date(year, month, day, 23, 59, 59, 999);

  // 0. "24h qua", "24 giờ qua", "24 tiếng qua", "24h gần nhất", "24h", "24 gio qua", v.v.
  if (/\b(?:24\s*h|24\s*giờ|24\s*gio|24\s*tiếng|24\s*tieng)\b/i.test(s)) {
    const dtStart = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    return {
      startDate: dtStart,
      endDate: now,
      isRange: true,
      rangeDays: 1,
      label: '24h qua',
    };
  }

  // 1. "hôm kia"
  if (/\b(?:hôm\s*kia|hom\s*kia)\b/i.test(s)) {
    const dt = new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000);
    return {
      startDate: startOfDay(dt.getFullYear(), dt.getMonth(), dt.getDate()),
      endDate: endOfDay(dt.getFullYear(), dt.getMonth(), dt.getDate()),
      isRange: false,
      label: 'hôm kia',
    };
  }

  // 2. "hôm qua"
  if (/\b(?:hôm\s*qua|hom\s*qua)\b/i.test(s)) {
    const dt = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    return {
      startDate: startOfDay(dt.getFullYear(), dt.getMonth(), dt.getDate()),
      endDate: endOfDay(dt.getFullYear(), dt.getMonth(), dt.getDate()),
      isRange: false,
      label: 'hôm qua',
    };
  }

  // 3. "cách đây n ngày" hoặc "n ngày trước"
  const agoMatch = s.match(/(?:cách\s*đây\s+)?(\d+|một|mot|hai|ba|bốn|bon|tư|năm|nam|sáu|sau|bảy|bay|tám|tam|chín|chin|mười|muoi)\s*ngày(?:\s*trước)?/i);
  if (agoMatch && (s.includes('trước') || s.includes('cách đây'))) {
    const n = parseVietnameseNumber(agoMatch[1]) || parseInt(agoMatch[1], 10) || 0;
    if (n > 0) {
      const dt = new Date(now.getTime() - n * 24 * 60 * 60 * 1000);
      return {
        startDate: startOfDay(dt.getFullYear(), dt.getMonth(), dt.getDate()),
        endDate: endOfDay(dt.getFullYear(), dt.getMonth(), dt.getDate()),
        isRange: false,
        label: `${n} ngày trước`,
      };
    }
  }

  // 4. "n ngày gần nhất", "n ngày gần đây", "n ngày qua", "n ngày"
  const rangeMatch = s.match(/(?:trong\s+)?(\d+|một|mot|hai|ba|bốn|bon|tư|năm|nam|sáu|sau|bảy|bay|tám|tam|chín|chin|mười|muoi)\s*ngày(?:\s*(?:gần\s*nhất|gần\s*đây|qua|trở\s*lại\s*đây|hôm\s*nay|nay))?/i);
  if (rangeMatch) {
    const n = parseVietnameseNumber(rangeMatch[1]) || parseInt(rangeMatch[1], 10) || 0;
    if (n > 0) {
      const dtStart = new Date(now.getTime() - n * 24 * 60 * 60 * 1000);
      return {
        startDate: dtStart,
        endDate: now,
        isRange: true,
        rangeDays: n,
        label: `${n} ngày gần nhất`,
      };
    }
  }

  // 5. "hôm nay", "nay" (đặt sau "n ngày ..." để tránh nhầm)
  if (/\b(?:hôm\s*nay|nay)\b/i.test(s)) {
    return {
      startDate: startOfDay(y, m, d),
      endDate: endOfDay(y, m, d),
      isRange: false,
      label: 'hôm nay',
    };
  }

  // 6. "đầu tuần"
  if (s.includes('đầu tuần') || s.includes('dau tuan')) {
    const dayOfWeek = now.getDay();
    const distanceToMonday = dayOfWeek === 0 ? 6 : dayOfWeek - 1;
    const monday = new Date(now.getTime() - distanceToMonday * 24 * 60 * 60 * 1000);
    const wednesday = new Date(monday.getTime() + 2 * 24 * 60 * 60 * 1000);
    return {
      startDate: startOfDay(monday.getFullYear(), monday.getMonth(), monday.getDate()),
      endDate: endOfDay(wednesday.getFullYear(), wednesday.getMonth(), wednesday.getDate()),
      isRange: true,
      label: 'đầu tuần',
    };
  }

  // 7. "cuối tuần"
  if (s.includes('cuối tuần') || s.includes('cuoi tuan')) {
    const dayOfWeek = now.getDay();
    const distanceToSaturday = dayOfWeek === 0 ? -1 : 6 - dayOfWeek;
    const saturday = new Date(now.getTime() + distanceToSaturday * 24 * 60 * 60 * 1000);
    const sunday = new Date(saturday.getTime() + 24 * 60 * 60 * 1000);
    return {
      startDate: startOfDay(saturday.getFullYear(), saturday.getMonth(), saturday.getDate()),
      endDate: endOfDay(sunday.getFullYear(), sunday.getMonth(), sunday.getDate()),
      isRange: true,
      label: 'cuối tuần',
    };
  }

  // 8. "tuần trước"
  if (s.includes('tuần trước') || s.includes('tuan truoc')) {
    const dayOfWeek = now.getDay();
    const distanceToMonday = (dayOfWeek === 0 ? 6 : dayOfWeek - 1) + 7;
    const prevMonday = new Date(now.getTime() - distanceToMonday * 24 * 60 * 60 * 1000);
    const prevSunday = new Date(prevMonday.getTime() + 6 * 24 * 60 * 60 * 1000);
    return {
      startDate: startOfDay(prevMonday.getFullYear(), prevMonday.getMonth(), prevMonday.getDate()),
      endDate: endOfDay(prevSunday.getFullYear(), prevSunday.getMonth(), prevSunday.getDate()),
      isRange: true,
      label: 'tuần trước',
    };
  }

  // 9. "tuần này"
  if (s.includes('tuần này') || s.includes('tuan nay') || s.includes('tuần qua')) {
    const dayOfWeek = now.getDay();
    const distanceToMonday = dayOfWeek === 0 ? 6 : dayOfWeek - 1;
    const monday = new Date(now.getTime() - distanceToMonday * 24 * 60 * 60 * 1000);
    const sunday = new Date(monday.getTime() + 6 * 24 * 60 * 60 * 1000);
    return {
      startDate: startOfDay(monday.getFullYear(), monday.getMonth(), monday.getDate()),
      endDate: endOfDay(sunday.getFullYear(), sunday.getMonth(), sunday.getDate()),
      isRange: true,
      label: 'tuần này',
    };
  }

  // 10. "tháng trước"
  if (s.includes('tháng trước') || s.includes('thang truoc')) {
    const prevMonthFirst = new Date(y, m - 1, 1, 0, 0, 0, 0);
    const prevMonthLast = new Date(y, m, 0, 23, 59, 59, 999);
    return {
      startDate: prevMonthFirst,
      endDate: prevMonthLast,
      isRange: true,
      label: 'tháng trước',
    };
  }

  // 11. "tháng này"
  if (s.includes('tháng này') || s.includes('thang nay') || s.includes('tháng qua')) {
    const thisMonthFirst = new Date(y, m, 1, 0, 0, 0, 0);
    const thisMonthLast = new Date(y, m + 1, 0, 23, 59, 59, 999);
    return {
      startDate: thisMonthFirst,
      endDate: thisMonthLast,
      isRange: true,
      label: 'tháng này',
    };
  }

  return null;
}

/**
 * Phân tích bộ lọc khối lượng:
 * - Khoảng: "từ 3000 đến 5000", "3000-5000", "từ 3000 - 5000"
 * - Lớn hơn: "> 3000", "trên 3000"
 * - Nhỏ hơn: "< 5000", "dưới 5000"
 * - Số cụ thể: "3780 kg", "khối lượng là 3780"
 * @param {string} text
 * @returns {{ min: number, max: number, type: string, exact?: number }|null}
 */
export function parseWeightFilter(text) {
  if (!text) return null;
  const s = text.toLowerCase();

  // 1. Khoảng: "từ X đến Y", "từ X - Y", "từ X tới Y", "X-Y", "X - Y"
  const rangeMatch = s.match(/(?:từ\s+)?(\d[\d.,]*)\s*(?:kg)?\s*(?:đến|-|tới)\s*(\d[\d.,]*)\s*(?:kg)?/i);
  if (rangeMatch) {
    const min = parseWeightNumber(rangeMatch[1]);
    const max = parseWeightNumber(rangeMatch[2]);
    if (min > 0 && max > 0) {
      return {
        min: Math.min(min, max),
        max: Math.max(min, max),
        type: 'range',
        valueOf() { return this.min; },
      };
    }
  }

  // 2. Trên: "> X", ">= X", "trên X", "lớn hơn X", "nhiều hơn X"
  const gtMatch = s.match(/(?:>=|>|trên|lớn\s*hơn|nhiều\s*hơn|hơn)\s*(\d[\d.,]*)\s*(?:kg)?/i);
  if (gtMatch) {
    const min = parseWeightNumber(gtMatch[1]);
    if (min > 0) {
      return {
        min,
        max: Infinity,
        type: 'greater',
        valueOf() { return this.min; },
      };
    }
  }

  // 3. Dưới: "< Y", "<= Y", "dưới Y", "nhỏ hơn Y", "ít hơn Y"
  const ltMatch = s.match(/(?:<=|<|dưới|nhỏ\s*hơn|ít\s*hơn)\s*(\d[\d.,]*)\s*(?:kg)?/i);
  if (ltMatch) {
    const max = parseWeightNumber(ltMatch[1]);
    if (max > 0) {
      return {
        min: 0,
        max,
        type: 'less',
        valueOf() { return this.max; },
      };
    }
  }

  // 4. Số cụ thể (VD: "3780 kg", "khối lượng là 3780")
  const exactMatch = s.match(/(?:khối\s*lượng|kl|nặng|khoảng|có|là)?\s*(\d[\d.,]*)\s*(?:kg|kí|ký)/i);
  if (exactMatch) {
    const exact = parseWeightNumber(exactMatch[1]);
    if (exact > 0) {
      return {
        min: exact,
        max: exact,
        exact,
        type: 'exact',
        valueOf() { return this.exact; },
      };
    }
  }

  return null;
}

/**
 * Phân tích khoảng thời gian trong câu hỏi (ví dụ: "8h đến 14h", "8:30 đến 14:15", "8h30 đến 14h15", "8 giờ đến 14 giờ", "8 giờ 30 đến 14 giờ 15")
 * @param {string} text
 * @returns {{ startHour: number, startMin: number, endHour: number, endMin: number, hasSpecificTime: boolean }|null}
 */
export function parseTimeRange(text) {
  if (!text) return null;
  const match = text.match(/(?:từ\s+)?(\d{1,2})(?:(?:h|:|\s*giờ\s*)(\d{1,2})?|\b)\s*(?:đến|-|tới)\s*(\d{1,2})(?:h|:|\s*giờ\s*)(\d{2})?(?!\s*(?:kg|kí|ký|tấn|tan|m3|m³|khối|khoi)(?:[^\w]|$))/i);
  if (!match) return null;

  let startH = parseInt(match[1], 10);
  let startM = match[2] ? parseInt(match[2], 10) : 0;
  let endH = parseInt(match[3], 10);
  let endM = match[4] ? parseInt(match[4], 10) : 0;

  if (isNaN(startH) || startH < 0 || startH > 23 || isNaN(endH) || endH < 0 || endH > 23) return null;
  if (isNaN(startM) || startM < 0 || startM > 59 || isNaN(endM) || endM < 0 || endM > 59) return null;

  if (endH < startH || (endH === startH && endM < startM)) {
    return null;
  }

  return { startHour: startH, startMin: startM, endHour: endH, endMin: endM, hasSpecificTime: true };
}

/**
 * Phân tích câu hỏi tiếng Việt bằng Regex kết hợp quy tắc thời gian
 * Hỗ trợ: ngày cụ thể, khung giờ theo ca, khoảng ngày tương đối ("7 ngày", "30 ngày", "hôm nay", "hôm qua", "hôm kia", v.v.)
 * @param {string} text
 * @param {Date} [now]
 * @returns {{ isQuery: boolean, isRange: boolean, rangeDays: number, startDate: Date, endDate: Date, dateStr: string, timeHeader: string, hasSpecificTime: boolean, plateFilter: string|null, weightFilter: object|number|null }}
 */
export function parseQueryText(text, now = new Date()) {
  if (!text || typeof text !== 'string') {
    return { isQuery: false };
  }

  const clean = text.trim();
  const lower = clean.toLowerCase();

  let startDate = null;
  let endDate = null;
  let isRange = false;
  let rangeDays = 0;
  let startHour = 0;
  let startMin = 0;
  let endHour = 23;
  let endMin = 59;
  let hasSpecificTime = false;
  let dStr = '';
  let timeHeader = '';

  // 1. Kiểm tra ngày tương đối qua parseRelativeDate
  const rel = parseRelativeDate(lower, now);
  if (rel) {
    startDate = rel.startDate;
    endDate = rel.endDate;
    isRange = rel.isRange;
    rangeDays = rel.rangeDays || 0;
    const startDM = `${String(startDate.getDate()).padStart(2, '0')}/${String(startDate.getMonth() + 1).padStart(2, '0')}`;
    const endDM = `${String(endDate.getDate()).padStart(2, '0')}/${String(endDate.getMonth() + 1).padStart(2, '0')}/${endDate.getFullYear()}`;
    dStr = isRange ? `${startDM} - ${endDM}` : `${String(startDate.getDate()).padStart(2, '0')}/${String(startDate.getMonth() + 1).padStart(2, '0')}/${startDate.getFullYear()}`;
    if (rel.label === '24h qua') {
      const sH = String(startDate.getHours()).padStart(2, '0');
      const sM = String(startDate.getMinutes()).padStart(2, '0');
      const eH = String(endDate.getHours()).padStart(2, '0');
      const eM = String(endDate.getMinutes()).padStart(2, '0');
      timeHeader = `24h qua (từ ${sH}:${sM} ${startDM} đến ${eH}:${eM} ${endDM})`;
    } else {
      timeHeader = isRange ? `${rel.label} (từ ${startDM} đến ${endDM})` : `ngày ${dStr}`;
    }
  }

  // 2. Ca làm việc: "ca sáng" / "ca chiều"
  if (lower.includes('ca sáng') || lower.includes('ca sang')) {
    // "ca sáng" tại 09:00 ngày 11/11: từ 08:00 ngày hôm trước (10/11) đến 08:00:59 hôm nay (11/11)
    startDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 8, 0, 0, 0);
    endDate = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 8, 0, 59, 999);
    hasSpecificTime = true;
    startHour = 8;
    endHour = 8;
    isRange = false;
    const sDM = `${String(startDate.getDate()).padStart(2, '0')}/${String(startDate.getMonth() + 1).padStart(2, '0')}`;
    const eDM = `${String(endDate.getDate()).padStart(2, '0')}/${String(endDate.getMonth() + 1).padStart(2, '0')}/${endDate.getFullYear()}`;
    dStr = `${sDM} - ${eDM}`;
    timeHeader = `Ca sáng (từ 08:00 ngày ${sDM} đến 08:00 ngày ${eDM})`;
  } else if (lower.includes('ca chiều') || lower.includes('ca chieu')) {
    startDate = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 8, 1, 0, 0);
    endDate = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 14, 0, 59, 999);
    hasSpecificTime = true;
    startHour = 8;
    endHour = 14;
    isRange = false;
    dStr = `${String(now.getDate()).padStart(2, '0')}/${String(now.getMonth() + 1).padStart(2, '0')}/${now.getFullYear()}`;
    timeHeader = `Ca chiều (từ 08:01 đến 14:00 ngày ${dStr})`;
  }

  // 3. Ngày cụ thể DD/MM hoặc DD/MM/YYYY nếu chưa xác định được ngày
  if (!startDate) {
    const dateMatch = lower.match(/(?:ngày\s+)?(\d{1,2})[\/\-](\d{1,2})(?:[\/\-](\d{2,4}))?/);
    let targetYear = now.getFullYear();
    let targetMonth = now.getMonth();
    let targetDay = now.getDate();

    if (dateMatch) {
      targetDay = parseInt(dateMatch[1], 10);
      targetMonth = parseInt(dateMatch[2], 10) - 1;
      if (dateMatch[3]) {
        let y = parseInt(dateMatch[3], 10);
        if (y < 100) y += 2000;
        targetYear = y;
      }
    }

    startDate = new Date(targetYear, targetMonth, targetDay, startHour, startMin, 0, 0);
    endDate = new Date(targetYear, targetMonth, targetDay, endHour, endMin, 59, 999);
    dStr = `${String(targetDay).padStart(2, '0')}/${String(targetMonth + 1).padStart(2, '0')}/${targetYear}`;
    timeHeader = `ngày ${dStr}`;
  }

  // 4. Khung giờ cụ thể độc lập: "từ Xh đến Yh"
  const isShift = lower.includes('ca sáng') || lower.includes('ca sang') || lower.includes('ca chiều') || lower.includes('ca chieu');
  if (!isShift) {
    const tr = parseTimeRange(lower);
    if (tr) {
      startHour = tr.startHour;
      startMin = tr.startMin;
      endHour = tr.endHour;
      endMin = tr.endMin;
      hasSpecificTime = true;

      startDate.setHours(startHour, startMin, 0, 0);
      endDate.setHours(endHour, endMin, 59, 999);

      if (!isRange) {
        const sHStr = String(startHour).padStart(2, '0');
        const sMStr = String(startMin).padStart(2, '0');
        const eHStr = String(endHour).padStart(2, '0');
        const eMStr = String(endMin).padStart(2, '0');
        timeHeader = `từ ${sHStr}:${sMStr} đến ${eHStr}:${eMStr} ngày ${dStr}`;
      }
    }
  }

  // Lọc theo biển số xe
  let plateFilter = null;
  const plateMatch = lower.match(/xe\s*([0-9]{4,5}|99[a-z0-9\.\-]+)/);
  if (plateMatch) {
    const rawMatched = plateMatch[1];
    plateFilter = normalizePlate(rawMatched) === '99C-09755'
      ? '09755'
      : rawMatched.replace(/[^0-9]/g, '');
  }

  // Lọc theo khối lượng
  const weightFilter = parseWeightFilter(lower);

  return {
    isQuery: true,
    isRange,
    rangeDays,
    startDate,
    endDate,
    dateStr: dStr,
    timeHeader,
    startHourStr: `${String(startHour).padStart(2, '0')}:${String(startMin).padStart(2, '0')}`,
    endHourStr: `${String(endHour).padStart(2, '0')}:${String(endMin).padStart(2, '0')}`,
    hasSpecificTime,
    plateFilter,
    weightFilter,
  };
}

/**
 * Kiểm tra xem câu hỏi có mang tính phân tích, suy luận mở (cần Gemini AI) hay không.
 * Không gọi Gemini cho các câu hỏi chỉ cần tổng, đếm, lọc theo ngày/xe/chủ nguồn thải,
 * kể cả khi có chữ "gần nhất" hoặc "gần đây".
 * @param {string} queryText
 * @returns {boolean}
 */
export function isAnalyticalQuery(queryText) {
  if (!queryText) return false;
  // Các từ khóa phân tích ngữ nghĩa mở
  const hasWhyOrWho = /\b(?:tại\s*sao|sao|vì\s*sao|lý\s*do|ai\b|thế\s*nào|ra\s*sao)\b/i.test(queryText);
  const hasCompare = /\b(?:so\s*sánh)\b/i.test(queryText);
  const hasSuperlative = /\b(?:nhiều\s*nhất|ít\s*nhất|cao\s*nhất|thấp\s*nhất|lớn\s*nhất|nhỏ\s*nhất|muộn\s*nhất|sớm\s*nhất)\b/i.test(queryText);

  // Các câu tính toán, đếm, lọc theo ngày/xe/chủ nguồn thải
  const isDirectCalculation = /\b(?:tổng|tổng\s*cộng|tổng\s*lượng|tổng\s*số|bao\s*nhiêu|mấy\s*chuyến|đếm|danh\s*sách|chuyến\s*nào|xe\s*nào\s*về)\b/i.test(queryText);

  if (isDirectCalculation && !hasWhyOrWho && !hasCompare) {
    return false;
  }

  // Cụm từ "gần nhất" hoặc "gần đây" thuần túy chỉ thời gian, không phải câu phân tích
  if (/\b(?:gần\s*nhất|gần\s*đây)\b/i.test(queryText) && !hasWhyOrWho && !hasCompare && !hasSuperlative) {
    return false;
  }

  return hasWhyOrWho || hasCompare || hasSuperlative;
}

/**
 * Tra cứu theo quy tắc Regex dự phòng (khi mất mạng hoặc Gemini lỗi hoặc truy vấn tổng hợp số liệu chuẩn)
 * @param {string} queryText
 * @param {string} [excelPath]
 * @param {Date} [now]
 * @returns {Promise<string>}
 */
export async function executeRegexQuery(queryText, excelPath = config.EXCEL_PATH, now = new Date()) {
  const parsed = parseQueryText(queryText, now);
  if (!parsed.isQuery) {
    return 'Xin lỗi, tôi chưa hiểu yêu cầu tra cứu của bạn. Bạn có thể hỏi ví dụ: "từ 12h đến 17h ngày 6/11 có những xe nào về"';
  }

  const report = await readExcelForReport(excelPath, parsed.startDate, parsed.endDate);
  let matchedEntries = report.entries || [];

  // Lọc theo biển số xe nếu có
  if (parsed.plateFilter) {
    const filterCanonicalDigits = normalizePlateDigitsForMatch(parsed.plateFilter) || parsed.plateFilter;
    matchedEntries = matchedEntries.filter((e) => {
      const cleanPlate = normalizePlate(e.plateNumber || '').replace(/[^0-9]/g, '');
      return cleanPlate.includes(parsed.plateFilter) || cleanPlate.includes(filterCanonicalDigits);
    });
  }

  // Lọc hoặc tìm kiếm theo khoảng khối lượng hoặc số cụ thể
  if (parsed.weightFilter) {
    const wf = parsed.weightFilter;
    const isMatch = (w) => {
      if (typeof wf === 'number') {
        return w === wf || Math.abs(w - wf) <= 20;
      }
      if (wf.type === 'exact') {
        return w === wf.exact || Math.abs(w - wf.exact) <= 20;
      }
      return w >= wf.min && w <= wf.max;
    };

    let finalMatches = matchedEntries.filter((e) => isMatch(e.waterWeight));

    // Nếu trong khoảng ngày chưa thấy và là tìm số cụ thể, tìm trên toàn bộ danh sách file Excel
    if (finalMatches.length === 0 && (typeof wf === 'number' || wf.type === 'exact')) {
      const targetW = typeof wf === 'number' ? wf : wf.exact;
      const allReport = await readExcelForReport(excelPath);
      finalMatches = (allReport.entries || []).filter((e) => Math.abs(e.waterWeight - targetW) <= 20);
    }

    if (finalMatches.length > 0 && (typeof wf === 'number' || wf.type === 'exact')) {
      const targetW = typeof wf === 'number' ? wf : wf.exact;
      const lines = [`📊 <b>KẾT QUẢ TÌM KIẾM CHUYẾN XE (${formatNumber(targetW)} kg):</b>`, ''];
      for (const item of finalMatches) {
        const source = cleanCompanyName(item.source);
        const weight = formatNumber(item.waterWeight);
        const plate = item.plateNumber ? ` (${item.plateNumber})` : '';
        const timeStr = item.time ? `${item.time} | ` : '';
        const dStr = item.date ? `Ngày ${item.date} | ` : '';
        
        let noteExtra = '';
        if (item.note && item.note.includes('05/11')) {
          noteExtra = ' <i>(Chuyến thuộc ngày 05/11 gửi bù)</i>';
        }
        lines.push(`• ${dStr}${timeStr}${source}: <b>${weight} kg</b>${plate}${noteExtra}`);
      }
      return lines.join('\n');
    }

    matchedEntries = finalMatches;
  }

  const lines = [];

  // TRƯỜNG HỢP 1: Tra cứu theo khoảng ngày (VD: "7 ngày gần nhất", "Tổng 7 ngày gần đây", "30 ngày")
  if (parsed.isRange) {
    lines.push(`📊 <b>KẾT QUẢ TRA CỨU XE VỀ (${parsed.timeHeader}):</b>`);

    if (matchedEntries.length === 0) {
      lines.push('• <i>Không phát sinh chuyến xe nước thải nào trong khoảng thời gian này.</i>');
      return lines.join('\n');
    }

    let subTotalWeight = 0;
    let septicWeight = 0;
    let septicTrips = 0;
    let otherWeight = 0;
    let otherTrips = 0;
    const byDay = {};

    for (const item of matchedEntries) {
      subTotalWeight += item.waterWeight;
      if (isSepticWaste(item.wasteName, item.note)) {
        septicWeight += item.waterWeight;
        septicTrips++;
      } else {
        otherWeight += item.waterWeight;
        otherTrips++;
      }
      const d = item.date || 'Khác';
      if (!byDay[d]) {
        byDay[d] = { total: 0, count: 0 };
      }
      byDay[d].total += item.waterWeight;
      byDay[d].count++;
    }

    let rangeDaysCount = parsed.rangeDays || 0;
    if (rangeDaysCount <= 0 && parsed.startDate && parsed.endDate) {
      const diffMs = Math.abs(parsed.endDate.getTime() - parsed.startDate.getTime());
      rangeDaysCount = Math.max(1, Math.round(diffMs / (24 * 60 * 60 * 1000)));
    }
    const otherDailyAvgText =
      rangeDaysCount > 1 ? `, TB ${formatEstimatedM3(otherWeight / rangeDaysCount)} m³/ngày tạm tính` : '';

    lines.push('');
    lines.push(`👉 <b>Tổng cộng:</b> ${formatNumber(subTotalWeight)} kg nước thải (${matchedEntries.length} chuyến)`);
    if (septicTrips > 0 && otherTrips > 0) {
      lines.push(`   • <b>Nước thải bể phốt:</b> ${formatNumber(septicWeight)} kg (${septicTrips} chuyến)`);
      lines.push(`   • <b>Nước thải khác:</b> ${formatNumber(otherWeight)} kg (${otherTrips} chuyến${otherDailyAvgText})`);
    } else if (septicTrips > 0) {
      lines.push(`   • <i>(100% là nước thải bể phốt)</i>`);
    } else if (otherTrips > 0) {
      lines.push(`   • <i>(100% là nước thải khác${otherDailyAvgText})</i>`);
    }
    lines.push('');
    if (parsed.rangeDays <= 1) {
      lines.push('<b>Danh sách các chuyến xe:</b>');
      for (const item of matchedEntries) {
        const source = cleanCompanyName(item.source);
        const weight = formatNumber(item.waterWeight);
        const plate = item.plateNumber ? ` (${item.plateNumber})` : '';
        const timeStr = item.time ? `${item.time} | ` : '';
        const dStr = item.date ? `${formatShortDate(item.date)} ` : '';
        const isSeptic = isSepticWaste(item.wasteName, item.note);
        const septicTag = isSeptic ? ' <i>(bể phốt)</i>' : '';
        lines.push(`• ${dStr}${timeStr}${source}: <b>${weight} kg</b>${plate}${septicTag}`);
      }
    } else {
      lines.push('<b>Chi tiết theo từng ngày:</b>');

      // Sắp xếp ngày giảm dần (ngày mới nhất lên đầu)
      const sortedDates = Object.keys(byDay).sort((a, b) => {
        const partsA = a.split('/').map(Number);
        const partsB = b.split('/').map(Number);
        const dateA = new Date(partsA[2] < 100 ? partsA[2] + 2000 : partsA[2], partsA[1] - 1, partsA[0]);
        const dateB = new Date(partsB[2] < 100 ? partsB[2] + 2000 : partsB[2], partsB[1] - 1, partsB[0]);
        return dateB - dateA;
      });

      for (const d of sortedDates) {
        const shortD = formatShortDate(d);
        lines.push(`• Ngày ${shortD}: <b>${formatNumber(byDay[d].total)} kg</b> (${byDay[d].count} chuyến)`);
      }
    }

    lines.push('');
    // Thống kê 4 xe bồn công ty
    const tankerCodes = ['04155', '09755', '09228', '12650'];
    const tankerCounts = { '04155': 0, '09755': 0, '09228': 0, '12650': 0 };
    for (const item of matchedEntries) {
      const p = normalizePlate(item.plateNumber || '').replace(/[^0-9]/g, '');
      for (const code of tankerCodes) {
        if (p.includes(code)) tankerCounts[code]++;
      }
    }
    const fleetSummary = tankerCodes.map((c) => `${c} (${tankerCounts[c]} chuyến)`).join(', ');
    lines.push(`🔍 <b>Xe bồn Sao Sáng:</b> ${fleetSummary}`);

    return lines.join('\n');
  }

  // TRƯỜNG HỢP 2: Tra cứu ngày cụ thể hoặc theo ca / khung giờ
  const timeHeader = parsed.hasSpecificTime
    ? `từ ${parsed.startHourStr} đến ${parsed.endHourStr} ngày ${parsed.dateStr}`
    : `ngày ${parsed.dateStr}`;

  lines.push(`📊 <b>KẾT QUẢ TRA CỨU XE VỀ (${timeHeader}):</b>`);

  if (matchedEntries.length === 0) {
    lines.push('• <i>Không phát sinh chuyến xe nước thải nào trong khoảng thời gian này.</i>');
  } else {
    let subTotalWeight = 0;
    let septicWeight = 0;
    let septicTrips = 0;
    let otherWeight = 0;
    let otherTrips = 0;

    for (const item of matchedEntries) {
      const isSeptic = isSepticWaste(item.wasteName, item.note);
      if (isSeptic) {
        septicWeight += item.waterWeight;
        septicTrips++;
      } else {
        otherWeight += item.waterWeight;
        otherTrips++;
      }
      const source = cleanCompanyName(item.source);
      const weight = formatNumber(item.waterWeight);
      const plate = item.plateNumber ? ` (${item.plateNumber})` : '';
      const timeStr = item.time ? `${item.time} | ` : '';

      let volumeTag = '';
      const noteStr = `${item.note || ''} ${item.unitNote || ''}`
        .replace(/Chưa\s*rõ\s*đơn\s*vị\s*\([^)]*\)/gi, ' ')
        .replace(/Đề\s*xuất\s*:[^)]*/gi, ' ');
      const volMatch = noteStr.match(/(\d+(?:[.,]\d+)?\s*(?:m3|m³|khối|mét\s*khối))/i);
      if (volMatch) {
        const cleanVol = volMatch[1].replace(/mét\s*khối|khối/i, 'm³').replace(/\s+/g, ' ').trim();
        volumeTag = ` (${cleanVol})`;
      }
      const septicTag = isSeptic ? ' <i>(bể phốt)</i>' : '';

      lines.push(`• ${timeStr}${source}: <b>${weight} kg</b>${plate}${volumeTag}${septicTag}`);
      subTotalWeight += item.waterWeight;
    }

    lines.push('');
    lines.push(`👉 <b>Tổng cộng:</b> ${formatNumber(subTotalWeight)} kg nước thải (${matchedEntries.length} chuyến)`);
    if (septicTrips > 0 && otherTrips > 0) {
      lines.push(`   • Bể phốt: <b>${formatNumber(septicWeight)} kg</b> (${septicTrips} chuyến) | Khác: <b>${formatNumber(otherWeight)} kg</b> (${otherTrips} chuyến)`);
    }

    // Thống kê 4 xe bồn công ty
    const tankerCodes = ['04155', '09755', '09228', '12650'];
    const tankerCounts = { '04155': 0, '09755': 0, '09228': 0, '12650': 0 };
    for (const item of matchedEntries) {
      const p = normalizePlate(item.plateNumber || '').replace(/[^0-9]/g, '');
      for (const code of tankerCodes) {
        if (p.includes(code)) tankerCounts[code]++;
      }
    }
    const fleetSummary = tankerCodes.map((c) => `${c} (${tankerCounts[c]} chuyến)`).join(', ');
    lines.push(`🔍 <b>Xe bồn Sao Sáng:</b> ${fleetSummary}`);
  }

  return lines.join('\n');
}

/**
 * Thực hiện tra cứu thông minh kết hợp tính toán số liệu chính xác từ Excel và Gemini AI
 * Không gọi Gemini cho câu mà Excel đã tính được.
 * @param {string} queryText
 * @param {string} [excelPath]
 * @param {Date} [now]
 * @returns {Promise<string>}
 */
export async function executeQuery(queryText, excelPath = config.EXCEL_PATH, now = new Date()) {
  const parsed = parseQueryText(queryText, now);
  const analytical = isAnalyticalQuery(queryText);

  // Không gọi Gemini cho câu mà Excel đã tính được (tổng, đếm, lọc theo ngày/xe/nguồn thải/khối lượng)!
  if (!analytical && (parsed.isRange || parsed.weightFilter || parsed.plateFilter || parsed.isQuery)) {
    return executeRegexQuery(queryText, excelPath, now);
  }

  // 2. Với các câu hỏi phân tích mở, lý do, so sánh: Sử dụng Gemini AI kèm dữ liệu số học đã được tính sẵn
  try {
    const reportData = await readExcelForReport(excelPath);
    const allEntries = reportData.entries || [];

    // Tính sẵn các mốc quan trọng để AI không phải cộng tay
    const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

    const r7 = await readExcelForReport(excelPath, sevenDaysAgo, now);
    const r30 = await readExcelForReport(excelPath, thirtyDaysAgo, now);

    const recentEntries = allEntries.slice(-40).map((e) => ({
      ngay: e.date,
      gio: e.time,
      loai_chat_thai: e.wasteName,
      chu_nguon_thai: e.source,
      khoi_luong_kg: e.weight,
      bien_so_xe: e.plateNumber,
      loai_chung_tu: e.docType,
      ghi_chu: e.text || '',
    }));

    const nowStr = `${now.getHours()}:${String(now.getMinutes()).padStart(2, '0')} ngày ${String(now.getDate()).padStart(2, '0')}/${String(now.getMonth() + 1).padStart(2, '0')}/${now.getFullYear()}`;

    const prompt = `Bạn là Trợ lý phân tích dữ liệu xe nước thải Sao Sáng Bắc Ninh.
Dưới đây là số liệu thống kê chính xác đã được hệ thống tính toán trước:
- Tổng 7 ngày gần nhất: ${formatNumber(r7.totalWaterWaste)} kg (${r7.totalTrips} chuyến)
- Tổng 30 ngày gần nhất: ${formatNumber(r30.totalWaterWaste)} kg (${r30.totalTrips} chuyến)

Dữ liệu 40 chuyến gần nhất từ file Excel:
${JSON.stringify(recentEntries, null, 1)}

Thời điểm hiện tại: ${nowStr}.
Danh sách 4 xe bồn công ty Sao Sáng: 99C-04155, 99C-09755, 99H-09228, 99C-12650.

Câu hỏi cần tra cứu:
"${queryText}"

YÊU CẦU PHẢN HỒI (RẤT QUAN TRỌNG):
- TUYỆT ĐỐI KHÔNG dùng các câu chào hỏi hay xưng hô rườm rà như: "Kính gửi Quản lý", "Dạ thưa", "Em xin báo cáo", "Kính chào", "Em xin thông tin...".
- ĐI THẲNG TRỰC TIẾP VÀO VẤN ĐỀ, trả lời ngắn gọn, súc tích, gãy gọn đúng số liệu cần tìm.
- Nếu người dùng hỏi tổng 7 ngày hoặc 30 ngày: Sử dụng đúng con số thống kê đã tính ở trên.
- Nếu tìm thấy dữ liệu chuyến cụ thể: Nêu thẳng kết quả và liệt kê rõ: Ngày, Giờ, Đơn vị nguồn thải, Biển số xe, Loại chất thải, Khối lượng (kg).
- Nếu là chuyến gửi bù (như chuyến 3.780 kg của ngày 05/11): Ghi chú thích ngắn gọn là chuyến thuộc ngày 05/11 gửi bù.
- Nếu không có dữ liệu: Nói thẳng "Không có chuyến nào khớp với yêu cầu."
- Định dạng HTML tương thích Telegram (dùng <b>in đậm</b>, <i>in nghiêng</i>, • bullet point). KHÔNG dùng markdown ** hoặc ***.`;

    const aiAnswer = await callGeminiApi({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.1 },
    });

    if (aiAnswer && aiAnswer.trim().length > 10) {
      return aiAnswer.trim();
    }
  } catch (err) {
    console.warn('⚠️ Lỗi truy vấn Gemini AI, chuyển sang bộ lọc dự phòng Regex:', err.message);
  }

  // 3. Fallback: Bộ lọc Regex
  return executeRegexQuery(queryText, excelPath);
}

export default {
  parseVietnameseNumber,
  parseRelativeDate,
  parseWeightFilter,
  parseQueryText,
  isAnalyticalQuery,
  executeRegexQuery,
  executeQuery,
};
