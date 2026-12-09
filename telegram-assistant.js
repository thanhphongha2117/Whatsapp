// telegram-assistant.js
// Dịch vụ Trợ lý Telegram Bot — Lắng nghe tin nhắn tra cứu và hỗ trợ quản lý 24/7
// Hỗ trợ đa người dùng: Xác thực mã bảo mật lần đầu và lưu vào danh sách tin cậy

import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import config from './src/config.js';
import { TelegramBot } from './src/telegram.js';
import { executeQuery } from './src/query.js';
import { calculateShiftReport, formatReportMessage } from './src/reporter.js';
import {
  initDB,
  isTrustedUser,
  addTrustedUser,
  removeTrustedUser,
  getTrustedUsers,
  updateTelegramHealth,
  enqueueWhatsAppAlert,
  getBotState,
  setBotState,
} from './src/database.js';
import { handleConfirmationCallback, handleCustomConfirmationText } from './src/confirmation.js';
import ExcelJS from 'exceljs';
import { parseDateSafe } from './src/excel.js';

let currentAllowedChatId = String(config.TELEGRAM_CHAT_ID || '');
let dbInstance = null;
let botInstance = null;

export function getDb() {
  if (!dbInstance) {
    dbInstance = initDB(config.DB_PATH);
  }
  return dbInstance;
}

export function getBot() {
  if (!botInstance) {
    const token = config.TELEGRAM_BOT_TOKEN;
    if (!token) {
      console.error('❌ Chưa cấu hình TELEGRAM_BOT_TOKEN trong file .env!');
      process.exit(1);
    }
    botInstance = new TelegramBot(token);
  }
  return botInstance;
}

// Bàn phím nút bấm mặc định cho người dùng
export const DEFAULT_KEYBOARD = {
  inline_keyboard: [
    [
      { text: '📊 24h qua', callback_data: 'report_24h' },
      { text: '📊 7 ngày qua', callback_data: 'report_7d' },
    ],
    [
      { text: '📊 30 ngày qua', callback_data: 'report_30d' },
      { text: '📥 Tải file Excel', callback_data: 'download_excel' },
    ],
  ],
};

/**
 * Xử lý tin nhắn văn bản từ người dùng
 * @param {object} msg
 * @param {object} [customDb]
 * @param {object} [customBot]
 * @param {string} [customExcelPath]
 */
export async function handleMessage(msg, customDb = null, customBot = null, customExcelPath = null) {
  const targetDb = customDb || dbInstance || getDb();
  const targetBot = customBot || botInstance || getBot();
  const targetExcel = customExcelPath || config.EXCEL_PATH;

  const chatId = String(msg.chat.id);
  const text = (msg.text || '').trim();
  const firstName = msg.from?.first_name || 'Bạn';
  const username = msg.from?.username ? `@${msg.from.username}` : '';

  // Tự động nhận diện và lưu Chat ID của quản trị viên khi chạy lần đầu
  if (!currentAllowedChatId) {
    currentAllowedChatId = chatId;
    addTrustedUser(targetDb, {
      chatId,
      firstName: 'Quản trị viên',
      username: msg.from?.username || '',
      role: 'admin',
    });
    try {
      const envPath = path.resolve(config.PROJECT_DIR, '.env');
      let envContent = fs.readFileSync(envPath, 'utf8');
      envContent = envContent.replace(/TELEGRAM_CHAT_ID=.*/, `TELEGRAM_CHAT_ID=${chatId}`);
      fs.writeFileSync(envPath, envContent, 'utf8');
      console.log(`🔒 Đã tự động liên kết và lưu Chat ID [${chatId}] vào file .env!`);
    } catch (err) {
      console.warn('⚠️ Lỗi khi lưu TELEGRAM_CHAT_ID vào .env:', err.message);
    }
  }

  // 1. KIỂM TRA QUYỀN TRUY CẬP (Bắt buộc gọi isTrustedUser trước khi xử lý tin nhắn và sửa Excel)
  const isTrusted = Boolean(isTrustedUser(targetDb, chatId)) || Boolean(currentAllowedChatId && chatId === currentAllowedChatId);

  if (!isTrusted) {
    const configuredPasscode = (config.TELEGRAM_PASSCODE || 'kt2026').trim();

    // Trường hợp 1: Người dùng nhập đúng mã bảo mật
    if (text === configuredPasscode) {
      addTrustedUser(targetDb, {
        chatId,
        firstName,
        username: msg.from?.username || '',
        role: 'user',
      });

      console.log(`✅ [Bảo mật] Người dùng mới ${firstName} (${chatId}) đã xác thực thành công mã bảo mật!`);

      // Thông báo cho người dùng mới
      const welcomeNew = [
        '✅ <b>XÁC THỰC MÃ BẢO MẬT THÀNH CÔNG!</b>',
        '',
        `Chào mừng <b>${firstName}</b> đã được cấp quyền truy cập hệ thống theo dõi vận hành & nước thải Sao Sáng Bắc Ninh.`,
        '',
        'Từ bây giờ, bạn có thể tra cứu số liệu bất cứ lúc nào bằng các nút bên dưới hoặc <b>nhắn tin tự nhiên</b> (ví dụ: <i>"tổng 7 ngày gần đây"</i>, <i>"hôm nay xe nào về"</i>).',
      ].join('\n');

      await targetBot.sendMessage(chatId, welcomeNew, {
        parse_mode: 'HTML',
        reply_markup: DEFAULT_KEYBOARD,
      });

      // Thông báo cho Quản trị viên
      if (currentAllowedChatId && currentAllowedChatId !== chatId) {
        const alertAdmin = [
          '🔔 <b>THÔNG BÁO BẢO MẬT: THÊM NGƯỜI DÙNG TIN CẬY</b>',
          '',
          `• Họ tên: <b>${firstName} ${msg.from?.last_name || ''}</b>`,
          `• Username: ${username || 'Không có'}`,
          `• Chat ID: <code>${chatId}</code>`,
          `• Thời gian: ${new Date().toLocaleString('vi-VN')}`,
          '',
          '👉 Đã nhập đúng mã bảo mật và được tự động thêm vào <b>Danh sách tin cậy</b>.',
        ].join('\n');

        try {
          await targetBot.sendMessage(currentAllowedChatId, alertAdmin, { parse_mode: 'HTML' });
        } catch (e) {
          console.warn('Không gửi được thông báo cho admin:', e.message);
        }
      }
      return;
    }

    // Trường hợp 2: Người dùng chưa nhập hoặc nhập sai mã bảo mật -> CHẶN, KHÔNG SỬA EXCEL
    console.log(`🔒 [Bảo mật] Người dùng chưa xác thực ${firstName} (${chatId}) nhắn: "${text}"`);

    if (/^\/(start|help)/i.test(text)) {
      const askPassMsg = [
        '🔒 <b>HỆ THỐNG DỮ LIỆU NỘI BỘ SAO SÁNG BẮC NINH</b>',
        '',
        `Xin chào <b>${firstName}</b>! Đây là Trợ lý tự động theo dõi nước thải & chứng từ của Công ty TNHH Xử lý Môi trường Sao Sáng Bắc Ninh.`,
        '',
        '🛡️ Dữ liệu này chỉ dành cho nhân sự được phân quyền.',
        '👉 <b>Vui lòng gửi Mật khẩu / Mã bảo mật</b> vào khung chat này để xác thực quyền truy cập.',
      ].join('\n');

      await targetBot.sendMessage(chatId, askPassMsg, { parse_mode: 'HTML' });
    } else {
      const wrongPassMsg = [
        '❌ <b>MÃ BẢO MẬT KHÔNG CHÍNH XÁC!</b>',
        '',
        'Vui lòng nhập lại đúng mã bảo mật được cấp, hoặc liên hệ Quản trị viên Sao Sáng để được cấp quyền truy cập.',
        '',
        '👉 <i>Hãy nhập mã bảo mật vào đây để xác thực:</i>',
      ].join('\n');

      await targetBot.sendMessage(chatId, wrongPassMsg, { parse_mode: 'HTML' });
    }
    return; // Dừng lại, không xử lý lệnh sửa xe hay tra cứu
  }

  // 2. NGƯỜI DÙNG ĐÃ ĐƯỢC XÁC THỰC TIN CẬY
  console.log(`📩 [Telegram] ${firstName} (${chatId}): "${text}"`);

  // Lệnh /start hoặc /help
  if (/^\/(start|help|menu)/i.test(text)) {
    const welcome = [
      '🤖 <b>Trợ lý Dữ liệu Vận hành & Nước thải Sao Sáng</b>',
      '',
      'Tôi là Trợ lý tự động theo dõi nước thải & chứng từ.',
      'Bạn có thể tra cứu nhanh bằng các nút bên dưới hoặc <b>nhắn tin tự nhiên</b>, ví dụ:',
      '• <i>"từ 12h đến 17h ngày 6/11 có những xe nào về"</i>',
      '• <i>"hôm nay xe 09228 chạy mấy chuyến"</i>',
      '• <i>"tổng nước thải ngày 5/11"</i>',
      '• <i>"tổng 7 ngày gần đây"</i>',
      '',
      'Dữ liệu được tự động cập nhật liên tục từ nhóm WhatsApp lái xe.',
    ].join('\n');

    await targetBot.sendMessage(chatId, welcome, {
      parse_mode: 'HTML',
      reply_markup: DEFAULT_KEYBOARD,
    });
    return;
  }

  // CÁC LỆNH DÀNH CHO QUẢN TRỊ VIÊN (ADMIN)
  if (chatId === currentAllowedChatId) {
    // Xem danh sách người dùng tin cậy: /users hoặc /danhsach
    if (/^\/(users|danhsach|nguoidung)/i.test(text)) {
      const list = getTrustedUsers(targetDb);
      if (!list || list.length === 0) {
        await targetBot.sendMessage(chatId, '📋 Danh sách người dùng tin cậy hiện đang trống.');
        return;
      }
      const lines = [`👥 <b>DANH SÁCH NGƯỜI DÙNG TIN CẬY (${list.length}):</b>`, ''];
      list.forEach((u, idx) => {
        const roleIcon = u.role === 'admin' ? '👑 Quản trị viên' : '👤 Người dùng';
        const uName = u.username ? ` (@${u.username})` : '';
        lines.push(`${idx + 1}. <b>${u.first_name || 'Không rõ'}</b>${uName}`);
        lines.push(`   • ID: <code>${u.chat_id}</code> | Quyền: ${roleIcon}`);
        lines.push(`   • Tham gia: ${u.created_at || 'Trước đó'}`);
      });
      lines.push('');
      lines.push('💡 <i>Để thu hồi quyền một người dùng: gửi lệnh</i> <code>/xoa [Chat_ID]</code>');
      lines.push('🔑 <i>Để xem mã bảo mật hiện tại: gửi lệnh</i> <code>/matkhau</code>');
      await targetBot.sendMessage(chatId, lines.join('\n'), { parse_mode: 'HTML' });
      return;
    }

    // Xem mã bảo mật hiện tại: /matkhau hoặc /passcode
    if (/^\/(matkhau|passcode|mk)/i.test(text)) {
      const pass = (config.TELEGRAM_PASSCODE || 'kt2026').trim();
      const passInfo = [
        `🔑 <b>MÃ BẢO MẬT HIỆN TẠI:</b> <code>${pass}</code>`,
        '',
        '💡 Bạn có thể gửi mã này cho nhân sự để họ nhập vào bot khi sử dụng lần đầu.',
        '👉 Để đổi mã bảo mật, bạn chỉ cần chỉnh sửa biến <code>TELEGRAM_PASSCODE</code> trong file <code>.env</code>.',
      ].join('\n');
      await targetBot.sendMessage(chatId, passInfo, { parse_mode: 'HTML' });
      return;
    }

    // Xóa/thu hồi quyền truy cập của một người dùng: /xoa <chat_id>
    const revokeMatch = text.match(/^\/(?:xoa|revoke|xoanguoidung)\s+(\d+)/i);
    if (revokeMatch) {
      const targetChatId = revokeMatch[1];
      if (targetChatId === currentAllowedChatId) {
        await targetBot.sendMessage(chatId, '⚠️ Không thể tự xóa quyền của Quản trị viên!');
        return;
      }
      const removed = removeTrustedUser(targetDb, targetChatId);
      if (removed) {
        await targetBot.sendMessage(chatId, `✅ Đã thu hồi quyền của Chat ID <code>${targetChatId}</code>.`, { parse_mode: 'HTML' });
        try {
          await targetBot.sendMessage(targetChatId, '⚠️ Quyền truy cập của bạn đã bị thu hồi bởi Quản trị viên.');
        } catch {
          // ignore
        }
      } else {
        await targetBot.sendMessage(chatId, `⚠️ Không tìm thấy người dùng có Chat ID <code>${targetChatId}</code> trong danh sách.`, { parse_mode: 'HTML' });
      }
      return;
    }
  }

  // Lệnh tải Excel
  if (/^(file\s*excel|tải\s*excel|xin\s*file|excel)$/i.test(text)) {
    await sendExcelFile(chatId, targetBot, targetExcel);
    return;
  }

  // Kiểm tra xử lý lệnh nhập số kg hoặc lệnh sửa trực tiếp từ quản lý
  try {
    const handledCustom = await handleCustomConfirmationText(targetBot, msg, targetDb, targetExcel);
    if (handledCustom) return;
  } catch (err) {
    console.warn('⚠️ Lỗi khi xử lý lệnh điều chỉnh số liệu:', err.message);
  }

  // Xử lý câu hỏi tra cứu số liệu bằng bộ não query.js
  try {
    await targetBot.sendMessage(chatId, '⏳ <i>Đang tra cứu dữ liệu từ file Excel...</i>', { parse_mode: 'HTML' });
    const answer = await executeQuery(text, targetExcel);
    await targetBot.sendMessage(chatId, answer, {
      parse_mode: 'HTML',
      reply_markup: DEFAULT_KEYBOARD,
    });
  } catch (err) {
    console.error('Lỗi tra cứu:', err.message);
    await targetBot.sendMessage(chatId, `❌ Lỗi khi tra cứu: ${err.message}`, {
      reply_markup: DEFAULT_KEYBOARD,
    });
  }
}

/**
 * Gửi file Excel tối ưu cho người dùng (chỉ hiện 30 ngày gần nhất, các dòng cũ hơn 30 ngày được ẩn đi)
 * @param {string|number} chatId
 * @param {object} [customBot]
 * @param {string} [customExcelPath]
 */
export async function sendExcelFile(chatId, customBot = null, customExcelPath = null) {
  const targetBot = customBot || botInstance || getBot();
  const filePath = customExcelPath || config.EXCEL_PATH;

  try {
    if (!fs.existsSync(filePath)) {
      await targetBot.sendMessage(chatId, '⚠️ Chưa tìm thấy file Excel dữ liệu trên máy tính.');
      return;
    }

    await targetBot.sendMessage(chatId, '📤 <i>Đang chuẩn bị file Excel (tự động tối ưu 30 ngày gần nhất để xem trên điện thoại)...</i>', { parse_mode: 'HTML' });

    // Đọc file chính và tạo bản xuất với các dòng cũ hơn 30 ngày được ẩn (row.hidden = true)
    const exportPath = path.resolve(config.DATA_DIR, 'Theo_doi_nuoc_thai_ve_30ngay.xlsx');
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(filePath);

    const ws = workbook.getWorksheet('DuLieu') || workbook.worksheets[0];
    const now = new Date();
    const cutoff30Days = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 30, 0, 0, 0);

    const headerRow = ws.getRow(1);
    const headers = [];
    headerRow.eachCell({ includeEmpty: true }, (c, colNum) => {
      headers[colNum] = String(c.value?.text || c.value || '').trim();
    });

    const colNgay = headers.findIndex((h) => /ngày|date/i.test(h)) || 2;

    let hiddenCount = 0;
    let visibleCount = 0;

    ws.eachRow((row, rowNumber) => {
      if (rowNumber <= 1) return; // Header
      const rawDate = row.getCell(colNgay).value;
      const dateStr = parseDateSafe(rawDate);
      if (!dateStr) return;

      const parts = dateStr.split('/');
      if (parts.length >= 3) {
        const d = parseInt(parts[0], 10);
        const m = parseInt(parts[1], 10);
        let y = parseInt(parts[2], 10);
        if (y < 100) y += 2000;
        const rowDate = new Date(y, m - 1, d);

        if (rowDate < cutoff30Days) {
          row.hidden = true;
          hiddenCount++;
        } else {
          row.hidden = false;
          visibleCount++;
        }
      }
    });

    await workbook.xlsx.writeFile(exportPath);

    const caption = [
      `📊 <b>Bảng theo dõi nước thải về (Theo_doi_nuoc_thai_ve.xlsx)</b>`,
      `⏰ Cập nhật: ${new Date().toLocaleString('vi-VN')}`,
      `📱 <i>Đã tối ưu cho điện thoại: Hiện sẵn ${visibleCount} chuyến trong 30 ngày gần nhất (đã ẩn ${hiddenCount} dòng cũ trước 30 ngày để xem nhanh, không phải vuốt màn hình).</i>`,
    ].join('\n');

    await targetBot.sendDocument(chatId, exportPath, caption);
  } catch (err) {
    console.error('Lỗi gửi file Excel:', err.message);
    await targetBot.sendMessage(chatId, `❌ Lỗi khi gửi file Excel: ${err.message}`);
  }
}

/**
 * Xử lý khi người dùng bấm các nút Inline Keyboard
 * @param {object} query
 * @param {object} [customDb]
 * @param {object} [customBot]
 * @param {string} [customExcelPath]
 */
export async function handleCallbackQuery(query, customDb = null, customBot = null, customExcelPath = null) {
  const targetDb = customDb || dbInstance || getDb();
  const targetBot = customBot || botInstance || getBot();
  const targetExcel = customExcelPath || config.EXCEL_PATH;

  const chatId = String(query.message?.chat?.id || query.from?.id);
  const data = query.data;

  // 1. KIỂM TRA QUYỀN TRUY CẬP (Bắt buộc gọi isTrustedUser trước khi xử lý callback)
  const isTrusted = Boolean(isTrustedUser(targetDb, chatId)) || Boolean(currentAllowedChatId && chatId === currentAllowedChatId);
  if (!isTrusted) {
    await targetBot.answerCallbackQuery(query.id, {
      text: '🔒 Bạn chưa xác thực mã bảo mật!',
      show_alert: true,
    });
    return;
  }

  await targetBot.answerCallbackQuery(query.id);

  console.log(`🔘 [Telegram Callback] User ${query.from?.first_name || ''} (${chatId}) bấm nút: "${data}"`);

  // Xử lý các nút bấm xác nhận số liệu từ quản lý
  if (data && data.startsWith('conf_')) {
    try {
      const handled = await handleConfirmationCallback(targetBot, query, targetDb, targetExcel);
      if (handled) return;
    } catch (err) {
      console.warn('⚠️ Lỗi khi xử lý callback xác nhận:', err.message);
    }
  }

  if (data === 'report_24h') {
    try {
      await targetBot.sendMessage(chatId, '⏳ <i>Đang tổng hợp số liệu 24h qua...</i>', { parse_mode: 'HTML' });
      const answer = await executeQuery('24h qua', targetExcel);
      await targetBot.sendMessage(chatId, answer, {
        parse_mode: 'HTML',
        reply_markup: DEFAULT_KEYBOARD,
      });
    } catch (err) {
      await targetBot.sendMessage(chatId, `❌ Lỗi tra cứu: ${err.message}`, {
        reply_markup: DEFAULT_KEYBOARD,
      });
    }
    return;
  }

  if (data === 'report_7d') {
    try {
      await targetBot.sendMessage(chatId, '⏳ <i>Đang tổng hợp số liệu 7 ngày qua...</i>', { parse_mode: 'HTML' });
      const answer = await executeQuery('7 ngày qua', targetExcel);
      await targetBot.sendMessage(chatId, answer, {
        parse_mode: 'HTML',
        reply_markup: DEFAULT_KEYBOARD,
      });
    } catch (err) {
      await targetBot.sendMessage(chatId, `❌ Lỗi tra cứu: ${err.message}`, {
        reply_markup: DEFAULT_KEYBOARD,
      });
    }
    return;
  }

  if (data === 'report_30d') {
    try {
      await targetBot.sendMessage(chatId, '⏳ <i>Đang tổng hợp số liệu 30 ngày qua...</i>', { parse_mode: 'HTML' });
      const answer = await executeQuery('30 ngày qua', targetExcel);
      await targetBot.sendMessage(chatId, answer, {
        parse_mode: 'HTML',
        reply_markup: DEFAULT_KEYBOARD,
      });
    } catch (err) {
      await targetBot.sendMessage(chatId, `❌ Lỗi tra cứu: ${err.message}`, {
        reply_markup: DEFAULT_KEYBOARD,
      });
    }
    return;
  }

  if (data === 'download_excel') {
    await sendExcelFile(chatId, targetBot, targetExcel);
    return;
  }

  if (data === 'check_tankers') {
    const answer = await executeQuery('hôm nay xe bồn', targetExcel);
    await targetBot.sendMessage(chatId, answer, {
      parse_mode: 'HTML',
      reply_markup: DEFAULT_KEYBOARD,
    });
    return;
  }

  if (data === 'report_afternoon' || data === 'report_morning' || (data && data.startsWith('refresh_'))) {
    try {
      const isMorning = data === 'report_morning' || data.includes('morning');
      const now = new Date();
      // Giả lập thời gian ca
      const checkDate = isMorning ? new Date(now.getFullYear(), now.getMonth(), now.getDate(), 8, 0, 0) : now;
      const reportData = await calculateShiftReport(targetExcel, checkDate, { upToNow: false });
      const rawMsg = formatReportMessage(reportData);
      const htmlMsg = rawMsg
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/\*([^\*\n]+)\*/g, '<b>$1</b>');

      await targetBot.sendMessage(chatId, htmlMsg, {
        parse_mode: 'HTML',
        reply_markup: DEFAULT_KEYBOARD,
      });
    } catch (err) {
      await targetBot.sendMessage(chatId, `❌ Lỗi tạo báo cáo: ${err.message}`, {
        reply_markup: DEFAULT_KEYBOARD,
      });
    }
  }
}

/**
 * Khởi chạy dịch vụ Trợ lý Telegram Bot
 * @param {object} [options]
 */
export async function startAssistant({
  customBot = null,
  customDb = null,
  customExcelPath = null,
  customAllowedChatId = null,
} = {}) {
  const token = config.TELEGRAM_BOT_TOKEN;
  let allowedChatId = customAllowedChatId !== null ? String(customAllowedChatId) : String(config.TELEGRAM_CHAT_ID || '');
  const targetDb = customDb || getDb();
  const targetExcelPath = customExcelPath || config.EXCEL_PATH;

  if (!customBot && !token) {
    console.error('❌ Chưa cấu hình TELEGRAM_BOT_TOKEN trong file .env!');
    process.exit(1);
  }

  const bot = customBot || getBot();

  if (allowedChatId) {
    addTrustedUser(targetDb, {
      chatId: allowedChatId,
      firstName: 'Quản trị viên',
      username: '',
      role: 'admin',
    });
  }

  console.log('╔══════════════════════════════════════════════════════════════════════╗');
  console.log('║       🤖 TRỢ LÝ TELEGRAM BOT — SAO SÁNG AUTO TRACKER ĐANG CHẠY        ║');
  console.log('╚══════════════════════════════════════════════════════════════════════╝');
  console.log(`⏰ Khởi động: ${new Date().toLocaleTimeString('vi-VN')} ${new Date().toLocaleDateString('vi-VN')}`);
  console.log(`📂 Nguồn dữ liệu: ${targetExcelPath}`);
  console.log(`👤 Quản trị viên: ${allowedChatId || 'Chưa thiết lập'}`);
  console.log(`🔑 Mã bảo mật hiện tại: ${config.TELEGRAM_PASSCODE || 'kt2026'}`);

  let lastHealthWriteMs = 0;
  const HEALTH_WRITE_INTERVAL_MS = 30000;
  const OUTAGE_ALERT_THRESHOLD = 15;
  const OUTAGE_ALERT_COOLDOWN_MS = 4 * 60 * 60 * 1000;
  const fallbackRecipient = config.REPORT_RECIPIENT || 'Bố Công Gấu ôtô';

  if (targetDb) {
    try {
      updateTelegramHealth(targetDb, { ok: true, pid: process.pid });
      lastHealthWriteMs = Date.now();
    } catch {}
  }

  // Bắt đầu lắng nghe tin nhắn Telegram dạng long-polling với db để lưu offset (Requirement 2 & caller)
  return bot.startPolling({
    db: targetDb,
    onMessage: (msg) => handleMessage(msg, targetDb, bot, targetExcelPath),
    onCallbackQuery: (query) => handleCallbackQuery(query, targetDb, bot, targetExcelPath),
    onPollSuccess: ({ recoveredFromErrors }) => {
      if (!targetDb) return;
      const nowMs = Date.now();
      if (recoveredFromErrors > 0 || nowMs - lastHealthWriteMs >= HEALTH_WRITE_INTERVAL_MS) {
        updateTelegramHealth(targetDb, { ok: true, pid: process.pid, nowMs });
        lastHealthWriteMs = nowMs;
      }
      if (recoveredFromErrors > 0 && getBotState(targetDb, 'telegram_outage_notified', '0') === '1') {
        setBotState(targetDb, 'telegram_outage_notified', '0');
        enqueueWhatsAppAlert(targetDb, {
          alertKey: 'telegram_polling_recovered',
          recipient: fallbackRecipient,
          message:
            `✅ *[THÔNG BÁO HỒI PHỤC TELEGRAM]*\n` +
            `Kết nối Telegram Bot đã hoạt động lại bình thường lúc ${new Date().toLocaleString('vi-VN')} (sau ${recoveredFromErrors} lần lỗi liên tiếp).`,
        });
      }
    },
    onError: (err, update, consecutiveErrors = 0) => {
      console.warn('⚠️ Lỗi polling Telegram (sẽ thử lại sau 3s):', err.message);
      if (!targetDb || update) return;
      const nowMs = Date.now();
      if (consecutiveErrors === 1 || consecutiveErrors % 5 === 0 || nowMs - lastHealthWriteMs >= HEALTH_WRITE_INTERVAL_MS) {
        updateTelegramHealth(targetDb, {
          ok: false,
          error: err?.message || String(err),
          consecutiveErrors,
          pid: process.pid,
          nowMs,
        });
        lastHealthWriteMs = nowMs;
      }
      if (consecutiveErrors >= OUTAGE_ALERT_THRESHOLD) {
        const queuedId = enqueueWhatsAppAlert(targetDb, {
          alertKey: 'telegram_polling_down',
          recipient: fallbackRecipient,
          cooldownMs: OUTAGE_ALERT_COOLDOWN_MS,
          nowMs,
          message:
            `⚠️ *[CẢNH BÁO MẤT KẾT NỐI TELEGRAM BOT]*\n` +
            `• Thời điểm: ${new Date().toLocaleString('vi-VN')}\n` +
            `• Tình trạng: Bot Telegram bị lỗi polling ${consecutiveErrors} lần liên tiếp.\n` +
            `• Chi tiết lỗi: ${String(err?.message || err).slice(0, 200)}\n` +
            `• Xử lý: Hệ thống vẫn tự động thử kết nối lại và Watchdog sẽ khởi động lại tiến trình nếu bị treo.`,
        });
        if (queuedId) {
          setBotState(targetDb, 'telegram_outage_notified', '1');
        }
      }
    },
  });
}

// Chỉ tự động chạy khi file telegram-assistant.js được gọi trực tiếp từ dòng lệnh
const isDirectRun = process.argv[1] && (
  fileURLToPath(import.meta.url) === path.resolve(process.argv[1]) ||
  process.argv[1].endsWith('telegram-assistant.js')
);

if (isDirectRun) {
  process.on('uncaughtException', (err) => {
    console.error(`⚠️ [UncaughtException] ${new Date().toLocaleString('vi-VN')}:`, err?.stack || err?.message || err);
  });
  process.on('unhandledRejection', (reason) => {
    console.error(`⚠️ [UnhandledRejection] ${new Date().toLocaleString('vi-VN')}:`, reason?.stack || reason?.message || reason);
  });

  startAssistant().catch((err) => {
    console.error('❌ Lỗi khởi chạy Telegram Assistant:', err.message);
  });
}

export default {
  startAssistant,
  handleMessage,
  handleCallbackQuery,
  sendExcelFile,
  getDb,
  getBot,
};
