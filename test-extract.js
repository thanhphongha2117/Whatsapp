// test-extract.js - Tiện ích kiểm thử trực tiếp Gemini Vision API (Structured Outputs) trên 1 ảnh hoặc 1 tin nhắn
import 'dotenv/config';
import { extractFromText, extractFromImage } from './src/extractor.js';
import { extractWithGemini, extractTextWithGemini } from './src/gemini.js';
import { parseVnNumber, formatDateVn, normalizePlate, normalizeSource } from './src/formatters.js';

const args = process.argv.slice(2);

(async () => {
  let timestamp = Date.now();
  let textInput = null;
  let filePath = null;
  let captionInput = '';
  let useClaude = false;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--text') {
      textInput = args.slice(i + 1).filter((a) => !a.startsWith('--')).join(' ');
      break;
    } else if (args[i] === '--caption') {
      captionInput = args[i + 1] || '';
      i++;
    } else if (args[i] === '--timestamp') {
      timestamp = new Date(args[i + 1]).getTime();
      i++;
    } else if (args[i] === '--claude') {
      useClaude = true;
    } else if (!args[i].startsWith('--')) {
      filePath = args[i];
    }
  }

  const apiLabel = useClaude ? 'Claude (Xác minh)' : 'Gemini Vision API (Structured Outputs)';

  if (textInput) {
    console.log(`[${apiLabel}] Input text: "${textInput}"`);
    const result = useClaude ? await extractFromText(textInput) : await extractTextWithGemini(textInput);
    console.log('\n=== KẾT QUẢ JSON TRÍCH XUẤT ===');
    console.log(JSON.stringify(result, null, 2));
  } else if (filePath) {
    console.log(`[${apiLabel}] Input image: ${filePath}`);
    if (captionInput) console.log(`Caption đi kèm: "${captionInput}"`);

    const result = useClaude
      ? await extractFromImage(filePath, captionInput)
      : await extractWithGemini(filePath, captionInput);

    console.log('\n=== KẾT QUẢ JSON TRÍCH XUẤT (STRUCTURED OUTPUT) ===');
    console.log(JSON.stringify(result, null, 2));

    if (result && Array.isArray(result.entries)) {
      console.log('\n=== DỮ LIỆU SAU CHUẨN HÓA SẼ GHI VÀO EXCEL ===');
      result.entries.forEach((e, idx) => {
        const w = parseVnNumber(e.weight_kg ?? e.raw_weight_text, {
          docType: result.doc_type,
          source: result.source,
          wasteType: e.waste_type,
        });
        console.log(
          `Dòng ${idx + 1}: Ngày=${formatDateVn(result.date, timestamp, captionInput)} | ` +
            `Chủ nguồn thải="${normalizeSource(result.source, captionInput)}" | ` +
            `Chất thải="${e.waste_type}" | Khối lượng=${w} kg | Biển số=${normalizePlate(e.license_plate, captionInput)}`
        );
      });
    }
  } else {
    console.error('Cách sử dụng:');
    console.error('  node test-extract.js <đường-dẫn-ảnh> [--caption "tin nhắn đi kèm"]');
    console.error('  node test-extract.js --text "tin nhắn cần test"');
    process.exit(1);
  }
})();
