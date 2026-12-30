// tests/muc3.test.js
// Bộ kiểm thử chuyên biệt cho MỤC 3:
// Ghép nhầm ảnh và kết thúc quét khi chưa đủ lịch sử

import fs from 'fs';
import path from 'path';
import ExcelJS from 'exceljs';
import { fileURLToPath } from 'url';
import {
  parseMessageDateTime,
  pairMessages,
  generateMessageId,
  detectAmbiguityAndCollisions,
  assessMessagesQuality,
  saveImageToDisk,
  isLikelyFalseImageIcon,
} from '../src/scraper.js';
import { main as runPipelineMain } from '../index.js';
import { initDB, close as closeDB } from '../src/database.js';
import { getWorkingWorksheet } from '../src/excel.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const TEST_BASE_DIR = path.resolve(__dirname, 'temp_muc3');
const PROD_EXCEL_PATH = path.resolve(__dirname, '../data/NhatKy_ChatThai_2026.xlsx');
const PROD_DB_PATH = path.resolve(__dirname, '../data/processed_messages.db');

function assertSafeTestPath(filePath) {
  const resolved = path.resolve(filePath);
  if (resolved === PROD_EXCEL_PATH || resolved === PROD_DB_PATH) {
    throw new Error(`[CRITICAL SECURITY] Test phát hiện đường dẫn PRODUCTION: ${resolved}. Dừng ngay!`);
  }
  if (!resolved.startsWith(TEST_BASE_DIR)) {
    throw new Error(`[CRITICAL SECURITY] Đường dẫn ${resolved} nằm ngoài thư mục test: ${TEST_BASE_DIR}`);
  }
}

function cleanTestDir() {
  if (fs.existsSync(TEST_BASE_DIR)) {
    fs.rmSync(TEST_BASE_DIR, { recursive: true, force: true });
  }
  fs.mkdirSync(TEST_BASE_DIR, { recursive: true });
}

let passCount = 0;
let failCount = 0;

function report(name, condition, extra = '') {
  if (condition) {
    console.log(`  ✅ PASS: ${name}`);
    passCount++;
  } else {
    console.log(`  ❌ FAIL: ${name} - ${extra}`);
    failCount++;
  }
}

// Tạo chuỗi Base64 JPEG giả lập hợp lệ (> 1000 bytes và có magic bytes FF D8 FF)
function createValidFakeImageBase64() {
  const buf = Buffer.alloc(2048, 0xaa);
  buf[0] = 0xff;
  buf[1] = 0xd8;
  buf[2] = 0xff;
  return buf.toString('base64');
}

async function runMuc3Tests() {
  console.log('\n============================================================');
  console.log('🧪 BẮT ĐẦU CHẠY KIỂM THỬ MỤC 3');
  console.log(`📂 Thư mục test tạm: ${TEST_BASE_DIR}`);
  console.log('============================================================\n');

  cleanTestDir();

  const originalFetch = globalThis.fetch;

  // ------------------------------------------------------------
  // TEST 1: Ảnh và text cùng người cách 2 giờ -> KHÔNG GHÉP, không đánh isPairedWithImage
  // ------------------------------------------------------------
  console.log('[TEST 1] Ảnh và text cùng người cách 2 giờ:');
  try {
    const messages1 = [
      {
        msgId: 'msg_img_1',
        sender: 'Lái xe A',
        date: '2026-11-11',
        time: '08:00',
        hasImage: true,
        text: '',
      },
      {
        msgId: 'msg_text_1',
        sender: 'Lái xe A',
        date: '2026-11-11',
        time: '10:00', // Cách 2 giờ
        hasImage: false,
        text: 'xe 04155 hút 5000',
      },
    ];

    pairMessages(messages1);

    report('Ảnh không bị gán text từ tin cách 2 giờ', messages1[0].text === '');
    report('Tin text cách 2 giờ KHÔNG bị đánh isPairedWithImage', !messages1[1].isPairedWithImage);
  } catch (err) {
    report('Kiểm tra ảnh và text cách 2 giờ', false, err.message);
  }

  // ------------------------------------------------------------
  // TEST 2: Ảnh người A, text kề của người B -> KHÔNG GHÉP
  // ------------------------------------------------------------
  console.log('\n[TEST 2] Ảnh người A, text kề của người B:');
  try {
    const messages2 = [
      {
        msgId: 'msg_img_2',
        sender: 'Lái xe A',
        date: '2026-11-11',
        time: '08:00',
        hasImage: true,
        text: '',
      },
      {
        msgId: 'msg_text_2',
        sender: 'Lái xe B', // Người khác!
        date: '2026-11-11',
        time: '08:01', // Cách 1 phút nhưng KHÁC người gửi
        hasImage: false,
        text: 'xe 04155 chở về cty',
      },
    ];

    pairMessages(messages2);

    report('Ảnh của người A không bị ghép text của người B', messages2[0].text === '');
    report('Tin text của người B không bị đánh isPairedWithImage', !messages2[1].isPairedWithImage);
  } catch (err) {
    report('Kiểm tra ảnh người A và text người B', false, err.message);
  }

  // ------------------------------------------------------------
  // TEST 3: Ảnh và text cùng người cách 2 phút, text có "xe 04155" -> ĐƯỢC GHÉP
  // ------------------------------------------------------------
  console.log('\n[TEST 3] Ảnh và text cùng người cách 2 phút, text có "xe 04155":');
  try {
    const messages3 = [
      {
        msgId: 'msg_img_3',
        sender: 'Lái xe A',
        date: '2026-11-11',
        time: '08:00',
        hasImage: true,
        text: '',
      },
      {
        msgId: 'msg_text_3',
        sender: 'Lái xe A', // CÙNG người gửi
        date: '2026-11-11',
        time: '08:02', // Cách 2 phút
        hasImage: false,
        text: 'xe 04155 chở về cty',
      },
    ];

    pairMessages(messages3);

    report('Ảnh được tự động ghép nội dung từ tin text đi kèm', messages3[0].text === 'xe 04155 chở về cty');
    report('Tin text đã ghép được đánh dấu isPairedWithImage = true', messages3[1].isPairedWithImage === true);
  } catch (err) {
    report('Kiểm tra ảnh và text cùng người trong 5 phút', false, err.message);
  }

  // ------------------------------------------------------------
  // TEST 4: Hai tin cùng người, cùng thời điểm hiển thị, cùng độ dài nhưng khác nội dung -> msgId KHÁC NHAU
  // ------------------------------------------------------------
  console.log('\n[TEST 4] Hai tin cùng người, cùng thời điểm, cùng độ dài nhưng khác nội dung:');
  try {
    const idA = generateMessageId({
      sender: 'Lái xe A',
      date: '2026-11-11',
      time: '08:00',
      text: 'xe 04155 5000kg', // độ dài 15
    });

    const idB = generateMessageId({
      sender: 'Lái xe A',
      date: '2026-11-11',
      time: '08:00',
      text: 'xe 09755 4500kg', // cùng độ dài 15, khác nội dung!
    });

    report('Hai tin khác nội dung không được dùng chung msgId (không hash bằng độ dài)', idA !== idB);
  } catch (err) {
    report('Kiểm tra định danh tin cùng độ dài', false, err.message);
  }

  // ------------------------------------------------------------
  // TEST 5: Hai bubble khác nhau, không có data-id, trùng sender, date, time và trùng nguyên văn -> Incomplete, Excel không ghi, SQLite no done
  // ------------------------------------------------------------
  console.log('\n[TEST 5] Hai bubble không có data-id trùng toàn bộ (Ambiguous Identity / Collision):');
  const dbPath5 = path.join(TEST_BASE_DIR, 'test5.db');
  const excelPath5 = path.join(TEST_BASE_DIR, 'test5.xlsx');
  assertSafeTestPath(dbPath5);
  assertSafeTestPath(excelPath5);

  try {
    const rawBubbles = [
      {
        dataId: null,
        sender: 'Driver 1',
        date: '2026-11-11',
        time: '08:00',
        text: 'xe 04155 chở 5000',
        hasImage: false,
      },
      {
        dataId: null, // Bubble thứ hai riêng biệt trên màn hình nhưng giống hệt bubble 1
        sender: 'Driver 1',
        date: '2026-11-11',
        time: '08:00',
        text: 'xe 04155 chở 5000',
        hasImage: false,
      },
    ];

    const amb = detectAmbiguityAndCollisions(rawBubbles);
    report('detectAmbiguityAndCollisions nhận diện ambiguous identity', amb.hasAmbiguousIdentity === true);

    const q = assessMessagesQuality(rawBubbles, {
      tStart: new Date('2026-11-10T00:00:00'),
    });
    report('Quality đánh dấu incomplete = true khi có ambiguous identity', q.incomplete === true);

    // Chuẩn bị msgId cho pipeline
    const msgsForPipe5 = rawBubbles.map((b, idx) => ({
      ...b,
      msgId: `msg_bubble_${idx}`,
      timestamp: parseMessageDateTime(b.date, b.time),
    }));
    msgsForPipe5.quality = q;

    // Mock Gemini API
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [{
          content: {
            parts: [{
              text: JSON.stringify({
                is_waste_document: true,
                visual_row_count: 1,
                entries: [{
                  waste_name: 'Nước thải công nghiệp',
                  source: 'Công ty Test',
                  weight_kg: '5000',
                  plate_number: '04155',
                  doc_type: 'Tin nhắn',
                }],
              }),
            }],
          },
        }],
      }),
    });

    await runPipelineMain({
      dbPath: dbPath5,
      excelPath: excelPath5,
      messages: msgsForPipe5,
      skipBrowser: true,
      dryRun: false,
    });

    const excelExists = fs.existsSync(excelPath5);
    report('Excel không được ghi khi quality.incomplete = true', !excelExists);

    const db5 = initDB(dbPath5);
    const doneRows = db5.prepare('SELECT * FROM processed_messages WHERE status = ?').all('done');
    report('SQLite không có bản ghi nào ở trạng thái done', doneRows.length === 0);
    closeDB(db5);
  } catch (err) {
    report('Kiểm tra ambiguous identity', false, err.message);
  }

  // ------------------------------------------------------------
  // TEST 6: Hai node DOM cùng một data-id KHÔNG bị coi là collision
  // ------------------------------------------------------------
  console.log('\n[TEST 6] Hai node DOM cùng một data-id (DOM Duplicate):');
  try {
    const duplicateDomNodes = [
      {
        dataId: 'true_84988123456_3EB0ABCDEF123456',
        sender: 'Driver 1',
        date: '2026-11-11',
        time: '08:00',
        text: 'xe 04155 chở 5000',
      },
      {
        dataId: 'true_84988123456_3EB0ABCDEF123456', // Cùng data-id do DOM render lặp khi scroll
        sender: 'Driver 1',
        date: '2026-11-11',
        time: '08:00',
        text: 'xe 04155 chở 5000',
      },
    ];

    const amb6 = detectAmbiguityAndCollisions(duplicateDomNodes);
    report('Cùng data-id lặp lại không bị coi là collision', amb6.hasCollision === false && amb6.hasAmbiguousIdentity === false);
  } catch (err) {
    report('Kiểm tra duplicate data-id', false, err.message);
  }

  // ------------------------------------------------------------
  // TEST 7: Timestamp cũ nhất đứng yên 6 lần khi chưa tới T_start -> Incomplete = true, Excel không ghi, no done
  // ------------------------------------------------------------
  console.log('\n[TEST 7] Timestamp đứng yên 6 lần khi chưa tới T_start:');
  const dbPath7 = path.join(TEST_BASE_DIR, 'test7.db');
  const excelPath7 = path.join(TEST_BASE_DIR, 'test7.xlsx');
  assertSafeTestPath(dbPath7);
  assertSafeTestPath(excelPath7);

  try {
    const tStart7 = new Date('2026-11-05T00:00:00'); // Cần cuộn về ngày 05/11
    const msgs7 = [
      {
        msgId: 'msg_stagnant_1',
        sender: 'Driver 1',
        date: '2026-11-08', // Mới chỉ cuộn tới ngày 08/11 (chưa tới 05/11)
        time: '08:00',
        text: 'xe 04155 chở 5000',
        hasImage: false,
      },
    ];

    // Timestamp đứng yên 6 lần khi cuộn: scraper không được đánh reachedTop = true
    const q7 = assessMessagesQuality(msgs7, {
      tStart: tStart7,
      reachedTStart: false,
      reachedTrueTop: false, // Không có banner đầu lịch sử
    });

    report('Chưa tới T_start và không có banner đầu chat -> incomplete = true', q7.incomplete === true);

    msgs7.quality = q7;
    await runPipelineMain({
      dbPath: dbPath7,
      excelPath: excelPath7,
      messages: msgs7,
      skipBrowser: true,
      dryRun: false,
    });

    report('Excel không được ghi khi timestamp đứng yên chưa tới T_start', !fs.existsSync(excelPath7));

    const db7 = initDB(dbPath7);
    const doneRows7 = db7.prepare('SELECT * FROM processed_messages WHERE status = ?').all('done');
    report('SQLite không có bản ghi done', doneRows7.length === 0);
    closeDB(db7);
  } catch (err) {
    report('Kiểm tra timestamp đứng yên', false, err.message);
  }

  // ------------------------------------------------------------
  // TEST 8: Không truyền tStart, lịch sử đã phủ đủ scrollDays và không còn ảnh lỗi -> Incomplete = false
  // ------------------------------------------------------------
  console.log('\n[TEST 8] Không truyền tStart, phủ đủ scrollDays:');
  try {
    const twoDaysAgo = new Date(Date.now() - 2.5 * 24 * 60 * 60 * 1000);
    const dateStr = twoDaysAgo.toISOString().split('T')[0];

    const msgs8 = [
      {
        msgId: 'msg_covered_1',
        sender: 'Driver 1',
        date: dateStr,
        time: '08:00',
        text: 'xe 04155 chở 5000',
        hasImage: false,
        timestamp: parseMessageDateTime(dateStr, '08:00'),
      },
    ];

    const q8 = assessMessagesQuality(msgs8, {
      scrollDays: 2, // Mặc định 2 ngày
      failedImages: [],
    });

    report('Lịch sử phủ đủ scrollDays và không có ảnh lỗi: incomplete = false', q8.incomplete === false);
  } catch (err) {
    report('Kiểm tra scrollDays', false, err.message);
  }

  // ------------------------------------------------------------
  // TEST 9: Cùng một bubble có định danh ổn định quét hai lần: cùng msgId, Excel không có hai dòng
  // ------------------------------------------------------------
  console.log('\n[TEST 9] Bubble có định danh ổn định quét 2 lần:');
  const dbPath9 = path.join(TEST_BASE_DIR, 'test9.db');
  const excelPath9 = path.join(TEST_BASE_DIR, 'test9.xlsx');
  assertSafeTestPath(dbPath9);
  assertSafeTestPath(excelPath9);

  try {
    const stableMsg = {
      msgId: 'msg_stable_unique_12345',
      sender: 'Driver 1',
      date: '2026-11-11',
      time: '08:00',
      text: 'xe 04155 chở 5000',
      hasImage: false,
      timestamp: parseMessageDateTime('2026-11-11', '08:00'),
    };

    const msgsRun1 = [{ ...stableMsg }];
    msgsRun1.quality = { incomplete: false, reasons: [] };

    // Lần 1: Chạy pipeline
    await runPipelineMain({
      dbPath: dbPath9,
      excelPath: excelPath9,
      messages: msgsRun1,
      skipBrowser: true,
      dryRun: false,
    });

    // Mở lại từ đĩa lần 1
    const wb9_1 = new ExcelJS.Workbook();
    await wb9_1.xlsx.readFile(excelPath9);
    const ws9_1 = getWorkingWorksheet(wb9_1);
    report('Lần 1 ghi thành công 1 dòng vào Excel (rowCount = 2)', ws9_1.rowCount === 2);

    // Lần 2: Quét lại cùng bubble (cùng msgId)
    const msgsRun2 = [{ ...stableMsg }];
    msgsRun2.quality = { incomplete: false, reasons: [] };

    await runPipelineMain({
      dbPath: dbPath9,
      excelPath: excelPath9,
      messages: msgsRun2,
      skipBrowser: true,
      dryRun: false,
    });

    // Mở lại từ đĩa lần 2 bằng instance mới
    const wb9_2 = new ExcelJS.Workbook();
    await wb9_2.xlsx.readFile(excelPath9);
    const ws9_2 = getWorkingWorksheet(wb9_2);
    report('Lần 2 không nhân đôi dòng: Excel vẫn có đúng 1 dòng dữ liệu (rowCount = 2)', ws9_2.rowCount === 2);
  } catch (err) {
    report('Kiểm tra chống trùng định danh ổn định', false, err.message);
  }

  // ------------------------------------------------------------
  // TEST 10: Ảnh lỗi tải lại được ở vòng retry -> incomplete = false, Excel có dòng của ảnh đó
  // ------------------------------------------------------------
  console.log('\n[TEST 10] Ảnh lỗi tải lại được ở vòng retry:');
  const dbPath10 = path.join(TEST_BASE_DIR, 'test10.db');
  const excelPath10 = path.join(TEST_BASE_DIR, 'test10.xlsx');
  assertSafeTestPath(dbPath10);
  assertSafeTestPath(excelPath10);

  try {
    const validBase64 = createValidFakeImageBase64();
    const failedMsgRecoverable = {
      msgId: 'msg_img_retry_success',
      sender: 'Driver 04155',
      date: '2026-11-11',
      time: '08:00',
      text: 'Phiếu chuyến xe',
      hasImage: true,
      imagePath: null, // Ban đầu chưa có ảnh
      timestamp: parseMessageDateTime('2026-11-11', '08:00'),
      // Giả lập hàm retry fetcher trả về base64 thành công
      retryBase64Fetcher: async () => validBase64,
    };

    const msgs10 = [failedMsgRecoverable];

    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [{
          content: {
            parts: [{
              text: JSON.stringify({
                is_waste_document: true,
                visual_row_count: 1,
                entries: [{
                  waste_name: 'Nước thải công nghiệp',
                  source: 'Công ty Retry',
                  weight_kg: '5200',
                  plate_number: '04155',
                  doc_type: 'Biên bản',
                }],
              }),
            }],
          },
        }],
      }),
    });

    await runPipelineMain({
      dbPath: dbPath10,
      excelPath: excelPath10,
      messages: msgs10,
      skipBrowser: true,
      dryRun: false,
      tStart: new Date('2026-11-11T08:00:00'),
    });

    report('Sau retry tải ảnh thành công: quality.incomplete là false', msgs10.quality?.incomplete === false);

    // Mở lại từ đĩa
    const wb10 = new ExcelJS.Workbook();
    await wb10.xlsx.readFile(excelPath10);
    const ws10 = getWorkingWorksheet(wb10);
    report('Excel có đúng 1 dòng của ảnh đã phục hồi thành công', ws10.rowCount === 2);
    report('Trọng lượng trên đĩa ghi đúng 5200 kg', ws10.getRow(2).getCell(7).value === 5200);
  } catch (err) {
    report('Kiểm tra retry ảnh thành công', false, err.message);
  }

  // ------------------------------------------------------------
  // TEST 11: Sau khi retry vẫn còn ảnh lỗi -> incomplete = true, Excel không có thêm dòng mới
  // ------------------------------------------------------------
  console.log('\n[TEST 11] Sau khi retry vẫn còn ảnh lỗi:');
  const dbPath11 = path.join(TEST_BASE_DIR, 'test11.db');
  const excelPath11 = path.join(TEST_BASE_DIR, 'test11.xlsx');
  assertSafeTestPath(dbPath11);
  assertSafeTestPath(excelPath11);

  try {
    const failedMsgUnrecoverable = {
      msgId: 'msg_img_retry_fail',
      sender: 'Driver 04155',
      date: '2026-11-11',
      time: '08:00',
      text: 'Phiếu chuyến xe lỗi',
      hasImage: true,
      imagePath: null,
      timestamp: parseMessageDateTime('2026-11-11', '08:00'),
      // Giả lập hàm retry fetcher trả về null (vẫn lỗi)
      retryBase64Fetcher: async () => null,
    };

    const msgs11 = [failedMsgUnrecoverable];

    await runPipelineMain({
      dbPath: dbPath11,
      excelPath: excelPath11,
      messages: msgs11,
      skipBrowser: true,
      dryRun: false,
      tStart: new Date('2026-11-11T08:00:00'),
    });

    const db11 = initDB(dbPath11);
    const pendingRows11 = db11.prepare('SELECT * FROM processed_messages WHERE status = ?').all('pending_confirmation');
    report('Sau retry vẫn còn ảnh lỗi: đánh dấu pending_confirmation để hỏi Telegram (không chặn chuyến hợp lệ khác)', pendingRows11.length === 1 && msgs11.quality?.incomplete === false);
    report('Excel không được ghi khi vẫn còn ảnh lỗi', !fs.existsSync(excelPath11));

    const doneRows11 = db11.prepare('SELECT * FROM processed_messages WHERE status = ?').all('done');
    report('SQLite không có bản ghi done cho phiên lỗi ảnh', doneRows11.length === 0);
    closeDB(db11);
  } catch (err) {
    report('Kiểm tra retry ảnh thất bại', false, err.message);
  } finally {
    globalThis.fetch = originalFetch;
  }

  // ------------------------------------------------------------
  // TEST 12: Tin nhắn chữ nội bộ có icon @mention nhỏ (56 ký tự base64) -> KHÔNG báo nhầm ảnh mờ
  // ------------------------------------------------------------
  console.log('\n[TEST 12] Tin nhắn nội bộ có icon nhỏ (UF-07: không báo nhầm ảnh mờ):');
  try {
    const falseIconMsg = {
      msgId: 'ACFF9207BE44FC5006CD8342D36C5223',
      text: 'Xe nâng để lại cayi mai mang sang wb làm nhé a @E Công Kt Sao Sáng',
      hasImage: true,
      imageBase64: 'A'.repeat(56),
      imagePath: null,
    };
    const realBlurryMsg = {
      msgId: 'REAL_BLUR_1',
      text: '26/12 xe 09755',
      hasImage: true,
      imageBase64: 'A'.repeat(1200),
      imagePath: null,
    };
    const imageOnlyNoBase64 = {
      msgId: 'REAL_BLUR_2',
      text: '',
      hasImage: true,
      imageBase64: null,
      imagePath: null,
    };
    report('Nhận diện đúng tin nhắn nội bộ kèm icon 56 ký tự base64 là false-positive', isLikelyFalseImageIcon(falseIconMsg) === true);
    report('Không bỏ qua ảnh thật bị mờ (>= 500 ký tự base64)', isLikelyFalseImageIcon(realBlurryMsg) === false);
    report('Không bỏ qua tin chỉ có ảnh mất base64', isLikelyFalseImageIcon(imageOnlyNoBase64) === false);
  } catch (err) {
    report('Kiểm tra isLikelyFalseImageIcon', false, err.message);
  }

  // ------------------------------------------------------------
  // TỔNG KẾT
  // ------------------------------------------------------------
  console.log('\n============================================================');
  console.log(`🏁 KẾT QUẢ KIỂM THỬ MỤC 3: ${passCount} PASS, ${failCount} FAIL`);
  console.log('============================================================\n');

  if (failCount > 0) {
    process.exit(1);
  }
}

runMuc3Tests().catch((e) => {
  console.error('Fatal error during Muc 3 tests:', e);
  process.exit(1);
});
