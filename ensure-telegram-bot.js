// ensure-telegram-bot.js
// Watchdog tự động kiểm tra trạng thái Trợ lý Telegram (telegram-assistant.js).
// Nếu tiến trình chưa chạy, tự động kích hoạt chạy ngầm (1 bản duy nhất) và ghi nhật ký.

import fs from 'fs';
import path from 'path';
import { execFileSync, spawn } from 'child_process';
import { fileURLToPath } from 'url';
import config from './src/config.js';
import { initDB, getTelegramHealth, enqueueWhatsAppAlert, close as closeDB } from './src/database.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * Ghi log ra console và nối thêm vào file watchdog log
 * @param {string} logPath
 * @param {string} message
 */
function writeWatchdogLog(logPath, message) {
  const ts = new Date().toLocaleString('vi-VN');
  const line = `[${ts}] ${message}`;
  console.log(line);
  if (logPath) {
    try {
      fs.mkdirSync(path.dirname(logPath), { recursive: true });
      fs.appendFileSync(logPath, `${line}\n`, 'utf8');
    } catch {
      // Bỏ qua lỗi ghi log phụ
    }
  }
}

/**
 * Tìm danh sách PID của node.exe đang chạy script đích
 * @param {string} targetScript
 * @returns {number[]}
 */
export function findRunningBotPids(targetScript = 'telegram-assistant.js') {
  const psScript = `
    $procs = Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue |
      Where-Object { $_.CommandLine -like '*${targetScript}*' } |
      Select-Object -ExpandProperty ProcessId
    if ($null -eq $procs) { Write-Output '[]' }
    else { @($procs) | ConvertTo-Json -Compress }
  `;
  const raw = execFileSync('powershell.exe', ['-NoProfile', '-Command', psScript], {
    encoding: 'utf8',
    windowsHide: true,
  }).trim();

  if (!raw) return [];
  const parsed = JSON.parse(raw);
  const arr = Array.isArray(parsed) ? parsed : [parsed];
  return arr.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0);
}

/**
 * Dừng một tiến trình theo PID (an toàn kể cả khi tiến trình đã thoát)
 * @param {number} pid
 */
export function stopProcessById(pid) {
  try {
    process.kill(pid);
  } catch (err) {
    if (err?.code !== 'ESRCH') {
      try {
        execFileSync('powershell.exe', ['-NoProfile', '-Command', `Stop-Process -Id ${pid} -Force -ErrorAction SilentlyContinue`], {
          windowsHide: true,
        });
      } catch {
        // Bỏ qua nếu tiến trình đã kết thúc
      }
    }
  }
}

/**
 * Khởi chạy ngầm telegram-assistant.js và ghi stdout/stderr vào file log
 * @param {object} params
 * @returns {number} PID vừa khởi tạo
 */
export function spawnTelegramBot({ baseDir, botScript, botLogPath }) {
  fs.mkdirSync(path.dirname(botLogPath), { recursive: true });
  const header = `\n===== [BOT START] ${new Date().toLocaleString('vi-VN')} =====\n`;
  fs.appendFileSync(botLogPath, header, 'utf8');

  const outFd = fs.openSync(botLogPath, 'a');
  try {
    const child = spawn(process.execPath, [botScript], {
      cwd: baseDir,
      detached: true,
      windowsHide: true,
      stdio: ['ignore', outFd, outFd],
    });
    child.unref();
    return child.pid;
  } finally {
    fs.closeSync(outFd);
  }
}

function readTelegramHealthSafe(dbPath) {
  if (!dbPath || !fs.existsSync(dbPath)) return null;
  let db = null;
  try {
    db = initDB(dbPath);
    return getTelegramHealth(db);
  } catch {
    return null;
  } finally {
    if (db) closeDB(db);
  }
}

function enqueueWatchdogAlertSafe(dbPath, alertPayload) {
  if (!dbPath) return null;
  let db = null;
  try {
    db = initDB(dbPath);
    return enqueueWhatsAppAlert(db, alertPayload);
  } catch {
    return null;
  } finally {
    if (db) closeDB(db);
  }
}

/**
 * Đánh giá heartbeat của Telegram Bot xem có bị treo hoặc lỗi kết nối kéo dài không
 * @param {object|null} health
 * @param {number} [nowMs]
 * @param {number} [staleAfterMs]
 * @returns {{ unhealthy: boolean, reason: string }}
 */
export function evaluateTelegramHealth(health, nowMs = Date.now(), staleAfterMs = 15 * 60 * 1000) {
  if (!health) return { unhealthy: false, reason: '' };
  if (health.updatedAt && nowMs - health.updatedAt > staleAfterMs) {
    const mins = Math.round((nowMs - health.updatedAt) / 60000);
    return { unhealthy: true, reason: `Heartbeat ngừng cập nhật ${mins} phút` };
  }
  if ((health.consecutiveErrors || 0) >= 10 && (!health.lastOkAt || nowMs - health.lastOkAt > staleAfterMs)) {
    return {
      unhealthy: true,
      reason: `Lỗi polling liên tiếp ${health.consecutiveErrors} lần (${health.lastError || 'unknown'})`,
    };
  }
  return { unhealthy: false, reason: '' };
}

/**
 * Kiểm tra và đảm bảo đúng 1 tiến trình telegram-assistant.js đang chạy
 * @param {object} [options]
 * @returns {Promise<{ status: string, pid: number|null, stoppedPids?: number[], verified?: boolean, reason?: string }>}
 */
export async function ensureTelegramBot(options = {}) {
  const baseDir = options.baseDir || __dirname;
  const targetScript = options.targetScript || 'telegram-assistant.js';
  const botScriptPath = path.resolve(baseDir, targetScript);
  const watchdogLogPath = options.watchdogLogPath || path.resolve(baseDir, 'logs', 'telegram_watchdog.log');
  const botLogPath = options.botLogPath || path.resolve(baseDir, 'logs', 'telegram_assistant.log');
  const verifyDelayMs = typeof options.verifyDelayMs === 'number' ? options.verifyDelayMs : 1500;
  const dbPath = options.dbPath !== undefined ? options.dbPath : config.DB_PATH;
  const staleAfterMs = typeof options.staleAfterMs === 'number' ? options.staleAfterMs : 15 * 60 * 1000;
  const nowMs = typeof options.nowMs === 'number' ? options.nowMs : Date.now();
  const recipient = options.recipient || config.REPORT_RECIPIENT || 'Bố Công Gấu ôtô';

  const findFn = options.findPidsFn || (() => findRunningBotPids(targetScript));
  const stopFn = options.stopPidFn || stopProcessById;
  const spawnFn = options.spawnFn || (() => spawnTelegramBot({ baseDir, botScript: botScriptPath, botLogPath }));
  const checkHealthFn = options.checkHealthFn || (() => readTelegramHealthSafe(dbPath));
  const enqueueAlertFn = options.enqueueAlertFn || ((payload) => enqueueWatchdogAlertSafe(dbPath, payload));

  const pids = await findFn();

  if (pids.length === 1) {
    const health = await checkHealthFn(pids[0]);
    const verdict = evaluateTelegramHealth(health, nowMs, staleAfterMs);
    if (!verdict.unhealthy) {
      writeWatchdogLog(watchdogLogPath, `✅ Bot Telegram đang chạy ổn định (PID: ${pids[0]}). Không cần kích hoạt lại.`);
      return { status: 'already_running', pid: pids[0] };
    }

    // Bot còn PID nhưng bị treo/lỗi kéo dài -> Dừng tiến trình cũ và khởi động lại
    stopFn(pids[0]);
    if (!fs.existsSync(botScriptPath)) {
      const errMsg = `❌ Không tìm thấy file bot tại: ${botScriptPath}`;
      writeWatchdogLog(watchdogLogPath, errMsg);
      throw new Error(errMsg);
    }

    const newPid = await spawnFn();
    if (verifyDelayMs > 0) {
      await new Promise((r) => setTimeout(r, verifyDelayMs));
    }
    const afterPids = await findFn();
    const verified = afterPids.includes(newPid) || afterPids.length > 0;
    const activePid = afterPids[0] || newPid;

    if (verified) {
      writeWatchdogLog(
        watchdogLogPath,
        `🔄 Bot Telegram (PID: ${pids[0]}) không phản hồi (${verdict.reason}) -> Đã tự động khởi động lại thành công (PID mới: ${activePid}).`
      );
      enqueueAlertFn({
        alertKey: 'telegram_watchdog_restart',
        recipient,
        cooldownMs: 2 * 60 * 60 * 1000,
        nowMs,
        message:
          `🔄 *[TỰ HỒI PHỤC TELEGRAM BOT]*\n` +
          `• Thời điểm: ${new Date(nowMs).toLocaleString('vi-VN')}\n` +
          `• Sự cố phát hiện: ${verdict.reason}\n` +
          `• Hành động: Watchdog đã tự động khởi động lại Bot Telegram (PID cũ ${pids[0]} → PID mới ${activePid}).`,
      });
    } else {
      writeWatchdogLog(
        watchdogLogPath,
        `⚠️ Đã dừng Bot Telegram lỗi (PID: ${pids[0]}, ${verdict.reason}) và thử khởi động lại (PID: ${newPid}) nhưng tiến trình không duy trì được.`
      );
      enqueueAlertFn({
        alertKey: 'telegram_bot_down',
        recipient,
        cooldownMs: 2 * 60 * 60 * 1000,
        nowMs,
        message:
          `🚨 *[CẢNH BÁO KHẨN: TELEGRAM BOT NGỪNG HOẠT ĐỘNG]*\n` +
          `• Thời điểm: ${new Date(nowMs).toLocaleString('vi-VN')}\n` +
          `• Lý do: ${verdict.reason}. Watchdog đã thử khởi động lại nhưng chưa thành công.`,
      });
    }

    return { status: 'restarted', pid: activePid, previousPid: pids[0], verified, reason: verdict.reason };
  }

  if (pids.length > 1) {
    const [keepPid, ...extraPids] = pids;
    for (const extraPid of extraPids) {
      stopFn(extraPid);
    }
    writeWatchdogLog(
      watchdogLogPath,
      `🧹 Phát hiện ${pids.length} tiến trình Bot bị trùng. Đã giữ PID ${keepPid} và dừng PID trùng: ${extraPids.join(', ')}.`
    );
    return { status: 'deduplicated', pid: keepPid, stoppedPids: extraPids };
  }

  if (!fs.existsSync(botScriptPath)) {
    const errMsg = `❌ Không tìm thấy file bot tại: ${botScriptPath}`;
    writeWatchdogLog(watchdogLogPath, errMsg);
    throw new Error(errMsg);
  }

  const newPid = await spawnFn();
  if (verifyDelayMs > 0) {
    await new Promise((r) => setTimeout(r, verifyDelayMs));
  }

  const afterPids = await findFn();
  const verified = afterPids.includes(newPid) || afterPids.length > 0;
  const activePid = afterPids[0] || newPid;

  if (verified) {
    writeWatchdogLog(watchdogLogPath, `🚀 Bot Telegram chưa chạy -> Đã tự động kích hoạt chạy ngầm thành công (PID: ${activePid}).`);
  } else {
    writeWatchdogLog(watchdogLogPath, `⚠️ Đã thử kích hoạt Bot Telegram (PID: ${newPid}) nhưng tiến trình không duy trì được. Kiểm tra log: ${botLogPath}`);
    enqueueAlertFn({
      alertKey: 'telegram_bot_down',
      recipient,
      cooldownMs: 2 * 60 * 60 * 1000,
      nowMs,
      message:
        `🚨 *[CẢNH BÁO KHẨN: KHÔNG KHỞI ĐỘNG ĐƯỢC TELEGRAM BOT]*\n` +
        `• Thời điểm: ${new Date(nowMs).toLocaleString('vi-VN')}\n` +
        `• Watchdog phát hiện Bot chưa chạy và đã thử kích hoạt lại nhưng thất bại. Vui lòng kiểm tra logs/telegram_assistant.log.`,
    });
  }

  return { status: 'started', pid: activePid, verified };
}

const isDirectRun = process.argv[1] && (
  fileURLToPath(import.meta.url) === path.resolve(process.argv[1]) ||
  process.argv[1].endsWith('ensure-telegram-bot.js')
);

if (isDirectRun) {
  ensureTelegramBot().then((res) => {
    if (res.status === 'started' && !res.verified) {
      process.exit(1);
    }
    process.exit(0);
  }).catch((err) => {
    console.error('❌ Lỗi watchdog Bot Telegram:', err.message);
    process.exit(1);
  });
}
