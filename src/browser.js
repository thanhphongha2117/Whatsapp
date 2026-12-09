// src/browser.js
// Module quản lý trình duyệt Puppeteer — Kết nối Chrome trên Windows bare metal

import puppeteer from 'puppeteer-core';
import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';

/**
 * Tự động phát hiện và dọn dẹp các tiến trình Chrome mồ côi hoặc lockfile bị bỏ lại
 * Giúp chống 100% lỗi "Failed to launch the browser process!" khi chạy tự động
 * @param {string} userDataDir Thư mục profile Chrome của bot
 */
export function cleanupStaleChromeProcesses(userDataDir) {
  if (!userDataDir) return;
  try {
    const normalized = path.resolve(userDataDir);
    // 1. Quét tìm các tiến trình chrome.exe mồ côi đang gắn với userDataDir này
    const psCmd = `Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'chrome.exe' -and $_.CommandLine -and ($_.CommandLine -like '*${normalized.replace(/\\/g, '\\\\')}*' -or ($_.CommandLine -like '*--user-data-dir=*' -and $_.CommandLine -like '*session-bot2*')) } | Select-Object -ExpandProperty ProcessId`;
    const stdout = execSync(`powershell.exe -NoProfile -Command "${psCmd}"`, { encoding: 'utf8', timeout: 10000 });
    const pids = stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).map(Number);

    if (pids.length > 0) {
      console.log(`⚠️ Phát hiện ${pids.length} tiến trình Chrome mồ côi (PIDs: ${pids.join(', ')}). Đang tự động dọn dẹp...`);
      for (const pid of pids) {
        try {
          execSync(`taskkill /PID ${pid} /T /F`, { stdio: 'ignore', timeout: 5000 });
        } catch {}
      }
      console.log('✅ Đã giải phóng toàn bộ tiến trình Chrome mồ côi.');
    }
  } catch (err) {
    console.warn('⚠️ Cảnh báo kiểm tra tiến trình Chrome cũ:', err.message);
  }

  // 2. Kiểm tra và dọn dẹp lockfile tồn đọng
  try {
    const lockFiles = [
      path.join(userDataDir, 'lockfile'),
      path.join(userDataDir, 'SingletonLock'),
      path.join(userDataDir, 'SingletonCookie'),
      path.join(userDataDir, 'SingletonSocket'),
    ];
    for (const lf of lockFiles) {
      if (fs.existsSync(lf)) {
        try {
          fs.unlinkSync(lf);
          console.log(`🧹 Đã xóa lockfile tồn đọng: ${path.basename(lf)}`);
        } catch (unlinkErr) {
          console.warn(`⚠️ Không thể xóa lockfile ${path.basename(lf)}:`, unlinkErr.message);
        }
      }
    }
  } catch (err) {
    console.warn('⚠️ Cảnh báo dọn dẹp lockfile:', err.message);
  }
}

/**
 * Khởi chạy Google Chrome với các Flags chống đóng băng ngầm
 * @param {object} config
 * @returns {Promise<{ browser: import('puppeteer-core').Browser, page: import('puppeteer-core').Page }>}
 */
export async function launchBrowser(config, options = {}) {
  console.log('🚀 Đang khởi động Google Chrome...');

  if (!fs.existsSync(config.CHROME_EXE)) {
    throw new Error(
      `❌ Không tìm thấy file chạy Chrome tại: "${config.CHROME_EXE}". Vui lòng kiểm tra lại CHROME_EXE trong .env!`
    );
  }

  // Đảm bảo thư mục lưu profile tồn tại
  if (!fs.existsSync(config.CHROME_USER_DATA)) {
    fs.mkdirSync(config.CHROME_USER_DATA, { recursive: true });
  }

  // Chế độ hiển thị cửa sổ: mặc định chạy ẩn ra ngoài màn hình (-32000, -32000) để không làm phiền người dùng
  // Chỉ hiển thị cửa sổ khi có biến môi trường SHOW_BROWSER=true hoặc options.showWindow=true (ví dụ: quét QR lần đầu)
  const showWindow = options.showWindow !== undefined
    ? options.showWindow
    : (process.env.SHOW_BROWSER === 'true' || process.env.SHOW_BROWSER === '1');

  const displayArgs = showWindow
    ? ['--window-size=1366,768', '--start-maximized']
    : ['--window-size=1366,768', '--window-position=-32000,-32000'];

  // Chống kẹt tiến trình Chrome mồ côi và lockfile tồn đọng từ phiên trước
  cleanupStaleChromeProcesses(config.CHROME_USER_DATA);

  const browser = await puppeteer.launch({
    executablePath: config.CHROME_EXE,
    userDataDir: config.CHROME_USER_DATA,
    headless: false, // Giữ full rendering engine để WhatsApp Web không chặn bot
    waitForInitialPage: false,
    timeout: 60000,
    defaultViewport: null,
    ignoreDefaultArgs: ['--enable-automation'],
    args: [
      // 4 cờ BẮT BUỘC chống đóng băng tab ngầm & popup crash
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-background-timer-throttling',
      '--disable-session-crashed-bubble',
      // Cờ bổ trợ độ ổn định trên Windows & tối ưu dung lượng đĩa
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-infobars',
      '--disable-extensions',
      '--disable-component-update',
      '--disable-features=Translate,OptimizationGuideModelDownloading',
      ...displayArgs,
    ],
  });

  const pages = await browser.pages();
  const page = pages.length > 0 ? pages[0] : await browser.newPage();

  // Cấp quyền clipboard cho trang web
  try {
    const context = browser.defaultBrowserContext();
    await context.overridePermissions('https://web.whatsapp.com', ['clipboard-read', 'clipboard-write']);
  } catch {
    // Bỏ qua nếu môi trường không hỗ trợ overridePermissions
  }

  // Đưa tab lên trước
  await page.bringToFront();

  console.log('✅ Chrome đã sẵn sàng.');
  return { browser, page };
}

/**
 * Điều hướng tới WhatsApp Web và đợi đăng nhập
 * @param {import('puppeteer-core').Page} page
 * @returns {Promise<import('puppeteer-core').Page>}
 */
export async function openWhatsApp(page) {
  console.log('🌐 Đang kết nối https://web.whatsapp.com...');
  await page.bringToFront();

  await page.goto('https://web.whatsapp.com', {
    waitUntil: 'domcontentloaded',
    timeout: 60000,
  });

  console.log('⏳ Đang đợi WhatsApp Web tải dữ liệu...');

  try {
    // Chờ giao diện chính (khung danh bạ hoặc ô tìm kiếm) xuất hiện
    await page.waitForSelector(
      '#pane-side, #side, input[placeholder*="Search"], input[aria-label*="Search"], div[contenteditable="true"][data-tab="3"]',
      { timeout: 90000 }
    );
    console.log('✅ Đã kết nối WhatsApp Web thành công!');
  } catch (err) {
    throw new Error(
      `❌ Không thể tải WhatsApp Web sau 90 giây: ${err.message}. Nếu chưa quét QR, hãy chạy "node setup.js" trước!`
    );
  }

  return page;
}

/**
 * Mở nhóm WhatsApp chỉ định và xử lý Cold Start
 * @param {import('puppeteer-core').Page} page
 * @param {string} groupName
 * @param {object} [options]
 * @returns {Promise<import('puppeteer-core').Page>}
 */
export async function openGroup(page, groupName, options = {}) {
  console.log(`📂 Đang mở nhóm: "${groupName}"...`);

  // QUAN TRỌNG: bringToFront chống kẹt UI trước mọi thao tác click
  await page.bringToFront();

  // 1. Tìm và click vào ô tìm kiếm danh bạ
  const searchSelector =
    'input[placeholder*="Search"], input[aria-label*="Search"], input[placeholder*="Tìm kiếm"], div[contenteditable="true"][data-tab="3"], #side input';

  const searchBox = await page.waitForSelector(searchSelector, { timeout: 15000 });
  await searchBox.click();
  await new Promise((r) => setTimeout(r, 400));

  // Xóa nội dung tìm kiếm cũ nếu có
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyA');
  await page.keyboard.up('Control');
  await page.keyboard.press('Backspace');
  await new Promise((r) => setTimeout(r, 200));

  // 2. Gõ tên nhóm với độ trễ tự nhiên (100ms)
  await page.keyboard.type(groupName, { delay: 100 });
  await new Promise((r) => setTimeout(r, 2500)); // Chờ WhatsApp lọc danh sách

  // 3. Click vào liên hệ / nhóm trong kết quả bằng chuột thật (Native Mouse Click)
  const escapedName = groupName.replace(/"/g, '\\"');
  const groupSelector = `span[title="${escapedName}"], span[title*="${escapedName}"]`;
  try {
    const groupSpan = await page.waitForSelector(groupSelector, { timeout: 15000 });
    const box = await groupSpan.boundingBox();
    if (box) {
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    } else {
      await groupSpan.click();
    }
    console.log(`✅ Đã chọn "${groupName}"`);
  } catch (err) {
    throw new Error(`❌ Không tìm thấy "${groupName}" trong kết quả tìm kiếm! Chi tiết: ${err.message}`);
  }

  // 4. Chờ khung trò chuyện #main mở ra
  try {
    await page.waitForSelector('#main', { timeout: 15000 });
    console.log('✅ Khung trò chuyện #main đã hiển thị.');
  } catch {
    console.warn('⚠️ Giao diện #main tải chậm, kiểm tra lại...');
  }

  // 5. BẮT BUỘC: Xử lý Cold Start WhatsApp
  // Chờ đúng 15 giây để WhatsApp nạp xong khóa giải mã ảnh
  const waitMs = options.COLD_START_WAIT_MS || 15000;
  console.log(`⏳ [Cold Start] Đang chờ ${waitMs / 1000}s để WhatsApp nạp khóa giải mã media...`);
  await new Promise((r) => setTimeout(r, waitMs));

  console.log(`✅ Đã mở nhóm "${groupName}" hoàn tất.`);
  return page;
}

/**
 * Đóng trình duyệt Chrome an toàn
 * @param {import('puppeteer-core').Browser} browser
 */
export async function closeBrowser(browser) {
  if (browser) {
    try {
      console.log('🔒 Đang đóng trình duyệt Chrome...');
      await browser.close();
      console.log('✅ Đã đóng Chrome.');
    } catch (err) {
      console.warn('⚠️ Lỗi khi đóng Chrome:', err.message);
    }
  }
}

/**
 * Gửi tin nhắn text vào khung chat đang mở
 * @param {import('puppeteer-core').Page} page
 * @param {string} text
 */
export async function sendMessage(page, text) {
  await page.bringToFront();
  const input = await page.waitForSelector('footer div[contenteditable="true"], #main footer div[role="textbox"]', {
    timeout: 10000,
  });
  await input.click();

  await page.evaluate(async (msg) => {
    await navigator.clipboard.writeText(msg);
  }, text);

  await page.keyboard.down('Control');
  await page.keyboard.press('KeyV');
  await page.keyboard.up('Control');
  await new Promise((r) => setTimeout(r, 400));
  await page.keyboard.press('Enter');
  await new Promise((r) => setTimeout(r, 1000));
}

export default {
  cleanupStaleChromeProcesses,
  launchBrowser,
  openWhatsApp,
  openGroup,
  closeBrowser,
  sendMessage,
};
