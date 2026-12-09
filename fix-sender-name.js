import 'dotenv/config';
import ExcelJS from 'exceljs';
import { config } from './src/config.js';
import { openDb } from './src/db.js';

const db = openDb(config.dbPath);

// 1. Cập nhật lại trong cơ sở dữ liệu SQLite cho các tin nhắn của tài khoản này
const senderLid = "169011912417364@lid";
db.prepare("UPDATE messages SET sender_name = 'Thảo QL lấy hàng SS' WHERE sender LIKE ? OR msg_id LIKE ?").run(`%${senderLid}%`, `%${senderLid}%`);

// 2. Cập nhật trực tiếp 4 dòng bị nhầm trong file Excel
async function fixExcelRows() {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(config.excelPath);
  const ws = wb.worksheets[0];

  let updatedCount = 0;
  ws.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    const msgId = String(row.getCell(14).value || ''); // Cột N: Msg ID
    
    // Nếu thuộc cụm tin nhắn 3AF1D653510C6ACC4A3D hoặc 3ADF72302AC5F278DE90 của Thảo
    if (msgId.includes('169011912417364@lid') || msgId.includes('3AF1D653510C6ACC4A3D') || msgId.includes('3ADF72302AC5F278DE90')) {
      row.getCell(12).value = 'Thảo QL lấy hàng SS'; // Cột L: Người gửi
      updatedCount++;
    }
  });

  if (updatedCount > 0) {
    await wb.xlsx.writeFile(config.excelPath);
    console.log(`✅ Đã cập nhật chính xác tên "Thảo QL lấy hàng SS" cho ${updatedCount} dòng trong file Excel!`);
  } else {
    console.log('Không tìm thấy dòng phù hợp để cập nhật.');
  }
}

fixExcelRows();