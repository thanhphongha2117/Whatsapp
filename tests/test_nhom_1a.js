// tests/test_nhom_1a.js
// Bộ kiểm thử độc lập, cách ly tuyệt đối cho Nhóm 1A: BUG-01 & BUG-02

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import ExcelJS from 'exceljs';
import { fileURLToPath } from 'url';

import config from '../src/config.js';
import { initExcel, saveExcel, appendRecords, EXCEL_COLUMNS } from '../src/excel.js';
import { initDB, markProcessed, updateProcessedMessage, close as closeDB } from '../src/database.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// THƯ MỤC CÁCH LY TUYỆT ĐỐI CHO NHÓM 1A
const TEST_DIR = path.resolve(__dirname, 'temp_nhom_1a');

function computeFileHash(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const buffer = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function assertSafeTestPath(targetPath) {
  const resolved = path.resolve(targetPath);
  const allowedDir = path.resolve(TEST_DIR);
  if (!resolved.startsWith(allowedDir)) {
    throw new Error(`[BẢO MẬT] Đường dẫn "${targetPath}" vi phạm! Không nằm trong thư mục test "${allowedDir}".`);
  }
  const prodDb = path.resolve(config.DB_PATH);
  const prodExcel = path.resolve(config.EXCEL_PATH);
  if (resolved === prodDb || resolved === prodExcel) {
    throw new Error(`[BẢO MẬT] Đường dẫn "${targetPath}" trùng với PRODUCTION! Dừng ngay lập tức!`);
  }
}

function cleanTestDir() {
  if (fs.existsSync(TEST_DIR)) {
    fs.rmSync(TEST_DIR, { recursive: true, force: true });
  }
  fs.mkdirSync(TEST_DIR, { recursive: true });
}

let totalPassed = 0;
let totalFailed = 0;

function report(testName, passed, detail = '') {
  if (passed) {
    totalPassed++;
    console.log(`  ✅ [PASS] ${testName}`);
  } else {
    totalFailed++;
    console.error(`  ❌ [FAIL] ${testName} - ${detail}`);
  }
}

async function runBug01Tests() {
  console.log('\n============================================================');
  console.log('🧪 KIỂM THỬ BUG-01: Ngăn initExcel xóa trắng file Excel');
  console.log('============================================================\n');

  // 1. File tồn tại, đọc thành công: hoạt động bình thường
  const file1 = path.join(TEST_DIR, 'test_bug01_normal.xlsx');
  assertSafeTestPath(file1);

  // Chuẩn bị file mẫu có dữ liệu
  const initialWb = new ExcelJS.Workbook();
  const ws = initialWb.addWorksheet('DuLieu');
  ws.columns = EXCEL_COLUMNS;
  ws.addRow({
    stt: 1,
    ngay: '14/11/2026',
    gio: '09:00',
    congTy: 'Công ty Test',
    tenChatThai: 'Nước thải',
    khoiLuong: 5000,
    bienSoXe: '99C-04155',
    msgId: 'msg_test_01',
  });
  await initialWb.xlsx.writeFile(file1);
  const hash1Before = computeFileHash(file1);

  try {
    const loadedWb = await initExcel(file1);
    const loadedWs = loadedWb.getWorksheet('DuLieu');
    const rowCount = loadedWs.rowCount;
    report('1. File tồn tại, đọc thành công: mở đúng workbook và giữ nguyên số dòng', rowCount === 2);
  } catch (err) {
    report('1. File tồn tại, đọc thành công', false, err.message);
  }

  const dummyWb = new ExcelJS.Workbook();
  const XLSXClass = dummyWb.xlsx.constructor;
  const origReadFile = XLSXClass.prototype.readFile;

  // 2. File tồn tại, mô phỏng EBUSY: hàm phải ném lỗi, file gốc không thay đổi
  const file2 = path.join(TEST_DIR, 'test_bug01_ebusy.xlsx');
  assertSafeTestPath(file2);
  fs.copyFileSync(file1, file2);
  const hash2Before = computeFileHash(file2);

  try {
    // Mock readFile ném lỗi EBUSY
    XLSXClass.prototype.readFile = async function () {
      const err = new Error('EBUSY: resource busy or locked, open file');
      err.code = 'EBUSY';
      throw err;
    };

    let ebusyThrew = false;
    let thrownError = null;
    try {
      await initExcel(file2);
    } catch (err) {
      ebusyThrew = true;
      thrownError = err;
    }

    const hash2After = computeFileHash(file2);
    report('2.1. File tồn tại mô phỏng EBUSY: hàm bắt buộc ném lỗi', ebusyThrew && thrownError && thrownError.code === 'EBUSY');
    report('2.2. File tồn tại mô phỏng EBUSY: SHA256 file gốc không đổi (không bị ghi đè/xóa trắng)', hash2Before === hash2After);
  } finally {
    XLSXClass.prototype.readFile = origReadFile;
  }

  // 3. File tồn tại, mô phỏng EPERM: hàm phải ném lỗi, file gốc không thay đổi
  const file3 = path.join(TEST_DIR, 'test_bug01_eperm.xlsx');
  assertSafeTestPath(file3);
  fs.copyFileSync(file1, file3);
  const hash3Before = computeFileHash(file3);

  try {
    // Mock readFile ném lỗi EPERM
    XLSXClass.prototype.readFile = async function () {
      const err = new Error('EPERM: operation not permitted, read');
      err.code = 'EPERM';
      throw err;
    };

    let epermThrew = false;
    let thrownError = null;
    try {
      await initExcel(file3);
    } catch (err) {
      epermThrew = true;
      thrownError = err;
    }

    const hash3After = computeFileHash(file3);
    report('3.1. File tồn tại mô phỏng EPERM: hàm bắt buộc ném lỗi', epermThrew && thrownError && thrownError.code === 'EPERM');
    report('3.2. File tồn tại mô phỏng EPERM: SHA256 file gốc không đổi (không bị ghi đè/xóa trắng)', hash3Before === hash3After);
  } finally {
    XLSXClass.prototype.readFile = origReadFile;
  }

  // 4. File chưa tồn tại: chỉ khi đó mới được phép tạo workbook mới
  const file4 = path.join(TEST_DIR, 'test_bug01_brand_new.xlsx');
  assertSafeTestPath(file4);
  if (fs.existsSync(file4)) fs.unlinkSync(file4);

  try {
    report('4.1. Trước khi gọi initExcel, file chưa tồn tại trên đĩa', !fs.existsSync(file4));
    const newWb = await initExcel(file4);
    report('4.2. File chưa tồn tại: initExcel tạo workbook mới và ghi ra đĩa thành công', fs.existsSync(file4));
    const wsCreated = newWb.getWorksheet('DuLieu');
    report('4.3. Workbook mới tạo có sheet "DuLieu" và đủ header chuẩn', Boolean(wsCreated) && wsCreated.getRow(1).cellCount >= 9);
  } catch (err) {
    report('4. File chưa tồn tại tạo workbook mới', false, err.message);
  }
}

async function runBug02Tests() {
  console.log('\n============================================================');
  console.log('🧪 KIỂM THỬ BUG-02: Bảo toàn dữ liệu audit trong markProcessed');
  console.log('============================================================\n');

  const testDbPath = path.join(TEST_DIR, 'test_bug02.db');
  assertSafeTestPath(testDbPath);
  const db = initDB(testDbPath);

  try {
    // 1. Tạo bản ghi có đầy đủ các trường audit
    const msgId = 'MSG_AUDIT_VERIFY_101';
    const auditDataInitial = {
      groupName: 'Sao sáng - nước thải về cty',
      sender: 'Tài xế Nguyễn Văn A',
      date: '2026-11-14',
      time: '08:30',
      wasteName: 'Nước thải công nghiệp',
      weight: 5000,
      plateNumber: '99C-04155',
      status: 'pending_confirmation',
      image_path: 'data/images/msg_MSG_AUDIT_VERIFY_101.jpg',
      has_image: 1,
      visual_row_count: 3,
      extracted_row_count: 2,
      suspect: 1,
      suspect_reason: 'Chưa rõ số liệu, cần xác nhận qua Telegram',
      verified: 0,
    };

    const insertResult = markProcessed(db, msgId, auditDataInitial);
    report('1.1. Tạo bản ghi ban đầu với đầy đủ các trường audit thành công', insertResult && insertResult.inserted === true);

    const initialRecord = db.prepare('SELECT * FROM processed_messages WHERE msg_id = ?').get(msgId);
    report('1.2. Khẳng định các trường audit ban đầu lưu chính xác trong SQLite',
      initialRecord &&
      initialRecord.image_path === 'data/images/msg_MSG_AUDIT_VERIFY_101.jpg' &&
      initialRecord.has_image === 1 &&
      initialRecord.visual_row_count === 3 &&
      initialRecord.extracted_row_count === 2 &&
      initialRecord.suspect === 1 &&
      initialRecord.suspect_reason === 'Chưa rõ số liệu, cần xác nhận qua Telegram' &&
      initialRecord.verified === 0 &&
      initialRecord.status === 'pending_confirmation'
    );

    // 2. Gọi markProcessed để cập nhật trạng thái và dữ liệu cần thiết (mô phỏng xác nhận qua Telegram)
    // Chú ý: payload này KHÔNG truyền các trường audit (mô phỏng đúng hành vi từ confirmation.js)
    const updatePayload = {
      date: '2026-11-14',
      time: '08:30',
      wasteName: 'Nước thải công nghiệp',
      source: 'Sao Sáng',
      plateNumber: '99C-04155',
      weight: 5200,
      status: 'done',
    };

    const updateResult = markProcessed(db, msgId, updatePayload);
    report('2. Gọi markProcessed cập nhật trạng thái trả về updated = true', updateResult && updateResult.updated === true);

    // 3. Đọc lại bản ghi và so sánh tất cả trường audit trước/sau
    const updatedRecord = db.prepare('SELECT * FROM processed_messages WHERE msg_id = ?').get(msgId);

    // 4. Xác nhận các trường audit không bị mất hoặc thay đổi ngoài ý muốn
    report('4.1. Trạng thái và khối lượng được cập nhật thành công (done, 5200 kg)',
      updatedRecord && updatedRecord.status === 'done' && updatedRecord.weight === '5200'
    );
    report('4.2. [BẢO TOÀN AUDIT] image_path không bị mất hoặc NULL', updatedRecord.image_path === initialRecord.image_path);
    report('4.3. [BẢO TOÀN AUDIT] has_image giữ nguyên = 1', updatedRecord.has_image === 1);
    report('4.4. [BẢO TOÀN AUDIT] visual_row_count giữ nguyên = 3', updatedRecord.visual_row_count === 3);
    report('4.5. [BẢO TOÀN AUDIT] extracted_row_count giữ nguyên = 2', updatedRecord.extracted_row_count === 2);
    report('4.6. [BẢO TOÀN AUDIT] suspect giữ nguyên = 1', updatedRecord.suspect === 1);
    report('4.7. [BẢO TOÀN AUDIT] suspect_reason giữ nguyên nội dung cảnh báo cũ', updatedRecord.suspect_reason === initialRecord.suspect_reason);
    report('4.8. [BẢO TOÀN AUDIT] verified giữ nguyên = 0', updatedRecord.verified === 0);

    // 5. Kiểm tra trường hợp không tìm thấy bản ghi
    console.log('\n  [Kiểm tra trường hợp bản ghi không tìm thấy (Non-existent record)]');
    const nonExistentId = 'MSG_DOES_NOT_EXIST_999';

    // 5a. Gọi markProcessed với updateOnly: true khi bản ghi không tồn tại -> bắt buộc ném lỗi
    let throwOnUpdateOnly = false;
    let updateOnlyErrorMsg = '';
    try {
      markProcessed(db, nonExistentId, { status: 'done', weight: 4000 }, { updateOnly: true });
    } catch (err) {
      throwOnUpdateOnly = true;
      updateOnlyErrorMsg = err.message;
    }
    report('5.1. Khi updateOnly = true mà bản ghi không tồn tại: hàm ném lỗi rõ ràng',
      throwOnUpdateOnly && updateOnlyErrorMsg.includes('Không tìm thấy bản ghi cần UPDATE')
    );

    // 5b. Gọi updateProcessedMessage (hàm chuyên dụng) khi bản ghi không tồn tại -> bắt buộc ném lỗi
    let throwOnDedicatedFn = false;
    try {
      updateProcessedMessage(db, nonExistentId, { status: 'done' });
    } catch (err) {
      throwOnDedicatedFn = true;
    }
    report('5.2. Hàm updateProcessedMessage ném lỗi khi không tìm thấy bản ghi', throwOnDedicatedFn);

    // 5c. Xác nhận không bị âm thầm tạo bản ghi rác trong cơ sở dữ liệu
    const phantomCheck = db.prepare('SELECT * FROM processed_messages WHERE msg_id = ?').get(nonExistentId);
    report('5.3. Xác nhận không có bản ghi nào bị tạo âm thầm trong CSDL', phantomCheck === undefined);

    // 6. Kiểm tra transaction khi xảy ra lỗi giữa chừng
    console.log('\n  [Kiểm tra tính nguyên tử của Transaction (Rollback on failure)]');
    const testRollbackMsgId = 'MSG_ROLLBACK_TEST_202';
    markProcessed(db, testRollbackMsgId, {
      sender: 'Driver Rollback',
      status: 'pending_confirmation',
      weight: 3000,
      visual_row_count: 1,
    });

    const recordBeforeTx = db.prepare('SELECT * FROM processed_messages WHERE msg_id = ?').get(testRollbackMsgId);

    // Mô phỏng transaction bị throw giữa chừng
    let txThrew = false;
    try {
      const failingTx = db.transaction(() => {
        // Cập nhật 1 bước
        db.prepare('UPDATE processed_messages SET weight = 99999 WHERE msg_id = ?').run(testRollbackMsgId);
        // Ném lỗi giữa chừng
        throw new Error('Mô phỏng lỗi hệ thống trong transaction!');
      });
      failingTx();
    } catch (err) {
      txThrew = true;
    }

    const recordAfterTx = db.prepare('SELECT * FROM processed_messages WHERE msg_id = ?').get(testRollbackMsgId);
    report('6.1. Transaction bắt được ngoại lệ và dừng lại', txThrew);
    report('6.2. Dữ liệu được rollback hoàn toàn về trạng thái cũ (weight vẫn là 3000, không bị đổi thành 99999)',
      recordAfterTx.weight === '3000' && recordAfterTx.weight === recordBeforeTx.weight
    );

  } finally {
    closeDB(db);
  }
}

async function main() {
  console.log('╔══════════════════════════════════════════════════════════════════════╗');
  console.log('║       BỘ KIỂM THỬ NHÓM 1A: BUG-01 (EXCEL) & BUG-02 (SQLITE)          ║');
  console.log('╚══════════════════════════════════════════════════════════════════════╝');

  cleanTestDir();

  await runBug01Tests();
  await runBug02Tests();

  console.log('\n============================================================');
  console.log(`🏁 TỔNG KẾT: ${totalPassed} PASS, ${totalFailed} FAIL`);
  console.log('============================================================\n');

  if (totalFailed > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Fatal error during test:', err);
  process.exit(1);
});
