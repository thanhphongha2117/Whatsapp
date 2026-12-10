// tests/cayi_multiitem_and_24h.test.js
// Tái hiện & xác minh khắc phục 2 lỗi:
// 1. Biên bản Cayi 3 dòng (R3445/99C-188.51, 6480/99C-124.36, 6390/99C-124.36) bị giữ dòng giữa 6480 và kẹt xác nhận msgId trùng
// 2. Nút "Cập nhật nhanh" (refresh_morning/refresh_afternoon) & "24h qua" phải trả về đúng 24 giờ gần nhất tính từ thời điểm bấm nút

import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import ExcelJS from 'exceljs';
import { applyMultiRowTruckWeightCheck } from '../src/processor.js';
import { initExcel, appendRecords, saveExcel, findRecordInExcel, getWorkingWorksheet } from '../src/excel.js';
import { initDB, close as closeDB, createPendingConfirmation, getPendingConfirmation, addTrustedUser } from '../src/database.js';
import { handleConfirmationCallback } from '../src/confirmation.js';
import { handleCallbackQuery } from '../telegram-assistant.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const TEST_DIR = path.resolve(__dirname, 'temp_cayi_24h');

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
  console.log('KIỂM THỬ LỖI CAYI 3 DÒNG & NÚT CẬP NHẬT NHANH / 24H QUA');
  console.log('======================================================================\n');

  cleanTestDir();

  await runTest('1.1. Biên bản Cayi 3 dòng (2 xe khác biển, 2 chuyến hút bể phốt 99C-124.36) không bị giữ nhầm 6480 kg', () => {
    const cayRecords = [
      {
        msgId: '3A50E35CD67715F1297D',
        wasteName: 'Rác công nghiệp',
        weight: 'R3445',
        plateNumber: '99C-18851',
        suspect: false,
        needsConfirmation: false,
      },
      {
        msgId: '3A50E35CD67715F1297D',
        wasteName: 'Hút bể phốt',
        weight: 6480,
        plateNumber: '99C-12436',
        suspect: false,
        needsConfirmation: false,
      },
      {
        msgId: '3A50E35CD67715F1297D',
        wasteName: 'Hút bể phốt',
        weight: 6390,
        plateNumber: '99C-12436',
        suspect: false,
        needsConfirmation: false,
      },
    ];

    applyMultiRowTruckWeightCheck(cayRecords);
    for (const r of cayRecords) {
      assert.strictEqual(r.suspect, false, `Dòng ${r.wasteName} (${r.weight}) không được gắn suspect`);
      assert.strictEqual(r.needsConfirmation, false, `Dòng ${r.wasteName} (${r.weight}) không được giữ lại confirmation`);
    }
  });

  await runTest('1.2. Cùng 1 xe lặp lại nhiều chuyến hút bể phốt (8000 + 8000) không cộng dồn quá tải; cùng 1 xe khác loại chất thải (>15 tấn) vẫn chặn', () => {
    const twoSepticTripsSamePlate = [
      { wasteName: 'Hút bể phốt', weight: 8000, plateNumber: '99C-12436', suspect: false, needsConfirmation: false },
      { wasteName: 'Hút bể phốt', weight: 8000, plateNumber: '99C-12436', suspect: false, needsConfirmation: false },
    ];
    applyMultiRowTruckWeightCheck(twoSepticTripsSamePlate);
    assert.strictEqual(twoSepticTripsSamePlate[0].needsConfirmation, false);
    assert.strictEqual(twoSepticTripsSamePlate[1].needsConfirmation, false);

    const singleTruckMixedOverload = [
      { wasteName: 'Rác công nghiệp', weight: 'R7000', plateNumber: '99C-18851', suspect: false, needsConfirmation: false },
      { wasteName: 'Bùn thải', weight: 9000, plateNumber: '99C-18851', suspect: false, needsConfirmation: false },
    ];
    applyMultiRowTruckWeightCheck(singleTruckMixedOverload);
    assert.strictEqual(singleTruckMixedOverload[1].suspect, true);
    assert.strictEqual(singleTruckMixedOverload[1].needsConfirmation, true);
  });

  await runTest('1.3. Duyệt pending #1 (6480 kg, 99C-12436) khi Excel đã có R3445 (99C-18851) và 6390 (99C-12436) cùng msgId vẫn ghi đủ 3 dòng', async () => {
    const dbPath = path.join(TEST_DIR, 'cayi_confirm.db');
    const excelPath = path.join(TEST_DIR, 'cayi_confirm.xlsx');
    assertTestPathSafety(dbPath);
    assertTestPathSafety(excelPath);

    const wb = await initExcel(excelPath);
    await appendRecords(wb, [
      {
        msgId: '3A50E35CD67715F1297D',
        date: '2026-12-09',
        time: '16:41',
        source: 'Công ty TNHH Cayi Technology Việt Nam',
        wasteName: 'Rác công nghiệp',
        weight: 'R3445',
        plateNumber: '99C-18851',
      },
      {
        msgId: '3A50E35CD67715F1297D',
        date: '2026-12-09',
        time: '16:41',
        source: 'Công ty TNHH Cayi Technology Việt Nam',
        wasteName: 'Hút bể phốt',
        weight: 6390,
        plateNumber: '99C-12436',
      },
    ]);
    await saveExcel(wb, excelPath);

    const db = initDB(dbPath);
    const pendingId = createPendingConfirmation(db, {
      msgId: '3A50E35CD67715F1297D',
      tripDate: '2026-12-09',
      tripTime: '16:41',
      wasteName: 'Hút bể phốt',
      source: 'Công ty TNHH Cayi Technology Việt Nam',
      plateNumber: '99C-12436',
      rawWeight: '6480',
      proposedWeight: '6480',
      reason: 'Tổng khối lượng toàn phiếu (16.315 kg) vượt quá tải trọng tối đa 15.000 kg/chuyến',
    });

    const sentMsgs = [];
    const mockBot = {
      sendMessage: async (_cid, text) => {
        sentMsgs.push(text);
        return { message_id: 1 };
      },
      answerCallbackQuery: async () => ({ ok: true }),
    };

    const ok1 = await handleConfirmationCallback(
      mockBot,
      { data: `conf_appr:${pendingId}`, message: { chat: { id: '7575292185' } } },
      db,
      excelPath
    );
    assert.strictEqual(ok1, true, 'Duyệt pending 6480 kg phải thành công');

    const wbAfter = new ExcelJS.Workbook();
    await wbAfter.xlsx.readFile(excelPath);
    const wsAfter = getWorkingWorksheet(wbAfter);
    assert.strictEqual(wsAfter.rowCount, 4, `Excel phải có 1 header + 3 dòng dữ liệu (R3445, 6390, 6480), thực tế rowCount=${wsAfter.rowCount}`);

    const found6480 = await findRecordInExcel(excelPath, {
      msgId: '3A50E35CD67715F1297D',
      plateNumber: '99C-12436',
      tripDate: '2026-12-09',
      weight: 6480,
    });
    assert.ok(found6480 && found6480.weight === 6480, 'Phải tìm thấy đúng dòng 6480 kg trên Excel');
    assert.strictEqual(getPendingConfirmation(db, pendingId).status, 'approved');

    // Gọi lại thêm 1 lần -> idempotent, không tạo dòng thứ 4
    await handleConfirmationCallback(
      mockBot,
      { data: `conf_appr:${pendingId}`, message: { chat: { id: '7575292185' } } },
      db,
      excelPath
    );
    const wbAfter2 = new ExcelJS.Workbook();
    await wbAfter2.xlsx.readFile(excelPath);
    assert.strictEqual(getWorkingWorksheet(wbAfter2).rowCount, 4);
    closeDB(db);
  });

  await runTest('2.1. Nút "Cập nhật nhanh" (refresh_morning, refresh_afternoon) & "24h qua" trả về đúng 24 giờ gần nhất từ thời điểm bấm', async () => {
    const dbPath = path.join(TEST_DIR, 'btn_24h.db');
    const excelPath = path.join(TEST_DIR, 'btn_24h.xlsx');
    assertTestPathSafety(dbPath);
    assertTestPathSafety(excelPath);

    const now = new Date();
    const tOld = new Date(now.getTime() - 30 * 60 * 60 * 1000); // 30h trước -> ngoài 24h
    const tRecent1 = new Date(now.getTime() - 10 * 60 * 60 * 1000); // 10h trước -> trong 24h
    const tRecent2 = new Date(now.getTime() - 2 * 60 * 60 * 1000); // 2h trước -> trong 24h

    const fmtDate = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const fmtTime = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

    const wb = await initExcel(excelPath);
    await appendRecords(wb, [
      { msgId: 'm_old', date: fmtDate(tOld), time: fmtTime(tOld), source: 'Cty Old', wasteName: 'Nước thải', weight: 1000, plateNumber: '99C-04155' },
      { msgId: 'm_rec1', date: fmtDate(tRecent1), time: fmtTime(tRecent1), source: 'Cty Recent1', wasteName: 'Hút bể phốt', weight: 2000, plateNumber: '99C-12436' },
      { msgId: 'm_rec2', date: fmtDate(tRecent2), time: fmtTime(tRecent2), source: 'Cty Recent2', wasteName: 'Hút bể phốt', weight: 6390, plateNumber: '99C-12436' },
    ]);
    await saveExcel(wb, excelPath);

    const db = initDB(dbPath);
    addTrustedUser(db, { chatId: '7575292185', firstName: 'Cong', role: 'admin' });

    for (const cbData of ['refresh_morning', 'refresh_afternoon', 'report_24h']) {
      const sent = [];
      const mockBot = {
        answerCallbackQuery: async () => ({ ok: true }),
        sendMessage: async (_cid, text) => {
          sent.push(text);
          return { message_id: sent.length };
        },
      };

      await handleCallbackQuery(
        { id: `q_${cbData}`, from: { id: '7575292185', first_name: 'Cong' }, message: { chat: { id: '7575292185' } }, data: cbData },
        db,
        mockBot,
        excelPath
      );

      const finalMsg = sent[sent.length - 1] || '';
      assert.ok(finalMsg.includes('24h qua'), `[${cbData}] Phải trả về báo cáo 24h qua, nhận được: ${finalMsg}`);
      assert.ok(!finalMsg.includes('từ 8h ngày'), `[${cbData}] KHÔNG được trả về ca cố định 8h->8h`);
      assert.ok(finalMsg.includes('8.390 kg') && finalMsg.includes('2 chuyến'), `[${cbData}] Tổng 24h phải là 8.390 kg (2 chuyến), thực tế: ${finalMsg}`);
      assert.ok(!finalMsg.includes('Old'), `[${cbData}] Không được tính chuyến cách đây 30h`);
    }

    closeDB(db);
  });

  console.log('\n======================================================================');
  console.log(`KẾT QUẢ KIỂM THỬ CAYI & 24H: ${passCount} PASS, ${failCount} FAIL`);
  console.log('======================================================================');
  if (failCount > 0) process.exit(1);
}

main().catch((err) => {
  console.error('💥 Lỗi chạy suite kiểm thử:', err);
  process.exit(1);
});
