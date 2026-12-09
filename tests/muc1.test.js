// tests/muc1.test.js
// Bộ kiểm thử độc lập cho Mục 1: SQLite không được đánh dấu xong trước Excel

import fs from 'fs';
import path from 'path';
import ExcelJS from 'exceljs';
import { fileURLToPath } from 'url';

import config from '../src/config.js';
import { initDB, isProcessed, markProcessed, markRevoked, markPendingExcelAsDone, close as closeDB } from '../src/database.js';
import { initExcel, appendRecords, saveExcel, revokeRecordInExcel, getWorkingWorksheet, EXCEL_COLUMNS } from '../src/excel.js';
import { processMessage, extractDataFromImage, extractDataFromText, QuotaExhaustedError } from '../src/processor.js';
import { main as runPipelineMain } from '../index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// THƯ MỤC TEST RIÊNG BIỆT — TUYỆT ĐỐI KHÔNG DÙNG ĐƯỜNG DẪN PRODUCTION
const TEST_BASE_DIR = path.resolve(__dirname, 'temp_muc1');

function assertSafeTestPath(filePath) {
  const resolved = path.resolve(filePath);
  const testDir = path.resolve(TEST_BASE_DIR);
  if (!resolved.startsWith(testDir)) {
    throw new Error(`[VIOLATION] Đường dẫn "${filePath}" nằm ngoài thư mục test "${testDir}". Test dừng ngay lập tức!`);
  }
  const prodDb = path.resolve(config.DB_PATH);
  const prodExcel = path.resolve(config.EXCEL_PATH);
  if (resolved === prodDb || resolved === prodExcel) {
    throw new Error(`[VIOLATION] Đường dẫn "${filePath}" trùng với file PRODUCTION! Test dừng ngay lập tức!`);
  }
}

function cleanTestDir() {
  if (fs.existsSync(TEST_BASE_DIR)) {
    fs.rmSync(TEST_BASE_DIR, { recursive: true, force: true });
  }
  fs.mkdirSync(TEST_BASE_DIR, { recursive: true });
}

let passedCount = 0;
let failedCount = 0;

function report(testName, passed, detail = '') {
  if (passed) {
    passedCount++;
    console.log(`  ✅ PASS: ${testName}`);
  } else {
    failedCount++;
    console.error(`  ❌ FAIL: ${testName} - ${detail}`);
  }
}

async function runTests() {
  console.log('\n============================================================');
  console.log('🧪 BẮT ĐẦU CHẠY KIỂM THỬ MỤC 1');
  console.log(`📂 Thư mục test tạm: ${TEST_BASE_DIR}`);
  console.log('============================================================\n');

  cleanTestDir();

  // ------------------------------------------------------------
  // TEST 0: An toàn đường dẫn
  // ------------------------------------------------------------
  console.log('[NHÓM 0] Kiểm tra chốt chặn an toàn đường dẫn test:');
  try {
    let blockedProd = false;
    try {
      assertSafeTestPath(config.DB_PATH);
    } catch {
      blockedProd = true;
    }
    report('Chặn ngay lập tức khi phát hiện DB production', blockedProd);

    let blockedExternal = false;
    try {
      assertSafeTestPath('C:\\random\\other.xlsx');
    } catch {
      blockedExternal = true;
    }
    report('Chặn ngay lập tức khi phát hiện đường dẫn ngoài thư mục test', blockedExternal);
  } catch (err) {
    report('Kiểm tra an toàn đường dẫn', false, err.message);
  }

  // ------------------------------------------------------------
  // TEST 1: Hàm chọn sheet getWorkingWorksheet
  // ------------------------------------------------------------
  console.log('\n[NHÓM 1] Kiểm tra hàm chọn worksheet dùng chung:');
  try {
    const wbBoth = new ExcelJS.Workbook();
    wbBoth.addWorksheet('Chat thai');
    wbBoth.addWorksheet('DuLieu');

    let threwOnBoth = false;
    try {
      getWorkingWorksheet(wbBoth);
    } catch (e) {
      threwOnBoth = true;
    }
    report('Workbook có cả "Chat thai" và "DuLieu": hàm getWorkingWorksheet phải THROW', threwOnBoth);

    let appendThrewOnBoth = false;
    try {
      await appendRecords(wbBoth, [{ msgId: 'test_1', weight: 1000 }]);
    } catch {
      appendThrewOnBoth = true;
    }
    report('appendRecords phải THROW khi workbook có cả 2 sheet, không ghi thêm dòng', appendThrewOnBoth);

    const wbChatThai = new ExcelJS.Workbook();
    wbChatThai.addWorksheet('Chat thai');
    const picked1 = getWorkingWorksheet(wbChatThai);
    report('Workbook chỉ có "Chat thai": chọn đúng sheet "Chat thai"', picked1 && picked1.name === 'Chat thai');

    const wbDuLieu = new ExcelJS.Workbook();
    wbDuLieu.addWorksheet('DuLieu');
    const picked2 = getWorkingWorksheet(wbDuLieu);
    report('Workbook chỉ có "DuLieu": chọn đúng sheet "DuLieu"', picked2 && picked2.name === 'DuLieu');
  } catch (err) {
    report('Kiểm tra hàm chọn worksheet', false, err.message);
  }

  // ------------------------------------------------------------
  // TEST 2: Lỗi Gemini (HTTP 500, empty body, Quota 429)
  // ------------------------------------------------------------
  console.log('\n[NHÓM 2] Kiểm tra lỗi Gemini không nuốt lỗi và không thành no_waste_data:');
  const dbPath2 = path.join(TEST_BASE_DIR, 'test2.db');
  const excelPath2 = path.join(TEST_BASE_DIR, 'test2.xlsx');
  assertSafeTestPath(dbPath2);
  assertSafeTestPath(excelPath2);

  const originalFetch = globalThis.fetch;
  try {
    // 2.1 HTTP 500
    globalThis.fetch = async () => ({
      ok: false,
      status: 500,
      json: async () => ({ error: { message: 'Internal Server Error' } }),
    });

    let threw500 = false;
    try {
      await extractDataFromText('Nước thải công nghiệp xe 04155 khối lượng 5000 kg');
    } catch (e) {
      threw500 = true;
    }
    report('extractDataFromText throw khi Gemini trả về HTTP 500 (không trả entries rỗng)', threw500);

    // Chạy qua luồng pipeline
    const db2 = initDB(dbPath2);
    const mockMsg500 = {
      msgId: 'msg_500_err',
      sender: 'Driver 1',
      date: '2026-11-11',
      time: '08:00',
      text: 'Nước thải công nghiệp xe 04155 khối lượng 5000 kg',
      hasImage: false,
    };

    await runPipelineMain({
      dbPath: dbPath2,
      excelPath: excelPath2,
      messages: [mockMsg500],
      skipBrowser: true,
      dryRun: false,
    }).catch(() => {});

    const row500 = db2.prepare('SELECT * FROM processed_messages WHERE msg_id = ?').get('msg_500_err');
    report('HTTP 500: SQLite không đánh dấu status no_waste_data hay done (row không tồn tại)', !row500);
    report('HTTP 500: Excel không được tạo/không có dòng mới', !fs.existsSync(excelPath2));

    // 2.2 Empty Body
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ candidates: [{ content: { parts: [{ text: '' }] } }] }),
    });

    let threwEmpty = false;
    try {
      await extractDataFromText('Nước thải xe 09755 4500 kg');
    } catch (e) {
      threwEmpty = true;
    }
    report('extractDataFromText throw khi body Gemini rỗng', threwEmpty);

    const mockMsgEmpty = {
      msgId: 'msg_empty_body',
      sender: 'Driver 2',
      date: '2026-11-11',
      time: '09:00',
      text: 'Nước thải xe 09755 4500 kg',
      hasImage: false,
    };

    await runPipelineMain({
      dbPath: dbPath2,
      excelPath: excelPath2,
      messages: [mockMsgEmpty],
      skipBrowser: true,
      dryRun: false,
    }).catch(() => {});

    const rowEmpty = db2.prepare('SELECT * FROM processed_messages WHERE msg_id = ?').get('msg_empty_body');
    report('Body rỗng: không thành no_waste_data và không done', !rowEmpty);

    // 2.3 Quota 429
    globalThis.fetch = async () => ({
      ok: false,
      status: 429,
      json: async () => ({ error: { message: 'RESOURCE_EXHAUSTED' } }),
    });

    const mockMsg429 = {
      msgId: 'msg_quota_429',
      sender: 'Driver 3',
      date: '2026-11-11',
      time: '10:00',
      text: 'Nước thải xe 12650 6000 kg',
      hasImage: false,
    };

    await runPipelineMain({
      dbPath: dbPath2,
      excelPath: excelPath2,
      messages: [mockMsg429],
      skipBrowser: true,
      dryRun: false,
    }).catch(() => {});

    const row429 = db2.prepare('SELECT * FROM processed_messages WHERE msg_id = ?').get('msg_quota_429');
    report('Quota 429: không mark vào SQLite và không có dòng Excel', !row429 && !fs.existsSync(excelPath2));

    closeDB(db2);
  } catch (err) {
    report('Kiểm tra lỗi Gemini', false, err.message);
  } finally {
    globalThis.fetch = originalFetch;
  }

  // ------------------------------------------------------------
  // TEST 3: Ba tin A, B, C trích xuất thành công nhưng saveExcel throw
  // ------------------------------------------------------------
  console.log('\n[NHÓM 3] Kiểm tra ba tin A, B, C khi saveExcel throw trước khi ghi đĩa:');
  const dbPath3 = path.join(TEST_BASE_DIR, 'test3.db');
  const excelPath3 = path.join(TEST_BASE_DIR, 'test3.xlsx');
  assertSafeTestPath(dbPath3);
  assertSafeTestPath(excelPath3);

  try {
    // Tạo 3 tin nhắn mock
    const msgs3 = [
      { msgId: 'msg_A', sender: 'Driver A', date: '2026-11-11', time: '07:00', text: 'Nước thải 04155 5000 kg', hasImage: false },
      { msgId: 'msg_B', sender: 'Driver B', date: '2026-11-11', time: '07:30', text: 'Nước thải 09755 4500 kg', hasImage: false },
      { msgId: 'msg_C', sender: 'Driver C', date: '2026-11-11', time: '08:00', text: 'Nước thải 12650 6000 kg', hasImage: false },
    ];

    // Mock fetch trả về dữ liệu trích xuất hợp lệ
    globalThis.fetch = async (url, opts) => {
      const body = JSON.parse(opts.body);
      const text = body.contents[0].parts[0].text;
      let plate = '04155';
      let w = 5000;
      if (text.includes('09755')) { plate = '09755'; w = 4500; }
      if (text.includes('12650')) { plate = '12650'; w = 6000; }

      return {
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
                    weight_kg: w,
                    plate_number: plate,
                    doc_type: 'Tin nhắn',
                  }],
                }),
              }],
            },
          }],
        }),
      };
    };

    // Mock writeFile của ExcelJS để mô phỏng saveExcel throw
    const XlsxClass = (new ExcelJS.Workbook()).xlsx.constructor;
    const originalWriteFile = XlsxClass.prototype.writeFile;
    XlsxClass.prototype.writeFile = async function() {
      throw new Error('EACCES: permission denied, disk write failed');
    };

    const db3 = initDB(dbPath3);

    let threwSave = false;
    try {
      await runPipelineMain({
        dbPath: dbPath3,
        excelPath: excelPath3,
        messages: msgs3,
        skipBrowser: true,
        dryRun: false,
      });
    } catch (e) {
      threwSave = true;
    } finally {
      // Khôi phục writeFile
      XlsxClass.prototype.writeFile = originalWriteFile;
    }

    report('saveExcel throw lỗi trong phiên chạy', threwSave);

    // Kiểm tra trạng thái SQLite: Không tin nào được là 'done'
    const rows3 = db3.prepare("SELECT msg_id, status FROM processed_messages WHERE msg_id IN ('msg_A', 'msg_B', 'msg_C')").all();
    const doneRows = rows3.filter(r => r.status === 'done');
    const pendingExcelRows = rows3.filter(r => r.status === 'pending_excel');

    report('Không tin nào có status done trong SQLite', doneRows.length === 0);
    report('Cả 3 tin A, B, C đều ở trạng thái pending_excel', pendingExcelRows.length === 3);

    // Kiểm tra isProcessed phải trả về false để retry được
    const retryA = !isProcessed(db3, 'msg_A');
    const retryB = !isProcessed(db3, 'msg_B');
    const retryC = !isProcessed(db3, 'msg_C');
    report('Cả ba tin A, B, C đều được isProcessed coi là chưa xong (retry được)', retryA && retryB && retryC);

    // Kiểm tra trên đĩa: file chính không có dòng mới, không tạo file dự phòng
    const diskFileExists = fs.existsSync(excelPath3);
    report('File chính trên đĩa không tồn tại (chưa có dòng nào ghi thành công)', !diskFileExists);

    const fallbackFiles = fs.readdirSync(TEST_BASE_DIR).filter(f => f.includes('test3_') && f.endsWith('.xlsx'));
    report('Không tạo file dự phòng (_timestamp.xlsx)', fallbackFiles.length === 0);

    closeDB(db3);
  } catch (err) {
    report('Kiểm tra saveExcel throw', false, err.message);
  }

  // ------------------------------------------------------------
  // TEST 4: Mô phỏng đĩa đã có dòng A, retry đọc lại từ đĩa và chỉ thêm B, C
  // ------------------------------------------------------------
  console.log('\n[NHÓM 4] Kiểm tra chống trùng msgId và retry từ đĩa:');
  const dbPath4 = path.join(TEST_BASE_DIR, 'test4.db');
  const excelPath4 = path.join(TEST_BASE_DIR, 'test4.xlsx');
  assertSafeTestPath(dbPath4);
  assertSafeTestPath(excelPath4);

  try {
    // 1. Tạo file Excel trên đĩa chứa đúng 1 dòng A
    const wbInitial = await initExcel(excelPath4);
    await appendRecords(wbInitial, [{
      msgId: 'msg_A',
      date: '2026-11-11',
      time: '07:00',
      source: 'Công ty Test',
      wasteName: 'Nước thải công nghiệp',
      weight: 5000,
      plateNumber: '04155',
    }]);
    await saveExcel(wbInitial, excelPath4);

    // ĐÓNG WORKBOOK VÀ MỞ LẠI TỪ ĐĨA ĐỂ CHỨNG MINH DÒNG A ĐÃ Ở TRÊN ĐĨA
    const wbCheck1 = new ExcelJS.Workbook();
    await wbCheck1.xlsx.readFile(excelPath4);
    const wsCheck1 = getWorkingWorksheet(wbCheck1);
    report('File Excel trên đĩa thực sự chứa 1 dòng của A trước khi retry', wsCheck1.rowCount === 2);

    // DB SQLite: A đang là pending_excel (giả lập tiến trình chết trước khi kịp mark done)
    const db4 = initDB(dbPath4);
    markProcessed(db4, 'msg_A', {
      sender: 'Driver A',
      date: '2026-11-11',
      time: '07:00',
      wasteName: 'Nước thải công nghiệp',
      weight: 5000,
      plateNumber: '04155',
      status: 'pending_excel',
    });

    // 2. Chạy retry với cả 3 tin A, B, C
    const msgs4 = [
      { msgId: 'msg_A', sender: 'Driver A', date: '2026-11-11', time: '07:00', text: 'Nước thải 04155 5000 kg', hasImage: false },
      { msgId: 'msg_B', sender: 'Driver B', date: '2026-11-11', time: '07:30', text: 'Nước thải 09755 4500 kg', hasImage: false },
      { msgId: 'msg_C', sender: 'Driver C', date: '2026-11-11', time: '08:00', text: 'Nước thải 12650 6000 kg', hasImage: false },
    ];

    await runPipelineMain({
      dbPath: dbPath4,
      excelPath: excelPath4,
      messages: msgs4,
      skipBrowser: true,
      dryRun: false,
    });

    // 3. ĐÓNG MỌI WORKBOOK, MỞ INSTANCE MỚI TỪ ĐĨA ĐỂ KIỂM TRA
    const wbFresh = new ExcelJS.Workbook();
    await wbFresh.xlsx.readFile(excelPath4);
    const wsFresh = getWorkingWorksheet(wbFresh);

    // Kiểm tra số dòng: header + A + B + C = 4 dòng
    const rowCount = wsFresh.rowCount;
    report('Sau retry, file trên đĩa có tổng cộng 4 dòng (1 header + 3 dòng dữ liệu)', rowCount === 4);

    // Đọc từng dòng để xác nhận đúng 1 A, 1 B, 1 C (không trùng A)
    const readMsgIds = [];
    wsFresh.eachRow((r, rNum) => {
      if (rNum > 1) {
        const idVal = r.getCell(12).value;
        readMsgIds.push(String(idVal));
      }
    });

    const countA = readMsgIds.filter(id => id === 'msg_A').length;
    const countB = readMsgIds.filter(id => id === 'msg_B').length;
    const countC = readMsgIds.filter(id => id === 'msg_C').length;

    report('Kết quả trên đĩa: đúng duy nhất 1 dòng A (không bị nhân đôi)', countA === 1);
    report('Kết quả trên đĩa: đúng duy nhất 1 dòng B', countB === 1);
    report('Kết quả trên đĩa: đúng duy nhất 1 dòng C', countC === 1);

    // Kiểm tra trạng thái SQLite: A, B, C đều đã chuyển thành done
    const statusA = db4.prepare('SELECT status FROM processed_messages WHERE msg_id = ?').get('msg_A')?.status;
    const statusB = db4.prepare('SELECT status FROM processed_messages WHERE msg_id = ?').get('msg_B')?.status;
    const statusC = db4.prepare('SELECT status FROM processed_messages WHERE msg_id = ?').get('msg_C')?.status;

    report('Sau khi lưu Excel thành công, A được chuyển sang done', statusA === 'done');
    report('B được đánh dấu done', statusB === 'done');
    report('C được đánh dấu done', statusC === 'done');

    // Chạy lại cùng tin một lần nữa: chứng minh không ghi trùng dòng Excel
    await runPipelineMain({
      dbPath: dbPath4,
      excelPath: excelPath4,
      messages: msgs4,
      skipBrowser: true,
      dryRun: false,
    });

    const wbRerun = new ExcelJS.Workbook();
    await wbRerun.xlsx.readFile(excelPath4);
    const wsRerun = getWorkingWorksheet(wbRerun);
    report('Chạy lại cùng danh sách tin: số dòng Excel trên đĩa không đổi (vẫn đúng 4 dòng)', wsRerun.rowCount === 4);

    closeDB(db4);
  } catch (err) {
    report('Kiểm tra retry và chống trùng', false, err.stack);
  }

  // ------------------------------------------------------------
  // TEST 5: Revoke khi Excel throw -> DB giữ nguyên
  // ------------------------------------------------------------
  console.log('\n[NHÓM 5] Kiểm tra Revoke khi Excel throw:');
  const dbPath5 = path.join(TEST_BASE_DIR, 'test5.db');
  const excelPath5 = path.join(TEST_BASE_DIR, 'test5.xlsx');
  assertSafeTestPath(dbPath5);
  assertSafeTestPath(excelPath5);

  try {
    const db5 = initDB(dbPath5);
    markProcessed(db5, 'msg_revoke_target', {
      sender: 'Driver Revoke',
      date: '2026-11-11',
      time: '08:00',
      wasteName: 'Nước thải công nghiệp',
      weight: '5000',
      plateNumber: '04155',
      status: 'done',
    });

    const wb5 = await initExcel(excelPath5);
    await appendRecords(wb5, [{
      msgId: 'msg_revoke_target',
      date: '2026-11-11',
      time: '08:00',
      source: 'Công ty Revoke',
      wasteName: 'Nước thải công nghiệp',
      weight: 5000,
      plateNumber: '04155',
    }]);
    await saveExcel(wb5, excelPath5);

    // Khóa writeFile của ExcelJS để mô phỏng Excel throw khi đang revoke
    const XlsxClass5 = (new ExcelJS.Workbook()).xlsx.constructor;
    const origWrite = XlsxClass5.prototype.writeFile;
    XlsxClass5.prototype.writeFile = async function() {
      throw new Error('EBUSY: resource locked, cannot write revoked excel');
    };

    const revokeMessage = {
      msgId: 'msg_revoke_target',
      isRevoked: true,
      sender: 'Driver Revoke',
      date: '2026-11-11',
      time: '08:05',
    };

    try {
      await runPipelineMain({
        dbPath: dbPath5,
        excelPath: excelPath5,
        messages: [revokeMessage],
        skipBrowser: true,
        dryRun: false,
      });
    } catch {
      // Bắt lỗi khi pipeline throw
    } finally {
      // Khôi phục writeFile
      XlsxClass5.prototype.writeFile = origWrite;
    }

    // Kiểm tra SQLite: Trạng thái KHÔNG được là 'revoked', weight KHÔNG đổi thành 'TH ...'
    const rowRevoke = db5.prepare('SELECT status, weight FROM processed_messages WHERE msg_id = ?').get('msg_revoke_target');
    report('Revoke lỗi trong Excel: SQLite status giữ nguyên (vẫn là done, không thành revoked)', rowRevoke.status === 'done');
    report('Revoke lỗi trong Excel: SQLite weight giữ nguyên (không đổi sang TH 5000)', rowRevoke.weight === '5000');

    // Đóng và mở lại Excel từ đĩa
    const wbCheck5 = new ExcelJS.Workbook();
    await wbCheck5.xlsx.readFile(excelPath5);
    const wsCheck5 = getWorkingWorksheet(wbCheck5);
    const weightCellVal = wsCheck5.getRow(2).getCell(7).value;
    report('Revoke lỗi trong Excel: mở lại từ đĩa trọng lượng trong Excel không đổi (vẫn 5000, không có TH)', weightCellVal === 5000);

    closeDB(db5);
  } catch (err) {
    report('Kiểm tra Revoke khi Excel throw', false, err.stack);
  }

  // ------------------------------------------------------------
  // TỔNG KẾT
  // ------------------------------------------------------------
  console.log('\n============================================================');
  console.log(`🏁 KẾT QUẢ KIỂM THỬ MỤC 1: ${passedCount} PASS, ${failedCount} FAIL`);
  console.log('============================================================\n');

  if (failedCount > 0) {
    process.exit(1);
  } else {
    process.exit(0);
  }
}

runTests();
