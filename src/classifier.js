// src/classifier.js
// Module phân loại chất thải & xử lý khối lượng chuẩn theo quy tắc nghiệp vụ

export const MAX_TRUCK_WEIGHT_KG = 15000;

/**
 * Chuẩn hóa mã CTNH 6 chữ số về dạng chuẩn "XX XX XX" (VD: "080201" -> "08 02 01").
 * @param {string} rawCode
 * @returns {string}
 */
export function formatCtnhCode(rawCode) {
  if (!rawCode) return '';
  const digits = String(rawCode).replace(/\D/g, '');
  if (digits.length !== 6) return String(rawCode).trim();
  return `${digits.slice(0, 2)} ${digits.slice(2, 4)} ${digits.slice(4, 6)}`;
}

/**
 * Tách mã CTNH 6 chữ số nằm trong ngoặc sau tên chất thải (VD: "Mực in thải (080201)" -> { wasteName: "Mực in thải", wasteCode: "08 02 01" }).
 * @param {string} rawWasteName
 * @param {string} [explicitCode='']
 * @returns {{ wasteName: string, wasteCode: string }}
 */
export function extractWasteCodeAndCleanName(rawWasteName, explicitCode = '') {
  let name = normalizeWasteName(rawWasteName || '');
  let code = explicitCode ? formatCtnhCode(explicitCode) : '';

  // Tìm mã 6 chữ số trong ngoặc tròn/nhọn/vuông: (080201), (18 02 02), <180103>, [180102]
  const parenCodeRe = /\s*(?:\(|<|\[)\s*(\d{2}\s*\d{2}\s*\d{2})\s*(?:\)|>|\])/g;
  name = name.replace(parenCodeRe, (_, digitsGroup) => {
    if (!code) {
      code = formatCtnhCode(digitsGroup);
    }
    return '';
  }).trim();

  // Trường hợp mã 6 chữ số đứng cuối chuỗi không có ngoặc (VD: "Giẻ lau dính dầu 180202")
  if (!code) {
    const trailingMatch = name.match(/\s+(\d{2}\s*\d{2}\s*\d{2})$/);
    if (trailingMatch) {
      code = formatCtnhCode(trailingMatch[1]);
      name = name.slice(0, trailingMatch.index).trim();
    }
  }

  return {
    wasteName: normalizeWasteName(name),
    wasteCode: code,
  };
}

// 4 biển số xe bồn của công ty Sao Sáng
export const COMPANY_TANKER_PLATES = ['99C-04155', '99C-09755', '99C-12650', '99H-09228'];
export const COMPANY_TANKER_CODES = ['04155', '09755', '12650', '09228'];

// Từ khóa phát hiện rác / chất thải rắn cần tiền tố "R"
export const SOLID_KEYWORDS = [
  'rác', 'rac',
  'keo',
  'giẻ', 'gie', 'rẻ lau', 're lau',
  'rắn', 'ran', 'chất thải rắn', 'chat thai ran',
  'bao bì', 'bao bi',
  'nhựa', 'nhua',
  'găng tay', 'gang tay',
  'kim loại', 'kim loai', 'magie',
  'cặn sơn', 'can son',
  'bóng đèn', 'bong den',
  'carton', 'xốp', 'xop',
  'khẩu trang', 'khau trang',
  'phoi nhôm', 'mạt nhôm', 'mạt kim loại', 'bã kim loại',
  'than hoạt tính', 'than hoat tinh', 'vật liệu lọc', 'vat lieu loc',
  'sản phẩm lỗi', 'giấy thải', 'hộp mực',
];

/**
 * Kiểm tra tên chất thải có phải chất lỏng thực sự hay không.
 * Loại bỏ cụm "dính dầu / nhiễm dầu / bám dầu / lẫn dầu" trên vật rắn (giẻ lau, găng tay, kim loại...)
 * để không nhận nhầm chất thải rắn dính dầu thành dầu lỏng.
 * @param {string} lowerName
 * @returns {boolean}
 */
export function isLiquidWasteName(lowerName) {
  const s = String(lowerName || '').toLowerCase();
  const stripped = s
    .replace(/(?:dính|nhiễm|bám|lẫn)\s*dầu/gi, ' ')
    .replace(/hộp\s*mực/gi, ' ');
  return /nước|bùn|axit|acid|dung dịch|lỏng|fecl|dầu|bể phốt|hút bể/i.test(stripped);
}

/**
 * Phân tích chuỗi số có dấu chấm/phẩy ngăn cách:
 * - Dấu phẩy hoặc chấm với 1-2 chữ số ở cuối là phần thập phân.
 * - Dấu phẩy hoặc chấm với 3 chữ số là ngăn cách hàng nghìn.
 * @param {string} str
 * @returns {number}
 */
export function parseWeightNumber(str) {
  if (!str) return 0;
  const s = String(str).trim();
  const decimalMatch = s.match(/[.,](\d{1,2})$/);
  if (decimalMatch) {
    const decSepIndex = decimalMatch.index;
    const integerPart = s.slice(0, decSepIndex).replace(/[.,]/g, '');
    const decimalPart = decimalMatch[1];
    return parseFloat((integerPart || '0') + '.' + decimalPart);
  } else {
    const intStr = s.replace(/[.,]/g, '');
    return parseFloat(intStr);
  }
}

/**
 * Chuẩn hóa khối lượng từ chuỗi sang số nguyên (kg).
 * Xử lý dấu chấm ngăn cách hàng nghìn (VD: "6.090" -> 6090, "12.350" -> 12350).
 * "6,5" và "6.5" làm tròn 1 lần thành 7.
 * "1.250,5" làm tròn 1 lần thành 1251.
 * Chuỗi còn chữ không phải đơn vị kg, tấn, m³ thì trả 0.
 * @param {string|number} rawWeight
 * @returns {number}
 */
export function normalizeWeight(rawWeight) {
  if (rawWeight == null) return 0;
  if (typeof rawWeight === 'number') {
    if (!isFinite(rawWeight) || isNaN(rawWeight)) return 0;
    return Math.round(rawWeight);
  }

  const str = String(rawWeight).trim();
  if (!str) return 0;

  // Nếu chuỗi đã có tiền tố R (VD: "R450" hoặc "r450")
  const cleanStr = str.replace(/^[Rr]\s*/, '').trim();

  // Kiểm tra đơn vị thể tích m3, m³, khối, mét khối -> quy đổi 1 m3 = 1000 kg
  const isVolume = /(?:m3|m³|khối|khoi|mét\s*khối|met\s*khoi)/i.test(cleanStr);
  if (isVolume) {
    let rem = cleanStr.replace(/(?:m3|m³|khối|khoi|mét\s*khối|met\s*khoi)/gi, '').trim();
    if (/\p{L}/u.test(rem)) return 0;
    const volNum = parseWeightNumber(rem);
    if (!isNaN(volNum) && volNum > 0) {
      return Math.round(volNum * 1000);
    }
    return 0;
  }

  // Kiểm tra đơn vị tấn -> quy đổi 1 tấn = 1000 kg (nếu <= 50 tấn)
  const isTan = /(?:tấn|tan)/i.test(cleanStr);
  if (isTan) {
    let rem = cleanStr.replace(/(?:tấn|tan)/gi, '').trim();
    if (/\p{L}/u.test(rem)) return 0;
    const tanNum = parseWeightNumber(rem);
    if (!isNaN(tanNum) && tanNum > 0 && tanNum <= 50) {
      return Math.round(tanNum * 1000);
    }
    return 0;
  }

  // Đơn vị kg hoặc số thuần
  let rem = cleanStr.replace(/kg\b/gi, '').trim();
  // Chuỗi còn chữ không phải đơn vị kg, tấn hoặc m³ thì trả 0
  if (/\p{L}/u.test(rem)) return 0;

  const num = parseWeightNumber(rem);
  return isNaN(num) || num <= 0 ? 0 : Math.round(num);
}

/**
 * Kiểm tra biển số xe có phải xe bồn công ty Sao Sáng hay không.
 * Các xe bồn: 99C-04155, 99C-09755, 99C-12650, 99H-09228
 * Kể cả khi nhận diện thiếu chữ 99C/99H (chỉ có 04155, 09755, 12650, 09228 hoặc 041.55).
 * @param {string} plateNumber
 * @param {string[]} [customTankers]
 * @returns {boolean}
 */
export function isCompanyTanker(plateNumber, customTankers = COMPANY_TANKER_PLATES) {
  if (!plateNumber) return false;

  // Bỏ dấu, khoảng trắng, gạch ngang, dấu chấm và viết hoa
  const cleanPlate = String(plateNumber)
    .replace(/[^A-Za-z0-9]/g, '')
    .toUpperCase();

  if (!cleanPlate) return false;

  // Xe hút 99C-09755 là duy nhất: 9755 / 09755 / 99*-09755 / 99*-9755 đều thuộc xe này
  if (/(?:^|[^0-9])0?9755$/.test(cleanPlate) && /^(?:\d{2}[A-Z]{1,2})?0?9755$/.test(cleanPlate)) {
    if (!/^\d{2}[A-Z]{1,2}/.test(cleanPlate) || cleanPlate.startsWith('99')) {
      return true;
    }
  }

  // Kiểm tra 4 mã số cốt lõi
  for (const code of COMPANY_TANKER_CODES) {
    if (cleanPlate.includes(code)) {
      return true;
    }
  }

  // Kiểm tra danh sách biển số đầy đủ
  for (const tanker of customTankers) {
    const cleanTanker = tanker.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    if (cleanPlate.includes(cleanTanker) || cleanTanker.includes(cleanPlate)) {
      // Đảm bảo không match nếu chỉ có 1-2 ký tự chung
      if (cleanPlate.length >= 4) return true;
    }
  }

  return false;
}

/**
 * Chuẩn hóa tên chất thải tiếng Việt
 * @param {string} name
 * @returns {string}
 */
export function normalizeWasteName(name) {
  if (!name) return 'Nước thải';
  return String(name).trim().replace(/\s+/g, ' ');
}

/**
 * Phân loại khối lượng & loại chất thải theo quy tắc:
 * 1. Xe công ty: Luôn là "Nước thải" hoặc "Bùn", khối lượng là SỐ NGUYÊN (không tiền tố R).
 * 2. Lọc rác/chất thải rắn: Chứa 'rác', 'rac', 'keo', 'giẻ', 'gie' (và không đi bằng 4 xe bồn trên)
 *    -> thêm "R" vào trước khối lượng (VD: 450 -> "R450").
 * 3. Nước/bùn/axit/lỏng/dung dịch: Giữ nguyên số nguyên.
 *
 * @param {string|number} rawWeight
 * @param {string} rawWasteName
 * @param {string} plateNumber
 * @param {string[]} [companyTankers]
 * @param {string[]} [wasteKeywords]
 * @returns {{ weight: number|string, wasteType: string, isCompanyTanker: boolean, isSolidWaste: boolean }}
 */
export function classifyWeight(
  rawWeight,
  rawWasteName = '',
  plateNumber = '',
  companyTankers = COMPANY_TANKER_PLATES,
  wasteKeywords = SOLID_KEYWORDS,
  rawUnitNote = ''
) {
  // Hỗ trợ trường hợp truyền unit note ở tham số thứ 2 hoặc truyền object
  if (typeof rawWasteName === 'object' && rawWasteName !== null) {
    rawUnitNote = rawWasteName.unit_note || rawWasteName.unitNote || rawUnitNote;
    rawWasteName = rawWasteName.wasteName || rawWasteName.waste_name || '';
  } else if (typeof rawWasteName === 'string' && /(?:m3|m³|khối|khoi|mét\s*khối|met\s*khoi)/i.test(rawWasteName) && !rawUnitNote) {
    rawUnitNote = rawWasteName;
    rawWasteName = '';
  }

  let numericWeight = normalizeWeight(rawWeight);
  const isTanker = isCompanyTanker(plateNumber, companyTankers);

  let wasteType = normalizeWasteName(rawWasteName);
  const lowerName = wasteType.toLowerCase();

  // Phát hiện đơn vị thể tích từ rawWeight hoặc rawUnitNote (VD: "5 m3", "5 m³", "5 khối", "5 mét khối")
  const rawStr = `${rawWeight || ''} ${rawUnitNote || ''}`;
  const hasVolumeUnit = /(?:m3|m³|khối|khoi|mét\s*khối|met\s*khoi)/i.test(rawStr);

  let unitNote = '';
  let isVolumeConverted = false;
  let needsConfirmation = false;
  let proposedWeight = numericWeight;
  let proposedUnitNote = '';
  let confirmationReason = '';

  // Trường hợp 1: Có ghi rõ đơn vị thể tích m3 / mét khối TRÊN CHỨNG TỪ HOẶC TIN NHẮN
  if (hasVolumeUnit) {
    const volMatch = rawStr.match(/(\d+(?:[.,]\d+)?)\s*(?:m3|m³|khối|khoi|mét\s*khối|met\s*khoi)/i);
    const volValue = volMatch ? parseWeightNumber(volMatch[1]) : (numericWeight >= 1000 ? numericWeight / 1000 : numericWeight);
    if (volValue > 0) {
      if (numericWeight < 1000) {
        numericWeight = Math.round(volValue * 1000);
      }
      unitNote = `${volValue} m³ (${volValue} mét khối)`;
      isVolumeConverted = true;
      needsConfirmation = false;
    }
  }

  // Kiểm tra từ khóa rác/chất thải rắn và chất lỏng trước để không gắn nhầm đề xuất m³ cho vật rắn đi kèm xe bồn
  const hasSolidKeyword = wasteKeywords.some((kw) => lowerName.includes(kw.toLowerCase()));
  const isLiquid = isLiquidWasteName(lowerName);
  const isSolidCandidate = hasSolidKeyword && !isLiquid;

  // Trường hợp 2: KHÔNG ghi rõ đơn vị m3, nhưng xe bồn hoặc chất thải lỏng bể phốt/nước thải ghi số nhỏ <= 35 (VD ghi "5")
  // TUYỆT ĐỐI KHÔNG TỰ ĐỘNG MÁY MÓC: Giữ nguyên số gốc, đề xuất quy đổi và BẬT CỜ HỎI Ý KIẾN QUẢN LÝ QUA TELEGRAM
  // Lưu ý: KHÔNG áp dụng đề xuất m³ cho vật rắn thực thụ (giẻ lau, găng tay, bao bì...) đi kèm trên phiếu xe bồn
  const isSepticOrLiquid = (isTanker && !isSolidCandidate) || /nước|bể phốt|be phot|hút bể|axit|acid|dung dịch|bùn/i.test(lowerName);
  if (!isVolumeConverted && isSepticOrLiquid && numericWeight > 0 && numericWeight <= 35) {
    needsConfirmation = true;
    proposedWeight = numericWeight * 1000;
    proposedUnitNote = `${numericWeight} m³`;
    confirmationReason = `Phiếu chỉ ghi số "${rawWeight}" nhưng không ghi rõ đơn vị m³ hay kg`;
    unitNote = `Chưa rõ đơn vị (Đề xuất: ${numericWeight} m³ = ${proposedWeight} kg)`;
  }

  // Quy tắc 1: Xe bồn công ty (04155, 09755, 12650, 09228):
  // - Luôn là chất thải dạng lỏng: Khối lượng là SỐ NGUYÊN (không có tiền tố R).
  // - BẮT BUỘC GIỮ NGUYÊN TÊN CHẤT THẢI THỰC TẾ trên phiếu (VD: "Hút bể dầu", "2016 nước thải nhiễm TPNH", "FECL3", "Bùn", "Dung dịch tẩy rửa", "Nước bể phốt", v.v.).
  // - Nếu là bùn thải -> chuẩn hóa về "Bùn".
  // - NGOẠI LỆ: Nếu dòng có từ khóa chất thải rắn (giẻ lau, găng tay, bao bì...) với khối lượng nhỏ lẻ (< 500 kg)
  //   nằm chung phiếu xe bồn (VD: FECL3 3.150 kg + Găng tay vải 34 kg) -> giữ nguyên tên gốc & gắn tiền tố R để tách khỏi tổng nước thải.
  // - Chỉ tự động đổi thành "Nước thải" nếu để trống tên hoặc chuyến lớn (>= 500 kg) ghi nhầm từ khóa "rác".
  if (isTanker) {
    if (isSolidCandidate && numericWeight > 0 && numericWeight < 500) {
      return {
        weight: `R${numericWeight}`,
        wasteType,
        isCompanyTanker: false,
        isSolidWaste: true,
        unitNote,
        isVolumeConverted,
        needsConfirmation: false,
        proposedWeight: numericWeight,
        proposedUnitNote: '',
        confirmationReason: '',
        valueOf() { return this.weight; },
      };
    }

    let finalName = rawWasteName ? normalizeWasteName(rawWasteName) : 'Nước thải';
    if (finalName.toLowerCase().includes('bùn') || finalName.toLowerCase().includes('bun')) {
      finalName = 'Bùn';
    } else if (isSolidCandidate) {
      finalName = 'Nước thải';
    }

    return {
      weight: numericWeight,
      wasteType: finalName,
      isCompanyTanker: true,
      isSolidWaste: false,
      unitNote,
      isVolumeConverted,
      needsConfirmation,
      proposedWeight,
      proposedUnitNote,
      confirmationReason,
      valueOf() { return this.weight; },
    };
  }

  // Quy tắc 2 & 3: Xe ngoài hoặc không xác định xe
  if (isSolidCandidate) {
    // Thêm tiền tố "R" vào trước khối lượng (VD: "R450")
    return {
      weight: `R${numericWeight}`,
      wasteType,
      isCompanyTanker: false,
      isSolidWaste: true,
      unitNote,
      isVolumeConverted,
      needsConfirmation: false,
      proposedWeight: numericWeight,
      proposedUnitNote: '',
      confirmationReason: '',
      valueOf() { return this.weight; },
    };
  }

  // Mặc định là chất lỏng / nước thải hợp lệ
  return {
    weight: numericWeight,
    wasteType,
    isCompanyTanker: false,
    isSolidWaste: false,
    unitNote,
    isVolumeConverted,
    needsConfirmation,
    proposedWeight,
    proposedUnitNote,
    confirmationReason,
    valueOf() { return this.weight; },
  };
}

export default {
  COMPANY_TANKER_PLATES,
  COMPANY_TANKER_CODES,
  SOLID_KEYWORDS,
  MAX_TRUCK_WEIGHT_KG,
  formatCtnhCode,
  extractWasteCodeAndCleanName,
  isLiquidWasteName,
  normalizeWeight,
  isCompanyTanker,
  normalizeWasteName,
  classifyWeight,
  validateRecordSanity,
};


/**
 * Kiểm tra tính hợp lý (Sanity check) của số liệu trích xuất trước khi ghi Excel
 * - Khối lượng hợp lý: từ 5kg đến 15.000kg (xe thường tối đa ~8 tấn, quá tải tối đa ~15 tấn).
 * - Nghi ngờ nếu > 15.000kg hoặc <= 0kg.
 * - Nghi ngờ nếu xe bồn công ty (04155, 09755, 12650, 09228) mà khối lượng < 500kg.
 * @param {object} record
 * @returns {{ isSuspect: boolean, reason: string }}
 */
export function validateRecordSanity(record) {
  if (!record) return { isSuspect: true, reason: 'Bản ghi rỗng' };

  const numWeight = normalizeWeight(record.weight);
  const isTanker = record.isCompanyTanker || isCompanyTanker(record.plateNumber);

  if (numWeight <= 0) {
    return { isSuspect: true, reason: 'Khối lượng bằng 0 hoặc không hợp lệ' };
  }

  if (numWeight > MAX_TRUCK_WEIGHT_KG) {
    return {
      isSuspect: true,
      reason: `Khối lượng ${numWeight.toLocaleString('vi-VN')} kg vượt quá tải trọng tối đa của 1 chuyến xe (> ${MAX_TRUCK_WEIGHT_KG.toLocaleString('vi-VN')} kg) — cần kiểm tra chữ số gạch xóa hoặc nhầm dấu`,
    };
  }

  if (isTanker && numWeight < 500) {
    return { isSuspect: true, reason: `Xe bồn công ty (${record.plateNumber || 'Bồn'}) nhưng khối lượng quá nhỏ (${numWeight} kg < 500 kg)` };
  }

  return { isSuspect: false, reason: '' };
}
