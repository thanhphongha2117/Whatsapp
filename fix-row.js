import 'dotenv/config';
import ExcelJS from 'exceljs';
import { config } from './src/config.js';

async function fixSpecificRow() {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(config.excelPath);
  const ws = wb.worksheets[0];

  let fixed = 0;
  ws.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    const msgId = String(row.getCell(14).value || '');
    const wasteCell = String(row.getCell(4).value || '');
    const weightCell = String(row.getCell(7).value || '');

    // Kiểm tra đúng mã 3AD5CBAF4AB2EF15BBC9...#2 hoặc bất kỳ dòng nào vừa có "Rác sinh hoạt" vừa có "Bùn"
    if (
      msgId.includes('3AD5CBAF4AB2EF15BBC9') && msgId.endsWith('#2') ||
      (wasteCell.toLowerCase().includes('rác') && (wasteCell.toLowerCase().includes('bùn') || wasteCell.toLowerCase().includes('bể phốt')))
    ) {
      // Đổi tên chất thải về đúng "Bùn bể phốt"
      const cleanedWaste = wasteCell.replace(/rác\s*(sinh\s*hoạt|công\s*nghiệp|thải)\s*[\-\/–:,]*\s*/gi, '').trim() || 'Bùn bể phốt';
      row.getCell(4).value = cleanedWaste;

      // Bỏ chữ R ở đầu cột G (Khối lượng) và chuyển về kiểu Số (Number) để Excel cộng tổng bình thường
      if (/^R/i.test(weightCell)) {
        const numVal = parseFloat(weightCell.replace(/^R/i, '').replace(/\./g, '').replace(',', '.').trim());
        if (!isNaN(numVal)) {
          row.getCell(7).value = numVal;
          row.getCell(7).numFmt = '#,##0';
        }
      }
      console.log(`✅ Đã sửa dòng ${rowNumber} (MsgID: ${msgId}): Tên chất thải -> "${row.getCell(4).value}" | Khối lượng -> ${row.getCell(7).value} kg`);
      fixed++;
    }
  });

  if (fixed > 0) {
    await wb.xlsx.writeFile(config.excelPath);
    console.log(`\nHoàn tất! Đã lưu thay đổi vào file Excel (${fixed} dòng).`);
  } else {
    console.log('Không tìm thấy dòng cần sửa.');
  }
}

fixSpecificRow();