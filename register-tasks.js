// register-tasks.js
// Đăng ký 2 tác vụ vào Windows Task Scheduler qua junction C:\whatsapp1 để loại bỏ hoàn toàn lỗi mã hóa Unicode đường dẫn
// Hỗ trợ cờ StartWhenAvailable: Tự động chạy bù ngay khi có điện/mở máy nếu lỡ giờ hẹn

import { execFileSync, execSync } from 'child_process';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const cwd = path.resolve(__dirname);

// Tạo directory junction C:\whatsapp1 trỏ vào thư mục hiện tại để chống lỗi dấu cách và Unicode tiếng Việt
const junctionPath = 'C:\\whatsapp1';
try {
  if (!fs.existsSync(junctionPath)) {
    execSync(`cmd.exe /c "mklink /J C:\\whatsapp1 \\"${cwd}\\""`);
  }
} catch (e) {
  console.warn('Junction warning:', e.message);
}

const batPath = 'C:\\whatsapp1\\CHAY-TU-DONG-THEO-CA.bat';
console.log('📂 Thư mục gốc:', cwd);
console.log('🔗 Thư mục Junction ASCII:', junctionPath);
console.log('📜 Tệp BAT thực thi:', batPath);

const psCode = `
$action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument '/c C:\\whatsapp1\\CHAY-TU-DONG-THEO-CA.bat' -WorkingDirectory 'C:\\whatsapp1'
$triggerMorning = New-ScheduledTaskTrigger -Daily -At 08:10
$triggerAfternoon = New-ScheduledTaskTrigger -Daily -At 14:10

# Bật StartWhenAvailable để tự động chạy bù ngay khi mở máy nếu bị lỡ giờ (do mất điện hoặc tắt máy)
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries

Register-ScheduledTask -TaskName 'SaoSang_Bao_Cao_Ca_Sang' -Action $action -Trigger $triggerMorning -Settings $settings -Force | Out-Null
Register-ScheduledTask -TaskName 'SaoSang_Bao_Cao_Ca_Chieu' -Action $action -Trigger $triggerAfternoon -Settings $settings -Force | Out-Null

Write-Host "REGISTRATION_COMPLETE"
`;

try {
  const output = execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psCode], {
    encoding: 'utf8',
  });
  console.log(output.trim());
  console.log('✅ Đã đăng ký thành công cả 2 tác vụ kèm tính năng TỰ ĐỘNG CHẠY BÙ KHI LỠ GIỜ (StartWhenAvailable)!');
} catch (err) {
  console.error('❌ Lỗi khi đăng ký Task Scheduler:', err.message);
  process.exit(1);
}
