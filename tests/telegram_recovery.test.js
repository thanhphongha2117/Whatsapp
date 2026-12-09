// tests/telegram_recovery.test.js
// Kiểm thử tự động cơ chế tự hồi phục Telegram & cảnh báo/báo cáo dự phòng qua WhatsApp ("Bố Công Gấu ôtô")

import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  initDB,
  close as closeDB,
  updateTelegramHealth,
  getTelegramHealth,
  enqueueWhatsAppAlert,
  getPendingWhatsAppAlerts,
  markWhatsAppAlertSent,
  markWhatsAppAlertFailed,
  getBotState,
  setBotState,
} from '../src/database.js';
import { TelegramBot, withTelegramRetry } from '../src/telegram.js';
import { ensureTelegramBot, evaluateTelegramHealth } from '../ensure-telegram-bot.js';
import { runTelegramShiftReport } from '../send-telegram-report.js';
import { flushWhatsAppAlertQueue } from '../index.js';
import { startAssistant } from '../telegram-assistant.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const TEST_DIR = path.resolve(__dirname, 'temp_telegram_recovery');

function assertTestPathSafety(filePath) {
  const norm = path.resolve(filePath).toLowerCase();
  if (!norm.startsWith(TEST_DIR.toLowerCase())) {
    throw new Error(`[BẢO MẬT TEST FAIL] Đường dẫn nằm ngoài sandbox test: ${filePath}`);
  }
  if (norm.includes('state_2.db') || norm.includes('theo_doi_nuoc_thai_ve.xlsx')) {
    throw new Error(`[BẢO MẬT TEST FAIL] Cấm đụng vào dữ liệu production: ${filePath}`);
  }
}

function cleanTestDir() {
  if (fs.existsSync(TEST_DIR)) {
    fs.rmSync(TEST_DIR, { recursive: true, force: true });
  }
  fs.mkdirSync(TEST_DIR, { recursive: true });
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
  console.log('======================================================================');
  console.log('KIỂM THỬ CƠ CHẾ TỰ HỒI PHỤC TELEGRAM & DỰ PHÒNG WHATSAPP');
  console.log('======================================================================\n');

  cleanTestDir();

  // 1. SQLite Heartbeat & Alert Queue
  await runTest('1.1. updateTelegramHealth & getTelegramHealth ghi/reset lỗi liên tiếp chính xác', () => {
    const dbPath = path.join(TEST_DIR, 'health.db');
    assertTestPathSafety(dbPath);
    const db = initDB(dbPath);

    updateTelegramHealth(db, { ok: true, pid: 1111, nowMs: 1000 });
    let h = getTelegramHealth(db);
    assert.strictEqual(h.pid, 1111);
    assert.strictEqual(h.lastOkAt, 1000);
    assert.strictEqual(h.consecutiveErrors, 0);

    updateTelegramHealth(db, { ok: false, error: 'fetch failed', consecutiveErrors: 5, pid: 1111, nowMs: 2000 });
    h = getTelegramHealth(db);
    assert.strictEqual(h.consecutiveErrors, 5);
    assert.strictEqual(h.lastError, 'fetch failed');
    assert.strictEqual(h.lastOkAt, 1000);

    updateTelegramHealth(db, { ok: true, pid: 1111, nowMs: 3000 });
    h = getTelegramHealth(db);
    assert.strictEqual(h.consecutiveErrors, 0);
    assert.strictEqual(h.lastOkAt, 3000);
    assert.strictEqual(h.lastError, null);
    closeDB(db);
  });

  await runTest('1.2. enqueueWhatsAppAlert chống trùng pending & tôn trọng cooldownMs', () => {
    const dbPath = path.join(TEST_DIR, 'queue.db');
    assertTestPathSafety(dbPath);
    const db = initDB(dbPath);

    const id1 = enqueueWhatsAppAlert(db, {
      alertKey: 'tg_down',
      recipient: 'Bố Công Gấu ôtô',
      message: 'Cảnh báo 1',
      cooldownMs: 60000,
      nowMs: 10000,
    });
    assert.ok(id1 > 0);

    // Trùng pending -> bỏ qua
    const dupId = enqueueWhatsAppAlert(db, {
      alertKey: 'tg_down',
      recipient: 'Bố Công Gấu ôtô',
      message: 'Cảnh báo 1b',
      cooldownMs: 60000,
      nowMs: 11000,
    });
    assert.strictEqual(dupId, null);

    markWhatsAppAlertSent(db, id1);
    assert.strictEqual(getPendingWhatsAppAlerts(db).length, 0);

    // Trong cooldown -> bỏ qua
    const coolId = enqueueWhatsAppAlert(db, {
      alertKey: 'tg_down',
      recipient: 'Bố Công Gấu ôtô',
      message: 'Cảnh báo trong cooldown',
      cooldownMs: 60000,
      nowMs: 30000,
    });
    assert.strictEqual(coolId, null);

    // Hết cooldown -> cho phép đưa lại vào hàng đợi
    const id2 = enqueueWhatsAppAlert(db, {
      alertKey: 'tg_down',
      recipient: 'Bố Công Gấu ôtô',
      message: 'Cảnh báo sau cooldown',
      cooldownMs: 60000,
      nowMs: 80000,
    });
    assert.ok(id2 > id1);
    closeDB(db);
  });

  // 2. withTelegramRetry & startPolling recovery
  await runTest('2.1. withTelegramRetry tự thử lại lỗi fetch failed và không retry lỗi 400', async () => {
    let tries = 0;
    const res = await withTelegramRetry(
      async () => {
        tries++;
        if (tries < 3) throw new Error('fetch failed');
        return { message_id: 999 };
      },
      { maxAttempts: 4, baseDelayMs: 5 }
    );
    assert.strictEqual(tries, 3);
    assert.strictEqual(res.message_id, 999);

    let permTries = 0;
    await assert.rejects(
      () =>
        withTelegramRetry(
          async () => {
            permTries++;
            throw new Error('Telegram API Error [sendMessage]: Bad Request: chat not found (code: 400)');
          },
          { maxAttempts: 4, baseDelayMs: 5 }
        ),
      /code: 400/
    );
    assert.strictEqual(permTries, 1, 'Lỗi 400 không được retry');
  });

  await runTest('2.2. startPolling theo dõi consecutiveErrors và báo recoveredFromErrors khi hồi phục', async () => {
    const dbPath = path.join(TEST_DIR, 'poll_rec.db');
    assertTestPathSafety(dbPath);
    const db = initDB(dbPath);
    const bot = new TelegramBot('123456:fake');

    let step = 0;
    bot.getUpdates = async () => {
      step++;
      if (step <= 2) throw new Error('fetch failed');
      bot.stopPolling();
      return [];
    };

    const errCounts = [];
    let recoveredFrom = null;
    await bot.startPolling({
      db,
      retryDelayMs: 5,
      onError: (_err, _u, consecutiveErrors) => errCounts.push(consecutiveErrors),
      onPollSuccess: ({ recoveredFromErrors }) => {
        recoveredFrom = recoveredFromErrors;
      },
    });

    assert.deepStrictEqual(errCounts, [1, 2]);
    assert.strictEqual(recoveredFrom, 2);
    closeDB(db);
  });

  // 3. telegram-assistant outage + recovery alert
  await runTest('3.1. telegram-assistant tự đưa cảnh báo mất kết nối & hồi phục vào hàng đợi Bố Công Gấu ôtô', async () => {
    const dbPath = path.join(TEST_DIR, 'assistant_rec.db');
    assertTestPathSafety(dbPath);
    const db = initDB(dbPath);
    const bot = new TelegramBot('123456:fake');

    let calls = 0;
    bot.getUpdates = async () => {
      calls++;
      if (calls <= 15) {
        throw new Error('fetch failed');
      }
      bot.stopPolling();
      return [];
    };

    // Ghi đè startPolling retryDelayMs nhỏ để test chạy tức thì
    const origStartPolling = bot.startPolling.bind(bot);
    bot.startPolling = (opts) => origStartPolling({ ...opts, retryDelayMs: 1, maxRetryDelayMs: 2 });

    await startAssistant({
      customBot: bot,
      customDb: db,
      customExcelPath: path.join(TEST_DIR, 'dummy.xlsx'),
      customAllowedChatId: '7575292185',
    });

    const pending = getPendingWhatsAppAlerts(db);
    assert.strictEqual(pending.length, 2, `Phải có đúng 2 thông báo (mất kết nối + hồi phục), thực tế: ${pending.length}`);
    assert.strictEqual(pending[0].recipient, 'Bố Công Gấu ôtô');
    assert.ok(pending[0].message.includes('MẤT KẾT NỐI TELEGRAM'));
    assert.strictEqual(pending[1].recipient, 'Bố Công Gấu ôtô');
    assert.ok(pending[1].message.includes('HỒI PHỤC TELEGRAM'));
    assert.strictEqual(getBotState(db, 'telegram_outage_notified'), '0');
    closeDB(db);
  });

  // 4. ensure-telegram-bot watchdog stale heartbeat restart
  await runTest('4.1. Watchdog bỏ qua khi heartbeat khỏe, và tự restart + báo WhatsApp khi heartbeat treo', async () => {
    const fakeBotScript = path.join(TEST_DIR, 'telegram-assistant.js');
    const watchdogLog = path.join(TEST_DIR, 'watchdog.log');
    fs.writeFileSync(fakeBotScript, '// mock bot', 'utf8');

    // Heartbeat khỏe -> không restart
    let stopped = [];
    let spawned = 0;
    const resHealthy = await ensureTelegramBot({
      baseDir: TEST_DIR,
      watchdogLogPath: watchdogLog,
      verifyDelayMs: 0,
      nowMs: 1000000,
      staleAfterMs: 900000,
      findPidsFn: () => [21148],
      stopPidFn: (pid) => stopped.push(pid),
      spawnFn: () => {
        spawned++;
        return 30001;
      },
      checkHealthFn: () => ({ updatedAt: 950000, lastOkAt: 950000, consecutiveErrors: 0 }),
      enqueueAlertFn: () => 1,
    });
    assert.strictEqual(resHealthy.status, 'already_running');
    assert.strictEqual(stopped.length, 0);
    assert.strictEqual(spawned, 0);

    // Heartbeat treo > 15 phút -> dừng PID cũ, spawn PID mới, gửi cảnh báo vào queue
    const alerts = [];
    let currentPids = [21148];
    const resStale = await ensureTelegramBot({
      baseDir: TEST_DIR,
      watchdogLogPath: watchdogLog,
      verifyDelayMs: 0,
      nowMs: 2000000,
      staleAfterMs: 900000,
      findPidsFn: () => currentPids,
      stopPidFn: (pid) => {
        stopped.push(pid);
        currentPids = currentPids.filter((x) => x !== pid);
      },
      spawnFn: () => {
        spawned++;
        currentPids.push(30002);
        return 30002;
      },
      checkHealthFn: () => ({ updatedAt: 500000, lastOkAt: 500000, consecutiveErrors: 20, lastError: 'fetch failed' }),
      enqueueAlertFn: (payload) => {
        alerts.push(payload);
        return 1;
      },
    });
    assert.strictEqual(resStale.status, 'restarted');
    assert.strictEqual(resStale.previousPid, 21148);
    assert.strictEqual(resStale.pid, 30002);
    assert.strictEqual(resStale.verified, true);
    assert.deepStrictEqual(stopped, [21148]);
    assert.strictEqual(alerts.length, 1);
    assert.strictEqual(alerts[0].recipient, 'Bố Công Gấu ôtô');
    assert.ok(alerts[0].message.includes('TỰ HỒI PHỤC TELEGRAM BOT'));
  });

  // 5. send-telegram-report.js retry, safe-delete & WhatsApp fallback
  const fakeReportData = {
    shiftName: 'Ca chiều',
    startTimeStr: '08:00 09/12',
    endTimeStr: '14:00 09/12',
    totalTrips: 2,
    totalWeightKg: 10000,
    wasteWeightKg: 10000,
    solidWeightKg: 0,
    recoveryWeightKg: 0,
    trips: [],
    bySource: {},
  };

  await runTest('5.1. Báo cáo Telegram retry thành công -> lưu ID mới TRƯỚC rồi mới xóa tin cũ', async () => {
    const dbPath = path.join(TEST_DIR, 'report_ok.db');
    const stateFile = path.join(TEST_DIR, 'state_ok.json');
    assertTestPathSafety(dbPath);
    const db = initDB(dbPath);
    fs.writeFileSync(stateFile, JSON.stringify({ afternoon: 346 }), 'utf8');

    const callOrder = [];
    let sendAttempts = 0;
    const mockBot = {
      sendMessage: async () => {
        sendAttempts++;
        callOrder.push(`send_${sendAttempts}`);
        if (sendAttempts < 3) throw new Error('fetch failed');
        return { message_id: 350 };
      },
      deleteMessage: async (_chatId, msgId) => {
        callOrder.push(`delete_${msgId}`);
        return true;
      },
    };

    const res = await runTelegramShiftReport({
      bot: mockBot,
      db,
      chatId: '7575292185',
      stateFilePath: stateFile,
      retryOptions: { maxAttempts: 4, baseDelayMs: 5 },
      calculateReportFn: async () => fakeReportData,
      isBusyFn: () => false,
      sendWhatsAppFn: async () => {
        throw new Error('Không được gọi WhatsApp khi Telegram đã thành công');
      },
    });

    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.messageId, 350);
    assert.deepStrictEqual(callOrder, ['send_1', 'send_2', 'send_3', 'delete_346']);
    assert.strictEqual(JSON.parse(fs.readFileSync(stateFile, 'utf8')).afternoon, 350);
    closeDB(db);
  });

  await runTest('5.2. Báo cáo Telegram thất bại hẳn & Chrome rảnh -> giữ tin cũ, gửi thẳng qua WhatsApp "Bố Công Gấu ôtô"', async () => {
    const dbPath = path.join(TEST_DIR, 'report_wa_direct.db');
    const stateFile = path.join(TEST_DIR, 'state_direct.json');
    assertTestPathSafety(dbPath);
    const db = initDB(dbPath);
    fs.writeFileSync(stateFile, JSON.stringify({ afternoon: 346 }), 'utf8');

    let deletedOld = false;
    const mockBot = {
      sendMessage: async () => {
        throw new Error('fetch failed');
      },
      deleteMessage: async () => {
        deletedOld = true;
        return true;
      },
    };

    const waSent = [];
    const res = await runTelegramShiftReport({
      bot: mockBot,
      db,
      chatId: '7575292185',
      stateFilePath: stateFile,
      whatsappRecipient: 'Bố Công Gấu ôtô',
      retryOptions: { maxAttempts: 3, baseDelayMs: 5 },
      calculateReportFn: async () => fakeReportData,
      isBusyFn: () => false,
      sendWhatsAppFn: async (recipient, msg) => {
        waSent.push({ recipient, msg });
        return true;
      },
    });

    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.fallbackStatus, 'sent_direct');
    assert.strictEqual(deletedOld, false, 'KHÔNG được xóa tin cũ khi gửi mới thất bại');
    assert.strictEqual(waSent.length, 1);
    assert.strictEqual(waSent[0].recipient, 'Bố Công Gấu ôtô');
    assert.ok(waSent[0].msg.includes('CẢNH BÁO DỰ PHÒNG'));
    closeDB(db);
  });

  await runTest('5.3. Báo cáo Telegram thất bại hẳn & Chrome đang bận -> xếp hàng đợi WhatsApp cho "Bố Công Gấu ôtô"', async () => {
    const dbPath = path.join(TEST_DIR, 'report_wa_queue.db');
    const stateFile = path.join(TEST_DIR, 'state_queue.json');
    assertTestPathSafety(dbPath);
    const db = initDB(dbPath);

    const mockBot = {
      sendMessage: async () => {
        throw new Error('fetch failed');
      },
      deleteMessage: async () => true,
    };

    const res = await runTelegramShiftReport({
      bot: mockBot,
      db,
      chatId: '7575292185',
      stateFilePath: stateFile,
      whatsappRecipient: 'Bố Công Gấu ôtô',
      retryOptions: { maxAttempts: 2, baseDelayMs: 5 },
      calculateReportFn: async () => fakeReportData,
      isBusyFn: () => true,
      sendWhatsAppFn: async () => {
        throw new Error('Không được mở Chrome khi Chrome đang bận');
      },
    });

    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.fallbackStatus, 'queued');
    const pending = getPendingWhatsAppAlerts(db);
    assert.strictEqual(pending.length, 1);
    assert.strictEqual(pending[0].recipient, 'Bố Công Gấu ôtô');
    closeDB(db);
  });

  // 6. index.js flushWhatsAppAlertQueue
  await runTest('6.1. flushWhatsAppAlertQueue gửi tuần tự tin chờ qua WhatsApp và giữ lại tin lỗi', async () => {
    const dbPath = path.join(TEST_DIR, 'flush.db');
    assertTestPathSafety(dbPath);
    const db = initDB(dbPath);

    enqueueWhatsAppAlert(db, { alertKey: 'a1', recipient: 'Bố Công Gấu ôtô', message: 'Tin 1' });
    enqueueWhatsAppAlert(db, { alertKey: 'a2', recipient: 'Bố Công Gấu ôtô', message: 'Tin 2' });

    const sentLogs = [];
    let attempt = 0;
    const count = await flushWhatsAppAlertQueue(db, { mockPage: true }, { REPORT_RECIPIENT: 'Bố Công Gấu ôtô' }, {
      openGroupFn: async (_page, recipient) => {
        sentLogs.push(`open:${recipient}`);
      },
      sendMsgFn: async (_page, msg) => {
        attempt++;
        if (attempt === 2) throw new Error('Simulated WhatsApp UI hiccup');
        sentLogs.push(`send:${msg}`);
      },
    });

    assert.strictEqual(count, 1);
    assert.deepStrictEqual(sentLogs, ['open:Bố Công Gấu ôtô', 'send:Tin 1']);
    const remaining = getPendingWhatsAppAlerts(db);
    assert.strictEqual(remaining.length, 1);
    assert.strictEqual(remaining[0].message, 'Tin 2');
    closeDB(db);
  });

  console.log('\n======================================================================');
  console.log(`KẾT QUẢ KIỂM THỬ TELEGRAM RECOVERY: ${passCount} PASS, ${failCount} FAIL`);
  console.log('======================================================================');

  if (failCount > 0) process.exit(1);
}

main().catch((err) => {
  console.error('💥 Lỗi chạy suite kiểm thử:', err);
  process.exit(1);
});
