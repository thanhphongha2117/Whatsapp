// send-telegram-report.js
// Script tính và gửi báo cáo ca nước thải qua Telegram Bot (8h10 và 14h10)
// Tự động xóa tin nhắn báo cáo cũ trên Telegram để chống tràn kênh chat

import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';
import config from './src/config.js';
import { TelegramBot, withTelegramRetry } from './src/telegram.js';
import { calculateShiftReport, formatReportMessage, sendReportToWhatsApp } from './src/reporter.js';
import { launchBrowser, openWhatsApp, openGroup, closeBrowser } from './src/browser.js';
import { initDB, getTrustedUsers, enqueueWhatsAppAlert, close as closeDB } from './src/database.js';

const STATE_FILE = path.resolve(config.DATA_DIR, 'last_telegram_report.json');

/**
 * Kiểm tra xem profile Chrome hoặc pipeline index.js có đang chạy không
 * để tránh xung đột khóa profile khi gửi dự phòng qua WhatsApp
 * @param {string} userDataDir
 * @returns {boolean}
 */
export function isWhatsAppBrowserBusy(userDataDir) {
  try {
    const normDir = userDataDir ? path.resolve(userDataDir).replace(/\\/g, '\\\\') : '';
    const psScript = `
      $procs = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
        ($_.Name -eq 'node.exe' -and $_.CommandLine -like '*index.js*') -or
        ($_.Name -eq 'chrome.exe' -and ($_.CommandLine -like '*session-bot2*' -or ('${normDir}' -ne '' -and $_.CommandLine -like '*${normDir}*')))
      }
      @($procs).Count
    `;
    const countRaw = execFileSync('powershell.exe', ['-NoProfile', '-Command', psScript], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000,
    }).trim();
    return parseInt(countRaw, 10) > 0;
  } catch {
    return false;
  }
}

/**
 * Gửi báo cáo/cảnh báo dự phòng trực tiếp qua WhatsApp tới người nhận chỉ định
 * @param {string} recipient
 * @param {string} messageText
 * @param {object} [cfg]
 */
export async function sendFallbackReportViaWhatsApp(recipient, messageText, cfg = config) {
  let browser = null;
  try {
    const browserInstance = await launchBrowser(cfg);
    browser = browserInstance.browser;
    const page = browserInstance.page;
    await openWhatsApp(page);
    await openGroup(page, recipient, cfg);
    await sendReportToWhatsApp(page, messageText);
    return true;
  } finally {
    if (browser) {
      await closeBrowser(browser);
    }
  }
}

/**
 * Đọc ID tin nhắn báo cáo ca trước từ file
 * @param {string} shiftKey
 * @returns {number|null}
 */
function getLastReportMessageId(shiftKey, stateFilePath = STATE_FILE) {
  try {
    if (fs.existsSync(stateFilePath)) {
      const data = JSON.parse(fs.readFileSync(stateFilePath, 'utf8'));
      return data[shiftKey] || null;
    }
  } catch {}
  return null;
}

/**
 * Lưu ID tin nhắn báo cáo mới vào file
 * @param {string} shiftKey
 * @param {number} messageId
 * @param {string} [stateFilePath]
 */
function saveLastReportMessageId(shiftKey, messageId, stateFilePath = STATE_FILE) {
  try {
    let data = {};
    if (fs.existsSync(stateFilePath)) {
      data = JSON.parse(fs.readFileSync(stateFilePath, 'utf8'));
    }
    data[shiftKey] = messageId;
    fs.mkdirSync(path.dirname(stateFilePath), { recursive: true });
    fs.writeFileSync(stateFilePath, JSON.stringify(data, null, 2), 'utf8');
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

export async function runTelegramShiftReport(options = {}) {
  console.log('\n╔══════════════════════════════════════════════════════════════════════╗');
  console.log('║       ✈️ TỰ ĐỘNG GỬI BÁO CÁO NƯỚC THẢI THEO CA — TELEGRAM BOT        ║');
  console.log('╚══════════════════════════════════════════════════════════════════════╝');
  console.log(`⏰ Thời gian: ${new Date().toLocaleString('vi-VN')}`);

  const cfg = options.config || config;
  const token = options.token !== undefined ? options.token : cfg.TELEGRAM_BOT_TOKEN;
  const chatId = String(options.chatId !== undefined ? options.chatId : (cfg.TELEGRAM_CHAT_ID || ''));
  const stateFilePath = options.stateFilePath || STATE_FILE;
  const retryOptions = options.retryOptions || { maxAttempts: 4, baseDelayMs: 3000 };
  const whatsappRecipient = options.whatsappRecipient || cfg.REPORT_RECIPIENT || 'Bố Công Gấu ôtô';
  const calcReportFn = options.calculateReportFn || ((excelPath) => calculateShiftReport(excelPath, new Date(), { upToNow: false }));
  const isBusyFn = options.isBusyFn || (() => isWhatsAppBrowserBusy(cfg.CHROME_USER_DATA));
  const sendWhatsAppFn = options.sendWhatsAppFn || ((recipient, text) => sendFallbackReportViaWhatsApp(recipient, text, cfg));

  if (!options.bot && (!token || !chatId)) {
    console.error('❌ Chưa cấu hình TELEGRAM_BOT_TOKEN hoặc TELEGRAM_CHAT_ID trong file .env!');
    console.error('👉 Vui lòng điền thông tin bot Telegram vào file .env rồi chạy lại.');
    return { ok: false, adminSent: false, fallbackStatus: 'config_missing' };
  }

  const bot = options.bot || new TelegramBot(token);
  const db = options.db || initDB(cfg.DB_PATH);
  const ownsDb = !options.db;

  try {
    // 1. Tính toán số liệu báo cáo từ file Excel
    console.log('📊 Đang đọc file Excel và tính toán số liệu...');
    const reportData = await calcReportFn(cfg.EXCEL_PATH);

    // 2. Định dạng báo cáo
    const rawMessage = formatReportMessage(reportData);
    const htmlMessage = convertReportToTelegramHtml(rawMessage);
    const shiftKey = reportData.shiftName === 'Ca sáng' ? 'morning' : 'afternoon';
    const oldMsgId = getLastReportMessageId(shiftKey, stateFilePath);

    // 3. Bàn phím nút bấm tương tác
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

    // 4. Gửi báo cáo mới TRƯỚC (có tự động thử lại khi lỗi mạng); chỉ xóa tin cũ khi gửi mới thành công
    const trustedUsers = getTrustedUsers(db);
    const recipients = new Set();
    if (chatId) recipients.add(chatId);
    trustedUsers.forEach((u) => {
      if (u.chat_id) recipients.add(String(u.chat_id));
    });

    let adminSent = false;
    let adminErrMsg = '';
    let sentMessageId = null;

    for (const recipientId of recipients) {
      try {
        console.log(`📤 Đang gửi báo cáo ca mới tới Chat ID: ${recipientId}...`);
        const sent = await withTelegramRetry(
          () =>
            bot.sendMessage(recipientId, htmlMessage, {
              parse_mode: 'HTML',
              reply_markup: replyMarkup,
            }),
          {
            ...retryOptions,
            onRetry: (err, attempt, delayMs) => {
              console.warn(
                `⏳ Lỗi gửi tới ${recipientId} (lần ${attempt}/${retryOptions.maxAttempts || 4}): ${err.message} — thử lại sau ${Math.round(delayMs / 1000)}s...`
              );
            },
          }
        );

        if (recipientId === chatId && sent && sent.message_id) {
          adminSent = true;
          sentMessageId = sent.message_id;
          saveLastReportMessageId(shiftKey, sent.message_id, stateFilePath);
          console.log(`✅ Đã gửi báo cáo thành công cho Quản trị viên (Message ID: #${sent.message_id}).`);
        }
      } catch (err) {
        console.warn(`⚠️ Lỗi khi gửi báo cáo tới Chat ID ${recipientId}:`, err.message);
        if (recipientId === chatId) {
          adminErrMsg = err.message;
        }
      }
    }

    // Chỉ xóa báo cáo ca trước trên Telegram nếu đã gửi thành công bản mới cho Quản trị viên
    if (adminSent && oldMsgId && oldMsgId !== sentMessageId) {
      console.log(`🗑️ Đang xóa tin nhắn báo cáo cũ #${oldMsgId} trên Telegram...`);
      const deleted = await bot.deleteMessage(chatId, oldMsgId);
      if (deleted) {
        console.log(`✅ Đã xóa thành công báo cáo cũ #${oldMsgId}.`);
      }
    }

    if (adminSent) {
      console.log('\n🎉 HOÀN TẤT GỬI BÁO CÁO TELEGRAM THÀNH CÔNG!');
      return { ok: true, adminSent: true, messageId: sentMessageId, fallbackStatus: 'not_needed' };
    }

    // 5. Dự phòng: Nếu gửi Telegram thất bại sau khi thử lại -> Chuyển báo cáo + cảnh báo qua WhatsApp cho "Bố Công Gấu ôtô"
    console.error(`❌ Không thể gửi báo cáo qua Telegram cho Quản trị viên (${adminErrMsg}). Kích hoạt gửi dự phòng qua WhatsApp cho "${whatsappRecipient}"...`);
    const fallbackMessage =
      `⚠️ *[CẢNH BÁO DỰ PHÒNG - TELEGRAM GẶP SỰ CỐ]*\n` +
      `Không thể gửi báo cáo ca qua Telegram sau nhiều lần thử (Lỗi: ${adminErrMsg || 'Không rõ'}).\n` +
      `Hệ thống tự động chuyển nguyên văn báo cáo ca sang WhatsApp:\n\n` +
      rawMessage;

    let fallbackStatus = 'failed';
    const busy = await isBusyFn();
    if (!busy) {
      try {
        await sendWhatsAppFn(whatsappRecipient, fallbackMessage);
        console.log(`✅ Đã gửi báo cáo dự phòng qua WhatsApp cho "${whatsappRecipient}".`);
        fallbackStatus = 'sent_direct';
      } catch (waErr) {
        console.warn(`⚠️ Gửi dự phòng trực tiếp qua WhatsApp thất bại (${waErr.message}). Đưa vào hàng đợi cho phiên quét kế tiếp...`);
      }
    } else {
      console.warn('⚠️ Trình duyệt WhatsApp đang bận phiên quét khác. Đưa báo cáo dự phòng vào hàng đợi...');
    }

    if (fallbackStatus !== 'sent_direct') {
      const dateStamp = new Date().toISOString().slice(0, 10);
      enqueueWhatsAppAlert(db, {
        alertKey: `telegram_report_fallback_${shiftKey}_${dateStamp}`,
        recipient: whatsappRecipient,
        message: fallbackMessage,
      });
      fallbackStatus = 'queued';
    }

    return { ok: false, adminSent: false, error: adminErrMsg, fallbackStatus };
  } catch (err) {
    console.error('\n💥 LỖI KHI GỬI BÁO CÁO TELEGRAM:', err.message);
    return { ok: false, adminSent: false, error: err.message, fallbackStatus: 'error' };
  } finally {
    if (ownsDb && db) {
      closeDB(db);
    }
  }
}

const isDirectRun = process.argv[1] && (
  fileURLToPath(import.meta.url) === path.resolve(process.argv[1]) ||
  process.argv[1].endsWith('send-telegram-report.js')
);

if (isDirectRun) {
  runTelegramShiftReport().then((res) => {
    process.exit(res && res.ok ? 0 : 1);
  });
}
