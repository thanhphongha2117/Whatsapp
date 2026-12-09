// ensure-telegram-bot.js
// Watchdog tự động kiểm tra trạng thái Trợ lý Telegram (telegram-assistant.js).
// Nếu tiến trình chưa chạy, tự động kích hoạt chạy ngầm (1 bản duy nhất) và ghi nhật ký.

import fs from 'fs';
import path from 'path';
import { execFileSync, spawn } from 'child_process';
import { fileURLToPath } from 'url';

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

/**
 * Kiểm tra và đảm bảo đúng 1 tiến trình telegram-assistant.js đang chạy
 * @param {object} [options]
 * @returns {Promise<{ status: string, pid: number|null, stoppedPids?: number[], verified?: boolean }>}
 */
export async function ensureTelegramBot(options = {}) {
  const baseDir = options.baseDir || __dirname;
  const targetScript = options.targetScript || 'telegram-assistant.js';
  const botScriptPath = path.resolve(baseDir, targetScript);
  const watchdogLogPath = options.watchdogLogPath || path.resolve(baseDir, 'logs', 'telegram_watchdog.log');
  const botLogPath = options.botLogPath || path.resolve(baseDir, 'logs', 'telegram_assistant.log');
  const verifyDelayMs = typeof options.verifyDelayMs === 'number' ? options.verifyDelayMs : 1500;

  const findFn = options.findPidsFn || (() => findRunningBotPids(targetScript));
  const stopFn = options.stopPidFn || stopProcessById;
  const spawnFn = options.spawnFn || (() => spawnTelegramBot({ baseDir, botScript: botScriptPath, botLogPath }));

  const pids = await findFn();

  if (pids.length === 1) {
    writeWatchdogLog(watchdogLogPath, `✅ Bot Telegram đang chạy ổn định (PID: ${pids[0]}). Không cần kích hoạt lại.`);
    return { status: 'already_running', pid: pids[0] };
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
