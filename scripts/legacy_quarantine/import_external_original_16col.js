import ExcelJS from 'exceljs';
import path from 'path';
import fs from 'fs';

const extFile = path.resolve('File du lieu ben ngoai/Bảng tổng hợp CTNH và CTCN 9.11.2026.xlsx');
const curFile = path.resolve('data/chat_thai_nguy_hai_2.xlsx');
const backupFile = path.resolve(`data/backup_chat_thai_nguy_hai_2_${Date.now()}.xlsx`);

function parseDateDMY(v) {
  if (!v) return null;
  if (v instanceof Date) {
    const d = String(v.getDate()).padStart(2, '0');
    const m = String(v.getMonth() + 1).padStart(2, '0');
    return `${d}/${m}/${v.getFullYear()}`;
  }
  const s = String(v).trim();
  const m = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})/);
  if (m) {
    let y = parseInt(m[3], 10);
    if (y < 100) y += 2000;
    return `${m[1].padStart(2, '0')}/${m[2].padStart(2, '0')}/${y}`;
  }
  return s;
}

function parseDateObj(dmyStr) {
  if (!dmyStr) return new Date(1970, 0, 1);
  const parts = dmyStr.split('/');
  if (parts.length < 3) return new Date(1970, 0, 1);
  return new Date(parseInt(parts[2], 10), parseInt(parts[1], 10) - 1, parseInt(parts[0], 10));
}

async function run() {
  console.log('1. Backing up current file to:', backupFile);
  fs.copyFileSync(curFile, backupFile);

  console.log('2. Reading external workbook...');
  const wbExt = new ExcelJS.Workbook();
  await wbExt.xlsx.readFile(extFile);

  const mergedRecords = [];

  // 2.1 Sheet BTH_CTNH
  const wsNH = wbExt.getWorksheet('BTH_CTNH');
  let nhCount = 0;
  wsNH.eachRow((r, rowNum) => {
    if (rowNum <= 4) return;
    const pp = String(r.getCell(12).value || '').trim().toUpperCase();
    if (pp !== 'XLNT') return;

    const rawDate = r.getCell(7).value;
    const dateStr = parseDateDMY(rawDate);
    const weightVal = parseFloat(r.getCell(10).value) || 0;

    mergedRecords.push({
      sourceType: 'BTH_CTNH',
      contractName: String(r.getCell(2).value || '').trim(),
      company: String(r.getCell(3).value || '').trim(),
      wasteName: String(r.getCell(4).value || '').trim(),
      wasteCode: String(r.getCell(5).value || '').trim(),
      docNumber: String(r.getCell(6).value || '').trim(),
      date: dateStr,
      time: '',
      plateNumber: String(r.getCell(8).value || '').trim(),
      weight: weightVal,
      method: 'XLNT',
      note: String(r.getCell(13).value || '').trim(),
      docType: 'Biên bản bàn giao CTNH',
      sender: 'Kế toán tổng hợp',
      sendTime: '',
      msgId: `EXT_CTNH_R${rowNum}`,
    });
    nhCount++;
  });
  console.log(`- Loaded ${nhCount} XLNT records from BTH_CTNH`);

  // 2.2 Sheet BTH_CTCN
  const wsCN = wbExt.getWorksheet('BTH_CTCN');
  let cnCount = 0;
  let cnFutureCount = 0;
  wsCN.eachRow((r, rowNum) => {
    if (rowNum <= 2) return;
    const pp = String(r.getCell(9).value || '').trim().toUpperCase();
    if (pp !== 'XLNT') return;

    const rawDate = r.getCell(5).value;
    const dateStr = parseDateDMY(rawDate);

    // Check future placeholder (> 09/11/2026)
    if (dateStr && dateStr.includes('/2026')) {
      const parts = dateStr.split('/');
      const d = parseInt(parts[0], 10);
      const m = parseInt(parts[1], 10);
      if (m === 11 && d > 10) { cnFutureCount++; return; }
      if (m === 12) { cnFutureCount++; return; }
    }

    const weightVal = parseFloat(r.getCell(7).value) || 0;

    mergedRecords.push({
      sourceType: 'BTH_CTCN',
      contractName: String(r.getCell(2).value || '').trim(),
      company: String(r.getCell(3).value || '').trim(),
      wasteName: String(r.getCell(4).value || '').trim(),
      wasteCode: '',
      docNumber: '',
      date: dateStr,
      time: '',
      plateNumber: '',
      weight: weightVal,
      method: 'XLNT',
      note: String(r.getCell(10).value || '').trim(),
      docType: 'Biên bản CTCN',
      sender: 'Kế toán tổng hợp',
      sendTime: '',
      msgId: `EXT_CTCN_R${rowNum}`,
    });
    cnCount++;
  });
  console.log(`- Loaded ${cnCount} XLNT records from BTH_CTCN (skipped ${cnFutureCount} future placeholders)`);

  // 2.3 Read current bot file to extract recent trips not in external file
  const wbCur = new ExcelJS.Workbook();
  await wbCur.xlsx.readFile(curFile);
  const wsCur = wbCur.getWorksheet('DuLieu') || wbCur.worksheets[0];

  // Specific recent un-entered trips from WhatsApp bot:
  // 1. 07/11 Shining (4000 kg)
  // 2. 09/11 afternoon: SEVT 11180 kg, Jang Won 6865 kg, Hongxiang 1770 kg
  // 3. 10/11: SEVT 11650 kg, Chiến Thắng 2594 kg, Jang Won 5670 kg, SEVT 11550 kg
  const recentMsgIdsToInclude = [
    // We can identify rows by row number or criteria
  ];

  let botRecentCount = 0;
  wsCur.eachRow((r, rowNum) => {
    if (rowNum === 1) return;
    const dateStr = parseDateDMY(r.getCell(2).value);
    const weightRaw = String(r.getCell(7).value || '').trim();
    const isSolid = /^[Rr]/i.test(weightRaw);
    const isRevoked = /^TH/i.test(weightRaw);
    if (isSolid || isRevoked) return; // Skip solid or revoked

    const timeStr = String(r.getCell(3).value || '').trim();
    const company = String(r.getCell(6).value || '').trim();
    const plate = String(r.getCell(8).value || '').trim();
    const weightNum = parseFloat(weightRaw.replace(/\./g, '').replace(',', '.')) || 0;
    const note = String(r.getCell(11).value || '').trim();
    const msgId = String(r.getCell(14).value || '').trim();
    const sender = String(r.getCell(12).value || '').trim();
    const sendTime = String(r.getCell(13).value || '').trim();
    const wasteName = String(r.getCell(4).value || '').trim();
    const wasteCode = String(r.getCell(5).value || '').trim();
    const docType = String(r.getCell(9).value || '').trim();
    const docNumber = String(r.getCell(10).value || '').trim();

    // Check if this trip belongs to 09/11 afternoon or 10/11 or 07/11 Shining
    let includeFromBot = false;
    if (dateStr === '10/11/2026') {
      includeFromBot = true;
    } else if (dateStr === '09/11/2026') {
      // 09/11 afternoon trips: SEVT 14:55, Jang Won 15:23, Hongxiang 15:38
      if (['14:55', '15:23', '15:38'].includes(timeStr) || weightNum === 11180 || weightNum === 6865 || weightNum === 1770) {
        includeFromBot = true;
      }
    } else if (dateStr === '07/11/2026' && company.toLowerCase().includes('shining') && weightNum === 4000) {
      includeFromBot = true;
    }

    if (includeFromBot) {
      // Also preserve time on Hongxiang 3780 if matching
      mergedRecords.push({
        sourceType: 'WHATSAPP_BOT',
        contractName: company,
        company: company,
        wasteName: wasteName,
        wasteCode: wasteCode,
        docNumber: docNumber,
        date: dateStr,
        time: timeStr,
        plateNumber: plate,
        weight: weightNum,
        method: 'XLNT',
        note: note,
        docType: docType || 'Ảnh phiếu cân WhatsApp',
        sender: sender,
        sendTime: sendTime,
        msgId: msgId || `BOT_R${rowNum}`,
      });
      botRecentCount++;
    }
  });

  console.log(`- Loaded ${botRecentCount} recent trips from WhatsApp bot (07/11 Shining, 09/11 afternoon, 10/11)`);

  // Also enrich times and notes on external records if bot has them
  // E.g. For Hongxiang 3780 on 05/11, make sure note has '05/11'
  mergedRecords.forEach(rec => {
    if (rec.date === '05/11/2026' && rec.weight === 3780) {
      if (!rec.note) rec.note = '05/11 xe 04155 hút axit hongxiang';
      rec.plateNumber = rec.plateNumber || '99C-04155';
      rec.time = rec.time || '09:17';
    }
  });

  // 3. Sort chronologically
  mergedRecords.sort((a, b) => {
    const da = parseDateObj(a.date);
    const db = parseDateObj(b.date);
    if (da.getTime() !== db.getTime()) return da.getTime() - db.getTime();
    return (a.time || '').localeCompare(b.time || '');
  });

  console.log(`3. Total merged records: ${mergedRecords.length}`);

  // 4. Create new workbook with beautiful styling
  const outWb = new ExcelJS.Workbook();
  outWb.creator = 'Antigravity Waste Tracker';
  outWb.lastModifiedBy = 'Antigravity Waste Tracker';
  outWb.created = new Date();
  outWb.modified = new Date();

  const wsOut = outWb.addWorksheet('DuLieu', {
    views: [
      {
        state: 'frozen',
        ySplit: 1, // Freeze header row
        zoomScale: 90,
        showGridLines: true,
      }
    ]
  });

  // Define columns
  wsOut.columns = [
    { header: 'STT', key: 'stt', width: 7 },
    { header: 'Ngày tiếp nhận', key: 'ngay', width: 15 },
    { header: 'Giờ', key: 'gio', width: 9 },
    { header: 'Tên hợp đồng', key: 'tenHopDong', width: 38 },
    { header: 'Công ty', key: 'congTy', width: 22 },
    { header: 'Tên chất thải', key: 'tenChatThai', width: 34 },
    { header: 'Mã CTNH', key: 'maCtnh', width: 14 },
    { header: 'Khối lượng (kg)', key: 'khoiLuong', width: 17 },
    { header: 'Biển số xe', key: 'bienSoXe', width: 15 },
    { header: 'Số chứng từ', key: 'soChungTu', width: 14 },
    { header: 'Phương pháp xử lý', key: 'phuongPhapXuLy', width: 18 },
    { header: 'Ghi chú', key: 'ghiChu', width: 30 },
    // Hidden technical columns for Bot
    { header: 'Loại chứng từ', key: 'loaiChungTu', width: 16, hidden: true },
    { header: 'Người gửi', key: 'nguoiGui', width: 18, hidden: true },
    { header: 'Thời gian gửi', key: 'thoiGianGui', width: 20, hidden: true },
    { header: 'Msg ID (dedup)', key: 'msgId', width: 22, hidden: true },
  ];

  // Format Header Row (Row 1)
  const headerRow = wsOut.getRow(1);
  headerRow.height = 36;
  headerRow.eachCell({ includeEmpty: true }, (cell) => {
    cell.font = {
      name: 'Times New Roman',
      size: 11,
      bold: true,
      color: { argb: 'FFFFFFFF' }, // White text
    };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF1F4E79' }, // Dark Navy Blue professional
    };
    cell.alignment = {
      vertical: 'middle',
      horizontal: 'center',
      wrapText: true,
    };
    cell.border = {
      top: { style: 'thin', color: { argb: 'FF000000' } },
      left: { style: 'thin', color: { argb: 'FF000000' } },
      bottom: { style: 'medium', color: { argb: 'FF000000' } },
      right: { style: 'thin', color: { argb: 'FF000000' } },
    };
  });
  headerRow.commit();

  // Populate data
  const THIN_BORDER = {
    top: { style: 'thin', color: { argb: 'FFD9D9D9' } },
    left: { style: 'thin', color: { argb: 'FFD9D9D9' } },
    bottom: { style: 'thin', color: { argb: 'FFD9D9D9' } },
    right: { style: 'thin', color: { argb: 'FFD9D9D9' } },
  };

  mergedRecords.forEach((rec, idx) => {
    const rowNum = idx + 2;
    const r = wsOut.getRow(rowNum);
    r.height = 21;

    r.getCell(1).value = idx + 1; // STT
    r.getCell(2).value = rec.date; // Ngày tiếp nhận
    r.getCell(3).value = rec.time; // Giờ
    r.getCell(4).value = rec.contractName; // Tên hợp đồng
    r.getCell(5).value = rec.company; // Công ty
    r.getCell(6).value = rec.wasteName; // Tên chất thải
    r.getCell(7).value = rec.wasteCode; // Mã CTNH
    r.getCell(8).value = rec.weight; // Khối lượng (kg)
    r.getCell(8).numFmt = '#,##0';
    r.getCell(9).value = rec.plateNumber; // Biển số xe
    r.getCell(10).value = rec.docNumber; // Số chứng từ
    r.getCell(11).value = rec.method || 'XLNT'; // Phương pháp xử lý
    r.getCell(12).value = rec.note; // Ghi chú

    // Hidden bot columns
    r.getCell(13).value = rec.docType;
    r.getCell(14).value = rec.sender;
    r.getCell(15).value = rec.sendTime;
    r.getCell(16).value = rec.msgId;

    // Zebra striping: alternate row shading for readability
    const isEven = idx % 2 === 0;
    const rowBg = isEven ? 'FFFFFFFF' : 'FFF9FBFD';

    r.eachCell({ includeEmpty: true }, (cell, colNumber) => {
      cell.font = {
        name: 'Times New Roman',
        size: 11,
        color: { argb: 'FF000000' },
      };
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: rowBg },
      };
      cell.border = THIN_BORDER;

      // Alignment
      if ([1, 2, 3, 7, 9, 10, 11].includes(colNumber)) {
        cell.alignment = { vertical: 'middle', horizontal: 'center' };
      } else if (colNumber === 8) {
        cell.alignment = { vertical: 'middle', horizontal: 'right' };
      } else {
        cell.alignment = { vertical: 'middle', horizontal: 'left' };
      }
    });

    r.commit();
  });

  console.log(`4. Writing formatted Excel to ${curFile}...`);
  await outWb.xlsx.writeFile(curFile);
  console.log('✅ File written successfully!');

  // Copy to Desktop
  const desktopFile = path.join(process.env.USERPROFILE || 'C:\\Users\\LENOVO', 'Desktop', 'Theo_doi_nuoc_thai_ve.xlsx');
  try {
    fs.copyFileSync(curFile, desktopFile);
    console.log(`✅ Synced to Desktop: ${desktopFile}`);
  } catch (e) {
    console.warn('Could not copy to Desktop:', e.message);
  }
}

run().catch(console.error);
