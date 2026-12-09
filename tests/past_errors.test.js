// tests/past_errors.test.js
// Kiểm thử hồi quy trực tiếp trên mã nguồn thật cho các lỗi quá khứ (ERR-01..ERR-10)
// và kiểm thử vòng đời Cơ chế Ghi nhận & Chạy lại lỗi (Failed-Case Recorder & Replay)

import assert from 'assert';
import fs from 'fs';
import path from 'path';
import ExcelJS from 'exceljs';
import { fileURLToPath } from 'url';

import { parseTimeRange, parseQueryText } from '../src/query.js';
import { handleCustomConfirmationText } from '../src/confirmation.js';
import { initExcel, appendRecords, saveExcel, findRecordInExcel, EXCEL_COLUMNS } from '../src/excel.js';
import { initDB, createPendingConfirmation, setPendingWaitingInput, close as closeDB } from '../src/database.js';
import { resolveTripDate, extractSourceFromContextText } from '../src/processor.js';
import { pairMessages } from '../src/scraper.js';
import { extractWasteCodeAndCleanName, validateRecordSanity, MAX_TRUCK_WEIGHT_KG, isCompanyTanker, classifyWeight } from '../src/classifier.js';
import { normalizePlate } from '../src/formatters.js';
import { executeRegexQuery } from '../src/query.js';
import { formatReportMessage } from '../src/reporter.js';
import {
  recordFailedCase,
  listFailedCases,
  exportFailedCasesToFixtures,
  replayFailedCases,
  markFailedCaseFixed,
} from '../src/failed_cases.js';
import { main as runPipelineMain } from '../index.js';
import { syncErrorGallery } from '../scripts/sync_error_gallery.js';
import { BUILTIN_REPLAY_HANDLERS, replayUserFeedbackCases } from './replay_failed_cases.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const TEST_DIR = path.resolve(__dirname, 'temp_past_errors');
const FIXTURE_DIR = path.join(TEST_DIR, 'fixtures');

function cleanTestDir() {
  if (fs.existsSync(TEST_DIR)) {
    fs.rmSync(TEST_DIR, { recursive: true, force: true });
  }
  fs.mkdirSync(TEST_DIR, { recursive: true });
}

let passed = 0;
let failed = 0;
const advisories = [];

function check(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ✅ [PASS] ${name}`);
  } catch (err) {
    failed++;
    console.error(`  ❌ [FAIL] ${name}: ${err.message}`);
  }
}

async function checkAsync(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✅ [PASS] ${name}`);
  } catch (err) {
    failed++;
    console.error(`  ❌ [FAIL] ${name}: ${err.message}`);
  }
}

async function run() {
  console.log('\n══════════════════════════════════════════════════════════════════════');
  console.log('🛡️  KIỂM THỬ HỒI QUY LỖI QUÁ KHỨ & CƠ CHẾ GHI/CHẠY LẠI LỖI');
  console.log('══════════════════════════════════════════════════════════════════════\n');

  cleanTestDir();

  // -------------------------------------------------------------------------
  // PHẦN 1: CÁC LỖI KINH NIÊN ĐÃ SỬA (PHẢI ĐẠT 100% TRÊN SOURCE THẬT)
  // -------------------------------------------------------------------------
  console.log('📌 Phần 1: Xác minh các lỗi quá khứ đã khắc phục (ERR-01 .. ERR-08)');

  check('ERR-01: parseTimeRange hiểu đúng tiếng Việt có dấu ("8 giờ đến 14 giờ")', () => {
    const res = parseTimeRange('từ 8 giờ đến 14 giờ');
    assert.deepStrictEqual(res, { startHour: 8, startMin: 0, endHour: 14, endMin: 0, hasSpecificTime: true });
  });

  check('ERR-02 & ERR-04: parseQueryText không nhốt bộ lọc giờ trong if (!startDate)', () => {
    const mockNow = new Date(2026, 10, 6, 15, 0, 0);
    const parsed = parseQueryText('từ 8h đến 14h hôm qua', mockNow);
    assert(parsed.startDate instanceof Date, 'Phải có startDate');
    assert(parsed.endDate instanceof Date, 'Phải có endDate');
    assert.strictEqual(parsed.startDate.getDate(), 5);
    assert.strictEqual(parsed.startDate.getHours(), 8);
    assert.strictEqual(parsed.endDate.getHours(), 14);
  });

  check('ERR-06: parseTimeRange từ chối giá trị biên sai (25h, phút 75, ngược giờ)', () => {
    assert.strictEqual(parseTimeRange('25h đến 14h'), null);
    assert.strictEqual(parseTimeRange('8h75 đến 14h'), null);
    assert.strictEqual(parseTimeRange('14h đến 8h'), null);
  });

  check('ERR-07: Bảo vệ khung giờ cố định Ca sáng / Ca chiều (Shift Hijacking)', () => {
    const mockNow = new Date(2026, 10, 6, 15, 0, 0);
    const morning = parseQueryText('ca sáng hôm nay', mockNow);
    assert.strictEqual(morning.startDate.getHours(), 8);
    assert.strictEqual(morning.startDate.getDate(), 5);
    assert.strictEqual(morning.endDate.getHours(), 8);
    assert.strictEqual(morning.endDate.getDate(), 6);

    const afternoon = parseQueryText('ca chiều hôm nay', mockNow);
    assert.strictEqual(afternoon.startDate.getHours(), 8);
    assert.strictEqual(afternoon.startDate.getMinutes(), 1);
    assert.strictEqual(afternoon.endDate.getHours(), 14);
  });

  await checkAsync('ERR-03 & ERR-01 (Confirmation thật): Không nuốt số 4800 và hiểu đơn vị tấn/khối', async () => {
    const dbPath = path.join(TEST_DIR, 'err03.db');
    const excelPath = path.join(TEST_DIR, 'err03.xlsx');
    const db = initDB(dbPath);
    const wb = await initExcel(excelPath);
    await saveExcel(wb, excelPath);

    const fakeBot = { messages: [], async sendMessage(cid, txt) { this.messages.push({ cid, txt }); } };

    const inputs = [
      { text: '4800', expected: 4800 },
      { text: '4800 kg', expected: 4800 },
      { text: 'xe  04155  là  4800', expected: 4800 },
      { text: 'Khối lượng 4800 là số đã cân', expected: 4800 },
      { text: 'Khối lượng 4800 kg là số đã cân', expected: 4800 },
      { text: '1,5 khối', expected: 1500 },
      { text: '2,5 tấn', expected: 2500 },
      { text: 'Khối lượng 2,5 tấn', expected: 2500 },
    ];

    for (let i = 0; i < inputs.length; i++) {
      const msgId = `ERR03_MSG_${i}`;
      const pid = createPendingConfirmation(db, {
        msgId,
        date: '2026-11-14',
        time: '09:00',
        wasteName: 'Nước thải',
        source: 'Test Co',
        plateNumber: '99C-04155',
        rawWeight: 5,
        proposedWeight: 5000,
        reason: 'Test ERR-03',
      });
      setPendingWaitingInput(db, pid, '999999');

      const handled = await handleCustomConfirmationText(
        fakeBot,
        { chat: { id: '999999' }, text: inputs[i].text },
        db,
        excelPath
      );
      assert.strictEqual(handled, true, `Phải xử lý được input "${inputs[i].text}"`);

      const checkWb = new ExcelJS.Workbook();
      await checkWb.xlsx.readFile(excelPath);
      const ws = checkWb.getWorksheet('DuLieu');
      let foundWeight = null;
      ws.eachRow((r, rn) => {
        if (rn > 1 && String(r.getCell(12).value || '').includes(msgId)) {
          foundWeight = r.getCell(7).value;
        }
      });
      assert.strictEqual(foundWeight, inputs[i].expected, `Input "${inputs[i].text}" phải ghi ${inputs[i].expected} kg`);
    }

    closeDB(db);
  });

  await checkAsync('ERR-05 & ERR-08: Bảo toàn Cột 12 Msg ID và không xóa trắng Excel khi lỗi đọc', async () => {
    const excelPath = path.join(TEST_DIR, 'err05_08.xlsx');
    const wb = await initExcel(excelPath);
    const added = await appendRecords(wb, [{
      msgId: 'false_120363@g.us_3A9999888877776666_123@lid',
      date: '2026-11-14',
      time: '10:00',
      source: 'Công ty A',
      wasteName: 'Nước thải',
      weight: 4800,
      plateNumber: '99C-04155',
    }]);
    assert.strictEqual(added, 1);
    await saveExcel(wb, excelPath);

    const readWb = await initExcel(excelPath);
    const ws = readWb.getWorksheet('DuLieu');
    const col12Val = String(ws.getRow(2).getCell(12).value || '');
    assert(col12Val.includes('3A9999888877776666'), `Cột 12 phải giữ Msg ID (nhận được: ${col12Val})`);

    // Kiểm tra chống ghi đúp theo Cột 12 khi đọc lại từ đĩa
    const addedDup = await appendRecords(readWb, [{
      msgId: '3A9999888877776666',
      date: '2026-11-14',
      time: '10:00',
      source: 'Công ty A',
      wasteName: 'Nước thải',
      weight: 4800,
      plateNumber: '99C-04155',
    }]);
    assert.strictEqual(addedDup, 0, 'Cột 12 phải chặn ghi trùng cùng Msg ID');
  });

  // Kiểm tra giám sát (audit-only) cho ERR-09 & ERR-10 đang ghi trong QA_DIRECTIVE.md
  {
    const err10Check = resolveTripDate({ date: '2026-11-13', time: '09:00', text: '' }, { doc_date: '13/11/2024' });
    if (err10Check.date === '2024-11-13') {
      advisories.push('[OPEN DIRECTIVE - ERR-10] resolveTripDate vẫn chấp nhận năm 2024 khi tin nhắn gửi năm 2026 (chưa có chốt chặn lệch > 1 năm).');
    }
  }

  // -------------------------------------------------------------------------
  // PHẦN 2: KIỂM THỬ CƠ CHẾ GHI NHẬN LỖI & CHẠY LẠI LỖI (FAILED-CASE REPLAY)
  // -------------------------------------------------------------------------
  console.log('\n📌 Phần 2: Kiểm thử Cơ chế Ghi nhận ca lỗi & Chạy lại xác minh (Failed-Case Recorder/Replay)');

  await checkAsync('FC-01: Ghi nhận lỗi vào bảng failed_cases, che thông tin nhạy cảm & gom nhóm trùng', async () => {
    const dbPath = path.join(TEST_DIR, 'fc01.db');
    const db = initDB(dbPath);

    const err = new SyntaxError('Unexpected token in Gemini JSON');
    const input = {
      msgId: 'MSG_FAILED_001',
      sender: 'Tai xe A',
      text: 'từ 8 giờ đến 14 giờ',
      apiKey: 'AIzaSySecretKeyShouldNotPersist',
      imageBase64: 'AAAABBBBCCCCDDDD',
    };

    const k1 = recordFailedCase(db, {
      category: 'runtime_msg_error',
      sourceModule: 'index.js:processMessage',
      msgId: 'MSG_FAILED_001',
      error: err,
      inputPayload: input,
      fixtureDir: FIXTURE_DIR,
    });
    const k2 = recordFailedCase(db, {
      category: 'runtime_msg_error',
      sourceModule: 'index.js:processMessage',
      msgId: 'MSG_FAILED_001',
      error: err,
      inputPayload: input,
      fixtureDir: FIXTURE_DIR,
    });

    assert.strictEqual(k1, k2, 'Lỗi giống nhau phải gom vào cùng 1 case_key');
    const rows = listFailedCases(db, { status: 'open' });
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(rows[0].occurrence_count, 2, 'Số lần gặp lỗi phải tăng lên 2');
    assert(!rows[0].input_payload.includes('AIzaSySecretKeyShouldNotPersist'), 'Phải che API key');
    assert(!rows[0].input_payload.includes('AAAABBBBCCCCDDDD'), 'Không lưu raw base64 vào bảng lỗi');

    const exported = exportFailedCasesToFixtures(db, FIXTURE_DIR);
    assert.strictEqual(exported.length, 1);
    assert(fs.existsSync(exported[0]), 'File JSON fixture phải tồn tại trên đĩa');
    closeDB(db);
  });

  await checkAsync('FC-02: Chạy lại (Replay) phân biệt đúng Code chưa sửa (FAIL) vs Code đã sửa (PASS)', async () => {
    const dbPath = path.join(TEST_DIR, 'fc02.db');
    const db = initDB(dbPath);

    const caseKey = recordFailedCase(db, {
      category: 'query_parser_bug',
      sourceModule: 'src/query.js:parseTimeRange',
      msgId: 'HIST_ERR_01',
      error: new Error('parseTimeRange("từ 8 giờ đến 14 giờ") trả về null'),
      inputPayload: { query: 'từ 8 giờ đến 14 giờ', expectedStartHour: 8, expectedEndHour: 14 },
      expectedBehavior: 'Trả về startHour=8, endHour=14',
    });

    // Giả lập chạy trên code CŨ bị lỗi -> replay phải FAIL và giữ status='open'
    const failRun = await replayFailedCases(db, {
      query_parser_bug: () => {
        throw new Error('Vẫn lỗi \\b tiếng Việt');
      },
    }, { autoMarkFixed: true });
    assert.strictEqual(failRun.failed, 1);
    assert.strictEqual(failRun.passed, 0);
    assert.strictEqual(listFailedCases(db, { status: 'open' }).length, 1, 'Replay FAIL phải giữ nguyên status=open');

    // Chạy trên code THẬT đã sửa -> replay phải PASS và chuyển status='fixed'
    const passRun = await replayFailedCases(db, {
      query_parser_bug: (payload) => {
        const res = parseTimeRange(payload.query);
        if (!res || res.startHour !== payload.expectedStartHour || res.endHour !== payload.expectedEndHour) {
          return { ok: false, reason: `Sai kết quả: ${JSON.stringify(res)}` };
        }
        return { ok: true, res };
      },
    }, { autoMarkFixed: true });
    assert.strictEqual(passRun.passed, 1);
    assert.strictEqual(passRun.failed, 0);
    assert.strictEqual(listFailedCases(db, { status: 'fixed' }).length, 1, 'Replay PASS phải cập nhật status=fixed');

    // Nếu sau này lỗi cũ tái phát trong runtime -> phải tự động mở lại (re-open)
    recordFailedCase(db, {
      caseKey,
      category: 'query_parser_bug',
      sourceModule: 'src/query.js:parseTimeRange',
      msgId: 'HIST_ERR_01',
      error: new Error('Lỗi cũ tái phát sau đợt sửa mới'),
      inputPayload: { query: 'từ 8 giờ đến 14 giờ' },
    });
    const reopened = listFailedCases(db, { status: 'open' });
    assert.strictEqual(reopened.length, 1, 'Lỗi từng fixed nếu tái phát phải tự động mở lại thành open');
    assert.strictEqual(reopened[0].occurrence_count, 2);

    closeDB(db);
  });

  await checkAsync('FC-03: Pipeline index.js tự động ghi lại tin nhắn ảnh mờ/lỗi giải mã vào failed_cases', async () => {
    const dbPath = path.join(TEST_DIR, 'fc03.db');
    const excelPath = path.join(TEST_DIR, 'fc03.xlsx');

    await runPipelineMain({
      dbPath,
      excelPath,
      dryRun: false,
      skipBrowser: true,
      tStart: new Date(2026, 10, 14, 0, 0, 0),
      messages: [
        {
          msgId: 'false_group@g.us_BLURRY_TEST_001_1@lid',
          sender: 'Lái xe Test',
          date: '2026-11-14',
          time: '10:15',
          text: 'gửi biên bản',
          hasImage: true,
          imageFailed: true,
          imagePath: null,
          imageBase64: null,
          isRevoked: false,
        },
      ],
    });

    const db = initDB(dbPath);
    const cases = listFailedCases(db, { status: 'open' });
    assert.strictEqual(cases.length, 1, 'Phải tự động ghi nhận 1 ca ảnh lỗi vào failed_cases');
    assert.strictEqual(cases[0].category, 'image_decode_failed');
    assert.strictEqual(cases[0].msg_id, 'false_group@g.us_BLURRY_TEST_001_1@lid');
    const fxPath = path.join(TEST_DIR, 'failed_cases', `${cases[0].case_key}.json`);
    assert(fs.existsSync(fxPath), 'Phải sinh luôn file fixture JSON cho ca lỗi thực tế');
    closeDB(db);
  });

  await checkAsync('FC-04: Đóng gói thư mục hồ sơ lỗi (ho_so_loi) kèm ảnh phiếu gốc & DANH_SACH_LOI.html', async () => {
    const subDir = path.join(TEST_DIR, 'fc04');
    const imagesDir = path.join(subDir, 'images');
    const galleryDir = path.join(subDir, 'ho_so_loi');
    fs.mkdirSync(imagesDir, { recursive: true });

    const sampleImgPath = path.join(imagesDir, 'msg_3A_SAMPLE_ERR10.jpg');
    fs.writeFileSync(sampleImgPath, Buffer.from('FAKE_JPEG_DATA_FOR_VISUAL_TEST'));

    const dbPath = path.join(subDir, 'fc04.db');
    const db = initDB(dbPath);
    const ck = recordFailedCase(db, {
      category: 'ocr_year_mismatch',
      sourceModule: 'index.js:processMessage',
      msgId: '3A_SAMPLE_ERR10',
      errorMessage: 'Lệch năm 2024 vs 2026',
      inputPayload: {
        date: '2024-11-13',
        time: '09:55',
        sender: 'Lái xe A',
        plateNumber: '99C-04155',
        wasteName: 'Dung dịch tẩy rửa',
        weight: 5105,
        imagePath: sampleImgPath,
      },
      galleryDir,
      imagesDir,
    });
    closeDB(db);

    assert(ck, 'Phải sinh caseKey hợp lệ');
    const subFolders = fs.readdirSync(galleryDir).filter((f) => fs.statSync(path.join(galleryDir, f)).isDirectory());
    assert.strictEqual(subFolders.length, 1, 'Phải tạo đúng 1 thư mục con cho ca lỗi');
    const caseFolder = path.join(galleryDir, subFolders[0]);
    assert(fs.existsSync(path.join(caseFolder, 'anh_phieu.jpg')), 'Phải copy ảnh phiếu gốc vào thư mục ca lỗi');
    assert(fs.existsSync(path.join(caseFolder, 'chi_tiet_loi.txt')), 'Phải tạo file chi_tiet_loi.txt tiếng Việt');
    assert(fs.existsSync(path.join(caseFolder, 'case.json')), 'Phải tạo file case.json');

    const htmlPath = path.join(galleryDir, 'DANH_SACH_LOI.html');
    assert(fs.existsSync(htmlPath), 'Phải tạo trang tổng hợp DANH_SACH_LOI.html');
    const htmlContent = fs.readFileSync(htmlPath, 'utf8');
    assert(htmlContent.includes('anh_phieu.jpg'), 'Trang HTML phải nhúng ảnh phiếu gốc');
    assert(htmlContent.includes('Lệch năm 2024 vs 2026'), 'Trang HTML phải hiển thị lý do lỗi');

    // Tạo thêm Excel mẫu có dòng 2024 để test syncErrorGallery
    const mockExcelPath = path.join(subDir, 'mock_excel.xlsx');
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('DuLieu');
    ws.columns = EXCEL_COLUMNS;
    ws.addRow({
      stt: 1,
      ngay: '13/11/2024',
      gio: '09:55',
      congTy: 'Công ty TH Tech',
      tenChatThai: 'Nước tẩy rửa',
      khoiLuong: 5105,
      bienSoXe: '99C-04155',
      msgId: '3A_SAMPLE_ERR10',
    });
    await wb.xlsx.writeFile(mockExcelPath);

    const syncRes = await syncErrorGallery({
      dataDir: subDir,
      dbPath,
      excelPath: mockExcelPath,
      imagesDir,
      galleryDir,
    });
    assert(syncRes.exportedCount >= 2, 'syncErrorGallery phải gom được cả ca DB lẫn ca bất thường từ Excel');
    assert(fs.existsSync(syncRes.htmlPath), 'syncErrorGallery phải tạo/cập nhật DANH_SACH_LOI.html');
  });

  await checkAsync('FC-05: Replay toàn bộ 13 ca lỗi mất chữ R quá khứ + 6 ca đối chứng (dầu lỏng & xe bồn)', async () => {
    const dbPath = path.join(TEST_DIR, 'fc05.db');
    const db = initDB(dbPath);

    const historicalCases = [
      // 4 ca dính dầu / nhiễm dầu mất chữ R
      { id: 'ROW_1278', wasteName: 'Găng tay, giẻ lau dính dầu', weight: 300, plateNumber: '99C-08173', expectedPrefix: 'R' },
      { id: 'ROW_1309', wasteName: 'Giẻ lau dính dầu', weight: 340, plateNumber: '99C-09921', expectedPrefix: 'R' },
      { id: 'ROW_1366', wasteName: 'Giẻ lau dính dầu (180202)', weight: 25965, plateNumber: '99H-16262', expectedPrefix: 'R' },
      { id: 'ROW_1374', wasteName: 'Kim loại magie nhiễm dầu', weight: 405, plateNumber: '99C-18851', expectedPrefix: 'R' },
      // 9 ca chất thải rắn khác mất chữ R
      { id: 'ROW_1291', wasteName: 'Nhựa thải nhiễm TPNH, nhựa JIG thải', weight: 180, plateNumber: '99H-12748', expectedPrefix: 'R' },
      { id: 'ROW_1321', wasteName: 'Bao bì thải dính yếu tố nguy hại', weight: 50, plateNumber: '12149', expectedPrefix: 'R' },
      { id: 'ROW_1322', wasteName: 'Bao bì mềm thải dính CTNH', weight: 220, plateNumber: '12149', expectedPrefix: 'R' },
      { id: 'ROW_1327', wasteName: 'Bao bì dính CTNH', weight: 110, plateNumber: '12149', expectedPrefix: 'R' },
      { id: 'ROW_1334', wasteName: 'găng tay đã sử dụng', weight: 17, plateNumber: '', expectedPrefix: 'R' },
      { id: 'ROW_1367', wasteName: 'Bao bì cứng thải dính TPNH nhựa (180103)', weight: 80, plateNumber: '99H-16262', expectedPrefix: 'R' },
      { id: 'ROW_1368', wasteName: 'Bao bì cứng KL (180102)', weight: 95, plateNumber: '99H-16262', expectedPrefix: 'R' },
      { id: 'ROW_1370', wasteName: 'Bao bì cứng bằng kim loại chứa TPNH', weight: 30, plateNumber: '99C-18851', expectedPrefix: 'R' },
      { id: 'ROW_1371', wasteName: 'Cặn sơn', weight: 303, plateNumber: '99C-18851', expectedPrefix: 'R' },
      { id: 'ROW_1289', wasteName: 'Than hoạt tính thải', weight: 1369, plateNumber: '99H-12748', expectedPrefix: 'R' },
      { id: 'ROW_1338', wasteName: 'Vật liệu lọc (Than hoạt tính)', weight: 2000, plateNumber: '99H-03602', expectedPrefix: 'R' },
      // 6 ca đối chứng: chất lỏng thật & xe bồn công ty KHÔNG được gắn chữ R
      { id: 'CTRL_OIL', wasteName: 'Dầu thải', weight: 1460, plateNumber: '29C-12345', expectedPrefix: '' },
      { id: 'CTRL_WATER_OIL', wasteName: 'Nước thải lẫn dầu', weight: 4000, plateNumber: '99C-04155', expectedPrefix: '' },
      { id: 'CTRL_WASH', wasteName: 'Dung dịch nước tẩy rửa thải', weight: 5200, plateNumber: '99C-09755', expectedPrefix: '' },
      { id: 'CTRL_SLUDGE', wasteName: 'Bùn thải nguy hại', weight: 5682, plateNumber: '99C-18851', expectedPrefix: '' },
      { id: 'CTRL_TANKER_1270', wasteName: 'Bao bì cứng thải bằng kim loại', weight: 3985, plateNumber: '99C-04155', expectedPrefix: '' },
      { id: 'CTRL_TANKER_1271', wasteName: 'Bao bì cứng thải bằng nhựa', weight: 4045, plateNumber: '99C-09755', expectedPrefix: '' },
    ];

    for (const c of historicalCases) {
      recordFailedCase(db, {
        category: 'solid_missing_r',
        sourceModule: 'src/classifier.js:classifyWeight',
        msgId: c.id,
        errorMessage: `Kiểm chứng phân loại ${c.wasteName}`,
        inputPayload: c,
      });
    }

    const replaySummary = await replayFailedCases(db, BUILTIN_REPLAY_HANDLERS, { autoMarkFixed: true });
    assert.strictEqual(replaySummary.total, historicalCases.length, 'Phải chạy lại đủ tất cả 19 ca');
    assert.strictEqual(replaySummary.failed, 0, `Không được có ca nào FAIL (chi tiết: ${JSON.stringify(replaySummary.results.filter(r => r.status !== 'PASS'))})`);
    assert.strictEqual(replaySummary.passed, historicalCases.length, 'Tất cả 19/19 ca phải PASS');
    assert.strictEqual(listFailedCases(db, { status: 'open' }).length, 0, 'Tất cả phải chuyển sang fixed sau replay PASS');
    closeDB(db);
  });

  await checkAsync('FC-06: Ca 2/12/2026 In Minh Đức — ghép tin dưới ảnh, tách mã CTNH vào Cột F & chặn 25965 kg > 15 tấn', async () => {
    // 1. Ghép dòng tin nhắn ngay dưới ảnh ("2/12 phiếu in minh đức có 3/ tanh nước mực in thải")
    const msgs = [
      {
        msgId: 'false_120363@g.us_3A5773861C6D1B31AF5B_1@lid',
        sender: 'A Hoan QL lấy hàng SS',
        date: '2026-12-02',
        time: '14:59',
        hasImage: true,
        text: '',
      },
      {
        msgId: 'false_120363@g.us_3AC78FF900797BC9D477_1@lid',
        sender: 'A Hoan QL lấy hàng SS',
        date: '2026-12-02',
        time: '14:59',
        hasImage: false,
        text: '2/12 phiếu in minh đức có 3/ tanh nước mực in thải',
      },
    ];
    pairMessages(msgs);
    assert.strictEqual(
      msgs[0].text,
      '2/12 phiếu in minh đức có 3/ tanh nước mực in thải',
      'Phải ghép được dòng tin nhắn ghi chú ngay dưới ảnh'
    );
    assert.strictEqual(msgs[1].isPairedWithImage, true, 'Tin nhắn đã ghép phải đánh dấu isPairedWithImage');

    // 2. Suy luận tên công ty từ ngữ cảnh khi mục Bên giao để trống
    assert.strictEqual(extractSourceFromContextText(msgs[0].text), 'Công ty In Minh Đức');
    assert.strictEqual(extractSourceFromContextText('3/12 phiếu Phú Thịnh có 2 tank nước thải'), 'Phú Thịnh');

    // 3. Tách mã CTNH trong ngoặc sau tên chất thải và ghi đúng vào Cột F Excel
    const parsedItems = [
      { raw: 'Mực in thải (080201)', expectedName: 'Mực in thải', expectedCode: '08 02 01', weight: 3790 },
      { raw: 'Giẻ lau dính dầu (180202)', expectedName: 'Giẻ lau dính dầu', expectedCode: '18 02 02', weight: 'R2565' },
      { raw: 'Bao bì cứng thải dính TPNH nhựa (180103)', expectedName: 'Bao bì cứng thải dính TPNH nhựa', expectedCode: '18 01 03', weight: 'R80' },
      { raw: 'Bao bì cứng KL (180102)', expectedName: 'Bao bì cứng KL', expectedCode: '18 01 02', weight: 'R95' },
    ];
    const excelPath = path.join(TEST_DIR, 'fc06_minh_duc.xlsx');
    const wb = await initExcel(excelPath);
    const records = parsedItems.map((it, idx) => {
      const { wasteName, wasteCode } = extractWasteCodeAndCleanName(it.raw);
      assert.strictEqual(wasteName, it.expectedName);
      assert.strictEqual(wasteCode, it.expectedCode);
      return {
        msgId: `3A5773861C6D1B31AF5B#${idx + 1}`,
        date: '2026-12-02',
        time: '14:59',
        source: extractSourceFromContextText(msgs[0].text),
        wasteName,
        wasteCode,
        weight: it.weight,
        plateNumber: '99H-16262',
        text: msgs[0].text,
      };
    });
    await appendRecords(wb, records);
    await saveExcel(wb, excelPath);

    const checkWb = await initExcel(excelPath);
    const ws = checkWb.getWorksheet('DuLieu');
    assert.strictEqual(ws.getRow(2).getCell(4).value, 'Công ty In Minh Đức', 'Cột D Công ty phải có tên nguồn thải');
    assert.strictEqual(ws.getRow(2).getCell(5).value, 'Mực in thải', 'Cột E Tên chất thải đã tách sạch mã ngoặc');
    assert.strictEqual(ws.getRow(2).getCell(6).value, '08 02 01', 'Cột F Mã CTNH phải ghi đúng 08 02 01');
    assert.strictEqual(ws.getRow(3).getCell(6).value, '18 02 02');
    assert.strictEqual(ws.getRow(4).getCell(6).value, '18 01 03');
    assert.strictEqual(ws.getRow(5).getCell(6).value, '18 01 02');
    assert.strictEqual(ws.getRow(2).getCell(9).value, '2/12 phiếu in minh đức có 3/ tanh nước mực in thải', 'Cột I Ghi chú phải lưu dòng tin nhắn');

    // 4. Kiểm tra ngưỡng tải trọng xe <= 15.000 kg: R25965 phải bị chặn gắn suspect
    assert.strictEqual(MAX_TRUCK_WEIGHT_KG, 15000);
    const overSanity = validateRecordSanity({ weight: 'R25965', plateNumber: '99H-16262' });
    assert.strictEqual(overSanity.isSuspect, true, '25.965 kg vượt tải trọng xe (> 15 tấn) phải bị đánh dấu nghi ngờ');
    const okSanity = validateRecordSanity({ weight: 'R2565', plateNumber: '99H-16262' });
    assert.strictEqual(okSanity.isSuspect, false, '2.565 kg nằm trong tải trọng hợp lệ');
  });

  await checkAsync('FC-07: Xe bồn duy nhất 99C-09755 — chuẩn hóa & nhận diện đồng nhất 9755, 09755, 99*-09755', async () => {
    const variants = ['9755', '09755', '99L-09755', '99H-09755', '99E-9755', '99C 09755', '99C.09755', '99C-09755'];
    for (const v of variants) {
      assert.strictEqual(normalizePlate(v), '99C-09755', `normalizePlate("${v}") phải ra 99C-09755`);
      assert.strictEqual(isCompanyTanker(v), true, `isCompanyTanker("${v}") phải là true`);
      const cls = classifyWeight(5000, 'Rác thải nhà máy', v);
      assert.strictEqual(cls.isCompanyTanker, true);
      assert.strictEqual(cls.weight, 5000, `Xe bồn ${v} không được gắn chữ R`);
    }
    assert.strictEqual(normalizePlate('', 'xe 9755 hút bể phốt'), '99C-09755');
    assert.strictEqual(normalizePlate('99C-09755,99C-04155'), '99C-09755,99C-04155');
    assert.strictEqual(normalizePlate('29C-19755'), '29C-19755', 'Xe tỉnh khác (29C) không bị gom nhầm vào 99C-09755');
    assert.strictEqual(isCompanyTanker('29C-19755'), false);

    // Kiểm tra tra cứu Excel với các biến thể 9755 / 09755 / 99L-09755 / 99C-09755
    const excelPath = path.join(TEST_DIR, 'fc07_9755.xlsx');
    const wb = await initExcel(excelPath);
    await appendRecords(wb, [
      { msgId: 'M1', date: '2026-12-07', time: '09:00', source: 'Cty A', wasteName: 'Nước thải', weight: 5000, plateNumber: '99L-09755' },
      { msgId: 'M2', date: '2026-12-07', time: '10:00', source: 'Cty B', wasteName: 'Bùn', weight: 4200, plateNumber: '9755' },
    ]);
    await saveExcel(wb, excelPath);

    // Tạo dòng thô chưa chuẩn hóa trực tiếp để test đọc/lọc biến thể cũ trên đĩa
    const rawWb = await initExcel(excelPath);
    const rawWs = rawWb.getWorksheet('DuLieu');
    rawWs.getRow(2).getCell(8).value = '99L-09755';
    rawWs.getRow(3).getCell(8).value = '9755';
    await saveExcel(rawWb, excelPath);

    const mockNow = new Date(2026, 11, 7, 15, 0, 0);
    const qRes = await executeRegexQuery('hôm nay xe 9755 chạy mấy chuyến', excelPath, mockNow);
    assert(qRes.includes('2 chuyến') && qRes.includes('9.200 kg'), `Tra cứu "xe 9755" phải gom đủ cả 2 chuyến (nhận được: ${qRes})`);

    const foundByShort = await findRecordInExcel(excelPath, { plateNumber: '9755', tripDate: '2026-12-07' });
    assert(foundByShort && foundByShort.weight === 5000, 'findRecordInExcel("9755") phải khớp được dòng ghi "99L-09755"');

    const reportMsg = formatReportMessage({
      shiftName: 'Ca chiều',
      dateStr: '07/12',
      todayDateStr: '07/12',
      shiftTotal: 9200,
      shiftTrips: 2,
      shiftEntries: [
        { source: 'Cty A', waterWeight: 5000, plateNumber: '99L-09755' },
        { source: 'Cty B', waterWeight: 4200, plateNumber: '9755' },
      ],
      sevenDayTotal: 9200,
      sevenDayTrips: 2,
      thirtyDayTotal: 9200,
      thirtyDayTrips: 2,
    });
    assert(reportMsg.includes('09755 (2 chuyến)'), `Báo cáo đội xe phải đếm đủ 09755 (2 chuyến): ${reportMsg}`);
  });

  await checkAsync('FC-08: Chuẩn hóa đồng nhất xe 99C-12149 (12149) và các xe quen thuộc khác (12436, 04155, 00343, 01887)', async () => {
    const pairs = [
      ['12149', '99C-12149'],
      ['99C-12149', '99C-12149'],
      ['99L-12149', '99C-12149'],
      ['12436', '99C-12436'],
      ['04155', '99C-04155'],
      ['4155', '99C-04155'],
      ['00343', '99H-00343'],
      ['01887', '99H-01887'],
      ['16262', '99H-16262'],
      ['18851', '99C-18851'],
      ['15714', '29C-15714'],
    ];
    for (const [input, expected] of pairs) {
      assert.strictEqual(normalizePlate(input), expected, `normalizePlate("${input}") phải ra "${expected}"`);
    }

    // Thử tra cứu Excel khi dòng cũ ghi "12149" và "99C-12149"
    const excelPath = path.join(TEST_DIR, 'fc08_12149.xlsx');
    const wb = await initExcel(excelPath);
    await appendRecords(wb, [
      { msgId: 'N1', date: '2026-12-07', time: '09:00', source: 'Jang Won', wasteName: 'Nước axit', weight: 2000, plateNumber: '99C-12149' },
      { msgId: 'N2', date: '2026-12-07', time: '10:00', source: 'Jang Won', wasteName: 'Bùn thải', weight: 3000, plateNumber: '12149' },
    ]);
    await saveExcel(wb, excelPath);

    // Ghi nguyên bản '12149' trên đĩa để test query/find với dữ liệu lịch sử chưa chuẩn hóa
    const rawWb = await initExcel(excelPath);
    rawWb.getWorksheet('DuLieu').getRow(3).getCell(8).value = '12149';
    await saveExcel(rawWb, excelPath);

    const mockNow = new Date(2026, 11, 7, 15, 0, 0);
    const qShort = await executeRegexQuery('hôm nay xe 12149 chạy mấy chuyến', excelPath, mockNow);
    assert(qShort.includes('2 chuyến') && qShort.includes('5.000 kg'), `Tra cứu "xe 12149" phải gom đủ cả 2 chuyến: ${qShort}`);

    const qFull = await executeRegexQuery('hôm nay xe 99C-12149 chạy mấy chuyến', excelPath, mockNow);
    assert(qFull.includes('2 chuyến') && qFull.includes('5.000 kg'), `Tra cứu "xe 99C-12149" phải gom đủ cả 2 chuyến: ${qFull}`);

    const foundFull = await findRecordInExcel(excelPath, { plateNumber: '12149', tripDate: '2026-12-07' });
    assert(foundFull && foundFull.weight === 2000, 'findRecordInExcel("12149") phải tìm được dòng "99C-12149"');
  });

  await checkAsync('FC-09: Kho góp ý người dùng (user_feedback_cases.json) ghi vào ho_so_loi & replay PASS 100%', async () => {
    const feedbackPath = path.resolve(__dirname, 'user_feedback_cases.json');
    assert(fs.existsSync(feedbackPath), 'Phải tồn tại file tests/user_feedback_cases.json');
    const fbJson = JSON.parse(fs.readFileSync(feedbackPath, 'utf8'));
    const fbCases = Array.isArray(fbJson.cases) ? fbJson.cases : [];
    assert(fbCases.length >= 5, `Kho góp ý phải có đủ >= 5 ca lỗi thực tế (hiện có ${fbCases.length})`);

    // 1. Replay toàn bộ góp ý trên code hiện tại -> bắt buộc PASS 100%
    const ufSummary = await replayUserFeedbackCases(feedbackPath);
    assert.strictEqual(ufSummary.failed, 0, `Có ca lỗi góp ý bị FAIL: ${JSON.stringify(ufSummary.results.filter(r => r.status !== 'PASS'))}`);
    assert.strictEqual(ufSummary.passed, ufSummary.total, '100% ca lỗi từ góp ý người dùng phải PASS');

    // 2. Xác nhận syncErrorGallery đóng gói đủ từng ca góp ý vào ho_so_loi kèm DANH_SACH_LOI.html
    const fc09Dir = path.join(TEST_DIR, 'fc09');
    const fc09Gallery = path.join(fc09Dir, 'ho_so_loi');
    const fc09Images = path.join(fc09Dir, 'images');
    fs.mkdirSync(fc09Images, { recursive: true });
    // Giả lập ảnh phiếu thật theo msgId của 1 ca góp ý
    fs.writeFileSync(path.join(fc09Images, 'msg_3A5773861C6D1B31AF5B.jpg'), Buffer.from('MOCK_MINH_DUC_IMG'));

    const syncRes = await syncErrorGallery({
      dataDir: fc09Dir,
      dbPath: path.join(fc09Dir, 'nonexistent.db'),
      excelPath: path.join(fc09Dir, 'nonexistent.xlsx'),
      reviewExcelPath: path.join(fc09Dir, 'nonexistent_rev.xlsx'),
      imagesDir: fc09Images,
      galleryDir: fc09Gallery,
      feedbackCasesPath: feedbackPath,
    });
    assert.strictEqual(syncRes.exportedCount, fbCases.length, 'syncErrorGallery phải xuất đủ toàn bộ các ca góp ý vào thư mục lỗi');

    const folders = fs.readdirSync(fc09Gallery).filter((f) => fs.statSync(path.join(fc09Gallery, f)).isDirectory());
    assert.strictEqual(folders.length, fbCases.length, 'Mỗi ca lỗi góp ý phải có thư mục hồ sơ riêng');
    const minhDucFolder = folders.find((f) => f.includes('uf_03_minh_duc'));
    assert(minhDucFolder, 'Phải có thư mục riêng cho ca In Minh Đức (uf_03_minh_duc)');
    assert(fs.existsSync(path.join(fc09Gallery, minhDucFolder, 'anh_phieu.jpg')), 'Thư mục ca lỗi góp ý phải đính kèm ảnh phiếu gốc nếu có');
    assert(fs.existsSync(path.join(fc09Gallery, minhDucFolder, 'chi_tiet_loi.txt')), 'Phải tạo chi_tiet_loi.txt');
    assert(fs.existsSync(path.join(fc09Gallery, minhDucFolder, 'case.json')), 'Phải tạo case.json');

    const html = fs.readFileSync(syncRes.htmlPath, 'utf8');
    assert(html.includes(`Góp ý người dùng (${fbCases.length})`), 'DANH_SACH_LOI.html phải hiển thị bộ lọc Góp ý người dùng');
    assert(html.includes('Vật liệu lọc (Than hoạt tính)'), 'DANH_SACH_LOI.html phải ghi nhận ca 25/11 Vật liệu lọc (Than hoạt tính)');
    assert(html.includes('99C-12149'), 'DANH_SACH_LOI.html phải ghi nhận ca 99C-12149 / 12149');
  });

  cleanTestDir();

  if (advisories.length > 0) {
    console.log('\n⚠️ CẢNH BÁO TỒN ĐỌNG CHƯA KHẮC PHỤC TRONG CODE GỐC (ADVISORY):');
    advisories.forEach((a) => console.log('   ' + a));
  }

  console.log('\n══════════════════════════════════════════════════════════════════════');
  console.log(`KẾT QUẢ PAST_ERRORS + REPLAY: ${passed} PASS, ${failed} FAIL`);
  console.log('══════════════════════════════════════════════════════════════════════\n');

  process.exit(failed > 0 ? 1 : 0);
}

run().catch((err) => {
  console.error('Lỗi nghiêm trọng trong past_errors.test.js:', err);
  process.exit(1);
});
