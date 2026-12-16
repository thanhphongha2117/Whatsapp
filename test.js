// test.js
// Bộ kiểm thử tự động toàn diện cho tất cả module cốt lõi của hệ thống

import path from 'path';
import fs from 'fs';

import config from './src/config.js';
import {
  initDB,
  isProcessed,
  markProcessed,
  markRevoked,
  getRevokedMessagesInShift,
  getProcessedCount,
  close as closeDB,
  getLastSuccessfulMessageTimestamp,
  getSessionAuditStats,
  createPendingConfirmation,
  getPendingConfirmation,
  resolvePendingConfirmation,
  isTrustedUser,
  addTrustedUser,
  removeTrustedUser,
  getTrustedUsers,
} from './src/database.js';
import { normalizeWeight, isCompanyTanker, classifyWeight, validateRecordSanity } from './src/classifier.js';
import { initExcel, appendRecords, saveExcel, revokeRecordInExcel, updateRecordInExcel, readExcelForReport, formatDateToDMY, parseDateSafe } from './src/excel.js';
import { calculateShiftReport, formatReportMessage, formatNumber, formatEstimatedM3, isReportMessageForShift, formatShortDate, isSepticWaste } from './src/reporter.js';
import { parseGeminiResponse, QuotaExhaustedError, resolveTripDate, formatDateToISO } from './src/processor.js';
import { parseMessageDateTime } from './src/scraper.js';
import { parseQueryText, executeQuery, parseVietnameseNumber, executeRegexQuery } from './src/query.js';

async function runTests() {
  console.log('');
  console.log('╔══════════════════════════════════════════════════════════════════════╗');
  console.log('║       🧪 CHẠY TOÀN BỘ BỘ KIỂM THỬ (UNIT TESTS) CHO HỆ THỐNG          ║');
  console.log('╚══════════════════════════════════════════════════════════════════════╝');
  console.log('');

  let passed = 0;
  let failed = 0;

  function assert(condition, testName) {
    if (condition) {
      console.log(`  ✅ [PASS] ${testName}`);
      passed++;
    } else {
      console.error(`  ❌ [FAIL] ${testName}`);
      failed++;
    }
  }

  // ──────────────────────────────────────────────
  // TEST 1: Cấu hình hệ thống (config.js)
  // ──────────────────────────────────────────────
  console.log('📌 1. Kiểm thử cấu hình (config.js):');
  assert(Boolean(config.PROJECT_DIR), 'PROJECT_DIR được xác định chính xác');
  assert(Boolean(config.GROUP_NAME), 'GROUP_NAME mặc định tồn tại');
  assert(Array.isArray(config.COMPANY_TANKERS) && config.COMPANY_TANKERS.length === 4, '4 xe bồn công ty được cấu hình');
  assert(config.COLD_START_WAIT_MS === 15000, 'Cold start wait đúng 15 giây');

  // ──────────────────────────────────────────────
  // TEST 2: Module CSDL SQLite (database.js)
  // ──────────────────────────────────────────────
  console.log('\n📌 2. Kiểm thử CSDL SQLite chống trùng (database.js):');
  const testDbPath = path.resolve(config.PROJECT_DIR, './data/test_state.db');
  if (fs.existsSync(testDbPath)) fs.unlinkSync(testDbPath);

  const db = initDB(testDbPath);
  assert(isProcessed(db, 'msg-001') === false, 'Tin nhắn mới chưa tồn tại trong DB');

  markProcessed(db, 'msg-001', {
    groupName: 'Test Group',
    sender: 'Nguyen Van A',
    date: '2026-10-30',
    time: '10:00',
    wasteName: 'Nước thải',
    weight: 6090,
    plateNumber: '99C-04155'
  });

  assert(isProcessed(db, 'msg-001') === true, 'Đánh dấu đã xử lý thành công');
  assert(getProcessedCount(db) === 1, 'Tổng số tin đã xử lý tăng lên 1');

  // Kiểm thử lưu và cập nhật pending confirmation (hỏi ý kiến Telegram)
  const pendingId = createPendingConfirmation(db, {
    msgId: 'msg-conf-01',
    date: '2026-11-09',
    time: '09:20',
    wasteName: 'Nước bể phốt thải',
    source: 'Cty Valueplus Vina',
    plateNumber: '99C-04155',
    rawWeight: 5,
    proposedWeight: 5000,
    proposedUnitNote: '5 m³',
    reason: 'Chưa rõ đơn vị m³ hay kg',
  });
  assert(typeof pendingId === 'number' && pendingId > 0, 'Tạo yêu cầu xác nhận pending_confirmations thành công');

  const pendingItem = getPendingConfirmation(db, pendingId);
  assert(pendingItem && pendingItem.msg_id === 'msg-conf-01', 'Đọc đúng bản ghi pending theo ID');
  assert(pendingItem.status === 'pending', 'Trạng thái ban đầu là "pending"');

  resolvePendingConfirmation(db, pendingId, { status: 'approved', resolvedWeight: 5000 });
  const resolvedItem = getPendingConfirmation(db, pendingId);
  assert(resolvedItem.status === 'approved' && resolvedItem.resolved_weight === '5000', 'Giải quyết xác nhận thành công');

  // Kiểm thử Quản lý danh sách người dùng tin cậy Telegram
  assert(isTrustedUser(db, '999999999') === false, 'Người dùng mới chưa nằm trong danh sách tin cậy');

  addTrustedUser(db, {
    chatId: '999999999',
    firstName: 'Nguyen Van B',
    username: 'vanb99',
    role: 'user',
  });
  assert(isTrustedUser(db, '999999999') === true, 'Thêm người dùng vào danh sách tin cậy thành công');

  const trustedList = getTrustedUsers(db);
  assert(trustedList.length >= 1 && trustedList.some((u) => u.chat_id === '999999999'), 'Lấy danh sách người dùng tin cậy chính xác');

  const removedOk = removeTrustedUser(db, '999999999');
  assert(removedOk === true && isTrustedUser(db, '999999999') === false, 'Xóa người dùng khỏi danh sách tin cậy thành công');

  closeDB(db);
  if (fs.existsSync(testDbPath)) fs.unlinkSync(testDbPath);

  // ──────────────────────────────────────────────
  // TEST 3: Module Phân loại & Chuẩn hóa (classifier.js)
  // ──────────────────────────────────────────────
  console.log('\n📌 3. Kiểm thử phân loại rác/nước thải & xe bồn (classifier.js):');

  // 3.1: Chuẩn hoá khối lượng
  assert(normalizeWeight('6.090') === 6090, 'Dấu chấm hàng nghìn "6.090" -> 6090');
  assert(normalizeWeight('12.500 kg') === 12500, '"12.500 kg" -> 12500');
  assert(normalizeWeight('450') === 450, '"450" -> 450');
  assert(normalizeWeight('R450') === 450, '"R450" -> 450');
  assert(normalizeWeight('5 m3') === 5000, '"5 m3" quy đổi thành 5000 kg');
  assert(normalizeWeight('5 m³') === 5000, '"5 m³" quy đổi thành 5000 kg');
  assert(normalizeWeight('5 khối') === 5000, '"5 khối" quy đổi thành 5000 kg');
  assert(normalizeWeight('5 mét khối') === 5000, '"5 mét khối" quy đổi thành 5000 kg');
  assert(normalizeWeight('3.5 m3') === 3500, '"3.5 m3" quy đổi thành 3500 kg');

  // 3.2: Nhận diện xe bồn công ty
  assert(isCompanyTanker('99C-04155') === true, 'Khớp đầy đủ 99C-04155');
  assert(isCompanyTanker('99H-09228') === true, 'Khớp đầy đủ 99H-09228');
  assert(isCompanyTanker('04155') === true, 'Khớp thiếu 99C: "04155"');
  assert(isCompanyTanker('041.55') === true, 'Khớp dạng có dấu chấm: "041.55"');
  assert(isCompanyTanker('12650') === true, 'Khớp thiếu 99C: "12650"');
  assert(isCompanyTanker('29C-88888') === false, 'Không khớp xe ngoài: 29C-88888');

  // 3.3: Quy tắc nghiệp vụ xe bồn (Luôn là Nước thải / Bùn, không bao giờ gắn R)
  const tankerRes1 = classifyWeight('6.090', 'Rác thải nhà máy', '99C-04155');
  assert(tankerRes1.wasteType === 'Nước thải', 'Xe bồn bị đọc nhầm thành rác -> Tự động sửa thành "Nước thải"');
  assert(tankerRes1.weight === 6090, 'Xe bồn khối lượng giữ nguyên số nguyên (không có R)');

  const tankerRes2 = classifyWeight('5000', 'Bùn bể phốt', '09228');
  assert(tankerRes2.wasteType === 'Bùn', 'Xe bồn chở bùn -> Giữ "Bùn"');
  assert(tankerRes2.weight === 5000, 'Bùn khối lượng là số nguyên');

  // 3.4: Quy tắc nghiệp vụ chất thải rắn (Gắn tiền tố "R")
  const solidRes1 = classifyWeight('450', 'Giẻ lau dính keo', '29C-12345');
  assert(solidRes1.weight === 'R450', 'Chất thải keo/giẻ xe ngoài -> Gắn tiền tố "R450"');
  assert(solidRes1.isSolidWaste === true, 'Đánh dấu là chất thải rắn');

  const solidRes2 = classifyWeight('1200', 'Rác sinh hoạt', '99A-55555');
  assert(solidRes2.weight === 'R1200', 'Rác sinh hoạt xe ngoài -> "R1200"');

  // 3.5: Chất lỏng xe ngoài giữ nguyên số nguyên
  const liquidRes = classifyWeight('7000', 'Nước thải xi mạ', '29C-99999');
  assert(liquidRes.weight === 7000, 'Nước thải xe ngoài giữ nguyên số nguyên 7000');

  // 3.6: Quy tắc quy đổi m3 và yêu cầu xác nhận khi chưa rõ đơn vị
  const septicRes1 = classifyWeight('5 m3', 'Nước bể phốt thải', '99C-04155');
  assert(septicRes1.weight === 5000, 'Chứng từ ghi rõ "5 m3" -> quy đổi thành 5000 kg');
  assert(septicRes1.needsConfirmation === false, 'Đã ghi rõ đơn vị m3 -> không cần hỏi lại');
  assert(Boolean(septicRes1.unitNote && septicRes1.unitNote.includes('5 m³')), 'Có ghi chú 5 m³ trong unitNote');

  const septicRes2 = classifyWeight('5', 'Nước bể phốt thải', '99C-04155');
  assert(septicRes2.weight === 5, 'Không tự động máy móc: Chưa ghi rõ đơn vị thì giữ số gốc 5 kg');
  assert(septicRes2.needsConfirmation === true, 'Kích hoạt cờ needsConfirmation = true để hỏi ý kiến qua Telegram');
  assert(septicRes2.proposedWeight === 5000, 'Đề xuất phương án quy đổi 5000 kg để quản lý chọn');
  assert(septicRes2.proposedUnitNote === '5 m³', 'Ghi rõ đơn vị đề xuất là 5 m³');

  // ──────────────────────────────────────────────
  // TEST 4: Module Excel (excel.js)
  // ──────────────────────────────────────────────
  console.log('\n📌 4. Kiểm thử ghi/đọc Excel & tính báo cáo (excel.js):');
  const testExcelPath = path.resolve(config.PROJECT_DIR, './data/test_unit.xlsx');
  if (fs.existsSync(testExcelPath)) fs.unlinkSync(testExcelPath);

  const wb = await initExcel(testExcelPath);
  assert(Boolean(wb.getWorksheet('DuLieu')), 'Tạo worksheet "DuLieu" thành công');

  const records = [
    {
      date: '2026-10-30',
      time: '09:00',
      wasteName: 'Nước thải công nghiệp',
      source: 'Cty Alpha',
      weight: 6090,
      plateNumber: '99C-04155',
      docType: 'Phiếu cân',
      sender: 'Tai xe A',
      msgId: 'msg-t1',
    },
    {
      date: '30/10/2026',
      time: '10:00',
      wasteName: 'Giẻ lau dính dầu',
      source: 'Cty Beta',
      weight: 'R350',
      plateNumber: '29C-11111',
      docType: 'Biên bản',
      sender: 'Tai xe B',
      msgId: 'msg-t2',
    },
    {
      date: '30/10/2026',
      time: '11:30',
      wasteName: 'Nước thải sinh hoạt',
      source: 'Cty Gamma',
      weight: 4000,
      plateNumber: '99H-09228',
      docType: 'Phiếu cân',
      sender: 'Tai xe C',
      msgId: 'msg-t3',
    },
  ];

  const added = await appendRecords(wb, records);
  assert(added === 3, 'Ghi đủ 3 bản ghi vào worksheet');
  await saveExcel(wb, testExcelPath);

  // Đọc lại để tính báo cáo
  const rangeStart = new Date(2026, 9, 30, 0, 0, 0);
  const rangeEnd = new Date(2026, 9, 30, 23, 59, 59);
  const excelData = await readExcelForReport(testExcelPath, rangeStart, rangeEnd);

  assert(excelData.totalWaterWaste === 10090, 'Tổng nước thải đúng = 6090 + 4000 = 10090 kg (bỏ qua R350)');
  assert(excelData.totalTrips === 2, 'Tổng số chuyến nước thải đúng = 2 chuyến');

  // Kiểm thử cập nhật số liệu Excel qua updateRecordInExcel (khi quản lý duyệt)
  const updatedRec = await updateRecordInExcel(testExcelPath, {
    msgId: 'msg-t1',
    newWeight: 8000,
    newNote: 'Đã duyệt sửa',
  });
  assert(updatedRec && updatedRec.newWeight === 8000, 'updateRecordInExcel cập nhật thành công');

  const afterUpdate = await readExcelForReport(testExcelPath, rangeStart, rangeEnd);
  assert(afterUpdate.totalWaterWaste === 8000 + 4000, 'Tổng nước thải sau khi sửa cập nhật đúng = 12000 kg');

  if (fs.existsSync(testExcelPath)) fs.unlinkSync(testExcelPath);

  // ──────────────────────────────────────────────
  // TEST 5: Module Báo cáo theo ca & mốc giờ 8h10 / 14h10 (reporter.js)
  // ──────────────────────────────────────────────
  console.log('\n📌 5. Kiểm thử định dạng báo cáo & mốc giờ 8h10 / 14h10 (reporter.js):');
  assert(formatNumber(10090) === '10.090', 'formatNumber(10090) -> "10.090"');
  assert(formatNumber(1250000) === '1.250.000', 'formatNumber(1250000) -> "1.250.000"');

  // 5.1: Kiểm tra mốc tính giờ Ca sáng khi chạy lúc 8h10
  const fake8h10 = new Date(2026, 9, 31, 8, 10, 0);
  const morningShift = await calculateShiftReport(testExcelPath, fake8h10);
  assert(morningShift.shiftName === 'Ca sáng', 'Chạy lúc 8h10 nhận diện đúng Ca sáng');
  assert(morningShift.shiftStart.getDate() === 30 && morningShift.shiftStart.getHours() === 8, 'Ca sáng tính từ 8h hôm qua');
  assert(morningShift.shiftEnd.getDate() === 31 && morningShift.shiftEnd.getHours() === 8, 'Ca sáng kết thúc lúc 8h sáng nay');

  // 5.2: Kiểm tra mốc tính giờ Ca chiều khi chạy lúc 14h10
  const fake14h10 = new Date(2026, 9, 31, 14, 10, 0);
  const afternoonShift = await calculateShiftReport(testExcelPath, fake14h10);
  assert(afternoonShift.shiftName === 'Ca chiều', 'Chạy lúc 14h10 nhận diện đúng Ca chiều');
  assert(afternoonShift.shiftStart.getDate() === 31 && afternoonShift.shiftStart.getHours() === 8, 'Ca chiều tính từ 8h sáng nay');
  assert(afternoonShift.shiftEnd.getDate() === 31 && afternoonShift.shiftEnd.getHours() === 14, 'Ca chiều kết thúc lúc 14h chiều nay');

  // 5.3: Định dạng tin nhắn báo cáo
  const mockReportData = {
    shiftName: 'Ca chiều',
    dateStr: '30/10',
    todayDateStr: '30/10',
    periodText: 'từ 8h sáng đến 14h chiều',
    shiftTotal: 10090,
    shiftTrips: 2,
    shiftEntries: [
      { source: 'Cty Alpha', waterWeight: 6090, plateNumber: '99C-04155' },
      { source: 'Cty Gamma', waterWeight: 4000, plateNumber: '99H-09228' },
    ],
    sevenDayTotal: 85000,
    sevenDayTrips: 18,
    thirtyDayTotal: 340000,
    thirtyDayTrips: 72,
  };

  const reportMsg = formatReportMessage(mockReportData);
  assert(reportMsg.includes('*Nước thải về từ 8h đến 14h hôm nay, 30/10: 10.090 kg (2 chuyến)*'), 'Tiêu đề ca chiều in đậm đúng định dạng');
  assert(!reportMsg.includes('```'), 'Dùng cùng 1 phông chữ chuẩn, không dùng code block monospace');
  assert(reportMsg.includes('• Alpha: 6.090 kg (99C-04155)'), 'Rút gọn tên công ty và xuống dòng từng chuyến');
  assert(reportMsg.includes('- Tổng 7 ngày qua: 85.000 kg (18 chuyến)'), 'Thông tin 7 ngày đúng không in đậm');
  assert(reportMsg.includes('\nTổng 30 ngày qua: 340.000 kg (72 chuyến)'), 'Dòng Tổng 30 ngày không có dấu gạch ngang ở đầu');

  // Kiểm thử hiển thị ghi chú m3 khi có chuyến quy đổi thể tích
  const volumeMockData = {
    ...mockReportData,
    shiftTotal: 5000,
    shiftTrips: 1,
    shiftEntries: [
      { source: 'CÔNG TY TNHH VALUEPLUS VINA', waterWeight: 5000, plateNumber: '99C-04155', note: '9/11 xe 09755 hút axit TH về cty (5 m³)' }
    ],
  };
  const volumeReportMsg = formatReportMessage(volumeMockData);
  assert(volumeReportMsg.includes('• Valueplus Vina: 5.000 kg (99C-04155) (5 m³)'), 'Báo cáo hiển thị đúng 5.000 kg kèm ghi chú (5 m³)');
  assert(volumeReportMsg.includes(': 5.000 kg (1 chuyến)'), 'Tổng khối lượng tính đúng 5.000 kg');

  // Kiểm thử định dạng tiêu đề Ca sáng: thay "sáng nay" bằng ngày cụ thể
  assert(formatShortDate('03/11') === '3/11', 'formatShortDate: "03/11" -> "3/11"');
  assert(formatShortDate('04/11') === '4/11', 'formatShortDate: "04/11" -> "4/11"');
  const morningMockData = {
    ...mockReportData,
    shiftName: 'Ca sáng',
    yesterdayDateStr: '03/11',
    todayDateStr: '04/11',
  };
  const morningReportMsg = formatReportMessage(morningMockData);
  assert(morningReportMsg.includes('*Nước thải về từ 8h ngày 3/11 đến 8h ngày 4/11: 10.090 kg (2 chuyến)*'), 'Tiêu đề ca sáng thay "sáng nay" bằng ngày cụ thể "3/11 đến 8h ngày 4/11"');
  assert(!morningReportMsg.includes('sáng nay'), 'Tiêu đề ca sáng không còn chứa chữ "sáng nay"');

  // Kiểm thử quy đổi khối lượng trung bình sang m³ tạm tính (1 số sau dấu phẩy)
  assert(formatEstimatedM3(10000) === '10,0', 'formatEstimatedM3(10000) -> "10,0"');
  assert(formatEstimatedM3(700) === '0,7', 'formatEstimatedM3(700) -> "0,7"');
  assert(formatEstimatedM3(20000 / 30) === '0,7', 'formatEstimatedM3(20000/30) làm tròn 1 số sau dấu phẩy -> "0,7"');
  assert(formatEstimatedM3(0) === '0,0', 'formatEstimatedM3(0) -> "0,0"');
  assert(formatEstimatedM3(1234567) === '1.234,6', 'formatEstimatedM3(1234567) -> "1.234,6"');

  // Kiểm thử hiển thị trung bình 1 ngày của nước thải khác trong 7 ngày và 30 ngày (reporter.js)
  const avgMixedMsg = formatReportMessage({
    ...mockReportData,
    sevenDayTotal: 90000,
    sevenDayTrips: 14,
    sevenDaySepticTotal: 20000,
    sevenDaySepticTrips: 4,
    sevenDayOtherTotal: 70000,
    sevenDayOtherTrips: 10,
    thirtyDayTotal: 360000,
    thirtyDayTrips: 60,
    thirtyDaySepticTotal: 60000,
    thirtyDaySepticTrips: 10,
    thirtyDayOtherTotal: 300000,
    thirtyDayOtherTrips: 50,
  });
  assert(
    avgMixedMsg.includes('+ Bể phốt: 20.000 kg (4 chuyến) | Khác: 70.000 kg (10 chuyến, TB 10,0 m³/ngày tạm tính)'),
    '7 ngày qua hiển thị đúng trung bình 1 ngày của nước thải khác (70.000 / 7 / 1000 = 10,0 m³/ngày tạm tính)'
  );
  assert(
    avgMixedMsg.includes('+ Bể phốt: 60.000 kg (10 chuyến) | Khác: 300.000 kg (50 chuyến, TB 10,0 m³/ngày tạm tính)'),
    '30 ngày qua hiển thị đúng trung bình 1 ngày của nước thải khác (300.000 / 30 / 1000 = 10,0 m³/ngày tạm tính)'
  );

  const avgOtherOnlyMsg = formatReportMessage({
    ...mockReportData,
    sevenDayTotal: 35000,
    sevenDayTrips: 7,
    sevenDaySepticTotal: 0,
    sevenDaySepticTrips: 0,
    sevenDayOtherTotal: 35000,
    sevenDayOtherTrips: 7,
    thirtyDayTotal: 150000,
    thirtyDayTrips: 30,
    thirtyDaySepticTotal: 0,
    thirtyDaySepticTrips: 0,
    thirtyDayOtherTotal: 150000,
    thirtyDayOtherTrips: 30,
  });
  assert(
    avgOtherOnlyMsg.includes('+ Nước thải khác: 35.000 kg (7 chuyến, TB 5,0 m³/ngày tạm tính)'),
    '7 ngày qua chỉ có nước thải khác vẫn hiển thị TB 1 ngày (5,0 m³/ngày tạm tính)'
  );
  assert(
    avgOtherOnlyMsg.includes('+ Nước thải khác: 150.000 kg (30 chuyến, TB 5,0 m³/ngày tạm tính)'),
    '30 ngày qua chỉ có nước thải khác vẫn hiển thị TB 1 ngày (5,0 m³/ngày tạm tính)'
  );

  // 5.4: Nhận diện tin nhắn báo cáo theo ca để xóa tin nhắn cũ ngày hôm trước
  const morningReportText = '*Nước thải về từ 8h ngày 02/11 đến 8h sáng nay: 10.090 kg (2 chuyến)*\n• Cty Alpha: 6.090 kg\n- Tổng 7 ngày qua: 85.000 kg (18 chuyến)\nTổng 30 ngày qua: 340.000 kg (72 chuyến)';
  const newMorningReportText = '*Nước thải về từ 8h ngày 3/11 đến 8h ngày 4/11: 10.090 kg (2 chuyến)*\n• Cty Alpha: 6.090 kg\n- Tổng 7 ngày qua: 85.000 kg (18 chuyến)\nTổng 30 ngày qua: 340.000 kg (72 chuyến)';
  const afternoonReportText = '*Nước thải về từ 8h đến 14h hôm nay, 03/11: 5.000 kg (1 chuyến)*\n• Cty Gamma: 5.000 kg\n- Tổng 7 ngày qua: 85.000 kg (18 chuyến)\nTổng 30 ngày qua: 340.000 kg (72 chuyến)';
  const normalDriverText = '31/10 xe 04155 hút dầu thải bozhon về cty';

  assert(isReportMessageForShift(morningReportText, 'Ca sáng') === true, 'Nhận diện chính xác báo cáo Ca sáng cần xóa');
  assert(isReportMessageForShift(morningReportText, 'Ca chiều') === false, 'Không nhận nhầm báo cáo Ca sáng thành Ca chiều');
  assert(isReportMessageForShift(newMorningReportText, 'Ca sáng') === true, 'Nhận diện chính xác báo cáo Ca sáng định dạng mới cần xóa');
  assert(isReportMessageForShift(newMorningReportText, 'Ca chiều') === false, 'Không nhận nhầm báo cáo Ca sáng định dạng mới thành Ca chiều');
  assert(isReportMessageForShift(afternoonReportText, 'Ca chiều') === true, 'Nhận diện chính xác báo cáo Ca chiều cần xóa');
  assert(isReportMessageForShift(afternoonReportText, 'Ca sáng') === false, 'Không nhận nhầm báo cáo Ca chiều thành Ca sáng');
  assert(isReportMessageForShift(normalDriverText, 'Ca sáng') === false, 'Bỏ qua tin nhắn thường của lái xe (không xóa nhầm)');

  // ──────────────────────────────────────────────
  // TEST 6: Phân tích JSON Gemini (processor.js)
  // ──────────────────────────────────────────────
  console.log('\n📌 6. Kiểm thử phân tích phản hồi Gemini (processor.js):');
  const jsonWithMarkdown = '```json\n{"entries": [{"waste_name": "Nước thải", "weight_kg": "6.090", "plate_number": "99C-04155"}]}\n```';
  const parsed = parseGeminiResponse(jsonWithMarkdown);
  assert(Array.isArray(parsed.entries) && parsed.entries.length === 1, 'Bóc tách JSON nằm trong markdown code block thành công');
  assert(parsed.entries[0].weight_kg === '6.090', 'Dữ liệu trích xuất chính xác');
  const qErr = new QuotaExhaustedError('Hết hạn mức test');
  assert(qErr.isQuotaExhausted === true, 'QuotaExhaustedError có cờ isQuotaExhausted = true');
  assert(qErr.name === 'QuotaExhaustedError', 'Tên lỗi QuotaExhaustedError chính xác');

  // ──────────────────────────────────────────────
  // TEST 7: Chốt chặn 1 — Kiểm soát "Đủ tin nhắn" & Mốc T_start (scraper.js & database.js)
  // ──────────────────────────────────────────────
  console.log('\n📌 7. Kiểm thử Chốt chặn 1: T_start & Phân tích thời gian tin nhắn:');
  const parsedDt1 = parseMessageDateTime('2026-10-31', '14:30');
  assert(parsedDt1 instanceof Date && parsedDt1.getHours() === 14 && parsedDt1.getMinutes() === 30, 'parseMessageDateTime nhận diện ISO date YYYY-MM-DD');

  const parsedDt2 = parseMessageDateTime('31/10/2026', '08:15');
  assert(parsedDt2 instanceof Date && parsedDt2.getDate() === 31 && parsedDt2.getHours() === 8, 'parseMessageDateTime nhận diện định dạng VN DD/MM/YYYY');

  const testAuditDbPath = path.resolve(config.PROJECT_DIR, './data/test_audit_db.db');
  if (fs.existsSync(testAuditDbPath)) fs.unlinkSync(testAuditDbPath);
  const auditDb = initDB(testAuditDbPath);

  markProcessed(auditDb, 'msg-audit-1', {
    groupName: 'Test',
    sender: 'Driver 1',
    date: '2026-10-31',
    time: '10:00',
    wasteName: 'Nước thải',
    weight: 4000,
    plateNumber: '99C-04155',
    status: 'done',
    hasImage: 1,
    imagePath: 'C:\\whatsapp1\\data\\images\\msg_audit-1.jpg',
    visualRowCount: 1,
    extractedRowCount: 1,
  });

  const tStartInfo = getLastSuccessfulMessageTimestamp(auditDb);
  assert(Boolean(tStartInfo && tStartInfo.tStart), 'Lấy được mốc T_start từ tin nhắn thành công gần nhất');
  // 10:00 - 30 phút = 09:30
  assert(tStartInfo.tStart.getHours() === 9 && tStartInfo.tStart.getMinutes() === 30, 'T_start lùi đúng 30 phút gối đầu (10:00 -> 09:30)');

  // ──────────────────────────────────────────────
  // TEST 8: Chốt chặn 2 — Kiểm soát "Đủ dòng dữ liệu" (Row-Count Verification)
  // ──────────────────────────────────────────────
  console.log('\n📌 8. Kiểm thử Chốt chặn 2: Đủ dòng dữ liệu (Row-Count Verification):');
  const jsonWithRowCount = JSON.stringify({
    is_waste_document: true,
    visual_row_count: 3,
    entries: [
      { waste_name: 'Nước thải', weight_kg: '4.000', plate_number: '99C-09755' },
      { waste_name: 'Bùn', weight_kg: '5.000', plate_number: '99C-09755' },
    ],
  });
  const parsedRowCount = parseGeminiResponse(jsonWithRowCount);
  assert(parsedRowCount.visual_row_count === 3, 'Trích xuất visual_row_count = 3 từ JSON');
  assert(parsedRowCount.entries.length === 2, 'Trích xuất entries.length = 2 từ JSON');
  assert(parsedRowCount.entries.length < parsedRowCount.visual_row_count, 'Phát hiện thiếu dòng (entries.length < visual_row_count) để kích hoạt Auto-Remediation lần 2');

  // ──────────────────────────────────────────────
  // TEST 9: Chốt chặn 3 — Kiểm soát "Đúng số liệu" (Sanity Check)
  // ──────────────────────────────────────────────
  console.log('\n📌 9. Kiểm thử Chốt chặn 3: Sanity Check & Thẩm định tính hợp lý (classifier.js):');
  const validTankerCheck = validateRecordSanity({ weight: 6090, plateNumber: '99C-04155', isCompanyTanker: true });
  assert(validTankerCheck.isSuspect === false, 'Xe bồn công ty 6.090 kg hợp lệ -> suspect = false');

  const zeroWeightCheck = validateRecordSanity({ weight: 0, plateNumber: '99C-04155' });
  assert(zeroWeightCheck.isSuspect === true, 'Khối lượng = 0 kg -> suspect = true');

  const hugeWeightCheck = validateRecordSanity({ weight: 45000, plateNumber: '29C-11111' });
  assert(hugeWeightCheck.isSuspect === true, 'Khối lượng 45.000 kg (> 40.000 kg) -> suspect = true');

  const tinyTankerCheck = validateRecordSanity({ weight: 300, plateNumber: '99H-09228', isCompanyTanker: true });
  assert(tinyTankerCheck.isSuspect === true, 'Xe bồn công ty nhưng chỉ có 300 kg (< 500 kg) -> suspect = true');

  const validOutsideTruckCheck = validateRecordSanity({ weight: 1200, plateNumber: '29C-12345', isCompanyTanker: false });
  assert(validOutsideTruckCheck.isSuspect === false, 'Xe ngoài 1.200 kg hợp lệ -> suspect = false');

  // ──────────────────────────────────────────────
  // TEST 10: Chốt chặn 4 — Đối soát 3 tầng & Báo cáo minh bạch (reporter.js)
  // ──────────────────────────────────────────────
  console.log('\n📌 10. Kiểm thử Chốt chặn 4: Đối soát 3 tầng & Báo cáo minh bạch:');
  // Trường hợp 1: Khớp 100%
  const report100 = formatReportMessage({
    ...mockReportData,
    audit: {
      totalMessages: 5,
      detectedImages: 5,
      downloadedImages: 5,
      extractedRows: 6,
      scraperCompleted: true,
      showVerification: true,
      failedImages: [],
    },
  });
  assert(report100.includes('✅ Điểm danh: Đã rà soát đủ 5 tin nhắn (5 ảnh chứng từ -> 6 dòng số liệu).'), 'Báo cáo khớp 100% hiển thị dòng kiểm chứng minh bạch');

  // Trường hợp 2: Có ảnh lỗi không đọc được sau 3 lần thử
  const reportWarning = formatReportMessage({
    ...mockReportData,
    audit: {
      totalMessages: 5,
      failedImages: [{ time: '11:20' }],
    },
  });
  assert(reportWarning.includes('⚠️ CẢNH BÁO: Có 1 ảnh chứng từ (gửi lúc 11:20) chưa trích xuất được sau 3 lần thử, vui lòng kiểm tra thủ công!'), 'Báo cáo khi có ảnh lỗi hiển thị cảnh báo đỏ rõ ràng ở đầu');

  closeDB(auditDb);
  if (fs.existsSync(testAuditDbPath)) fs.unlinkSync(testAuditDbPath);

  // ──────────────────────────────────────────────
  // TEST 11: Cơ chế Thu hồi & Cập nhật số liệu cũ (Revocation & Remediation Engine)
  // ──────────────────────────────────────────────
  console.log('\n📌 11. Kiểm thử Cơ chế Thu hồi & Cập nhật số liệu cũ:');
  const testRevokeDbPath = path.resolve(config.PROJECT_DIR, './data/test_revoke.db');
  if (fs.existsSync(testRevokeDbPath)) fs.unlinkSync(testRevokeDbPath);
  const revokeDb = initDB(testRevokeDbPath);

  // Đăng ký 1 tin nhắn cũ thành công
  markProcessed(revokeDb, 'msg-rev-01', {
    sender: 'Quoc Cuong',
    date: '2026-10-31',
    time: '09:52',
    wasteName: 'Nước thải CNC',
    weight: '10340',
    plateNumber: '99H-09228',
    status: 'done',
  });

  // Giả lập phát hiện tin nhắn bị thu hồi
  const wasRevoked = markRevoked(revokeDb, 'msg-rev-01', 'Lái xe thu hồi tin nhắn trên WhatsApp');
  assert(wasRevoked === true, 'markRevoked tìm thấy và cập nhật bản ghi cũ thành công');

  const revokedList = getRevokedMessagesInShift(revokeDb, new Date(2026, 9, 31, 8, 0), new Date(2026, 9, 31, 14, 0));
  assert(revokedList.length === 1, 'getRevokedMessagesInShift lấy ra đúng 1 bản ghi bị thu hồi');
  assert(revokedList[0].weight.startsWith('TH'), 'Khối lượng trong DB được chuyển sang tiền tố TH');

  // Kiểm thử thu hồi trong Excel
  const testRevokeExcelPath = path.resolve(config.PROJECT_DIR, './data/test_revoke.xlsx');
  if (fs.existsSync(testRevokeExcelPath)) fs.unlinkSync(testRevokeExcelPath);
  const revokeWb = await initExcel(testRevokeExcelPath);
  await appendRecords(revokeWb, [
    {
      date: '31/10/2026',
      time: '09:45',
      wasteName: 'Nước thải',
      source: 'Cty Daeyang',
      weight: 800,
      plateNumber: '99C-18898',
      msgId: 'msg-valid-01',
    },
    {
      date: '31/10/2026',
      time: '09:48',
      wasteName: 'Dầu thải cơ',
      source: 'Cty Bozhon',
      weight: 1460,
      plateNumber: '99C-04155',
      msgId: 'msg-to-revoke-02',
    },
  ]);
  await saveExcel(revokeWb, testRevokeExcelPath);

  // Trước khi thu hồi: tổng nước thải = 800 + 1460 = 2260 kg (2 chuyến)
  const reportBefore = await readExcelForReport(testRevokeExcelPath, new Date(2026, 9, 31, 8, 0), new Date(2026, 9, 31, 14, 0));
  assert(reportBefore.totalWaterWaste === 2260, 'Trước thu hồi: Tổng nước thải = 2.260 kg');
  assert(reportBefore.totalTrips === 2, 'Trước thu hồi: Tổng số chuyến = 2 chuyến');

  // Thực hiện thu hồi chuyến Bozhon
  const excelRevoked = await revokeRecordInExcel(testRevokeExcelPath, 'msg-to-revoke-02', 'Lái xe xóa tin nhắn');
  assert(excelRevoked !== null, 'revokeRecordInExcel tìm thấy và xử lý đúng dòng cần thu hồi');
  assert(excelRevoked.oldWeight === '1460', 'Ghi nhận chính xác số kg cũ bị thu hồi là 1.460 kg');

  // Sau khi thu hồi: chuyến Bozhon phải bị loại trừ (chỉ còn 800 kg của Daeyang)
  const reportAfter = await readExcelForReport(testRevokeExcelPath, new Date(2026, 9, 31, 8, 0), new Date(2026, 9, 31, 14, 0));
  assert(reportAfter.totalWaterWaste === 800, 'Sau thu hồi: Tổng nước thải tự động giảm xuống 800 kg (đã trừ 1.460 kg)');
  assert(reportAfter.totalTrips === 1, 'Sau thu hồi: Tổng số chuyến tự động giảm còn 1 chuyến');

  // Kiểm thử định dạng thông báo thu hồi trong bản tin gửi WhatsApp
  const reportWithRevokeNotice = formatReportMessage({
    ...mockReportData,
    revokedEntries: revokedList,
  });
  assert(reportWithRevokeNotice.includes('🔄 Thu hồi: Đã loại trừ'), 'Bản tin WhatsApp hiển thị dòng thông báo thu hồi minh bạch');

  closeDB(revokeDb);
  if (fs.existsSync(testRevokeDbPath)) fs.unlinkSync(testRevokeDbPath);
  if (fs.existsSync(testRevokeExcelPath)) fs.unlinkSync(testRevokeExcelPath);

  // ──────────────────────────────────────────────
  // TEST 12: Phân tích câu hỏi tự nhiên & tra cứu (query.js)
  // ──────────────────────────────────────────────
  console.log('\n📌 12. Kiểm thử Phân tích câu hỏi tự nhiên & Tra cứu số liệu (query.js):');
  const mockNow = new Date(2026, 10, 6, 15, 0, 0); // 15:00 06/11/2026
  const q1 = parseQueryText('từ 12h đến 17h ngày 6/11 có những xe nào về', mockNow);
  assert(q1.isQuery === true, 'parseQueryText nhận diện được câu hỏi');
  assert(q1.startDate.getHours() === 12 && q1.endDate.getHours() === 17, 'Trích xuất chính xác khung giờ 12h - 17h');
  assert(q1.dateStr === '06/11/2026', 'Trích xuất chính xác ngày 06/11/2026');

  const q2 = parseQueryText('ngày 5/11 xe 04155', mockNow);
  assert(q2.plateFilter === '04155', 'Trích xuất chính xác biển số xe bồn 04155');
  assert(q2.dateStr === '05/11/2026', 'Trích xuất chính xác ngày 05/11/2026');

  const q3 = parseQueryText('từ 8h đến 14h hôm qua', mockNow);
  assert(q3.dateStr === '05/11/2026', 'Nhận diện đúng "hôm qua" là ngày 05/11/2026');
  assert(q3.startDate.getHours() === 8 && q3.endDate.getHours() === 14, 'Khung giờ 8h đến 14h chuẩn xác');

  // Kiểm thử chữ số tiếng Việt và truy vấn khoảng thời gian (7 ngày, 30 ngày, 3 ngày)
  assert(parseVietnameseNumber('ba') === 3, 'Chữ số tiếng Việt: "ba" -> 3');
  assert(parseVietnameseNumber('bảy') === 7, 'Chữ số tiếng Việt: "bảy" -> 7');
  assert(parseVietnameseNumber('mười') === 10, 'Chữ số tiếng Việt: "mười" -> 10');

  const now10Nov = new Date(2026, 10, 10, 13, 30, 0); // 13:30 10/11/2026
  const qRange7a = parseQueryText('Tổng lượng tổng lượng nước thải về 7 ngày gần nhất', now10Nov);
  assert(qRange7a.isRange === true && qRange7a.rangeDays === 7, 'Nhận diện đúng khoảng 7 ngày từ "7 ngày gần nhất"');

  const qRange7b = parseQueryText('Tổng 7 ngày gần đây', now10Nov);
  assert(qRange7b.isRange === true && qRange7b.rangeDays === 7, 'Nhận diện đúng khoảng 7 ngày từ "Tổng 7 ngày gần đây"');

  const qRange3 = parseQueryText('Trong ba ngày hôm nay có chuyến nào về mà có khối lượng là 3780 kg?', now10Nov);
  assert(qRange3.isRange === true && qRange3.rangeDays === 3, 'Nhận diện đúng khoảng 3 ngày từ "ba ngày hôm nay"');
  assert(qRange3.weightFilter && qRange3.weightFilter.exact === 3780, 'Trích xuất chính xác khối lượng cần tìm: 3780 kg');

  // Kiểm thử kết quả trả về từ file Excel thực tế (bỏ qua khi chạy cổng hồi quy tự động để không phụ thuộc ngày hiện tại)
  const realExcelPath = path.resolve(config.PROJECT_DIR, config.EXCEL_PATH);
  if (!process.env.WHATSAPP1_REGRESSION_GATE && fs.existsSync(realExcelPath)) {
    const res7Days = await executeRegexQuery('Tổng 7 ngày gần đây', realExcelPath);
    assert(res7Days.includes('kg nước thải') && res7Days.includes('chuyến'), 'Tra cứu 7 ngày trả về đầy đủ tổng khối lượng và số chuyến');
    assert(res7Days.includes('Chi tiết theo từng ngày:'), 'Hiển thị danh mục chi tiết phân tách theo từng ngày');

    const res3780 = await executeRegexQuery('Trong ba ngày hôm nay có chuyến nào về mà có khối lượng là 3780 kg?', realExcelPath);
    assert(res3780.includes('3.780 kg') && (res3780.includes('Hongxiang Precision Mould') || res3780.includes('Hongxiang')), 'Tìm kiếm đúng chuyến 3.780 kg của Hongxiang');
    assert(res3780.includes('gửi bù'), 'Có ghi chú rõ ràng là chuyến gửi bù');
  }

  // Kiểm thử nhận diện phân loại nước thải bể phốt và nước thải khác
  assert(isSepticWaste('Nước thải bể phốt') === true, 'isSepticWaste nhận diện đúng "Nước thải bể phốt"');
  assert(isSepticWaste('Nước bể phốt thải') === true, 'isSepticWaste nhận diện đúng "Nước bể phốt thải"');
  assert(isSepticWaste('Hút bể phốt') === true, 'isSepticWaste nhận diện đúng "Hút bể phốt"');
  assert(isSepticWaste('Dung dịch nước CNC thải') === false, 'isSepticWaste phân loại nước CNC là nước thải khác');
  assert(isSepticWaste('Nước thải nhiễm TPNH') === false, 'isSepticWaste phân loại SEVT là nước thải khác');

  // Kiểm thử trung bình 1 ngày của nước thải khác khi tra cứu khoảng ngày qua Telegram (query.js)
  const testAvgExcelPath = path.resolve(config.PROJECT_DIR, './data/test_other_avg.xlsx');
  if (fs.existsSync(testAvgExcelPath)) fs.unlinkSync(testAvgExcelPath);
  const avgWb = await initExcel(testAvgExcelPath);
  await appendRecords(avgWb, [
    { date: '09/11/2026', time: '09:00', wasteName: 'Hút bể phốt', source: 'Cty A', weight: 6000, plateNumber: '99C-12436', msgId: 'avg-1' },
    { date: '09/11/2026', time: '10:00', wasteName: 'Nước thải CNC', source: 'Cty B', weight: 14000, plateNumber: '99C-04155', msgId: 'avg-2' },
    { date: '10/11/2026', time: '09:00', wasteName: 'Nước thải TPNH', source: 'Cty C', weight: 7000, plateNumber: '99C-09755', msgId: 'avg-3' },
  ]);
  await saveExcel(avgWb, testAvgExcelPath);

  const q7AvgRes = await executeRegexQuery('7 ngày qua', testAvgExcelPath, now10Nov);
  assert(
    q7AvgRes.includes('<b>Nước thải khác:</b> 21.000 kg (2 chuyến, TB 3,0 m³/ngày tạm tính)'),
    'Tra cứu 7 ngày qua qua Telegram hiển thị đúng trung bình 1 ngày của nước thải khác (21.000 / 7 / 1000 = 3,0 m³/ngày tạm tính)'
  );
  const q30AvgRes = await executeRegexQuery('30 ngày qua', testAvgExcelPath, now10Nov);
  assert(
    q30AvgRes.includes('<b>Nước thải khác:</b> 21.000 kg (2 chuyến, TB 0,7 m³/ngày tạm tính)'),
    'Tra cứu 30 ngày qua qua Telegram hiển thị đúng trung bình 1 ngày của nước thải khác (21.000 / 30 / 1000 = 0,7 m³/ngày tạm tính)'
  );
  const q24hAvgRes = await executeRegexQuery('24h qua', testAvgExcelPath, now10Nov);
  assert(
    q24hAvgRes.includes('7.000 kg nước thải (1 chuyến)') && q24hAvgRes.includes('100% là nước thải khác') && !q24hAvgRes.includes('TB '),
    'Tra cứu 24h qua (1 ngày) hiển thị đúng chuyến trong 24h và không lặp lại TB m³/ngày tạm tính'
  );
  if (fs.existsSync(testAvgExcelPath)) fs.unlinkSync(testAvgExcelPath);

  // ──────────────────────────────────────────────
  // TEST 13: Cơ chế Gửi bù & Nhận diện ngày thực tế của chuyến hàng (resolveTripDate)
  // ──────────────────────────────────────────────
  console.log('\n📌 13. Kiểm thử Cơ chế Gửi bù & Nhận diện ngày thực tế (resolveTripDate):');
  
  // Trường hợp 1: Tin nhắn gửi ngày 07/11, nhưng text ghi rõ "05/11 xe 04155..."
  const res1 = resolveTripDate({
    date: '2026-11-07',
    time: '09:17',
    text: '05/11 xe 04155 hút axit hongxiang',
  });
  assert(res1.isLateSubmission === true, 'Phát hiện gửi bù khi ngày text (05/11) khác ngày gửi (07/11)');
  assert(res1.date === '2026-11-05', 'Gán chính xác ngày chuyến hàng là 2026-11-05');

  // Trường hợp 2: Lái xe dùng tính năng trả lời (quote reply) vào tin nhắn cũ
  const res2 = resolveTripDate({
    date: '2026-11-07',
    time: '09:31',
    text: '',
    quotedText: '05/11 xe 04155 hút axit hongxiang',
  });
  assert(res2.isLateSubmission === true, 'Phát hiện gửi bù từ tin nhắn trích dẫn (quoted reply)');
  assert(res2.date === '2026-11-05', 'Gán đúng ngày từ tin nhắn trích dẫn: 2026-11-05');

  // Trường hợp 3: Tin nhắn không ghi ngày nhưng trên ảnh chứng từ có ngày lập (doc_date)
  const res3 = resolveTripDate({
    date: '2026-11-07',
    time: '10:00',
    text: 'gửi biên bản',
  }, { doc_date: '05/11/2026' });
  assert(res3.isLateSubmission === true, 'Phát hiện gửi bù từ ngày trên biên bản/chứng từ');
  assert(res3.date === '2026-11-05', 'Gán đúng ngày chứng từ: 2026-11-05');

  // Trường hợp 4: Tin nhắn gửi trong ngày bình thường (07/11)
  const res4 = resolveTripDate({
    date: '2026-11-07',
    time: '09:17',
    text: '07/11 xe 04155 hút axit hongxiang',
  });
  assert(res4.isLateSubmission === false, 'Không báo gửi bù khi trùng ngày gửi');
  assert(res4.date === '2026-11-07', 'Giữ đúng ngày hôm nay: 2026-11-07');

  // ──────────────────────────────────────────────
  // TỔNG KẾT
  // ──────────────────────────────────────────────
  console.log('\n══════════════════════════════════════════════════════════════════════');
  console.log(`🎉 KẾT QUẢ KIỂM THỬ: ${passed} PASS, ${failed} FAIL`);
  console.log('══════════════════════════════════════════════════════════════════════\n');

  if (failed > 0) {
    process.exit(1);
  }
}

runTests().catch((e) => {
  console.error('Fatal test error:', e);
  process.exit(1);
});
