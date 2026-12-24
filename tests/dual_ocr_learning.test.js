// tests/dual_ocr_learning.test.js
// Kiểm thử tự động cơ chế Đối chiếu chéo 2 mô hình (Dual-OCR) & Học từ các lần người dùng sửa lỗi

import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import ExcelJS from 'exceljs';
import {
  initDB,
  close as closeDB,
  markProcessed,
  recordOcrCorrection,
  getRelevantOcrCorrections,
  findOcrConfusionMatch,
  createPendingConfirmation,
} from '../src/database.js';
import {
  buildCorrectionFewShotParts,
  callSecondOcrModel,
  crossVerifyRecordsWithSecondOcr,
  processMessage,
} from '../src/processor.js';
import { initExcel, appendRecords, saveExcel, getWorkingWorksheet } from '../src/excel.js';
import {
  sendConfirmationToTelegram,
  handleConfirmationCallback,
  handleCustomConfirmationText,
} from '../src/confirmation.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const TEST_DIR = path.resolve(__dirname, 'temp_dual_ocr');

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
  console.log('KIỂM THỬ DUAL-OCR ĐỐI CHIẾU CHÉO & HỌC TỪ LẦN NGƯỜI DÙNG SỬA');
  console.log('======================================================================\n');

  cleanTestDir();

  // 1. SQLite ocr_corrections & xếp hạng ưu tiên theo người gửi
  await runTest('1.1. recordOcrCorrection tự liên kết ảnh/lái xe, chống trùng & ưu tiên mẫu cùng người gửi', () => {
    const dbPath = path.join(TEST_DIR, 'learning.db');
    const sampleImg = path.join(TEST_DIR, 'sample_4000.jpg');
    assertTestPathSafety(dbPath);
    fs.writeFileSync(sampleImg, Buffer.alloc(300, 0xff));

    const db = initDB(dbPath);
    markProcessed(db, 'MSG_CUONG_1', {
      groupName: 'Sao sáng - nước thải về cty',
      sender: 'Cương Thêm Sao Sáng',
      date: '2026-12-11',
      time: '09:58',
      wasteName: 'Nước thải lẫn dầu',
      weight: 4100,
      plateNumber: '99C-12436',
      status: 'done',
      image_path: sampleImg,
      has_image: 1,
    });

    const id1 = recordOcrCorrection(db, {
      msgId: 'MSG_CUONG_1',
      source: 'Công ty TNHH Da all Vina',
      wasteName: 'Nước thải lẫn dầu',
      plateNumber: '99C-12436',
      aiWrongWeight: '4100',
      correctedWeight: '4000',
      note: 'Số 0 viết hẹp nhìn như 1',
    });
    assert.ok(id1 > 0);

    // Ghi trùng -> tăng hit_count, không tạo dòng trùng
    const id1Dup = recordOcrCorrection(db, {
      msgId: 'MSG_CUONG_1',
      aiWrongWeight: '4100',
      correctedWeight: '4000',
    });
    assert.strictEqual(id1Dup, id1);

    // Thêm 1 mẫu của lái xe khác
    recordOcrCorrection(db, {
      msgId: 'MSG_OTHER',
      sender: 'Lái xe B',
      source: 'Cty Khác',
      aiWrongWeight: '5100',
      correctedWeight: '5000',
    });

    const rel = getRelevantOcrCorrections(db, { sender: 'Cương Thêm Sao Sáng', limit: 2 });
    assert.strictEqual(rel.length, 2);
    assert.strictEqual(rel[0].sender, 'Cương Thêm Sao Sáng');
    assert.strictEqual(rel[0].image_path, sampleImg);
    assert.strictEqual(rel[0].hit_count, 2);

    const conf = findOcrConfusionMatch(db, { sender: 'Cương Thêm Sao Sáng', weight: 4100 });
    assert.ok(conf && conf.corrected_weight === '4000');
    closeDB(db);
  });

  // 2. buildCorrectionFewShotParts & processMessage kèm mẫu ảnh học được
  await runTest('2.1. processMessage tự đính kèm ảnh mẫu kinh nghiệm vào prompt và so khớp 2 mô hình (khớp -> ghi, lệch -> hỏi Telegram)', async () => {
    const dbPath = path.join(TEST_DIR, 'dual_ocr.db');
    const sampleImg = path.join(TEST_DIR, 'sample_prev.jpg');
    assertTestPathSafety(dbPath);
    fs.writeFileSync(sampleImg, Buffer.alloc(300, 0xaa));

    const db = initDB(dbPath);
    recordOcrCorrection(db, {
      msgId: 'MSG_PREV',
      sender: 'Cương Thêm Sao Sáng',
      source: 'Công ty TNHH Da all Vina',
      imagePath: sampleImg,
      aiWrongWeight: '4100',
      correctedWeight: '4000',
      note: 'Số 0 viết hẹp',
    });

    const partsCheck = buildCorrectionFewShotParts(getRelevantOcrCorrections(db, { sender: 'Cương Thêm Sao Sáng' }));
    assert.strictEqual(partsCheck.parts.length, 2, 'Phải đính kèm 1 text + 1 inlineData ảnh mẫu');
    assert.ok(partsCheck.textNotes.includes('4100') && partsCheck.textNotes.includes('4000'));

    const origFetch = global.fetch;
    let capturedGeminiParts = null;
    try {
      // Mock Gemini Model 1 trả 4100 kg
      global.fetch = async (_url, init) => {
        const body = JSON.parse(init.body);
        capturedGeminiParts = body.contents[0].parts;
        return {
          ok: true,
          json: async () => ({
            candidates: [{
              content: {
                parts: [{
                  text: JSON.stringify({
                    is_waste_document: true,
                    visual_row_count: 1,
                    entries: [{
                      waste_name: 'Nước thải lẫn dầu',
                      source: 'Công ty TNHH Da all Vina',
                      weight_kg: 4100,
                      plate_number: '99C-12436',
                      doc_type: 'Biên bản',
                    }],
                  }),
                }],
              },
            }],
          }),
        };
      };

      const msg = {
        msgId: 'MSG_NEW_1',
        sender: 'Cương Thêm Sao Sáng',
        date: '2026-12-11',
        time: '10:30',
        text: '11/12 xe 12436 hút nước thải lẫn dầu',
        hasImage: true,
        imageBase64: Buffer.from('fake_new_image').toString('base64'),
      };

      // Case A: Model 2 cũng đọc 4100 -> khớp -> KHÔNG hỏi Telegram
      const resAgree = await processMessage(msg, {
        db,
        enableDualOcr: true,
        dualOcrFn: async () => ({
          provider: 'groq',
          model: 'llama-4-scout',
          entries: [{ weight_kg: 4100, plate_number: '99C-12436' }],
        }),
      });
      assert.ok(Array.isArray(capturedGeminiParts) && capturedGeminiParts.length >= 4, 'Payload gửi Gemini phải gồm prompt + ảnh mẫu + ảnh mới');
      assert.strictEqual(resAgree.records[0].needsConfirmation, false);
      assert.strictEqual(resAgree.records[0].weight, 4100);

      // Case B: Model 2 đọc 4000 -> lệch (4100 vs 4000) -> CHẶN và hỏi Telegram
      const resDisagree = await processMessage(msg, {
        db,
        enableDualOcr: true,
        dualOcrFn: async () => ({
          provider: 'groq',
          model: 'llama-4-scout',
          entries: [{ weight_kg: 4000, plate_number: '99C-12436' }],
        }),
      });
      assert.strictEqual(resDisagree.records[0].needsConfirmation, true);
      assert.strictEqual(resDisagree.records[0].suspect, true);
      assert.strictEqual(resDisagree.records[0].rawWeight, 4100);
      assert.strictEqual(resDisagree.records[0].proposedWeight, 4000);
      assert.ok(resDisagree.records[0].confirmationReason.includes('Hai mô hình AI đọc lệch nhau'));

      // Case C: Model 2 trả null (mất kết nối mô hình 2), nhưng số 4100 trùng mẫu từng sửa thành 4000 -> vẫn chặn hỏi
      const resConfusion = await processMessage(msg, {
        db,
        enableDualOcr: true,
        dualOcrFn: async () => null,
      });
      assert.strictEqual(resConfusion.records[0].needsConfirmation, true);
      assert.strictEqual(resConfusion.records[0].proposedWeight, 4000);
      assert.ok(resConfusion.records[0].confirmationReason.includes('Trùng mẫu số AI từng đọc nhầm'));
    } finally {
      global.fetch = origFetch;
      closeDB(db);
    }
  });

  // 3. Telegram confirmation dual-choice + tự học khi bấm nút & khi nhắn "sửa xe ..."
  await runTest('3.1. Duyệt lệch 2 mô hình trên Telegram ghi đúng Excel và tự lưu kinh nghiệm vào ocr_corrections', async () => {
    const dbPath = path.join(TEST_DIR, 'tg_learn.db');
    const excelPath = path.join(TEST_DIR, 'tg_learn.xlsx');
    assertTestPathSafety(dbPath);
    assertTestPathSafety(excelPath);

    const db = initDB(dbPath);
    const sent = [];
    const mockBot = {
      sendMessage: async (_cid, text, opts) => {
        sent.push({ text, opts });
        return { message_id: sent.length };
      },
      answerCallbackQuery: async () => ({ ok: true }),
    };

    const pendingId = await sendConfirmationToTelegram(mockBot, '7575292185', {
      msgId: 'MSG_DUAL_1',
      date: '2026-12-11',
      time: '10:30',
      wasteName: 'Nước thải lẫn dầu',
      source: 'Công ty TNHH Da all Vina',
      plateNumber: '99C-12436',
      rawWeight: 4100,
      proposedWeight: 4000,
      sender: 'Cương Thêm Sao Sáng',
      reason: 'Hai mô hình AI đọc lệch nhau: AI1 đọc 4.100 kg | AI2 (llama-4-scout) đọc 4.000 kg',
    }, db);

    assert.ok(sent[0].text.includes('ĐỐI CHIẾU CHÉO PHÁT HIỆN LỆCH SỐ'));
    const kbTexts = sent[0].opts.reply_markup.inline_keyboard.flat().map((b) => b.text);
    assert.ok(kbTexts.some((t) => t.includes('4.000 kg')) && kbTexts.some((t) => t.includes('4.100 kg')));

    // Người dùng chọn 4.000 kg (conf_appr)
    const ok = await handleConfirmationCallback(
      mockBot,
      { data: `conf_appr:${pendingId}`, message: { chat: { id: '7575292185' } } },
      db,
      excelPath
    );
    assert.strictEqual(ok, true);

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(excelPath);
    const ws = getWorkingWorksheet(wb);
    assert.strictEqual(ws.getRow(2).getCell(7).value, 4000);

    const learned = getRelevantOcrCorrections(db, { sender: 'Cương Thêm Sao Sáng' });
    assert.strictEqual(learned.length, 1);
    assert.strictEqual(learned[0].ai_wrong_weight, '4100');
    assert.strictEqual(learned[0].corrected_weight, '4000');
    closeDB(db);
  });

  await runTest('3.2. Nhắn "sửa xe 12436 thành 4000 kg" sửa đúng dòng mới nhất (4100->4000) và lưu bộ nhớ học lỗi', async () => {
    const dbPath = path.join(TEST_DIR, 'direct_edit.db');
    const excelPath = path.join(TEST_DIR, 'direct_edit.xlsx');
    const sampleImg = path.join(TEST_DIR, 'msg_AC09.jpg');
    assertTestPathSafety(dbPath);
    assertTestPathSafety(excelPath);
    fs.writeFileSync(sampleImg, Buffer.alloc(300, 0xbb));

    const wb = await initExcel(excelPath);
    await appendRecords(wb, [
      { msgId: 'OLD_12436', date: '2026-12-10', time: '15:01', source: 'Cty Cũ', wasteName: 'Nước bể phốt', weight: 6400, plateNumber: '99C-12436' },
      { msgId: 'NEW_12436', date: '2026-12-11', time: '09:58', source: 'Công ty TNHH Da all Vina', wasteName: 'Nước thải lẫn dầu', weight: 4100, plateNumber: '99C-12436' },
    ]);
    await saveExcel(wb, excelPath);

    const db = initDB(dbPath);
    markProcessed(db, 'NEW_12436', {
      sender: 'Cương Thêm Sao Sáng',
      date: '2026-12-11',
      time: '09:58',
      wasteName: 'Nước thải lẫn dầu',
      weight: 4100,
      plateNumber: '99C-12436',
      status: 'done',
      image_path: sampleImg,
      has_image: 1,
    });

    const replies = [];
    const mockBot = {
      sendMessage: async (_cid, text) => {
        replies.push(text);
        return { message_id: replies.length };
      },
    };

    const handled = await handleCustomConfirmationText(
      mockBot,
      { chat: { id: '7575292185' }, text: 'sửa xe 12436 thành 4000 kg' },
      db,
      excelPath
    );
    assert.strictEqual(handled, true);

    const wbAfter = new ExcelJS.Workbook();
    await wbAfter.xlsx.readFile(excelPath);
    const wsAfter = getWorkingWorksheet(wbAfter);
    assert.strictEqual(wsAfter.getRow(2).getCell(7).value, 6400, 'Dòng cũ hôm qua phải giữ nguyên 6400');
    assert.strictEqual(wsAfter.getRow(3).getCell(7).value, 4000, 'Dòng mới nhất hôm nay phải sửa thành 4000');
    assert.ok(replies[0].includes('bộ nhớ kinh nghiệm'));

    const learned = getRelevantOcrCorrections(db, { sender: 'Cương Thêm Sao Sáng' });
    assert.strictEqual(learned.length, 1);
    assert.strictEqual(learned[0].ai_wrong_weight, '4100');
    assert.strictEqual(learned[0].corrected_weight, '4000');
    assert.strictEqual(learned[0].image_path, sampleImg);
    closeDB(db);
  });

  // 4. callSecondOcrModel cho Groq / OpenRouter free tier
  await runTest('4.1. callSecondOcrModel gọi đúng chuẩn Groq/OpenRouter và bỏ qua an toàn khi lỗi HTTP 429', async () => {
    const origFetch = global.fetch;
    try {
      let calledUrl = '';
      let calledAuth = '';
      global.fetch = async (url, init) => {
        calledUrl = url;
        calledAuth = init.headers.Authorization;
        return {
          ok: true,
          json: async () => ({
            choices: [{ message: { content: '{"entries":[{"weight_kg":4000,"plate_number":"99C-12436"}]}' } }],
          }),
        };
      };

      const res = await callSecondOcrModel({
        imageBase64: 'YWJj',
        cfg: {
          SECOND_OCR_PROVIDER: 'groq',
          SECOND_OCR_API_KEY: 'gsk_test_key',
          SECOND_OCR_MODEL: '',
        },
      });
      assert.strictEqual(calledUrl, 'https://api.groq.com/openai/v1/chat/completions');
      assert.strictEqual(calledAuth, 'Bearer gsk_test_key');
      assert.strictEqual(res.entries[0].weight_kg, 4000);

      // Lỗi 429 -> trả null an toàn không ném exception làm sập pipeline
      global.fetch = async () => ({ ok: false, status: 429, text: async () => 'rate limited' });
      const errRes = await callSecondOcrModel({
        imageBase64: 'YWJj',
        cfg: { SECOND_OCR_PROVIDER: 'openrouter', SECOND_OCR_API_KEY: 'or_test' },
      });
      assert.strictEqual(errRes, null);
    } finally {
      global.fetch = origFetch;
    }
  });

  // 5. Phiếu nhiều dòng cùng biển số xe (Jang Won & Shining Star 23/12)
  await runTest('5.1. Dual-OCR ghép đúng theo từng tên chất thải trên phiếu nhiều dòng cùng biển số (không ghép nhầm vào dòng 1)', async () => {
    const jangWonAi1 = [
      { msgId: 'JW_2312', wasteName: 'Giẻ lau dính TPNH', weight: 'R550', plateNumber: '99H-02090', needsConfirmation: false, suspect: false },
      { msgId: 'JW_2312', wasteName: 'Cặn sơn', weight: 'R305', plateNumber: '99H-02090', needsConfirmation: false, suspect: false },
      { msgId: 'JW_2312', wasteName: 'Bùn thải nguy hại', weight: 4726, plateNumber: '99H-02090', needsConfirmation: false, suspect: false },
      { msgId: 'JW_2312', wasteName: 'Nhựa thải nhiễm TPNH, nhựa JIG thải', weight: 'R175', plateNumber: '99H-02090', needsConfirmation: false, suspect: false },
      { msgId: 'JW_2312', wasteName: 'Nước axit tẩy thải', weight: 1550, plateNumber: '99H-02090', needsConfirmation: false, suspect: false },
      { msgId: 'JW_2312', wasteName: 'Kim loại magie nhiễm dầu', weight: 'R726', plateNumber: '99H-02090', needsConfirmation: false, suspect: false },
    ];

    // Kịch bản A: AI2 chỉ đọc ra dòng đầu tiên (550 kg) -> không được chặn giả 5 dòng sau
    const jwSingle = jangWonAi1.map((r) => ({ ...r }));
    await crossVerifyRecordsWithSecondOcr(
      jwSingle,
      { msgId: 'JW_2312', text: '', sender: 'Dũng sứt Lấy Hàng Sao Sáng' },
      { enableDualOcr: true, dualOcrFn: async () => ({ model: 'gemini-2.5-pro', entries: [{ waste_name: 'Giẻ lau dính TPNH', weight_kg: 550, plate_number: '99H-02090' }] }) }
    );
    assert.strictEqual(jwSingle.filter((r) => r.needsConfirmation).length, 0);

    // Kịch bản B: AI2 đọc đủ 6 dòng (và đọc đúng Kim loại magie = 226 thay vì 726) -> chỉ chặn duy nhất dòng Kim loại magie
    const jwFull = jangWonAi1.map((r) => ({ ...r }));
    await crossVerifyRecordsWithSecondOcr(
      jwFull,
      { msgId: 'JW_2312', text: '', sender: 'Dũng sứt Lấy Hàng Sao Sáng' },
      {
        enableDualOcr: true,
        dualOcrFn: async () => ({
          model: 'gemini-2.5-pro',
          entries: [
            { waste_name: 'Giẻ lau dính TPNH', weight_kg: 550, plate_number: '99H-02090' },
            { waste_name: 'Cặn sơn', weight_kg: 305, plate_number: '' },
            { waste_name: 'Bùn thải nguy hại', weight_kg: 4726, plate_number: '' },
            { waste_name: 'Nhựa thải nhiễm TPNH, nhựa JIG thải', weight_kg: 175, plate_number: '' },
            { waste_name: 'Nước axit tẩy thải', weight_kg: 1550, plate_number: '' },
            { waste_name: 'Kim loại magie nhiễm dầu', weight_kg: 226, plate_number: '' },
          ],
        }),
      }
    );
    const jwFlagged = jwFull.filter((r) => r.needsConfirmation);
    assert.strictEqual(jwFlagged.length, 1);
    assert.strictEqual(jwFlagged[0].wasteName, 'Kim loại magie nhiễm dầu');
    assert.strictEqual(jwFlagged[0].rawWeight, 726);
    assert.strictEqual(jwFlagged[0].proposedWeight, 226);

    // Kịch bản C: Shining Star 2 dòng (5000 + R245) cùng xe 99C-08173 -> cả 2 khớp, không chặn
    const ssRecs = [
      { msgId: 'SS_2312', wasteName: 'Nước mực in thải', weight: 5000, plateNumber: '99C-08173', needsConfirmation: false, suspect: false },
      { msgId: 'SS_2312', wasteName: 'Giẻ lau dính dầu', weight: 'R245', plateNumber: '99C-08173', needsConfirmation: false, suspect: false },
    ];
    await crossVerifyRecordsWithSecondOcr(
      ssRecs,
      { msgId: 'SS_2312', text: '', sender: 'A Hoan QL lấy hàng SS' },
      {
        enableDualOcr: true,
        dualOcrFn: async () => ({
          model: 'gemini-2.5-pro',
          entries: [
            { waste_name: 'Nước mực in thải', weight_kg: 5000, plate_number: '99C-08173' },
            { waste_name: 'Giẻ lau dính dầu', weight_kg: 245, plate_number: '' },
          ],
        }),
      }
    );
    assert.strictEqual(ssRecs.filter((r) => r.needsConfirmation).length, 0);
  });

  await runTest('5.2. Phiếu nhiều dòng tạo riêng pending_confirmations cho từng chất thải và duyệt Telegram không bị chặn ghi đè', async () => {
    const dbPath = path.join(TEST_DIR, 'multi_pending.db');
    const excelPath = path.join(TEST_DIR, 'multi_pending.xlsx');
    assertTestPathSafety(dbPath);
    assertTestPathSafety(excelPath);

    const wb = await initExcel(excelPath);
    await appendRecords(wb, [
      {
        msgId: 'SS_MULTI_1',
        date: '2026-12-23',
        time: '17:40',
        source: 'C.T.Y Shining Star',
        wasteName: 'Nước mực in thải',
        weight: 5000,
        plateNumber: '99C-08173',
      },
    ]);
    await saveExcel(wb, excelPath);

    const db = initDB(dbPath);
    const id1 = createPendingConfirmation(db, {
      msgId: 'SS_MULTI_1',
      date: '2026-12-23',
      time: '17:40',
      wasteName: 'Giẻ lau dính dầu',
      source: 'C.T.Y Shining Star',
      plateNumber: '99C-08173',
      rawWeight: '245',
      proposedWeight: '245',
      reason: 'Hai mô hình AI đọc lệch nhau',
    });
    const id1Dup = createPendingConfirmation(db, {
      msgId: 'SS_MULTI_1',
      date: '2026-12-23',
      time: '17:40',
      wasteName: 'Giẻ lau dính dầu',
      source: 'C.T.Y Shining Star',
      plateNumber: '99C-08173',
      rawWeight: '245',
      proposedWeight: '245',
      reason: 'Hai mô hình AI đọc lệch nhau',
    });
    const id2 = createPendingConfirmation(db, {
      msgId: 'SS_MULTI_1',
      date: '2026-12-23',
      time: '17:40',
      wasteName: 'Cặn sơn',
      source: 'C.T.Y Shining Star',
      plateNumber: '99C-08173',
      rawWeight: '305',
      proposedWeight: '305',
      reason: 'Hai mô hình AI đọc lệch nhau',
    });
    assert.strictEqual(id1Dup, id1, 'Cùng msgId + cùng chất thải + cùng biển số phải dedup');
    assert.notStrictEqual(id2, id1, 'Cùng msgId nhưng khác chất thải PHẢI tạo pending riêng');

    const mockBot = {
      sendMessage: async () => ({ message_id: 1 }),
      answerCallbackQuery: async () => ({ ok: true }),
    };

    const ok1 = await handleConfirmationCallback(
      mockBot,
      { data: `conf_appr:${id1}`, message: { chat: { id: '7575292185' } } },
      db,
      excelPath
    );
    const ok2 = await handleConfirmationCallback(
      mockBot,
      { data: `conf_appr:${id2}`, message: { chat: { id: '7575292185' } } },
      db,
      excelPath
    );
    assert.strictEqual(ok1, true);
    assert.strictEqual(ok2, true);

    const wbAfter = new ExcelJS.Workbook();
    await wbAfter.xlsx.readFile(excelPath);
    const wsAfter = getWorkingWorksheet(wbAfter);
    assert.strictEqual(wsAfter.rowCount, 4, `Phải có 1 header + 3 dòng dữ liệu, thực tế=${wsAfter.rowCount}`);
    closeDB(db);
  });

  console.log('\n======================================================================');
  console.log(`KẾT QUẢ KIỂM THỬ DUAL-OCR & LEARNING: ${passCount} PASS, ${failCount} FAIL`);
  console.log('======================================================================');
  if (failCount > 0) process.exit(1);
}

main().catch((err) => {
  console.error('💥 Lỗi chạy suite kiểm thử:', err);
  process.exit(1);
});
