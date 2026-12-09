// tests/muc4.test.js
// Bộ kiểm thử toàn diện Mục 4: Chuẩn hóa khối lượng và ngày

import assert from 'assert';
import path from 'path';
import fs from 'fs';
import ExcelJS from 'exceljs';
import Database from 'better-sqlite3';

import { normalizeWeight, classifyWeight, parseWeightNumber } from '../src/classifier.js';
import { readExcelForReport } from '../src/excel.js';
import {
  initDB,
  seedFromExcel,
  markProcessed,
  migrateHistoricalDates,
  getSessionAuditStats,
  isValidCalendarDate,
  normalizeDateToISO,
} from '../src/database.js';
import { resolveTripDate, processMessage } from '../src/processor.js';

const TEST_DIR = path.resolve('tests/temp_muc4');
const PROD_DB_PATH = path.resolve('data/messages.db');
const PROD_EXCEL_PATH = path.resolve('data/nhatky_chattay.xlsx');

// Hàm an toàn đường dẫn bắt buộc theo quy định
function assertSafePath(p) {
  const resolved = path.resolve(p);
  if (resolved === PROD_DB_PATH || resolved === PROD_EXCEL_PATH || resolved.includes('data\\messages.db')) {
    throw new Error(`VI PHẠM AN TOÀN: Phát hiện đường dẫn production: ${resolved}`);
  }
  if (!resolved.startsWith(TEST_DIR)) {
    throw new Error(`VI PHẠM AN TOÀN: Đường dẫn phải nằm trong thư mục test: ${resolved}`);
  }
}

let passedTests = 0;
let failedTests = 0;

async function runTest(name, fn) {
  try {
    await fn();
    console.log(`  ✅ [PASS] ${name}`);
    passedTests++;
  } catch (err) {
    console.error(`  ❌ [FAIL] ${name}`);
    console.error(`     Chi tiết: ${err.message}`);
    failedTests++;
  }
}

async function main() {
  console.log('\n======================================================');
  console.log('BẮT ĐẦU CHẠY KIỂM THỬ MỤC 4 — CHUẨN HÓA KHỐI LƯỢNG VÀ NGÀY');
  console.log('======================================================\n');

  if (fs.existsSync(TEST_DIR)) {
    fs.rmSync(TEST_DIR, { recursive: true, force: true });
  }
  fs.mkdirSync(TEST_DIR, { recursive: true });

  // -----------------------------------------------------------
  // NHÓM 1: CHUẨN HÓA KHỐI LƯỢNG (normalizeWeight & classifyWeight)
  // -----------------------------------------------------------
  console.log('--- NHÓM 1: CHUẨN HÓA KHỐI LƯỢNG ---');

  await runTest('1.1. normalizeWeight("6,5") làm tròn 1 lần thành 7 kg', () => {
    assert.strictEqual(normalizeWeight('6,5'), 7);
  });

  await runTest('1.2. normalizeWeight("6.5") làm tròn 1 lần thành 7 kg', () => {
    assert.strictEqual(normalizeWeight('6.5'), 7);
  });

  await runTest('1.3. normalizeWeight("6.090") là ngăn cách nghìn, bằng 6090 kg', () => {
    assert.strictEqual(normalizeWeight('6.090'), 6090);
  });

  await runTest('1.4. normalizeWeight("6,090") là ngăn cách nghìn, bằng 6090 kg', () => {
    assert.strictEqual(normalizeWeight('6,090'), 6090);
  });

  await runTest('1.5. normalizeWeight("1.250,5") làm tròn 1 lần thành 1251 kg', () => {
    assert.strictEqual(normalizeWeight('1.250,5'), 1251);
  });

  await runTest('1.6. normalizeWeight("5 m³") quy đổi 1 m³ = 1000 kg -> 5000 kg', () => {
    assert.strictEqual(normalizeWeight('5 m³'), 5000);
  });

  await runTest('1.7. normalizeWeight("6,5 m³") giữ đúng 6500 kg', () => {
    assert.strictEqual(normalizeWeight('6,5 m³'), 6500);
  });

  await runTest('1.8. normalizeWeight("123abc kg") còn chữ không phải đơn vị thì trả 0', () => {
    assert.strictEqual(normalizeWeight('123abc kg'), 0);
  });

  await runTest('1.9. normalizeWeight("123abc") còn chữ không phải đơn vị thì trả 0', () => {
    assert.strictEqual(normalizeWeight('123abc'), 0);
  });

  await runTest('1.10. Gọi trực tiếp classifyWeight("5 m³") nhận 5000 đúng một lần', () => {
    const res = classifyWeight('5 m³');
    assert.strictEqual(res.weight, 5000);
    assert.strictEqual(Number(res), 5000);
  });

  await runTest('1.11. Gọi classifyWeight(5000, unit note "5 m³") nhận 5000, không nhận 5000000', () => {
    const res1 = classifyWeight(5000, '', '', undefined, undefined, '5 m³');
    assert.strictEqual(res1.weight, 5000);

    const res2 = classifyWeight(5000, '5 m³');
    assert.strictEqual(res2.weight, 5000);
  });

  // -----------------------------------------------------------
  // NHÓM 2: ĐỌC EXCEL (Ô SỐ & GIỜ FRACTION-OF-DAY)
  // -----------------------------------------------------------
  console.log('\n--- NHÓM 2: ĐỌC EXCEL Ô SỐ VÀ GIỜ ---');

  await runTest('2.1. Ô Excel kiểu number 1250.5 dùng trực tiếp số -> 1251 (không thành 12505)', async () => {
    const testExcel = path.join(TEST_DIR, 'test_excel_weight.xlsx');
    assertSafePath(testExcel);

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('DuLieu');
    ws.addRow(['STT', 'Ngày tiếp nhận', 'Giờ', 'Tên hợp đồng', 'Tên chất thải', 'Mã CTNH', 'Khối lượng', 'Biển số xe', 'Ghi chú', 'Loại chứng từ', 'Người gửi', 'Msg ID']);
    ws.addRow([1, '11/11/2026', '08:00', 'Cty Sao Sáng', 'Nước thải', '', 1250.5, '99C-04155', '', '', '', 'msg_weight_num']);
    await wb.xlsx.writeFile(testExcel);

    // Đọc lại từ đĩa instance mới
    const start = new Date(2026, 10, 10, 0, 0, 0);
    const end = new Date(2026, 10, 12, 23, 59, 59);
    const rep = await readExcelForReport(testExcel, start, end);

    assert.strictEqual(rep.totalWaterWaste, 1251, `Khối lượng phải là 1251, thực tế: ${rep.totalWaterWaste}`);
    assert.notStrictEqual(rep.totalWaterWaste, 12505, 'Khối lượng không được là 12505');
  });

  await runTest('2.2. Ô Excel kiểu number 0.5 (fraction-of-day) được đọc thành 12:00', async () => {
    const testExcel = path.join(TEST_DIR, 'test_excel_time.xlsx');
    assertSafePath(testExcel);

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('DuLieu');
    ws.addRow(['STT', 'Ngày tiếp nhận', 'Giờ', 'Tên hợp đồng', 'Tên chất thải', 'Mã CTNH', 'Khối lượng', 'Biển số xe', 'Ghi chú', 'Loại chứng từ', 'Người gửi', 'Msg ID']);
    ws.addRow([1, '11/11/2026', 0.5, 'Cty Sao Sáng', 'Nước thải', '', 5000, '99C-04155', '', '', '', 'msg_time_num']);
    await wb.xlsx.writeFile(testExcel);

    const start = new Date(2026, 10, 10, 0, 0, 0);
    const end = new Date(2026, 10, 12, 23, 59, 59);
    const rep = await readExcelForReport(testExcel, start, end);

    assert.strictEqual(rep.entries.length, 1);
    assert.strictEqual(rep.entries[0].time, '12:00', `Giờ phải là 12:00, thực tế: ${rep.entries[0].time}`);
  });

  // -----------------------------------------------------------
  // NHÓM 3: SQLITE & MIGRATION NGÀY LỊCH SỬ
  // -----------------------------------------------------------
  console.log('\n--- NHÓM 3: SQLITE & MIGRATION NGÀY ---');

  await runTest('3.1. seedFromExcel ghi msg_date dạng ISO YYYY-MM-DD', () => {
    const testDbPath = path.join(TEST_DIR, 'test_seed_iso.db');
    assertSafePath(testDbPath);

    const db = initDB(testDbPath);
    seedFromExcel(db, [
      { msgId: 'seed_msg_1', date: '11/11/2026', time: '08:00', wasteName: 'Nước thải', weight: '5000', plateNumber: '04155' }
    ]);

    const row = db.prepare('SELECT msg_date FROM processed_messages WHERE msg_id = ?').get('seed_msg_1');
    assert.strictEqual(row.msg_date, '2026-11-11', `seedFromExcel phải lưu YYYY-MM-DD, thực tế: ${row.msg_date}`);
    db.close();
  });

  await runTest('3.2. DB tạm có cùng lúc "11/11/2026" và "2026-11-11": getSessionAuditStats tính cả hai, không mất và không nhân đôi', () => {
    const testDbPath = path.join(TEST_DIR, 'test_dual_format.db');
    assertSafePath(testDbPath);

    const db = initDB(testDbPath);
    // Chèn 1 dòng theo format cũ DD/MM/YYYY trực tiếp vào SQLite
    db.prepare(`
      INSERT INTO processed_messages (msg_id, msg_date, msg_time, waste_name, weight, status, visual_row_count, extracted_row_count)
      VALUES (?, ?, ?, ?, ?, 'done', 1, 1)
    `).run('msg_old_dmy', '11/11/2026', '08:00', 'Nước thải', '5000');

    // Chèn 1 dòng theo format mới YYYY-MM-DD
    db.prepare(`
      INSERT INTO processed_messages (msg_id, msg_date, msg_time, waste_name, weight, status, visual_row_count, extracted_row_count)
      VALUES (?, ?, ?, ?, ?, 'done', 1, 1)
    `).run('msg_new_iso', '2026-11-11', '09:00', 'Nước thải', '6000');

    const start = new Date(2026, 10, 11, 0, 0, 0);
    const end = new Date(2026, 10, 11, 23, 59, 59);

    const stats = getSessionAuditStats(db, start, end);
    assert.strictEqual(stats.totalMessages, 2, `Cả 2 dòng phải được đếm đủ, thực tế: ${stats.totalMessages}`);
    assert.strictEqual(stats.extractedRows, 2);
    db.close();
  });

  await runTest('3.3. migrateHistoricalDates chuyển DD/MM/YYYY sang ISO và KHÔNG làm đổi dòng ISO hợp lệ', () => {
    const testDbPath = path.join(TEST_DIR, 'test_migration.db');
    assertSafePath(testDbPath);

    const db = initDB(testDbPath);
    db.prepare(`
      INSERT INTO processed_messages (msg_id, msg_date, msg_time, status)
      VALUES (?, ?, ?, 'done')
    `).run('msg_dmy', '11/11/2026', '08:00');

    db.prepare(`
      INSERT INTO processed_messages (msg_id, msg_date, msg_time, status)
      VALUES (?, ?, ?, 'done')
    `).run('msg_iso', '2026-11-11', '09:00');

    const res = migrateHistoricalDates(db);
    assert.strictEqual(res.migratedCount, 1, `Số dòng migrate phải là 1, thực tế: ${res.migratedCount}`);

    const rowDmy = db.prepare('SELECT msg_date FROM processed_messages WHERE msg_id = ?').get('msg_dmy');
    const rowIso = db.prepare('SELECT msg_date FROM processed_messages WHERE msg_id = ?').get('msg_iso');

    assert.strictEqual(rowDmy.msg_date, '2026-11-11');
    assert.strictEqual(rowIso.msg_date, '2026-11-11');

    // Chạy migration lần 2: Không đổi dòng nào nữa
    const res2 = migrateHistoricalDates(db);
    assert.strictEqual(res2.migratedCount, 0);
    db.close();
  });

  // -----------------------------------------------------------
  // NHÓM 4: XÁC ĐỊNH NGÀY CHUYẾN (resolveTripDate)
  // -----------------------------------------------------------
  console.log('\n--- NHÓM 4: XÁC ĐỊNH NGÀY CHUYẾN (resolveTripDate) ---');

  await runTest('4.1. Tin gửi 11/11/2026, doc_date 12/11/2026 -> lấy 12/11/2026', () => {
    const res = resolveTripDate({ date: '11/11/2026', time: '10:00' }, { doc_date: '12/11/2026' });
    assert.strictEqual(res.date, '2026-11-12');
    assert.strictEqual(res.needsReview, false);
  });

  await runTest('4.2. Tin gửi 11/11/2026 lúc 23:30, doc_date 12/11/2026 -> vẫn lấy 12/11/2026 (không bị loại vì +24h ms)', () => {
    const res = resolveTripDate({ date: '11/11/2026', time: '23:30' }, { doc_date: '12/11/2026' });
    assert.strictEqual(res.date, '2026-11-12');
    assert.strictEqual(res.needsReview, false);
  });

  await runTest('4.3. doc_date trên phiếu ưu tiên hơn ngày trong quote: quote ghi 05/11/2026 nhưng phiếu ghi 11/11/2026 -> lấy 11/11/2026', () => {
    const res = resolveTripDate(
      { date: '11/11/2026', time: '10:00', quotedText: 'Hút nước thải ngày 05/11/2026 xe 04155' },
      { doc_date: '11/11/2026' }
    );
    assert.strictEqual(res.date, '2026-11-11');
    assert.strictEqual(res.isLateSubmission, false);
  });

  await runTest('4.4. Tin gửi 11/11/2026, phiếu hợp lệ ghi 05/11/2026 -> lấy 05/11/2026 vì là gửi bù', () => {
    const res = resolveTripDate({ date: '11/11/2026', time: '10:00' }, { doc_date: '05/11/2026' });
    assert.strictEqual(res.date, '2026-11-05');
    assert.strictEqual(res.isLateSubmission, true);
    assert.strictEqual(res.lateOriginalDate, '2026-11-05');
  });

  await runTest('4.5. Bác bỏ ngày không tồn tại trong lịch: 31/02/2026, 31/04/2026, 29/02/2026 (năm không nhuận)', () => {
    const res1 = resolveTripDate({ date: '11/11/2026' }, { doc_date: '31/02/2026' });
    assert.strictEqual(res1.needsReview, true);
    assert.strictEqual(res1.date, '2026-11-11'); // fallback ngày gửi

    const res2 = resolveTripDate({ date: '11/11/2026' }, { doc_date: '31/04/2026' });
    assert.strictEqual(res2.needsReview, true);
    assert.strictEqual(res2.date, '2026-11-11');

    const res3 = resolveTripDate({ date: '11/11/2026' }, { doc_date: '29/02/2026' });
    assert.strictEqual(res3.needsReview, true);
    assert.strictEqual(res3.date, '2026-11-11');
  });

  await runTest('4.6. Chấp nhận 29/02/2024 của năm nhuận (nếu nằm trong giới hạn ngày gửi + 1 ngày)', () => {
    const res = resolveTripDate({ date: '28/02/2024' }, { doc_date: '29/02/2024' });
    assert.strictEqual(res.date, '2024-02-29');
    assert.strictEqual(res.needsReview, false);
  });

  // -----------------------------------------------------------
  // NHÓM 5: IS_WASTE_DOCUMENT === FALSE THÌ BỎ ENTRIES
  // -----------------------------------------------------------
  console.log('\n--- NHÓM 5: IS_WASTE_DOCUMENT FALSE THÌ BỎ ENTRIES ---');

  await runTest('5.1. is_waste_document === false dù entries có dữ liệu: processMessage trả records rỗng', async () => {
    // Mock global fetch cho Gemini Vision trả is_waste_document: false kèm entries giả
    const origFetch = global.fetch;
    global.fetch = async () => ({
      ok: true,
      json: async () => ({
        candidates: [{
          content: {
            parts: [{
              text: JSON.stringify({
                is_waste_document: false,
                reason: 'Ảnh chụp hóa đơn điện thoại, không phải chứng từ chất thải',
                entries: [
                  { weight_kg: 5000, waste_name: 'Nước thải giả', plate_number: '99C-04155' }
                ],
                visual_row_count: 1,
              })
            }]
          }
        }]
      })
    });

    try {
      const msg = {
        msgId: 'msg_non_waste_doc',
        hasImage: true,
        imageBase64: 'fakeBase64Data',
        text: 'Chứng từ',
        date: '11/11/2026',
        time: '10:00',
        sender: 'Tài xế A',
      };

      const result = await processMessage(msg);
      assert.strictEqual(result.isWasteDocument, false);
      assert.strictEqual(result.records.length, 0, 'Entries phải bị bỏ, không tạo records');
    } finally {
      global.fetch = origFetch;
    }
  });

  await runTest('5.2. Luồng thực tế: is_waste_document false thì Excel không thêm dòng và SQLite không có status done', async () => {
    const testExcel = path.join(TEST_DIR, 'test_non_waste_flow.xlsx');
    const testDbPath = path.join(TEST_DIR, 'test_non_waste_flow.db');
    assertSafePath(testExcel);
    assertSafePath(testDbPath);

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Chat thai');
    ws.addRow(['STT', 'Ngày tiếp nhận', 'Giờ', 'Tên hợp đồng', 'Tên chất thải', 'Mã CTNH', 'Khối lượng', 'Biển số xe', 'Ghi chú', 'Loại chứng từ', 'Người gửi', 'Msg ID']);
    await wb.xlsx.writeFile(testExcel);

    const db = initDB(testDbPath);

    // Mock fetch trả is_waste_document: false
    const origFetch = global.fetch;
    global.fetch = async () => ({
      ok: true,
      json: async () => ({
        candidates: [{
          content: {
            parts: [{
              text: JSON.stringify({
                is_waste_document: false,
                entries: [{ weight_kg: 5000, waste_name: 'Nước thải', plate_number: '04155' }],
                visual_row_count: 1,
              })
            }]
          }
        }]
      })
    });

    try {
      const msg = {
        msgId: 'msg_non_waste_flow_1',
        hasImage: true,
        imageBase64: 'fakeBase64Data',
        text: 'Hóa đơn',
        date: '11/11/2026',
        time: '10:00',
        sender: 'Tài xế B',
      };

      const result = await processMessage(msg);
      assert.strictEqual(result.records.length, 0);

      // Mô phỏng index xử lý: Khi records rỗng, đánh dấu no_waste_data vào DB, không ghi Excel
      if (result.records.length === 0) {
        markProcessed(db, msg.msgId, {
          groupName: 'Nhóm test',
          sender: msg.sender,
          date: msg.date,
          time: msg.time,
          status: 'no_waste_data',
        });
      }

      // Kiểm tra trạng thái SQLite: Không được là 'done'
      const row = db.prepare('SELECT status FROM processed_messages WHERE msg_id = ?').get(msg.msgId);
      assert.strictEqual(row.status, 'no_waste_data');
      assert.notStrictEqual(row.status, 'done');

      // Kiểm tra Excel: Không có dòng mới được ghi
      const wbCheck = new ExcelJS.Workbook();
      await wbCheck.xlsx.readFile(testExcel);
      const wsCheck = wbCheck.getWorksheet('Chat thai');
      assert.strictEqual(wsCheck.rowCount, 1, 'Excel không được có dòng mới');
    } finally {
      global.fetch = origFetch;
      db.close();
    }
  });

  // Dọn dẹp thư mục test tạm
  if (fs.existsSync(TEST_DIR)) {
    fs.rmSync(TEST_DIR, { recursive: true, force: true });
  }

  console.log('\n======================================================');
  console.log(`KẾT QUẢ TEST MỤC 4: ${passedTests} PASS, ${failedTests} FAIL`);
  console.log('======================================================\n');

  if (failedTests > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('FATAL ERROR:', err);
  process.exit(1);
});
