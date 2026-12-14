import fs from 'node:fs/promises';
import path from 'node:path';

export const AI_PROVIDERS = {
  gemini: {
    id: 'gemini',
    name: 'Google Gemini（有免費額度）',
    defaultModel: 'gemini-2.5-flash',
    envKey: 'GEMINI_API_KEY',
  },
  openai: {
    id: 'openai',
    name: 'OpenAI / 相容 API（含 Ollama 本機）',
    defaultModel: 'gpt-4o-mini',
    defaultBaseUrl: 'https://api.openai.com/v1',
    envKey: 'OPENAI_API_KEY',
  },
};

export const DRAFT_STYLES = {
  teaching: '專業親切的台灣中文教學導覽口吻，自然流暢，適合老師或學員觀看影片學習',
  concise: '簡潔明快的重點摘要口吻，抓出投影片核心重點，不冗長',
  storytelling: '生動活潑的簡報說書人口吻，多用自然轉場與互動語氣',
};

/**
 * Loads key=value pairs from a local .env file if present (without external deps).
 */
export async function loadLocalEnv(rootDir = process.cwd()) {
  const envPath = path.join(rootDir, '.env');
  const vars = {};
  try {
    const raw = await fs.readFile(envPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      vars[key] = val;
    }
  } catch {
    // no .env file
  }
  return vars;
}

export async function resolveApiKey(provider, explicitKey, rootDir = process.cwd()) {
  if (explicitKey && String(explicitKey).trim()) {
    return String(explicitKey).trim();
  }
  const envName = provider === 'openai' ? 'OPENAI_API_KEY' : 'GEMINI_API_KEY';
  if (process.env[envName]) return process.env[envName].trim();
  const localEnv = await loadLocalEnv(rootDir);
  return (localEnv[envName] || '').trim();
}

function buildSlidePrompt({ slideIndex, totalSlides, previousText, style, customPrompt }) {
  const styleDesc = DRAFT_STYLES[style] || DRAFT_STYLES.teaching;
  const positionHint =
    slideIndex === 1
      ? '這是第 1 頁（封面／開場頁），請自然開場並點出主題。'
      : slideIndex === totalSlides
        ? `這是最後一頁（第 ${slideIndex} / ${totalSlides} 頁），請自然收尾並總結。`
        : `這是第 ${slideIndex} / ${totalSlides} 頁，請承接上文自然銜接本頁重點。`;

  const prevHint = previousText
    ? `\n前一頁旁白參考（避免重複，自然銜接即可）：\n「${previousText.slice(0, 180)}」\n`
    : '';

  const extra = customPrompt ? `\n使用者補充要求：${customPrompt}\n` : '';

  return `你是一位資深的台灣簡報講師與配音撰稿人。請仔細閱讀這張簡報投影片圖片，為它撰寫一段「適合 AI 語音直接朗讀」的繁體中文（台灣用語）旁白逐字稿。

要求：
1. 風格：${styleDesc}。
2. 頁次定位：${positionHint}
3. 長度控制在約 70～130 個中文字（朗讀約 15～25 秒），涵蓋投影片上最關鍵的資訊，不要逐字照唸條列符號。
4. 只輸出「可直接念出來的純旁白文字」，不要加「大家好我是...」以外的多餘標題、不要加「第X頁：」、不要加 Markdown 符號（如 **、#、-）或舞台指示（如 [微笑]）。
5. 若圖片上有長網址，請用「畫面上的網址」代稱，不要逐字念出 URL。${prevHint}${extra}`;
}

async function callGeminiVision({ imageBase64, prompt, apiKey, model }) {
  const targetModel = model || AI_PROVIDERS.gemini.defaultModel;
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    targetModel
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [
        {
          parts: [
            { text: prompt },
            {
              inline_data: {
                mime_type: 'image/png',
                data: imageBase64,
              },
            },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.6,
        maxOutputTokens: 600,
      },
    }),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.error?.message || `HTTP ${res.status}`;
    throw new Error(`Gemini API 呼叫失敗：${msg}`);
  }

  const text = data?.candidates?.[0]?.content?.parts
    ?.map((p) => p.text || '')
    .join('')
    .trim();

  if (!text) {
    throw new Error('Gemini API 未回傳文字內容');
  }
  return text;
}

async function callOpenAiCompatibleVision({ imageBase64, prompt, apiKey, model, baseUrl }) {
  const endpointBase = (baseUrl || AI_PROVIDERS.openai.defaultBaseUrl).replace(/\/+$/, '');
  const targetModel = model || AI_PROVIDERS.openai.defaultModel;
  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  const res = await fetch(`${endpointBase}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: targetModel,
      temperature: 0.6,
      max_tokens: 600,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: prompt },
            {
              type: 'image_url',
              image_url: {
                url: `data:image/png;base64,${imageBase64}`,
              },
            },
          ],
        },
      ],
    }),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.error?.message || `HTTP ${res.status}`;
    throw new Error(`OpenAI 相容 API 呼叫失敗：${msg}`);
  }

  const text = data?.choices?.[0]?.message?.content?.trim();
  if (!text) {
    throw new Error('OpenAI 相容 API 未回傳文字內容');
  }
  return text;
}

/**
 * Generates narration text for a single slide PNG image.
 */
export async function draftSlideFromImage({
  imagePath,
  slideIndex,
  totalSlides,
  previousText = '',
  provider = 'gemini',
  model,
  apiKey,
  baseUrl,
  style = 'teaching',
  customPrompt = '',
}) {
  const isLocalOllama =
    provider === 'openai' &&
    typeof baseUrl === 'string' &&
    /^https?:\/\/(localhost|127\.0\.0\.1)/i.test(baseUrl);

  if (!apiKey && !isLocalOllama) {
    const keyName = provider === 'openai' ? 'OPENAI_API_KEY' : 'GEMINI_API_KEY';
    throw new Error(`請先設定 ${keyName}（可在介面輸入，或寫入專案根目錄 .env 檔）`);
  }

  const imageBuf = await fs.readFile(imagePath);
  const imageBase64 = imageBuf.toString('base64');
  const prompt = buildSlidePrompt({
    slideIndex,
    totalSlides,
    previousText,
    style,
    customPrompt,
  });

  const rawText =
    provider === 'openai'
      ? await callOpenAiCompatibleVision({ imageBase64, prompt, apiKey, model, baseUrl })
      : await callGeminiVision({ imageBase64, prompt, apiKey, model });

  return rawText
    .replace(/^["「『]+|["」』]+$/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
}
