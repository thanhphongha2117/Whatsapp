// tests/run_all_regressions.js
// CỔNG KIỂM THỬ HỒI QUY HỢP NHẤT (UNIFIED REGRESSION GATE)
// Chạy toàn bộ bộ kiểm thử và lỗi quá khứ trong regression_registry.json bằng 1 lệnh duy nhất.

import fs from 'fs';
import path from 'path';
import { spawnSync } from 'child_process';
import { fileURLToPath, pathToFileURL } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');
const registryPath = path.join(__dirname, 'regression_registry.json');
const registerDepsUrl = pathToFileURL(path.join(__dirname, 'register-deps.mjs')).href;
const reportOutPath = path.join(__dirname, 'last_regression_report.json');

console.log('╔══════════════════════════════════════════════════════════════════════╗');
console.log('║    🛡️  UNIFIED REGRESSION GATE — CHỨNG MINH AN TOÀN TRƯỚC KHI CHẠY    ║');
console.log('╚══════════════════════════════════════════════════════════════════════╝');
console.log(`📂 Thư mục kiểm định: ${projectRoot}\n`);

if (!fs.existsSync(registryPath)) {
  console.error('❌ Thiếu file tests/regression_registry.json!');
  process.exit(1);
}

const registry = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
const suites = registry.suites || [];
const hasLocalNodeModules = fs.existsSync(path.join(projectRoot, 'node_modules'));

const suiteResults = [];
let allPassed = true;

for (const suite of suites) {
  const fullPath = path.resolve(projectRoot, suite.file);
  if (!fs.existsSync(fullPath)) {
    console.error(`❌ [MISSING] Không tìm thấy suite ${suite.id}: ${suite.file}`);
    suiteResults.push({ id: suite.id, name: suite.name, exitCode: -1, status: 'MISSING', durationSec: 0 });
    allPassed = false;
    continue;
  }

  console.log(`▶ [${suite.id}] ${suite.name} (${suite.file})`);
  const nodeArgs = hasLocalNodeModules
    ? [fullPath]
    : ['--import', registerDepsUrl, fullPath];

  const t0 = Date.now();
  const proc = spawnSync(process.execPath, nodeArgs, {
    cwd: projectRoot,
    encoding: 'utf8',
    env: {
      ...process.env,
      WHATSAPP1_REGRESSION_GATE: '1',
      TELEGRAM_BOT_TOKEN: '',
      TELEGRAM_CHAT_ID: '999000999',
      TELEGRAM_PASSCODE: 'test_passcode_isolated',
      GOOGLE_API_KEY: '',
    },
  });
  const durationSec = Number(((Date.now() - t0) / 1000).toFixed(2));
  const stdout = proc.stdout || '';
  const stderr = proc.stderr || '';

  const ok = proc.status === 0;
  if (!ok) {
    allPassed = false;
  }

  suiteResults.push({
    id: suite.id,
    name: suite.name,
    file: suite.file,
    covers: suite.covers || [],
    exitCode: proc.status,
    status: ok ? 'PASS' : 'FAIL',
    durationSec,
  });

  if (ok) {
    console.log(`   ✅ PASS (Exit code: 0, ${durationSec}s)`);
  } else {
    console.error(`   ❌ FAIL (Exit code: ${proc.status}, ${durationSec}s)`);
    if (stdout.trim()) {
      console.error('   --- STDOUT (tail) ---');
      console.error(stdout.split(/\r?\n/).slice(-20).join('\n'));
    }
    if (stderr.trim()) {
      console.error('   --- STDERR ---');
      console.error(stderr.split(/\r?\n/).slice(-20).join('\n'));
    }
  }
}

const report = {
  timestamp: new Date().toISOString(),
  projectRoot,
  totalSuites: suiteResults.length,
  passedSuites: suiteResults.filter((s) => s.status === 'PASS').length,
  failedSuites: suiteResults.filter((s) => s.status !== 'PASS').length,
  overallStatus: allPassed ? 'PASS' : 'FAIL',
  results: suiteResults,
};

fs.writeFileSync(reportOutPath, JSON.stringify(report, null, 2), 'utf8');

console.log('\n══════════════════════════════════════════════════════════════════════');
console.log(`📊 TỔNG KẾT REGRESSION GATE: ${report.passedSuites}/${report.totalSuites} SUITES PASS`);
console.log(`📄 Báo cáo JSON: ${path.relative(projectRoot, reportOutPath)}`);
console.log('══════════════════════════════════════════════════════════════════════');

if (!allPassed) {
  console.error('\n⛔ TỪ CHỐI PHÁT HÀNH: Có lỗi hồi quy hoặc lỗi quá khứ chưa vượt qua!\n');
  process.exit(1);
}

console.log('\n🎉 TOÀN BỘ LỖI QUÁ KHỨ VÀ KIỂM THỬ HỒI QUY ĐỀU ĐẠT 100% (Exit code: 0)\n');
process.exit(0);
