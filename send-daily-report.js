import 'dotenv/config';
import pkg from 'whatsapp-web.js';
import ExcelJS from 'exceljs';
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { config } from './src/config.js';

const { Client, LocalAuth } = pkg;
const REPORT_RECIPIENT_ID = '84986540014@c.us';

function cleanupOrphanedBrowserSession(sessionDir) {
  const absSession = path.resolve(sessionDir);
  if (process.platform === 'win32') {
    try {
      const escaped = absSession.replace(/\\/g, '\\\\');
      execSync(
        `powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'chrome' -and $_.CommandLine -match '${escaped}' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"`,
        { stdio: 'ignore', timeout: 8000 }
      );
    } catch {}
  }
}

function parseExcelDate(v) {
  if (!v) return null;
  if (v instanceof Date) return new Date(v.getFullYear(), v.getMonth(), v.getDate());
  const raw = typeof v === 'object' && v.text ? v.text : String(v);
  const m = String(raw).trim().match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})$/);
  if (!m) return null;
  let y = parseInt(m[3], 10);
  if (y < 100) y += 2000;
  return new Date(y, parseInt(m[2], 10) - 1, parseInt(m[1], 10));
}

function parseExcelDateTime(dVal, tVal) {
  const d = parseExcelDate(dVal);
  if (!d) return null;
  const rawTime = typeof tVal === 'object' && tVal.text ? tVal.text : String(tVal || '');
  const m = rawTime.trim().match(/^(\d{1,2}):(\d{2})/);
  if (m) {
    d.setHours(parseInt(m[1], 10), parseInt(m[2], 10), 0, 0);
  }
  return d;
}

function parseWaterKg(v) {
  if (v === null || v === undefined) return 0;
  if (typeof v === 'number') return v > 0 ? v : 0;
  const raw = typeof v === 'object' && v.text ? v.text : String(v);
  const s = String(raw).trim();
  if (/^R/i.test(s)) return 0;
  const n = parseFloat(s.replace(/\s+/g, '').replace(/\./g, '').replace(',', '.'));
  return isFinite(n) && n > 0 ? n : 0;
}

const fmt = (n) => Math.round(n).toLocaleString('vi-VN');
const fmtD = (d) =>
  `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
const shortCo = (s) =>
  String(s || '')
    .replace(/^(CÔNG TY|CTY)\s*(TNHH|CP|CỔ PHẦN|MTV)?\s*(XỬ LÝ MÔI TRƯỜNG|SX\s*&\s*TM|TM\s*&\s*DV)?\s*/gi, '')
    .replace(/\s*(VIỆT NAM|VIETNAM|VINA)\s*$/gi, '')
    .trim();

async function bootstrapStoreForReport(page) {
  return page.evaluate(() => {
    window.Store = window.Store || {};
    const safeReq = (name) => {
      try {
        if (typeof window.require === 'function') return window.require(name);
      } catch {}
      return null;
    };

    const cols = safeReq('WAWebCollections');
    if (cols && typeof cols === 'object') Object.assign(window.Store, cols);

    const chatMod = safeReq('WAWebChatCollection');
    if (!window.Store.Chat && chatMod) {
      window.Store.Chat = chatMod.ChatCollection || chatMod.default || chatMod;
    }
    if (!window.Store.WidFactory) window.Store.WidFactory = safeReq('WAWebWidFactory');
    if (!window.Store.FindOrCreateChat) {
      window.Store.FindOrCreateChat = safeReq('WAWebFindChatAction');
    }
    if (!window.Store.Cmd) {
      const cmdMod = safeReq('WAWebCmd');
      window.Store.Cmd = cmdMod?.Cmd || cmdMod;
    }
    if (!window.Store.SendMessage) {
      window.Store.SendMessage = safeReq('WAWebSendMsgChatAction');
    }

    return !!(window.Store.Chat || document.querySelector('#pane-side'));
  });
}

async function run() {
  const now = new Date();
  const currentHour = now.getHours();
  const isAfternoon = currentHour >= 12;

  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  
  const today8AM = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 8, 0, 0);
  const yest8AM = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1, 8, 0, 0);
  const today14PM = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 14, 0, 0);

  let periodStart, periodEnd, periodText, periodLabel;
  if (isAfternoon) {
    periodStart = today8AM;
    periodEnd = today14PM;
    periodText = "từ 8h sáng đến 14h chiều";
    periodLabel = "Ca chiều";
  } else {
    periodStart = yest8AM;
    periodEnd = today8AM;
    periodText = "từ 8h sáng hôm qua đến 8h sáng nay";
    periodLabel = "Ca sáng";
  }

  const d7 = new Date(today);
  d7.setDate(today.getDate() - 7);
  const d30 = new Date(today);
  d30.setDate(today.getDate() - 30);

  let sY = 0, cY = 0, s7 = 0, c7 = 0, s30 = 0, c30 = 0;
  const details = [];

  if (fs.existsSync(config.excelPath)) {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(config.excelPath);
    const ws = wb.worksheets[0];
    if (ws) {
      ws.eachRow((row, rNo) => {
        if (rNo === 1) return;
        const rd = parseExcelDate(row.getCell(2).value);
        const rdt = parseExcelDateTime(row.getCell(2).value, row.getCell(3).value);
        const kg = parseWaterKg(row.getCell(7).value);
        
        if (!rd || kg <= 0) return;
        
        const tDay = rd.getTime();
        const tTime = rdt ? rdt.getTime() : tDay;

        if (tTime >= periodStart.getTime() && tTime < periodEnd.getTime()) {
          sY += kg;
          cY++;
          const w = String(row.getCell(4).value || 'nước thải').trim().toLowerCase();
          const c = shortCo(row.getCell(6).value);
          details.push(c ? `${fmt(kg)}kg ${w} ${c}` : `${fmt(kg)}kg ${w}`);
        }
        
        if (tDay >= d7.getTime() && tDay <= today.getTime()) {
          s7 += kg;
          c7++;
        }
        if (tDay >= d30.getTime() && tDay <= today.getTime()) {
          s30 += kg;
          c30++;
        }
      });
    }
  }

  const yDetailStr = details.length > 0 ? ` (${details.join(', ')})` : ` (${cY} chuyến)`;
  const dateTitleStr = `${String(now.getDate()).padStart(2, '0')}/${String(now.getMonth() + 1).padStart(2, '0')}`;
  
  const msg =
    `📊 *Nước thải về công ty ngày ${dateTitleStr}*\n` +
    `──────────────────────\n` +
    `🔹 *${periodLabel} (${periodText}):*\n` +
    `   👉 *${fmt(sY)}kg*${yDetailStr}\n\n` +
    `🔹 *7 ngày qua (${fmtD(d7)} - nay):*\n` +
    `   👉 *${fmt(s7)}kg* (${c7} chuyến)\n\n` +
    `🔹 *30 ngày qua (${fmtD(d30)} - nay):*\n` +
    `   👉 *${fmt(s30)}kg* (${c30} chuyến)\n` +
    `──────────────────────`;

  console.log('\n' + msg + '\n');

  cleanupOrphanedBrowserSession(config.waSessionDir);

  const client = new Client({
    authStrategy: new LocalAuth({ dataPath: config.waSessionDir }),
    puppeteer: {
      headless: false,
      defaultViewport: { width: 1366, height: 900 },
      args: ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--disable-session-crashed-bubble', '--disable-notifications', '--disable-infobars', '--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
    },
  });

  client.on('ready', async () => {
    console.log('[WA] Đang khởi tạo Store và gửi báo cáo...');
    try {
      for (let i = 0; i < 15; i++) {
        const ok = await bootstrapStoreForReport(client.pupPage);
        if (ok) break;
        await new Promise((r) => setTimeout(r, 1500));
      }
      await new Promise((r) => setTimeout(r, 2500));

      const opened = await client.pupPage.evaluate(
        async (id, text) => {
          try {
            let chat = window.Store?.Chat?.get ? window.Store.Chat.get(id) : null;
            if (!chat && window.Store?.FindOrCreateChat?.findOrCreateLatestChat && window.Store?.WidFactory) {
              const wid = window.Store.WidFactory.createWid(id);
              const res = await window.Store.FindOrCreateChat.findOrCreateLatestChat(wid);
              chat = res?.chat || res;
            }
            if (chat && window.WWebJS?.sendMessage) {
              await window.WWebJS.sendMessage(chat, text, {});
              return 'SENT_WWEBJS';
            }
            if (chat && window.Store?.Cmd?.openChatBottom) {
              await window.Store.Cmd.openChatBottom(chat);
              return 'OPENED_CHAT';
            }
          } catch {}
          return 'NONE';
        },
        REPORT_RECIPIENT_ID,
        msg
      );

      if (opened === 'SENT_WWEBJS') {
        console.log(`✅ ĐÃ GỬI BÁO CÁO THÀNH CÔNG TỚI: ${REPORT_RECIPIENT_ID}`);
      } else {
        await new Promise((r) => setTimeout(r, 2000));
        const pasted = await client.pupPage.evaluate((text) => {
          const box = document.querySelector('#main div[contenteditable="true"][role="textbox"]');
          if (!box) return false;
          box.focus();
          const dt = new DataTransfer();
          dt.setData('text/plain', text);
          box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
          return true;
        }, msg);

        if (pasted) {
          await new Promise((r) => setTimeout(r, 1000));
          await client.pupPage.keyboard.press('Enter');
          console.log(`✅ ĐÃ GỬI BÁO CÁO QUA GIAO DIỆN TỚI: ${REPORT_RECIPIENT_ID}`);
        } else {
          await client.sendMessage(REPORT_RECIPIENT_ID, msg);
          console.log(`✅ ĐÃ GỬI BÁO CÁO QUA CLIENT.SENDMESSAGE TỚI: ${REPORT_RECIPIENT_ID}`);
        }
      }

      await new Promise((r) => setTimeout(r, 4000));
    } catch (err) {
      console.error('[WA] Lỗi gửi báo cáo:', err.message);
    } finally {
      try {
        await client.pupBrowser?.close();
      } catch {}
      try {
        await client.destroy();
      } catch {}
      process.exit(0);
    }
  });

  client.initialize();
}

run();
