// send-telegram-report.js
// Script tính và gửi báo cáo ca nước thải qua Telegram Bot (8h10 và 14h10)
// Tự động xóa tin nhắn báo cáo cũ trên Telegram để chống tràn kênh chat

import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import config from './src/config.js';
import { TelegramBot } from './src/telegram.js';
import { calculateShiftReport, formatReportMessage } from './src/reporter.js';
import { initDB, getTrustedUsers } from './src/database.js';

const STATE_FILE = path.resolve(config.DATA_DIR, 'last_telegram_report.json');

/**
 * Đọc ID tin nhắn báo cáo ca trước từ file
 * @param {string} shiftKey
 * @returns {number|null}
 */
function getLastReportMessageId(shiftKey) {
  try {
    if (fs.existsSync(STATE_FILE)) {
      const data = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
      return data[shiftKey] || null;
    }
  } catch {}
  return null;
}

/**
 * Lưu ID tin nhắn báo cáo mới vào file
 * @param {string} shiftKey
 * @param {number} messageId
 */
function saveLastReportMessageId(shiftKey, messageId) {
  try {
    let data = {};
    if (fs.existsSync(STATE_FILE)) {
      data = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    }
    data[shiftKey] = messageId;
    fs.writeFileSync(STATE_FILE, JSON.stringify(data, null, 2), 'utf8');
  } catch (err) {
    console.warn('⚠️ Không thể lưu messageId báo cáo:', err.message);
  }
}

/**
 * Chuyển đổi định dạng báo cáo sang HTML tương thích Telegram
 * @param {string} rawText
 * @returns {string}
 */
function convertReportToTelegramHtml(rawText) {
  let html = rawText;

  // Escape ký tự HTML cơ bản
  html = html
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

  // Chuyển *in đậm* thành <b>in đậm</b>
  html = html.replace(/\*([^\*\n]+)\*/g, '<b>$1</b>');

  return html;
}

async function main() {
  console.log('\n╔══════════════════════════════════════════════════════════════════════╗');
  console.log('║       ✈️ TỰ ĐỘNG GỬI BÁO CÁO NƯỚC THẢI THEO CA — TELEGRAM BOT        ║');
  console.log('╚══════════════════════════════════════════════════════════════════════╝');
  console.log(`⏰ Thời gian: ${new Date().toLocaleString('vi-VN')}`);

  const token = config.TELEGRAM_BOT_TOKEN;
  const chatId = config.TELEGRAM_CHAT_ID;

  if (!token || !chatId) {
    console.error('❌ Chưa cấu hình TELEGRAM_BOT_TOKEN hoặc TELEGRAM_CHAT_ID trong file .env!');
    console.error('👉 Vui lòng điền thông tin bot Telegram vào file .env rồi chạy lại.');
    process.exit(1);
  }

  const bot = new TelegramBot(token);

  try {
    // 1. Tính toán số liệu báo cáo từ file Excel
    console.log('📊 Đang đọc file Excel và tính toán số liệu...');
    const reportData = await calculateShiftReport(config.EXCEL_PATH, new Date(), { upToNow: false });

    // 2. Định dạng báo cáo
    const rawMessage = formatReportMessage(reportData);
    const htmlMessage = convertReportToTelegramHtml(rawMessage);

    const shiftKey = reportData.shiftName === 'Ca sáng' ? 'morning' : 'afternoon';

    // 3. Xóa tin nhắn báo cáo của ca tương ứng ngày hôm trước trên Telegram
    const oldMsgId = getLastReportMessageId(shiftKey);
    if (oldMsgId) {
      console.log(`🗑️ Đang xóa tin nhắn báo cáo cũ #${oldMsgId} trên Telegram...`);
      const deleted = await bot.deleteMessage(chatId, oldMsgId);
      if (deleted) {
        console.log(`✅ Đã xóa thành công báo cáo cũ #${oldMsgId}.`);
      }
    }

    // 4. Bàn phím nút bấm tương tác
    const replyMarkup = {
      inline_keyboard: [
        [
          { text: '📊 Cập nhật nhanh', callback_data: `refresh_${shiftKey}` },
          { text: '🚛 Xe bồn Sao Sáng', callback_data: 'check_tankers' },
        ],
        [
          { text: '📥 Tải file Excel mới nhất', callback_data: 'download_excel' },
        ],
      ],
    };

    // 5. Gửi báo cáo mới qua Telegram tới Quản trị viên và tất cả người dùng tin cậy
    const db = initDB(config.DB_PATH);
    const trustedUsers = getTrustedUsers(db);
    const recipients = new Set();
    if (chatId) recipients.add(String(chatId));
    trustedUsers.forEach((u) => {
      if (u.chat_id) recipients.add(String(u.chat_id));
    });

    for (const recipientId of recipients) {
      try {
        console.log(`📤 Đang gửi báo cáo ca mới tới Chat ID: ${recipientId}...`);
        const sent = await bot.sendMessage(recipientId, htmlMessage, {
          parse_mode: 'HTML',
          reply_markup: replyMarkup,
        });

        if (recipientId === chatId && sent && sent.message_id) {
          saveLastReportMessageId(shiftKey, sent.message_id);
          console.log(`✅ Đã gửi báo cáo thành công cho Quản trị viên (Message ID: #${sent.message_id}).`);
        }
      } catch (err) {
        console.warn(`⚠️ Lỗi khi gửi báo cáo tới Chat ID ${recipientId}:`, err.message);
      }
    }

    console.log('\n🎉 HOÀN TẤT GỬI BÁO CÁO TELEGRAM THÀNH CÔNG!');
  } catch (err) {
    console.error('\n💥 LỖI KHI GỬI BÁO CÁO TELEGRAM:', err.message);
    process.exit(1);
  }
}

main();
