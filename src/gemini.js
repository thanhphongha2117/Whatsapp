import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { buildSystemPrompt, EXTRACTION_RESPONSE_SCHEMA } from './prompts.js';

const GEMINI_SYSTEM = buildSystemPrompt();
let currentKeyIdx = 0;
let lastApiCallTime = 0;

async function enforceRateLimitDelay() {
  const now = Date.now();
  const elapsed = now - lastApiCallTime;
  const minDelay = 1500;
  if (lastApiCallTime > 0 && elapsed < minDelay) {
    await new Promise((r) => setTimeout(r, minDelay - elapsed));
  }
  lastApiCallTime = Date.now();
}

function getValidApiKeys() {
  const rawKeys = config.googleApiKeys || [];
  const valid = rawKeys.filter((k) => k && typeof k === 'string' && k.length > 20);
  if (valid.length === 0) throw new Error('Không tìm thấy API key hợp lệ trong file cấu hình.');
  return valid;
}

function parseJsonSafe(text) {
  if (!text) return null;
  const cleaned = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/i, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (!match) return null;
    try { return JSON.parse(match[0]); } catch { return null; }
  }
}

async function callGeminiSingleAttempt(parts, modelName, apiKey) {
  await enforceRateLimitDelay();
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${apiKey}`;

  const body = {
    systemInstruction: { parts: [{ text: GEMINI_SYSTEM }] },
    contents: [{ role: 'user', parts }],
    generationConfig: {
      maxOutputTokens: 4096,
      temperature: 0.1,
      responseMimeType: 'application/json',
      responseSchema: EXTRACTION_RESPONSE_SCHEMA,
    },
  };

  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60000),
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => 'Không thể đọc nội dung lỗi từ Google');
    throw new Error(`HTTP ${resp.status} - ${errText}`);
  }

  const data = await resp.json();
  const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  if (!text) throw new Error(`Empty response (${modelName})`);
  return text;
}

async function callGeminiWithResilience(parts, label) {
  const keys = getValidApiKeys();
  const candidateModels = ['gemini-3.1-flash-lite', 'gemini-3.5-flash', 'gemini-3.8-flash'];
  let lastErr = null;

  for (const modelName of candidateModels) {
    for (let i = 0; i < keys.length; i++) {
      const key = keys[currentKeyIdx % keys.length];
      currentKeyIdx = (currentKeyIdx + 1) % keys.length;
      
      try {
        const rawText = await callGeminiSingleAttempt(parts, modelName, key);
        const parsed = parseJsonSafe(rawText);
        if (parsed) return parsed;
        throw new Error('Lỗi parse JSON đầu ra');
      } catch (err) {
        lastErr = err;
        console.warn(`\n[API ERROR] Label: ${label} | Model: ${modelName} | Key: ...${key.slice(-6)}\n-> Chi tiết: ${err.message}\n`);
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
  }

  throw lastErr || new Error(`[Gemini] ${label}: Không gọi được mô hình nào sau khi xoay vòng.`);
}

export async function extractWithGemini(imagePath, captionText = '') {
  if (!imagePath || !fs.existsSync(imagePath)) return null;
  const ext = path.extname(imagePath).toLowerCase();
  const mediaType = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
  const imageData = fs.readFileSync(imagePath).toString('base64');

  const userPrompt =
    'Đây là ảnh chụp chứng từ giao nhận chất thải (Phiếu cân xuất HOẶC Biên bản bàn giao chất thải).\n' +
    '1. Đọc kỹ từng chữ số viết tay tiếng Việt trong bảng (cột khối lượng kg, biển số xe, ngày tháng năm, tên chất thải).\n' +
    '2. Chỉ trích xuất các dòng CÓ GHI KHỐI LƯỢNG/SỐ LƯỢNG thực tế. Bỏ qua các dòng trống.\n' +
    '3. LƯU Ý QUAN TRỌNG VỀ GẠCH XÓA: Nếu trên phiếu có chữ in sẵn hoặc chữ viết tay ĐÃ BỊ GẠCH NGANG / GẠCH BỎ (ví dụ gạch bỏ chữ "Rác sinh hoạt" để viết thêm "Bùn bể phốt"), TUYỆT ĐỐI KHÔNG đọc phần chữ đã bị gạch bỏ, chỉ lấy tên chất thải mới có hiệu lực ("Bùn bể phốt").\n' +
    '4. LƯU Ý XE BỒN CÔNG TY: Các xe 99C-04155, 99C-09755, 99C-12650, 99H-09228 là xe bồn hút nước thải/bùn của công ty Sao Sáng, luôn chở Nước thải / Bùn bể phốt, không bao giờ chở rác khô.\n' +
    '5. Trên Phiếu cân có dấu chấm ngăn cách hàng nghìn (ví dụ "6.090" là 6090 kg), hãy trả về đúng số nguyên 6090.\n' +
    (captionText ? `\nTHÔNG TIN TIN NHẮN ĐI KÈM: "${captionText}"\n` : '');

  return await callGeminiWithResilience(
    [
      { inlineData: { mimeType: mediaType, data: imageData } },
      { text: userPrompt }
    ],
    `extractImage(${path.basename(imagePath)})`
  );
}

export async function extractTextWithGemini(text) {
  if (!text || text.trim().length < 5) return null;
  const parts = [{ text: `Phân tích tin nhắn chất thải:\n"${text}"\nTrích xuất đúng JSON Schema.` }];
  return await callGeminiWithResilience(parts, 'extractText');
}
