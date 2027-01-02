// tests/replay_failed_cases.js
// Công cụ CLI độc lập dùng để chạy lại (replay) toàn bộ các ca lỗi đã ghi nhận trong SQLite hoặc thư mục fixture

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { initDB, close as closeDB } from '../src/database.js';
import { listFailedCases, replayFailedCases, exportFailedCasesToFixtures } from '../src/failed_cases.js';
import { parseTimeRange, parseQueryText } from '../src/query.js';
import { resolveTripDate, crossVerifyRecordsWithSecondOcr } from '../src/processor.js';
import { initExcel } from '../src/excel.js';
import {
  classifyWeight,
  extractWasteCodeAndCleanName,
  isCompanyTanker,
  validateRecordSanity,
  MAX_TRUCK_WEIGHT_KG,
} from '../src/classifier.js';
import { pairMessages, isLikelyFalseImageIcon } from '../src/scraper.js';
import { extractSourceFromContextText } from '../src/processor.js';
import { normalizePlate, normalizePlateDigitsForMatch } from '../src/formatters.js';
import config from '../src/config.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const BUILTIN_REPLAY_HANDLERS = {
  query_parser_bug: (payload) => {
    if (payload.query && payload.expectedStartHour !== undefined) {
      const res = parseTimeRange(payload.query);
      if (!res || res.startHour !== payload.expectedStartHour || res.endHour !== payload.expectedEndHour) {
        return { ok: false, reason: `parseTimeRange sai kết quả: ${JSON.stringify(res)}` };
      }
      return { ok: true, res };
    }
    if (payload.fullQuery) {
      const parsed = parseQueryText(payload.fullQuery, new Date(payload.mockNow || '2026-11-06T15:00:00'));
      return { ok: Boolean(parsed), parsed };
    }
    return { ok: true };
  },
  trip_date_ocr_bug: (payload) => {
    const res = resolveTripDate(payload.message || {}, payload.entry || {});
    if (payload.expectedDate && res.date !== payload.expectedDate) {
      return { ok: false, reason: `Ngày kỳ vọng ${payload.expectedDate} nhưng ra ${res.date}` };
    }
    return { ok: true, res };
  },
  excel_lock_bug: async (payload) => {
    if (payload.excelPath && fs.existsSync(payload.excelPath)) {
      await initExcel(payload.excelPath);
    }
    return { ok: true };
  },
  solid_missing_r: (payload) => {
    const res = classifyWeight(
      payload.weight,
      payload.wasteName || '',
      payload.plateNumber || '',
      config.COMPANY_TANKERS,
      config.WASTE_KEYWORDS
    );
    const expectSolid = payload.expectedPrefix === 'R';
    if (expectSolid && (!res.isSolidWaste || !String(res.weight).startsWith('R'))) {
      return { ok: false, reason: `Kỳ vọng R${payload.weight} nhưng ra ${res.weight}` };
    }
    if (!expectSolid && (res.isSolidWaste || String(res.weight).startsWith('R'))) {
      return { ok: false, reason: `Kỳ vọng chất lỏng/xe bồn không có R nhưng ra ${res.weight}` };
    }
    return { ok: true, weight: res.weight };
  },
};

export const USER_FEEDBACK_REPLAY_HANDLERS = {
  uf_solid_classification: (spec) => {
    for (const item of spec.items || []) {
      const res = classifyWeight(
        item.weight,
        item.wasteName || '',
        item.plateNumber || '',
        config.COMPANY_TANKERS,
        config.WASTE_KEYWORDS
      );
      const expectSolid = item.expectedPrefix === 'R';
      if (expectSolid && (!res.isSolidWaste || !String(res.weight).startsWith('R'))) {
        return { ok: false, reason: `${item.id || item.wasteName}: kỳ vọng R${item.weight} nhưng ra ${res.weight}` };
      }
      if (!expectSolid && (res.isSolidWaste || String(res.weight).startsWith('R'))) {
        return { ok: false, reason: `${item.id || item.wasteName}: kỳ vọng không có R nhưng ra ${res.weight}` };
      }
    }
    return { ok: true };
  },

  uf_minh_duc_caption_ctnh_weight: (spec) => {
    const msgs = [
      { msgId: 'img_1', sender: 'Sender', date: '2026-12-02', time: '14:59', hasImage: true, text: '' },
      { msgId: 'txt_2', sender: 'Sender', date: '2026-12-02', time: '14:59', hasImage: false, text: spec.caption },
    ];
    pairMessages(msgs);
    if (msgs[0].text !== spec.caption) {
      return { ok: false, reason: `Không ghép được tin nhắn dưới ảnh: "${msgs[0].text}"` };
    }
    const extractedSrc = extractSourceFromContextText(msgs[0].text);
    if (extractedSrc !== spec.expectedSource) {
      return { ok: false, reason: `extractSourceFromContextText kỳ vọng "${spec.expectedSource}" nhưng ra "${extractedSrc}"` };
    }
    for (const it of spec.items || []) {
      const parsed = extractWasteCodeAndCleanName(it.raw);
      if (parsed.wasteName !== it.expectedName || parsed.wasteCode !== it.expectedCode) {
        return { ok: false, reason: `Tách mã CTNH sai cho "${it.raw}": ${JSON.stringify(parsed)}` };
      }
    }
    if (MAX_TRUCK_WEIGHT_KG !== 15000) {
      return { ok: false, reason: `MAX_TRUCK_WEIGHT_KG bị đổi thành ${MAX_TRUCK_WEIGHT_KG}` };
    }
    const overSanity = validateRecordSanity({ weight: spec.overWeight, plateNumber: spec.plateNumber });
    if (!overSanity.isSuspect) {
      return { ok: false, reason: `${spec.overWeight} vượt tải trọng xe (> 15 tấn) nhưng không bị chặn nghi ngờ` };
    }
    const okSanity = validateRecordSanity({ weight: spec.validWeight, plateNumber: spec.plateNumber });
    if (okSanity.isSuspect) {
      return { ok: false, reason: `${spec.validWeight} hợp lệ nhưng lại bị đánh dấu nghi ngờ: ${okSanity.suspectReason}` };
    }
    return { ok: true };
  },

  uf_tanker_09755: (spec) => {
    for (const v of spec.variants || []) {
      const norm = normalizePlate(v);
      if (norm !== spec.expectedCanonical) {
        return { ok: false, reason: `normalizePlate("${v}") ra "${norm}", kỳ vọng "${spec.expectedCanonical}"` };
      }
      if (!isCompanyTanker(v)) {
        return { ok: false, reason: `isCompanyTanker("${v}") trả về false` };
      }
      const cls = classifyWeight(5000, 'Rác thải nhà máy', v);
      if (cls.isSolidWaste || cls.weight !== 5000) {
        return { ok: false, reason: `Xe bồn ${v} bị gắn nhầm R hoặc sai khối lượng: ${JSON.stringify(cls)}` };
      }
      if (normalizePlateDigitsForMatch(v) !== '09755') {
        return { ok: false, reason: `normalizePlateDigitsForMatch("${v}") không ra "09755"` };
      }
    }
    for (const other of spec.nonMatchingPlates || []) {
      if (normalizePlate(other) === spec.expectedCanonical || isCompanyTanker(other)) {
        return { ok: false, reason: `Biển tỉnh khác "${other}" bị gom nhầm vào ${spec.expectedCanonical}` };
      }
    }
    return { ok: true };
  },

  uf_plate_aliases: (spec) => {
    for (const [input, expected] of spec.pairs || []) {
      const actual = normalizePlate(input);
      if (actual !== expected) {
        return { ok: false, reason: `normalizePlate("${input}") ra "${actual}", kỳ vọng "${expected}"` };
      }
      const expectedDigits = expected.replace(/[^0-9]/g, '');
      if (normalizePlateDigitsForMatch(input) !== expectedDigits) {
        return { ok: false, reason: `normalizePlateDigitsForMatch("${input}") ra "${normalizePlateDigitsForMatch(input)}", kỳ vọng "${expectedDigits}"` };
      }
    }
    return { ok: true };
  },

  uf_multi_row_dual_ocr: async (spec) => {
    for (const slip of spec.slips || []) {
      // Kịch bản A: AI2 chỉ trả về dòng đầu tiên -> không được gắn cờ lệch giả cho dòng 2..N
      const recSingle = slip.ai1.map((r) => ({ ...r, needsConfirmation: false, suspect: false }));
      await crossVerifyRecordsWithSecondOcr(
        recSingle,
        { msgId: slip.msgId, text: '', sender: 'Test' },
        { enableDualOcr: true, dualOcrFn: async () => ({ model: 'gemini-2.5-pro', entries: slip.ai2SingleRow }) }
      );
      for (const r of recSingle) {
        if (r.needsConfirmation) {
          return { ok: false, reason: `[${slip.name}] AI2 trả 1 dòng nhưng dòng "${r.wasteName}" bị chặn nhầm: ${r.confirmationReason}` };
        }
      }

      // Kịch bản B: AI2 trả đủ dòng -> chỉ dòng lệch thật (nếu có) mới bị giữ lại
      const recFull = slip.ai1.map((r) => ({ ...r, needsConfirmation: false, suspect: false }));
      await crossVerifyRecordsWithSecondOcr(
        recFull,
        { msgId: slip.msgId, text: '', sender: 'Test' },
        { enableDualOcr: true, dualOcrFn: async () => ({ model: 'gemini-2.5-pro', entries: slip.ai2FullRows }) }
      );
      const flagged = recFull.filter((r) => r.needsConfirmation);
      if (slip.expectedRealMismatchWaste) {
        if (flagged.length !== 1 || flagged[0].wasteName !== slip.expectedRealMismatchWaste) {
          return { ok: false, reason: `[${slip.name}] Kỳ vọng chỉ chặn "${slip.expectedRealMismatchWaste}" nhưng thực tế: ${flagged.map((f) => f.wasteName).join(', ')}` };
        }
        if (slip.expectedProposedWeight && flagged[0].proposedWeight !== slip.expectedProposedWeight) {
          return { ok: false, reason: `[${slip.name}] Kỳ vọng proposedWeight=${slip.expectedProposedWeight} nhưng ra ${flagged[0].proposedWeight}` };
        }
      } else if (flagged.length > 0) {
        return { ok: false, reason: `[${slip.name}] Kỳ vọng khớp hết nhưng lại chặn: ${flagged.map((f) => f.wasteName).join(', ')}` };
      }
    }
    return { ok: true };
  },

  uf_false_blurry_image: (spec) => {
    for (const fp of spec.falsePositives || []) {
      if (!isLikelyFalseImageIcon({ ...fp, hasImage: true, imagePath: null })) {
        return { ok: false, reason: `Không lọc được false-positive icon nhỏ: ${fp.msgId}` };
      }
    }
    for (const rb of spec.realBlurryCases || []) {
      if (isLikelyFalseImageIcon({ ...rb, hasImage: true, imagePath: null })) {
        return { ok: false, reason: `Lọc nhầm ảnh mờ thật: ${rb.msgId}` };
      }
    }
    return { ok: true };
  },

  uf_hongxiang_solid_small_and_vol_tag: (spec) => {
    const res = classifyWeight(
      spec.weight,
      spec.wasteName,
      spec.plateNumber,
      config.COMPANY_TANKERS,
      config.WASTE_KEYWORDS
    );
    if (res.weight !== spec.expectedWeight || !res.isSolidWaste) {
      return { ok: false, reason: `Kỳ vọng ${spec.expectedWeight} (isSolidWaste=true), thực tế: ${JSON.stringify(res)}` };
    }
    if (/m³|m3/i.test(res.unitNote || '') || /m³|m3/i.test(res.proposedUnitNote || '')) {
      return { ok: false, reason: `Không được gắn đề xuất m³ cho chất thải rắn: ${res.unitNote}` };
    }
    if (spec.controlTankerSolidBig) {
      const ctrl = classifyWeight(
        spec.controlTankerSolidBig.weight,
        spec.controlTankerSolidBig.wasteName,
        spec.controlTankerSolidBig.plateNumber,
        config.COMPANY_TANKERS,
        config.WASTE_KEYWORDS
      );
      if (ctrl.weight !== spec.controlTankerSolidBig.expectedWeight) {
        return { ok: false, reason: `Hồi quy xe bồn chuyến lớn: kỳ vọng ${spec.controlTankerSolidBig.expectedWeight}, thực tế ${ctrl.weight}` };
      }
    }
    return { ok: true };
  },
};

/**
 * Chạy kiểm chứng toàn bộ các ca lỗi từ góp ý người dùng trong tests/user_feedback_cases.json.
 * @param {string} [feedbackPath]
 * @returns {Promise<{ total: number, passed: number, failed: number, results: Array<object> }>}
 */
export async function replayUserFeedbackCases(feedbackPath = path.resolve(__dirname, 'user_feedback_cases.json')) {
  if (!fs.existsSync(feedbackPath)) {
    return { total: 0, passed: 0, failed: 0, results: [] };
  }
  const raw = JSON.parse(fs.readFileSync(feedbackPath, 'utf8'));
  const cases = Array.isArray(raw.cases) ? raw.cases : [];
  const results = [];
  let passed = 0;
  let failed = 0;

  for (const c of cases) {
    const spec = c.replaySpec || {};
    const handler = USER_FEEDBACK_REPLAY_HANDLERS[spec.handler];
    if (!handler) {
      failed++;
      results.push({ caseKey: c.caseKey, status: 'FAIL', reason: `Thiếu handler replay "${spec.handler}"` });
      continue;
    }
    try {
      const res = await handler(spec);
      if (res && res.ok) {
        passed++;
        results.push({ caseKey: c.caseKey, status: 'PASS' });
      } else {
        failed++;
        results.push({ caseKey: c.caseKey, status: 'FAIL', reason: res?.reason || 'Không đạt điều kiện replay' });
      }
    } catch (err) {
      failed++;
      results.push({ caseKey: c.caseKey, status: 'FAIL', reason: err.message });
    }
  }

  return { total: cases.length, passed, failed, results };
}

async function cli() {
  const args = process.argv.slice(2);
  const dbArg = args.find((a) => a.startsWith('--db='));
  const exportDirArg = args.find((a) => a.startsWith('--export-fixtures='));
  const autoMarkFixed = args.includes('--mark-fixed');
  const includeAll = args.includes('--all');

  const targetDbPath = dbArg
    ? path.resolve(dbArg.split('=')[1])
    : path.resolve(__dirname, '../data/state_2.db');

  let dbFailedCount = 0;
  if (!fs.existsSync(targetDbPath)) {
    console.log(`ℹ️ Không tìm thấy CSDL tại ${targetDbPath}. Bỏ qua replay SQLite, tiếp tục kiểm chứng kho góp ý người dùng.`);
  } else {
    // Luôn đọc trên bản sao tạm để bảo vệ DB thật tuyệt đối (Read-Only Guarantee)
    const tempCopy = path.join(__dirname, `.tmp_replay_${Date.now()}.db`);
    fs.copyFileSync(targetDbPath, tempCopy);
    const db = initDB(tempCopy);

    try {
      const filterStatus = includeAll ? null : 'open';
      const cases = listFailedCases(db, { status: filterStatus });
      console.log(`📋 Tìm thấy ${cases.length} ca lỗi (${filterStatus || 'all'}) trong bản sao tạm của ${path.basename(targetDbPath)}.`);

      if (exportDirArg) {
        const outDir = path.resolve(exportDirArg.split('=')[1]);
        const files = exportFailedCasesToFixtures(db, outDir, { status: filterStatus });
        console.log(`📦 Đã xuất ${files.length} file fixture sang ${outDir}`);
      }

      const summary = await replayFailedCases(db, BUILTIN_REPLAY_HANDLERS, {
        status: filterStatus,
        autoMarkFixed,
      });
      dbFailedCount = summary.failed;
      console.log(`🔁 Kết quả replay DB: Total=${summary.total}, PASS=${summary.passed}, FAIL=${summary.failed}, SKIPPED=${summary.skipped}`);
    } finally {
      closeDB(db);
      if (fs.existsSync(tempCopy)) fs.unlinkSync(tempCopy);
    }
  }

  const ufSummary = await replayUserFeedbackCases();
  console.log(`🗣️ Kết quả replay góp ý người dùng: Total=${ufSummary.total}, PASS=${ufSummary.passed}, FAIL=${ufSummary.failed}`);
  if (ufSummary.failed > 0) {
    ufSummary.results.filter((r) => r.status !== 'PASS').forEach((r) => {
      console.error(`   ❌ ${r.caseKey}: ${r.reason}`);
    });
  }
  process.exit(dbFailedCount > 0 || ufSummary.failed > 0 ? 1 : 0);
}

const isDirect = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isDirect) {
  cli().catch((e) => {
    console.error('❌ Lỗi replay_failed_cases:', e);
    process.exit(1);
  });
}
