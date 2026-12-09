import 'dotenv/config';
import { config } from './src/config.js';
import { openDb } from './src/db.js';
import { processGroup } from './src/processor.js';
import { groupMessages } from './src/merger.js';
import fs from 'node:fs';

const db = openDb(config.dbPath);

// Lấy toàn bộ tin nhắn lịch sử có trong cơ sở dữ liệu
const allMsgs = db.prepare("SELECT * FROM messages ORDER BY timestamp ASC").all();
console.log(`\n[Khôi phục] Tìm thấy tổng cộng ${allMsgs.length} bản ghi trong Database.`);

// Reset trạng thái để hệ thống build lại toàn bộ file Excel từ đầu
db.prepare("UPDATE messages SET written_to_excel = 0, processed = 0").run();

// Tạo mới hoàn toàn file Excel sạch sẽ
if (fs.existsSync(config.excelPath)) {
  try { fs.unlinkSync(config.excelPath); } catch {}
}

const groups = groupMessages(allMsgs, 86400); // Gom nhóm biên bản trong ngày
let successCount = 0;

for (const g of groups) {
  const res = await processGroup(db, g);
  if (res.written) {
    successCount += res.rowsWritten || 1;
  }
}

console.log(`\n======================================================`);
console.log(`  ĐÃ NẠP LẠI THÀNH CÔNG ${successCount} DÒNG VÀO FILE EXCEL!`);
console.log(`======================================================\n`);