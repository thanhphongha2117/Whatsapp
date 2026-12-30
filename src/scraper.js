// src/scraper.js
// Module cuộn trang và trích xuất tin nhắn WhatsApp (văn bản & hình ảnh sang Base64/ổ cứng)
// Tích hợp: CHỐT CHẶN 1 — KIỂM SOÁT "ĐỦ TIN NHẮN" & TỰ ĐỘNG LÀM LẠI (AUTO-REMEDIATION LOOP)

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import config from './config.js';
import { openGroup } from './browser.js';
import { isProcessed } from './database.js';

/**
 * Phân tích chuỗi data-pre-plain-text từ WhatsApp Web thành date, time (24h), sender
 * Hỗ trợ cả định dạng tiếng Anh (MM/DD/YYYY AM/PM) và tiếng Việt (DD/MM/YYYY)
 * @param {string} preText
 * @returns {{ date: string, time: string, sender: string } | null}
 */
export function parsePrePlainText(preText) {
  if (!preText) return null;
  const match = preText.match(/\[(\d{1,2}:\d{2}(?:\s*[APap][Mm])?),\s*(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})\]\s*(.+?):\s*$/);
  if (!match) return null;

  const rawTime = match[1].trim();
  const n1 = parseInt(match[2], 10);
  const n2 = parseInt(match[3], 10);
  let y = parseInt(match[4], 10);
  if (y < 100) y += 2000;
  const sender = match[5].trim();

  let d = n1;
  let m = n2;
  if (n1 > 12) {
    d = n1;
    m = n2;
  } else if (n2 > 12) {
    m = n1;
    d = n2;
  } else {
    if (/[APap][Mm]/.test(rawTime)) {
      m = n1;
      d = n2;
    } else {
      d = n1;
      m = n2;
    }
  }

  let time24 = rawTime;
  const ampmMatch = rawTime.match(/(\d{1,2}):(\d{2})\s*([APap][Mm])/);
  if (ampmMatch) {
    let h = parseInt(ampmMatch[1], 10);
    const min = ampmMatch[2];
    const isPM = ampmMatch[3].toUpperCase() === 'PM';
    if (isPM && h < 12) h += 12;
    if (!isPM && h === 12) h = 0;
    time24 = `${String(h).padStart(2, '0')}:${min}`;
  } else {
    const t24Match = rawTime.match(/(\d{1,2}):(\d{2})/);
    if (t24Match) {
      time24 = `${t24Match[1].padStart(2, '0')}:${t24Match[2]}`;
    }
  }

  return {
    date: `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
    time: time24,
    sender,
  };
}

/**
 * Chuyển đổi dateStr (YYYY-MM-DD hoặc DD/MM/YYYY) và timeStr (HH:mm) thành Date object
 * @param {string} dateStr
 * @param {string} timeStr
 * @returns {Date|null}
 */
export function parseMessageDateTime(dateStr, timeStr) {
  if (!dateStr) return null;
  let y = 0, m = 0, d = 0;
  if (dateStr.includes('-')) {
    const p = dateStr.split('-');
    y = parseInt(p[0], 10);
    m = parseInt(p[1], 10) - 1;
    d = parseInt(p[2], 10);
  } else if (dateStr.includes('/')) {
    const p = dateStr.split('/');
    d = parseInt(p[0], 10);
    m = parseInt(p[1], 10) - 1;
    y = parseInt(p[2], 10);
  }

  const [hh, mm] = (timeStr || '00:00').split(':').map((n) => parseInt(n, 10));
  const dt = new Date(y, m, d, hh || 0, mm || 0, 0, 0);
  return isNaN(dt.getTime()) ? null : dt;
}

/**
 * Chuẩn hóa chuỗi text (loại bỏ khoảng trắng thừa)
 */
export function normalizeText(text) {
  return String(text || '').trim().replace(/\s+/g, ' ');
}

/**
 * Tạo hash định danh tin nhắn ổn định nếu không có data-id
 * Ưu tiên: data-id -> thuộc tính DOM ổn định -> Hash từ (sender, date, time, text)
 * CẤM hash theo idx vòng lặp hoặc độ dài text
 */
export function generateMessageId({ dataId, domKey, sender, date, time, text } = {}) {
  if (dataId) return String(dataId).trim();
  if (domKey) return `msg_dom_${String(domKey).trim()}`;

  const normSender = String(sender || '').trim().toLowerCase();
  const normDate = String(date || '').trim();
  const normTime = String(time || '').trim().replace(':', '');
  const normTxt = normalizeText(text);

  const hash = crypto.createHash('sha256')
    .update(`${normSender}|${normDate}|${normTime}|${normTxt}`)
    .digest('hex')
    .substring(0, 16);

  return `msg_${normDate}_${normTime}_${hash}`;
}

/**
 * Phát hiện collision hoặc ambiguous identity giữa các bubble khác nhau
 * Quy tắc:
 * - Cùng một data-id xuất hiện nhiều lần do DOM lặp -> KHÔNG PHẢI collision.
 * - Hai bubble khác nhau, không có data-id, trùng cả sender, date, time và text -> AMBIGUOUS IDENTITY!
 */
export function detectAmbiguityAndCollisions(messages) {
  const seenDataIds = new Set();
  const nonDataIdSignatures = new Map();
  let hasCollision = false;
  let hasAmbiguousIdentity = false;

  for (const m of messages) {
    if (m.dataId) {
      // Cùng data-id lặp lại là bình thường trong DOM WhatsApp Web
      seenDataIds.add(m.dataId);
    } else {
      const normSender = String(m.sender || '').trim().toLowerCase();
      const normDate = String(m.date || '').trim();
      const normTime = String(m.time || '').trim();
      const normTxt = normalizeText(m.text);
      const sig = `${normSender}|${normDate}|${normTime}|${normTxt}`;

      if (nonDataIdSignatures.has(sig)) {
        // Hai bubble khác nhau trùng cả 4 trường này mà không có data-id riêng
        hasAmbiguousIdentity = true;
        hasCollision = true;
      } else {
        nonDataIdSignatures.set(sig, m);
      }
    }
  }

  return { hasCollision, hasAmbiguousIdentity };
}

/**
 * Đánh giá chất lượng dữ liệu phiên quét (quality.incomplete)
 * @param {Array} messages
 * @param {object} options - { tStart, scrollDays, reachedTStart, reachedTrueTop, failedImages }
 */
export function assessMessagesQuality(messages, options = {}) {
  const reasons = [];

  // 1. Kiểm tra mốc thời gian
  let targetTStart = options.tStart || null;
  if (!targetTStart) {
    const days = typeof options.scrollDays === 'number' ? options.scrollDays : 2;
    targetTStart = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  }

  let oldestMsgDt = null;
  for (const m of messages) {
    const dt = m.timestamp || parseMessageDateTime(m.date, m.time);
    if (dt) {
      if (!oldestMsgDt || dt.getTime() < oldestMsgDt.getTime()) {
        oldestMsgDt = dt;
      }
    }
  }

  const reachedTimeLimit = Boolean(
    (oldestMsgDt && oldestMsgDt.getTime() <= targetTStart.getTime()) ||
    options.reachedTStart ||
    options.reachedTrueTop
  );

  if (!reachedTimeLimit) {
    reasons.push('Chưa đạt mốc thời gian yêu cầu (T_start / scrollDays)');
  }

  // 2. Kiểm tra ảnh tải lỗi (chỉ tính đối với các tin nhắn MỚI chưa từng được lưu trong DB/Excel)
  let failedImgs = options.failedImages || messages.filter((m) => m.hasImage && (m.imageFailed || (!m.imagePath && !m.imageBase64)));
  if (options.db) {
    failedImgs = failedImgs.filter((m) => !isProcessed(options.db, m.msgId));
  }
  if (failedImgs.length > 0) {
    reasons.push(`Có ${failedImgs.length} ảnh chưa tải được hoặc lỗi giải mã`);
  }

  // 3. Kiểm tra collision hoặc ambiguous identity
  const ambCheck = detectAmbiguityAndCollisions(messages);
  if (ambCheck.hasAmbiguousIdentity || ambCheck.hasCollision) {
    reasons.push('Phát hiện trùng lặp không xác định (collision / ambiguous identity) giữa các bubble không có data-id');
  }

  // 4. Nếu kết thúc remediation mà chưa xác nhận đủ dữ liệu
  if (options.remediationFailed) {
    reasons.push('Auto-remediation kết thúc chu kỳ mà chưa xác nhận đủ dữ liệu');
  }

  const incomplete = reasons.length > 0;
  return {
    incomplete,
    reasons,
    oldestMsgDt,
    reachedTimeLimit,
  };
}

/**
 * Kiểm tra tin nhắn văn bản có mang ngữ cảnh chứng từ / chuyến xe để ghép với ảnh liền kề hay không.
 * @param {string} text
 * @returns {boolean}
 */
export function isContextTextForImage(text) {
  if (!text || typeof text !== 'string') return false;
  return /(?:xe|\d{4,5}|hút|chở|về\s*cty|phiếu|biên\s*bản|cty|công\s*ty|thải|mực|bùn|keo|giẻ|rác|bể\s*phốt|axit|tank|tanh|tấn|khối|m3|m³)/i.test(text);
}

/**
 * Ghép ngữ cảnh tin nhắn văn bản đi kèm cho ảnh chứng từ (trong phạm vi lân cận tối đa 5 phút của CÙNG người gửi)
 * Quy tắc:
 * 1. Tính timestamp từ date và time ngay khi tạo message. Quá 5 phút thì không ghép.
 * 2. Chỉ ghép cùng sender. Xóa điều kiện offset === 1.
 */
export function pairMessages(messages) {
  // Gán timestamp Date object nếu chưa có
  for (const m of messages) {
    if (!m.timestamp && m.date && m.time) {
      m.timestamp = parseMessageDateTime(m.date, m.time);
    }
  }

  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    if (msg.hasImage) {
      if (!msg.text || msg.text.trim().length === 0) {
        const msgTime = msg.timestamp ? msg.timestamp.getTime() : null;

        // Ưu tiên 1: Tìm tin nhắn text ngay TRƯỚC ảnh của CÙNG người gửi (trong vòng 5 phút)
        let paired = false;
        for (let offset = 1; offset <= 2; offset++) {
          const prev = messages[i - offset];
          if (!prev || !prev.text || prev.isRevoked || prev.hasImage) continue;

          const isSameSender = Boolean(prev.sender && msg.sender && prev.sender === msg.sender);
          if (!isSameSender) continue;

          if (!msgTime || !prev.timestamp) continue;
          const timeDiffMin = Math.abs(msgTime - prev.timestamp.getTime()) / 60000;

          if (timeDiffMin <= 5 && isContextTextForImage(prev.text)) {
            msg.text = prev.text.trim();
            prev.isPairedWithImage = true;
            paired = true;
            break;
          }
        }

        // Ưu tiên 2: Nếu trước không có, tìm tin nhắn text ngay SAU ảnh của CÙNG người gửi (trong vòng 5 phút)
        if (!paired) {
          for (let offset = 1; offset <= 2; offset++) {
            const next = messages[i + offset];
            if (!next || !next.text || next.isRevoked || next.hasImage) continue;

            const isSameSender = Boolean(next.sender && msg.sender && next.sender === msg.sender);
            if (!isSameSender) continue;

            if (!msgTime || !next.timestamp) continue;
            const timeDiffMin = Math.abs(next.timestamp.getTime() - msgTime) / 60000;

            if (timeDiffMin <= 5 && isContextTextForImage(next.text)) {
              msg.text = next.text.trim();
              next.isPairedWithImage = true;
              paired = true;
              break;
            }
          }
        }
      } else {
        // Nếu ảnh đã có text, đánh dấu tin nhắn text trùng lặp liền kề để không xử lý mồ côi
        for (let offset = 1; offset <= 2; offset++) {
          const prev = messages[i - offset];
          if (prev && prev.sender === msg.sender && prev.text && prev.text.trim() === msg.text.trim()) {
            prev.isPairedWithImage = true;
          }
          const next = messages[i + offset];
          if (next && next.sender === msg.sender && next.text && next.text.trim() === msg.text.trim()) {
            next.isPairedWithImage = true;
          }
        }
      }
    }
  }

  return messages;
}

/**
 * Lưu hình ảnh từ Base64 ra đĩa cứng và kiểm tra tính toàn vẹn (file size > 1000 bytes)
 * @param {string} base64Data
 * @param {string} msgId
 * @param {string} [imagesDir]
 * @returns {string|null} Đường dẫn tệp ảnh đã lưu hoặc null nếu lỗi/hỏng
 */
export function saveImageToDisk(base64Data, msgId, imagesDir = config.IMAGES_DIR) {
  if (!base64Data || typeof base64Data !== 'string' || base64Data.length < 500) {
    return null;
  }

  try {
    fs.mkdirSync(imagesDir, { recursive: true });
    const cleanId = String(msgId).replace(/[^a-zA-Z0-9_-]/g, '_').substring(0, 40);
    const filePath = path.join(imagesDir, `msg_${cleanId}.jpg`);

    const buffer = Buffer.from(base64Data, 'base64');
    // Kiểm tra kích thước tối thiểu (ảnh chứng từ thực tế thường từ 5KB đến vài MB)
    if (buffer.length < 1000) {
      return null;
    }

    // Kiểm tra Magic Bytes (JPEG: FF D8 FF hoặc PNG: 89 50 4E 47)
    const isJpeg = buffer[0] === 0xff && buffer[1] === 0xd8;
    const isPng = buffer[0] === 0x89 && buffer[1] === 0x50;
    if (!isJpeg && !isPng) {
      return null;
    }

    fs.writeFileSync(filePath, buffer);
    return filePath;
  } catch (err) {
    console.warn(`⚠️ Lỗi khi ghi ảnh ${msgId} ra đĩa:`, err.message);
    return null;
  }
}

/**
 * Nhận diện các trường hợp tin nhắn chữ bị gắn nhầm <img> nhỏ (icon @mention, emoji, pixel 1x1...)
 * KHÔNG phải ảnh chứng từ bị mờ thật trên WhatsApp Web.
 * @param {object} msg
 * @returns {boolean}
 */
export function isLikelyFalseImageIcon(msg) {
  if (!msg || typeof msg !== 'object') return false;
  const hasText = Boolean(String(msg.text || '').trim());
  const b64Len = typeof msg.imageBase64 === 'string'
    ? msg.imageBase64.length
    : (Number(msg.imageBase64Length) || 0);
  // Ảnh chứng từ thật (kể cả thumbnail mờ) luôn >= 500 ký tự base64; icon inline (VD: 56 ký tự) trong tin nhắn chữ không phải ảnh chứng từ
  return hasText && b64Len > 0 && b64Len < 500 && !msg.imagePath;
}

/**
 * Trích xuất Base64 từ phần tử <img> thông qua Canvas
 * @param {import('puppeteer-core').Page} page
 * @param {import('puppeteer-core').ElementHandle} imgElement
 * @returns {Promise<string|null>}
 */
export async function extractImageBase64(page, imgElement) {
  try {
    const base64 = await page.evaluate(async (img) => {
      if (!img || !img.src) return null;
      if (img.src.startsWith('data:image/')) {
        return img.src.split(',')[1] || null;
      }

      if (!img.complete) {
        await new Promise((resolve) => {
          img.onload = resolve;
          img.onerror = resolve;
          setTimeout(resolve, 8000);
        });
      }

      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth || img.width || 800;
      canvas.height = img.naturalHeight || img.height || 600;

      if (canvas.width === 0 || canvas.height === 0) return null;

      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0);

      const dataUrl = canvas.toDataURL('image/jpeg', 0.88);
      return dataUrl.split(',')[1] || null;
    }, imgElement);

    return base64;
  } catch (err) {
    return null;
  }
}

/**
 * Hàm chạy trong ngữ cảnh browser thu thập toàn bộ hàng tin nhắn đang hiển thị
 */
const extractVisibleRows = () => {
  const list = [];
  const rows = document.querySelectorAll('#main div[data-id], #main div.message-in, #main div.message-out');

  let lastDate = '';
  let lastTime = '';
  let lastSender = '';

  rows.forEach((row, idx) => {
    let msgDate = lastDate;
    let msgTime = lastTime;
    let msgSender = lastSender;

    const preEl = row.querySelector('[data-pre-plain-text]');
    if (preEl) {
      const preText = preEl.getAttribute('data-pre-plain-text') || '';
      const match = preText.match(/\[(\d{1,2}:\d{2}(?:\s*[APap][Mm])?),\s*(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})\]\s*(.+?):\s*$/);
      if (match) {
        const rawTime = match[1].trim();
        const n1 = parseInt(match[2], 10);
        const n2 = parseInt(match[3], 10);
        let y = parseInt(match[4], 10);
        if (y < 100) y += 2000;
        let d = n1, m = n2;
        if (n1 > 12) { d = n1; m = n2; }
        else if (n2 > 12) { m = n1; d = n2; }
        else if (/[APap][Mm]/.test(rawTime)) { m = n1; d = n2; }

        let time24 = rawTime;
        const ampmMatch = rawTime.match(/(\d{1,2}):(\d{2})\s*([APap][Mm])/);
        if (ampmMatch) {
          let h = parseInt(ampmMatch[1], 10);
          const min = ampmMatch[2];
          const isPM = ampmMatch[3].toUpperCase() === 'PM';
          if (isPM && h < 12) h += 12;
          if (!isPM && h === 12) h = 0;
          time24 = `${String(h).padStart(2, '0')}:${min}`;
        } else {
          const t24Match = rawTime.match(/(\d{1,2}):(\d{2})/);
          if (t24Match) {
            time24 = `${t24Match[1].padStart(2, '0')}:${t24Match[2]}`;
          }
        }

        lastDate = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        lastTime = time24;
        lastSender = match[5].trim();
        msgDate = lastDate;
        msgTime = lastTime;
        msgSender = lastSender;
      }
    } else {
      // Khi preEl là null (đặc biệt phổ biến với tin nhắn hình ảnh không gõ caption)
      const spans = Array.from(row.querySelectorAll('span'));

      // 1. Tìm thời gian trực tiếp từ các span trong bubble (VD: "3:23 PM", "3:23 CH", "15:23")
      for (const s of spans) {
        const txt = (s.innerText || '').trim();
        const tm = txt.match(/^(\d{1,2}):(\d{2})(?:\s*([APap][Mm]|CH|SA))?$/i);
        if (tm) {
          let h = parseInt(tm[1], 10);
          const min = tm[2];
          const meridiem = (tm[3] || '').toUpperCase();
          if (meridiem === 'PM' || meridiem === 'CH') {
            if (h < 12) h += 12;
          } else if (meridiem === 'AM' || meridiem === 'SA') {
            if (h === 12) h = 0;
          }
          const time24 = `${String(h).padStart(2, '0')}:${min}`;
          lastTime = time24;
          msgTime = time24;
          break;
        }
      }

      // 2. Tìm tên người gửi nếu là tin nhắn nhóm có header hiển thị người gửi
      for (const s of spans) {
        const txt = (s.innerText || '').trim();
        if (!txt) continue;
        if (/^\d{1,2}:\d{2}/.test(txt)) continue;
        if (/this message was deleted|tin nhắn này đã bị xóa/i.test(txt)) continue;
        if (txt.length < 50 && !txt.includes('\n') && (s.getAttribute('dir') === 'auto' || (s.className && s.className.includes('color-')))) {
          lastSender = txt;
          msgSender = txt;
          break;
        }
      }
    }

    const textEl = row.querySelector('.copyable-text span.selectable-text') || row.querySelector('span.selectable-text');
    let text = textEl ? textEl.innerText.trim() : '';

    // Trích xuất tin nhắn trả lời/trích dẫn (quoted/reply) nếu có (hỗ trợ phát hiện gửi bù)
    let quotedText = '';
    const quotedEl = row.querySelector('div[data-testid="quoted-message"], div[aria-label*="Quoted"], div[aria-label*="trích dẫn"], span[data-testid="quoted-mention"]');
    if (quotedEl) {
      quotedText = (quotedEl.innerText || '').trim();
    }
    if (quotedText && !text.includes(quotedText)) {
      text = text ? `[Trả lời: "${quotedText}"] ${text}` : quotedText;
    }

    const imgs = Array.from(row.querySelectorAll('img'));
    const isCandidatePhoto = (img) => {
      if (!img) return false;
      const src = img.src || '';
      if (!src) return false;
      // Loại bỏ emoji, icon ký tự, ảnh nằm trong trích dẫn / mention (@tag)
      if (img.classList && img.classList.contains('emoji')) return false;
      if (img.hasAttribute && img.hasAttribute('data-plain-text')) return false;
      if (/emoji|twemoji|whatsapp\.net\/v\/t61/i.test(src)) return false;
      if (img.closest && img.closest('div[data-testid="quoted-message"], div[aria-label*="Quoted"], div[aria-label*="trích dẫn"], span[data-testid="quoted-mention"], .quoted-mention, [data-testid="mention"], [data-mention-id]')) {
        return false;
      }
      const rectW = Math.max(img.naturalWidth || 0, img.width || 0, img.clientWidth || 0);
      const rectH = Math.max(img.naturalHeight || 0, img.height || 0, img.clientHeight || 0);
      const isTinyIcon = rectW > 0 && rectH > 0 && rectW < 80 && rectH < 80;
      if (isTinyIcon) return false;

      if (src.startsWith('blob:')) {
        return true;
      }
      if (src.startsWith('data:image/')) {
        const b64 = src.split(',')[1] || '';
        // Ảnh placeholder 1x1 / icon mention / avatar inline (VD: 56 ký tự base64) KHÔNG phải ảnh chứng từ
        if (b64.length < 500 && (rectW < 100 || rectH < 100)) {
          return false;
        }
        return true;
      }
      return rectW >= 100 && rectH >= 100;
    };

    const candidateImgs = imgs.filter(isCandidatePhoto);
    let targetImg = candidateImgs.find((img) => img.src && img.src.startsWith('blob:'));
    if (!targetImg && candidateImgs.length > 0) {
      let maxArea = 0;
      for (const img of candidateImgs) {
        const area = Math.max(img.naturalWidth || 0, img.width || 0, img.clientWidth || 0) *
                     Math.max(img.naturalHeight || 0, img.height || 0, img.clientHeight || 0);
        if (area >= maxArea) {
          maxArea = area;
          targetImg = img;
        }
      }
    }

    const isRevoked = Boolean(
      row.querySelector('span[data-icon="recalled"], span[data-icon="msg-deleted"]') ||
      /this message was deleted|tin nhắn này đã bị xóa/i.test(text || row.innerText || '')
    );

    const hasImage = Boolean(targetImg);
    if (!hasImage && !text && !isRevoked) return;

    const dataIdEl = row.getAttribute('data-id') ? row : row.querySelector('div[data-id]');
    const rawDataId = dataIdEl ? dataIdEl.getAttribute('data-id') : null;
    const domKey = row.getAttribute('id') || row.getAttribute('data-key') || null;
    const rawMsgId = rawDataId || (domKey ? `msg_dom_${domKey}` : null);

    let imageBase64 = null;
    if (targetImg && targetImg.src && !isRevoked) {
      if (targetImg.src.startsWith('blob:') || targetImg.naturalWidth > 100) {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = targetImg.naturalWidth || targetImg.width || 800;
          canvas.height = targetImg.naturalHeight || targetImg.height || 600;
          if (canvas.width > 50 && canvas.height > 50) {
            const ctx = canvas.getContext('2d');
            ctx.drawImage(targetImg, 0, 0);
            const dataUrl = canvas.toDataURL('image/jpeg', 0.88);
            imageBase64 = dataUrl.split(',')[1] || null;
          }
        } catch (e) {
          // ignore
        }
      } else if (targetImg.src.startsWith('data:image/')) {
        imageBase64 = targetImg.src.split(',')[1] || null;
      }
    }

    list.push({
      msgId: rawMsgId,
      dataId: rawDataId,
      domKey,
      date: msgDate || lastDate,
      time: msgTime || lastTime,
      sender: msgSender || lastSender,
      text: isRevoked ? (text || 'Tin nhắn đã bị thu hồi') : text,
      quotedText: quotedText || null,
      hasImage: isRevoked ? false : hasImage,
      imageBase64,
      isRevoked,
    });
  });

  // 3. Hiệu chỉnh chéo giữa tin ảnh và tin nhắn văn bản đi kèm (Lookbehind & Lookahead)
  // Khi lái xe gửi ảnh và text riêng biệt, tin text có mốc ngày giờ và người gửi cực kỳ chuẩn xác
  // BẢO VỆ CHỐNG NHẦM / CƯỚP SENDER & CA LÀM VIỆC:
  // - Ưu tiên Lookbehind [i - 1, i - 2] trước Lookahead [i + 1, i + 2] (lái xe luôn gõ text báo chuyến trước khi gửi ảnh).
  // - TUYỆT ĐỐI KHÔNG ghi đè item.sender nếu item.sender đã có và KHÁC VỚI adj.sender.
  // - BẮT BUỘC chênh lệch thời gian <= 10 phút. Không cho phép ghép chéo giữa các ca khác nhau.
  const parseRowTimeMs = (dStr, tStr) => {
    if (!dStr || !tStr) return null;
    const dp = dStr.split('-');
    const tp = tStr.split(':');
    if (dp.length !== 3 || tp.length < 2) return null;
    return new Date(parseInt(dp[0], 10), parseInt(dp[1], 10) - 1, parseInt(dp[2], 10), parseInt(tp[0], 10), parseInt(tp[1], 10)).getTime();
  };

  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (item.hasImage) {
      const itemMs = parseRowTimeMs(item.date, item.time);
      const adjacentIndices = [i - 1, i + 1, i - 2, i + 2];
      for (const adjIdx of adjacentIndices) {
        if (adjIdx < 0 || adjIdx >= list.length) continue;
        const adj = list[adjIdx];
        if (!adj || adj.hasImage || !adj.text) continue;

        // Nếu tin ảnh đã có sender rõ ràng, cấm ghi đè bởi sender khác
        if (item.sender && adj.sender && item.sender !== adj.sender) {
          continue;
        }

        // Kiểm tra độ lệch thời gian (tối đa 10 phút)
        const adjMs = parseRowTimeMs(adj.date, adj.time);
        if (itemMs && adjMs) {
          const diffMin = Math.abs(itemMs - adjMs) / 60000;
          if (diffMin > 10) continue;
        } else if (item.date && adj.date && item.date !== adj.date) {
          continue;
        }

        // Nếu tin nhắn liền kề là tin báo chuyến có từ khóa đặc trưng
        const isTripText = /(?:xe|\d{4,5}|hút|chở|về\s*cty|về\s*nhà\s*máy|bể\s*phốt|nước\s*thải|dầu|axit|phuy)/i.test(adj.text);
        if (isTripText) {
          if (!item.sender && adj.sender) {
            item.sender = adj.sender;
          }
          if (adj.time && (!item.time || (itemMs && adjMs && Math.abs(itemMs - adjMs) <= 10 * 60000))) {
            if (!item.sender || item.sender === adj.sender) {
              item.time = adj.time;
              if (adj.date) item.date = adj.date;
            }
          }
          break;
        }
      }
    }
  }

  return list;
};

/**
 * Quét nội bộ 1 lượt trong WhatsApp Web theo mốc thời gian T_start
 * @param {import('puppeteer-core').Page} page
 * @param {object} options
 * @returns {Promise<object>}
 */
async function scrapeMessagesInternal(page, options = {}) {
  await page.bringToFront();

  // Xác định mốc T_start
  let tStart = options.tStart || null;
  if (!tStart) {
    const days = typeof options.scrollDays === 'number' ? options.scrollDays : 2;
    tStart = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  }
  const tStartMs = tStart.getTime();
  const tStartStr = tStart.toLocaleString('vi-VN');

  console.log(`⏱️ [T_start] Mốc thời gian bắt buộc phải chạm tới: ${tStartStr}`);

  // 1. Cuộn container xuống đáy
  await page.evaluate(() => {
    const scrollable = Array.from(document.querySelectorAll('#main *')).find((el) => {
      const s = window.getComputedStyle(el);
      return (s.overflowY === 'auto' || s.overflowY === 'scroll') && el.scrollHeight > el.clientHeight;
    });
    if (scrollable) scrollable.scrollTop = scrollable.scrollHeight;
  });
  await new Promise((r) => setTimeout(r, 1200));

  // Kiểm tra nút nạp thêm tin cũ từ điện thoại nếu có (Sync older messages)
  const syncClicked = await page.evaluate(() => {
    const elements = Array.from(document.querySelectorAll('#main *, [role="region"] *'));
    const syncBtn = elements.find((el) => {
      const txt = (el.innerText || '').toLowerCase();
      return (
        (txt.includes('older messages') || txt.includes('tin nhắn cũ hơn') || txt.includes('get older')) &&
        txt.length < 120
      );
    });
    if (syncBtn) {
      syncBtn.click();
      if (syncBtn.parentElement) syncBtn.parentElement.click();
      return true;
    }
    return false;
  });
  if (syncClicked) {
    console.log('🔄 Đã phát hiện và bấm nút đồng bộ tin cũ từ điện thoại, chờ 5s...');
    await new Promise((r) => setTimeout(r, 5000));
  }

  const messageMap = new Map();

  function mergeBatch(batch) {
    for (const m of batch) {
      if (!m.msgId) {
        m.msgId = generateMessageId({
          dataId: m.dataId,
          domKey: m.domKey,
          sender: m.sender,
          date: m.date,
          time: m.time,
          text: m.text,
        });
      }
      if (!m.timestamp && m.date && m.time) {
        m.timestamp = parseMessageDateTime(m.date, m.time);
      }
      if (!messageMap.has(m.msgId)) {
        messageMap.set(m.msgId, m);
      } else {
        const ex = messageMap.get(m.msgId);
        if (!ex.imageBase64 && m.imageBase64) {
          ex.imageBase64 = m.imageBase64;
        } else if (ex.imageBase64 && m.imageBase64 && ex.imageBase64.length < 5000 && m.imageBase64.length >= 5000) {
          ex.imageBase64 = m.imageBase64;
        }
        if (!ex.text && m.text) ex.text = m.text;
        if (!ex.date && m.date) ex.date = m.date;
        if (!ex.time && m.time) ex.time = m.time;
        if (!ex.sender && m.sender) ex.sender = m.sender;
        if (!ex.timestamp && m.timestamp) ex.timestamp = m.timestamp;
      }
    }
  }

  const firstBatch = await page.evaluate(extractVisibleRows);
  mergeBatch(firstBatch);

  // 2. Vòng lặp cuộn trang ngược lên trên
  let scrollAttempts = 0;
  const maxScrollAttempts = options.maxScrollAttempts || 75;
  let prevOldestTimestamp = null;
  let stagnantCount = 0;
  let reachedTStart = false;
  let reachedTop = false;

  while (scrollAttempts < maxScrollAttempts) {
    // Cuộn lên bằng container thực tế của WhatsApp
    await page.evaluate(() => {
      const scrollable = Array.from(document.querySelectorAll('#main *')).find((el) => {
        const s = window.getComputedStyle(el);
        return (s.overflowY === 'auto' || s.overflowY === 'scroll') && el.scrollHeight > el.clientHeight;
      });
      if (scrollable) {
        scrollable.scrollTop -= 600;
      }
    });

    await new Promise((r) => setTimeout(r, 700));

    const currentBatch = await page.evaluate(extractVisibleRows);
    mergeBatch(currentBatch);

    // Tính mốc tin nhắn cũ nhất hiện tại
    let oldestMsgDt = null;
    for (const m of messageMap.values()) {
      if (m.date && m.time) {
        const dt = parseMessageDateTime(m.date, m.time);
        if (dt) {
          if (!oldestMsgDt || dt.getTime() < oldestMsgDt.getTime()) {
            oldestMsgDt = dt;
          }
        }
      }
    }

    if (oldestMsgDt) {
      if (oldestMsgDt.getTime() <= tStartMs) {
        console.log(`✅ Đã cuộn tới mốc T_start thành công! (Tin cũ nhất: ${oldestMsgDt.toLocaleString('vi-VN')} <= ${tStartStr})`);
        reachedTStart = true;
        break;
      }

      if (prevOldestTimestamp && oldestMsgDt.getTime() === prevOldestTimestamp.getTime()) {
        stagnantCount++;
        if (stagnantCount >= 6) {
          console.log(`⚠️ Timestamp cũ nhất (${oldestMsgDt.toLocaleString('vi-VN')}) đứng yên 6 lần nhưng chưa tới T_start.`);
          // Rule 11: Timestamp cũ nhất không đổi sau nhiều lần cuộn không phải bằng chứng đã tới đầu lịch sử chat
          // Không bật reachedTop = true khi chỉ dựa vào timestamp đứng yên
          break;
        }
      } else {
        stagnantCount = 0;
        prevOldestTimestamp = oldestMsgDt;
      }
    }

    scrollAttempts++;
    if (scrollAttempts % 15 === 0) {
      console.log(`  ⬆️ Đang cuộn lần ${scrollAttempts}/${maxScrollAttempts} (Đã lưu: ${messageMap.size} tin, Cũ nhất: ${oldestMsgDt ? oldestMsgDt.toLocaleString('vi-VN') : 'đang nạp'})...`);
    }
  }

  // 3. Cuộn ngược xuống đáy để nạp đầy đủ các tin mới nhất
  for (let downStep = 0; downStep < 20; downStep++) {
    await page.evaluate(() => {
      const scrollable = Array.from(document.querySelectorAll('#main *')).find((el) => {
        const s = window.getComputedStyle(el);
        return (s.overflowY === 'auto' || s.overflowY === 'scroll') && el.scrollHeight > el.clientHeight;
      });
      if (scrollable) scrollable.scrollTop += 600;
    });
    await new Promise((r) => setTimeout(r, 400));
    const downBatch = await page.evaluate(extractVisibleRows);
    mergeBatch(downBatch);
  }

  // Cuộn chạm đáy hẳn
  await page.evaluate(() => {
    const scrollable = Array.from(document.querySelectorAll('#main *')).find((el) => {
      const s = window.getComputedStyle(el);
      return (s.overflowY === 'auto' || s.overflowY === 'scroll') && el.scrollHeight > el.clientHeight;
    });
    if (scrollable) scrollable.scrollTop = scrollable.scrollHeight;
  });
  await new Promise((r) => setTimeout(r, 1500));
  const finalBatch = await page.evaluate(extractVisibleRows);
  mergeBatch(finalBatch);

  const allMessages = Array.from(messageMap.values());

  // 4. Kiểm tra và trích xuất Base64 độ phân giải cao + Lưu ảnh hoàn chỉnh về ổ cứng
  const downloadedImages = [];
  const failedImages = [];

  for (const msg of allMessages) {
    if (msg.hasImage) {
      // Nếu chưa có Base64 chất lượng cao
      if (!msg.imageBase64 || msg.imageBase64.length < 5000) {
        try {
          const imgBase64 = await page.evaluate((targetId) => {
            const row = document.querySelector(`#main div[data-id="${targetId}"]`);
            if (!row) return null;
            row.scrollIntoView({ behavior: 'instant', block: 'center' });
            const imgs = Array.from(row.querySelectorAll('img')).filter((img) => {
              const src = img.src || '';
              if (!src) return false;
              if (img.classList && img.classList.contains('emoji')) return false;
              if (img.hasAttribute && img.hasAttribute('data-plain-text')) return false;
              if (/emoji|twemoji/i.test(src)) return false;
              if (img.closest && img.closest('div[data-testid="quoted-message"], div[aria-label*="Quoted"], div[aria-label*="trích dẫn"], span[data-testid="quoted-mention"], .quoted-mention, [data-testid="mention"], [data-mention-id]')) {
                return false;
              }
              const w = Math.max(img.naturalWidth || 0, img.width || 0, img.clientWidth || 0);
              const h = Math.max(img.naturalHeight || 0, img.height || 0, img.clientHeight || 0);
              if (w > 0 && h > 0 && w < 80 && h < 80) return false;
              if (src.startsWith('data:image/')) {
                const b64 = src.split(',')[1] || '';
                if (b64.length < 500 && (w < 100 || h < 100)) return false;
              }
              return src.startsWith('blob:') || src.startsWith('data:image/') || (w >= 100 && h >= 100);
            });
            let blobImg = imgs.find((img) => img.src && img.src.startsWith('blob:'));
            if (!blobImg && imgs.length > 0) blobImg = imgs[imgs.length - 1];
            if (!blobImg || !blobImg.src) return null;

            const canvas = document.createElement('canvas');
            canvas.width = blobImg.naturalWidth || 800;
            canvas.height = blobImg.naturalHeight || 600;
            if (canvas.width > 50 && canvas.height > 50) {
              const ctx = canvas.getContext('2d');
              ctx.drawImage(blobImg, 0, 0);
              return canvas.toDataURL('image/jpeg', 0.88).split(',')[1] || null;
            }
            return null;
          }, msg.msgId);

          if (imgBase64 && imgBase64.length >= 5000) {
            msg.imageBase64 = imgBase64;
          }
        } catch {
          // ignore
        }
      }

      // Lưu ảnh ra ổ cứng và kiểm tra tính toàn vẹn
      if (msg.imageBase64) {
        const savedPath = saveImageToDisk(msg.imageBase64, msg.msgId, config.IMAGES_DIR);
        if (savedPath && fs.existsSync(savedPath)) {
          msg.imagePath = savedPath;
          downloadedImages.push({ msgId: msg.msgId, path: savedPath });
        } else if (isLikelyFalseImageIcon(msg)) {
          // Tin nhắn chữ có icon nhỏ (VD: @mention 56 ký tự base64) -> hạ cờ hasImage để không báo nhầm "ảnh mờ"
          msg.hasImage = false;
          msg.imageBase64 = null;
          msg.imageFailed = false;
        } else {
          msg.imageFailed = true;
          failedImages.push({ msgId: msg.msgId, sender: msg.sender, time: msg.time, date: msg.date });
        }
      } else {
        msg.imageFailed = true;
        failedImages.push({ msgId: msg.msgId, sender: msg.sender, time: msg.time, date: msg.date });
      }
    }
  }

  // 5. Sắp xếp tin nhắn tăng dần theo thời gian
  allMessages.sort((a, b) => {
    const dComp = (a.date || '').localeCompare(b.date || '');
    if (dComp !== 0) return dComp;
    return (a.time || '').localeCompare(b.time || '');
  });

  // Kiểm tra dấu hiệu chắc chắn đã tới đầu lịch sử chat (banner mã hóa đầu cuối)
  let reachedTrueTop = false;
  if (page) {
    try {
      reachedTrueTop = await page.evaluate(() => {
        const elements = Array.from(document.querySelectorAll('#main *'));
        return elements.some((el) => {
          const txt = (el.innerText || '').toLowerCase();
          return (
            (txt.includes('end-to-end encrypted') || txt.includes('mã hóa đầu cuối') || txt.includes('messages and calls are end-to-end')) &&
            txt.length < 150
          );
        });
      });
    } catch {
      // ignore
    }
  }

  // 6. Ghép ngữ cảnh tin nhắn văn bản đi kèm cho ảnh chứng từ
  pairMessages(allMessages);

  // 7. Đánh giá toàn diện chất lượng dữ liệu phiên quét
  const quality = assessMessagesQuality(allMessages, {
    tStart,
    reachedTStart,
    reachedTrueTop,
    failedImages,
    db: options.db,
  });
  allMessages.quality = quality;

  return {
    messages: allMessages,
    reachedTStart,
    reachedTop: reachedTrueTop,
    downloadedImages,
    failedImages,
    tStart,
    quality,
  };
}

/**
 * CHỐT CHẶN 1: QUÉT WHATSAPP KÈM CƠ CHẾ TỰ ĐỘNG LÀM LẠI (AUTO-REMEDIATION LOOP - TỐI ĐA 3 CHU KỲ)
 * Điều kiện ĐỦ: oldest_msg_ts <= T_start VÀ 100% ảnh tải về ổ cứng hoàn chỉnh
 * @param {import('puppeteer-core').Page} page
 * @param {string} groupName
 * @param {object} config
 * @param {object} [options]
 * @returns {Promise<Array<object>>}
 */
export async function scrapeWithAutoRemediation(page, groupName, config, options = {}) {
  const maxCycles = options.maxCycles || 3;
  let lastResult = null;

  for (let cycle = 1; cycle <= maxCycles; cycle++) {
    console.log(`\n======================================================================`);
    console.log(`🔄 [CHU KỲ ${cycle}/${maxCycles}] Bắt đầu quy trình kiểm soát ĐỦ tin nhắn: "${groupName}"`);
    console.log(`======================================================================`);

    if (cycle > 1) {
      console.log('⚠️ Chu kỳ trước chưa đạt chuẩn "ĐỦ" (thiếu mốc thời gian hoặc kẹt ảnh giải mã).');
      console.log('🔄 Đang reload lại trang WhatsApp Web và nạp lại khóa giải mã (15s)...');
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
      await openGroup(page, groupName, config);
    }

    const res = await scrapeMessagesInternal(page, options);
    lastResult = res;

    const isQualityPass = !res.quality.incomplete;

    if (isQualityPass) {
      console.log(`\n✅ [CHU KỲ ${cycle}] KIỂM SOÁT ĐỦ TIN NHẮN ĐẠT CHUẨN 100%!`);
      console.log(`   • Mốc T_start: ${res.reachedTStart ? 'Đã chạm tới hoàn hảo' : 'Đã chạm đỉnh lịch sử chat'}`);
      console.log(`   • Tổng tin nhắn nạp được: ${res.messages.length}`);
      console.log(`   • Tổng ảnh đã tải về ổ cứng: ${res.downloadedImages.length}`);
      console.log(`   • Số ảnh lỗi / hỏng: 0`);
      res.messages.quality = res.quality;
      return res.messages;
    }

    console.warn(`\n⚠️ [CHU KỲ ${cycle}] CHƯA ĐẠT CHUẨN ĐỦ:`);
    if (res.quality.reasons && res.quality.reasons.length > 0) {
      for (const r of res.quality.reasons) {
        console.warn(`   - ${r}`);
      }
    }

    if (cycle < maxCycles) {
      console.log(`⏳ Chuẩn bị tự động làm lại chu kỳ ${cycle + 1}...`);
      await new Promise((r) => setTimeout(r, 3000));
    }
  }

  console.warn(`\n🚨 ĐÃ HẾT ${maxCycles} CHU KỲ LÀM LẠI: Tiếp tục với ${lastResult ? lastResult.messages.length : 0} tin nhắn hiện có.`);
  if (lastResult) {
    lastResult.quality = assessMessagesQuality(lastResult.messages, {
      tStart: options.tStart,
      scrollDays: options.scrollDays,
      reachedTStart: lastResult.reachedTStart,
      reachedTrueTop: lastResult.reachedTop,
      failedImages: lastResult.failedImages,
      db: options.db,
      remediationFailed: true,
    });
    lastResult.messages.quality = lastResult.quality;
    return lastResult.messages;
  }
  return [];
}

/**
 * Hàm bao bọc scrapeMessages tương thích ngược
 */
export async function scrapeMessages(page, optionsOrDays = 2) {
  let options = {};
  if (typeof optionsOrDays === 'number') {
    options = { scrollDays: optionsOrDays };
  } else if (typeof optionsOrDays === 'object' && optionsOrDays !== null) {
    options = optionsOrDays;
  }
  const res = await scrapeMessagesInternal(page, options);
  res.messages.quality = res.quality;
  return res.messages;
}

export default {
  parsePrePlainText,
  parseMessageDateTime,
  saveImageToDisk,
  isLikelyFalseImageIcon,
  extractImageBase64,
  generateMessageId,
  detectAmbiguityAndCollisions,
  assessMessagesQuality,
  pairMessages,
  scrapeMessages,
  scrapeWithAutoRemediation,
};
