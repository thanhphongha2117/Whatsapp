export function parseVnNumber(value, context = {}) {
  if (value === null || value === undefined || value === '') return null;

  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return null;
    if (
      value > 0 &&
      value < 30 &&
      !Number.isInteger(value) &&
      (context.docType === 'phieu_can' ||
        /sevt|samsung|cnc|bồn|bon/i.test(context.source || '') ||
        /cnc|nước thải|nuoc thai|2016/i.test(context.wasteType || ''))
    ) {
      return Math.round(value * 1000);
    }
    return value;
  }

  let s = String(value).trim();
  if (!s) return null;

  if (/\b(m3|m³|khối|khoi|tank|téc|tec)\b/i.test(s) && !/\bkg\b/i.test(s)) {
    return null;
  }

  const isTon = /\b(tấn|tan)\b/i.test(s);

  s = s.replace(/[^\d.,-]/g, '');
  if (!s) return null;

  const negative = s.startsWith('-');
  if (negative) s = s.slice(1);

  if (s.includes('.') && s.includes(',')) {
    const lastDot = s.lastIndexOf('.');
    const lastComma = s.lastIndexOf(',');
    if (lastComma > lastDot) {
      s = s.replace(/\./g, '').replace(/,/g, '.');
    } else {
      s = s.replace(/,/g, '');
    }
  } else if (s.includes('.')) {
    const parts = s.split('.');
    if (parts.length > 2) {
      s = s.replace(/\./g, '');
    } else if (parts[1] && parts[1].length === 3 && !isTon) {
      s = parts[0] + parts[1];
    }
  } else if (s.includes(',')) {
    const parts = s.split(',');
    if (parts.length > 2) {
      s = s.replace(/,/g, '');
    } else if (parts[1] && parts[1].length === 3 && !isTon && parseInt(parts[0], 10) >= 1) {
      s = parts[0] + parts[1];
    } else {
      s = s.replace(',', '.');
    }
  }

  let n = parseFloat(s);
  if (!Number.isFinite(n) || n <= 0) return null;

  if (isTon && n < 100) {
    n = n * 1000;
  } else if (
    n > 0 &&
    n < 30 &&
    !Number.isInteger(n) &&
    (context.docType === 'phieu_can' || /sevt|samsung|cnc/i.test(context.source || ''))
  ) {
    n = Math.round(n * 1000);
  }

  return negative ? -n : n;
}

export function formatVnDisplay(value) {
  const n = parseVnNumber(value);
  if (n === null) return '';
  const negative = n < 0;
  const abs = Math.abs(n);
  const [intPart, decPart] = String(abs).split('.');
  const intFormatted = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  const sign = negative ? '-' : '';
  return decPart ? `${sign}${intFormatted},${decPart}` : `${sign}${intFormatted}`;
}

export function formatDateVn(value, fallbackTimestampMs = null, rawText = '') {
  if (value && typeof value === 'string') {
    const s = value.trim();
    const mIso = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
    if (mIso) {
      const yy = mIso[1].slice(2);
      const mm = mIso[2].padStart(2, '0');
      const dd = mIso[3].padStart(2, '0');
      const dNum = parseInt(dd, 10),
        mNum = parseInt(mm, 10);
      if (dNum >= 1 && dNum <= 31 && mNum >= 1 && mNum <= 12) {
        return `${dd}/${mm}/${yy}`;
      }
    }
    const mVn = s.match(/^(\d{1,2})[-/.](\d{1,2})(?:[-/.](\d{2,4}))?$/);
    if (mVn) {
      const dd = mVn[1].padStart(2, '0');
      const mm = mVn[2].padStart(2, '0');
      let yy = '26';
      if (mVn[3]) {
        yy = mVn[3].length === 4 ? mVn[3].slice(2) : mVn[3].padStart(2, '0');
      } else if (fallbackTimestampMs) {
        yy = String(new Date(fallbackTimestampMs).getFullYear()).slice(2);
      }
      const dNum = parseInt(dd, 10),
        mNum = parseInt(mm, 10);
      if (dNum >= 1 && dNum <= 31 && mNum >= 1 && mNum <= 12) {
        return `${dd}/${mm}/${yy}`;
      }
    }
  }

  if (rawText) {
    const mCaption = String(rawText).match(
      /(?:^|\s)(\d{1,2})\s*\/\s*(\d{1,2})(?:\s*\/\s*(\d{2,4}))?(?=\s|\.|,|$)/
    );
    if (mCaption) {
      const dd = mCaption[1].padStart(2, '0');
      const mm = mCaption[2].padStart(2, '0');
      const dNum = parseInt(dd, 10),
        mNum = parseInt(mm, 10);
      if (dNum >= 1 && dNum <= 31 && mNum >= 1 && mNum <= 12) {
        const yearFull = fallbackTimestampMs
          ? new Date(fallbackTimestampMs).getFullYear()
          : 2026;
        const yy = mCaption[3]
          ? mCaption[3].length === 4
            ? mCaption[3].slice(2)
            : mCaption[3].padStart(2, '0')
          : String(yearFull).slice(2);
        return `${dd}/${mm}/${yy}`;
      }
    }
  }

  if (fallbackTimestampMs) {
    const d = new Date(fallbackTimestampMs);
    if (!isNaN(d.getTime())) {
      const dd = String(d.getDate()).padStart(2, '0');
      const mm = String(d.getMonth() + 1).padStart(2, '0');
      const yy = String(d.getFullYear()).slice(2);
      return `${dd}/${mm}/${yy}`;
    }
  }

  return '';
}

const KNOWN_TRUCK_TAILS = {
  // 4 xe bồn công ty Sao Sáng
  '09755': '99C-09755',
  '9755': '99C-09755',
  '04155': '99C-04155',
  '4155': '99C-04155',
  '12650': '99C-12650',
  '2650': '99C-12650',
  '09228': '99H-09228',
  '9228': '99H-09228',
  // Các xe vận chuyển cố định trong hệ thống (tránh tách thành 2 xe khác nhau khi ghi tắt)
  '12436': '99C-12436',
  '12149': '99C-12149',
  '00343': '99H-00343',
  '343': '99H-00343',
  '04006': '99H-04006',
  '4006': '99H-04006',
  '18851': '99C-18851',
  '07868': '99C-07868',
  '7868': '99C-07868',
  '01775': '99H-01775',
  '1775': '99H-01775',
  '03626': '99H-03626',
  '3626': '99H-03626',
  '01887': '99H-01887',
  '1887': '99H-01887',
  '16262': '99H-16262',
  '15714': '29C-15714',
  '15719': '29C-15719',
  '01584': '99E-01584',
  '1584': '99E-01584',
  '00596': '99H-00596',
  '596': '99H-00596',
  '03601': '99H-03601',
  '3601': '99H-03601',
  '03602': '99H-03602',
  '3602': '99H-03602',
  '12748': '99H-12748',
  '08173': '99C-08173',
  '8173': '99C-08173',
  '09921': '99C-09921',
  '9921': '99C-09921',
  '01334': '99E-01334',
  '1334': '99E-01334',
  '05548': '99H-05548',
};

/**
 * Chuẩn hóa biến thể biển số:
 * - Xe hút 99C-09755 là duy nhất: "9755", "09755", "99*-09755", "99*-9755" -> "99C-09755".
 * - Các xe cố định viết tắt 4-5 số (VD: "12149" -> "99C-12149", "12436" -> "99C-12436", "04155" -> "99C-04155")
 *   được ánh xạ về biển số đầy đủ chuẩn trong KNOWN_TRUCK_TAILS.
 * @param {string} singlePlate
 * @returns {string}
 */
function canonicalizeSinglePlate(singlePlate) {
  let clean = String(singlePlate || '')
    .toUpperCase()
    .replace(/\./g, '')
    .replace(/[–—_]/g, '-')
    .replace(/\s+/g, '');

  clean = clean.replace(/^(\d{2})-([A-Z]{1,2})/, (m, p1, p2) => p1 + p2);

  // Xe hút 99C-09755 là duy nhất: 9755 / 09755 / 99*-09755 / 99*-9755 đều quy về 99C-09755
  if (/^(?:99[A-Z]{1,2}-?)?0?9755$/.test(clean)) {
    return '99C-09755';
  }

  // Biển viết tắt 4-5 chữ số hoặc 3 chữ số (VD "12149", "04155", "12436") -> tra KNOWN_TRUCK_TAILS
  if (/^\d{3,5}$/.test(clean)) {
    return KNOWN_TRUCK_TAILS[clean] || clean;
  }

  const mPlate = clean.match(/^(\d{2}[A-Z]{1,2})-?(\d{4,5})$/);
  if (mPlate) {
    const prefix = mPlate[1];
    const tail = mPlate[2];
    // Nếu tiền tố tỉnh 99* bị OCR đọc lệch chữ cái (VD 99L-12149 hoặc 99C-04155) nhưng đuôi là xe duy nhất của đội 99*
    if (prefix.startsWith('99') && KNOWN_TRUCK_TAILS[tail] && KNOWN_TRUCK_TAILS[tail].startsWith('99')) {
      return KNOWN_TRUCK_TAILS[tail];
    }
    return `${prefix}-${tail}`;
  }

  const mMoto = clean.match(/^(\d{2}[A-Z]\d)-?(\d{4,5})$/);
  if (mMoto) {
    return `${mMoto[1]}-${mMoto[2]}`;
  }

  return clean;
}

/**
 * Chuyển biển số bất kỳ về mã số cốt lõi để đối soát/lọc (VD: "99C-09755", "9755", "99L-09755" -> "09755").
 * @param {string} value
 * @returns {string}
 */
export function normalizePlateDigitsForMatch(value) {
  const norm = normalizePlate(value);
  if (!norm) return '';
  if (norm === '99C-09755') return '09755';
  return norm.replace(/[^0-9]/g, '');
}

export function normalizePlate(value, rawCaption = '') {
  let raw = value ? String(value).trim() : '';

  if (!raw && rawCaption) {
    const m = String(rawCaption).match(
      /\b(?:xe|bs|biển|bien)\s*[:.-]?\s*(\d{2}[A-Z]{1,2}-?\d{4,5}|\d{4,5})\b/i
    );
    if (m) raw = m[1];
  }

  if (!raw) return '';

  // Hỗ trợ trường hợp ô chứa nhiều biển số ngăn cách bằng dấu phẩy
  if (raw.includes(',')) {
    return raw
      .split(',')
      .map((part) => canonicalizeSinglePlate(part))
      .filter(Boolean)
      .join(',');
  }

  return canonicalizeSinglePlate(raw);
}

const SOURCE_ALIASES = [
  { pattern: /da\s*all\s*(?:vina|nica)?/i, name: 'CÔNG TY TNHH DA ALL VINA' },
  { pattern: /hong\s*xiang/i, name: 'CÔNG TY TNHH HONGXIANG PRECISION MOULD' },
  { pattern: /cayi/i, name: 'CÔNG TY TNHH CAYI TECHNOLOGY VIỆT NAM' },
  { pattern: /samsung|sevt/i, name: 'Samsung Electronics Vietnam Thái Nguyên (SEVT)' },
  { pattern: /jang\s*won|\bjw\b/i, name: 'CÔNG TY TNHH JANG WON TECH VINA' },
  { pattern: /hua\s*ke/i, name: 'Công ty TNHH Hua Ke' },
  { pattern: /gen\s*4/i, name: 'Công ty Gen4 Lạc Vệ' },
  { pattern: /shining/i, name: 'Công ty Shining Star' },
  { pattern: /abb\s*automation|abb\s*yên\s*phong/i, name: 'ABB Automation (Việt Nam)' },
  { pattern: /value\s*plus/i, name: 'Công ty TNHH Valueplus Vina' },
  { pattern: /mega\s*elec/i, name: 'Công ty Megaelec' },
  { pattern: /von\s*max/i, name: 'VONMAX INDUSTRIAL VIỆT NAM' },
  { pattern: /hoà\s*phú|hoa\s*phu/i, name: 'BQL KCN Hòa Phú' },
  { pattern: /rf\s*tech/i, name: 'Công ty RFTech' },
  { pattern: /jae\s*young/i, name: 'Công ty Jaeyoung' },
  { pattern: /\bth\s*tech|\bth\b/i, name: 'Công ty TH Tech Việt Nam' },
];

export function normalizeSource(value, rawCaption = '') {
  const candidate = (value && String(value).trim()) || '';
  const isSaoSang = /sao\s*sáng|sao\s*sang|về\s*cty|ve\s*cty/i.test(candidate);
  const textToSearch = !candidate || isSaoSang ? `${rawCaption}` : `${candidate} ${rawCaption}`;

  for (const item of SOURCE_ALIASES) {
    if (item.pattern.test(textToSearch)) {
      return item.name;
    }
  }
  return isSaoSang ? '' : candidate;
}

export function hasExplicitWeightInText(text) {
  if (!text) return false;
  return /\b\d+(?:[.,]\d+)?\s*(?:kg|kí|ký|tấn|tan)\b/i.test(String(text));
}