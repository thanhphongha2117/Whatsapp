// index.js
// Pipeline chính: Tự động hóa xử lý chứng từ chất thải qua WhatsApp
// Tích hợp: 4 CHỐT CHẶN KIỂM SOÁT "ĐÚNG & ĐỦ" VÀ TỰ ĐỘNG LÀM LẠI (SELF-VERIFICATION & AUTO-REMEDIATION LOOP)

import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

import config from './src/config.js';
import { launchBrowser, openWhatsApp, openGroup, closeBrowser } from './src/browser.js';
import {
  scrapeWithAutoRemediation,
  scrapeMessages,
  pairMessages,
  assessMessagesQuality,
  detectAmbiguityAndCollisions,
  saveImageToDisk,
} from './src/scraper.js';
import { processMessage } from './src/processor.js';
import {
  initDB,
  isProcessed,
  markProcessed,
  markPendingExcelAsDone,
  markRevoked,
  getProcessedCount,
  seedFromExcel,
  getLastSuccessfulMessageTimestamp,
  getSessionAuditStats,
  createPendingConfirmation,
  getPendingExcelMessages,
  getPendingWhatsAppAlerts,
  markWhatsAppAlertSent,
  markWhatsAppAlertFailed,
  enqueueWhatsAppAlert,
  close as closeDB,
} from './src/database.js';
import { initExcel, appendRecords, saveExcel, readExcelForReport, revokeRecordInExcel, findRecordInExcel } from './src/excel.js';
import { sendReportToWhatsApp } from './src/reporter.js';
import { TelegramBot } from './src/telegram.js';
import { sendConfirmationToTelegram } from './src/confirmation.js';
import { recordFailedCase } from './src/failed_cases.js';

// Xử lý tham số dòng lệnh
const args = process.argv.slice(2);
const daysArg = args.find((a) => a.startsWith('--days'));
const SCROLL_DAYS = daysArg
  ? parseInt(daysArg.includes('=') ? daysArg.split('=')[1] : args[args.indexOf(daysArg) + 1], 10) || config.SCROLL_DAYS || 5
  : config.SCROLL_DAYS || 5;

const KEEP_OPEN = args.includes('--keep-open');
const DRY_RUN = args.includes('--dry-run');

/**
 * Xả hàng đợi cảnh báo/báo cáo dự phòng qua WhatsApp (khi Telegram bị lỗi hoặc watchdog tái khởi động)
 * @param {object} db
 * @param {import('puppeteer-core').Page} page
 * @param {object} [cfg]
 * @param {object} [deps]
 * @returns {Promise<number>}
 */
export async function flushWhatsAppAlertQueue(db, page, cfg = config, deps = {}) {
  if (!db || !page) return 0;
  const pending = getPendingWhatsAppAlerts(db);
  if (!pending || pending.length === 0) return 0;

  const openGroupFn = deps.openGroupFn || openGroup;
  const sendMsgFn = deps.sendMsgFn || sendReportToWhatsApp;
  const defaultRecipient = cfg.REPORT_RECIPIENT || 'Bố Công Gấu ôtô';

  console.log(`\n📨 Phát hiện ${pending.length} thông báo dự phòng đang chờ gửi qua WhatsApp...`);
  let sentCount = 0;
  let openedRecipient = null;

  for (const item of pending) {
    const recipient = item.recipient || defaultRecipient;
    try {
      if (openedRecipient !== recipient) {
        await openGroupFn(page, recipient, cfg);
        openedRecipient = recipient;
      }
      await sendMsgFn(page, item.message);
      markWhatsAppAlertSent(db, item.id);
      sentCount++;
      console.log(`✅ Đã gửi thông báo dự phòng #${item.id} qua WhatsApp tới "${recipient}".`);
    } catch (err) {
      openedRecipient = null;
      markWhatsAppAlertFailed(db, item.id, err?.message || String(err), false);
      console.warn(`⚠️ Chưa gửi được thông báo dự phòng #${item.id} qua WhatsApp:`, err.message);
    }
  }
  return sentCount;
}

/**
 * Gửi cảnh báo sự cố khẩn cấp tới Telegram của Quản trị viên khi phiên quét gặp lỗi
 * @param {Error|any} error
 */
export async function sendIncidentAlertToTelegram(error) {
  try {
    if (!config.TELEGRAM_BOT_TOKEN || !config.TELEGRAM_CHAT_ID) {
      console.warn('⚠️ Thiếu TELEGRAM_BOT_TOKEN hoặc TELEGRAM_CHAT_ID trong .env, không thể gửi cảnh báo.');
      return false;
    }
    const bot = new TelegramBot(config.TELEGRAM_BOT_TOKEN);
    const nowStr = new Date().toLocaleString('vi-VN');
    const errText = error?.message || String(error) || 'Lỗi không xác định';
    const alertMessage = [
      '🚨 <b>CẢNH BÁO SỰ CỐ QUÉT DỮ LIỆU WHATSAPP</b>',
      '────────────────────────────',
      `⏰ <b>Thời điểm:</b> ${nowStr}`,
      `❌ <b>Mã lỗi:</b> <code>${errText.replace(/</g, '&lt;').replace(/>/g, '&gt;').slice(0, 300)}</code>`,
      '🔍 <b>Tiến trình:</b> Quét hàng giờ tự động (Task Scheduler)',
      '📂 <b>File log chi tiết:</b> <code>logs/quet_hang_gio.log</code>',
      '🛠️ <b>Hành động tự phục hồi:</b> Cơ chế dọn dẹp sẽ tự động giải phóng Chrome và mở khóa profile ở ca tiếp theo.',
      '────────────────────────────'
    ].join('\n');

    await bot.sendMessage(config.TELEGRAM_CHAT_ID, alertMessage, { parse_mode: 'HTML' });
    console.log('📢 ĐÃ GỬI CẢNH BÁO SỰ CỐ KHẨN CẤP TỚI TELEGRAM QUẢN TRỊ VIÊN THÀNH CÔNG.');
    return true;
  } catch (telErr) {
    console.warn('⚠️ Lỗi khi gửi cảnh báo Telegram:', telErr.message);
    return false;
  }
}

/**
 * Tự động đồng bộ và xả các bản ghi đang chờ (pending_excel) vào Excel khi khởi động phiên chạy
 * @param {object} db
 * @param {string} excelPath
 * @returns {Promise<number>}
 */
export async function flushPendingExcelRecords(db, excelPath) {
  if (!db || !excelPath || !fs.existsSync(excelPath)) return 0;
  const pending = getPendingExcelMessages(db);
  if (!pending || pending.length === 0) return 0;

  console.log(`\n📦 Phát hiện ${pending.length} bản ghi đang ở trạng thái pending_excel. Bắt đầu tự động đồng bộ vào Excel...`);
  const recordsToAppend = [];
  const completedMsgIds = [];

  for (const p of pending) {
    const existing = await findRecordInExcel(excelPath, {
      msgId: p.msg_id,
      plateNumber: p.plate_number,
      tripDate: p.msg_date,
    });

    if (!existing) {
      recordsToAppend.push({
        msgId: p.msg_id || '',
        date: p.msg_date || '',
        time: p.msg_time || '',
        source: p.group_name || '',
        wasteName: p.waste_name || 'Nước thải',
        weight: parseInt(p.weight, 10) || 0,
        plateNumber: p.plate_number || '',
        docType: 'Chứng từ',
        sender: p.sender || '',
        note: p.note || '',
      });
    }
    completedMsgIds.push(p.msg_id);
  }

  if (recordsToAppend.length > 0) {
    const workbook = await initExcel(excelPath);
    await appendRecords(workbook, recordsToAppend);
    await saveExcel(workbook, excelPath);
    console.log(`✅ [Auto-Flush] Đã tự động ghi bù ${recordsToAppend.length} dòng pending_excel vào Excel!`);
  }

  if (completedMsgIds.length > 0) {
    const updated = markPendingExcelAsDone(db, completedMsgIds);
    console.log(`✅ [Auto-Flush] Đã cập nhật ${updated} bản ghi từ pending_excel sang done trong SQLite.`);
  }

  return completedMsgIds.length;
}

export async function main(options = {}) {
  const startTime = Date.now();
  const dbPath = options.dbPath || config.DB_PATH;
  const excelPath = options.excelPath || config.EXCEL_PATH;
  const dryRun = options.dryRun !== undefined ? options.dryRun : DRY_RUN;
  const keepOpen = options.keepOpen !== undefined ? options.keepOpen : KEEP_OPEN;
  const mockMessages = options.messages || null;
  const skipBrowser = Boolean(options.skipBrowser || options.messages);

  console.log('');
  console.log('╔══════════════════════════════════════════════════════════════════════╗');
  console.log('║   🚀 TỰ ĐỘNG HÓA XỬ LÝ CHỨNG TỪ CHẤT THẢI — WHATSAPP BOT (AGY 2.0)   ║');
  console.log('║   🛡️ HỆ THỐNG TỰ KIỂM CHỨNG "ĐÚNG & ĐỦ" & AUTO-REMEDIATION LOOP      ║');
  console.log('╚══════════════════════════════════════════════════════════════════════╝');
  console.log(`⏰ Thời gian khởi chạy: ${new Date().toLocaleString('vi-VN')}`);
  console.log(`📂 File Excel đích: ${excelPath}`);
  console.log(`🗄️ CSDL SQLite: ${dbPath}`);
  if (dryRun) console.log('🔍 Chế độ DRY-RUN: Không lưu file Excel & DB');
  if (keepOpen) console.log('🔓 Chế độ KEEP-OPEN: Giữ trình duyệt mở sau khi hoàn tất');
  console.log('');

  let db = null;
  let browser = null;
  let page = null;

  try {
    // 1. Tạo các thư mục lưu trữ nếu chưa có
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    fs.mkdirSync(path.dirname(excelPath), { recursive: true });
    fs.mkdirSync(config.DATA_DIR, { recursive: true });
    fs.mkdirSync(config.IMAGES_DIR, { recursive: true });

    // 2. Khởi tạo CSDL SQLite chống trùng & nạp dữ liệu lịch sử từ Excel
    db = initDB(dbPath);
    if (fs.existsSync(excelPath)) {
      try {
        const existingData = await readExcelForReport(excelPath, new Date(2020, 0, 1), new Date(2030, 0, 1));
        const seeded = seedFromExcel(db, existingData.rows);
        if (seeded > 0) {
          console.log(`📋 Đã đồng bộ ${seeded} mã tin nhắn từ Excel vào CSDL SQLite chống trùng.`);
        }
      } catch (seedErr) {
        console.warn('⚠️ Cảnh báo đồng bộ Excel vào DB:', seedErr.message);
      }
    }
    const initialProcessedCount = getProcessedCount(db);
    console.log(`🗄️ CSDL SQLite đã sẵn sàng (${initialProcessedCount} tin nhắn đã lưu trước đó).`);

    // Tự động xả kho các bản ghi pending_excel còn sót lại từ các ca trước vào Excel
    if (!dryRun) {
      try {
        await flushPendingExcelRecords(db, excelPath);
      } catch (flushErr) {
        console.warn('⚠️ Lỗi tự động xả kho pending_excel:', flushErr.message);
      }
    }

    // CHỐT CHẶN 1: Xác định mốc thời gian bắt buộc phải chạm tới (T_start)
    // Lấy theo mốc tin nhắn thành công cuối cùng lùi đi 30 phút gối đầu
    const lastSuccessInfo = getLastSuccessfulMessageTimestamp(db);
    let tStart = options.tStart || null;
    if (tStart) {
      console.log(`⏱️ [T_start] Xác định từ tham số cấu hình: ${tStart.toLocaleString('vi-VN')}`);
    } else if (lastSuccessInfo && lastSuccessInfo.tStart) {
      tStart = lastSuccessInfo.tStart;
      console.log(`⏱️ [T_start] Xác định từ phiên trước: ${lastSuccessInfo.lastDateStr} ${lastSuccessInfo.lastTimeStr} (-30p -> ${tStart.toLocaleString('vi-VN')})`);
    } else {
      tStart = new Date(Date.now() - SCROLL_DAYS * 24 * 60 * 60 * 1000);
      console.log(`⏱️ [T_start] Chưa có phiên trước, lấy mặc định ${SCROLL_DAYS} ngày trước: ${tStart.toLocaleString('vi-VN')}`);
    }

    if (!skipBrowser) {
      // 3. Khởi động Google Chrome
      const browserInstance = await launchBrowser(config);
      browser = browserInstance.browser;
      page = browserInstance.page;

      // 4. Mở WhatsApp Web
      await openWhatsApp(page);
    }

    // 5. Xử lý từng nhóm trong cấu hình
    const groupList = mockMessages
      ? ['MockGroup']
      : (config.GROUP_NAMES && config.GROUP_NAMES.length > 0 ? config.GROUP_NAMES : [config.GROUP_NAME]);

    let totalNewMessages = 0;
    let totalExtractedRecords = 0;
    let apiQuotaExhausted = false;
    let hasSessionIncomplete = false;
    const sessionIncompleteReasons = [];
    const allRecordsToWrite = [];
    const pendingExcelMsgIds = [];

    for (const groupName of groupList) {
      console.log(`\n──────────────────────────────────────────────────────────────────────`);
      console.log(`📂 Đang thao tác nhóm: "${groupName}"`);
      console.log(`──────────────────────────────────────────────────────────────────────`);

      let messages = [];
      if (mockMessages) {
        messages = mockMessages;
        pairMessages(messages);
        const amb = detectAmbiguityAndCollisions(messages);
        if (amb.hasAmbiguousIdentity) {
          if (!messages.quality) messages.quality = { incomplete: true, reasons: [] };
          messages.quality.incomplete = true;
          messages.quality.reasons.push('Phát hiện trùng lặp không xác định (collision / ambiguous identity) giữa các bubble không có data-id');
        }
      } else {
        // Mở nhóm và chờ Cold Start 15s nạp key giải mã
        await openGroup(page, groupName, config);

        // CHỐT CHẶN 1: Quét tin nhắn kèm vòng lặp tự làm lại (Auto-Remediation Loop tối đa 3 chu kỳ)
        messages = await scrapeWithAutoRemediation(page, groupName, config, {
          tStart,
          scrollDays: SCROLL_DAYS,
          maxCycles: 3,
          db,
        });
      }

      console.log(`📥 Tổng số tin nhắn tải được từ nhóm: ${messages.length}`);

      if (messages.length === 0) {
        console.log('⚠️ Không tìm thấy tin nhắn nào.');
        continue;
      }

      // XỬ LÝ THU HỒI TIN NHẮN (REVOCATION & AUDIT HANDLER):
      // Nếu phát hiện tin nhắn bị thu hồi mà trước đó đã ghi vào hệ thống, tự động hủy bỏ số liệu cũ
      const revokedMessages = messages.filter((m) => m.isRevoked);
      if (revokedMessages.length > 0) {
        console.log(`\n🔍 Phát hiện ${revokedMessages.length} tin nhắn có dấu hiệu bị thu hồi trên WhatsApp:`);
        for (const rMsg of revokedMessages) {
          try {
            let revokedInfo = null;
            if (!dryRun && fs.existsSync(excelPath)) {
              revokedInfo = await revokeRecordInExcel(excelPath, rMsg.msgId, 'Lái xe thu hồi tin nhắn trên WhatsApp');
              if (revokedInfo) {
                console.log(`  ✅ ĐÃ HỦY BỎ DÒNG TRONG EXCEL: ${revokedInfo.source} - ${revokedInfo.wasteName}: ${revokedInfo.oldWeight} kg (Không tính vào báo cáo)`);
              }
            }
            // Chỉ markRevoked sau khi revokeRecordInExcel trả về đúng dòng đã sửa thành công
            if (revokedInfo) {
              const wasRevoked = markRevoked(db, rMsg.msgId, 'Lái xe thu hồi tin nhắn trên WhatsApp');
              if (wasRevoked) {
                console.warn(`  🚨 ĐÃ THU HỒI BẢN GHI CŨ TRONG SQLITE: ID ${rMsg.msgId}`);
              }
            }
          } catch (revErr) {
            console.warn(`  ⚠️ Lỗi khi thu hồi bản ghi ${rMsg.msgId} trong Excel:`, revErr.message);
          }
        }
      }

      // Lọc bỏ các tin nhắn đã được xử lý trong DB (hoặc tin đã thu hồi)
      const newMessages = messages.filter((m) => !m.isRevoked && !isProcessed(db, m.msgId));
      console.log(`🆕 Số tin nhắn mới chưa xử lý: ${newMessages.length} (Đã bỏ qua ${messages.length - newMessages.length} tin trùng/thu hồi)`);

      totalNewMessages += newMessages.length;

      // Xử lý từng tin nhắn mới
      for (let i = 0; i < newMessages.length; i++) {
        const msg = newMessages[i];
        const progressTag = `[${i + 1}/${newMessages.length}]`;

        try {
          // Nếu tin nhắn text này đã được ghép vào ảnh chứng từ đi kèm, lưu trạng thái và bỏ qua để tránh trùng
          if (msg.isPairedWithImage) {
            console.log(`  ℹ️ Tin nhắn văn bản của ${msg.sender} (${msg.date} ${msg.time}) đã được tự động ghép vào ảnh chứng từ.`);
            if (!dryRun) {
              markProcessed(db, msg.msgId, {
                groupName,
                sender: msg.sender,
                date: msg.date,
                time: msg.time,
                status: 'merged_with_image',
                image_path: null,
                has_image: false,
              });
            }
            continue;
          }

          // Bỏ qua tin nhắn quá ngắn không có ảnh
          if (!msg.hasImage && (!msg.text || msg.text.trim().length < (config.MIN_TEXT_LENGTH || 5))) {
            if (!dryRun) {
              markProcessed(db, msg.msgId, {
                groupName,
                sender: msg.sender,
                date: msg.date,
                time: msg.time,
                status: 'skipped_short_text',
                image_path: null,
                has_image: false,
              });
            }
            continue;
          }

          // Nếu tin có ảnh nhưng chưa có cả file trên đĩa lẫn chuỗi base64 -> Chờ luồng retry xử lý tải ảnh trước khi trích xuất
          if (msg.hasImage && (msg.imageFailed || (!msg.imagePath && !msg.imageBase64))) {
            console.log(`  ⏳ Tin nhắn có ảnh (${msg.msgId}) chưa tải xong hình ảnh -> Chuyển sang luồng retry đối soát cuối ca.`);
            continue;
          }

          console.log(`🔍 ${progressTag} Đang xử lý: ${msg.sender} (${msg.date} ${msg.time}) ${msg.hasImage ? '📷 [Có ảnh]' : '💬 [Text]'}`);

          // CHỐT CHẶN 2 & 3: Xử lý qua processor (Row-Count, Sanity Verification, Dual-OCR & Kinh nghiệm OCR)
          const result = await processMessage(msg, { db, enableDualOcr: config.ENABLE_DUAL_OCR });
          const records = result.records || [];

          if (records && records.length > 0) {
            console.log(`  ✅ Trích xuất thành công ${records.length} bản ghi (Row-count: ${result.visualRowCount}):`);
            const recordsForExcel = [];
            let hasConfirmation = false;

            for (const r of records) {
              const suspectNote = r.suspect ? ` [⚠️ Nghi ngờ: ${r.suspectReason}]` : (r.verified ? ' [✅ Đã xác minh lần 2]' : '');
              console.log(`     • ${r.wasteName} | ${r.source || 'Không rõ nguồn'} | ${r.weight} kg | Biển: ${r.plateNumber || 'Không'}${suspectNote}`);

              if (r.needsConfirmation) {
                hasConfirmation = true;
                const confData = {
                  msgId: r.msgId,
                  date: r.date,
                  time: r.time,
                  wasteName: r.wasteName,
                  source: r.source,
                  plateNumber: r.plateNumber,
                  rawWeight: r.rawWeight != null ? r.rawWeight : r.weight,
                  proposedWeight: r.proposedWeight,
                  proposedUnitNote: r.proposedUnitNote,
                  reason: r.confirmationReason || r.suspectReason || 'Chưa rõ đơn vị m³ hay kg',
                  docType: r.docType,
                  sender: r.sender,
                  note: r.text || r.unitNote || '',
                };

                // Nếu số liệu chưa xác định rõ (chưa rõ đơn vị m3 hay kg hoặc nghi vấn) -> Gửi hỏi quản lý qua Telegram
                if (config.TELEGRAM_BOT_TOKEN && config.TELEGRAM_CHAT_ID && !dryRun) {
                  try {
                    const telegramBot = new TelegramBot(config.TELEGRAM_BOT_TOKEN);
                    await sendConfirmationToTelegram(telegramBot, config.TELEGRAM_CHAT_ID, confData, db);
                  } catch (confErr) {
                    console.warn('⚠️ Lỗi khởi tạo/gửi hỏi Telegram:', confErr.message);
                  }
                } else if (!dryRun && db) {
                  createPendingConfirmation(db, confData);
                }
                if (!dryRun && db) {
                  recordFailedCase(db, {
                    category: 'suspect_needs_confirmation',
                    sourceModule: 'index.js:processMessage',
                    msgId: msg.msgId,
                    errorMessage: confData.reason,
                    inputPayload: {
                      ...msg,
                      wasteName: r.wasteName,
                      source: r.source,
                      plateNumber: r.plateNumber,
                      weight: r.rawWeight != null ? r.rawWeight : r.weight,
                      extractedSummary: `${r.wasteName} | ${r.weight} kg | Xe: ${r.plateNumber || 'Không'}`,
                    },
                    expectedBehavior: 'Số liệu rõ ràng, đúng đơn vị để ghi trực tiếp không cần hỏi lại',
                    fixtureDir: path.join(path.dirname(dbPath), 'failed_cases'),
                    galleryDir: path.join(path.dirname(dbPath), 'ho_so_loi'),
                    imagesDir: config.IMAGES_DIR,
                  });
                }
              } else {
                // CHỈ BẢN GHI KHÔNG CẦN CONFIRMATION MỚI ĐƯỢC GHI VÀO EXCEL CHÍNH:
                recordsForExcel.push(r);
                allRecordsToWrite.push(r);
              }
            }

            if (recordsForExcel.length > 0) {
              pendingExcelMsgIds.push(msg.msgId);
              if (!dryRun) {
                markProcessed(db, msg.msgId, {
                  groupName,
                  sender: msg.sender,
                  date: msg.date,
                  time: msg.time,
                  wasteName: recordsForExcel[0].wasteName,
                  weight: recordsForExcel[0].weight,
                  plateNumber: recordsForExcel[0].plateNumber,
                  status: 'pending_excel',
                  image_path: msg.imagePath || null,
                  has_image: msg.hasImage ? 1 : 0,
                  visual_row_count: result.visualRowCount || records.length,
                  extracted_row_count: records.length,
                  suspect: result.hasSuspect ? 1 : 0,
                  suspect_reason: records.find((r) => r.suspect)?.suspectReason || null,
                  verified: records.some((r) => r.verified) ? 1 : 0,
                });
              }
            } else if (hasConfirmation) {
              // Toàn bộ các dòng đều cần xác nhận: lưu status pending_confirmation trong SQLite, không done và không vào Excel
              if (!dryRun) {
                markProcessed(db, msg.msgId, {
                  groupName,
                  sender: msg.sender,
                  date: msg.date,
                  time: msg.time,
                  wasteName: records[0].wasteName,
                  weight: records[0].rawWeight || records[0].weight,
                  plateNumber: records[0].plateNumber,
                  status: 'pending_confirmation',
                  image_path: msg.imagePath || null,
                  has_image: msg.hasImage ? 1 : 0,
                  visual_row_count: result.visualRowCount || records.length,
                  extracted_row_count: records.length,
                  suspect: 1,
                  suspect_reason: records[0].confirmationReason || records[0].suspectReason || 'Chưa rõ số liệu',
                  verified: 0,
                });
              }
            }
            totalExtractedRecords += records.length;
          } else {
            console.log(`  ℹ️ Không phát hiện thông tin chứng từ chất thải trong tin này.`);
            if (!dryRun) {
              markProcessed(db, msg.msgId, {
                groupName,
                sender: msg.sender,
                date: msg.date,
                time: msg.time,
                status: 'no_waste_data',
                image_path: msg.imagePath || null,
                has_image: msg.hasImage ? 1 : 0,
                visual_row_count: result.visualRowCount || 0,
                extracted_row_count: 0,
              });
            }
          }

          // Delay nhỏ để tránh quá tải
          await new Promise((r) => setTimeout(r, 1200));
        } catch (msgErr) {
          if (msgErr.isQuotaExhausted) {
            console.error('\n🚨 PHÁT HIỆN HẾT HẠN MỨC GOOGLE GEMINI API!');
            console.error(`   Chi tiết: ${msgErr.message}`);

            if (page) {
              try {
                const recipient = config.REPORT_RECIPIENT || 'Bố Công Gấu ôtô';
                console.log(`📤 Đang gửi thông báo hết hạn mức tới "${recipient}"...`);
                await openGroup(page, recipient, config);
                const alertMessage =
                  `⚠️ *THÔNG BÁO: HẾT HẠN MỨC GOOGLE GEMINI API*\n` +
                  `Toàn bộ mã API đã dùng hết hạn mức miễn phí trong ngày hôm nay (HTTP 429 - Quota Exceeded).\n\n` +
                  `• Hệ thống xin phép TẠM DỪNG công việc xử lý chứng từ mới hôm nay để chờ đến ngày mai.\n` +
                  `• Google sẽ tự động cấp mới lại 100% hạn mức vào khoảng 7h00 sáng mai.\n` +
                  `• Toàn bộ chứng từ chưa xử lý vẫn được lưu an toàn trên nhóm chat và sẽ tự động quét bù đầy đủ vào ca chạy sáng mai.`;
                await sendReportToWhatsApp(page, alertMessage);
                console.log('✅ Đã gửi thông báo cảnh báo hết hạn mức vào WhatsApp riêng.');
              } catch (alertErr) {
                console.warn('⚠️ Lỗi khi gửi tin cảnh báo qua WhatsApp:', alertErr.message);
              }
            }

            apiQuotaExhausted = true;
            break;
          }

          console.error(`  ❌ Lỗi xử lý tin nhắn ${msg.msgId}:`, msgErr.message);
          if (!dryRun && db) {
            recordFailedCase(db, {
              category: 'runtime_msg_error',
              sourceModule: 'index.js:processMessage',
              msgId: msg.msgId,
              error: msgErr,
              inputPayload: msg,
              expectedBehavior: 'Xử lý trích xuất tin nhắn không phát sinh lỗi ngoài ý muốn',
              fixtureDir: path.join(path.dirname(dbPath), 'failed_cases'),
              galleryDir: path.join(path.dirname(dbPath), 'ho_so_loi'),
              imagesDir: config.IMAGES_DIR,
            });
          }
        }
      }

      if (apiQuotaExhausted) {
        break;
      }

      // CHỐT CHẶN 4: ĐỐI SOÁT 3 TẦNG TRƯỚC KHI KẾT THÚC
      const detectedImages = messages.filter((m) => m.hasImage).length;
      const downloadedImages = messages.filter((m) => m.hasImage && ((m.imagePath && fs.existsSync(m.imagePath)) || m.imageBase64)).length;
      const failedImages = messages.filter((m) => m.hasImage && (m.imageFailed || (!m.imagePath && !m.imageBase64)));

      console.log('\n======================================================================');
      console.log('📊 ĐỐI SOÁT 3 TẦNG CUỐI CA TRƯỚC KHI LÊN BÁO CÁO:');
      console.log(`   [1] Số ảnh phát hiện trên WhatsApp : ${detectedImages}`);
      console.log(`   [2] Số ảnh tải về ổ cứng hoàn chỉnh: ${downloadedImages}`);
      console.log(`   [3] Số ảnh lỗi / kẹt giải mã       : ${failedImages.length}`);
      console.log('======================================================================');

      // Nếu có ảnh bị kẹt chưa tải hoặc chưa xử lý -> Kích hoạt luồng chạy lại riêng ngay lập tức
      if (failedImages.length > 0) {
        console.warn(`🔄 Đang kích hoạt luồng xử lý riêng cho ${failedImages.length} ảnh bị kẹt...`);
        for (const failedMsg of failedImages) {
          try {
            console.log(`  🔄 Đang thử tải lại ảnh cho tin: ${failedMsg.msgId}...`);
            let recoveredBase64 = null;
            if (failedMsg.retryBase64Fetcher) {
              recoveredBase64 = await failedMsg.retryBase64Fetcher();
            } else if (failedMsg.imageBase64) {
              recoveredBase64 = failedMsg.imageBase64;
            } else if (page) {
              recoveredBase64 = await page.evaluate((targetId) => {
                const row = document.querySelector(`#main div[data-id="${targetId}"]`);
                if (!row) return null;
                row.scrollIntoView({ behavior: 'instant', block: 'center' });
                const imgs = Array.from(row.querySelectorAll('img'));
                let blobImg = imgs.find((img) => img.src && img.src.startsWith('blob:'));
                if (!blobImg && imgs.length > 0) blobImg = imgs[imgs.length - 1];
                if (!blobImg || !blobImg.src) return null;

                const canvas = document.createElement('canvas');
                canvas.width = blobImg.naturalWidth || 800;
                canvas.height = blobImg.naturalHeight || 600;
                if (canvas.width > 50 && canvas.height > 50) {
                  const ctx = canvas.getContext('2d');
                  ctx.drawImage(blobImg, 0, 0);
                  return canvas.toDataURL('image/jpeg', 0.88).split(',')[1] || null;
                }
                return null;
              }, failedMsg.msgId);
            }

            if (recoveredBase64) {
              failedMsg.imageBase64 = recoveredBase64;
              const savedPath = saveImageToDisk(recoveredBase64, failedMsg.msgId, config.IMAGES_DIR);
              if (savedPath && fs.existsSync(savedPath)) {
                failedMsg.imagePath = savedPath;
                failedMsg.imageFailed = false;
                console.log(`  ✅ Đã tải lại thành công ảnh cho tin ${failedMsg.msgId}: ${savedPath}`);

                // Xử lý trích xuất chứng từ cho ảnh vừa phục hồi
                const retryResult = await processMessage(failedMsg, { db, enableDualOcr: config.ENABLE_DUAL_OCR });
                const retryRecords = retryResult.records || [];
                for (const r of retryRecords) {
                  if (!r.needsConfirmation) {
                    allRecordsToWrite.push(r);
                    pendingExcelMsgIds.push(failedMsg.msgId);
                    if (!dryRun) {
                      markProcessed(db, failedMsg.msgId, {
                        groupName,
                        sender: failedMsg.sender,
                        date: failedMsg.date,
                        time: failedMsg.time,
                        wasteName: r.wasteName,
                        weight: r.weight,
                        plateNumber: r.plateNumber,
                        status: 'pending_excel',
                        image_path: savedPath,
                        has_image: 1,
                        visual_row_count: retryResult.visualRowCount || 1,
                        extracted_row_count: retryRecords.length,
                        suspect: 0,
                        verified: r.verified ? 1 : 0,
                      });
                    }
                  }
                }
              }
            }
          } catch (retryErr) {
            console.warn(`  ⚠️ Thử lại ảnh ${failedMsg.msgId} thất bại:`, retryErr.message);
          }
        }

        // Tái đánh giá chất lượng phiên quét sau khi retry ảnh (chỉ xét tin MỚI chưa từng xử lý)
        const remainingFailed = messages.filter(
          (m) => m.hasImage && (m.imageFailed || (!m.imagePath && !m.imageBase64)) && !isProcessed(db, m.msgId)
        );
        if (!messages.quality) {
          messages.quality = { incomplete: false, reasons: [] };
        }

        // Xử lý các tin nhắn ảnh mới bị mờ/lỗi giải mã theo đúng yêu cầu:
        // Gửi Telegram báo cho người dùng kèm phương án xử lý, KHÔNG chặn các chuyến hàng hợp lệ khác
        if (remainingFailed.length > 0) {
          console.warn(`\n⚠️ Phát hiện ${remainingFailed.length} tin nhắn ảnh mới bị mờ hoặc lỗi giải mã media.`);
          for (const failedMsg of remainingFailed) {
            const confData = {
              msgId: failedMsg.msgId,
              date: failedMsg.date,
              time: failedMsg.time,
              sender: failedMsg.sender,
              note: failedMsg.text || '',
              reason: 'Hình ảnh bị mờ hoặc lỗi giải mã media trên WhatsApp Web',
              docType: 'Anh_mo',
              isBlurry: true,
            };
            if (config.TELEGRAM_BOT_TOKEN && config.TELEGRAM_CHAT_ID && !dryRun) {
              try {
                const telegramBot = new TelegramBot(config.TELEGRAM_BOT_TOKEN);
                await sendConfirmationToTelegram(telegramBot, config.TELEGRAM_CHAT_ID, confData, db);
              } catch (confErr) {
                console.warn('⚠️ Lỗi gửi hỏi ảnh mờ lên Telegram:', confErr.message);
              }
            } else if (!dryRun && db) {
              createPendingConfirmation(db, confData);
            }

            if (!dryRun) {
              markProcessed(db, failedMsg.msgId, {
                groupName,
                sender: failedMsg.sender,
                date: failedMsg.date,
                time: failedMsg.time,
                status: 'pending_confirmation',
                image_path: null,
                has_image: 1,
                visual_row_count: 1,
                extracted_row_count: 0,
                suspect: 1,
                suspect_reason: 'Ảnh bị mờ hoặc lỗi giải mã media',
                verified: 0,
              });
              recordFailedCase(db, {
                category: 'image_decode_failed',
                sourceModule: 'index.js:retryFailedImages',
                msgId: failedMsg.msgId,
                error: new Error('Ảnh bị mờ hoặc lỗi giải mã media trên WhatsApp Web'),
                inputPayload: failedMsg,
                expectedBehavior: 'Tải được ảnh rõ nét hoặc chuyển chờ xác nhận Telegram hợp lệ',
                fixtureDir: path.join(path.dirname(dbPath), 'failed_cases'),
                galleryDir: path.join(path.dirname(dbPath), 'ho_so_loi'),
                imagesDir: config.IMAGES_DIR,
              });
            }
          }
        }

        // Xóa lý do lỗi ảnh khỏi quality.reasons để không chặn các chuyến hợp lệ khác ghi vào Excel
        messages.quality.reasons = (messages.quality.reasons || []).filter((r) => !r.includes('ảnh'));
        if (messages.quality.reasons.length === 0) {
          messages.quality.incomplete = false;
        }
      }

      if (messages.quality?.incomplete) {
        hasSessionIncomplete = true;
        sessionIncompleteReasons.push(...(messages.quality.reasons || []));
      }
    }

    // Kiểm tra chốt chặn chất lượng phiên quét (quality.incomplete)
    const allowIncomplete = Boolean(options.allowIncomplete || process.argv.includes('--allow-incomplete'));
    if (hasSessionIncomplete && !allowIncomplete) {
      console.warn(`\n⚠️ Dữ liệu phiên quét chưa hoàn chỉnh (quality.incomplete = true):`);
      for (const r of sessionIncompleteReasons) {
        console.warn(`   • ${r}`);
      }
      console.warn('🛑 HỆ THỐNG TẠM DỪNG GHI EXCEL VÀ KHÔNG ĐÁNH DẤU DONE ĐỂ TRÁNH MẤT MÁT CHỨNG TỪ.');
      allRecordsToWrite.length = 0;
      pendingExcelMsgIds.length = 0;
    }

    // 6. Ghi tất cả dữ liệu trích xuất vào Excel
    if (allRecordsToWrite.length > 0) {
      if (!dryRun) {
        console.log(`\n📊 Đang ghi ${allRecordsToWrite.length} bản ghi vào Excel: "${excelPath}"...`);
        const workbook = await initExcel(excelPath);
        const added = await appendRecords(workbook, allRecordsToWrite);
        await saveExcel(workbook, excelPath);
        console.log(`✅ Đã lưu thành công ${added} dòng vào file Excel.`);
        // Chỉ chuyển pending_excel sang done sau khi saveExcel xác nhận đã ghi thành công đúng file Excel chính
        const markedDoneCount = markPendingExcelAsDone(db, pendingExcelMsgIds);
        console.log(`✅ Đã cập nhật ${markedDoneCount} tin nhắn từ pending_excel sang done trong SQLite.`);
      } else {
        console.log(`\n🔍 [DRY-RUN] Bỏ qua ghi Excel cho ${allRecordsToWrite.length} bản ghi.`);
      }
    } else {
      console.log('\nℹ️ Không có dữ liệu mới nào cần ghi vào Excel.');
    }

    // 6b. Xả hàng đợi thông báo dự phòng qua WhatsApp (nếu Telegram từng lỗi hoặc có báo cáo chờ gửi)
    if (!dryRun && page && db) {
      try {
        await flushWhatsAppAlertQueue(db, page, config);
      } catch (waQueueErr) {
        console.warn('⚠️ Lỗi khi xử lý hàng đợi thông báo dự phòng WhatsApp:', waQueueErr.message);
      }
    }

    // 7. Tổng kết phiên chạy
    const durationSec = ((Date.now() - startTime) / 1000).toFixed(1);
    const finalCount = getProcessedCount(db);

    console.log('\n╔══════════════════════════════════════════════════════════════════════╗');
    console.log('║   📊 TỔNG KẾT PHIÊN LÀM VIỆC — TỰ KIỂM CHỨNG HOÀN TẤT                ║');
    console.log('╚══════════════════════════════════════════════════════════════════════╝');
    console.log(`   • Tin nhắn mới quét được : ${totalNewMessages}`);
    console.log(`   • Bản ghi trích xuất được: ${totalExtractedRecords}`);
    console.log(`   • Tổng tin đã lưu trong DB: ${finalCount}`);
    console.log(`   • File Excel             : ${excelPath}`);
    console.log(`   • Tổng thời gian xử lý   : ${durationSec} giây`);
    console.log(`   • Hoàn thành lúc         : ${new Date().toLocaleString('vi-VN')}`);
    console.log('══════════════════════════════════════════════════════════════════════\n');

    if (apiQuotaExhausted) {
      console.log('🛑 HỆ THỐNG ĐÃ TẠM DỪNG VÌ HẾT HẠN MỨC API. HẸN GẶP LẠI VÀO NGÀY MAI!');
      process.exitCode = 2;
    }

    return {
      totalNewMessages,
      totalExtractedRecords,
      allRecordsToWrite,
      apiQuotaExhausted,
    };

  } catch (fatalErr) {
    console.error('\n❌ LỖI HỆ THỐNG:', fatalErr.message);
    console.error(fatalErr.stack);
    if (!dryRun && db) {
      recordFailedCase(db, {
        category: 'fatal_pipeline_error',
        sourceModule: 'index.js:main',
        error: fatalErr,
        inputPayload: { scrollDays: SCROLL_DAYS, dryRun, dbPath, excelPath },
        expectedBehavior: 'Pipeline chính hoàn tất không gặp lỗi nghiêm trọng',
        fixtureDir: path.join(path.dirname(dbPath), 'failed_cases'),
        galleryDir: path.join(path.dirname(dbPath), 'ho_so_loi'),
        imagesDir: config.IMAGES_DIR,
      });
    }
    process.exitCode = 1;
    let telAlertSent = false;
    try {
      telAlertSent = await sendIncidentAlertToTelegram(fatalErr);
    } catch {}
    if (!telAlertSent && !dryRun && db) {
      const recipient = config.REPORT_RECIPIENT || 'Bố Công Gấu ôtô';
      const waIncidentMsg =
        `🚨 *[CẢNH BÁO SỰ CỐ QUÉT WHATSAPP - TELEGRAM KHÔNG GỬI ĐƯỢC]*\n` +
        `• Thời điểm: ${new Date().toLocaleString('vi-VN')}\n` +
        `• Lỗi hệ thống: ${String(fatalErr?.message || fatalErr).slice(0, 300)}\n` +
        `• Ghi chú: Hệ thống đã thử báo qua Telegram nhưng thất bại nên chuyển thông báo qua WhatsApp.`;
      let waSentDirect = false;
      if (page) {
        try {
          await openGroup(page, recipient, config);
          await sendReportToWhatsApp(page, waIncidentMsg);
          waSentDirect = true;
          console.log(`📢 Đã gửi cảnh báo sự cố dự phòng qua WhatsApp tới "${recipient}".`);
        } catch {}
      }
      if (!waSentDirect) {
        enqueueWhatsAppAlert(db, {
          alertKey: `fatal_incident_${new Date().toISOString().slice(0, 13)}`,
          recipient,
          cooldownMs: 60 * 60 * 1000,
          message: waIncidentMsg,
        });
      }
    }
    throw fatalErr;
  } finally {
    if (db) closeDB(db);
    if (browser && !keepOpen) {
      await closeBrowser(browser);
    }
  }
}

// Chỉ tự động chạy khi file index.js được gọi trực tiếp từ dòng lệnh (node index.js)
const isDirectRun = process.argv[1] && (
  fileURLToPath(import.meta.url) === path.resolve(process.argv[1]) ||
  process.argv[1].endsWith('index.js')
);

if (isDirectRun) {
  main().catch(() => {});
}

export default { main, sendIncidentAlertToTelegram, flushWhatsAppAlertQueue };
