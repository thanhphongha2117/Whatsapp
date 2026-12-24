// src/confirmation.js
// Module quản lý các trường hợp số liệu không xác định rõ & tương tác hỏi ý kiến quản lý qua Telegram
// Cung cấp 3 lựa chọn: [✅ Đồng ý] [❌ Giữ nguyên] [✏️ Phương án khác: Nhập số kg]

import {
  createPendingConfirmation,
  updatePendingTelegramMsgId,
  getPendingConfirmation,
  setPendingWaitingInput,
  getWaitingInputConfirmation,
  resolvePendingConfirmation,
  markProcessed,
  extractCleanMsgId,
  recordOcrCorrection,
  getBotState,
  setBotState,
} from './database.js';
import {
  initExcel,
  appendRecords,
  saveExcel,
  getWorkingWorksheet,
  findRecordInExcel,
  updateRecordInExcel,
  normalizeDateToISO,
} from './excel.js';
import { formatNumber } from './reporter.js';
import { normalizePlate } from './formatters.js';

/**
 * Gửi tin nhắn yêu cầu quản lý xác nhận số liệu lên Telegram
 * @param {object} bot - Thể hiện TelegramBot
 * @param {string|number} chatId
 * @param {object} pendingData
 * @param {object} db - SQLite database
 * @returns {Promise<number>} ID của bản ghi pending_confirmations
 */
export async function sendConfirmationToTelegram(bot, chatId, pendingData, db) {
  if (!bot || !chatId || !pendingData) return null;

  let pendingId = null;
  if (db) {
    pendingId = createPendingConfirmation(db, pendingData);
  }

  const rawWt = pendingData.rawWeight || pendingData.weight || '';
  const propWt = pendingData.proposedWeight || rawWt;
  const unitNoteStr = pendingData.proposedUnitNote ? ` (${pendingData.proposedUnitNote})` : '';

  let text = '';
  let keyboard = null;

  const isDualOcrConflict = /Hai mô hình AI đọc lệch nhau|Trùng mẫu số AI từng đọc nhầm/i.test(pendingData.reason || '');

  if (pendingData.isBlurry || pendingData.docType === 'Anh_mo') {
    text = [
      '⚠️ <b>CẦN XÁC NHẬN CHỨNG TỪ: HÌNH ẢNH MỜ / KHÔNG ĐỌC ĐƯỢC CHỮ</b>',
      '',
      'Hệ thống phát hiện tin nhắn chứng từ có hình ảnh bị mờ hoặc không thể tải rõ:',
      `• <b>Người gửi:</b> ${pendingData.sender || 'Không rõ'}`,
      `• <b>Thời gian:</b> ${pendingData.time || ''} ngày ${pendingData.date || ''}`,
      `• <b>Nội dung tin nhắn:</b> ${pendingData.note || 'Không có văn bản kèm theo'}`,
      `• <b>Lý do:</b> ${pendingData.reason || 'Hình ảnh bị mờ hoặc kẹt giải mã media'}`,
      '',
      '👉 <i>Vui lòng chọn phương án xử lý bên dưới:</i>',
    ].join('\n');

    keyboard = {
      inline_keyboard: [
        [
          {
            text: '✏️ Nhập khối lượng & biển số bằng tay',
            callback_data: `conf_edit:${pendingId}`,
          },
        ],
        [
          {
            text: '🔄 Thử lại ảnh ở ca sau',
            callback_data: `conf_retry:${pendingId}`,
          },
          {
            text: '⏭️ Bỏ qua tin này',
            callback_data: `conf_skip:${pendingId}`,
          },
        ],
      ],
    };
  } else if (isDualOcrConflict) {
    text = [
      '🔍 <b>ĐỐI CHIẾU CHÉO PHÁT HIỆN LỆCH SỐ CHỨNG TỪ</b>',
      '',
      `• <b>Biển số:</b> ${pendingData.plateNumber || 'Chưa rõ'}`,
      `• <b>Nguồn thải:</b> ${pendingData.source || 'Chưa rõ'}`,
      `• <b>Loại chất thải:</b> ${pendingData.wasteName || 'Nước thải'}`,
      `• <b>Thời gian:</b> ${pendingData.time || ''} ngày ${pendingData.date || ''}`,
      `• <b>Chi tiết lệch:</b> ${pendingData.reason}`,
      '',
      '👉 <i>Vui lòng chọn số đúng bên dưới (hệ thống sẽ ghi nhớ để tránh nhầm lần sau):</i>',
    ].join('\n');

    keyboard = {
      inline_keyboard: [
        [
          {
            text: `✅ Chọn: ${formatNumber(propWt)} kg`,
            callback_data: `conf_appr:${pendingId}`,
          },
          {
            text: `✅ Chọn: ${formatNumber(rawWt)} kg`,
            callback_data: `conf_keep:${pendingId}`,
          },
        ],
        [
          {
            text: '✏️ Nhập số kg khác',
            callback_data: `conf_edit:${pendingId}`,
          },
        ],
      ],
    };
  } else {
    text = [
      '⚠️ <b>CẦN XÁC NHẬN SỐ LIỆU CHỨNG TỪ</b>',
      '',
      'Phát hiện chuyến xe chưa xác định rõ thông tin khối lượng:',
      `• <b>Biển số:</b> ${pendingData.plateNumber || 'Chưa rõ'}`,
      `• <b>Nguồn thải:</b> ${pendingData.source || 'Chưa rõ'}`,
      `• <b>Loại chất thải:</b> ${pendingData.wasteName || 'Nước thải'}`,
      `• <b>Thời gian:</b> ${pendingData.time || ''} ngày ${pendingData.date || ''}`,
      `• <b>Số ghi nhận:</b> <code>${rawWt}</code> (${pendingData.reason || 'Chưa rõ đơn vị'})`,
      `• <b>Đề xuất xử lý:</b> Quy đổi sang <b>${formatNumber(propWt)} kg</b>${unitNoteStr}`,
      '',
      'Vui lòng chọn cách xử lý bên dưới:',
    ].join('\n');

    keyboard = {
      inline_keyboard: [
        [
          {
            text: `✅ Đồng ý: ${formatNumber(propWt)} kg`,
            callback_data: `conf_appr:${pendingId}`,
          },
          {
            text: `❌ Giữ nguyên: ${rawWt} kg`,
            callback_data: `conf_keep:${pendingId}`,
          },
        ],
        [
          {
            text: '✏️ Phương án khác: Nhập số kg',
            callback_data: `conf_edit:${pendingId}`,
          },
        ],
      ],
    };
  }

  try {
    const sentMsg = await bot.sendMessage(chatId, text, {
      parse_mode: 'HTML',
      reply_markup: keyboard,
    });

    if (db && pendingId && sentMsg && sentMsg.message_id) {
      updatePendingTelegramMsgId(db, pendingId, sentMsg.message_id);
    }

    console.log(`📩 [Telegram Confirm] Đã gửi thông báo xác nhận #${pendingId} lên Telegram (MsgID: ${sentMsg?.message_id}).`);
    return pendingId;
  } catch (err) {
    console.warn('⚠️ Lỗi gửi thông báo xác nhận lên Telegram:', err.message);
    return pendingId;
  }
}

/**
 * Xử lý khi người dùng bấm các nút xác nhận trên Telegram
 * @param {object} bot
 * @param {object} query
 * @param {object} db
 * @param {string} excelPath
 * @returns {Promise<boolean>}
 */
/**
 * Thực hiện xác nhận và đồng bộ pending vào Excel & SQLite theo đúng quy định Mục 2:
 * 1. Callback chỉ xử lý status pending hoặc waiting_input. Trạng thái khác -> idempotent, bỏ qua.
 * 2. Cấm fallback 5000. proposed rỗng hoặc <= 0 -> báo lỗi, không ghi Excel.
 * 3. Đọc file Excel từ đĩa tìm msgId (hoặc plate + tripDate):
 *    - Nếu chưa có: ghi bằng appendRecords.
 *    - Nếu đã có và các trường quyết định khớp (msgId, ngày, biển số, khối lượng): không append lại; chỉ hoàn tất SQLite.
 *    - Nếu đã có nhưng dữ liệu không khớp: dừng, báo lỗi, không ghi đè, không đổi SQLite.
 * 4. Mở lại file Excel từ đĩa instance mới để xác thực dòng đã thực sự tồn tại trên đĩa.
 * 5. Chỉ sau khi xác nhận trên đĩa mới cập nhật SQLite (confirmed/done) và gửi Telegram thành công.
 * 6. saveExcel lỗi thì giữ pending để xử lý lại, không gửi Telegram thành công.
 */
async function executeConfirmPending(bot, chatId, db, excelPath, pending, { targetWeight, note, reason, resolveStatus }) {
  // 1. Callback chỉ xử lý status pending hoặc waiting_input
  if (pending.status !== 'pending' && pending.status !== 'waiting_input') {
    console.log(`[Idempotent] Yêu cầu pending #${pending.id} đã ở trạng thái '${pending.status}', bỏ qua.`);
    return false;
  }

  // 2. Cấm fallback 5000: proposed không hợp lệ thì báo lỗi và không ghi Excel
  const parsedWeight = typeof targetWeight === 'number' ? targetWeight : parseInt(String(targetWeight).replace(/\D/g, ''), 10);
  if (isNaN(parsedWeight) || parsedWeight <= 0) {
    if (bot && chatId) {
      await bot.sendMessage(chatId, '⚠️ Số liệu khối lượng không hợp lệ. Không thể ghi nhận vào Excel!');
    }
    return false;
  }

  // 3. Đọc file Excel từ đĩa tìm đúng dòng khớp (kể cả khi 1 phiếu nhiều dòng chung msgId)
  const exactRow = await findRecordInExcel(excelPath, {
    msgId: pending.msg_id,
    plateNumber: pending.plate_number,
    tripDate: pending.trip_date,
    wasteName: pending.waste_name,
    weight: parsedWeight,
  });

  if (exactRow) {
    // Dữ liệu đã khớp hoàn toàn trên đĩa (idempotent hoặc crash sau khi ghi file)
    // Không append lại; chỉ hoàn tất trạng thái SQLite
    if (db) {
      resolvePendingConfirmation(db, pending.id, { status: resolveStatus, resolvedWeight: String(parsedWeight) });
      if (pending.msg_id) {
        markProcessed(db, pending.msg_id, {
          date: pending.trip_date,
          time: pending.trip_time,
          wasteName: pending.waste_name,
          source: pending.source,
          plateNumber: pending.plate_number,
          weight: parsedWeight,
          status: 'done',
        });
      }
    }

    if (bot && chatId) {
      await bot.sendMessage(chatId, `✅ Dữ liệu chuyến xe <b>${pending.plate_number}</b> (${formatNumber(parsedWeight)} kg) đã tồn tại đầy đủ và chính xác trên file Excel. Đã hoàn tất trạng thái hệ thống.`, { parse_mode: 'HTML' });
    }
    return true;
  }

  const existingRow = await findRecordInExcel(excelPath, {
    msgId: pending.msg_id,
    plateNumber: pending.plate_number,
    tripDate: pending.trip_date,
    wasteName: pending.waste_name,
  });

  const isMultiTripSheetHold = /tổng khối lượng toàn phiếu/i.test(pending.reason || '');
  if (existingRow && !isMultiTripSheetHold) {
    const rowWeightNum = typeof existingRow.weight === 'number' ? existingRow.weight : parseInt(String(existingRow.weight).replace(/\D/g, ''), 10);
    // Dữ liệu không khớp trên cùng chuyến: dừng, báo lỗi và không ghi đè
    if (bot && chatId) {
      await bot.sendMessage(chatId, `⚠️ <b>KHÔNG THỂ GHI ĐÈ:</b> Chuyến xe <b>${pending.plate_number}</b> đã tồn tại trên Excel với khối lượng khác (${formatNumber(rowWeightNum)} kg). Dừng ghi đè dữ liệu.`, { parse_mode: 'HTML' });
    }
    return false;
  }

  // 4. Dòng này chưa có trên đĩa -> ghi bằng appendRecords
  const workbook = await initExcel(excelPath);
  const newRecord = {
    msgId: pending.msg_id || '',
    date: pending.trip_date || '',
    time: pending.trip_time || '',
    source: pending.source || '',
    wasteName: pending.waste_name || '',
    weight: parsedWeight,
    plateNumber: pending.plate_number || '',
    docType: pending.doc_type || 'Chứng từ',
    sender: pending.sender || '',
    note: note || pending.proposed_unit_note || '',
    highlightYellow: true,
    isConfirmedFromTelegram: true,
  };

  await appendRecords(workbook, [newRecord]);
  await saveExcel(workbook, excelPath);

  // 5. MỞ LẠI FILE CHÍNH TỪ ĐĨA VÀ XÁC NHẬN DÒNG TƯƠNG ỨNG ĐÃ TỒN TẠI
  const verifyRow = await findRecordInExcel(excelPath, {
    msgId: pending.msg_id,
    plateNumber: pending.plate_number,
    tripDate: pending.trip_date,
    wasteName: pending.waste_name,
    weight: parsedWeight,
  });

  if (!verifyRow) {
    throw new Error('Xác nhận thất bại: Không tìm thấy dòng vừa ghi trên đĩa.');
  }

  // 6. Hoàn tất trạng thái SQLite sau khi đã xác nhận file đĩa
  if (db) {
    resolvePendingConfirmation(db, pending.id, { status: resolveStatus, resolvedWeight: String(parsedWeight) });
    if (pending.msg_id) {
      markProcessed(db, pending.msg_id, {
        date: pending.trip_date,
        time: pending.trip_time,
        wasteName: pending.waste_name,
        source: pending.source,
        plateNumber: pending.plate_number,
        weight: parsedWeight,
        status: 'done',
      });
    }

    // Tự động lưu kinh nghiệm nếu là đối chiếu 2 mô hình lệch nhau hoặc người dùng nhập tay sửa số AI
    const rawNum = parseInt(String(pending.raw_weight || '').replace(/\D/g, ''), 10);
    const propNum = parseInt(String(pending.proposed_weight || '').replace(/\D/g, ''), 10);
    const isDualOrConfusion = /Hai mô hình AI đọc lệch nhau|Trùng mẫu số AI từng đọc nhầm/i.test(pending.reason || '');
    if (isDualOrConfusion || resolveStatus === 'custom') {
      const wrongNum = (!isNaN(rawNum) && rawNum > 0 && rawNum !== parsedWeight)
        ? rawNum
        : ((!isNaN(propNum) && propNum > 0 && propNum !== parsedWeight) ? propNum : null);
      if (wrongNum) {
        recordOcrCorrection(db, {
          msgId: pending.msg_id,
          sender: pending.sender || '',
          source: pending.source || '',
          wasteName: pending.waste_name || '',
          plateNumber: pending.plate_number || '',
          aiWrongWeight: String(wrongNum),
          correctedWeight: String(parsedWeight),
          note: resolveStatus === 'custom' ? 'Quản lý sửa tay qua Telegram' : (pending.reason || ''),
        });
      }
    }
  }

  // 7. Gửi thông báo Telegram thành công sau khi dòng đã được xác nhận là có trong file Excel chính
  if (bot && chatId) {
    const successMsg = [
      '✅ <b>ĐÃ XÁC NHẬN VÀ LƯU THÀNH CÔNG:</b>',
      `• Xe: <b>${pending.plate_number}</b> (${pending.waste_name})`,
      `• Nguồn: <b>${pending.source}</b>`,
      `• Khối lượng chốt: <b>${formatNumber(parsedWeight)} kg</b>`,
      '• Đã lưu vào file Excel chính và hệ thống tính tổng báo cáo.',
    ].join('\n');
    await bot.sendMessage(chatId, successMsg, { parse_mode: 'HTML' });
  }

  return true;
}

/**
 * Xử lý khi người dùng bấm các nút xác nhận trên Telegram
 * @param {object} bot
 * @param {object} query
 * @param {object} db
 * @param {string} excelPath
 * @returns {Promise<boolean>}
 */
export async function handleConfirmationCallback(bot, query, db, excelPath) {
  const data = query.data || '';
  if (!data.startsWith('conf_')) return false;

  const parts = data.split(':');
  const action = parts[0]; // conf_appr, conf_keep, conf_edit
  const pendingId = parseInt(parts[1], 10);
  const chatId = String(query.message.chat.id);

  if (isNaN(pendingId)) return false;

  const pending = db ? getPendingConfirmation(db, pendingId) : null;
  if (!pending) {
    if (bot && chatId) {
      await bot.sendMessage(chatId, '⚠️ Không tìm thấy yêu cầu xác nhận tương ứng hoặc yêu cầu đã quá hạn.');
    }
    return true;
  }

  // Callback chỉ xử lý status pending hoặc waiting_input (Idempotent: lặp lại không append/update lần thứ hai)
  if (pending.status !== 'pending' && pending.status !== 'waiting_input') {
    console.log(`[Idempotent] Bỏ qua callback lặp lại cho pending #${pendingId} (trạng thái hiện tại: ${pending.status}).`);
    return true;
  }

  // 1. Quản lý bấm: Đồng ý phương án đề xuất
  if (action === 'conf_appr') {
    // Cấm fallback 5000: proposed không hợp lệ thì báo lỗi và không ghi Excel
    if (!pending.proposed_weight || !String(pending.proposed_weight).trim()) {
      if (bot && chatId) {
        await bot.sendMessage(chatId, '⚠️ Khối lượng đề xuất không hợp lệ hoặc đang để trống. Không ghi nhận vào Excel!');
      }
      return false;
    }

    const proposedNum = parseInt(String(pending.proposed_weight).replace(/\D/g, ''), 10);
    if (isNaN(proposedNum) || proposedNum <= 0) {
      if (bot && chatId) {
        await bot.sendMessage(chatId, '⚠️ Khối lượng đề xuất không hợp lệ. Không ghi nhận vào Excel!');
      }
      return false;
    }

    const note = pending.proposed_unit_note ? `${pending.proposed_unit_note} (Đã xác nhận)` : 'Đã xác nhận quy đổi';
    return await executeConfirmPending(bot, chatId, db, excelPath, pending, {
      targetWeight: proposedNum,
      note,
      reason: 'Quản lý duyệt quy đổi trên Telegram',
      resolveStatus: 'approved',
    });
  }

  // 2. Quản lý bấm: Giữ nguyên số gốc
  if (action === 'conf_keep') {
    const rawNum = parseInt(String(pending.raw_weight).replace(/\D/g, ''), 10);
    if (isNaN(rawNum) || rawNum <= 0) {
      if (bot && chatId) {
        await bot.sendMessage(chatId, '⚠️ Số gốc không hợp lệ. Không thể ghi nhận vào Excel!');
      }
      return false;
    }

    return await executeConfirmPending(bot, chatId, db, excelPath, pending, {
      targetWeight: rawNum,
      note: 'Quản lý xác nhận giữ nguyên số gốc',
      reason: 'Quản lý chọn giữ nguyên trên Telegram',
      resolveStatus: 'rejected',
    });
  }

  // 3. Quản lý bấm: Phương án khác (nhập số kg)
  if (action === 'conf_edit') {
    if (db) {
      setPendingWaitingInput(db, pendingId, chatId);
    }

    const editPrompt = [
      '✏️ <b>NHẬP THÔNG TIN CHỨNG TỪ:</b>',
      `Đang xử lý chứng từ #${pendingId}${pending.plate_number ? ` (Xe: <b>${pending.plate_number}</b>)` : ''}.`,
      '',
      '👉 Hãy nhắn số kg (kèm biển số nếu chưa có), ví dụ:',
      '• <code>5000</code>',
      '• <code>xe 04155 4500 kg</code>',
      '• <code>99H-09228 11690</code>',
    ].join('\n');

    if (bot && chatId) {
      await bot.sendMessage(chatId, editPrompt, { parse_mode: 'HTML' });
    }
    return true;
  }

  // 4. Quản lý bấm: Bỏ qua tin này
  if (action === 'conf_skip') {
    if (db) {
      resolvePendingConfirmation(db, pendingId, { status: 'skipped', resolvedWeight: null });
      if (pending.msg_id) {
        markProcessed(db, pending.msg_id, {
          date: pending.trip_date,
          time: pending.trip_time,
          sender: pending.sender,
          status: 'skipped_blurry_image',
        });
      }
    }
    if (bot && chatId) {
      await bot.sendMessage(chatId, `⏭️ Đã bỏ qua tin nhắn chứng từ #${pendingId} theo yêu cầu.`);
    }
    return true;
  }

  // 5. Quản lý bấm: Thử lại ca sau
  if (action === 'conf_retry') {
    if (bot && chatId) {
      await bot.sendMessage(chatId, `🔄 Hệ thống sẽ giữ trạng thái tin nhắn #${pendingId} và thử tải/giải mã lại ở ca quét tiếp theo.`);
    }
    return true;
  }

  return false;
}

/**
 * Xử lý khi quản lý nhập tin nhắn số kg hoặc ra lệnh điều chỉnh số liệu bằng lời văn
/**
 * Xác định hệ số quy đổi đơn vị khối lượng sang kg, tránh nhầm chữ "khối" trong cụm "khối lượng".
 * @param {string} unitStr
 * @param {string} fullText
 * @returns {number}
 */
function getWeightMultiplierToKg(unitStr, fullText = '') {
  const unit = (unitStr || '').trim().toLowerCase();
  if (/^(?:m3|m³|khối|khoi|tấn|tan)$/i.test(unit)) {
    return 1000;
  }
  if (/^kg$/i.test(unit)) {
    return 1;
  }

  // Fallback chỉ xét các đơn vị đứng độc lập, loại bỏ cụm "khối lượng" trước khi kiểm tra
  const textWithoutWeightLabel = String(fullText || '').replace(/kh[ốo]i\s*l[ưu][ợo]ng/gi, ' ');
  if (/(?:^|[\s\d])(?:m3|m³|khối|khoi|tấn|tan)(?=$|\s|[.,!?;:])/i.test(textWithoutWeightLabel)) {
    return 1000;
  }
  return 1;
}

/**
 * Phân tích câu lệnh sửa số liệu tự nhiên từ quản lý trên Telegram
 * Hỗ trợ: "sửa xe 12436 thành 4000 kg", "sửa khối lượng Samsung SEVT sáng nay thành 10000kg",
 * "sửa Da all Vina ngày 11/12 thành 4 tấn", "sửa lại thành 4000 kg" (ngữ cảnh)
 * @param {string} text
 * @param {Date} [now]
 * @returns {object|null}
 */
export function parseNaturalEditCommand(text, now = new Date()) {
  if (!text || typeof text !== 'string') return null;
  const trimmed = text.trim();
  const editRegex = /(?:^|\b)(?:sửa|đổi|chỉnh|cập\s*nhật)\b([\s\S]*?)\b(?:thành|sang|về|là)\s+([0-9]+(?:[.,][0-9]+)?)\s*(kg|kí|ký|tấn|tan|khối|khoi|m3|m³)?\b/i;
  const m = trimmed.match(editRegex);
  if (!m) return null;

  let body = (m[1] || '').trim();
  const rawNumStr = m[2].trim();
  const unitStr = (m[3] || '').toLowerCase();

  let targetNum = 0;
  if (rawNumStr.includes(',') && !rawNumStr.includes('.')) {
    targetNum = parseFloat(rawNumStr.replace(',', '.'));
  } else {
    targetNum = parseFloat(rawNumStr.replace(/,/g, ''));
  }
  targetNum = Math.round(targetNum * getWeightMultiplierToKg(unitStr, trimmed));
  if (isNaN(targetNum) || targetNum <= 0) return null;

  // 1. Trích xuất biển số nếu có
  let plateQuery = '';
  const plateMatch = body.match(/(?:xe|biển(?:\s*số)?)\s*([0-9]{4,5}|99[A-Z0-9\.\-]+)/i) || body.match(/\b(99[A-Z]\-?[0-9.]{4,6})\b/i);
  if (plateMatch) {
    plateQuery = plateMatch[1].replace(/[^0-9]/g, '');
    body = body.replace(plateMatch[0], ' ');
  }

  // 2. Trích xuất ngày & buổi (sáng nay, chiều nay, hôm nay, hôm qua, ngày DD/MM)
  const fmtISO = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  let tripDateQuery = '';
  let timeWindow = null;

  if (/\bsáng\s*(?:hôm\s*)?nay\b/i.test(body)) {
    tripDateQuery = fmtISO(now);
    timeWindow = [0, 12];
    body = body.replace(/\bsáng\s*(?:hôm\s*)?nay\b/gi, ' ');
  } else if (/\bchiều\s*(?:hôm\s*)?nay\b/i.test(body)) {
    tripDateQuery = fmtISO(now);
    timeWindow = [12, 18];
    body = body.replace(/\bchiều\s*(?:hôm\s*)?nay\b/gi, ' ');
  } else if (/\btối\s*(?:hôm\s*)?nay\b/i.test(body)) {
    tripDateQuery = fmtISO(now);
    timeWindow = [18, 23];
    body = body.replace(/\btối\s*(?:hôm\s*)?nay\b/gi, ' ');
  } else if (/\bhôm\s*nay\b/i.test(body)) {
    tripDateQuery = fmtISO(now);
    body = body.replace(/\bhôm\s*nay\b/gi, ' ');
  } else if (/\bsáng\s*hôm\s*qua\b/i.test(body)) {
    const yest = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    tripDateQuery = fmtISO(yest);
    timeWindow = [0, 12];
    body = body.replace(/\bsáng\s*hôm\s*qua\b/gi, ' ');
  } else if (/\bchiều\s*hôm\s*qua\b/i.test(body)) {
    const yest = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    tripDateQuery = fmtISO(yest);
    timeWindow = [12, 18];
    body = body.replace(/\bchiều\s*hôm\s*qua\b/gi, ' ');
  } else if (/\bhôm\s*qua\b/i.test(body)) {
    const yest = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    tripDateQuery = fmtISO(yest);
    body = body.replace(/\bhôm\s*qua\b/gi, ' ');
  }

  const dateMatch = body.match(/(?:ngày\s+)?(\d{1,2})[\/\-](\d{1,2})(?:[\/\-](\d{2,4}))?/i);
  if (dateMatch) {
    const d = parseInt(dateMatch[1], 10);
    const mo = parseInt(dateMatch[2], 10);
    let yr = dateMatch[3] ? parseInt(dateMatch[3], 10) : now.getFullYear();
    if (yr < 100) yr += 2000;
    tripDateQuery = `${yr}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    body = body.replace(dateMatch[0], ' ');
  }

  // 3. Trích xuất giờ cụ thể (VD: "lúc 9h58", "09:58")
  let tripTimeQuery = '';
  const timeMatch = body.match(/(?:lúc\s+)?(\d{1,2})(?:h|:)(\d{2})\b/i);
  if (timeMatch) {
    tripTimeQuery = `${String(parseInt(timeMatch[1], 10)).padStart(2, '0')}:${timeMatch[2]}`;
    body = body.replace(timeMatch[0], ' ');
  }

  // 4. Phần còn lại là tên công ty / nguồn thải (nếu có)
  const sourceQuery = body
    .replace(/\b(?:lại|khối\s*lượng|số\s*liệu|số\s*cân|chuyến|dòng|của|tại|ở|ngày|lúc|xe)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return {
    targetNum,
    plateQuery,
    sourceQuery,
    tripDateQuery,
    tripTimeQuery,
    timeWindow,
  };
}

/**
 * Xử lý tin nhắn văn bản nhập số trực tiếp hoặc lệnh sửa khối lượng từ người dùng Telegram
 * @param {object} bot
 * @param {object} msg
 * @param {object} db
 * @param {string} excelPath
 * @returns {Promise<boolean>} True nếu đã xử lý điều chỉnh số liệu
 */
export async function handleCustomConfirmationText(bot, msg, db, excelPath, options = {}) {
  const text = (msg.text || '').trim();
  const chatId = String(msg.chat.id);
  const now = options.now instanceof Date ? options.now : new Date();

  // 1. Kiểm tra xem có yêu cầu nào đang chờ nhập số ('waiting_input') của ĐÚNG chat_id này không
  if (db) {
    const waitingPending = getWaitingInputConfirmation(db, chatId);
    if (waitingPending) {
      // Khi đang chờ số kg, bỏ qua biển số 4-5 chữ số đứng trước khối lượng
      let cleanText = text;
      if (waitingPending.plate_number) {
        const plateDigits = waitingPending.plate_number.replace(/[^0-9]/g, '');
        if (plateDigits) {
          cleanText = cleanText.replace(new RegExp(`(?:xe\\s*)?${plateDigits}\\s*(?:là|thành|=|:)?`, 'gi'), ' ');
        }
      }
      cleanText = cleanText.replace(/\bxe\s*[0-9]{4,5}\b\s*(?:(?:là|thành|=|:)\s*)?/gi, ' ');
      cleanText = cleanText.replace(/^\s*[0-9]{4,5}\b\s*(?:là|thành|=|:)\s*/i, ' ');

      // Tìm số khối lượng trong cleanText
      const numMatch = cleanText.match(/([0-9]+(?:[.,][0-9]+)?)\s*(kg|tấn|tan|m3|m³|khối|khoi)?/i);
      if (numMatch) {
        let rawNumStr = numMatch[1];
        let unitStr = (numMatch[2] || '').toLowerCase();
        let customWeight = 0;

        if (rawNumStr.includes(',') && !rawNumStr.includes('.')) {
          customWeight = parseFloat(rawNumStr.replace(',', '.'));
        } else {
          customWeight = parseFloat(rawNumStr.replace(/,/g, ''));
        }

        // "1,5 m3" thành 1500, "Khối lượng 4800 là số đã cân" giữ nguyên 4800
        customWeight = Math.round(customWeight * getWeightMultiplierToKg(unitStr, cleanText));

        if (customWeight > 0 && customWeight <= 45000) {
          if (!waitingPending.plate_number || waitingPending.plate_number === 'Chưa rõ') {
            const plateMatch = text.match(/(?:xe\s*)?([0-9]{4,5}|99[A-Z0-9\.\-]+)/i);
            if (plateMatch) {
              waitingPending.plate_number = plateMatch[1].trim();
            }
          }
          return await executeConfirmPending(bot, chatId, db, excelPath, waitingPending, {
            targetWeight: customWeight,
            note: `Điều chỉnh thủ công: ${formatNumber(customWeight)} kg`,
            reason: 'Quản lý nhập tay qua Telegram',
            resolveStatus: 'custom',
          });
        }
      }
    }
  }

  // 2. Nhận diện lệnh điều chỉnh tự nhiên từ quản lý (theo biển số, tên công ty, ngày/buổi/giờ hoặc ngữ cảnh gần nhất)
  const parsedEdit = parseNaturalEditCommand(text, now);
  if (parsedEdit) {
    let { targetNum, plateQuery, sourceQuery, tripDateQuery, tripTimeQuery, timeWindow } = parsedEdit;

    // Nếu người dùng nói chung chung ("sửa lại thành 4000kg") -> lấy ngữ cảnh chuyến vừa sửa trong 30 phút gần nhất
    if (!plateQuery && !sourceQuery && !tripDateQuery && !tripTimeQuery && db) {
      try {
        const ctxRaw = getBotState(db, `last_edit_context:${chatId}`, null);
        if (ctxRaw) {
          const ctx = JSON.parse(ctxRaw);
          if (ctx.updatedAt && now.getTime() - ctx.updatedAt <= 30 * 60 * 1000) {
            plateQuery = ctx.plateNumber || '';
            sourceQuery = ctx.source || '';
            tripDateQuery = ctx.date || '';
            tripTimeQuery = ctx.time || '';
            if (ctx.timeWindow) timeWindow = ctx.timeWindow;
          }
        }
      } catch {}
    }

    if (plateQuery || sourceQuery || tripDateQuery || tripTimeQuery) {
      const updated = await updateRecordInExcel(excelPath, {
        plateNumber: plateQuery || undefined,
        source: sourceQuery || undefined,
        tripDate: tripDateQuery || undefined,
        tripTime: tripTimeQuery || undefined,
        timeWindow: timeWindow || undefined,
        newWeight: targetNum,
        newNote: `Sửa theo yêu cầu Telegram: ${formatNumber(targetNum)} kg`,
        highlightYellow: true,
      });

      if (updated) {
        let learned = false;
        if (db) {
          setBotState(db, `last_edit_context:${chatId}`, JSON.stringify({
            plateNumber: updated.plateNumber || '',
            source: updated.source || '',
            date: updated.date || '',
            time: updated.time || '',
            timeWindow: timeWindow || null,
            updatedAt: now.getTime(),
          }));

          const oldWeightNum = parseInt(String(updated.oldWeight || '').replace(/\D/g, ''), 10);
          if (!isNaN(oldWeightNum) && oldWeightNum > 0 && oldWeightNum !== targetNum) {
            const corrId = recordOcrCorrection(db, {
              msgId: updated.msgId || '',
              source: updated.source || '',
              wasteName: updated.wasteName || '',
              plateNumber: updated.plateNumber || '',
              aiWrongWeight: String(oldWeightNum),
              correctedWeight: String(targetNum),
              note: 'Quản lý sửa trực tiếp qua Telegram',
            });
            learned = Boolean(corrId);
          }
        }
        if (bot && chatId) {
          const reply = [
            '✅ <b>ĐÃ SỬA SỐ LIỆU & BÔI VÀNG THÀNH CÔNG:</b>',
            `• Xe: <b>${updated.plateNumber || 'Không rõ'}</b> (Dòng ${updated.rowNumber}${updated.date ? `, ngày ${updated.date}` : ''}${updated.time ? ` lúc ${updated.time}` : ''})`,
            `• Nguồn thải: <b>${updated.source}</b>`,
            `• Khối lượng cũ: <code>${updated.oldWeight}</code>`,
            `• Khối lượng mới: <b>${formatNumber(targetNum)} kg</b>`,
            '• File Excel đã tự động đồng bộ và bôi vàng để bạn tiện kiểm tra lại.',
            ...(learned ? ['🧠 <i>Đã lưu ca sửa này vào bộ nhớ kinh nghiệm để AI tự đối chiếu tránh nhầm lại ở các lần sau.</i>'] : []),
          ].join('\n');
          await bot.sendMessage(chatId, reply, { parse_mode: 'HTML' });
        }
        return true;
      } else {
        if (bot && chatId) {
          const hint = [plateQuery && `biển "${plateQuery}"`, sourceQuery && `nguồn "${sourceQuery}"`, tripDateQuery && `ngày ${tripDateQuery}`].filter(Boolean).join(', ');
          await bot.sendMessage(chatId, `⚠️ Không tìm thấy chuyến xe khớp với (${hint}) trong file Excel để sửa.`);
        }
        return true;
      }
    }
  }

  return false;
}

export default {
  sendConfirmationToTelegram,
  handleConfirmationCallback,
  handleCustomConfirmationText,
  parseNaturalEditCommand,
};
