// tests/yellow_and_smart_edit.test.js
// Kiểm thử bôi vàng các dòng nghi ngờ / xác nhận Telegram, hiểu ngữ cảnh sửa tự nhiên & retry lỗi Telegram

import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import ExcelJS from 'exceljs';
import { initDB, close as closeDB, markProcessed } from '../src/database.js';
import {
  initExcel,
  appendRecords,
  saveExcel,
  getWorkingWorksheet,
  SUSPECT_YELLOW_FILL,
} from '../src/excel.js';
import {
  sendConfirmationToTelegram,
  handleConfirmationCallback,
  handleCustomConfirmationText,
  parseNaturalEditCommand,
} from '../src/confirmation.js';
import { verifySuspectRecord } from '../src/processor.js';
import { TelegramBot } from '../src/telegram.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const TEST_DIR = path.resolve(__dirname, 'temp_yellow_smart_edit');

function assertTestPathSafety(filePath) {
  const norm = path.resolve(filePath).toLowerCase();
  if (!norm.startsWith(TEST_DIR.toLowerCase())) {
    throw new Error(`[BẢO MẬT TEST FAIL] Đường dẫn nằm ngoài sandbox test: ${filePath}`);
  }
  if (norm.includes('state_2.db') || norm.includes('theo_doi_nuoc_thai_ve.xlsx')) {
    throw new Error(`[BẢO MẬT TEST FAIL] Cấm dùng dữ liệu production: ${filePath}`);
  }
}

function cleanTestDir() {
  if (fs.existsSync(TEST_DIR)) {
    fs.rmSync(TEST_DIR, { recursive: true, force: true });
  }
  fs.mkdirSync(TEST_DIR, { recursive: true });
}

function getRowYellowArgb(ws, rowNum) {
  return ws.getRow(rowNum).getCell(7).fill?.fgColor?.argb || null;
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
  console.log('KIỂM THỬ BÔI VÀNG DÒNG NGHI NGỜ/XÁC NHẬN & SỬA THEO NGỮ CẢNH TELEGRAM');
  console.log('======================================================================\n');

  cleanTestDir();

  // 1. Bôi vàng khi appendRecords (suspect, verified, highlightYellow) và verifySuspectRecord
  await runTest('1. Bôi vàng dòng nghi ngờ / xác minh lần 2 trong Excel, dòng thường không bôi vàng', async () => {
    const excelPath = path.join(TEST_DIR, 'yellow_append.xlsx');
    assertTestPathSafety(excelPath);

    assert.strictEqual(SUSPECT_YELLOW_FILL.fgColor.argb, 'FFFFFF66');

    const wb = await initExcel(excelPath);
    await appendRecords(wb, [
      { msgId: 'NORMAL_1', date: '2026-12-12', time: '08:00', source: 'Công ty Bình Thường', wasteName: 'Nước thải', weight: 5000, plateNumber: '99C-11111' },
      { msgId: 'SUSPECT_1', date: '2026-12-12', time: '09:00', source: 'Công ty Nghi Ngờ', wasteName: 'Nước thải', weight: 4100, plateNumber: '99C-22222', suspect: true, suspectReason: 'Chữ viết tay mờ' },
      { msgId: 'VERIFIED_1', date: '2026-12-12', time: '10:00', source: 'Công ty Verify', wasteName: 'Nước thải', weight: 4000, plateNumber: '99C-33333', verified: true },
      { msgId: 'HL_1', date: '2026-12-12', time: '11:00', source: 'Công ty Highlight', wasteName: 'Nước thải', weight: 6000, plateNumber: '99C-44444', highlightYellow: true },
    ]);
    await saveExcel(wb, excelPath);

    const wbCheck = new ExcelJS.Workbook();
    await wbCheck.xlsx.readFile(excelPath);
    const ws = getWorkingWorksheet(wbCheck);

    assert.notStrictEqual(getRowYellowArgb(ws, 2), 'FFFFFF66', 'Dòng thường không được bôi vàng');
    assert.strictEqual(getRowYellowArgb(ws, 3), 'FFFFFF66', 'Dòng suspect phải được bôi vàng');
    assert.strictEqual(getRowYellowArgb(ws, 4), 'FFFFFF66', 'Dòng verified phải được bôi vàng');
    assert.strictEqual(getRowYellowArgb(ws, 5), 'FFFFFF66', 'Dòng highlightYellow phải được bôi vàng');
  });

  await runTest('2. verifySuspectRecord bật highlightYellow = true khi xác minh lần 2 thành công', async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = async () => ({
      ok: true,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    verified_weight_kg: 4000,
                    verified_plate: '99C-12436',
                    note: 'Số cân thực tế là 4000 kg',
                  }),
                },
              ],
            },
          },
        ],
      }),
    });

    try {
      const rec = {
        msgId: 'VERIFY_REC_1',
        wasteName: 'Nước thải lẫn dầu',
        weight: 4100,
        plateNumber: '99C-12436',
        suspect: true,
        suspectReason: 'Nghi số 0/1',
      };
      const out = await verifySuspectRecord(rec, 'ZmFrZS1pbWFnZS1iYXNlNjQ=');
      assert.strictEqual(out.verified, true);
      assert.strictEqual(out.suspect, false);
      assert.strictEqual(out.weight, 4000);
      assert.strictEqual(out.highlightYellow, true);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  // 3. Dòng xác nhận qua Telegram (conf_appr) vẫn phải bôi vàng trong Excel
  await runTest('3. Xác nhận dòng nghi ngờ qua Telegram (conf_appr) vẫn bôi vàng dòng đó trên đĩa', async () => {
    const dbPath = path.join(TEST_DIR, 'confirm_yellow.db');
    const excelPath = path.join(TEST_DIR, 'confirm_yellow.xlsx');
    assertTestPathSafety(dbPath);
    assertTestPathSafety(excelPath);

    const wbInit = await initExcel(excelPath);
    await saveExcel(wbInit, excelPath);

    const db = initDB(dbPath);
    const mockBot = {
      sendMessage: async () => ({ message_id: 1 }),
      answerCallbackQuery: async () => ({ ok: true }),
    };

    const pendingId = await sendConfirmationToTelegram(mockBot, '7575292185', {
      msgId: 'MSG_CONF_YELLOW',
      date: '2026-12-12',
      time: '09:58',
      wasteName: 'Nước thải lẫn dầu',
      source: 'Công ty TNHH Da all Vina',
      plateNumber: '99C-12436',
      rawWeight: 4100,
      proposedWeight: 4000,
      sender: 'Cương Thêm Sao Sáng',
      reason: 'Hai mô hình AI lệch số',
    }, db);

    const ok = await handleConfirmationCallback(
      mockBot,
      { data: `conf_appr:${pendingId}`, message: { chat: { id: '7575292185' } } },
      db,
      excelPath
    );
    assert.strictEqual(ok, true);

    const wbCheck = new ExcelJS.Workbook();
    await wbCheck.xlsx.readFile(excelPath);
    const ws = getWorkingWorksheet(wbCheck);
    assert.strictEqual(ws.getRow(2).getCell(7).value, 4000);
    assert.strictEqual(getRowYellowArgb(ws, 2), 'FFFFFF66', 'Dòng xác nhận Telegram phải được bôi vàng');
    assert.strictEqual(ws.getRow(2).getCell(3).fill?.fgColor?.argb, 'FFFFFF66');
    closeDB(db);
  });

  // 4. Phân tích cú pháp tự nhiên & sửa theo tên công ty + buổi ("sửa khối lượng Samsung SEVT sáng nay thành 10000kg")
  await runTest('4. Hiểu ngữ cảnh sửa tự nhiên: "sửa khối lượng Samsung SEVT sáng nay thành 10000kg" & câu nối "sửa lại thành 9500 kg"', async () => {
    const fixedNow = new Date('2026-12-12T10:30:00+07:00');
    const parsedMorning = parseNaturalEditCommand('sửa khối lượng Samsung SEVT sáng nay thành 10000kg', fixedNow);
    assert.ok(parsedMorning, 'Phải parse được lệnh sửa theo tên công ty + buổi sáng');
    assert.strictEqual(parsedMorning.targetNum, 10000);
    assert.strictEqual(parsedMorning.tripDateQuery, '2026-12-12');
    assert.deepStrictEqual(parsedMorning.timeWindow, [0, 12]);
    assert.ok(parsedMorning.sourceQuery.toLowerCase().includes('samsung sevt'));

    const parsedFollowUp = parseNaturalEditCommand('sửa lại thành 9500 kg', fixedNow);
    assert.ok(parsedFollowUp, 'Phải parse được lệnh sửa ngắn theo ngữ cảnh trước đó');
    assert.strictEqual(parsedFollowUp.targetNum, 9500);
    assert.strictEqual(parsedFollowUp.sourceQuery, '');

    const dbPath = path.join(TEST_DIR, 'smart_edit.db');
    const excelPath = path.join(TEST_DIR, 'smart_edit.xlsx');
    assertTestPathSafety(dbPath);
    assertTestPathSafety(excelPath);

    const todayISO = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' });
    const yesterdayDate = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const yesterdayISO = yesterdayDate.toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' });

    const wb = await initExcel(excelPath);
    await appendRecords(wb, [
      { msgId: 'SS_YESTERDAY', date: yesterdayISO, time: '06:00', source: 'Samsung SEVT', wasteName: 'Nước thải', weight: 8888, plateNumber: '99H-09228' },
      { msgId: 'SS_MORNING', date: todayISO, time: '05:30', source: 'Samsung SEVT', wasteName: 'Nước thải', weight: 10150, plateNumber: '99H-09228' },
      { msgId: 'SS_AFTERNOON', date: todayISO, time: '14:20', source: 'Samsung SEVT', wasteName: 'Nước thải', weight: 11200, plateNumber: '99H-09228' },
    ]);
    await saveExcel(wb, excelPath);

    const db = initDB(dbPath);
    markProcessed(db, 'SS_MORNING', {
      sender: 'Lái xe Samsung',
      date: todayISO,
      time: '05:30',
      wasteName: 'Nước thải',
      weight: 10150,
      plateNumber: '99H-09228',
      status: 'done',
    });

    const replies = [];
    const mockBot = {
      sendMessage: async (_cid, text) => {
        replies.push(text);
        return { message_id: replies.length };
      },
    };

    const handled1 = await handleCustomConfirmationText(
      mockBot,
      { chat: { id: '7575292185' }, text: 'sửa khối lượng Samsung SEVT sáng nay thành 10000kg' },
      db,
      excelPath
    );
    assert.strictEqual(handled1, true);
    assert.strictEqual(replies.length, 1);
    assert.ok(replies[0].includes('10.000 kg'));

    const wbAfter1 = new ExcelJS.Workbook();
    await wbAfter1.xlsx.readFile(excelPath);
    const wsAfter1 = getWorkingWorksheet(wbAfter1);
    assert.strictEqual(wsAfter1.getRow(2).getCell(7).value, 8888, 'Dòng hôm qua không bị sửa');
    assert.strictEqual(wsAfter1.getRow(3).getCell(7).value, 10000, 'Dòng Samsung SEVT sáng nay phải sửa thành 10000');
    assert.strictEqual(getRowYellowArgb(wsAfter1, 3), 'FFFFFF66', 'Dòng sau khi sửa từ Telegram phải được bôi vàng');
    assert.strictEqual(wsAfter1.getRow(4).getCell(7).value, 11200, 'Dòng buổi chiều cùng ngày không bị sửa nhầm');

    // Follow-up ngắn trong ngữ cảnh vừa sửa
    const handled2 = await handleCustomConfirmationText(
      mockBot,
      { chat: { id: '7575292185' }, text: 'sửa lại thành 9500 kg' },
      db,
      excelPath
    );
    assert.strictEqual(handled2, true);
    assert.strictEqual(replies.length, 2);
    assert.ok(replies[1].includes('9.500 kg'));

    const wbAfter2 = new ExcelJS.Workbook();
    await wbAfter2.xlsx.readFile(excelPath);
    const wsAfter2 = getWorkingWorksheet(wbAfter2);
    assert.strictEqual(wsAfter2.getRow(3).getCell(7).value, 9500, 'Follow-up ngắn phải sửa tiếp đúng dòng đang thảo luận');
    assert.strictEqual(getRowYellowArgb(wsAfter2, 3), 'FFFFFF66');
    closeDB(db);
  });

  // 5. TelegramBot.callApi tự động retry khi gặp lỗi mạng "fetch failed" tạm thời
  await runTest('5. TelegramBot.callApi tự động retry khi gặp fetch failed tạm thời trên sendMessage', async () => {
    const origFetch = globalThis.fetch;
    let attempts = 0;
    globalThis.fetch = async () => {
      attempts++;
      if (attempts < 3) {
        throw new TypeError('fetch failed');
      }
      return {
        ok: true,
        json: async () => ({
          ok: true,
          result: { message_id: 999, text: 'ok' },
        }),
      };
    };

    try {
      const bot = new TelegramBot('dummy-token');
      const res = await bot.callApi('sendMessage', { chat_id: '7575292185', text: 'test' }, { retryDelayMs: 5 });
      assert.strictEqual(attempts, 3);
      assert.strictEqual(res.message_id, 999);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  console.log('\n----------------------------------------------------------------------');
  console.log(`TỔNG KẾT: PASS = ${passCount}, FAIL = ${failCount}`);
  console.log('----------------------------------------------------------------------');

  if (failCount > 0) process.exit(1);
}

main().catch((err) => {
  console.error('❌ Lỗi nghiêm trọng trong quá trình test:', err);
  process.exit(1);
});
