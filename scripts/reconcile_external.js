import ExcelJS from 'exceljs';
import path from 'path';
import fs from 'fs';
import config from '../src/config.js';
import { parseDateSafe } from '../src/excel.js';
import { isSepticWaste } from '../src/reporter.js';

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

export async function reconcileExternalFile(externalFilePath) {
  const extPath = externalFilePath || path.resolve('File du lieu ben ngoai/Bảng tổng hợp CTNH và CTCN 9.11.2026.xlsx');
  const curPath = config.EXCEL_PATH;

  if (!fs.existsSync(extPath)) {
    console.error(`❌ Không tìm thấy file phòng kinh doanh tại: ${extPath}`);
    return null;
  }
  if (!fs.existsSync(curPath)) {
    console.error(`❌ Không tìm thấy file hệ thống tại: ${curPath}`);
    return null;
  }

  console.log(`\n🔍 ĐANG ĐỐI CHIẾU DỮ LIỆU:`);
  console.log(`- File Phòng kinh doanh: ${path.basename(extPath)}`);
  console.log(`- File Theo dõi nội bộ : ${path.basename(curPath)}`);

  // 1. Đọc dữ liệu từ file ngoài
  const wbExt = new ExcelJS.Workbook();
  await wbExt.xlsx.readFile(extPath);

  const extTrips = [];
  let saoSangSkipped = 0;

  // 1.1 Sheet BTH_CTNH
  const wsNH = wbExt.getWorksheet('BTH_CTNH');
  if (wsNH) {
    wsNH.eachRow((r, rowNum) => {
      if (rowNum <= 4) return;
      const pp = String(r.getCell(12).value || '').trim().toUpperCase();
      if (pp !== 'XLNT') return;
      const dateStr = parseDateDMY(r.getCell(7).value);
      const weight = parseFloat(r.getCell(10).value) || 0;
      const comp = String(r.getCell(3).value || r.getCell(2).value || '').trim();
      const waste = String(r.getCell(4).value || '').trim();
      const plate = String(r.getCell(8).value || '').trim();
      const note = String(r.getCell(13).value || '').trim();

      extTrips.push({
        sourceSheet: 'BTH_CTNH',
        rowNum,
        date: dateStr,
        company: comp,
        wasteName: waste,
        weight,
        plateNumber: plate,
        note,
      });
    });
  }

  // 1.2 Sheet BTH_CTCN
  const wsCN = wbExt.getWorksheet('BTH_CTCN');
  if (wsCN) {
    wsCN.eachRow((r, rowNum) => {
      if (rowNum <= 2) return;
      const pp = String(r.getCell(9).value || '').trim().toUpperCase();
      if (pp !== 'XLNT') return;

      const compShort = String(r.getCell(3).value || '').trim();
      const compFull = String(r.getCell(2).value || '').trim();
      const combinedComp = `${compShort} ${compFull}`.toLowerCase();

      // BỎ QUA TẤT CẢ NƯỚC THẢI CỦA CÔNG TY "SAO SÁNG" (NỘI BỘ)
      if (combinedComp.includes('sao sáng') || combinedComp.includes('sao sang')) {
        saoSangSkipped++;
        return;
      }

      const dateStr = parseDateDMY(r.getCell(5).value);
      // Bỏ qua dòng tương lai
      if (dateStr && dateStr.includes('/2026')) {
        const parts = dateStr.split('/');
        const d = parseInt(parts[0], 10);
        const m = parseInt(parts[1], 10);
        if (m === 11 && d > 10) return;
        if (m === 12) return;
      }

      const weight = parseFloat(r.getCell(7).value) || 0;
      const waste = String(r.getCell(4).value || '').trim();
      const note = String(r.getCell(10).value || '').trim();

      extTrips.push({
        sourceSheet: 'BTH_CTCN',
        rowNum,
        date: dateStr,
        company: compShort || compFull,
        wasteName: waste,
        weight,
        plateNumber: '',
        note,
      });
    });
  }

  // 2. Đọc file theo dõi hiện tại (cào từ WhatsApp)
  const wbCur = new ExcelJS.Workbook();
  await wbCur.xlsx.readFile(curPath);
  const wsCur = wbCur.getWorksheet('DuLieu') || wbCur.worksheets[0];

  const botTrips = [];
  wsCur.eachRow((r, rowNum) => {
    if (rowNum <= 1) return;
    const dateStr = parseDateDMY(r.getCell(2).value);
    const timeStr = String(r.getCell(3).value || '').trim();
    const comp = String(r.getCell(4).value || '').trim();
    const waste = String(r.getCell(5).value || '').trim();
    const weightRaw = String(r.getCell(7).value || '').trim();
    const isSolid = /^[Rr]/i.test(weightRaw);
    const isRevoked = /^TH/i.test(weightRaw);
    if (isSolid || isRevoked) return;

    const weight = parseFloat(weightRaw.replace(/\./g, '').replace(',', '.')) || 0;
    const plate = String(r.getCell(8).value || '').trim();
    const note = String(r.getCell(9).value || '').trim();
    const docType = String(r.getCell(10).value || '').trim();
    const sender = String(r.getCell(11).value || '').trim();
    const msgId = String(r.getCell(12).value || '').trim();

    botTrips.push({
      rowNum,
      date: dateStr,
      time: timeStr,
      company: comp,
      wasteName: waste,
      weight,
      plateNumber: plate,
      note,
      docType,
      sender,
      msgId,
    });
  });

  console.log(`\n📊 TỔNG QUAN:`);
  console.log(`- Số chuyến hợp lệ từ file Phòng kinh doanh: ${extTrips.length} chuyến (đã loại bỏ ${saoSangSkipped} dòng nội bộ Sao Sáng)`);
  console.log(`- Số chuyến trong file theo dõi hiện tại   : ${botTrips.length} chuyến`);

  // 3. Tiến hành đối chiếu các chuyến trong tháng gần nhất (tháng 11/2026)
  const novExt = extTrips.filter(t => t.date && t.date.includes('/11/2026'));
  const novBot = botTrips.filter(t => t.date && t.date.includes('/11/2026'));

  console.log(`\n🔎 ĐỐI CHIẾU THÁNG 11/2026:`);
  console.log(`- File Phòng kinh doanh: ${novExt.length} chuyến`);
  console.log(`- File Cào WhatsApp    : ${novBot.length} chuyến`);

  const discrepancies = [];
  const onlyInBot = [];
  const onlyInPKD = [];
  const matched = [];

  // Tìm các chuyến có trong bot nhưng chưa có trong PKD
  for (const b of novBot) {
    const match = novExt.find(e => e.date === b.date && Math.abs(e.weight - b.weight) <= 10);
    if (!match) {
      onlyInBot.push(b);
    } else {
      matched.push({ bot: b, pkd: match });
    }
  }

  // Tìm các chuyến có trong PKD nhưng chưa có trong bot
  for (const e of novExt) {
    const match = novBot.find(b => b.date === e.date && Math.abs(b.weight - e.weight) <= 10);
    if (!match) {
      onlyInPKD.push(e);
    }
  }

  console.log(`\n✅ Số chuyến khớp hoàn toàn số liệu: ${matched.length} chuyến`);
  console.log(`👉 Các chuyến khớp sẽ GIỮ LẠI đầy đủ các cột chi tiết từ bot (Giờ, Biển số xe, Ghi chú, Msg ID).`);

  if (onlyInBot.length > 0) {
    console.log(`\n📌 CÁC CHUYẾN CÓ TRONG BOT WHATSAPP NHƯNG CHƯA CÓ TRONG FILE PHÒNG KINH DOANH (${onlyInBot.length} chuyến):`);
    onlyInBot.forEach(b => {
      const isSeptic = isSepticWaste(b.wasteName, b.note) ? ' [Bể phốt]' : '';
      console.log(`  • Ngày ${b.date} ${b.time || ''} | ${b.company} | ${b.weight} kg | Xe: ${b.plateNumber || 'Chưa rõ'}${isSeptic}`);
    });
  }

  if (onlyInPKD.length > 0) {
    console.log(`\n⚠️ CÁC CHUYẾN CÓ TRONG FILE PHÒNG KINH DOANH NHƯNG BOT CHƯA CÀO ĐƯỢC (${onlyInPKD.length} chuyến):`);
    onlyInPKD.forEach(e => {
      console.log(`  • [${e.sourceSheet}] Ngày ${e.date} | ${e.company} | ${e.wasteName} | ${e.weight} kg`);
    });
  }

  return {
    extTotal: extTrips.length,
    botTotal: botTrips.length,
    saoSangSkipped,
    matchedCount: matched.length,
    onlyInBot,
    onlyInPKD,
  };
}

if (process.argv[1] && process.argv[1].endsWith('reconcile_external.js')) {
  reconcileExternalFile().catch(console.error);
}
