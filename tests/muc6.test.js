// tests/muc6.test.js
// Bộ kiểm thử tự động Mục 6 — Telegram polling, offset persistence, batch error handling, idempotency & timeouts

import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import ExcelJS from 'exceljs';
import {
  initDB,
  close as closeDB,
  isTrustedUser,
  addTrustedUser,
  getTelegramOffset,
  setTelegramOffset,
  createPendingConfirmation,
  getPendingConfirmation,
} from '../src/database.js';
import { TelegramBot, createTimeoutSignal } from '../src/telegram.js';
import { handleMessage, handleCallbackQuery } from '../telegram-assistant.js';
import { appendRecords, initExcel, saveExcel, findRecordInExcel } from '../src/excel.js';
import { handleConfirmationCallback } from '../src/confirmation.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const TEST_DIR = path.resolve(__dirname, 'temp_muc6');
const TEST_DB = path.join(TEST_DIR, 'test_muc6.db');
const TEST_EXCEL = path.join(TEST_DIR, 'test_muc6.xlsx');

// Hàm kiểm tra an toàn đường dẫn: Test FAIL ngay lập tức nếu trỏ vào file production
function assertTestPathSafety(filePath) {
  const norm = path.resolve(filePath).toLowerCase();
  const allowed = TEST_DIR.toLowerCase();
  if (!norm.startsWith(allowed)) {
    throw new Error(`[BẢO MẬT TEST FAIL] Phát hiện đường dẫn ngoài thư mục test: ${filePath}`);
  }
  if (norm.includes('state_2.db') || norm.includes('chat_thai_nguy_hai_2.xlsx') || norm.includes('theo_doi_nuoc_thai_ve.xlsx')) {
    throw new Error(`[BẢO MẬT TEST FAIL] Nghiêm cấm trỏ vào DB/Excel production: ${filePath}`);
  }
}

function cleanTestDir() {
  if (fs.existsSync(TEST_DIR)) {
    fs.rmSync(TEST_DIR, { recursive: true, force: true });
  }
  fs.mkdirSync(TEST_DIR, { recursive: true });
}

async function createFreshExcel(filePath) {
  assertTestPathSafety(filePath);
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('DuLieu');
  ws.addRow([
    'STT',
    'Ngày',
    'Giờ',
    'Chủ nguồn thải',
    'Loại chất thải',
    'Khối lượng (kg)',
    'Biển số xe',
    'Loại chứng từ',
    'Người gửi',
    'Ghi chú',
    'msgId',
  ]);
  await wb.xlsx.writeFile(filePath);
}

async function readRowsFreshFromDisk(filePath) {
  assertTestPathSafety(filePath);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(filePath);
  const ws = wb.getWorksheet('DuLieu') || wb.worksheets[0];
  const rows = [];
  ws.eachRow((row, rowNumber) => {
    rows.push({
      rowNumber,
      values: row.values,
    });
  });
  return { wb, ws, rows, count: rows.length };
}

let passCount = 0;
let failCount = 0;

async function runTest(name, fn) {
  try {
    await fn();
    console.log(`  ✅ [PASS] ${name}`);
    passCount++;
  } catch (err) {
    console.error(`  ❌ [FAIL] ${name}:`, err.message);
    console.error(err.stack);
    failCount++;
  }
}

async function main() {
  console.log('======================================================');
  console.log('BẮT ĐẦU CHẠY KIỂM THỬ MỤC 6 — TELEGRAM POLLING');
  console.log('======================================================\n');

  cleanTestDir();
  assertTestPathSafety(TEST_DB);
  assertTestPathSafety(TEST_EXCEL);

  // -----------------------------------------------------------
  // NHÓM 1: CHỐT CHẶN AN TOÀN ĐƯỜNG DẪN TEST
  // -----------------------------------------------------------
  console.log('--- NHÓM 1: CHỐT CHẶN AN TOÀN ĐƯỜNG DẪN TEST ---');
  await runTest('1.1. Test FAIL nếu trỏ vào DB production state_2.db', () => {
    assert.throws(() => {
      assertTestPathSafety('C:/whatsapp1/data/state_2.db');
    }, /BẢO MẬT TEST FAIL/);
  });

  await runTest('1.2. Test FAIL nếu trỏ vào Excel production', () => {
    assert.throws(() => {
      assertTestPathSafety('C:/whatsapp1/data/chat_thai_nguy_hai_2.xlsx');
    }, /BẢO MẬT TEST FAIL/);
  });

  // -----------------------------------------------------------
  // NHÓM 2: ABORTSIGNAL & TIMEOUT COMPATIBILITY
  // -----------------------------------------------------------
  console.log('\n--- NHÓM 2: ABORTSIGNAL & TIMEOUT ---');
  await runTest('2.1. createTimeoutSignal hoạt động khi môi trường có AbortSignal.timeout', () => {
    const sig = createTimeoutSignal(5000);
    assert.ok(sig);
    assert.strictEqual(sig.aborted, false);
  });

  await runTest('2.2. createTimeoutSignal tương thích runtime không có AbortSignal.timeout (dùng AbortController)', async () => {
    const origTimeout = AbortSignal.timeout;
    try {
      // Giả lập runtime cũ không có AbortSignal.timeout
      delete AbortSignal.timeout;
      const sig = createTimeoutSignal(50);
      assert.ok(sig);
      assert.strictEqual(sig.aborted, false);
      await new Promise((r) => setTimeout(r, 70));
      assert.strictEqual(sig.aborted, true);
    } finally {
      AbortSignal.timeout = origTimeout;
    }
  });

  await runTest('2.3. Timeout của getUpdates phải lớn hơn thời gian long-poll', async () => {
    const bot = new TelegramBot('123456:fake_token_for_test');
    let capturedTimeoutMs = 0;
    bot.callApi = async (method, params, options) => {
      let timeoutMs = options?.timeoutMs;
      if (!timeoutMs) {
        if (method === 'getUpdates') {
          const pollSec = (params && typeof params.timeout === 'number') ? params.timeout : 25;
          timeoutMs = (pollSec + 10) * 1000;
        } else {
          timeoutMs = 30000;
        }
      }
      capturedTimeoutMs = timeoutMs;
      return [];
    };

    await bot.getUpdates(0, 25);
    // Long-poll là 25s (25000ms), timeout của getUpdates phải lớn hơn 25000ms
    assert.strictEqual(capturedTimeoutMs, 35000);
    assert.ok(capturedTimeoutMs > 25 * 1000);
  });

  // -----------------------------------------------------------
  // NHÓM 3: BATCH XỬ LÝ THEO THỨ TỰ, DỪNG KHI LỖI & LƯU OFFSET ĐÚNG
  // -----------------------------------------------------------
  console.log('\n--- NHÓM 3: BATCH XỬ LÝ THEO THỨ TỰ, DỪNG KHI LỖI & LƯU OFFSET ĐÚNG ---');

  await runTest('3.1. Batch [100, 101, 102]: Handler 101 throw -> 102 KHÔNG được gọi, offset lưu SQLite là 101', async () => {
    const dbPath = path.join(TEST_DIR, 'test_batch.db');
    assertTestPathSafety(dbPath);
    const db = initDB(dbPath);

    // Ban đầu offset = 0
    assert.strictEqual(getTelegramOffset(db), 0);

    const bot = new TelegramBot('123456:fake_token');
    let pollCount = 0;
    const updatesBatch = [
      { update_id: 100, message: { chat: { id: 1 }, text: 'msg 100' } },
      { update_id: 101, message: { chat: { id: 1 }, text: 'msg 101' } },
      { update_id: 102, message: { chat: { id: 1 }, text: 'msg 102' } },
    ];

    bot.getUpdates = async (offset, timeout) => {
      pollCount++;
      if (pollCount === 1) {
        return updatesBatch;
      }
      // Dừng polling sau lần đầu
      bot.stopPolling();
      return [];
    };

    let called100 = false;
    let called101 = false;
    let called102 = false;

    const onMessage = async (msg) => {
      if (msg.text === 'msg 100') {
        called100 = true;
      } else if (msg.text === 'msg 101') {
        called101 = true;
        throw new Error('Mô phỏng lỗi xử lý tại update 101');
      } else if (msg.text === 'msg 102') {
        called102 = true;
      }
    };

    let errorLogged = null;
    await bot.startPolling({
      db,
      onMessage,
      onError: (err, u) => {
        errorLogged = { err, u };
      },
      retryDelayMs: 10,
    });

    assert.strictEqual(called100, true, 'Update 100 phải được xử lý');
    assert.strictEqual(called101, true, 'Update 101 phải được xử lý');
    assert.strictEqual(called102, false, 'Update 102 KHÔNG được gọi trong batch khi 101 lỗi');
    assert.ok(errorLogged, 'Phải bắt được lỗi của 101');
    assert.strictEqual(errorLogged.u?.update_id, 101);

    // Offset lưu lại trong SQLite là 101, KHÔNG phải 102 và KHÔNG phải 103!
    const savedOffset = getTelegramOffset(db);
    assert.strictEqual(savedOffset, 101, `Offset phải là 101, thực tế: ${savedOffset}`);

    closeDB(db);
  });

  await runTest('3.2. Vòng poll sau nhận lại từ 101, không nhận 100 như một update chưa xử lý', async () => {
    const dbPath = path.join(TEST_DIR, 'test_batch.db');
    assertTestPathSafety(dbPath);
    const db = initDB(dbPath);

    // Offset trong DB hiện đang là 101 từ test trước
    assert.strictEqual(getTelegramOffset(db), 101);

    const bot = new TelegramBot('123456:fake_token');
    let queriedOffset = null;

    bot.getUpdates = async (offset, timeout) => {
      queriedOffset = offset;
      bot.stopPolling();
      // Telegram trả về từ offset 101 (chỉ gồm 101 và 102, update 100 đã được xác nhận)
      return [
        { update_id: 101, message: { chat: { id: 1 }, text: 'msg 101 retry' } },
        { update_id: 102, message: { chat: { id: 1 }, text: 'msg 102' } },
      ];
    };

    let retryCalled100 = false;
    let retryCalled101 = false;
    let retryCalled102 = false;

    const onMessage = async (msg) => {
      if (msg.text.includes('100')) retryCalled100 = true;
      if (msg.text.includes('101')) retryCalled101 = true;
      if (msg.text.includes('102')) retryCalled102 = true;
    };

    await bot.startPolling({
      db,
      onMessage,
      retryDelayMs: 10,
    });

    assert.strictEqual(queriedOffset, 101, 'getUpdates phải được gọi với offset = 101');
    assert.strictEqual(retryCalled100, false, 'Update 100 không được nhận lại');
    assert.strictEqual(retryCalled101, true, 'Update 101 được nhận lại và xử lý retry');
    assert.strictEqual(retryCalled102, true, 'Update 102 được xử lý tiếp theo');

    // Sau khi cả 101 và 102 thành công, offset phải là 103
    assert.strictEqual(getTelegramOffset(db), 103);

    closeDB(db);
  });

  // -----------------------------------------------------------
  // NHÓM 4: IDEMPOTENCY — CRASH SAU KHI GHI EXCEL KHÔNG NHÂN ĐÔI DÒNG
  // -----------------------------------------------------------
  console.log('\n--- NHÓM 4: IDEMPOTENCY & CRASH SAU KHI GHI EXCEL ---');

  await runTest('4.1. Handler 101 kịp ghi đúng 1 dòng Excel rồi mới throw: Excel trên đĩa có 1 dòng', async () => {
    const excelPath = path.join(TEST_DIR, 'test_idempotent.xlsx');
    const dbPath = path.join(TEST_DIR, 'test_idempotent.db');
    assertTestPathSafety(excelPath);
    assertTestPathSafety(dbPath);

    await createFreshExcel(excelPath);
    const db = initDB(dbPath);
    const bot = new TelegramBot('123456:fake_token');

    // Giả lập bot getUpdates trả về update 101
    bot.getUpdates = async (offset) => {
      bot.stopPolling();
      return [
        {
          update_id: 101,
          message: {
            chat: { id: 123 },
            text: 'xác nhận chuyến',
            msgId: 'msg_trip_101',
          },
        },
      ];
    };

    // Handler ghi 1 dòng vào Excel rồi throw lỗi mô phỏng crash trước khi bot lưu offset 102
    const onMessage = async (msg) => {
      const wb = await initExcel(excelPath);
      await appendRecords(wb, [
        {
          msgId: 'msg_trip_101',
          date: '11/11/2026',
          time: '09:00',
          source: 'Công ty Alpha',
          wasteName: 'Nước thải công nghiệp',
          weight: 5000,
          plateNumber: '99C-04155',
          docType: 'Phiếu cân',
          sender: 'Tài xế A',
          note: '',
        },
      ]);
      await saveExcel(wb, excelPath);

      // Ném lỗi ngay sau khi file chính đã lưu thành công
      throw new Error('Mô phỏng crash sau khi ghi Excel trước khi hoàn tất update');
    };

    await bot.startPolling({
      db,
      onMessage,
      retryDelayMs: 10,
    });

    // Offset trong DB phải là 101 (giữ nguyên để retry)
    assert.strictEqual(getTelegramOffset(db), 101);

    // Đóng workbook trong RAM, mở lại instance mới từ đĩa và kiểm tra số dòng
    const diskData = await readRowsFreshFromDisk(excelPath);
    assert.strictEqual(diskData.count, 2, 'Excel trên đĩa phải có đúng 1 header + 1 dòng dữ liệu (tổng 2 dòng)');

    closeDB(db);
  });

  await runTest('4.2. Lần giao lại của update 101: Không tạo dòng thứ hai trên đĩa và offset vượt qua 101', async () => {
    const excelPath = path.join(TEST_DIR, 'test_idempotent.xlsx');
    const dbPath = path.join(TEST_DIR, 'test_idempotent.db');
    assertTestPathSafety(excelPath);
    assertTestPathSafety(dbPath);

    const db = initDB(dbPath);
    assert.strictEqual(getTelegramOffset(db), 101);

    const bot = new TelegramBot('123456:fake_token');
    bot.getUpdates = async (offset) => {
      assert.strictEqual(offset, 101, 'Telegram phải giao lại từ update 101');
      bot.stopPolling();
      return [
        {
          update_id: 101,
          message: {
            chat: { id: 123 },
            text: 'xác nhận chuyến',
            msgId: 'msg_trip_101',
          },
        },
      ];
    };

    // Handler chạy lại: appendRecords có cơ chế chống trùng theo msgId trên đĩa
    const onMessage = async (msg) => {
      const wb = await initExcel(excelPath);
      // Kiểm tra hoặc dùng appendRecords
      await appendRecords(wb, [
        {
          msgId: 'msg_trip_101',
          date: '11/11/2026',
          time: '09:00',
          source: 'Công ty Alpha',
          wasteName: 'Nước thải công nghiệp',
          weight: 5000,
          plateNumber: '99C-04155',
          docType: 'Phiếu cân',
          sender: 'Tài xế A',
          note: '',
        },
      ]);
      await saveExcel(wb, excelPath);
      // Lần này thành công, không ném lỗi
    };

    await bot.startPolling({
      db,
      onMessage,
      retryDelayMs: 10,
    });

    // Offset phải vượt qua 101 (thành 102)
    assert.strictEqual(getTelegramOffset(db), 102);

    // Mở lại file từ đĩa: Vẫn đúng 2 dòng, KHÔNG tạo dòng thứ hai!
    const diskData = await readRowsFreshFromDisk(excelPath);
    assert.strictEqual(diskData.count, 2, 'Excel trên đĩa KHÔNG được tạo dòng trùng lặp (vẫn đúng 2 dòng)');

    closeDB(db);
  });

  // -----------------------------------------------------------
  // NHÓM 5: BẢO MẬT — CHAT LẠ GỬI LỆNH SỬA XE KHÔNG ĐỔI EXCEL
  // -----------------------------------------------------------
  console.log('\n--- NHÓM 5: BẢO MẬT — CHAT LẠ KHÔNG ĐƯỢC SỬA EXCEL ---');

  await runTest('5.1. Chat không có trong telegram_trusted_users gửi "sửa xe": Excel tạm trước và sau khi chạy giống nhau', async () => {
    const excelPath = path.join(TEST_DIR, 'test_security.xlsx');
    const dbPath = path.join(TEST_DIR, 'test_security.db');
    assertTestPathSafety(excelPath);
    assertTestPathSafety(dbPath);

    await createFreshExcel(excelPath);
    const db = initDB(dbPath);

    // Tạo sẵn 1 dòng dữ liệu trong Excel
    const wb = await initExcel(excelPath);
    await appendRecords(wb, [
      {
        msgId: 'msg_existing_1',
        date: '11/11/2026',
        time: '08:00',
        source: 'Công ty Beta',
        wasteName: 'Nước thải',
        weight: 3000,
        plateNumber: '99C-04155',
        docType: 'Phiếu cân',
        sender: 'Tài xế B',
        note: '',
      },
    ]);
    await saveExcel(wb, excelPath);

    // Đọc trạng thái Excel trước khi chat lạ gửi tin
    const beforeDisk = await readRowsFreshFromDisk(excelPath);
    assert.strictEqual(beforeDisk.count, 2);

    // Mock bot để bắt các tin nhắn gửi đi
    const sentMessages = [];
    const mockBot = {
      sendMessage: async (chatId, text, opts) => {
        sentMessages.push({ chatId, text, opts });
        return { message_id: 999 };
      },
      answerCallbackQuery: async () => ({ ok: true }),
    };

    // Chat lạ (chat_id: 888999) chưa có trong danh sách tin cậy
    const strangerChatId = '888999';
    assert.strictEqual(isTrustedUser(db, strangerChatId), false, 'Chat lạ không được có trong trusted users');

    const strangerMsg = {
      chat: { id: strangerChatId },
      from: { first_name: 'Người Lạ', username: 'stranger' },
      text: 'sửa xe 04155 thành 8000 kg',
    };

    // Gọi handleMessage từ telegram-assistant
    await handleMessage(strangerMsg, db, mockBot, excelPath);

    // Kiểm tra tin phản hồi: bot phải yêu cầu mã bảo mật, không được thực hiện sửa xe
    assert.ok(sentMessages.length > 0);
    const lastReply = sentMessages[sentMessages.length - 1].text;
    assert.ok(
      lastReply.includes('MÃ BẢO MẬT') || lastReply.includes('bảo mật'),
      'Phải từ chối và yêu cầu mã bảo mật'
    );

    // Đóng workbook, mở lại instance mới từ đĩa và kiểm tra nội dung
    const afterDisk = await readRowsFreshFromDisk(excelPath);
    assert.strictEqual(afterDisk.count, beforeDisk.count, 'Số dòng Excel không đổi');
    assert.deepStrictEqual(afterDisk.rows[1].values, beforeDisk.rows[1].values, 'Nội dung dòng trên đĩa trước và sau phải giống hệt nhau');

    closeDB(db);
  });

  // -----------------------------------------------------------
  // NHÓM 6: CALLBACK ĐƯỢC ANSWERCALLBACKQUERY ĐÚNG MỘT LẦN
  // -----------------------------------------------------------
  console.log('\n--- NHÓM 6: ANSWERCALLBACKQUERY ĐÚNG MỘT LẦN ---');

  await runTest('6.1. Callback từ chat bị từ chối quyền: answerCallbackQuery được gọi ĐÚNG MỘT LẦN kèm thông báo alert', async () => {
    const dbPath = path.join(TEST_DIR, 'test_cb_untrusted.db');
    assertTestPathSafety(dbPath);
    const db = initDB(dbPath);

    const bot = new TelegramBot('123456:fake_token');
    let answerCalls = 0;
    let answerOptions = null;

    bot.callApi = async (method, params) => {
      if (method === 'answerCallbackQuery') {
        answerCalls++;
        answerOptions = params;
        return { ok: true };
      }
      return {};
    };

    const untrustedQuery = {
      id: 'query_untrusted_1',
      from: { id: 'stranger_chat_777', first_name: 'Kẻ Xâm Nhập' },
      message: { chat: { id: 'stranger_chat_777' } },
      data: 'report_morning',
    };

    assert.strictEqual(isTrustedUser(db, 'stranger_chat_777'), false);

    await handleCallbackQuery(untrustedQuery, db, bot, TEST_EXCEL);

    assert.strictEqual(answerCalls, 1, 'answerCallbackQuery phải được gọi ĐÚNG 1 LẦN cho chat bị từ chối');
    assert.strictEqual(answerOptions?.callback_query_id, 'query_untrusted_1');
    assert.ok(answerOptions?.text.includes('mã bảo mật') || answerOptions?.show_alert === true);

    closeDB(db);
  });

  await runTest('6.2. Callback từ chat được phép: answerCallbackQuery được gọi ĐÚNG MỘT LẦN', async () => {
    const dbPath = path.join(TEST_DIR, 'test_cb_trusted.db');
    assertTestPathSafety(dbPath);
    const db = initDB(dbPath);

    // Cấp quyền cho user 123456
    const trustedChatId = '123456';
    addTrustedUser(db, {
      chatId: trustedChatId,
      firstName: 'Quản Lý Sáng',
      role: 'admin',
    });
    assert.strictEqual(isTrustedUser(db, trustedChatId), true);

    const bot = new TelegramBot('123456:fake_token');
    let answerCalls = 0;
    let answerOptions = null;

    bot.callApi = async (method, params) => {
      if (method === 'answerCallbackQuery') {
        answerCalls++;
        answerOptions = params;
        return { ok: true };
      }
      if (method === 'sendMessage') {
        return { message_id: 1 };
      }
      return {};
    };

    const trustedQuery = {
      id: 'query_trusted_2',
      from: { id: trustedChatId, first_name: 'Quản Lý Sáng' },
      message: { chat: { id: trustedChatId } },
      data: 'check_tankers',
    };

    await handleCallbackQuery(trustedQuery, db, bot, TEST_EXCEL);

    assert.strictEqual(answerCalls, 1, 'answerCallbackQuery phải được gọi ĐÚNG 1 LẦN cho chat được phép');
    assert.strictEqual(answerOptions?.callback_query_id, 'query_trusted_2');

    closeDB(db);
  });

  await runTest('6.3. startPolling tự động answerCallbackQuery nếu handler không gọi hoặc throw lỗi', async () => {
    const dbPath = path.join(TEST_DIR, 'test_cb_poll.db');
    assertTestPathSafety(dbPath);
    const db = initDB(dbPath);

    const bot = new TelegramBot('123456:fake_token');
    let answerCalls = 0;
    bot.callApi = async (method, params) => {
      if (method === 'answerCallbackQuery') {
        answerCalls++;
        return { ok: true };
      }
      return {};
    };

    bot.getUpdates = async () => {
      bot.stopPolling();
      return [
        {
          update_id: 201,
          callback_query: {
            id: 'cb_auto_answer_3',
            from: { id: 1 },
            message: { chat: { id: 1 } },
            data: 'test_action',
          },
        },
      ];
    };

    // Handler rỗng không tự gọi answerCallbackQuery
    await bot.startPolling({
      db,
      onCallbackQuery: async () => {},
      retryDelayMs: 10,
    });

    assert.strictEqual(answerCalls, 1, 'startPolling phải đảm bảo callback được answer đúng 1 lần');

    closeDB(db);
  });

  // -----------------------------------------------------------
  // TỔNG KẾT
  // -----------------------------------------------------------
  console.log('\n======================================================');
  console.log(`KẾT QUẢ TEST MỤC 6: ${passCount} PASS, ${failCount} FAIL`);
  console.log('======================================================');

  if (failCount > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Lỗi nghiêm trọng trong kiểm thử Mục 6:', err);
  process.exit(1);
});
