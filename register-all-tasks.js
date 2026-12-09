// register-all-tasks.js
// Đăng ký toàn bộ lịch trình tự động vào Windows Task Scheduler:
// 1. Quét dữ liệu WhatsApp -> Excel: Từ 8h00 đến 17h00 (cứ 1 tiếng chạy 1 lần)
// 2. Gửi báo cáo Telegram Ca sáng: Đúng 08:10 hàng ngày
// 3. Gửi báo cáo Telegram Ca chiều: Đúng 14:10 hàng ngày

import { execFileSync, execSync } from 'child_process';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const cwd = path.resolve(__dirname);

// Tạo directory junction C:\whatsapp1 nếu chưa có
const junctionPath = 'C:\\whatsapp1';
try {
  if (!fs.existsSync(junctionPath)) {
    execSync(`cmd.exe /c "mklink /J C:\\whatsapp1 \\"${cwd}\\""`);
  }
} catch (e) {
  console.warn('Junction warning:', e.message);
}

const psCode = `
# 1. Action quét dữ liệu mỗi 1 tiếng từ 8h đến 17h (Chạy ngầm qua VBScript, không hiện cửa sổ)
$actionScan = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument '//B //Nologo C:\\whatsapp1\\QUET-DU-LIEU-HANG-GIO-NGAM.vbs' -WorkingDirectory 'C:\\whatsapp1'
$triggerScan = New-ScheduledTaskTrigger -Daily -At 08:00
# Lặp lại mỗi 1 giờ trong vòng 9 tiếng (chạy lúc 8h, 9h, 10h, 11h, 12h, 13h, 14h, 15h, 16h, 17h)
$triggerScan.Repetition = (New-ScheduledTaskTrigger -Once -At 08:00 -RepetitionInterval (New-TimeSpan -Hours 1) -RepetitionDuration (New-TimeSpan -Hours 9.5)).Repetition

# 2. Action gửi báo cáo Telegram 2 lần/ngày (8h10 và 14h10, chạy ngầm qua VBScript, không hiện cửa sổ)
$actionReport = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument '//B //Nologo C:\\whatsapp1\\GUI-BAO-CAO-TELEGRAM-NGAM.vbs' -WorkingDirectory 'C:\\whatsapp1'
$triggerMorning = New-ScheduledTaskTrigger -Daily -At 08:10
$triggerAfternoon = New-ScheduledTaskTrigger -Daily -At 14:10

# 3. Action kiểm tra & tự động kích hoạt Trợ lý tương tác Telegram Bot lúc 08:00 hàng ngày (lặp mỗi 1 giờ đến 17h)
$actionBotWatchdog = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument '//B //Nologo C:\\whatsapp1\\KIEM-TRA-BOT-TELEGRAM-NGAM.vbs' -WorkingDirectory 'C:\\whatsapp1'
$triggerBotWatchdog = New-ScheduledTaskTrigger -Daily -At 08:00
$triggerBotWatchdog.Repetition = (New-ScheduledTaskTrigger -Once -At 08:00 -RepetitionInterval (New-TimeSpan -Hours 1) -RepetitionDuration (New-TimeSpan -Hours 9.5)).Repetition

# Cấu hình tự động chạy bù nếu mở máy muộn
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries

# Đăng ký các tác vụ tự động chạy ngầm
Register-ScheduledTask -TaskName 'SaoSang_Quet_WhatsApp_Hang_Gio' -Action $actionScan -Trigger $triggerScan -Settings $settings -Force | Out-Null
Register-ScheduledTask -TaskName 'SaoSang_Bao_Cao_Ca_Sang_Telegram' -Action $actionReport -Trigger $triggerMorning -Settings $settings -Force | Out-Null
Register-ScheduledTask -TaskName 'SaoSang_Bao_Cao_Ca_Chieu_Telegram' -Action $actionReport -Trigger $triggerAfternoon -Settings $settings -Force | Out-Null
Register-ScheduledTask -TaskName 'SaoSang_Kiem_Tra_Bot_Telegram' -Action $actionBotWatchdog -Trigger $triggerBotWatchdog -Settings $settings -Force | Out-Null

Write-Host "REGISTRATION_COMPLETE"
`;

try {
  const output = execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psCode], {
    encoding: 'utf8',
  });
  console.log(output.trim());
  console.log('✅ Đã đăng ký thành công toàn bộ các tác vụ tự động vào Windows Task Scheduler:');
  console.log('   1. [SaoSang_Quet_WhatsApp_Hang_Gio]: 8h -> 17h (mỗi 1 tiếng 1 lần)');
  console.log('   2. [SaoSang_Bao_Cao_Ca_Sang_Telegram]: 08:10 hàng ngày');
  console.log('   3. [SaoSang_Bao_Cao_Ca_Chieu_Telegram]: 14:10 hàng ngày');
  console.log('   4. [SaoSang_Kiem_Tra_Bot_Telegram]: Kiểm tra & tự kích hoạt Bot Telegram từ 08:00 hàng ngày (nhắc lại mỗi 1h đến 17h)');
} catch (err) {
  console.error('❌ Lỗi khi đăng ký Task Scheduler:', err.message);
  process.exit(1);
}
