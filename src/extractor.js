// src/extractor.js - Gọi Claude API để XÁC MINH CHÉO khi Gemini báo nghi ngờ (tùy chọn)
import Anthropic from '@anthropic-ai/sdk';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { buildSystemPrompt } from './prompts.js';

const client = config.anthropicApiKey
  ? new Anthropic({ apiKey: config.anthropicApiKey })
  : null;
const SYSTEM = buildSystemPrompt();

async function withRetry(fn, label, max = 3) {
  let lastErr;
  for (let i = 0; i < max; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const wait = 1500 * Math.pow(2, i);
      console.warn(`[Claude] ${label} lỗi (${err.message}), thử lại sau ${wait}ms...`);
      await new Promise((r) => setTimeout(r, wait));
    }
  }
  throw lastErr;
}

function parseJson(text) {
  if (!text) return null;
  const cleaned = text
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```\s*$/i, '')
    .trim();
  const match = cleaned.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    return JSON.parse(match[0]);
  } catch {
    console.warn('[Claude] Không parse được JSON:', cleaned.slice(0, 200));
    return null;
  }
}

export async function extractFromText(text) {
  if (!client) return null;
  if (!text || text.trim().length < config.minTextLength) return null;

  const resp = await withRetry(
    () =>
      client.messages.create({
        model: config.anthropicModel,
        max_tokens: 1024,
        system: SYSTEM,
        messages: [
          {
            role: 'user',
            content: `Tin nhắn WhatsApp văn bản:\n---\n${text}\n---\n\nTrích xuất JSON theo schema. Chỉ trả về JSON.`,
          },
        ],
      }),
    'extractFromText'
  );

  const textOut = resp.content.find((b) => b.type === 'text')?.text || '';
  return parseJson(textOut);
}

export async function extractFromImage(imagePath, captionText = '') {
  if (!client) return null;
  if (!fs.existsSync(imagePath)) return null;

  const ext = path.extname(imagePath).toLowerCase();
  const mediaType =
    ext === '.png' ? 'image/png' :
    ext === '.webp' ? 'image/webp' :
    ext === '.gif' ? 'image/gif' :
    'image/jpeg';

  const imageData = fs.readFileSync(imagePath).toString('base64');

  const resp = await withRetry(
    () =>
      client.messages.create({
        model: config.anthropicModel,
        max_tokens: 4096,
        system: SYSTEM,
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'image',
                source: { type: 'base64', media_type: mediaType, data: imageData },
              },
              {
                type: 'text',
                text:
                  'Đây là ảnh chứng từ chất thải nguy hại (phiếu cân xuất HOẶC biên bản bàn giao).\n' +
                  'Nếu là BIÊN BẢN có nhiều dòng viết tay -> mỗi dòng có khối lượng phải là 1 phần tử trong "entries".' +
                  (captionText ? `\nCaption người gửi kèm theo: "${captionText}"` : '') +
                  '\nTrích xuất JSON theo schema. Chỉ trả về JSON.',
              },
            ],
          },
        ],
      }),
    'extractFromImage'
  );

  const textOut = resp.content.find((b) => b.type === 'text')?.text || '';
  return parseJson(textOut);
}
