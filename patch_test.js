import fs from 'fs';

let testSrc = fs.readFileSync('C:/whatsapp1/test.js', 'utf8');

if (!testSrc.includes('QuotaExhaustedError')) {
  testSrc = testSrc.replace(
    "import { parseGeminiResponse } from './src/processor.js';",
    "import { parseGeminiResponse, QuotaExhaustedError } from './src/processor.js';"
  );

  testSrc = testSrc.replace(
    "    assert(parsed.entries[0].weight_kg === '6.090', 'Dữ liệu trích xuất chính xác');",
    `    assert(parsed.entries[0].weight_kg === '6.090', 'Dữ liệu trích xuất chính xác');
    const qErr = new QuotaExhaustedError('Hết hạn mức test');
    assert(qErr.isQuotaExhausted === true, 'QuotaExhaustedError có cờ isQuotaExhausted = true');
    assert(qErr.name === 'QuotaExhaustedError', 'Tên lỗi QuotaExhaustedError chính xác');`
  );

  fs.writeFileSync('C:/whatsapp1/test.js', testSrc, 'utf8');
}
console.log('Updated test.js!');
