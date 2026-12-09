// report.js
// Script độc lập chạy 2 ca/ngày (qua Windows Task Scheduler) để tính và gửi báo cáo nước thải vào WhatsApp
// Cú pháp: node report.js [--dry-run]

import 'dotenv/config';
import config from './src/config.js';
import { launchBrowser, openWhatsApp, openGroup, closeBrowser } from './src/browser.js';
import { calculateShiftReport, formatReportMessage, sendReportToWhatsApp, deletePreviousReportMessages } from './src/reporter.js';

const args = process.argv.slice(2);
const DRY_RUN = args.includes('--dry-run');

async function main() {
  console.log('');
  console.log('╔══════════════════════════════════════════════════════════════════════╗');
  console.log('║       📊 TỰ ĐỘNG GỬI BÁO CÁO NƯỚC THẢI THEO CA — WHATSAPP            ║');
  console.log('╚══════════════════════════════════════════════════════════════════════╝');
  console.log(`⏰ Thời gian chạy: ${new Date().toLocaleString('vi-VN')}`);
  console.log(`📂 Nguồn dữ liệu Excel: ${config.EXCEL_PATH}`);
  if (DRY_RUN) console.log('🔍 Chế độ DRY-RUN: Chỉ in nội dung báo cáo, không gửi qua WhatsApp');
  console.log('');

  let browser = null;

  try {
    // 1. Tính toán số liệu báo cáo từ file Excel (Ca chiều chốt chặn đúng 14h00, Ca sáng chốt chặn đúng 8h00)
    console.log('📊 Đang đọc file Excel và tính toán số liệu...');
    const reportData = await calculateShiftReport(config.EXCEL_PATH, new Date(), { upToNow: false });

    // 2. Tạo nội dung tin nhắn báo cáo
    const messageText = formatReportMessage(reportData);

    console.log('\n─────────────────── NỘI DUNG BÁO CÁO ───────────────────');
    console.log(messageText);
    console.log('────────────────────────────────────────────────────────\n');

    if (DRY_RUN) {
      console.log('✅ [DRY-RUN] Hoàn tất tính toán báo cáo thành công (không gửi WhatsApp).');
      return;
    }

    // 3. Khởi chạy Chrome để gửi tin nhắn
    console.log('🌐 Đang khởi động Chrome...');
    const browserInstance = await launchBrowser(config);
    browser = browserInstance.browser;
    const page = browserInstance.page;

    // 4. Mở WhatsApp Web
    await openWhatsApp(page);

    // 5. Mở cuộc trò chuyện riêng của người nhận báo cáo (KHÔNG gửi vào nhóm)
    const recipient = config.REPORT_RECIPIENT || 'Bố Công Gấu ôtô';
    console.log(`\n📂 Đang mở chat riêng của người nhận: "${recipient}"...`);
    await openGroup(page, recipient, config);

    // 6. Tự động xóa tin nhắn báo cáo của ca tương ứng ngày hôm trước để chống tràn phiên chat
    await deletePreviousReportMessages(page, reportData.shiftName);

    // 7. Gửi báo cáo mới
    console.log(`📤 Đang dán và gửi báo cáo vào "${recipient}"...`);
    await sendReportToWhatsApp(page, messageText);
    console.log(`✅ Đã gửi báo cáo thành công vào chat riêng "${recipient}".`);

    console.log('\n🎉 ĐÃ HOÀN TẤT GỬI BÁO CÁO THÀNH CÔNG!');

  } catch (err) {
    console.error('\n💥 LỖI KHI TẠO/GỬI BÁO CÁO:', err.message);
    console.error(err.stack);
    process.exitCode = 1;
  } finally {
    if (browser) {
      await closeBrowser(browser);
    }
    process.exit(process.exitCode || 0);
  }
}

main();
