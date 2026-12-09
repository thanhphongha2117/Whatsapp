import ExcelJS from 'exceljs';
import path from 'path';
import fs from 'fs';
import dotenv from 'dotenv';

dotenv.config();

const extFile = path.resolve('File du lieu ben ngoai/Bảng tổng hợp CTNH và CTCN 9.11.2026.xlsx');
const backupFile = path.resolve('data/backup_chat_thai_nguy_hai_2_1794371960989.xlsx');
const targetFile = path.resolve('data/Theo_doi_nuoc_thai_ve.xlsx');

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

async function rebuild() {
  console.log('1. Reading external master file from:', extFile);
  const wbExt = new ExcelJS.Workbook();
  await wbExt.xlsx.readFile(extFile);

  const mergedRecords = [];

  // 1.1 Sheet BTH_CTNH
  const wsNH = wbExt.getWorksheet('BTH_CTNH');
  let nhCount = 0;
  wsNH.eachRow((r, rowNum) => {
    if (rowNum <= 4) return;
    const pp = String(r.getCell(12).value || '').trim().toUpperCase();
    if (pp !== 'XLNT') return;

    const rawDate = r.getCell(7).value;
    const dateStr = parseDateDMY(rawDate);
    const weightVal = parseFloat(r.getCell(10).value) || 0;
    const compName = String(r.getCell(3).value || r.getCell(2).value || '').trim();

    mergedRecords.push({
      sourceType: 'BTH_CTNH',
      company: compName,
      wasteName: String(r.getCell(4).value || '').trim(),
      wasteCode: String(r.getCell(5).value || '').trim(),
      date: dateStr,
      time: '',
      plateNumber: String(r.getCell(8).value || '').trim(),
      weight: weightVal,
      note: String(r.getCell(13).value || '').trim(),
      docType: 'Biên bản bàn giao CTNH',
      sender: 'Kế toán tổng hợp',
      msgId: `EXT_CTNH_R${rowNum}`,
    });
    nhCount++;
  });
  console.log(`- Loaded ${nhCount} records from BTH_CTNH`);

  // 1.2 Sheet BTH_CTCN
  // LOẠI BỎ TẤT CẢ NƯỚC THẢI CỦA CÔNG TY "SAO SÁNG"
  const wsCN = wbExt.getWorksheet('BTH_CTCN');
  let cnCount = 0;
  let cnSaoSangSkipped = 0;
  let cnFutureSkipped = 0;

  wsCN.eachRow((r, rowNum) => {
    if (rowNum <= 2) return;
    const pp = String(r.getCell(9).value || '').trim().toUpperCase();
    if (pp !== 'XLNT') return;

    const rawDate = r.getCell(5).value;
    const dateStr = parseDateDMY(rawDate);

    // Bỏ qua dòng tương lai
    if (dateStr && dateStr.includes('/2026')) {
      const parts = dateStr.split('/');
      const d = parseInt(parts[0], 10);
      const m = parseInt(parts[1], 10);
      if (m === 11 && d > 10) { cnFutureSkipped++; return; }
      if (m === 12) { cnFutureSkipped++; return; }
    }

    const compShort = String(r.getCell(3).value || '').trim();
    const compFull = String(r.getCell(2).value || '').trim();
    const combinedComp = `${compShort} ${compFull}`.toLowerCase();

    // BỎ QUA NƯỚC THẢI CÔNG TY "SAO SÁNG" (NỘI BỘ)
    if (combinedComp.includes('sao sáng') || combinedComp.includes('sao sang')) {
      cnSaoSangSkipped++;
      return;
    }

    const weightVal = parseFloat(r.getCell(7).value) || 0;

    mergedRecords.push({
      sourceType: 'BTH_CTCN',
      company: compShort || compFull,
      wasteName: String(r.getCell(4).value || '').trim(),
      wasteCode: '',
      date: dateStr,
      time: '',
      plateNumber: '',
      weight: weightVal,
      note: String(r.getCell(10).value || '').trim(),
      docType: 'Biên bản CTCN',
      sender: 'Kế toán tổng hợp',
      msgId: `EXT_CTCN_R${rowNum}`,
    });
    cnCount++;
  });
  console.log(`- Loaded ${cnCount} records from BTH_CTCN (Đã bỏ qua ${cnSaoSangSkipped} dòng nội bộ Sao Sáng, ${cnFutureSkipped} dòng kế hoạch tương lai)`);

  // 1.3 Đọc dữ liệu từ file backup gốc để lấy các chuyến gần đây của WhatsApp
  let recentCount = 0;
  if (fs.existsSync(backupFile)) {
    const wbCur = new ExcelJS.Workbook();
    await wbCur.xlsx.readFile(backupFile);
    const wsCur = wbCur.getWorksheet('Chat thai') || wbCur.worksheets[0];

    const headers = [];
    wsCur.getRow(1).eachCell({ includeEmpty: true }, (c, colNum) => {
      headers[colNum] = String(c.value?.text || c.value || '').trim().toLowerCase();
    });

    const colNgay = headers.findIndex(h => h && /ngày|date/.test(h)) || 2;
    const colGio = headers.findIndex(h => h && /giờ|gio|time/.test(h)) || 3;
    const colTen = headers.findIndex(h => h && /tên chất thải|chất thải/.test(h)) || 4;
    const colMa = headers.findIndex(h => h && /mã ctnh|mã/.test(h)) || 5;
    const colNguon = headers.findIndex(h => h && /chủ nguồn thải|nguồn thải|bên giao|công ty/.test(h)) || 6;
    const colKhoiLuong = headers.findIndex(h => h && /khối lượng|kg/.test(h)) || 7;
    const colBienSo = headers.findIndex(h => h && /biển số/.test(h)) || 8;
    const colLoaiCT = headers.findIndex(h => h && /loại chứng từ/.test(h)) || 9;
    const colGhiChu = headers.findIndex(h => h && /ghi chú/.test(h)) || 11;
    const colNguoiGui = headers.findIndex(h => h && /người gửi/.test(h)) || 12;
    const colMsgId = headers.findIndex(h => h && /msg id|id/.test(h)) || 14;

    wsCur.eachRow((r, rowNum) => {
      if (rowNum === 1) return;
      const dateStr = parseDateDMY(r.getCell(colNgay).value);
      const weightRaw = String(r.getCell(colKhoiLuong).value || '').trim();
      const isSolid = /^[Rr]/i.test(weightRaw);
      const isRevoked = /^TH/i.test(weightRaw);
      if (isSolid || isRevoked) return;

      const timeStr = String(r.getCell(colGio).value || '').trim();
      const company = String(r.getCell(colNguon).value || '').trim();
      const wasteName = String(r.getCell(colTen).value || '').trim();
      const wasteCode = colMa ? String(r.getCell(colMa).value || '').trim() : '';
      const weightNum = parseFloat(weightRaw.replace(/\./g, '').replace(',', '.')) || 0;
      const plate = String(r.getCell(colBienSo).value || '').trim();
      const note = colGhiChu ? String(r.getCell(colGhiChu).value || '').trim() : '';
      const docType = colLoaiCT ? String(r.getCell(colLoaiCT).value || '').trim() : '';
      const sender = colNguoiGui ? String(r.getCell(colNguoiGui).value || '').trim() : '';
      const msgId = colMsgId ? String(r.getCell(colMsgId).value || '').trim() : '';

      let isUnsavedFromPKD = false;
      if (dateStr === '10/11/2026') {
        isUnsavedFromPKD = true;
      } else if (dateStr === '09/11/2026') {
        if (['14:55', '15:23', '15:38'].includes(timeStr) || weightNum === 11180 || weightNum === 6865 || weightNum === 1770) {
          isUnsavedFromPKD = true;
        }
      } else if (dateStr === '07/11/2026' && company.toLowerCase().includes('shining') && weightNum === 4000) {
        isUnsavedFromPKD = true;
      }

      if (isUnsavedFromPKD) {
        mergedRecords.push({
          sourceType: 'WHATSAPP_BOT',
          company: company,
          wasteName: wasteName,
          wasteCode: wasteCode,
          date: dateStr,
          time: timeStr,
          plateNumber: plate,
          weight: weightNum,
          note: note,
          docType: docType || 'Ảnh phiếu cân WhatsApp',
          sender: sender,
          msgId: msgId || `BOT_R${rowNum}`,
        });
        recentCount++;
      }
    });
  }
  console.log(`- Loaded ${recentCount} chuyến thực tế từ WhatsApp chưa có trong file phòng kinh doanh.`);

  // 1.4 Giữ lại thông tin chi tiết (giờ, biển số xe, ghi chú) cho các dòng đã khớp dữ liệu
  mergedRecords.forEach((rec) => {
    // Hongxiang 3780 ngày 05/11
    if (rec.date === '05/11/2026' && rec.weight === 3780) {
      rec.time = '09:17';
      rec.plateNumber = '99C-04155';
      rec.note = '05/11 xe 04155 hút axit hongxiang';
    }
    // Cayi ngày 06/11 (gán biển số xe đã bóc tách từ tin nhắn WhatsApp)
    if (rec.date === '06/11/2026') {
      if (rec.weight === 3570) { rec.time = '17:11'; rec.plateNumber = '99C-041.55'; rec.note = '6/11 sáng xe 4155 cayi hút nước thải bể phốt'; }
      if (rec.weight === 3965) { rec.time = '17:11'; rec.plateNumber = '99C-097.55'; rec.note = '6/11 sáng xe 9755 cayi hút nước thải bể phốt'; }
      if (rec.weight === 6510) { rec.time = '17:11'; rec.plateNumber = '99C-124.36'; rec.note = '6/11 chiều xe 12436 cayi hút bể phốt'; }
    }
    // Valueplus ngày 09/11 (5.000 kg)
    if (rec.date === '09/11/2026' && rec.weight === 5000 && rec.company.toLowerCase().includes('valueplus')) {
      rec.time = '09:20';
      rec.plateNumber = '99C-04155';
      rec.note = '9/11 xe 09755 hút axit TH về cty (5 m³)';
    }
    // TH Tech ngày 09/11
    if (rec.date === '09/11/2026' && rec.weight === 4050) {
      rec.time = '09:20';
      rec.plateNumber = '99C-09755';
    }
    // SEVT ngày 09/11 (10610 kg)
    if (rec.date === '09/11/2026' && rec.weight === 10610) {
      rec.time = '03:30';
      rec.plateNumber = '99H-092.28';
    }
  });

  // 1.5 Sắp xếp tăng dần theo ngày & giờ
  mergedRecords.sort((a, b) => {
    const da = parseDateObj(a.date);
    const db = parseDateObj(b.date);
    if (da.getTime() !== db.getTime()) return da.getTime() - db.getTime();
    return (a.time || '').localeCompare(b.time || '');
  });

  console.log(`2. Tổng cộng số dòng sau khi gộp và loại bỏ nội bộ Sao Sáng: ${mergedRecords.length}`);

  // 3. Khởi tạo workbook mới với cấu trúc cột đã bỏ D, J, K, O
  const outWb = new ExcelJS.Workbook();
  outWb.creator = 'Antigravity Waste Tracker';
  outWb.created = new Date();

  const wsOut = outWb.addWorksheet('DuLieu', {
    views: [
      {
        state: 'frozen',
        ySplit: 1, // Cố định dòng 1 tiêu đề
        zoomScale: 90,
        showGridLines: true,
      }
    ]
  });

  // 9 Cột hiển thị (đã bỏ D - Tên hợp đồng, J - Số chứng từ, K - Phương pháp xử lý)
  // + 3 Cột kỹ thuật ẩn (đã bỏ O - Thời gian gửi)
  wsOut.columns = [
    { header: 'STT', key: 'stt', width: 7 },
    { header: 'Ngày tiếp nhận', key: 'ngay', width: 15 },
    { header: 'Giờ', key: 'gio', width: 9 },
    { header: 'Công ty', key: 'congTy', width: 26 },
    { header: 'Tên chất thải', key: 'tenChatThai', width: 36 },
    { header: 'Mã CTNH', key: 'maCtnh', width: 14 },
    { header: 'Khối lượng (kg)', key: 'khoiLuong', width: 17 },
    { header: 'Biển số xe', key: 'bienSoXe', width: 15 },
    { header: 'Ghi chú', key: 'ghiChu', width: 32 },
    // Hidden technical columns
    { header: 'Loại chứng từ', key: 'loaiChungTu', width: 16, hidden: true },
    { header: 'Người gửi', key: 'nguoiGui', width: 18, hidden: true },
    { header: 'Msg ID (dedup)', key: 'msgId', width: 22, hidden: true },
  ];

  // Header styling (Row 1)
  const headerRow = wsOut.getRow(1);
  headerRow.height = 36;
  headerRow.eachCell({ includeEmpty: true }, (cell) => {
    cell.font = {
      name: 'Times New Roman',
      size: 11,
      bold: true,
      color: { argb: 'FFFFFFFF' },
    };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF1F4E79' }, // Navy blue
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
    r.getCell(3).value = rec.time || ''; // Giờ
    r.getCell(4).value = rec.company || ''; // Công ty
    r.getCell(5).value = rec.wasteName || ''; // Tên chất thải
    r.getCell(6).value = rec.wasteCode || ''; // Mã CTNH
    r.getCell(7).value = rec.weight; // Khối lượng (kg)
    r.getCell(7).numFmt = '#,##0';
    r.getCell(8).value = rec.plateNumber || ''; // Biển số xe
    r.getCell(9).value = rec.note || ''; // Ghi chú

    // Hidden bot columns
    r.getCell(10).value = rec.docType || '';
    r.getCell(11).value = rec.sender || '';
    r.getCell(12).value = rec.msgId || '';

    // Zebra striping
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

      if ([1, 2, 3, 6, 8].includes(colNumber)) {
        cell.alignment = { vertical: 'middle', horizontal: 'center' };
      } else if (colNumber === 7) {
        cell.alignment = { vertical: 'middle', horizontal: 'right' };
      } else {
        cell.alignment = { vertical: 'middle', horizontal: 'left' };
      }
    });

    r.commit();
  });

  console.log(`3. Writing to target file: ${targetFile}`);
  await wsOut.workbook.xlsx.writeFile(targetFile);
  console.log('✅ Đã tạo thành công file Theo_doi_nuoc_thai_ve.xlsx!');

  // Sync to Desktop
  const desktopFile = path.join(process.env.USERPROFILE || 'C:\\Users\\LENOVO', 'Desktop', 'Theo_doi_nuoc_thai_ve.xlsx');
  try {
    fs.copyFileSync(targetFile, desktopFile);
    console.log(`✅ Đã copy bản xem sang Desktop: ${desktopFile}`);
  } catch (err) {
    console.warn(`⚠️ Chưa copy được sang Desktop (file có thể đang mở): ${err.message}`);
  }
}

rebuild().catch(console.error);
