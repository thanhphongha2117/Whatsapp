// src/telegram.js
// Module kết nối Telegram Bot API chính thức bằng native fetch (Node.js 20+) — Zero dependencies

import fs from 'fs';
import path from 'path';
import { getTelegramOffset, setTelegramOffset } from './database.js';

/**
 * Tạo AbortSignal có thời gian chờ (timeout)
 * Kiểm tra runtime có AbortSignal.timeout hay không; nếu không, dùng AbortController và setTimeout
 * @param {number} timeoutMs
 * @returns {AbortSignal}
 */
export function createTimeoutSignal(timeoutMs) {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return AbortSignal.timeout(timeoutMs);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`Timeout of ${timeoutMs}ms exceeded`));
  }, timeoutMs);
  if (timer.unref) timer.unref();
  return controller.signal;
}

/**
 * Kiểm tra lỗi Telegram/mạng có phải lỗi tạm thời có thể thử lại hay không
 * @param {Error|any} err
 * @returns {boolean}
 */
export function isTransientTelegramError(err) {
  const msg = String(err?.message || err || '');
  const code = String(err?.code || err?.cause?.code || '');
  if (/Telegram API Error \[.*\]:.*\(code:\s*(400|401|403|404)\)/i.test(msg)) {
    return false;
  }
  return (
    /fetch failed|network|timeout|timed out|abort|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|UND_ERR_|socket|502|503|504|429/i.test(
      `${msg} ${code}`
    ) || !/Telegram API Error/i.test(msg)
  );
}

/**
 * Thực thi thao tác gọi Telegram API kèm cơ chế tự động thử lại (backoff)
 * @param {Function} fn
 * @param {object} [options]
 * @returns {Promise<any>}
 */
export async function withTelegramRetry(fn, { maxAttempts = 4, baseDelayMs = 3000, maxDelayMs = 15000, onRetry = null } = {}) {
  let lastErr = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn(attempt);
    } catch (err) {
      lastErr = err;
      if (attempt >= maxAttempts || !isTransientTelegramError(err)) {
        throw err;
      }
      const delayMs = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, attempt - 1));
      if (onRetry) {
        onRetry(err, attempt, delayMs);
      }
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  throw lastErr;
}

export class TelegramBot {
  /**
   * @param {string} token
   */
  constructor(token) {
    if (!token) throw new Error('Telegram Bot Token không được để trống!');
    this.token = token.trim();
    this.baseUrl = `https://api.telegram.org/bot${this.token}`;
    this.polling = false;
    this._answeredQueries = new Set();
  }

  /**
   * Gọi API Telegram phương thức POST JSON
   * @param {string} method
   * @param {object} params
   * @param {object} [options]
   * @returns {Promise<any>}
   */
  async callApi(method, params = {}, options = {}) {
    let timeoutMs = options.timeoutMs;
    if (!timeoutMs) {
      if (method === 'getUpdates') {
        const pollSec = (params && typeof params.timeout === 'number') ? params.timeout : 25;
        // Timeout của getUpdates phải lớn hơn thời gian long-poll (có độ trễ mạng an toàn)
        timeoutMs = (pollSec + 20) * 1000;
      } else {
        timeoutMs = 30000;
      }
    }

    const doFetch = async () => {
      const signal = options.signal || createTimeoutSignal(timeoutMs);
      const res = await fetch(`${this.baseUrl}/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
        signal,
      });
      const data = await res.json();
      if (!data.ok) {
        throw new Error(`Telegram API Error [${method}]: ${data.description} (code: ${data.error_code})`);
      }
      return data.result;
    };

    if (method === 'getUpdates' || options.noRetry || options.signal) {
      return doFetch();
    }

    return withTelegramRetry(doFetch, {
      maxAttempts: options.maxAttempts || 3,
      baseDelayMs: options.retryDelayMs !== undefined ? options.retryDelayMs : 1500,
    });
  }

  /**
   * Gửi tin nhắn văn bản (hỗ trợ HTML và Inline Keyboard)
   * @param {string|number} chatId
   * @param {string} text
   * @param {object} [options]
   * @returns {Promise<any>}
   */
  async sendMessage(chatId, text, options = {}) {
    return this.callApi('sendMessage', {
      chat_id: chatId,
      text,
      parse_mode: options.parse_mode || 'HTML',
      disable_web_page_preview: true,
      reply_markup: options.reply_markup,
    }, options);
  }

  /**
   * Xóa tin nhắn chuẩn API Telegram
   * @param {string|number} chatId
   * @param {number} messageId
   * @param {object} [options]
   * @returns {Promise<boolean>}
   */
  async deleteMessage(chatId, messageId, options = {}) {
    try {
      return await this.callApi('deleteMessage', {
        chat_id: chatId,
        message_id: messageId,
      }, options);
    } catch (err) {
      console.warn(`⚠️ Bỏ qua lỗi xóa tin nhắn Telegram #${messageId}:`, err.message);
      return false;
    }
  }

  /**
   * Gửi file tài liệu (file Excel .xlsx) kèm chú thích
   * @param {string|number} chatId
   * @param {string} filePath
   * @param {string} [caption]
   * @param {object} [options]
   * @returns {Promise<any>}
   */
  async sendDocument(chatId, filePath, caption = '', options = {}) {
    if (!fs.existsSync(filePath)) {
      throw new Error(`Không tìm thấy file gửi: ${filePath}`);
    }

    const formData = new FormData();
    formData.append('chat_id', String(chatId));
    if (caption) formData.append('caption', caption);
    formData.append('parse_mode', 'HTML');

    const fileBuffer = fs.readFileSync(filePath);
    const blob = new Blob([fileBuffer]);
    formData.append('document', blob, path.basename(filePath));

    const timeoutMs = options.timeoutMs || 60000;
    const signal = options.signal || createTimeoutSignal(timeoutMs);

    const res = await fetch(`${this.baseUrl}/sendDocument`, {
      method: 'POST',
      body: formData,
      signal,
    });

    const data = await res.json();
    if (!data.ok) {
      throw new Error(`Telegram API Error [sendDocument]: ${data.description}`);
    }
    return data.result;
  }

  /**
   * Phản hồi callback_query khi người dùng bấm nút inline button (Idempotent: chỉ gọi 1 lần cho mỗi callback_query)
   * @param {string|number} callbackQueryId
   * @param {string|object} [options]
   * @returns {Promise<any>}
   */
  async answerCallbackQuery(callbackQueryId, options = {}) {
    const idStr = String(callbackQueryId);
    if (!this._answeredQueries) this._answeredQueries = new Set();
    if (this._answeredQueries.has(idStr)) {
      return { ok: true, alreadyAnswered: true };
    }
    this._answeredQueries.add(idStr);

    const params = { callback_query_id: idStr };
    if (typeof options === 'string') {
      if (options) params.text = options;
    } else if (options && typeof options === 'object') {
      Object.assign(params, options);
    }
    try {
      return await this.callApi('answerCallbackQuery', params);
    } catch (err) {
      // Nếu query đã quá hạn (query is too old / timeout expired / invalid ID), Telegram không cho answer nữa.
      // Bỏ qua lỗi này để bot không bị kẹt luồng xử lý update.
      if (/query is too old|response timeout expired|query ID is invalid/i.test(err.message)) {
        console.warn(`ℹ️ Bỏ qua answerCallbackQuery cho query #${idStr} do đã quá hạn trên Telegram.`);
        return { ok: false, expired: true };
      }
      throw err;
    }
  }

  /**
   * Lấy danh sách tin nhắn mới (Long Polling)
   * @param {number} offset
   * @param {number} timeout
   * @param {object} [options]
   * @returns {Promise<Array<any>>}
   */
  async getUpdates(offset = 0, timeout = 25, options = {}) {
    return this.callApi('getUpdates', {
      offset,
      timeout,
      allowed_updates: ['message', 'callback_query'],
    }, options);
  }

  /**
   * Bắt đầu vòng lặp lắng nghe tin nhắn
   * @param {object} options
   * @param {object} [options.db]
   * @param {Function} [options.onMessage]
   * @param {Function} [options.onCallbackQuery]
   * @param {Function} [options.onError]
   * @param {number} [options.pollTimeout]
   * @param {number} [options.retryDelayMs]
   */
  async startPolling({
    db = null,
    onMessage = null,
    onCallbackQuery = null,
    onError = null,
    onPollSuccess = null,
    pollTimeout = 25,
    retryDelayMs = 3000,
    maxRetryDelayMs = 30000,
  } = {}) {
    this.polling = true;
    let offset = db ? getTelegramOffset(db) : 0;
    let consecutiveErrors = 0;

    console.log(`🤖 Telegram Bot đang lắng nghe tin nhắn... (offset ban đầu: ${offset})`);

    while (this.polling) {
      try {
        const updates = await this.getUpdates(offset, pollTimeout);
        const prevErrors = consecutiveErrors;
        consecutiveErrors = 0;
        if (onPollSuccess) {
          try {
            await onPollSuccess({ updatesCount: Array.isArray(updates) ? updates.length : 0, recoveredFromErrors: prevErrors });
          } catch {
            // Bỏ qua lỗi callback healthcheck phụ
          }
        }
        if (Array.isArray(updates) && updates.length > 0) {
          // Xử lý update trong một batch theo update_id tăng dần (Requirement 3)
          updates.sort((a, b) => a.update_id - b.update_id);

          for (const update of updates) {
            try {
              if (update.message && onMessage) {
                await onMessage(update.message);
              }

              if (update.callback_query && onCallbackQuery) {
                await onCallbackQuery(update.callback_query);
              }

              // Đảm bảo mọi callback đều gọi answerCallbackQuery (Requirement 8)
              if (update.callback_query && !this._answeredQueries?.has(String(update.callback_query.id))) {
                try {
                  await this.answerCallbackQuery(update.callback_query.id);
                } catch {
                  // ignore
                }
              }

              // Update xử lý thành công: tăng offset qua update này và lưu vào SQLite
              offset = update.update_id + 1;
              if (db) {
                setTelegramOffset(db, offset);
              }
            } catch (handlerErr) {
              // Khi handler của một update lỗi:
              // - Dừng batch ngay tại update đó. Không xử lý các update đứng sau (Requirement 4)
              // - Offset lưu lại là update_id của chính update lỗi (Requirement 5 & 6)
              offset = update.update_id;
              if (db) {
                setTelegramOffset(db, offset);
              }
              if (onError) {
                onError(handlerErr, update, consecutiveErrors);
              } else {
                console.warn(`⚠️ Lỗi xử lý update #${update.update_id}:`, handlerErr.message);
              }
              break; // Dừng batch ngay lập tức!
            }
          }
        }
      } catch (err) {
        if (!this.polling) break;
        consecutiveErrors++;
        if (onError) {
          onError(err, null, consecutiveErrors);
        } else {
          console.warn('⚠️ Lỗi polling Telegram (sẽ thử lại sau 3s):', err.message);
        }
        const waitMs = consecutiveErrors <= 1
          ? retryDelayMs
          : Math.min(maxRetryDelayMs, retryDelayMs * Math.pow(2, Math.min(consecutiveErrors - 1, 4)));
        await new Promise((r) => setTimeout(r, waitMs));
      }
    }
  }

  stopPolling() {
    this.polling = false;
  }
}

export default TelegramBot;
