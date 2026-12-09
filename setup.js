// setup.js
// Hỗ trợ thiết lập lần đầu: Khởi tạo thư mục và quét mã QR đăng nhập WhatsApp Web

import 'dotenv/config';
import fs from 'fs';
import config from './src/config.js';
import { launchBrowser, openWhatsApp, closeBrowser } from './src/browser.js';

async function setup() {
  console.log('');
  console.log('╔══════════════════════════════════════════════════════════════════════╗');
  console.log('║       🔐 THIẾT LẬP LẦN ĐẦU & ĐĂNG NHẬP WHATSAPP WEB                  ║');
  console.log('╚══════════════════════════════════════════════════════════════════════╝');
  console.log(`📂 Thư mục lưu dữ liệu: ${config.DATA_DIR}`);
  console.log(`🌐 Profile Chrome: ${config.CHROME_USER_DATA}`);
  console.log('');

  // 1. Tạo thư mục
  fs.mkdirSync(config.DATA_DIR, { recursive: true });
  fs.mkdirSync(config.IMAGES_DIR, { recursive: true });
  fs.mkdirSync(config.CHROME_USER_DATA, { recursive: true });

  let browser = null;

  try {
    console.log('🚀 Đang mở trình duyệt Chrome...');
    const browserInstance = await launchBrowser(config, { showWindow: true });
    browser = browserInstance.browser;
    const page = browserInstance.page;

    console.log('\n📲 VUI LÒNG MỞ ĐIỆN THOẠI:');
    console.log('   1. Mở ứng dụng WhatsApp trên điện thoại');
    console.log('   2. Vào Cài đặt (Settings) -> Thiết bị liên kết (Linked Devices)');
    console.log('   3. Nhấn "Liên kết thiết bị" và hướng camera vào mã QR trên trình duyệt Chrome vừa mở.');
    console.log('\n⏳ Đang đợi bạn quét mã QR...');

    await openWhatsApp(page);

    console.log('\n╔══════════════════════════════════════════════════════════════════════╗');
    console.log('║  🎉 CHÚC MỪNG: ĐĂNG NHẬP THÀNH CÔNG!                                ║');
    console.log('║  Phiên đăng nhập đã được lưu vĩnh viễn vào thư mục chrome-profile.   ║');
    console.log('║  Từ nay hệ thống sẽ tự động chạy ngầm mà không cần quét lại mã QR!   ║');
    console.log('╚══════════════════════════════════════════════════════════════════════╝\n');

    console.log('Bạn có thể đóng cửa sổ Chrome này hoặc nhấn Ctrl+C để hoàn tất.');

    // Giữ cửa sổ mở 15 giây để người dùng nhìn thấy
    await new Promise((r) => setTimeout(r, 15000));

  } catch (err) {
    console.error('❌ Lỗi thiết lập:', err.message);
  } finally {
    if (browser) {
      await closeBrowser(browser);
    }
    process.exit(0);
  }
}

setup();
