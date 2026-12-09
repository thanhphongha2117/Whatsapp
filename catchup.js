import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import pkg from 'whatsapp-web.js';
import { config } from './src/config.js';
import {
  openDb,
  saveMessage,
  alreadyExists,
  markProcessed,
  listUnprocessed,
  getMessage,
} from './src/db.js';
import { groupMessages } from './src/merger.js';
import { processGroup } from './src/processor.js';

const { Client, LocalAuth } = pkg;

const TARGET_GROUP_ID = '120363404450415552@g.us';
const TARGET_GROUP_KEYWORDS = ['nước thải về cty', 'nuoc thai ve cty', 'sao sáng - nước thải'];

const daysArg = process.argv.find((a) => a.startsWith('--days='));
const days = daysArg ? parseInt(daysArg.split('=')[1], 10) || 5 : 5;
const cutoffMs = Date.now() - days * 86400000;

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

  const walkAndRemoveLocks = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walkAndRemoveLocks(fullPath);
      } else if (/^Singleton(Lock|Cookie|Socket)$/i.test(entry.name) || entry.name === 'lockfile') {
        try {
          fs.unlinkSync(fullPath);
        } catch {}
      }
    }
  };
  try {
    walkAndRemoveLocks(absSession);
  } catch {}
}

function recoverStuckMessages(db, sinceMs) {
  const info = db
    .prepare(
      `UPDATE messages
       SET processed = 0, last_error = NULL
       WHERE timestamp >= ?
         AND written_to_excel = 0
         AND (
           last_error IS NOT NULL
           OR type = 'image'
           OR media_path IS NOT NULL
         )`
    )
    .run(sinceMs);

  if (info.changes > 0) {
    console.log(`[DB] Đã mở khóa ${info.changes} tin nhắn bị kẹt để xử lý lại.`);
  }
}

/**
 * Tự động khôi phục window.Store khi whatsapp-web.js bị lỗi "ExecutionContext: r: r"
 */
async function bootstrapWhatsAppStore(page) {
  return page.evaluate(() => {
    window.Store = window.Store || {};

    const safeReq = (name) => {
      try {
        if (typeof window.require === 'function') return window.require(name);
      } catch {}
      return null;
    };

    const getArr = (col) => {
      if (!col) return [];
      if (typeof col.getModelsArray === 'function') return col.getModelsArray();
      if (Array.isArray(col._models)) return col._models;
      if (Array.isArray(col.models)) return col.models;
      return [];
    };

    const cols = safeReq('WAWebCollections');
    if (cols && typeof cols === 'object') {
      Object.assign(window.Store, cols);
    }

    const chatMod = safeReq('WAWebChatCollection');
    if (!window.Store.Chat && chatMod) {
      window.Store.Chat = chatMod.ChatCollection || chatMod.default || chatMod;
    }

    const msgMod = safeReq('WAWebMsgCollection');
    if (!window.Store.Msg && msgMod) {
      window.Store.Msg = msgMod.MsgCollection || msgMod.default || msgMod;
    }

    const contactMod = safeReq('WAWebContactCollection');
    if (!window.Store.Contact && contactMod) {
      window.Store.Contact = contactMod.ContactCollection || contactMod.default || contactMod;
    }

    if (!window.Store.WidFactory) window.Store.WidFactory = safeReq('WAWebWidFactory');
    if (!window.Store.Cmd) {
      const cmdMod = safeReq('WAWebCmd');
      window.Store.Cmd = cmdMod?.Cmd || cmdMod;
    }
    if (!window.Store.ConversationMsgs) {
      window.Store.ConversationMsgs = safeReq('WAWebChatLoadMessages');
    }
    if (!window.Store.FindOrCreateChat) {
      window.Store.FindOrCreateChat = safeReq('WAWebFindChatAction');
    }
    if (!window.Store.DownloadManager) {
      const dlMod = safeReq('WAWebDownloadManager');
      window.Store.DownloadManager = dlMod?.downloadManager || dlMod;
    }

    // Quét bổ sung từ các module đã khởi tạo trong bộ nhớ nếu tên module bị đổi
    try {
      const modMap = window.__debug?.modulesMap || window.require?.__debug?.modulesMap || {};
      for (const key of Object.keys(modMap)) {
        const mod = modMap[key];
        if (!mod || !mod.isInitialized || !mod.publicModule?.exports) continue;
        const exp = mod.publicModule.exports;
        const candidates = [exp, ...Object.values(exp || {})];

        for (const c of candidates) {
          if (!c || typeof c !== 'object') continue;
          const arr = getArr(c);
          if (arr.length > 0 && typeof c.get === 'function') {
            if (
              !window.Store.Chat &&
              arr.some((x) => x?.id?.server === 'g.us' || x?.unreadCount !== undefined || x?.msgs !== undefined)
            ) {
              window.Store.Chat = c;
            } else if (
              !window.Store.Msg &&
              arr.some((x) => x?.id?.fromMe !== undefined && (x?.type !== undefined || x?.t !== undefined))
            ) {
              window.Store.Msg = c;
            } else if (
              !window.Store.Contact &&
              arr.some((x) => x?.isMyContact !== undefined || x?.pushname !== undefined)
            ) {
              window.Store.Contact = c;
            }
          }
          if (!window.Store.WidFactory && typeof c.createWid === 'function') {
            window.Store.WidFactory = c;
          }
          if (!window.Store.DownloadManager && typeof c.downloadAndMaybeDecrypt === 'function') {
            window.Store.DownloadManager = c;
          }
          if (!window.Store.Cmd && typeof c.openChatBottom === 'function') {
            window.Store.Cmd = c;
          }
        }
      }
    } catch {}

    const chatCount = getArr(window.Store.Chat).length;
    const msgCount = getArr(window.Store.Msg).length;
    const hasPaneSide = !!document.querySelector('#pane-side');

    return {
      hasChat: !!window.Store.Chat,
      chatCount,
      hasMsg: !!window.Store.Msg,
      msgCount,
      hasContact: !!window.Store.Contact,
      hasPaneSide,
    };
  });
}

async function waitForInterfaceAndStore(page, timeoutMs = 35000) {
  const start = Date.now();
  let lastStatus = {};
  while (Date.now() - start < timeoutMs) {
    try {
      lastStatus = await bootstrapWhatsAppStore(page);
      if (lastStatus.chatCount > 0 || lastStatus.hasPaneSide) {
        return lastStatus;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 1500));
  }
  return lastStatus;
}

/**
 * Click mở nhóm trên giao diện và cuộn ngược để WhatsApp tự nạp lịch sử tin nhắn & ảnh
 */
async function openAndScrollGroupInDom(page, groupId, keywords) {
  // 1. Thử mở bằng Store.Cmd trước
  await page.evaluate(
    async (targetId, kwList) => {
      try {
        const getArr = (col) =>
          col?.getModelsArray ? col.getModelsArray() : col?._models || col?.models || [];
        let chat = window.Store?.Chat?.get ? window.Store.Chat.get(targetId) : null;
        if (!chat) {
          chat = getArr(window.Store?.Chat).find((c) => {
            const title = (c?.name || c?.formattedTitle || '').toLowerCase();
            return c?.id?._serialized === targetId || kwList.some((k) => title.includes(k));
          });
        }
        if (chat && window.Store?.Cmd?.openChatBottom) {
          await window.Store.Cmd.openChatBottom(chat);
        }
      } catch {}
    },
    groupId,
    keywords
  );

  await new Promise((r) => setTimeout(r, 1500));

  // 2. Tìm dòng nhóm bên thanh trái (#pane-side) và click chuột thật
  const box = await page.evaluate((kwList) => {
    const spans = Array.from(document.querySelectorAll('#pane-side span[title]'));
    for (const s of spans) {
      const title = (s.getAttribute('title') || '').toLowerCase();
      if (kwList.some((k) => title.includes(k))) {
        s.scrollIntoView({ block: 'center' });
        const r = s.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          return { x: r.left + r.width / 2, y: r.top + r.height / 2, title: s.getAttribute('title') };
        }
      }
    }
    return null;
  }, keywords);

  if (box) {
       await page.bringToFront()
       await page.mouse.click(box.x, box.y);
console.log("[System] Đang đứng chờ 15s trong nhóm để nạp khóa giải mã ảnh...");
await new Promise(r => setTimeout(r, 15000));
    await new Promise((r) => setTimeout(r, 3000));
  }

  // 3. Cuộn ngược vùng tin nhắn trong #main để tải các tin nhắn cũ và ảnh blob
  const mainBox = await page.evaluate(() => {
    const main = document.querySelector('#main');
    if (!main) return null;
    const r = main.getBoundingClientRect();
    return r.width > 0 ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
  });

  if (mainBox) {
    await page.mouse.move(mainBox.x, mainBox.y);
    for (let i = 0; i < 10; i++) {
      await page.mouse.wheel({ deltaY: -900 });
      await page.evaluate(() => {
        const scrollables = Array.from(document.querySelectorAll('#main div')).filter(
          (el) => el.scrollHeight > el.clientHeight + 50 && getComputedStyle(el).overflowY !== 'hidden'
        );
        for (const el of scrollables) {
          el.scrollTop = 0;
        }
      });
      await new Promise((r) => setTimeout(r, 900));
    }
    // Cuộn nhẹ xuống lại để kích hoạt tải các ảnh ở cuối
    for (let i = 0; i < 20; i++) {
      await page.mouse.wheel({ deltaY: 900 });
      await new Promise((r) => setTimeout(r, 500));
    }
  }

  await bootstrapWhatsAppStore(page);
}

/**
 * Trích xuất kết hợp từ cả window.Store VÀ cây DOM (#main div[data-id])
 */
async function collectMessagesHybrid(page, groupId, keywords, minTimestampMs) {
  return page.evaluate(
    async (targetId, kwList, cutoff) => {
      const getArr = (col) =>
        col?.getModelsArray ? col.getModelsArray() : col?._models || col?.models || [];

      const collected = new Map();

      // A. Thu thập từ window.Store (Chat.msgs + Store.Msg)
      let chat = window.Store?.Chat?.get ? window.Store.Chat.get(targetId) : null;
      if (!chat) {
        chat = getArr(window.Store?.Chat).find((c) => {
          const title = (c?.name || c?.formattedTitle || '').toLowerCase();
          return c?.id?._serialized === targetId || kwList.some((k) => title.includes(k));
        });
      }

      const rawStoreMsgs = [];
      if (chat?.msgs) {
        rawStoreMsgs.push(...getArr(chat.msgs));
      }
      for (const m of getArr(window.Store?.Msg)) {
        const remote =
          m?.id?.remote?._serialized ||
          m?.id?.remote ||
          m?.from?._serialized ||
          m?.to?._serialized ||
          '';
        if (remote === targetId || String(m?.id?._serialized || '').includes(targetId)) {
          rawStoreMsgs.push(m);
        }
      }

      const resolveSenderFromStore = (m) => {
        const authorWid = m.author || m.from;
        const authorId = authorWid?._serialized || (typeof authorWid === 'string' ? authorWid : '');
        let name = '';
        if (authorId && window.Store?.Contact?.get) {
          const c = window.Store.Contact.get(authorId);
          if (c) {
            name = c.name || c.shortName || c.pushname || c.verifiedName || c.formattedName || '';
          }
        }
        if (!name) {
          name = m.notifyName || m._data?.notifyName || '';
        }
        return String(name || '').trim();
      };

      for (const m of rawStoreMsgs) {
        const msgId = m?.id?._serialized || m?.id?.id;
        if (!msgId) continue;
        const ts = (m.t || m.timestamp || m._data?.t || 0) * 1000;
        if (!ts || ts < cutoff) continue;

        const type = m.type || m._data?.type || 'chat';
        const isMedia =
          type === 'image' ||
          type === 'document' ||
          Boolean(m.mediaObject || m.directPath || m.clientUrl || m._data?.directPath);

        const authorWid = m.author || m.from;
        const sender = authorWid?._serialized || (typeof authorWid === 'string' ? authorWid : '');
        const body = m.caption || (m.body?.startsWith("/9j/") ? "" : m.body) || m._data?.caption || m._data?.body || '';

        collected.set(msgId, {
          msgId,
          chatId: targetId,
          chatName: chat?.name || 'Sao sáng - nước thải về cty',
          sender,
          senderName: resolveSenderFromStore(m),
          timestamp: ts,
          type: isMedia ? 'image' : type,
          body: typeof body === 'string' ? body : '',
          hasMedia: isMedia,
          blobUrl: null,
        });
      }

      // B. Thu thập & làm giàu thêm từ DOM (#main div[data-id])
      const parsePrePlain = (pre) => {
        if (!pre) return { ts: null, senderName: '' };
        // Ví dụ: "[09:15, 22/10/2026] Nguyễn Văn A: "
        const m = pre.match(/^\[([^\]]+)\]\s*(.*?):\s*$/);
        const senderName = m ? m[2].trim() : '';
        let ts = null;
        if (m) {
          const inside = m[1];
          const timeMatch = inside.match(/(\d{1,2}):(\d{2})/);
          const dateMatch = inside.match(/(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})/);
          if (timeMatch && dateMatch) {
            const hh = parseInt(timeMatch[1], 10);
            const mn = parseInt(timeMatch[2], 10);
            let p1 = parseInt(dateMatch[1], 10);
            let p2 = parseInt(dateMatch[2], 10);
            let yy = parseInt(dateMatch[3], 10);
            if (yy < 100) yy += 2000;
            const dd = p1 > 12 ? p1 : p2 > 12 ? p2 : p1;
            const mm = p1 > 12 ? p2 : p2 > 12 ? p1 : p2;
            const d = new Date(yy, mm - 1, dd, hh, mn, 0);
            if (!isNaN(d.getTime())) ts = d.getTime();
          }
        }
        return { ts, senderName };
      };

      const domNodes = Array.from(document.querySelectorAll('#main [data-id]'));
      for (const el of domNodes) {
        const dataId = el.getAttribute('data-id') || '';
        if (!dataId || !dataId.includes(targetId)) continue;

        const preEl = el.querySelector('[data-pre-plain-text]');
        const preText = preEl ? preEl.getAttribute('data-pre-plain-text') : '';
        const { ts: domTs, senderName: domSender } = parsePrePlain(preText);

        const textSpans = Array.from(el.querySelectorAll('span.selectable-text'));
        const domBody = textSpans
          .map((s) => s.innerText || s.textContent || '')
          .filter(Boolean)
          .join('\n')
          .trim();

        const imgs = Array.from(el.querySelectorAll('img[src^="blob:"]')).filter(
          (img) => !img.classList.contains('emoji') && img.width > 60 && img.height > 60
        );
        const blobUrl = imgs.length > 0 ? imgs[imgs.length - 1].src : null;

        if (collected.has(dataId)) {
          const item = collected.get(dataId);
          if (!item.senderName && domSender) item.senderName = domSender;
          if (!item.body && domBody) item.body = domBody;
          if (blobUrl) {
            item.hasMedia = true;
            item.type = 'image';
            item.blobUrl = blobUrl;
          }
        } else {
          const finalTs = domTs || Date.now();
          if (finalTs < cutoff) continue;
          collected.set(dataId, {
            msgId: dataId,
            chatId: targetId,
            chatName: 'Sao sáng - nước thải về cty',
            sender: domSender || dataId,
            senderName: domSender,
            timestamp: finalTs,
            type: blobUrl ? 'image' : 'chat',
            body: domBody,
            hasMedia: Boolean(blobUrl),
            blobUrl,
          });
        }
      }

      const items = Array.from(collected.values()).sort((a, b) => a.timestamp - b.timestamp);
      return items;
    },
    groupId,
    keywords,
    minTimestampMs
  );
}

/**
 * Tải ảnh từ Store (DownloadManager / mediaBlob) hoặc trực tiếp từ blobUrl trên DOM
 */
async function downloadImageSafely(client, page, item) {
  // 1. Thử lấy từ Store hoặc blobUrl ngay trong trình duyệt
  try {
    const res = await page.evaluate(
      async (msgId, fallbackBlobUrl) => {
        const blobToBase64 = (blob) =>
          new Promise((resolve) => {
            const reader = new FileReader();
            reader.onloadend = () => {
              const s = String(reader.result || '');
              if (s.includes(',')) {
                const [hdr, data] = s.split(',');
                const m = hdr.match(/data:([^;]+)/);
                resolve({ mimetype: m ? m[1] : blob.type || 'image/jpeg', data });
              } else {
                resolve(null);
              }
            };
            reader.onerror = () => resolve(null);
            reader.readAsDataURL(blob);
          });

        const m = window.Store?.Msg?.get ? window.Store.Msg.get(msgId) : null;

        // Cách 1A: DownloadManager.downloadAndMaybeDecrypt
        if (m && window.Store?.DownloadManager?.downloadAndMaybeDecrypt && m.directPath) {
          try {
            const decrypted = await window.Store.DownloadManager.downloadAndMaybeDecrypt({
              directPath: m.directPath,
              encFilehash: m.encFilehash,
              filehash: m.filehash,
              mediaKey: m.mediaKey,
              mediaKeyTimestamp: m.mediaKeyTimestamp,
              type: m.type || 'image',
              signal: new AbortController().signal,
            });
            if (decrypted) {
              const bytes = new Uint8Array(decrypted);
              let binary = '';
              const chunk = 0x8000;
              for (let i = 0; i < bytes.length; i += chunk) {
                binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
              }
              return { mimetype: m.mimetype || 'image/jpeg', data: btoa(binary) };
            }
          } catch {}
        }

        // Cách 1B: m.downloadMedia() + mediaBlob
        if (m) {
          try {
            if (typeof m.downloadMedia === 'function') {
              await m.downloadMedia({ downloadEvenIfExpensive: true, rmrReason: 1 });
            }
            const rawBlob = m.mediaData?.mediaBlob;
            const blob = rawBlob instanceof Blob ? rawBlob : rawBlob?._blob;
            if (blob instanceof Blob) {
              const b64 = await blobToBase64(blob);
              if (b64?.data) return b64;
            }
          } catch {}
        }

        // Cách 1C: Tìm thẻ img[src^="blob:"] trên DOM của msgId hoặc fallbackBlobUrl
        let urlToFetch = fallbackBlobUrl;
        if (!urlToFetch) {
          const escapedId = msgId.replace(/"/g, '\\"');
          const el = document.querySelector(`[data-id="${escapedId}"]`);
          if (el) {
            const imgs = Array.from(el.querySelectorAll('img[src^="blob:"]')).filter(
              (img) => !img.classList.contains('emoji') && img.width > 60
            );
            if (imgs.length > 0) urlToFetch = imgs[imgs.length - 1].src;
          }
        }

        if (urlToFetch) {
          try {
            const r = await fetch(urlToFetch);
            const blob = await r.blob();
            const b64 = await blobToBase64(blob);
            if (b64?.data) return b64;
          } catch {}
        }

        return null;
      },
      item.msgId,
      item.blobUrl
    );

    if (res?.data) return res;
  } catch {}

  // 2. Dự phòng qua client.getMessageById
  try {
    const waMsg = await client.getMessageById(item.msgId);
    if (waMsg && waMsg.hasMedia) {
      const media = await waMsg.downloadMedia();
      if (media?.data) {
        return { mimetype: media.mimetype || 'image/jpeg', data: media.data };
      }
    }
  } catch {}

  return null;
}

async function processAllPendingInDb(db) {
  const unproc = listUnprocessed(db, 1000);
  console.log(`[Processor] Có ${unproc.length} tin nhắn trong DB cần xử lý.`);
  if (unproc.length === 0) return;

  const groups = groupMessages(unproc, config.mergeWindowSec);
  console.log(`[Processor] Gom thành ${groups.length} cụm chứng từ.`);

  for (const group of groups) {
    try {
      const r = await processGroup(db, group);
      if (r.written) {
        console.log(` -> [OK] Đã ghi ${r.rowsWritten} dòng vào Excel (Msg: ${group[0]?.msg_id})`);
      } else if (r.skipped) {
        console.log(` -> [Bỏ qua] Lý do: ${r.reason} (Msg: ${group[0]?.msg_id})`);
      }
    } catch (pErr) {
      console.error(` -> [Lỗi xử lý cụm ${group[0]?.msg_id}]: ${pErr.message}`);
    }
  }
}

async function runCatchup() {
  fs.mkdirSync(config.imagesDir, { recursive: true });
  const db = openDb(config.dbPath);

  recoverStuckMessages(db, cutoffMs);
  cleanupOrphanedBrowserSession(config.waSessionDir);

  const client = new Client({
    authStrategy: new LocalAuth({ dataPath: config.waSessionDir }),
    puppeteer: {
      headless: false,
      defaultViewport: { width: 1366, height: 900 },
      args: ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--disable-session-crashed-bubble', '--disable-notifications', '--disable-infobars', 
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu',
        '--no-first-run',
        '--no-default-browser-check',
      ],
    },
  });

  const globalTimeout = setTimeout(async () => {
    console.error('[Catchup] Quá thời gian chờ (15 phút), đang đóng trình duyệt...');
    try {
      await client.pupBrowser?.close();
    } catch {}
    process.exit(1);
  }, 15 * 60 * 1000);

  client.on('ready', async () => {
    console.log('[WhatsApp] Ready! Đang khởi tạo Store và giao diện...');
    try {
      const status = await waitForInterfaceAndStore(client.pupPage, 35000);
      console.log(
        `[Store] Trạng thái: Chat=${status.hasChat} (${status.chatCount}), Msg=${status.hasMsg} (${status.msgCount}), UI=${status.hasPaneSide}`
      );

      await openAndScrollGroupInDom(client.pupPage, TARGET_GROUP_ID, TARGET_GROUP_KEYWORDS);

      const items = await collectMessagesHybrid(
        client.pupPage,
        TARGET_GROUP_ID,
        TARGET_GROUP_KEYWORDS,
        cutoffMs
      );

      console.log(`[WhatsApp] Thu thập được ${items.length} tin nhắn trong ${days} ngày qua.`);

      let newCount = 0;
      let updatedCount = 0;

      for (const item of items) {
        const existing = getMessage(db, item.msgId);
        const needMediaDownload =
          item.hasMedia &&
          (!existing || !existing.media_path || !fs.existsSync(existing.media_path));

        if (existing && !needMediaDownload && existing.sender_name) {
          continue;
        }

        let mediaPath = existing?.media_path || null;
        if (needMediaDownload) {
          const media = await downloadImageSafely(client, client.pupPage, item);
          if (media?.data) {
            const ext = (media.mimetype || '').includes('png')
              ? '.png'
              : (media.mimetype || '').includes('webp')
              ? '.webp'
              : '.jpg';
            const safeId = item.msgId.replace(/[^a-zA-Z0-9]/g, '_');
            mediaPath = path.join(config.imagesDir, `${item.timestamp}_${safeId}${ext}`);
            fs.writeFileSync(mediaPath, Buffer.from(media.data, 'base64'));
          } else {
            console.warn(`[Media] Chưa tải được ảnh của tin ${item.msgId}, sẽ thử lại sau.`);
            continue;
          }
        }

        if (!alreadyExists(db, item.msgId)) {
          saveMessage(db, {
            msg_id: item.msgId,
            chat_id: item.chatId,
            chat_name: item.chatName,
            sender: item.sender,
            sender_name: item.senderName,
            timestamp: item.timestamp,
            type: item.hasMedia ? 'image' : item.type,
            body: item.body,
            media_path: mediaPath,
          });
          newCount++;
        } else {
          db.prepare(
            `UPDATE messages
             SET media_path = COALESCE(?, media_path),
                 sender_name = CASE WHEN sender_name IS NULL OR sender_name = '' THEN ? ELSE sender_name END,
                 type = CASE WHEN ? = 1 THEN 'image' ELSE type END,
                 processed = CASE WHEN written_to_excel = 0 THEN 0 ELSE processed END
             WHERE msg_id = ?`
          ).run(mediaPath, item.senderName || '', item.hasMedia ? 1 : 0, item.msgId);
          updatedCount++;
        }
      }

      console.log(`[DB] Đã lưu ${newCount} tin nhắn mới, cập nhật ${updatedCount} tin nhắn.`);
    } catch (e) {
      console.error('[Catchup] Cảnh báo khi quét WhatsApp:', e.message);
    }

    try {
      await processAllPendingInDb(db);
      console.log('[Catchup] Hoàn tất đồng bộ và trích xuất!');
    } catch (procErr) {
      console.error('[Processor] Lỗi:', procErr.message);
    } finally {
      clearTimeout(globalTimeout);
      try {
        await client.pupBrowser?.close();
      } catch {}
      try {
        await client.destroy();
      } catch {}
      process.exit(0);
    }
  });

  client.on('auth_failure', (msg) => {
    console.error('[WhatsApp] Lỗi xác thực session:', msg);
    process.exit(1);
  });

  client.initialize();
}

runCatchup();


