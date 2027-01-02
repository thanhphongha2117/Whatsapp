// src/processor.js
// Module xử lý trích xuất dữ liệu chứng từ chất thải bằng Gemini Vision API
// Tích hợp: Row-Count Verification (Đủ dòng) & Second-Pass Sanity Verification (Đúng số liệu)

import fs from 'fs';
import path from 'path';
import config from './config.js';
import { classifyWeight, normalizeWeight, validateRecordSanity, extractWasteCodeAndCleanName, MAX_TRUCK_WEIGHT_KG } from './classifier.js';
import { isValidCalendarDate, normalizeDateToISO, getRelevantOcrCorrections, findOcrConfusionMatch } from './database.js';
import { normalizePlate } from './formatters.js';

/**
 * Lỗi đặc biệt khi toàn bộ mã Google Gemini API hết hạn mức sử dụng trong ngày (HTTP 429)
 */
export class QuotaExhaustedError extends Error {
  constructor(message = 'Google Gemini API đã hết hạn mức trong ngày (HTTP 429 - Quota Exceeded).') {
    super(message);
    this.name = 'QuotaExhaustedError';
    this.isQuotaExhausted = true;
  }
}

// Danh sách model ưu tiên theo thực tế sẵn có
const PREFERRED_MODELS = [
  'gemini-3.5-flash',
  'gemini-flash-lite-latest',
  'gemini-3.5-flash-lite',
  'gemini-3.8-flash',
  'gemini-flash-latest',
];

let currentKeyIndex = 0;

/**
 * Lấy API key hiện tại từ cấu hình (xoay vòng)
 * @returns {string}
 */
function getNextApiKey() {
  const keys = config.GOOGLE_API_KEYS && config.GOOGLE_API_KEYS.length > 0
    ? config.GOOGLE_API_KEYS
    : [config.GOOGLE_API_KEY];

  const key = keys[currentKeyIndex % keys.length];
  currentKeyIndex = (currentKeyIndex + 1) % keys.length;
  return key;
}

/**
 * Trích xuất an toàn JSON từ văn bản trả về của Gemini
 * @param {string} text
 * @returns {object|null}
 */
export function parseGeminiResponse(text) {
  if (!text || typeof text !== 'string') return { entries: [] };

  const cleaned = text
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```\s*$/i, '')
    .trim();

  try {
    const parsed = JSON.parse(cleaned);
    if (parsed && Array.isArray(parsed.entries)) return parsed;
    if (Array.isArray(parsed)) return { entries: parsed };
    return { ...parsed, entries: [parsed] };
  } catch {
    // Fallback tìm khối JSON bằng Regex
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (match) {
      try {
        const parsed = JSON.parse(match[0]);
        if (parsed && Array.isArray(parsed.entries)) return parsed;
        if (Array.isArray(parsed)) return { entries: parsed };
        return { ...parsed, entries: [parsed] };
      } catch {
        // Tiếp tục fallback
      }
    }
  }

  return { entries: [] };
}

/**
 * Gọi REST API của Google Gemini trực tiếp (hỗ trợ xoay vòng key & model)
 * @param {object} payload - Body gửi lên Google Gemini
 * @param {string} [preferredModel] - Model ưu tiên chỉ định (VD khi cần verify bằng pro)
 * @returns {Promise<string>}
 */
export async function callGeminiApi(payload, preferredModel = null) {
  const keys = config.GOOGLE_API_KEYS && config.GOOGLE_API_KEYS.length > 0
    ? config.GOOGLE_API_KEYS
    : [config.GOOGLE_API_KEY];

  const models = preferredModel
    ? [preferredModel, ...PREFERRED_MODELS.filter((m) => m !== preferredModel)]
    : PREFERRED_MODELS;

  let lastError = null;
  let quotaExhaustedHits = 0;

  for (const model of models) {
    for (let k = 0; k < keys.length; k++) {
      const apiKey = getNextApiKey();
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;

      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(30000), // Timeout 30s
        });

        if (res.ok) {
          const data = await res.json();
          const responseText = data.candidates?.[0]?.content?.parts?.[0]?.text || '';
          if (!responseText || !responseText.trim()) {
            throw new Error('Google Gemini API trả về nội dung rỗng (empty body).');
          }
          return responseText;
        }

        const errData = await res.json().catch(() => ({}));
        const errMsg = errData.error?.message || `HTTP ${res.status}`;

        if (res.status === 404 || res.status === 503 || res.status === 500) {
          lastError = new Error(`Model ${model} [${res.status}]: ${errMsg}`);
          break; // Đổi sang model tiếp theo ngay lập tức
        }

        if (res.status === 429 || /RESOURCE_EXHAUSTED|quota|rate limit/i.test(errMsg)) {
          quotaExhaustedHits++;
          lastError = new QuotaExhaustedError(`Model ${model} [429]: ${errMsg}`);
          if (quotaExhaustedHits >= keys.length) {
            throw new QuotaExhaustedError('Toàn bộ mã Google Gemini API đã hết hạn mức trong ngày (HTTP 429).');
          }
        } else {
          lastError = new Error(`Model ${model} [${res.status}]: ${errMsg}`);
        }
      } catch (err) {
        if (err.isQuotaExhausted) {
          throw err;
        }
        lastError = err;
      }

      await new Promise((r) => setTimeout(r, 1000));
    }
  }

  if (quotaExhaustedHits >= keys.length) {
    throw new QuotaExhaustedError('Toàn bộ mã Google Gemini API đã hết hạn mức trong ngày (HTTP 429).');
  }

  throw lastError || new Error('Không thể gọi Gemini API sau khi thử tất cả model và key.');
}

/**
 * Prompt trích xuất chứng từ cho ảnh (Có kiểm soát Row-Count)
 */
const IMAGE_PROMPT = `Bạn là chuyên gia thẩm định và đọc chứng từ chất thải (phiếu cân, biên bản bàn giao CTRCN/CTNH).
Hãy đọc thật kỹ ảnh này.
Bỏ qua các chữ bị gạch bỏ / gạch ngang.
LƯU Ý ĐẶC BIỆT: Một biên bản có thể có NHIỀU DÒNG chất thải khác nhau. Bạn bắt buộc phải đếm và trích xuất ĐỦ toàn bộ các dòng nhìn thấy trên bảng.

Trích xuất thông tin dưới dạng JSON:
{
  "is_waste_document": true,
  "visual_row_count": 1,
  "entries": [
    {
      "waste_name": "Tên loại chất thải (tách phần mã CTNH 6 chữ số trong ngoặc ra riêng vào waste_code)",
      "waste_code": "Mã CTNH 6 chữ số nếu có trên biên bản hoặc trong ngoặc sau tên chất thải (VD: '08 02 01' hoặc '18 02 02'), null nếu không có",
      "source": "Tên nguồn thải / đơn vị giao (VD: Samsung SEVT, Công ty Cayi, Rftech, Công ty In Minh Đức...). TUYỆT ĐỐI LƯU Ý: 'Sao Sáng Bắc Ninh' / 'về cty' là BÊN NHẬN (đơn vị xử lý / bên mua), KHÔNG BAO GIỜ là source (Chủ nguồn thải). Nếu mục Bên giao trên phiếu để trống, BẮT BUỘC tìm tên công ty trong 'Tin nhắn đi kèm ảnh' (VD: 'phiếu in minh đức' -> 'Công ty In Minh Đức').",
      "weight_kg": "Khối lượng tính bằng kg (chỉ số nguyên, không đơn vị). ĐẶC BIỆT LƯU Ý: Nếu trên chứng từ ghi đơn vị là m3, m³, khối hoặc mét khối (thường gặp ở xe hút nước bể phốt, nước thải), HÃY TỰ ĐỘNG QUY ĐỔI 1 m³ = 1000 kg (Ví dụ: 5 m³ -> ghi 5000; 3 m³ -> ghi 3000).",
      "plate_number": "Biển số xe (VD: 99C-04155)",
      "doc_type": "Loại chứng từ (Phiếu cân / Biên bản / Khác)",
      "doc_date": "Ngày lập hoặc ký trên biên bản/phiếu cân (Định dạng DD/MM/YYYY hoặc null nếu không thấy rõ)",
      "unit_note": "Ghi chú đơn vị gốc nếu có quy đổi m3 (VD: '5 m³' hoặc '5 mét khối', để trống nếu là kg)"
    }
  ]
}

Quy định:
- is_waste_document: false nếu chỉ là ảnh phong cảnh, xe cộ, sinh hoạt thông thường không phải chứng từ/phiếu cân.
- visual_row_count: Đếm tổng số dòng có chữ viết tay/in ghi tên hoặc khối lượng chất thải nhìn thấy trên bảng.
- doc_date: Đọc kỹ ngày tháng năm ghi trên phiếu/biên bản (mục ngày ký, ngày giao nhận ở đầu hoặc cuối phiếu).
- KIỂM SOÁT SỐ GẠCH XÓA & TẢI TRỌNG XE: Một xe chỉ chở tối đa 8–15 tấn (15.000 kg). Nếu chữ viết tay có nét gạch bỏ / tô đè một chữ số ở giữa (VD viết '25', gạch bỏ 1 số ở giữa rồi viết '65' -> 2565, KHÔNG phải 25965), tuyệt đối không dịch vết gạch bỏ thành chữ số 8 hay 9.
- Nếu có nhiều dòng, bắt buộc trả về đủ các dòng vào mảng entries.
- Chỉ trả về JSON hợp lệ, không giải thích gì thêm.`;

/**
 * Tạo các phần (parts) ví dụ mẫu từ lịch sử sửa lỗi của người dùng để gửi kèm cho mô hình Vision (Visual Few-shot Learning)
 * @param {Array<object>} corrections
 * @returns {{ parts: Array<object>, textNotes: string }}
 */
export function buildCorrectionFewShotParts(corrections = []) {
  if (!Array.isArray(corrections) || corrections.length === 0) {
    return { parts: [], textNotes: '' };
  }

  const parts = [];
  const notes = [];
  let attachedImages = 0;

  for (let i = 0; i < corrections.length && i < 3; i++) {
    const c = corrections[i];
    const wrongStr = String(c.ai_wrong_weight || '').trim();
    const rightStr = String(c.corrected_weight || '').trim();
    if (!wrongStr || !rightStr) continue;

    const who = c.sender ? `lái xe "${c.sender}"` : (c.source ? `nguồn "${c.source}"` : 'phiếu trước');
    const lineNote = `- Ví dụ #${i + 1} (${who}): AI từng đọc nhầm "${wrongStr}", thực tế người dùng đã sửa thành "${rightStr}"${c.note ? ` (${c.note})` : ''}.`;
    notes.push(lineNote);

    if (attachedImages < 2 && c.image_path && fs.existsSync(c.image_path)) {
      try {
        const stat = fs.statSync(c.image_path);
        if (stat.size > 100 && stat.size < 2 * 1024 * 1024) {
          const b64 = fs.readFileSync(c.image_path).toString('base64');
          const ext = path.extname(c.image_path).toLowerCase();
          const mimeType = ext === '.png' ? 'image/png' : (ext === '.webp' ? 'image/webp' : 'image/jpeg');
          parts.push({
            text: `ẢNH MẪU KINH NGHIỆM #${attachedImages + 1} (${who}): Trong ảnh mẫu này AI từng đọc nhầm ${wrongStr}, nhưng ĐÁP ÁN ĐÚNG LÀ ${rightStr}. Hãy quan sát kỹ nét chữ viết tay (đặc biệt nét số 0 hẹp dễ nhầm thành 1/6) để tránh đọc nhầm tương tự:`,
          });
          parts.push({
            inlineData: { mimeType, data: b64 },
          });
          attachedImages++;
        }
      } catch {
        // Bỏ qua nếu không đọc được file ảnh mẫu
      }
    }
  }

  const textNotes = notes.length > 0
    ? `\nKINH NGHIỆM ĐÃ TỪNG SỬA TỪ NGƯỜI DÙNG (BẮT BUỘC LƯU Ý ĐỂ TRÁNH NHẦM LẠI):\n${notes.join('\n')}`
    : '';

  return { parts, textNotes };
}

/**
 * Trích xuất dữ liệu từ ảnh (Base64) bằng Gemini Vision kèm CHỐT CHẶN ROW-COUNT VERIFICATION & Few-shot Learning
 * @param {string} imageBase64
 * @param {string} [contextText='']
 * @param {object} [options={}]
 * @returns {Promise<{ entries: Array, visualRowCount: number, isWasteDocument: boolean }>}
 */
export async function extractDataFromImage(imageBase64, contextText = '', options = {}) {
  if (!imageBase64) return { entries: [], visualRowCount: 0, isWasteDocument: false };

  const fewShot = buildCorrectionFewShotParts(options.corrections || []);
  let promptText = IMAGE_PROMPT;
  if (fewShot.textNotes) {
    promptText += `\n${fewShot.textNotes}`;
  }
  if (contextText && contextText.trim()) {
    promptText += `\nTin nhắn đi kèm ảnh: "${contextText.trim()}"`;
  }

  const targetImageParts = fewShot.parts.length > 0
    ? [
        { text: promptText },
        ...fewShot.parts,
        { text: 'ẢNH CHỨNG TỪ MỚI CẦN TRÍCH XUẤT NGAY BÊN DƯỚI (chỉ trả về dữ liệu của ảnh mới này):' },
        {
          inlineData: {
            mimeType: 'image/jpeg',
            data: imageBase64,
          },
        },
      ]
    : [
        { text: promptText },
        {
          inlineData: {
            mimeType: 'image/jpeg',
            data: imageBase64,
          },
        },
      ];

  const payload = {
    contents: [
      {
        parts: targetImageParts,
      },
    ],
    generationConfig: {
      temperature: 0.1,
      responseMimeType: 'application/json',
    },
  };

  try {
    const rawText = await callGeminiApi(payload);
    let parsed = parseGeminiResponse(rawText);
    let entries = Array.isArray(parsed.entries) ? parsed.entries : [];
    let visualRowCount = typeof parsed.visual_row_count === 'number' ? parsed.visual_row_count : entries.length;
    let isWasteDocument = parsed.is_waste_document !== false;

    // CHỐT CHẶN 2: ROW-COUNT VERIFICATION & AUTO-REMEDIATION
    // Nếu số dòng trích xuất ít hơn số dòng nhìn thấy, hoặc là chứng từ mà entries rỗng
    if ((visualRowCount > entries.length) || (isWasteDocument && entries.length === 0 && visualRowCount > 0)) {
      console.warn(`  ⚠️ [Row-Count Check] Bỏ sót dòng: Nhìn thấy ${visualRowCount} dòng nhưng chỉ trích xuất được ${entries.length} dòng.`);
      console.log(`  🔄 Đang kích hoạt tự động làm lại (Lần 2) với Prompt cảnh báo...`);

      const retryPrompt = `CẢNH BÁO BỎ SÓT DÒNG DỮ LIỆU:
Trên phiếu/biên bản này có ${visualRowCount} dòng ghi khối lượng hoặc tên chất thải, nhưng lần trước bạn chỉ lấy được ${entries.length} dòng.
Hãy quan sát thật kỹ lại bảng chứng từ từ trên xuống dưới, đọc kỹ từng dòng viết tay một và trích xuất lại ĐẦY ĐỦ ${visualRowCount} dòng vào JSON:
{
  "is_waste_document": true,
  "visual_row_count": ${visualRowCount},
  "entries": [ ... ]
}`;

      const retryPayload = {
        contents: [
          {
            parts: [
              { text: retryPrompt },
              {
                inlineData: {
                  mimeType: 'image/jpeg',
                  data: imageBase64,
                },
              },
            ],
          },
        ],
        generationConfig: {
          temperature: 0.1,
          responseMimeType: 'application/json',
        },
      };

      try {
        const retryRaw = await callGeminiApi(retryPayload);
        const retryParsed = parseGeminiResponse(retryRaw);
        if (Array.isArray(retryParsed.entries) && retryParsed.entries.length >= entries.length) {
          console.log(`  ✅ [Row-Count Check] Làm lại thành công! Trích xuất đủ ${retryParsed.entries.length}/${visualRowCount} dòng.`);
          entries = retryParsed.entries;
          visualRowCount = typeof retryParsed.visual_row_count === 'number' ? retryParsed.visual_row_count : entries.length;
        }
      } catch (retryErr) {
        if (retryErr.isQuotaExhausted) throw retryErr;
        console.warn('  ⚠️ Làm lại lần 2 thất bại, giữ kết quả lần 1:', retryErr.message);
      }
    }

    return { entries, visualRowCount, isWasteDocument };
  } catch (err) {
    console.error('❌ Lỗi khi đọc ảnh qua Gemini:', err.message);
    throw err;
  }
}

/**
 * Trích xuất dữ liệu từ tin nhắn văn bản thuần
 * @param {string} text
 * @returns {Promise<{ entries: Array, visualRowCount: number, isWasteDocument: boolean }>}
 */
export async function extractDataFromText(text) {
  if (!text || text.trim().length < 5) return { entries: [], visualRowCount: 0, isWasteDocument: false };

  const promptText = `Phân tích tin nhắn sau và trích xuất thông tin chất thải dưới dạng JSON:
{
  "is_waste_document": true,
  "visual_row_count": 1,
  "entries": [
    {
      "waste_name": "Tên loại chất thải",
      "source": "Tên nguồn thải / đơn vị giao",
      "weight_kg": "Khối lượng tính bằng kg (chỉ số, không đơn vị). Nếu ghi m3, m³, khối hoặc mét khối thì quy đổi 1 m3 = 1000 kg (VD: 5 m3 -> 5000). NẾU TIN NHẮN KHÔNG GHI KHỐI LƯỢNG THÌ ĐỂ null, TUYỆT ĐỐI KHÔNG TỰ SUY DIỄN!",
      "plate_number": "Biển số xe",
      "doc_type": "Tin nhắn",
      "unit_note": "Ghi chú đơn vị gốc nếu là m3/khối (VD: '5 m³', để trống nếu là kg)"
    }
  ]
}
QUY TẮC BẢO VỆ NGHIÊM NGẶT:
- Các chữ số chỉ ngày tháng dạng "DD/MM" (VD: "10/11", "05/11", "7/11") là NGÀY THÁNG, TUYỆT ĐỐI KHÔNG ĐƯỢC COI LÀ KHỐI LƯỢNG HAY THỂ TÍCH M3!
- Nếu tin nhắn không ghi rõ khối lượng hoặc m3, hãy để "weight_kg": null và "unit_note": null.
Nếu không tìm thấy thông tin chất thải, trả về {"is_waste_document": false, "visual_row_count": 0, "entries": []}.
Chỉ trả về JSON, không giải thích gì thêm.

Tin nhắn:
"${text.trim()}"`;

  const payload = {
    contents: [{ parts: [{ text: promptText }] }],
    generationConfig: {
      temperature: 0.1,
      responseMimeType: 'application/json',
    },
  };

  try {
    const rawText = await callGeminiApi(payload);
    const parsed = parseGeminiResponse(rawText);
    const entries = Array.isArray(parsed.entries) ? parsed.entries : [];

    // Chốt chặn chống AI nhầm lẫn ngày tháng DD/MM thành khối lượng kg:
    const cleanLower = text.toLowerCase();
    for (const entry of entries) {
      if (entry.weight_kg) {
        const numW = parseInt(String(entry.weight_kg).replace(/[^0-9]/g, ''), 10);
        const dateMatch = text.match(/\b(\d{1,2})[\/\-](\d{1,2})\b/);
        if (dateMatch) {
          const dVal = parseInt(dateMatch[1], 10);
          const mVal = parseInt(dateMatch[2], 10);
          // Nếu weight = dVal * 1000 hoặc mVal * 1000 nhưng text không có chữ m3/khối đi kèm dVal
          const hasExplicitVol = new RegExp(`${dVal}\\s*(?:m3|m³|khối|khoi|mét)`, 'i').test(cleanLower);
          if ((numW === dVal * 1000 || numW === mVal * 1000) && !hasExplicitVol) {
            console.warn(`  ⚠️ [Bảo vệ số liệu] AI nhầm ngày tháng "${dateMatch[0]}" thành khối lượng ${numW} kg! Đã tự động loại bỏ.`);
            entry.weight_kg = null;
            entry.unit_note = null;
          }
        }
      }
    }
    return {
      entries,
      visualRowCount: parsed.visual_row_count || entries.length,
      isWasteDocument: parsed.is_waste_document !== false,
    };
  } catch (err) {
    console.error('❌ Lỗi khi trích xuất text qua Gemini:', err.message);
    throw err;
  }
}

/**
 * CHỐT CHẶN 3: XÁC MINH LẦN 2 (SECOND-PASS VERIFICATION) CHO BẢN GHI ĐÁNG NGỜ
 * @param {object} record
 * @param {string} imageBase64
 * @returns {Promise<object>}
 */
export async function verifySuspectRecord(record, imageBase64) {
  if (!imageBase64 || !record) return record;

  console.log(`  🔍 [Second-Pass Check] Đang xác minh số liệu đáng ngờ cho "${record.wasteName}" (Khối lượng: ${record.weight} kg, Xe: ${record.plateNumber}). Lý do: ${record.suspectReason}`);

  const verifyPrompt = `XÁC MINH LẦN 2 SỐ LIỆU ĐÁNG NGỜ:
Dòng chất thải "${record.wasteName}" thuộc xe "${record.plateNumber || 'không rõ'}" đang có khối lượng đáng ngờ: "${record.weight} kg" (Lý do: ${record.suspectReason}).
Hãy nhìn vào ảnh chứng từ và đối chiếu trực tiếp vào ô số cân / chữ viết tay / khối lượng của dòng chất thải này.
LƯU Ý ĐẶC BIỆT:
1. Một chuyến xe chở tối đa 8–15 tấn (15.000 kg). Nếu số viết tay có nét gạch bỏ / tô đè một chữ số ở giữa (VD "25[gạch]65" -> 2565 kg), hãy bỏ qua chữ số bị gạch bỏ, tuyệt đối không dịch vết gạch bỏ thành số 8 hay 9.
2. Nếu chứng từ ghi đơn vị là m3, m³, khối hoặc mét khối (VD xe hút nước bể phốt 5 m³), hãy tự động quy đổi 1 m³ = 1000 kg (5 m³ -> 5000 kg) và ghi chú rõ đơn vị gốc vào 'note'.
Trả về JSON kết quả xác minh:
{
  "verified_weight_kg": 12345,
  "verified_plate": "Biển số xe xác nhận lại",
  "note": "Giải thích ngắn gọn tại sao xác nhận con số này (kèm đơn vị gốc nếu có quy đổi m3)"
}`;

  const verifyPayload = {
    contents: [
      {
        parts: [
          { text: verifyPrompt },
          {
            inlineData: {
              mimeType: 'image/jpeg',
              data: imageBase64,
            },
          },
        ],
      },
    ],
    generationConfig: {
      temperature: 0.1,
      responseMimeType: 'application/json',
    },
  };

  try {
    // Ưu tiên gọi model cao cấp hơn gemini-1.5-pro nếu có
    const rawRes = await callGeminiApi(verifyPayload, 'gemini-1.5-pro');
    const parsed = parseGeminiResponse(rawRes);
    const entry0 = parsed.entries?.[0] || {};
    const verifiedKg = parsed.verified_weight_kg || entry0.verified_weight_kg || entry0.weight_kg || parsed.weight_kg || 0;
    const verifiedPlate = parsed.verified_plate || entry0.verified_plate || entry0.plate_number || '';
    const verifiedNote = parsed.note || entry0.note || '';
    const numVerified = normalizeWeight(verifiedKg);

    if (numVerified > 0 && numVerified <= MAX_TRUCK_WEIGHT_KG) {
      console.log(`  ✅ [Second-Pass Check] Xác minh thành công! Con số chính xác: ${numVerified} kg (Ghi chú: ${verifiedNote || 'Đã đối chiếu'}).`);

      // Tái phân loại với khối lượng đã xác minh
      const reclassified = classifyWeight(
        numVerified,
        record.wasteName,
        verifiedPlate || record.plateNumber,
        config.COMPANY_TANKERS,
        config.WASTE_KEYWORDS
      );

      record.weight = reclassified.weight;
      if (verifiedPlate) record.plateNumber = normalizePlate(verifiedPlate.trim());
      const stillLowWeightLiquid = !reclassified.isSolidWaste
        && numVerified <= 35
        && !reclassified.isVolumeConverted
        && !/(?:m3|m³|khối|mét\s*khối)/i.test(verifiedNote || '');
      if (stillLowWeightLiquid) {
        // Không được bỏ qua ngưỡng nghi ngờ <= 35 kg chưa xác nhận đối với chất thải lỏng
        record.suspect = true;
        record.needsConfirmation = true;
        record.verified = false;
      } else {
        record.suspect = false;
        record.suspectReason = '';
        record.verified = true;
        record.highlightYellow = true;
        record.verificationNote = verifiedNote || 'Đã xác minh lần 2';
        // Verify thành công và hết nghi vấn -> tắt needsConfirmation
        record.needsConfirmation = false;
        record.confirmationReason = '';
      }
    } else {
      console.warn(`  ⚠️ Con số xác minh lần 2 không hợp lệ (${numVerified} kg), giữ nguyên đánh dấu suspect.`);
    }
  } catch (err) {
    if (err.isQuotaExhausted) throw err;
    console.warn('  ⚠️ Xác minh lần 2 gặp lỗi:', err.message);
  }

  return record;
}

/**
 * Chuyển đổi định dạng ngày bất kỳ (YYYY-MM-DD hoặc DD/MM/YYYY) sang chuẩn ISO YYYY-MM-DD
 * @param {string} dateStr
 * @returns {string|null}
 */
export function formatDateToISO(dateStr) {
  if (!dateStr || typeof dateStr !== 'string') return null;
  const s = dateStr.trim();
  const isoMatch = s.match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})/);
  if (isoMatch) {
    return `${isoMatch[1]}-${String(isoMatch[2]).padStart(2, '0')}-${String(isoMatch[3]).padStart(2, '0')}`;
  }
  const dmyMatch = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
  if (dmyMatch) {
    return `${dmyMatch[3]}-${String(dmyMatch[2]).padStart(2, '0')}-${String(dmyMatch[1]).padStart(2, '0')}`;
  }
  const dmyShortMatch = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2})/);
  if (dmyShortMatch) {
    return `20${dmyShortMatch[3]}-${String(dmyShortMatch[2]).padStart(2, '0')}-${String(dmyShortMatch[1]).padStart(2, '0')}`;
  }
  return null;
}

/**
 * Xác định ngày chuyến hàng thực tế:
 * - Ưu tiên doc_date trên phiếu cân / chứng từ trước quote / tin nhắn.
 * - So sánh theo ngày lịch YYYY-MM-DD tại Asia/Ho_Chi_Minh. Không cộng 24 giờ vào timestamp.
 * - Ngày chuyến tối đa được chấp nhận là ngày gửi cộng đúng 1 ngày lịch.
 * - Ngày phiếu hợp lệ và sớm hơn ngày gửi vẫn là ngày chuyến (gửi bù).
 * - Bác các ngày không tồn tại trong lịch (31/02, 31/04, 31/11, 29/02 năm thường). Chấp nhận 29/02 năm nhuận.
 * - Ngày bị bác thì dùng ngày gửi và đánh dấu needsReview: true.
 * @param {object} message - Tin nhắn WhatsApp ({ date, time, text, quotedText })
 * @param {object} [entry={}] - Dữ liệu trích xuất từ Gemini ({ doc_date, ... })
 * @returns {{ date: string, isLateSubmission: boolean, lateOriginalDate: string|null, needsReview: boolean, rejectedDate?: string|null }}
 */
export function resolveTripDate(message, entry = {}) {
  const msgDeliveryDate = message.date; // Ngày gửi tin nhắn (VD: "2026-11-07" hoặc "07/11/2026")
  const deliveryISO = normalizeDateToISO(msgDeliveryDate) || formatDateToISO(msgDeliveryDate);

  let sendYear = new Date().getFullYear();
  let sendMonth = 1;
  let sendDay = 1;

  if (deliveryISO) {
    const parts = deliveryISO.split('-').map(Number);
    sendYear = parts[0];
    sendMonth = parts[1];
    sendDay = parts[2];
  }

  // Ngày gửi cộng đúng 1 ngày lịch tại múi giờ Asia/Ho_Chi_Minh:
  // Dùng UTC day arithmetic để không bị ảnh hưởng bởi giờ/phút hoặc phép cộng 24h ms
  const sendDateObj = new Date(Date.UTC(sendYear, sendMonth - 1, sendDay));
  const maxAllowedDateObj = new Date(Date.UTC(sendYear, sendMonth - 1, sendDay + 1));
  const maxAllowedISO = maxAllowedDateObj.toISOString().slice(0, 10);

  const fallbackYear = sendYear;

  // Helper để trích xuất { year, month, day } từ chuỗi
  const parseCandidate = (rawStr) => {
    if (!rawStr) return null;
    const s = String(rawStr).trim();
    // YYYY-MM-DD
    const isoMatch = s.match(/\b(20\d{2})[\/\-](\d{1,2})[\/\-](\d{1,2})\b/);
    if (isoMatch) {
      return { year: parseInt(isoMatch[1], 10), month: parseInt(isoMatch[2], 10), day: parseInt(isoMatch[3], 10) };
    }
    // DD/MM/YYYY
    const dmyMatch = s.match(/\b([0-3]?\d)[\/\-]([0-1]?\d)[\/\-](20\d{2}|\d{2})\b/);
    if (dmyMatch) {
      let y = parseInt(dmyMatch[3], 10);
      if (y < 100) y += 2000;
      return { year: y, month: parseInt(dmyMatch[2], 10), day: parseInt(dmyMatch[1], 10) };
    }
    // DD/MM
    const dmMatch = s.match(/(?:^|[^\d])([0-3]?\d)[\/\-]([0-1]?\d)(?:[^\d]|$)/);
    if (dmMatch) {
      return { year: fallbackYear, month: parseInt(dmMatch[2], 10), day: parseInt(dmMatch[1], 10) };
    }
    return null;
  };

  // 1. ƯU TIÊN 1: Ngày trên phiếu cân / chứng từ (doc_date)
  if (entry && entry.doc_date) {
    const cand = parseCandidate(entry.doc_date);
    if (cand && isValidCalendarDate(cand.year, cand.month, cand.day)) {
      const candISO = `${cand.year}-${String(cand.month).padStart(2, '0')}-${String(cand.day).padStart(2, '0')}`;
      if (candISO <= maxAllowedISO) {
        const isLate = deliveryISO ? candISO < deliveryISO : false;
        return {
          date: candISO,
          isLateSubmission: isLate,
          lateOriginalDate: isLate ? candISO : null,
          needsReview: false,
        };
      }
    }
    // Nếu doc_date không hợp lệ (31/02, 29/02 năm thường hoặc vượt quá ngày gửi + 1 ngày):
    // Bác bỏ, dùng ngày gửi và đánh dấu cần xem (needsReview: true)
    return {
      date: deliveryISO || msgDeliveryDate,
      isLateSubmission: false,
      lateOriginalDate: null,
      needsReview: true,
      rejectedDate: entry.doc_date,
    };
  }

  // 2. ƯU TIÊN 2: Ngày được ghi trong tin nhắn hoặc quote reply
  const combinedText = `${message.quotedText || ''} ${message.text || ''}`.trim();
  if (combinedText) {
    const cand = parseCandidate(combinedText);
    if (cand && isValidCalendarDate(cand.year, cand.month, cand.day)) {
      const candISO = `${cand.year}-${String(cand.month).padStart(2, '0')}-${String(cand.day).padStart(2, '0')}`;
      if (candISO <= maxAllowedISO) {
        const isLate = deliveryISO ? candISO < deliveryISO : false;
        return {
          date: candISO,
          isLateSubmission: isLate,
          lateOriginalDate: isLate ? candISO : null,
          needsReview: false,
        };
      }
    }
  }

  // 3. Mặc định là ngày gửi tin nhắn
  return {
    date: deliveryISO || msgDeliveryDate,
    isLateSubmission: false,
    lateOriginalDate: null,
    needsReview: false,
  };
}

const KNOWN_SOURCE_MAP = [
  [/sevt/i, 'Samsung SEVT'],
  [/cayi/i, 'Công ty TNHH Cayi'],
  [/rftech/i, 'Công ty TNHH RFTech'],
  [/jang\s*won|\bjw\b/i, 'Công ty TNHH Jang Won Tech Vina'],
  [/hongxiang/i, 'CÔNG TY TNHH HONGXIANG PRECISION MOULD'],
  [/minh\s*bắc|minh\s*bac/i, 'Công ty TNHH Điện tử Minh Bắc'],
  [/in\s*minh\s*(?:đức|duc)|minh\s*(?:đức|duc)/i, 'Công ty In Minh Đức'],
  [/da\s*all/i, 'CÔNG TY TNHH DA ALL VINA'],
  [/chiến\s*thắng|chien\s*thang/i, 'Công ty Chiến Thắng'],
];

/**
 * Suy luận tên công ty nguồn thải từ dòng tin nhắn ngữ cảnh khi trên phiếu để trống mục Bên giao.
 * @param {string} rawText
 * @returns {string}
 */
export function extractSourceFromContextText(rawText) {
  const text = String(rawText || '').trim();
  if (!text) return '';

  for (const [re, canonical] of KNOWN_SOURCE_MAP) {
    if (re.test(text)) return canonical;
  }

  // Fallback tổng quát: "phiếu <Tên công ty> có ..." hoặc "cty <Tên công ty>..."
  const m = text.match(/(?:phiếu|biên\s*bản|của|cty|công\s*ty|bên\s*giao)\s+([^\d,.:\n]{2,40}?)(?=\s+(?:có|chở|hút|về|ngày|\d|tank|tanh|tấn|kg|m3|khối|chuyến)|[,.]|$)/i);
  if (m) {
    const candidate = m[1].trim();
    if (candidate && !/sao\s*sáng|sao\s*sang|nước\s*thải|chất\s*thải|bùn|mực\s*in/i.test(candidate)) {
      return candidate.replace(/(?:^|\s)(\p{L})/gu, (m, ch) => m.slice(0, -ch.length) + ch.toUpperCase());
    }
  }
  return '';
}

/**
 * Xử lý hoàn chỉnh 1 tin nhắn (ảnh hoặc text) kết hợp Row-Count & Sanity Verification
 * @param {object} message - Đối tượng tin nhắn từ scraper
 * @returns {Promise<{ records: Array, visualRowCount: number, isWasteDocument: boolean, hasSuspect: boolean }>}
 */
export async function processMessage(message, options = {}) {
  let extractResult = { entries: [], visualRowCount: 0, isWasteDocument: false };
  const db = options.db || null;
  const corrections = db ? getRelevantOcrCorrections(db, { sender: message.sender || '', limit: 2 }) : [];

  // 1. Đọc ảnh (kèm ảnh mẫu kinh nghiệm nếu có)
  if (message.hasImage && message.imageBase64) {
    extractResult = await extractDataFromImage(message.imageBase64, message.text || '', { corrections });
  }
  // 2. Không có ảnh -> đọc text
  else if (message.text && message.text.trim().length >= (config.MIN_TEXT_LENGTH || 5)) {
    extractResult = await extractDataFromText(message.text);
  }

  // Chốt chặn Mục 4: is_waste_document === false thì bỏ toàn bộ entries, không ghi Excel
  if (extractResult.isWasteDocument === false) {
    return {
      records: [],
      visualRowCount: extractResult.visualRowCount || 0,
      isWasteDocument: false,
      hasSuspect: false,
    };
  }

  const rawEntries = extractResult.entries || [];
  if (rawEntries.length === 0) {
    return {
      records: [],
      visualRowCount: extractResult.visualRowCount,
      isWasteDocument: extractResult.isWasteDocument,
      hasSuspect: false,
    };
  }

  // 3. Phân loại nghiệp vụ & Thẩm định tính hợp lý (Sanity Check)
  const records = [];

  for (const entry of rawEntries) {
    const rawWeight = entry.weight_kg;
    const rawWasteName = entry.waste_name || '';
    const rawPlate = entry.plate_number || '';
    const plateNumber = normalizePlate(rawPlate, message.text || '');
    let source = (entry.source || '').trim();
    const docType = entry.doc_type || (message.hasImage ? 'Phiếu cân/Biên bản' : 'Tin nhắn');

    // BẢO VỆ CHỐNG NHẦM BÊN NHẬN (SAO SÁNG BẮC NINH) THÀNH CHỦ NGUỒN THẢI
    if (!source || /sao\s*sáng|sao\s*sang/i.test(source)) {
      const textToScan = `${message.text || ''} ${entry.doc_note || ''} ${entry.unit_note || ''}`;
      source = extractSourceFromContextText(textToScan);
    }

    if (!message.hasImage && (rawWeight == null || normalizeWeight(rawWeight) <= 0)) {
      continue;
    }

    const { wasteName: cleanedRawWasteName, wasteCode } = extractWasteCodeAndCleanName(
      rawWasteName,
      entry.waste_code || entry.ctnh_code || ''
    );

    const classification = classifyWeight(
      rawWeight,
      cleanedRawWasteName,
      plateNumber,
      config.COMPANY_TANKERS,
      config.WASTE_KEYWORDS,
      entry.unit_note || entry.doc_note || ''
    );

    const tripDateInfo = resolveTripDate(message, entry);
    if (tripDateInfo.isLateSubmission) {
      console.log(`  📌 [Phát hiện GỬI BÙ] Tin gửi lúc ${message.date} ${message.time}, nhưng chuyến hàng thuộc ngày: ${tripDateInfo.date}!`);
    }

    // Nếu có đơn vị quy đổi thể tích (m3 -> kg), bổ sung ghi chú vào record.text
    let recordText = message.text || '';
    const unitNote = classification.unitNote || entry.unit_note || '';
    if (unitNote && !recordText.includes(unitNote)) {
      recordText = recordText ? `${recordText} (${unitNote})` : unitNote;
    }

    let record = {
      msgId: message.msgId,
      date: tripDateInfo.date,
      time: message.time,
      sender: message.sender,
      text: recordText,
      wasteName: classification.wasteType,
      wasteCode,
      source: source.trim(),
      weight: classification.weight,
      rawWeight: classification.weight,
      proposedWeight: classification.proposedWeight || classification.weight,
      plateNumber: plateNumber.trim(),
      docType: docType.trim(),
      unitNote,
      isCompanyTanker: classification.isCompanyTanker,
      isSolidWaste: classification.isSolidWaste,
      isLateSubmission: tripDateInfo.isLateSubmission,
      needsConfirmation: classification.needsConfirmation || false,
      proposedUnitNote: classification.proposedUnitNote || '',
      confirmationReason: classification.confirmationReason || '',
      suspect: tripDateInfo.needsReview ? true : false,
      suspectReason: tripDateInfo.needsReview ? `Ngày chứng từ không hợp lệ: ${tripDateInfo.rejectedDate}` : '',
      verified: false,
    };

    // CHỐT CHẶN 3: KIỂM SOÁT "ĐÚNG SỐ LIỆU" (SANITY CHECK)
    const sanity = validateRecordSanity(record);
    if (sanity.isSuspect) {
      record.suspect = true;
      record.suspectReason = sanity.reason;
      record.needsConfirmation = true;
      if (!record.confirmationReason) {
        record.confirmationReason = sanity.reason;
      }

      // Kích hoạt Xác minh lần 2 nếu có ảnh chứng từ
      if (message.hasImage && message.imageBase64) {
        record = await verifySuspectRecord(record, message.imageBase64);
      }
    }

    records.push(record);
  }

  // Kiểm soát tổng tải trọng theo từng xe trên phiếu nhiều dòng
  applyMultiRowTruckWeightCheck(records);

  // CHỐT CHẶN ĐỐI CHIẾU CHÉO 2 MÔ HÌNH (Dual-OCR) & KIỂM TRA MẪU TỪNG NHẦM
  if (message.hasImage && message.imageBase64 && records.length > 0 && (options.enableDualOcr || options.dualOcrFn || options.db)) {
    await crossVerifyRecordsWithSecondOcr(records, message, {
      db,
      corrections,
      enableDualOcr: Boolean(options.enableDualOcr || options.dualOcrFn),
      dualOcrFn: options.dualOcrFn || null,
      cfg: options.config || config,
    });
  }

  // hasSuspect của message chỉ true khi sau verify vẫn còn record.suspect
  const hasSuspect = records.some((r) => r.suspect);

  return {
    records,
    visualRowCount: extractResult.visualRowCount,
    isWasteDocument: extractResult.isWasteDocument,
    hasSuspect,
  };
}

/**
 * Kiểm soát tổng tải trọng theo từng xe trên phiếu nhiều dòng.
 * Không cộng gộp các xe khác biển số, và không cộng gộp nhiều chuyến lặp cùng loại chất thải trên 1 biển số.
 * @param {Array<object>} records
 */
export function applyMultiRowTruckWeightCheck(records) {
  if (!Array.isArray(records) || records.length <= 1) return records;

  const byPlate = new Map();
  for (const r of records) {
    const plateKey = normalizePlate(r.plateNumber || '').replace(/[^A-Z0-9]/gi, '') || '__NO_PLATE__';
    if (!byPlate.has(plateKey)) byPlate.set(plateKey, []);
    byPlate.get(plateKey).push(r);
  }

  for (const [plateKey, group] of byPlate.entries()) {
    if (group.length <= 1) continue;
    const distinctWastes = new Set(group.map((r) => String(r.wasteName || '').trim().toLowerCase()));
    if (plateKey !== '__NO_PLATE__' && distinctWastes.size <= 1) continue;

    const totalTripWeight = group.reduce((sum, r) => sum + normalizeWeight(r.weight), 0);
    if (totalTripWeight > MAX_TRUCK_WEIGHT_KG) {
      let heaviest = group[0];
      for (const r of group) {
        if (normalizeWeight(r.weight) > normalizeWeight(heaviest.weight)) {
          heaviest = r;
        }
      }
      if (heaviest && !heaviest.needsConfirmation) {
        heaviest.suspect = true;
        heaviest.needsConfirmation = true;
        heaviest.suspectReason = `Tổng khối lượng toàn phiếu (${totalTripWeight.toLocaleString('vi-VN')} kg) vượt quá tải trọng tối đa ${MAX_TRUCK_WEIGHT_KG.toLocaleString('vi-VN')} kg/chuyến`;
        heaviest.confirmationReason = heaviest.suspectReason;
      }
    }
  }
  return records;
}

const SECOND_OCR_ENDPOINTS = {
  groq: {
    url: 'https://api.groq.com/openai/v1/chat/completions',
    defaultModel: 'meta-llama/llama-4-scout-17b-16e-instruct',
  },
  openrouter: {
    url: 'https://openrouter.ai/api/v1/chat/completions',
    defaultModel: 'openrouter/free',
  },
  mistral: {
    url: 'https://api.mistral.ai/v1/chat/completions',
    defaultModel: 'pixtral-12b-2409',
  },
  openai: {
    url: 'https://api.openai.com/v1/chat/completions',
    defaultModel: 'gpt-4.1-mini',
  },
};

/**
 * Gọi mô hình Vision thứ 2 (Groq/OpenRouter/OpenAI free/paid hoặc Gemini Pro cross-check) để đọc độc lập khối lượng
 * @param {object} params
 * @returns {Promise<{ entries: Array, provider: string, model: string }|null>}
 */
export async function callSecondOcrModel({
  imageBase64,
  contextText = '',
  corrections = [],
  cfg = config,
} = {}) {
  if (!imageBase64) return null;

  const provider = String(cfg.SECOND_OCR_PROVIDER || 'gemini_cross').toLowerCase();
  if (provider === 'none' || provider === 'off') return null;

  const fewShot = buildCorrectionFewShotParts(corrections);
  const crossPrompt = [
    'ĐỌC ĐỘC LẬP SỐ KHỐI LƯỢNG & BIỂN SỐ XE TRÊN CHỨNG TỪ CHẤT THẢI.',
    'Nếu biên bản có NHIỀU dòng chất thải có ghi số lượng, BẮT BUỘC liệt kê ĐẦY ĐỦ TẤT CẢ các dòng từ trên xuống dưới (kể cả khi cột biển số ở các dòng sau để trống — vẫn giữ nguyên biển số chung của phiếu). TUYỆT ĐỐI KHÔNG chỉ đọc mỗi dòng đầu tiên.',
    'Soi thật kỹ các chữ số viết tay (đặc biệt phân biệt số 0 viết hẹp với số 1 hoặc 6, ví dụ 4000 vs 4100; số 2 với số 7, ví dụ 226 vs 726).',
    'Nếu ghi đơn vị m3 / m³ / khối thì quy đổi 1 m³ = 1000 kg.',
    fewShot.textNotes || '',
    contextText ? `Tin nhắn đi kèm: "${contextText.trim()}"` : '',
    'Chỉ trả về JSON: {"entries":[{"waste_name":"...","weight_kg":4000,"plate_number":"99C-12436","unit_note":""}]}',
  ].filter(Boolean).join('\n');

  // 1. Nhánh API ngoài tương thích OpenAI (Groq / OpenRouter / OpenAI) khi có key
  const endpointInfo = SECOND_OCR_ENDPOINTS[provider];
  if (endpointInfo && cfg.SECOND_OCR_API_KEY) {
    const model = cfg.SECOND_OCR_MODEL || endpointInfo.defaultModel;
    try {
      const contentParts = [
        { type: 'text', text: crossPrompt },
        {
          type: 'image_url',
          image_url: { url: `data:image/jpeg;base64,${imageBase64}` },
        },
      ];
      const res = await fetch(endpointInfo.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cfg.SECOND_OCR_API_KEY}`,
        },
        body: JSON.stringify({
          model,
          temperature: 0.1,
          messages: [{ role: 'user', content: contentParts }],
        }),
        signal: AbortSignal.timeout(30000),
      });
      if (!res.ok) {
        const errTxt = await res.text().catch(() => '');
        console.warn(`⚠️ [Dual-OCR:${provider}] HTTP ${res.status}: ${errTxt.slice(0, 150)}`);
      } else {
        const data = await res.json();
        const rawText = data.choices?.[0]?.message?.content || '';
        const parsed = parseGeminiResponse(rawText);
        const entries = Array.isArray(parsed.entries) ? parsed.entries : [];
        if (entries.length > 0) return { entries, provider, model };
      }
    } catch (err) {
      console.warn(`⚠️ [Dual-OCR:${provider}] Lỗi gọi mô hình 2:`, err.message);
    }
  }

  // 2. Fallback tự động sang đối chiếu chéo Gemini Pro nếu provider ngoài lỗi hoặc không có key ngoài (và có GOOGLE_API_KEY)
  if (cfg.GOOGLE_API_KEY || (cfg.GOOGLE_API_KEYS && cfg.GOOGLE_API_KEYS.length > 0)) {
    const crossModel = provider === 'gemini_cross' && cfg.SECOND_OCR_MODEL ? cfg.SECOND_OCR_MODEL : 'gemini-2.5-pro';
    try {
      const parts = [
        { text: crossPrompt },
        ...fewShot.parts,
        { inlineData: { mimeType: 'image/jpeg', data: imageBase64 } },
      ];
      const rawText = await callGeminiApi({
        contents: [{ parts }],
        generationConfig: { temperature: 0.1, responseMimeType: 'application/json' },
      }, crossModel);
      const parsed = parseGeminiResponse(rawText);
      const entries = Array.isArray(parsed.entries) ? parsed.entries : [];
      return entries.length > 0 ? { entries, provider: 'gemini_cross', model: crossModel } : null;
    } catch (err) {
      if (err?.isQuotaExhausted) throw err;
      console.warn(`⚠️ [Dual-OCR:gemini_cross] Bỏ qua đối chiếu do lỗi:`, err.message);
      return null;
    }
  }

  return null;
}

function normalizeWasteNameForMatch(name) {
  return String(name || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function wasteNameSimilarity(a, b) {
  const na = normalizeWasteNameForMatch(a);
  const nb = normalizeWasteNameForMatch(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  if (na.includes(nb) || nb.includes(na)) return 0.9;
  const tokA = new Set(na.split(' ').filter((t) => t.length >= 2));
  const tokB = new Set(nb.split(' ').filter((t) => t.length >= 2));
  if (tokA.size === 0 || tokB.size === 0) return 0;
  let inter = 0;
  for (const t of tokA) {
    if (tokB.has(t)) inter++;
  }
  return inter / Math.max(tokA.size, tokB.size);
}

/**
 * Ghép cặp đúng dòng chất thải giữa AI1 và AI2 (tránh lỗi phiếu nhiều dòng cùng biển số xe
 * bị luôn ghép nhầm vào dòng đầu tiên m2Entries[0]).
 */
export function matchSecondOcrEntry(record, recordIndex, totalRecords, m2Entries, usedM2Indices, contextText = '') {
  if (!Array.isArray(m2Entries) || m2Entries.length === 0) return null;

  const rPlateDigits = normalizePlate(record.plateNumber || '').replace(/[^0-9]/g, '');
  const plateMatches = (e) => {
    if (!rPlateDigits) return true;
    const p = normalizePlate(e.plate_number || '', contextText).replace(/[^0-9]/g, '');
    if (!p) return true; // Phiếu nhiều dòng thường chỉ ghi biển số ở dòng 1
    return p === rPlateDigits || p.includes(rPlateDigits) || rPlateDigits.includes(p);
  };

  // Phiếu 1 dòng: giữ nguyên tương thích ngược với các test/caller cũ
  if (totalRecords === 1) {
    if (rPlateDigits && m2Entries.length > 1) {
      const byPlate = m2Entries.find((e) => {
        const p = normalizePlate(e.plate_number || '', contextText).replace(/[^0-9]/g, '');
        return p && (p === rPlateDigits || p.includes(rPlateDigits) || rPlateDigits.includes(p));
      });
      if (byPlate) return byPlate;
    }
    return m2Entries[0];
  }

  // Ưu tiên 1: Khớp theo độ tương đồng tên chất thải trong các dòng AI2 chưa dùng (ưu tiên gần vị trí recordIndex khi bằng điểm)
  let bestIdx = -1;
  let bestScore = 0;
  let bestDist = Infinity;
  for (let j = 0; j < m2Entries.length; j++) {
    if (usedM2Indices.has(j)) continue;
    const e = m2Entries[j];
    const sim = wasteNameSimilarity(record.wasteName, e.waste_name || '');
    if (sim < 0.5) continue;
    const bonus = plateMatches(e) ? 0.05 : -0.2;
    const score = sim + bonus;
    const dist = Math.abs(j - recordIndex);
    if (score > bestScore || (score === bestScore && dist < bestDist)) {
      bestScore = score;
      bestIdx = j;
      bestDist = dist;
    }
  }
  if (bestIdx !== -1) {
    usedM2Indices.add(bestIdx);
    return m2Entries[bestIdx];
  }

  // Ưu tiên 2: Nếu AI2 trả về đủ số dòng và thiếu waste_name ở ít nhất 1 bên -> ghép theo đúng vị trí
  if (m2Entries.length === totalRecords && !usedM2Indices.has(recordIndex)) {
    const cand = m2Entries[recordIndex];
    const hasBothNames = Boolean(
      normalizeWasteNameForMatch(record.wasteName) && normalizeWasteNameForMatch(cand?.waste_name)
    );
    if (cand && plateMatches(cand) && !hasBothNames) {
      usedM2Indices.add(recordIndex);
      return cand;
    }
  }

  // Ưu tiên 3: Nếu AI2 chỉ trả về 1 dòng cho phiếu nhiều dòng -> KHÔNG ép so dòng 1 với các dòng 2..N
  if (m2Entries.length === 1 && !usedM2Indices.has(0) && recordIndex === 0) {
    const cand = m2Entries[0];
    if (!normalizeWasteNameForMatch(cand?.waste_name) && plateMatches(cand)) {
      usedM2Indices.add(0);
      return cand;
    }
  }

  return null;
}

/**
 * Đối chiếu chéo kết quả Model 1 với Model 2 và kho kinh nghiệm lỗi đã sửa.
 * - Khớp số cân -> giữ nguyên tự động ghi Excel.
 * - Lệch số cân -> gắn cờ needsConfirmation để hỏi lại người dùng trên Telegram.
 * @param {Array<object>} records
 * @param {object} message
 * @param {object} [options]
 */
export async function crossVerifyRecordsWithSecondOcr(records, message, {
  db = null,
  corrections = [],
  enableDualOcr = false,
  dualOcrFn = null,
  cfg = config,
} = {}) {
  if (!Array.isArray(records) || records.length === 0) return records;

  let secondRes = null;
  if (enableDualOcr || dualOcrFn) {
    secondRes = dualOcrFn
      ? await dualOcrFn(message, records, corrections)
      : await callSecondOcrModel({
          imageBase64: message.imageBase64,
          contextText: message.text || '',
          corrections,
          cfg,
        });
  }

  const m2Entries = Array.isArray(secondRes?.entries) ? secondRes.entries : [];
  const modelLabel = secondRes?.model || secondRes?.provider || 'AI2';
  const usedM2Indices = new Set();

  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    if (r.needsConfirmation) continue;

    const w1 = normalizeWeight(r.weight);
    if (w1 <= 0) continue;

    if (m2Entries.length > 0) {
      const m2 = matchSecondOcrEntry(r, i, records.length, m2Entries, usedM2Indices, message.text || '');

      if (m2) {
        const m2Class = classifyWeight(
          m2.weight_kg,
          m2.waste_name || r.wasteName,
          r.plateNumber,
          cfg.COMPANY_TANKERS,
          cfg.WASTE_KEYWORDS,
          m2.unit_note || ''
        );
        const w2 = normalizeWeight(m2Class.weight);

        if (w2 > 0 && w1 !== w2) {
          r.suspect = true;
          r.needsConfirmation = true;
          r.rawWeight = w1;
          r.proposedWeight = w2;
          r.proposedUnitNote = `AI2 (${modelLabel}) đọc: ${w2.toLocaleString('vi-VN')} kg`;
          r.confirmationReason = `Hai mô hình AI đọc lệch nhau: AI1 đọc ${w1.toLocaleString('vi-VN')} kg | AI2 (${modelLabel}) đọc ${w2.toLocaleString('vi-VN')} kg`;
          r.suspectReason = r.confirmationReason;
          console.warn(`  ⚠️ [Dual-OCR Lệch số] ${r.plateNumber || 'Không biển'}: AI1=${w1} kg vs AI2=${w2} kg -> Chuyển hỏi Telegram!`);
          continue;
        }
      }
    } else if (db) {
      // Nếu không có mô hình 2 khả dụng -> kiểm tra xem số này có trùng mẫu từng bị sửa nhầm trước đây không
      const confusion = findOcrConfusionMatch(db, { sender: message.sender || '', weight: w1 });
      if (confusion) {
        const suggested = normalizeWeight(confusion.corrected_weight);
        if (suggested > 0 && suggested !== w1) {
          r.suspect = true;
          r.needsConfirmation = true;
          r.rawWeight = w1;
          r.proposedWeight = suggested;
          r.proposedUnitNote = `Kinh nghiệm từng sửa (${confusion.ai_wrong_weight} → ${confusion.corrected_weight})`;
          r.confirmationReason = `Trùng mẫu số AI từng đọc nhầm trước đây (${w1.toLocaleString('vi-VN')} kg → thực tế ${suggested.toLocaleString('vi-VN')} kg)`;
          r.suspectReason = r.confirmationReason;
          console.warn(`  ⚠️ [Kinh nghiệm OCR] Số ${w1} kg trùng mẫu từng sửa thành ${suggested} kg -> Chuyển hỏi Telegram!`);
        }
      }
    }
  }

  return records;
}
export function initGemini() {
  return { processMessage };
}

export default {
  initGemini,
  callGeminiApi,
  extractDataFromImage,
  extractDataFromText,
  verifySuspectRecord,
  processMessage,
  applyMultiRowTruckWeightCheck,
  buildCorrectionFewShotParts,
  callSecondOcrModel,
  matchSecondOcrEntry,
  crossVerifyRecordsWithSecondOcr,
  extractSourceFromContextText,
  parseGeminiResponse,
  QuotaExhaustedError,
};
