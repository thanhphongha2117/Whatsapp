// src/config.js
// Cấu hình chung cho dự án tự động hoá chứng từ chất thải qua WhatsApp

import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';
import { SOLID_KEYWORDS } from './classifier.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_DIR = path.resolve(__dirname, '..');

// Load .env
dotenv.config({ path: path.resolve(PROJECT_DIR, '.env') });

// Danh sách Google API Keys (hỗ trợ nhiều key xoay vòng)
const rawApiKey = process.env.GOOGLE_API_KEY || '';
const GOOGLE_API_KEYS = rawApiKey
  .split(',')
  .map((k) => k.trim())
  .filter(Boolean);
const GOOGLE_API_KEY = GOOGLE_API_KEYS[0] || '';

// Tên nhóm WhatsApp mục tiêu (nơi quét dữ liệu chứng từ)
const GROUP_NAME = process.env.WHATSAPP_GROUP_NAMES || process.env.GROUP_NAME || 'Sao sáng - nước thải về cty';
const GROUP_NAMES = GROUP_NAME.split(',').map((g) => g.trim()).filter(Boolean);

// Người nhận báo cáo riêng tư (mặc định: 'Bố Công Gấu ôtô', không gửi vào nhóm)
const REPORT_RECIPIENT = process.env.REPORT_RECIPIENT || 'Bố Công Gấu ôtô';

// Cấu hình Telegram Bot
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID || '';
const TELEGRAM_PASSCODE = process.env.TELEGRAM_PASSCODE || 'kt2026';

// Đường dẫn file Excel
const EXCEL_PATH = path.resolve(
  PROJECT_DIR,
  process.env.EXCEL_PATH || './data/Theo_doi_nuoc_thai_ve.xlsx'
);

const REVIEW_EXCEL_PATH = path.resolve(
  PROJECT_DIR,
  process.env.REVIEW_EXCEL_PATH || './data/can_xem_lai.xlsx'
);

// Đường dẫn CSDL SQLite
const DB_PATH = path.resolve(
  PROJECT_DIR,
  process.env.DB_PATH || './data/state.db'
);

// Thư mục lưu ảnh và dữ liệu
const DATA_DIR = path.resolve(PROJECT_DIR, process.env.DATA_DIR || './data');
const IMAGES_DIR = path.resolve(PROJECT_DIR, process.env.IMAGES_DIR || './data/images');

// Chrome User Profile (tự động kế thừa session WhatsApp đã đăng nhập)
function resolveUserDataDir() {
  if (process.env.CHROME_USER_DATA && fs.existsSync(process.env.CHROME_USER_DATA)) {
    return path.resolve(PROJECT_DIR, process.env.CHROME_USER_DATA);
  }
  const bot2Session = path.resolve(PROJECT_DIR, './data/session-bot2/session');
  if (fs.existsSync(bot2Session)) {
    return bot2Session;
  }
  return path.resolve(PROJECT_DIR, './data/chrome-profile');
}

const CHROME_USER_DATA = resolveUserDataDir();

// Đường dẫn thực thi Chrome trên Windows
function findChromeExecutable() {
  const envPath = process.env.CHROME_EXE;
  if (envPath && fs.existsSync(envPath)) return envPath;

  const candidatePaths = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    `${process.env.LOCALAPPDATA || ''}\\Google\\Chrome\\Application\\chrome.exe`,
    `${process.env.PROGRAMFILES || ''}\\Google\\Chrome\\Application\\chrome.exe`,
    `${process.env['PROGRAMFILES(X86)'] || ''}\\Google\\Chrome\\Application\\chrome.exe`,
  ];

  for (const p of candidatePaths) {
    if (p && fs.existsSync(p)) return p;
  }
  return 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
}

const CHROME_EXE = findChromeExecutable();

// Các cấu hình thời gian & ngưỡng
const COLD_START_WAIT_MS = parseInt(process.env.COLD_START_WAIT_MS, 10) || 15000;
const SCROLL_DAYS = parseInt(process.env.SCROLL_DAYS, 10) || 5;
const MERGE_WINDOW_SEC = parseInt(process.env.MERGE_WINDOW_SEC, 10) || 300;
const MIN_TEXT_LENGTH = parseInt(process.env.MIN_TEXT_LENGTH, 10) || 5;

// Biển số xe bồn công ty Sao Sáng (luôn là Nước thải / Bùn)
const COMPANY_TANKERS = ['99C-04155', '99C-09755', '99C-12650', '99H-09228'];
const COMPANY_TANKER_NUMBERS = ['04155', '09755', '12650', '09228'];

// Cấu hình Dual-OCR (đối chiếu chéo mô hình thứ 2, ưu tiên API miễn phí không phí hàng tháng như OpenRouter / Mistral)
const SECOND_OCR_API_KEY = (
  process.env.SECOND_OCR_API_KEY ||
  process.env.OPENROUTER_API_KEY ||
  process.env.MISTRAL_API_KEY ||
  process.env.OPENAI_API_KEY ||
  process.env.GROQ_API_KEY ||
  ''
).trim();

const SECOND_OCR_PROVIDER = (
  process.env.SECOND_OCR_PROVIDER ||
  (process.env.OPENROUTER_API_KEY
    ? 'openrouter'
    : process.env.MISTRAL_API_KEY
      ? 'mistral'
      : process.env.OPENAI_API_KEY
        ? 'openai'
        : process.env.GROQ_API_KEY
          ? 'groq'
          : 'gemini_cross')
).trim().toLowerCase();

const SECOND_OCR_MODEL = (process.env.SECOND_OCR_MODEL || '').trim();
const ENABLE_DUAL_OCR = process.env.ENABLE_DUAL_OCR !== 'false';

// Từ khóa phát hiện rác / chất thải rắn cần gắn tiền tố "R" (dùng chung nguồn chuẩn với classifier.js)
const WASTE_KEYWORDS = [...SOLID_KEYWORDS];

export const config = {
  PROJECT_DIR,
  GOOGLE_API_KEY,
  GOOGLE_API_KEYS,
  SECOND_OCR_PROVIDER,
  SECOND_OCR_API_KEY,
  SECOND_OCR_MODEL,
  ENABLE_DUAL_OCR,
  GROUP_NAME,
  GROUP_NAMES,
  REPORT_RECIPIENT,
  EXCEL_PATH,
  REVIEW_EXCEL_PATH,
  DB_PATH,
  DATA_DIR,
  IMAGES_DIR,
  CHROME_USER_DATA,
  CHROME_EXE,
  COLD_START_WAIT_MS,
  SCROLL_DAYS,
  MERGE_WINDOW_SEC,
  MIN_TEXT_LENGTH,
  COMPANY_TANKERS,
  COMPANY_TANKER_NUMBERS,
  WASTE_KEYWORDS,
  TELEGRAM_BOT_TOKEN,
  TELEGRAM_CHAT_ID,
  TELEGRAM_PASSCODE,
  // Tương thích alias cũ
  dataDir: DATA_DIR,
  imagesDir: IMAGES_DIR,
  dbPath: DB_PATH,
  excelPath: EXCEL_PATH,
  groupNames: GROUP_NAMES,
};

export default config;
