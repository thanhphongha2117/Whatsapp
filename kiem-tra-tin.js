// kiem-tra-tin.js - Liệt kê trạng thái các tin nhắn trong N giờ qua để kiểm tra nhanh
import 'dotenv/config';
import { openDb } from './src/db.js';
import { config } from './src/config.js';

const hoursArg = process.argv.find((a) => a.startsWith('--hours='));
const daysArg = process.argv.find((a) => a.startsWith('--days='));
const hours = daysArg
  ? parseFloat(daysArg.split('=')[1]) * 24
  : hoursArg
    ? parseFloat(hoursArg.split('=')[1])
    : 24;
const cutoffMs = Date.now() - hours * 3600 * 1000;

const db = openDb(config.dbPath);
const rows = db
  .prepare(
    `SELECT msg_id, chat_name, sender_name, timestamp, type, processed, written_to_excel, last_error, media_path, body
     FROM messages WHERE timestamp >= ? ORDER BY timestamp ASC`
  )
  .all(cutoffMs);

const fmtTime = (ms) => new Date(ms).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });
const trim = (s, n) => (s && s.length > n ? s.slice(0, n - 1) + '…' : s || '');

console.log(`\nDanh sách tin nhắn trong ${hours}h qua: ${rows.length} tin`);
console.log('='.repeat(112));
console.log(
  'Thời gian'.padEnd(20) + '| Loại  | Người gửi'.padEnd(20) + '| Trạng thái'.padEnd(26) + '| Nội dung / Ghi chú'
);
console.log('-'.repeat(112));

let written = 0,
  processedNotWritten = 0,
  errors = 0,
  pending = 0;

for (const r of rows) {
  const isImage = !!r.media_path;
  let status, detail;
  if (r.written_to_excel) {
    status = 'OK -> Đã ghi Excel';
    written++;
    detail = trim(r.body, 40);
  } else if (r.last_error) {
    status = `LỖI: ${r.last_error}`;
    errors++;
    detail = trim(r.body, 40);
  } else if (r.processed) {
    status = 'Bỏ qua (tin kèm/chat)';
    processedNotWritten++;
    detail = trim(r.body, 40);
  } else {
    status = 'CHƯA xử lý';
    pending++;
    detail = trim(r.body, 40);
  }

  const sender = trim(r.sender_name || '?', 18).padEnd(18);
  const kind = (isImage ? 'ẢNH' : 'TEXT').padEnd(5);
  console.log(`${fmtTime(r.timestamp).padEnd(20)}| ${kind} | ${sender}| ${status.padEnd(25)}| ${detail}`);
}

console.log('-'.repeat(112));
console.log(
  `Tổng: ${rows.length} | Đã ghi Excel: ${written} | Tin kèm/Bỏ qua: ${processedNotWritten} | LỖI: ${errors} | Chưa xử lý: ${pending}`
);
