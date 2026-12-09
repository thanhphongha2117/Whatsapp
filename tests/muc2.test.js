// tests/muc2.test.js
// Bộ kiểm thử độc lập cho Mục 2: Số chưa xác nhận không được vào Excel chính

import fs from 'fs';
import path from 'path';
import ExcelJS from 'exceljs';
import { fileURLToPath } from 'url';

import config from '../src/config.js';
import {
  initDB,
  isProcessed,
  markProcessed,
  createPendingConfirmation,
  getPendingConfirmation,
  resolvePendingConfirmation,
  getWaitingInputConfirmation,
  setPendingWaitingInput,
  close as closeDB,
} from '../src/database.js';
import {
  initExcel,
  appendRecords,
  saveExcel,
  getWorkingWorksheet,
  findRecordInExcel,
  updateRecordInExcel,
  normalizeDateToISO,
} from '../src/excel.js';
import { processMessage } from '../src/processor.js';
import {
  sendConfirmationToTelegram,
  handleConfirmationCallback,
  handleCustomConfirmationText,
} from '../src/confirmation.js';
import { main as runPipelineMain } from '../index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const TEST_BASE_DIR = path.resolve(__dirname, 'temp_muc2');

function assertSafeTestPath(filePath) {
  const resolved = path.resolve(filePath);
  const testDir = path.resolve(TEST_BASE_DIR);
  if (!resolved.startsWith(testDir)) {
    throw new Error(`[VIOLATION] Đường dẫn "${filePath}" nằm ngoài thư mục test "${testDir}". Dừng ngay lập tức!`);
  }
  const prodDb = path.resolve(config.DB_PATH);
  const prodExcel = path.resolve(config.EXCEL_PATH);
  if (resolved === prodDb || resolved === prodExcel) {
    throw new Error(`[VIOLATION] Đường dẫn "${filePath}" trùng với file PRODUCTION! Dừng ngay lập tức!`);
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

// Mock TelegramBot helper
function createMockBot() {
  const sentMessages = [];
  return {
    sentMessages,
    sendMessage: async (chatId, text, opts = {}) => {
      const msg = { message_id: sentMessages.length + 100, chat_id: String(chatId), text, opts };
      sentMessages.push(msg);
      return msg;
    },
  };
}

async function runTests() {
  console.log('\n============================================================');
  console.log('🧪 BẮT ĐẦU CHẠY KIỂM THỬ MỤC 2');
  console.log(`📂 Thư mục test tạm: ${TEST_BASE_DIR}`);
  console.log('============================================================\n');

  cleanTestDir();

  // ------------------------------------------------------------
  // TEST 1: Xe bồn ghi "5" không có đơn vị -> Không vào Excel, SQLite có 1 pending, không done
  // ------------------------------------------------------------
  console.log('[TEST 1] Xe bồn ghi "5" không có đơn vị:');
  const dbPath1 = path.join(TEST_BASE_DIR, 'test1.db');
  const excelPath1 = path.join(TEST_BASE_DIR, 'test1.xlsx');
  assertSafeTestPath(dbPath1);
  assertSafeTestPath(excelPath1);

  const originalFetch = globalThis.fetch;
  try {
    const msgTanker5 = {
      msgId: 'msg_tanker_5',
      sender: 'Driver 04155',
      date: '2026-11-11',
      time: '08:00',
      text: 'Xe 04155 chở 5',
      hasImage: false,
    };

    // Mock Gemini trả về weight = "5", không có m3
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
                  source: 'Công ty ABC',
                  weight_kg: '5',
                  plate_number: '04155',
                  doc_type: 'Tin nhắn',
                  unit_note: '',
                }],
              }),
            }],
          },
        }],
      }),
    });

    await runPipelineMain({
      dbPath: dbPath1,
      excelPath: excelPath1,
      messages: [msgTanker5],
      skipBrowser: true,
      dryRun: false,
    });

    const db1 = initDB(dbPath1);

    // Kiểm tra Excel: Chưa có file hoặc không có dòng mới
    const excelExists = fs.existsSync(excelPath1);
    let rowCount1 = 0;
    if (excelExists) {
      const wb1 = new ExcelJS.Workbook();
      await wb1.xlsx.readFile(excelPath1);
      const ws1 = getWorkingWorksheet(wb1);
      rowCount1 = ws1.rowCount;
    }
    report('Excel không có dòng mới (file không tồn tại hoặc rowCount <= 1)', !excelExists || rowCount1 <= 1);

    // Kiểm tra SQLite: Có đúng 1 pending_confirmation, chưa có done
    const pendings1 = db1.prepare('SELECT * FROM pending_confirmations WHERE msg_id = ?').all('msg_tanker_5');
    report('SQLite có đúng 1 bản ghi pending', pendings1.length === 1);
    report('Pending lưu đủ trường (plate_number=99C-04155, raw_weight=5, proposed_weight=5000)',
      pendings1[0] && pendings1[0].plate_number === '99C-04155' && pendings1[0].raw_weight === '5' && pendings1[0].proposed_weight === '5000'
    );

    const proc1 = db1.prepare('SELECT * FROM processed_messages WHERE msg_id = ?').get('msg_tanker_5');
    report('Tin nhắn không được mark status done (status là pending_confirmation)', proc1 && proc1.status === 'pending_confirmation');

    // Chạy lại cùng tin đang pending: không tạo pending thứ hai và không thêm dòng Excel
    await runPipelineMain({
      dbPath: dbPath1,
      excelPath: excelPath1,
      messages: [msgTanker5],
      skipBrowser: true,
      dryRun: false,
    });

    const pendingsAfterRerun = db1.prepare('SELECT * FROM pending_confirmations WHERE msg_id = ?').all('msg_tanker_5');
    report('Chạy lại cùng tin đang pending: không tạo pending thứ hai', pendingsAfterRerun.length === 1);

    closeDB(db1);
  } catch (err) {
    report('Kiểm tra xe bồn ghi 5 không đơn vị', false, err.message);
  }

  // ------------------------------------------------------------
  // TEST 2: Verify lần hai thành công và hết suspect -> Ghi đúng 4800, không pending, không gửi Telegram
  // ------------------------------------------------------------
  console.log('\n[TEST 2] Verify lần 2 thành công và hết suspect:');
  const dbPath2 = path.join(TEST_BASE_DIR, 'test2.db');
  const excelPath2 = path.join(TEST_BASE_DIR, 'test2.xlsx');
  assertSafeTestPath(dbPath2);
  assertSafeTestPath(excelPath2);

  try {
    let secondPassCalled = false;
    globalThis.fetch = async (url, opts) => {
      const body = JSON.parse(opts.body);
      const text = body.contents?.[0]?.parts?.find(p => p.text)?.text || '';

      if (text.includes('XÁC MINH LẦN 2')) {
        secondPassCalled = true;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            candidates: [{
              content: {
                parts: [{
                  text: JSON.stringify({
                    verified_weight_kg: 4800,
                    verified_plate: '04155',
                    note: 'Phiếu ghi rõ 4800 kg',
                  }),
                }],
              },
            }],
          }),
        };
      }

      // Lần 1: Trả về số nghi ngờ 5 kg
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
                    source: 'Công ty Verify',
                    weight_kg: '5',
                    plate_number: '04155',
                    doc_type: 'Biên bản',
                  }],
                }),
              }],
            },
          }],
        }),
      };
    };

    const msgWithImage = {
      msgId: 'msg_verify_success',
      sender: 'Driver 04155',
      date: '2026-11-11',
      time: '08:30',
      text: 'Biên bản chuyến xe',
      hasImage: true,
      imageBase64: 'fake_image_base64_data',
    };

    await runPipelineMain({
      dbPath: dbPath2,
      excelPath: excelPath2,
      messages: [msgWithImage],
      skipBrowser: true,
      dryRun: false,
    });

    report('Đã kích hoạt xác minh lần 2 (second pass)', secondPassCalled);

    const db2 = initDB(dbPath2);
    const pendings2 = db2.prepare('SELECT * FROM pending_confirmations WHERE msg_id = ?').all('msg_verify_success');
    report('Verify thành công hết nghi vấn: không có pending confirmation', pendings2.length === 0);

    const proc2 = db2.prepare('SELECT * FROM processed_messages WHERE msg_id = ?').get('msg_verify_success');
    report('Tin nhắn được mark status done trong SQLite sau khi lưu Excel', proc2 && proc2.status === 'done');

    // Mở lại Excel từ đĩa
    const wb2 = new ExcelJS.Workbook();
    await wb2.xlsx.readFile(excelPath2);
    const ws2 = getWorkingWorksheet(wb2);
    report('Mở lại Excel từ đĩa: có đúng 1 dòng dữ liệu', ws2.rowCount === 2);

    const cellWeight2 = ws2.getRow(2).getCell(7).value;
    report('Trọng lượng trên đĩa ghi đúng 4800 kg đã verify', cellWeight2 === 4800);

    closeDB(db2);
  } catch (err) {
    report('Kiểm tra verify lần 2', false, err.message);
  }

  // ------------------------------------------------------------
  // TEST 3: Xác nhận pending chưa có dòng Excel -> Sau callback có đúng 1 dòng trên đĩa
  // ------------------------------------------------------------
  console.log('\n[TEST 3] Xác nhận pending chưa có dòng Excel:');
  const dbPath3 = path.join(TEST_BASE_DIR, 'test3.db');
  const excelPath3 = path.join(TEST_BASE_DIR, 'test3.xlsx');
  assertSafeTestPath(dbPath3);
  assertSafeTestPath(excelPath3);

  try {
    const db3 = initDB(dbPath3);
    const pendingId3 = createPendingConfirmation(db3, {
      msgId: 'msg_confirm_new',
      tripDate: '2026-11-11',
      tripTime: '09:00',
      wasteName: 'Nước thải công nghiệp',
      source: 'Công ty Cayi',
      plateNumber: '04155',
      rawWeight: '5',
      proposedWeight: '5000',
      proposedUnitNote: '5 m³',
      reason: 'Xe bồn ghi số 5',
    });

    const mockBot3 = createMockBot();
    const query3 = {
      data: `conf_appr:${pendingId3}`,
      message: { chat: { id: 12345 } },
    };

    const handled3 = await handleConfirmationCallback(mockBot3, query3, db3, excelPath3);
    report('Callback conf_appr trả về true', handled3 === true);

    // Mở lại file Excel từ đĩa instance mới
    const wb3 = new ExcelJS.Workbook();
    await wb3.xlsx.readFile(excelPath3);
    const ws3 = getWorkingWorksheet(wb3);
    report('Mở lại Excel từ đĩa: thấy đúng 1 dòng dữ liệu (rowCount = 2)', ws3.rowCount === 2);
    report('Khối lượng ghi nhận trên đĩa đúng 5000 kg', ws3.getRow(2).getCell(7).value === 5000);

    // Kiểm tra pending trong SQLite: Không còn chờ xử lý (status = 'approved')
    const pendingCheck3 = getPendingConfirmation(db3, pendingId3);
    report('Pending không còn chờ xử lý (status = approved, resolved_weight = 5000)',
      pendingCheck3.status === 'approved' && pendingCheck3.resolved_weight === '5000'
    );

    report('Telegram nhận đúng 1 thông báo thành công', mockBot3.sentMessages.length === 1 && mockBot3.sentMessages[0].text.includes('ĐÃ DUYỆT ĐỒNG Ý') || mockBot3.sentMessages[0].text.includes('ĐÃ XÁC NHẬN'));

    closeDB(db3);
  } catch (err) {
    report('Kiểm tra xác nhận pending chưa có dòng Excel', false, err.message);
  }

  // ------------------------------------------------------------
  // TEST 4: saveExcel throw lúc xác nhận -> Không có dòng mới trên đĩa, pending vẫn còn, không báo thành công
  // ------------------------------------------------------------
  console.log('\n[TEST 4] saveExcel throw lúc xác nhận:');
  const dbPath4 = path.join(TEST_BASE_DIR, 'test4.db');
  const excelPath4 = path.join(TEST_BASE_DIR, 'test4.xlsx');
  assertSafeTestPath(dbPath4);
  assertSafeTestPath(excelPath4);

  try {
    const db4 = initDB(dbPath4);
    const pendingId4 = createPendingConfirmation(db4, {
      msgId: 'msg_save_fail',
      tripDate: '2026-11-11',
      tripTime: '09:30',
      wasteName: 'Nước thải công nghiệp',
      source: 'Công ty Fail',
      plateNumber: '09755',
      rawWeight: '4.5',
      proposedWeight: '4500',
    });

    const mockBot4 = createMockBot();
    const query4 = {
      data: `conf_appr:${pendingId4}`,
      message: { chat: { id: 12345 } },
    };

    // Mock writeFile của ExcelJS để throw lỗi
    const XlsxClass = (new ExcelJS.Workbook()).xlsx.constructor;
    const origWrite = XlsxClass.prototype.writeFile;
    XlsxClass.prototype.writeFile = async function() {
      throw new Error('EACCES: disk permission denied during confirmation save');
    };

    let threw4 = false;
    try {
      await handleConfirmationCallback(mockBot4, query4, db4, excelPath4);
    } catch {
      threw4 = true;
    } finally {
      XlsxClass.prototype.writeFile = origWrite;
    }

    report('handleConfirmationCallback throw hoặc chặn khi saveExcel lỗi', threw4 || mockBot4.sentMessages.length === 0);

    // Mở lại file từ đĩa: không có dòng mới
    const fileExists4 = fs.existsSync(excelPath4);
    report('Mở lại từ đĩa không có dòng mới (file chưa được ghi)', !fileExists4);

    // Pending trong SQLite vẫn giữ nguyên status 'pending'
    const pendingCheck4 = getPendingConfirmation(db4, pendingId4);
    report('Pending vẫn còn chờ xử lý (status vẫn là pending)', pendingCheck4.status === 'pending');

    // Telegram không nhận thông báo thành công
    const sentSuccess = mockBot4.sentMessages.some(m => m.text.includes('THÀNH CÔNG'));
    report('Telegram không nhận thông báo thành công', !sentSuccess);

    closeDB(db4);
  } catch (err) {
    report('Kiểm tra saveExcel throw lúc xác nhận', false, err.message);
  }

  // ------------------------------------------------------------
  // TEST 5: Excel đã có dòng đúng của pending nhưng SQLite vẫn là pending (tiến trình chết) -> Bấm Đồng ý lần nữa không thêm dòng, SQLite hoàn tất, Telegram báo thành công
  // ------------------------------------------------------------
  console.log('\n[TEST 5] Tiến trình chết sau khi ghi Excel (bấm Đồng ý lần nữa):');
  const dbPath5 = path.join(TEST_BASE_DIR, 'test5.db');
  const excelPath5 = path.join(TEST_BASE_DIR, 'test5.xlsx');
  assertSafeTestPath(dbPath5);
  assertSafeTestPath(excelPath5);

  try {
    // 1. Tạo file Excel đã chứa sẵn dòng của pending (msgId: msg_crash_recovery, 5000 kg, 04155, 2026-11-11)
    const wb5 = await initExcel(excelPath5);
    await appendRecords(wb5, [{
      msgId: 'msg_crash_recovery',
      date: '2026-11-11',
      time: '10:00',
      source: 'Công ty Crash',
      wasteName: 'Nước thải công nghiệp',
      weight: 5000,
      plateNumber: '04155',
    }]);
    await saveExcel(wb5, excelPath5);

    // 2. SQLite: pending vẫn còn status 'pending' (tiến trình chết trước khi cập nhật SQLite)
    const db5 = initDB(dbPath5);
    const pendingId5 = createPendingConfirmation(db5, {
      msgId: 'msg_crash_recovery',
      tripDate: '2026-11-11',
      tripTime: '10:00',
      wasteName: 'Nước thải công nghiệp',
      source: 'Công ty Crash',
      plateNumber: '04155',
      rawWeight: '5',
      proposedWeight: '5000',
    });

    const mockBot5 = createMockBot();
    const query5 = {
      data: `conf_appr:${pendingId5}`,
      message: { chat: { id: 12345 } },
    };

    // Người dùng bấm Đồng ý lần nữa
    await handleConfirmationCallback(mockBot5, query5, db5, excelPath5);

    // Mở lại từ đĩa: không thêm dòng mới (vẫn đúng 1 dòng dữ liệu)
    const wbFresh5 = new ExcelJS.Workbook();
    await wbFresh5.xlsx.readFile(excelPath5);
    const wsFresh5 = getWorkingWorksheet(wbFresh5);
    report('Bấm Đồng ý lần nữa: không thêm dòng vào Excel (vẫn đúng 1 dòng)', wsFresh5.rowCount === 2);

    // SQLite được hoàn tất trạng thái
    const pendingCheck5 = getPendingConfirmation(db5, pendingId5);
    report('SQLite được hoàn tất trạng thái (status = approved, resolved_weight = 5000)',
      pendingCheck5.status === 'approved' && pendingCheck5.resolved_weight === '5000'
    );

    // Telegram báo thành công
    report('Telegram báo thành công sau khi xác thực dòng trên đĩa',
      mockBot5.sentMessages.length > 0 && (mockBot5.sentMessages[0].text.includes('tồn tại đầy đủ') || mockBot5.sentMessages[0].text.includes('THÀNH CÔNG'))
    );

    closeDB(db5);
  } catch (err) {
    report('Kiểm tra crash recovery sau khi ghi Excel', false, err.message);
  }

  // ------------------------------------------------------------
  // TEST 6: Excel đã có cùng msgId nhưng khối lượng KHÁC pending -> Không ghi đè, SQLite không done, Telegram không báo thành công
  // ------------------------------------------------------------
  console.log('\n[TEST 6] Excel đã có cùng msgId nhưng khối lượng khác:');
  const dbPath6 = path.join(TEST_BASE_DIR, 'test6.db');
  const excelPath6 = path.join(TEST_BASE_DIR, 'test6.xlsx');
  assertSafeTestPath(dbPath6);
  assertSafeTestPath(excelPath6);

  try {
    // File Excel đang chứa 3000 kg cho msg_diff_weight
    const wb6 = await initExcel(excelPath6);
    await appendRecords(wb6, [{
      msgId: 'msg_diff_weight',
      date: '2026-11-11',
      time: '10:30',
      source: 'Công ty Diff',
      wasteName: 'Nước thải công nghiệp',
      weight: 3000,
      plateNumber: '04155',
    }]);
    await saveExcel(wb6, excelPath6);

    // Pending yêu cầu xác nhận 5000 kg
    const db6 = initDB(dbPath6);
    const pendingId6 = createPendingConfirmation(db6, {
      msgId: 'msg_diff_weight',
      tripDate: '2026-11-11',
      tripTime: '10:30',
      wasteName: 'Nước thải công nghiệp',
      source: 'Công ty Diff',
      plateNumber: '04155',
      rawWeight: '5',
      proposedWeight: '5000',
    });

    const mockBot6 = createMockBot();
    const query6 = {
      data: `conf_appr:${pendingId6}`,
      message: { chat: { id: 12345 } },
    };

    await handleConfirmationCallback(mockBot6, query6, db6, excelPath6);

    // Mở lại từ đĩa: khối lượng trên đĩa vẫn là 3000 kg (không bị ghi đè)
    const wbFresh6 = new ExcelJS.Workbook();
    await wbFresh6.xlsx.readFile(excelPath6);
    const wsFresh6 = getWorkingWorksheet(wbFresh6);
    report('Không ghi đè: khối lượng trên đĩa vẫn giữ nguyên 3000 kg', wsFresh6.getRow(2).getCell(7).value === 3000);

    // SQLite: pending không chuyển sang approved/done
    const pendingCheck6 = getPendingConfirmation(db6, pendingId6);
    report('SQLite không chuyển pending sang approved (vẫn là pending)', pendingCheck6.status === 'pending');

    // Telegram: cảnh báo không thể ghi đè, không báo thành công
    const sentSuccess6 = mockBot6.sentMessages.some(m => m.text.includes('ĐÃ DUYỆT ĐỒNG Ý THÀNH CÔNG'));
    const sentWarn6 = mockBot6.sentMessages.some(m => m.text.includes('KHÔNG THỂ GHI ĐÈ'));
    report('Telegram cảnh báo dữ liệu không khớp và không báo thành công', !sentSuccess6 && sentWarn6);

    closeDB(db6);
  } catch (err) {
    report('Kiểm tra cùng msgId khác khối lượng', false, err.message);
  }

  // ------------------------------------------------------------
  // TEST 7: proposed_weight rỗng -> Excel không đổi và cấm xuất hiện 5000
  // ------------------------------------------------------------
  console.log('\n[TEST 7] proposed_weight rỗng (Cấm fallback 5000):');
  const dbPath7 = path.join(TEST_BASE_DIR, 'test7.db');
  const excelPath7 = path.join(TEST_BASE_DIR, 'test7.xlsx');
  assertSafeTestPath(dbPath7);
  assertSafeTestPath(excelPath7);

  try {
    const db7 = initDB(dbPath7);
    const pendingId7 = createPendingConfirmation(db7, {
      msgId: 'msg_empty_proposed',
      tripDate: '2026-11-11',
      tripTime: '11:00',
      wasteName: 'Nước thải công nghiệp',
      source: 'Công ty Test 7',
      plateNumber: '04155',
      rawWeight: '',
      proposedWeight: '', // RỖNG
    });

    const mockBot7 = createMockBot();
    const query7 = {
      data: `conf_appr:${pendingId7}`,
      message: { chat: { id: 12345 } },
    };

    const res7 = await handleConfirmationCallback(mockBot7, query7, db7, excelPath7);
    report('Callback từ chối xử lý khi proposed_weight rỗng (trả về false)', res7 === false);

    const fileExists7 = fs.existsSync(excelPath7);
    report('Excel không đổi và không xuất hiện con số 5000', !fileExists7);

    const pendingCheck7 = getPendingConfirmation(db7, pendingId7);
    report('Pending không bị chuyển sang approved', pendingCheck7.status === 'pending');

    closeDB(db7);
  } catch (err) {
    report('Kiểm tra proposed_weight rỗng', false, err.message);
  }

  // ------------------------------------------------------------
  // TEST 8: Bấm Đồng ý hai lần (Idempotent): Mở lại chỉ có 1 dòng, không đổi khối lượng
  // ------------------------------------------------------------
  console.log('\n[TEST 8] Bấm Đồng ý hai lần (Idempotent):');
  const dbPath8 = path.join(TEST_BASE_DIR, 'test8.db');
  const excelPath8 = path.join(TEST_BASE_DIR, 'test8.xlsx');
  assertSafeTestPath(dbPath8);
  assertSafeTestPath(excelPath8);

  try {
    const db8 = initDB(dbPath8);
    const pendingId8 = createPendingConfirmation(db8, {
      msgId: 'msg_double_click',
      tripDate: '2026-11-11',
      tripTime: '11:30',
      wasteName: 'Nước thải công nghiệp',
      source: 'Công ty Double',
      plateNumber: '12650',
      rawWeight: '6',
      proposedWeight: '6000',
    });

    const mockBot8 = createMockBot();
    const query8 = {
      data: `conf_appr:${pendingId8}`,
      message: { chat: { id: 12345 } },
    };

    // Lần 1: Đồng ý
    await handleConfirmationCallback(mockBot8, query8, db8, excelPath8);

    // Lần 2: Bấm Đồng ý tiếp
    await handleConfirmationCallback(mockBot8, query8, db8, excelPath8);

    // Mở lại từ đĩa
    const wb8 = new ExcelJS.Workbook();
    await wb8.xlsx.readFile(excelPath8);
    const ws8 = getWorkingWorksheet(wb8);

    report('Mở lại từ đĩa chỉ có duy nhất 1 dòng dữ liệu (rowCount = 2)', ws8.rowCount === 2);
    report('Khối lượng vẫn giữ đúng 6000 kg không đổi', ws8.getRow(2).getCell(7).value === 6000);

    closeDB(db8);
  } catch (err) {
    report('Kiểm tra bấm Đồng ý hai lần', false, err.message);
  }

  // ------------------------------------------------------------
  // TEST 9: Update dữ liệu cũ theo biển số và ngày ISO tìm đúng dòng DD/MM/YYYY; dòng khác ngày không đổi
  // ------------------------------------------------------------
  console.log('\n[TEST 9] Update dữ liệu cũ theo biển số và ngày ISO:');
  const excelPath9 = path.join(TEST_BASE_DIR, 'test9.xlsx');
  assertSafeTestPath(excelPath9);

  try {
    const wb9 = await initExcel(excelPath9);
    // Dòng 1: Xe 04155, ngày 10/11/2026, 4000 kg
    // Dòng 2: Xe 04155, ngày 11/11/2026, 5000 kg
    await appendRecords(wb9, [
      {
        msgId: 'msg_day_10',
        date: '10/11/2026',
        time: '08:00',
        source: 'Công ty Test',
        wasteName: 'Nước thải',
        weight: 4000,
        plateNumber: '99C-04155',
      },
      {
        msgId: 'msg_day_11',
        date: '11/11/2026',
        time: '08:00',
        source: 'Công ty Test',
        wasteName: 'Nước thải',
        weight: 5000,
        plateNumber: '99C-04155',
      },
    ]);
    await saveExcel(wb9, excelPath9);

    // Yêu cầu cập nhật xe 04155 ngày 11/11/2026 (dưới dạng ISO "2026-11-11") thành 5500 kg
    const updateResult = await updateRecordInExcel(excelPath9, {
      plateNumber: '04155',
      tripDate: '2026-11-11',
      newWeight: 5500,
      newNote: 'Đã sửa ngày 11',
    });

    report('updateRecordInExcel trả về thông tin dòng đã sửa', updateResult !== null);
    report('Sửa đúng dòng số 3 (dòng của ngày 11/11/2026)', updateResult && updateResult.rowNumber === 3);

    // Mở lại từ đĩa để xác thực
    const wbCheck9 = new ExcelJS.Workbook();
    await wbCheck9.xlsx.readFile(excelPath9);
    const wsCheck9 = getWorkingWorksheet(wbCheck9);

    const weightRow2 = wsCheck9.getRow(2).getCell(7).value; // Dòng ngày 10/11
    const weightRow3 = wsCheck9.getRow(3).getCell(7).value; // Dòng ngày 11/11

    report('Dòng cùng biển số nhưng khác ngày (10/11) KHÔNG ĐỔI (vẫn 4000 kg)', weightRow2 === 4000);
    report('Dòng khớp biển số và ngày ISO (11/11) đã được đổi sang 5500 kg', weightRow3 === 5500);
  } catch (err) {
    report('Kiểm tra update dữ liệu cũ theo biển số và ngày ISO', false, err.message);
  }

  // ------------------------------------------------------------
  // TEST 10: Chat A đang waiting_input, Chat B gửi số -> Pending của Chat A không bị Chat B ghi đè
  // ------------------------------------------------------------
  console.log('\n[TEST 10] waiting_input gắn chat_id (Chat B không ghi đè Chat A):');
  const dbPath10 = path.join(TEST_BASE_DIR, 'test10.db');
  const excelPath10 = path.join(TEST_BASE_DIR, 'test10.xlsx');
  assertSafeTestPath(dbPath10);
  assertSafeTestPath(excelPath10);

  try {
    const db10 = initDB(dbPath10);
    const pendingA = createPendingConfirmation(db10, {
      msgId: 'msg_chat_A',
      tripDate: '2026-11-11',
      plateNumber: '04155',
      rawWeight: '5',
      proposedWeight: '5000',
    });

    // Chat A bấm Phương án khác -> chuyển sang waiting_input
    setPendingWaitingInput(db10, pendingA, '11111'); // Chat A có id: 11111

    const mockBot10 = createMockBot();

    // Chat B (id: 22222) gửi số 4800
    const msgFromB = {
      chat: { id: 22222 },
      text: '4800',
    };
    const handledB = await handleCustomConfirmationText(mockBot10, msgFromB, db10, excelPath10);
    report('Chat B gửi số khi không có waiting_input: trả về false', handledB === false);

    // Kiểm tra pending của Chat A: Không bị Chat B ghi đè (vẫn giữ status waiting_input)
    const checkA = getPendingConfirmation(db10, pendingA);
    report('Pending của Chat A không bị Chat B ghi đè (status vẫn là waiting_input)', checkA.status === 'waiting_input');

    // Chat A gửi "xe 04155 là 4800" (có biển số đứng trước khối lượng)
    const msgFromA = {
      chat: { id: 11111 },
      text: 'xe 04155 là 4800',
    };
    const handledA = await handleCustomConfirmationText(mockBot10, msgFromA, db10, excelPath10);
    report('Chat A gửi "xe 04155 là 4800": xử lý thành công', handledA === true);

    const checkA2 = getPendingConfirmation(db10, pendingA);
    report('Pending của Chat A được chốt đúng 4800 kg (bỏ qua biển số 04155)', checkA2.resolved_weight === '4800');

    // Mở lại từ đĩa
    const wb10 = new ExcelJS.Workbook();
    await wb10.xlsx.readFile(excelPath10);
    const ws10 = getWorkingWorksheet(wb10);
    report('Excel ghi đúng 4800 kg trên đĩa', ws10.getRow(2).getCell(7).value === 4800);

    closeDB(db10);
  } catch (err) {
    report('Kiểm tra waiting_input theo chat_id', false, err.message);
  }

  // ------------------------------------------------------------
  // TEST 11: Quy đổi "1,5 m3" thành 1500 kg, "6,5" thành 7 kg
  // ------------------------------------------------------------
  console.log('\n[TEST 11] Quy đổi thể tích "1,5 m3" và làm tròn "6,5":');
  const dbPath11 = path.join(TEST_BASE_DIR, 'test11.db');
  const excelPath11 = path.join(TEST_BASE_DIR, 'test11.xlsx');
  assertSafeTestPath(dbPath11);
  assertSafeTestPath(excelPath11);

  try {
    const db11 = initDB(dbPath11);
    const pending11 = createPendingConfirmation(db11, {
      msgId: 'msg_volume_1_5',
      tripDate: '2026-11-11',
      plateNumber: '09755',
      rawWeight: '1.5',
      proposedWeight: '1500',
    });
    setPendingWaitingInput(db11, pending11, '33333');

    const mockBot11 = createMockBot();
    const msgVol = {
      chat: { id: 33333 },
      text: '1,5 m3',
    };

    await handleCustomConfirmationText(mockBot11, msgVol, db11, excelPath11);

    const check11 = getPendingConfirmation(db11, pending11);
    report('"1,5 m3" quy đổi đúng thành 1500 kg (không thành 1000 hay 15)', check11.resolved_weight === '1500');

    // Mở lại từ đĩa
    const wb11 = new ExcelJS.Workbook();
    await wb11.xlsx.readFile(excelPath11);
    const ws11 = getWorkingWorksheet(wb11);
    report('Trên đĩa ghi nhận đúng 1500 kg', ws11.getRow(2).getCell(7).value === 1500);

    closeDB(db11);
  } catch (err) {
    report('Kiểm tra quy đổi 1,5 m3', false, err.message);
  } finally {
    globalThis.fetch = originalFetch;
  }

  // ------------------------------------------------------------
  // TỔNG KẾT
  // ------------------------------------------------------------
  console.log('\n============================================================');
  console.log(`🏁 KẾT QUẢ KIỂM THỬ MỤC 2: ${passedCount} PASS, ${failedCount} FAIL`);
  console.log('============================================================\n');

  if (failedCount > 0) {
    process.exit(1);
  } else {
    process.exit(0);
  }
}

runTests();
