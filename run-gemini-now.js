import 'dotenv/config';
import { config } from './src/config.js';
import { openDb } from './src/db.js';
import { processGroup } from './src/processor.js';
import { groupMessages } from './src/merger.js';
import { removeRowsForMsgIds } from './src/excel.js';

const db = openDb(config.dbPath);
const cutoffMs = Date.now() - 72 * 3600 * 1000;

// Lấy TẤT CẢ tin nhắn (cả chữ và ảnh) trong 72 giờ qua để merger.js ghép đúng cặp "Tin nhắn chữ + Ảnh"
const allRecent = db.prepare("SELECT * FROM messages WHERE timestamp >= ? ORDER BY timestamp ASC").all(cutoffMs);

if (allRecent.length > 0) {
  const ids = allRecent.map((r) => r.msg_id);
  const removed = await removeRowsForMsgIds(config.excelPath, ids);
  console.log(`\n[Excel] Đã dọn ${removed} dòng cũ trong 3 ngày qua để cập nhật lại đầy đủ Tên người gửi (Cột L) & ký hiệu R...`);

  const placeholders = ids.map(() => '?').join(',');
  db.prepare(`UPDATE messages SET processed = 0, written_to_excel = 0, last_error = NULL WHERE msg_id IN (${placeholders})`).run(...ids);
}

const rows = db.prepare("SELECT * FROM messages WHERE timestamp >= ? ORDER BY timestamp ASC").all(cutoffMs);
const allGroups = groupMessages(rows, config.mergeWindowSec || 3600);

// Chỉ gửi lên Gemini những nhóm CÓ ẢNH CHỨNG TỪ hoặc có ghi số kg rõ ràng
const validGroups = allGroups.filter((g) => g.some((r) => r.media_path));

console.log(`\n======================================================`);
console.log(`  BẮT ĐẦU CẬP NHẬT LẠI ${validGroups.length} BỘ CHỨNG TỪ VÀO EXCEL`);
console.log(`======================================================\n`);

let okCount = 0;

for (const g of validGroups) {
  const res = await processGroup(db, g);
  if (res.written) {
    okCount++;
    for (const r of (res.rows || [])) {
      console.log(`  ✅ [ĐÃ GHI EXCEL] Ngày ${r.date} | ${r.source} | ${r.waste_type} | KL: ${r.weight_kg} | Người gửi (Cột L): "${r.sender_name}" | Biển số: ${r.license_plate}`);
    }
  } else {
    console.log(`  ⏭ [BỎ QUA] (${res.reason}) "${(g[0].body || '').slice(0, 40)}"`);
  }
}

console.log(`\n======================================================`);
console.log(`  HOÀN TẤT! Đã cập nhật ${okCount} bộ chứng từ vào Excel!`);
console.log(`======================================================\n`);