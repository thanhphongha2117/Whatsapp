// tests/muc5.test.js
// Bộ kiểm thử toàn diện Mục 5: Câu hỏi tự nhiên và báo cáo ca

import assert from 'assert';
import path from 'path';
import fs from 'fs';
import ExcelJS from 'exceljs';
import Database from 'better-sqlite3';

import {
  parseRelativeDate,
  parseWeightFilter,
  parseQueryText,
  isAnalyticalQuery,
  executeRegexQuery,
  executeQuery,
} from '../src/query.js';
import {
  calculateShiftReport,
  formatShiftReport,
} from '../src/reporter.js';
import {
  initDB,
  markProcessed,
  getRevokedMessagesInShift,
  getSessionAuditStats,
} from '../src/database.js';

const TEST_DIR = path.resolve('tests/temp_muc5');
const PROD_DB_PATH = path.resolve('data/messages.db');
const PROD_EXCEL_PATH = path.resolve('data/nhatky_chattay.xlsx');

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
  console.log('BẮT ĐẦU CHẠY KIỂM THỬ MỤC 5 — CÂU HỎI TỰ NHIÊN VÀ BÁO CÁO CA');
  console.log('======================================================\n');

  if (fs.existsSync(TEST_DIR)) {
    fs.rmSync(TEST_DIR, { recursive: true, force: true });
  }
  fs.mkdirSync(TEST_DIR, { recursive: true });

  // -----------------------------------------------------------
  // NHÓM 1: isAnalyticalQuery KHÔNG CHUYỂN CÂU TÍNH TOÁN SANG GEMINI
  // -----------------------------------------------------------
  console.log('--- NHÓM 1: PHÂN LOẠI CÂU HỎI (isAnalyticalQuery) ---');

  await runTest('1.1. "Tổng 7 ngày gần nhất" không chuyển sang Gemini (isAnalyticalQuery = false)', () => {
    assert.strictEqual(isAnalyticalQuery('Tổng 7 ngày gần nhất'), false);
    assert.strictEqual(isAnalyticalQuery('tổng lượng 7 ngày gần nhất'), false);
  });

  await runTest('1.2. "gần nhất" thuần túy không làm câu thành analytical query', () => {
    assert.strictEqual(isAnalyticalQuery('7 ngày gần nhất'), false);
    assert.strictEqual(isAnalyticalQuery('chuyến gần nhất'), false);
    assert.strictEqual(isAnalyticalQuery('xe về gần nhất'), false);
  });

  await runTest('1.3. Câu phân tích mở thực sự (tại sao, so sánh, nhiều nhất) được nhận diện đúng là analytical query', () => {
    assert.strictEqual(isAnalyticalQuery('Tại sao lượng nước thải hôm nay tăng đột biến?'), true);
    assert.strictEqual(isAnalyticalQuery('So sánh lượng nước thải tuần này với tuần trước'), true);
    assert.strictEqual(isAnalyticalQuery('Xe nào chở nhiều nhất trong tháng qua?'), true);
  });

  // -----------------------------------------------------------
  // NHÓM 2: NHẬN DIỆN KHOẢNG KHỐI LƯỢNG (weightFilter)
  // -----------------------------------------------------------
  console.log('\n--- NHÓM 2: BỘ LỌC KHỐI LƯỢNG (weightFilter) ---');

  await runTest('2.1. weightFilter nhận diện đúng "từ 3000 đến 5000"', () => {
    const wf = parseWeightFilter('xe từ 3000 đến 5000 kg');
    assert.ok(wf);
    assert.strictEqual(wf.min, 3000);
    assert.strictEqual(wf.max, 5000);
    assert.strictEqual(wf.type, 'range');
  });

  await runTest('2.2. weightFilter nhận diện đúng "3000-5000"', () => {
    const wf = parseWeightFilter('xe 3000-5000');
    assert.ok(wf);
    assert.strictEqual(wf.min, 3000);
    assert.strictEqual(wf.max, 5000);
  });

  await runTest('2.3. weightFilter nhận diện đúng "> 3000" và "trên 3000"', () => {
    const wf1 = parseWeightFilter('xe > 3000 kg');
    assert.ok(wf1);
    assert.strictEqual(wf1.min, 3000);
    assert.strictEqual(wf1.max, Infinity);

    const wf2 = parseWeightFilter('lượng nước trên 3000');
    assert.ok(wf2);
    assert.strictEqual(wf2.min, 3000);
    assert.strictEqual(wf2.max, Infinity);
  });

  await runTest('2.4. weightFilter nhận diện đúng "< 5000" và "dưới 5000"', () => {
    const wf1 = parseWeightFilter('chuyến < 5000 kg');
    assert.ok(wf1);
    assert.strictEqual(wf1.min, 0);
    assert.strictEqual(wf1.max, 5000);

    const wf2 = parseWeightFilter('chuyến dưới 5000');
    assert.ok(wf2);
    assert.strictEqual(wf2.min, 0);
    assert.strictEqual(wf2.max, 5000);
  });

  // -----------------------------------------------------------
  // NHÓM 3: NGÀY TƯƠNG ĐỐI & THAM CHIẾU GIẢ LẬP (parseRelativeDate)
  // -----------------------------------------------------------
  console.log('\n--- NHÓM 3: NGÀY TƯƠNG ĐỐI (parseRelativeDate) ---');

  // Giả lập thời điểm tham chiếu: Thứ Tư, ngày 11/11/2026 lúc 10:00:00
  const mockNow = new Date(2026, 10, 11, 10, 0, 0);

  await runTest('3.1. parseRelativeDate hiểu "hôm kia" (9/11/2026)', () => {
    const res = parseRelativeDate('hôm kia', mockNow);
    assert.ok(res);
    assert.strictEqual(res.startDate.getDate(), 9);
    assert.strictEqual(res.startDate.getMonth(), 10);
    assert.strictEqual(res.startDate.getFullYear(), 2026);
    assert.strictEqual(res.isRange, false);
  });

  await runTest('3.2. parseRelativeDate hiểu "hôm qua" (10/11/2026)', () => {
    const res = parseRelativeDate('hôm qua', mockNow);
    assert.ok(res);
    assert.strictEqual(res.startDate.getDate(), 10);
    assert.strictEqual(res.startDate.getMonth(), 10);
    assert.strictEqual(res.isRange, false);
  });

  await runTest('3.3. parseRelativeDate hiểu "hôm nay" (11/11/2026)', () => {
    const res = parseRelativeDate('hôm nay', mockNow);
    assert.ok(res);
    assert.strictEqual(res.startDate.getDate(), 11);
    assert.strictEqual(res.startDate.getMonth(), 10);
    assert.strictEqual(res.isRange, false);
  });

  await runTest('3.4. parseRelativeDate hiểu "tuần này" (Thứ 2 09/11 đến Chủ Nhật 15/11)', () => {
    const res = parseRelativeDate('tuần này', mockNow);
    assert.ok(res);
    assert.strictEqual(res.startDate.getDate(), 9);
    assert.strictEqual(res.endDate.getDate(), 15);
    assert.strictEqual(res.isRange, true);
  });

  await runTest('3.5. parseRelativeDate hiểu "tuần trước" (Thứ 2 02/11 đến Chủ Nhật 08/11)', () => {
    const res = parseRelativeDate('tuần trước', mockNow);
    assert.ok(res);
    assert.strictEqual(res.startDate.getDate(), 2);
    assert.strictEqual(res.endDate.getDate(), 8);
    assert.strictEqual(res.isRange, true);
  });

  await runTest('3.6. parseRelativeDate hiểu "tháng này" (01/11 đến 30/11)', () => {
    const res = parseRelativeDate('tháng này', mockNow);
    assert.ok(res);
    assert.strictEqual(res.startDate.getDate(), 1);
    assert.strictEqual(res.startDate.getMonth(), 10);
    assert.strictEqual(res.endDate.getDate(), 30);
    assert.strictEqual(res.endDate.getMonth(), 10);
    assert.strictEqual(res.isRange, true);
  });

  await runTest('3.7. parseRelativeDate hiểu "tháng trước" (01/10 đến 31/10)', () => {
    const res = parseRelativeDate('tháng trước', mockNow);
    assert.ok(res);
    assert.strictEqual(res.startDate.getDate(), 1);
    assert.strictEqual(res.startDate.getMonth(), 9); // Tháng 10 (0-based: 9)
    assert.strictEqual(res.endDate.getDate(), 31);
    assert.strictEqual(res.endDate.getMonth(), 9);
    assert.strictEqual(res.isRange, true);
  });

  await runTest('3.8. parseRelativeDate hiểu "đầu tuần" (Thứ 2 đến Thứ 4)', () => {
    const res = parseRelativeDate('đầu tuần', mockNow);
    assert.ok(res);
    assert.strictEqual(res.startDate.getDate(), 9); // Thứ 2
    assert.strictEqual(res.endDate.getDate(), 11);  // Thứ 4
  });

  await runTest('3.9. parseRelativeDate hiểu "cuối tuần" (Thứ 7 đến Chủ Nhật)', () => {
    const res = parseRelativeDate('cuối tuần', mockNow);
    assert.ok(res);
    assert.strictEqual(res.startDate.getDate(), 14); // Thứ 7
    assert.strictEqual(res.endDate.getDate(), 15);  // Chủ Nhật
  });

  await runTest('3.10. parseRelativeDate hiểu "3 ngày trước" và "cách đây 3 ngày" (08/11/2026)', () => {
    const res1 = parseRelativeDate('3 ngày trước', mockNow);
    assert.ok(res1);
    assert.strictEqual(res1.startDate.getDate(), 8);

    const res2 = parseRelativeDate('cách đây 3 ngày', mockNow);
    assert.ok(res2);
    assert.strictEqual(res2.startDate.getDate(), 8);
  });

  await runTest('3.11. "7 ngày gần nhất" ra đúng số ngày rangeDays = 7, không ra NaN', () => {
    const res = parseRelativeDate('7 ngày gần nhất', mockNow);
    assert.ok(res);
    assert.strictEqual(res.rangeDays, 7);
    assert.strictEqual(isNaN(res.rangeDays), false);
    assert.strictEqual(res.isRange, true);
  });

  // -----------------------------------------------------------
  // NHÓM 4: CA SÁNG VỚI THỜI ĐIỂM GIẢ LẬP 09:00 NGÀY 11/11/2026
  // -----------------------------------------------------------
  console.log('\n--- NHÓM 4: CA SÁNG VỚI THỜI ĐIỂM GIẢ LẬP ---');

  const shiftMockNow = new Date(2026, 10, 11, 9, 0, 0);

  await runTest('4.1. parseQueryText("ca sáng") tại 09:00 ngày 11/11/2026: lấy từ 08:00 ngày 10/11 đến 08:00:59 ngày 11/11', () => {
    const q = parseQueryText('ca sáng', shiftMockNow);
    assert.strictEqual(q.startDate.getFullYear(), 2026);
    assert.strictEqual(q.startDate.getMonth(), 10);
    assert.strictEqual(q.startDate.getDate(), 10);
    assert.strictEqual(q.startDate.getHours(), 8);
    assert.strictEqual(q.startDate.getMinutes(), 0);

    assert.strictEqual(q.endDate.getFullYear(), 2026);
    assert.strictEqual(q.endDate.getMonth(), 10);
    assert.strictEqual(q.endDate.getDate(), 11);
    assert.strictEqual(q.endDate.getHours(), 8);
    assert.strictEqual(q.endDate.getMinutes(), 0);
  });

  await runTest('4.2. calculateShiftReport với customNow = 09:00 ngày 11/11/2026: shiftStart = 10/11 08:00, shiftEnd = 11/11 08:00', async () => {
    const testExcel = path.join(TEST_DIR, 'test_shift_calc.xlsx');
    assertSafePath(testExcel);

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('DuLieu');
    ws.addRow(['STT', 'Ngày tiếp nhận', 'Giờ', 'Tên hợp đồng', 'Tên chất thải', 'Mã CTNH', 'Khối lượng', 'Biển số xe', 'Ghi chú', 'Loại chứng từ', 'Người gửi', 'Msg ID']);
    // Dòng 1: Thuộc ca sáng (10/11 lúc 14:00) -> nằm trong khoảng
    ws.addRow([1, '10/11/2026', '14:00', 'Cty A', 'Nước thải', '', 5000, '04155', '', '', '', 'msg_in_shift']);
    // Dòng 2: Ngoài ca sáng (11/11 lúc 08:30) -> ngoài khoảng
    ws.addRow([2, '11/11/2026', '08:30', 'Cty B', 'Nước thải', '', 4000, '09755', '', '', '', 'msg_out_shift']);
    await wb.xlsx.writeFile(testExcel);

    const rep = await calculateShiftReport(testExcel, shiftMockNow);
    assert.strictEqual(rep.shiftName, 'Ca sáng');
    assert.strictEqual(rep.shiftTrips, 1);
    assert.strictEqual(rep.shiftTotal, 5000);
  });

  // -----------------------------------------------------------
  // NHÓM 5: BÁO CÁO CA & CÂU "ĐÃ RÀ SOÁT ĐỦ"
  // -----------------------------------------------------------
  console.log('\n--- NHÓM 5: ĐIỀU KIỆN "ĐÃ RÀ SOÁT ĐỦ" VÀ CẢNH BÁO KHOẢNG TRỐNG ---');

  const baseShiftData = {
    shiftName: 'Ca sáng',
    periodText: 'từ 8h sáng hôm qua đến 8h sáng nay',
    shiftTotal: 5000,
    shiftTrips: 1,
    shiftSepticTotal: 0,
    shiftSepticTrips: 0,
    shiftOtherTotal: 5000,
    shiftOtherTrips: 1,
    sevenDayTotal: 35000,
    sevenDayTrips: 7,
    thirtyDayTotal: 150000,
    thirtyDayTrips: 30,
    shiftEntries: [
      { rowDateTime: new Date(2026, 10, 10, 14, 0), time: '14:00', source: 'Cty A', wasteName: 'Nước thải', waterWeight: 5000, plateNumber: '04155' }
    ]
  };

  await runTest('5.1. downloadedImages = 0, detectedImages = 3, failedImages là mảng có lỗi: KHÔNG chứa "Đã rà soát đủ"', () => {
    const shiftData = {
      ...baseShiftData,
      audit: {
        totalMessages: 3,
        detectedImages: 3,
        downloadedImages: 0,
        extractedRows: 0,
        failedImages: ['img_err_1', 'img_err_2', 'img_err_3'],
        isScraperComplete: true,
      }
    };
    const reportText = formatShiftReport(shiftData);
    assert.strictEqual(reportText.includes('Đã rà soát đủ'), false, 'Không được chứa "Đã rà soát đủ" khi thiếu ảnh');
  });

  await runTest('5.2. isBalanced = true nhưng failedImages = null: KHÔNG chứa "Đã rà soát đủ"', () => {
    const shiftData = {
      ...baseShiftData,
      audit: {
        totalMessages: 3,
        detectedImages: 3,
        downloadedImages: 3,
        isBalanced: true,
        failedImages: null, // Thiếu mảng failedImages hợp lệ
        isScraperComplete: true,
      }
    };
    const reportText = formatShiftReport(shiftData);
    assert.strictEqual(reportText.includes('Đã rà soát đủ'), false, 'Không được chứa "Đã rà soát đủ" khi failedImages là null');
  });

  await runTest('5.3. isBalanced = true, failedImages = [] nhưng thiếu cờ scraper hoàn tất: KHÔNG chứa "Đã rà soát đủ"', () => {
    const shiftData = {
      ...baseShiftData,
      audit: {
        totalMessages: 3,
        detectedImages: 3,
        downloadedImages: 3,
        isBalanced: true,
        failedImages: [],
        isScraperComplete: false, // Scraper chưa hoàn tất
      }
    };
    const reportText = formatShiftReport(shiftData);
    assert.strictEqual(reportText.includes('Đã rà soát đủ'), false, 'Không được chứa "Đã rà soát đủ" khi scraper chưa hoàn tất');
  });

  await runTest('5.4. Đầy đủ điều kiện (downloadedImages = detectedImages, failedImages rỗng, scraper hoàn tất): CÓ chứa "Đã rà soát đủ"', () => {
    const shiftData = {
      ...baseShiftData,
      audit: {
        totalMessages: 3,
        detectedImages: 3,
        downloadedImages: 3,
        extractedRows: 3,
        failedImages: [],
        isScraperComplete: true,
      }
    };
    const reportText = formatShiftReport(shiftData);
    assert.strictEqual(reportText.includes('Đã rà soát đủ'), true, 'Phải chứa "Đã rà soát đủ" khi đáp ứng đủ tiêu chí');
  });

  await runTest('5.5. Hai dòng trong sheet sắp ngược thời gian (10:00 và 08:00, cách nhau 2h < 3.5h): KHÔNG có cảnh báo khoảng trống', () => {
    const shiftData = {
      ...baseShiftData,
      shiftEntries: [
        // Sắp ngược: Dòng 10:00 đứng trước, dòng 08:00 đứng sau
        { rowDateTime: new Date(2026, 10, 11, 10, 0), time: '10:00', source: 'Cty B', wasteName: 'Nước thải', waterWeight: 4000, plateNumber: '09755' },
        { rowDateTime: new Date(2026, 10, 11, 8, 0), time: '08:00', source: 'Cty A', wasteName: 'Nước thải', waterWeight: 5000, plateNumber: '04155' },
      ]
    };
    const reportText = formatShiftReport(shiftData);
    assert.strictEqual(reportText.includes('Cảnh báo khoảng trống'), false, 'Không được cảnh báo sai khi khoảng cách chỉ 2 tiếng');
  });

  await runTest('5.6. Hai dòng cách nhau trên 3.5 giờ (08:00 và 12:00, cách nhau 4h): CÓ cảnh báo khoảng trống', () => {
    const shiftData = {
      ...baseShiftData,
      shiftEntries: [
        { rowDateTime: new Date(2026, 10, 11, 8, 0), time: '08:00', source: 'Cty A', wasteName: 'Nước thải', waterWeight: 5000, plateNumber: '04155' },
        { rowDateTime: new Date(2026, 10, 11, 12, 0), time: '12:00', source: 'Cty B', wasteName: 'Nước thải', waterWeight: 4000, plateNumber: '09755' },
      ]
    };
    const reportText = formatShiftReport(shiftData);
    assert.strictEqual(reportText.includes('Cảnh báo khoảng trống'), true, 'Phải có cảnh báo khoảng trống khi cách nhau 4 tiếng');
  });

  // -----------------------------------------------------------
  // NHÓM 6: BÁO CÁO NHIỀU NHÓM (KHÔNG ĐẾM TIN THU HỒI CỦA NHÓM KHÁC)
  // -----------------------------------------------------------
  console.log('\n--- NHÓM 6: BÁO CÁO NHIỀU NHÓM (GROUP_NAME ISOLATION) ---');

  await runTest('6.1. getRevokedMessagesInShift lọc theo group_name: Báo cáo Nhóm A không đếm tin thu hồi của Nhóm B', () => {
    const testDbPath = path.join(TEST_DIR, 'test_group_isolation.db');
    assertSafePath(testDbPath);

    const db = initDB(testDbPath);

    // Chèn 1 tin thu hồi của Nhóm A
    db.prepare(`
      INSERT INTO processed_messages (msg_id, group_name, msg_date, msg_time, waste_name, weight, status)
      VALUES (?, ?, ?, ?, ?, ?, 'revoked')
    `).run('rev_group_A', 'Nhóm A', '2026-11-11', '08:00', 'Nước thải', 'TH 5000');

    // Chèn 2 tin thu hồi của Nhóm B
    db.prepare(`
      INSERT INTO processed_messages (msg_id, group_name, msg_date, msg_time, waste_name, weight, status)
      VALUES (?, ?, ?, ?, ?, ?, 'revoked')
    `).run('rev_group_B_1', 'Nhóm B', '2026-11-11', '08:30', 'Nước thải', 'TH 4000');
    db.prepare(`
      INSERT INTO processed_messages (msg_id, group_name, msg_date, msg_time, waste_name, weight, status)
      VALUES (?, ?, ?, ?, ?, ?, 'revoked')
    `).run('rev_group_B_2', 'Nhóm B', '2026-11-11', '09:00', 'Nước thải', 'TH 6000');

    const start = new Date(2026, 10, 11, 0, 0, 0);
    const end = new Date(2026, 10, 11, 23, 59, 59);

    const revokedA = getRevokedMessagesInShift(db, start, end, 'Nhóm A');
    assert.strictEqual(revokedA.length, 1, `Nhóm A chỉ có đúng 1 tin thu hồi, thực tế: ${revokedA.length}`);
    assert.strictEqual(revokedA[0].msg_id, 'rev_group_A');

    const revokedB = getRevokedMessagesInShift(db, start, end, 'Nhóm B');
    assert.strictEqual(revokedB.length, 2, `Nhóm B có đúng 2 tin thu hồi, thực tế: ${revokedB.length}`);

    db.close();
  });

  // Dọn dẹp thư mục test tạm
  if (fs.existsSync(TEST_DIR)) {
    fs.rmSync(TEST_DIR, { recursive: true, force: true });
  }

  console.log('\n======================================================');
  console.log(`KẾT QUẢ TEST MỤC 5: ${passedTests} PASS, ${failedTests} FAIL`);
  console.log('======================================================\n');

  if (failedTests > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('FATAL ERROR:', err);
  process.exit(1);
});
