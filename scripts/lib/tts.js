import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import ffmpegPath from 'ffmpeg-static';
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';
import { resolveApiKey } from './ai-draft.js';

const execFileAsync = promisify(execFile);

export const TAIWAN_VOICES = [
  {
    id: 'zh-TW-HsiaoChenNeural',
    name: '曉臻（台灣自然女聲，預設）',
    gender: 'Female',
    locale: 'zh-TW',
  },
  {
    id: 'zh-TW-HsiaoYuNeural',
    name: '曉雨（台灣清晰女聲）',
    gender: 'Female',
    locale: 'zh-TW',
  },
  {
    id: 'zh-CN-YunxiNeural',
    name: '雲希（自然男聲，推薦男聲）',
    gender: 'Male',
    locale: 'zh-CN',
  },
  {
    id: 'zh-CN-YunjianNeural',
    name: '雲健（沉穩男聲）',
    gender: 'Male',
    locale: 'zh-CN',
  },
  {
    id: 'zh-CN-YunyangNeural',
    name: '雲揚（專業播報男聲）',
    gender: 'Male',
    locale: 'zh-CN',
  },
  {
    id: 'zh-TW-YunJheNeural',
    name: '雲哲（台灣男聲，微軟端目前偶爾斷線）',
    gender: 'Male',
    locale: 'zh-TW',
  },
];

export const GEMINI_TTS_MODELS = [
  {
    id: 'gemini-3.8-flash-tts',
    name: 'Gemini 3.8 Flash TTS（旗艦自然音質，推薦）',
  },
  {
    id: 'gemini-3.8-flash-lite-tts',
    name: 'Gemini 3.8 Flash-Lite TTS（輕量高速）',
  },
  {
    id: 'gemini-2.5-flash-preview-tts',
    name: 'Gemini 2.5 Flash Preview TTS（備選）',
  },
];

export const GEMINI_VOICES = [
  { id: 'Kore', name: 'Kore（沉穩清晰女聲，推薦）', gender: 'Female' },
  { id: 'Zephyr', name: 'Zephyr（明亮自然女聲）', gender: 'Female' },
  { id: 'Aoede', name: 'Aoede（溫潤親切女聲）', gender: 'Female' },
  { id: 'Leda', name: 'Leda（柔和自然女聲）', gender: 'Female' },
  { id: 'Charon', name: 'Charon（穩重講師男聲）', gender: 'Male' },
  { id: 'Puck', name: 'Puck（輕快自然男聲）', gender: 'Male' },
  { id: 'Orus', name: 'Orus（沉厚專業男聲）', gender: 'Male' },
  { id: 'Fenrir', name: 'Fenrir（渾厚有神男聲）', gender: 'Male' },
];

export const DEFAULT_GEMINI_STYLE = '';

export function computeTtsHash({
  text,
  voice,
  rate,
  volume,
  pitch,
  ttsProvider = 'edge',
  ttsModel = '',
  ttsStyle = '',
}) {
  const provider = ttsProvider === 'gemini' ? 'gemini' : 'edge';
  const payload = JSON.stringify({
    provider,
    model: provider === 'gemini' ? ttsModel || GEMINI_TTS_MODELS[0].id : '',
    style: provider === 'gemini' ? (ttsStyle || '').trim() : '',
    text: (text || '').trim(),
    voice: voice || (provider === 'gemini' ? 'Kore' : 'zh-TW-HsiaoChenNeural'),
    rate: rate || '+0%',
    volume: volume || '+0%',
    pitch: pitch || '+0Hz',
  });
  return crypto.createHash('sha256').update(payload).digest('hex').slice(0, 16);
}

function normalizeRate(rate) {
  if (rate === undefined || rate === null || rate === '') return '+0%';
  const s = String(rate).trim();
  if (/^[+-]\d+%$/.test(s)) return s;
  if (/^\d+%$/.test(s)) return `+${s}`;
  const num = Number(s);
  if (!Number.isNaN(num)) {
    return `${num >= 0 ? '+' : ''}${Math.round(num)}%`;
  }
  return s;
}

function normalizeVolume(volume) {
  if (volume === undefined || volume === null || volume === '') return '+0%';
  const s = String(volume).trim();
  if (/^[+-]\d+%$/.test(s)) return s;
  if (/^\d+%$/.test(s)) return `+${s}`;
  return s;
}

function parsePercentFactor(pctStr, fallback = 1) {
  const m = /^([+-]?\d+(?:\.\d+)?)%$/.exec(String(pctStr || '').trim());
  if (!m) return fallback;
  const val = 1 + Number(m[1]) / 100;
  return Math.max(0.5, Math.min(2.0, val));
}

/**
 * Escapes characters that could break Edge TTS SSML template.
 */
function sanitizeForTts(text) {
  return String(text || '')
    .replace(/\r\n/g, '\n')
    .replace(/&/g, ' and ')
    .replace(/[<>]/g, ' ')
    .replace(/\n+/g, '，')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Synthesizes text to an MP3 file using Google Gemini TTS (3.8 Flash / 2.5 Flash)
 * and converts raw 24kHz PCM/WAV output to MP3 via bundled ffmpeg-static.
 */
async function synthesizeGeminiToFile({
  text,
  outPath,
  voice = 'Kore',
  ttsModel = GEMINI_TTS_MODELS[0].id,
  ttsStyle = DEFAULT_GEMINI_STYLE,
  apiKey = '',
  rate = '+0%',
  volume = '+0%',
  retries = 3,
}) {
  const cleanText = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!cleanText) {
    throw new Error('逐字稿內容為空，無法生成語音');
  }

  const key = await resolveApiKey('gemini', apiKey);
  if (!key) {
    throw new Error('缺少 GEMINI_API_KEY（請於專案根目錄 .env 設定或在左側輸入 API Key）');
  }

  const targetModel = ttsModel || GEMINI_TTS_MODELS[0].id;
  const targetVoice = voice || 'Kore';
  const styleText = String(ttsStyle ?? DEFAULT_GEMINI_STYLE).trim().replace(/[：:]\s*$/, '');
  const promptText = styleText ? `${styleText}：\n${cleanText}` : cleanText;

  await fs.mkdir(path.dirname(path.resolve(outPath)), { recursive: true });
  const rawTmpPath = `${outPath}.raw.tmp`;
  const mp3TmpPath = `${outPath}.tmp.mp3`;

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    targetModel
  )}:generateContent`;

  let lastError = null;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': key,
        },
        body: JSON.stringify({
          contents: [{ parts: [{ text: promptText }] }],
          generationConfig: {
            responseModalities: ['AUDIO'],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: {
                  voiceName: targetVoice,
                },
              },
            },
          },
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = data?.error?.message || `HTTP ${res.status}`;
        throw new Error(`Gemini TTS API 錯誤 (${res.status})：${msg}`);
      }

      const parts = data?.candidates?.[0]?.content?.parts || [];
      const audioPart = parts.find((p) => p?.inlineData?.data);
      if (!audioPart?.inlineData?.data) {
        throw new Error('Gemini TTS 未回傳音訊資料（請確認模型名稱與語音設定）');
      }

      const mimeType = String(audioPart.inlineData.mimeType || 'audio/L16;codec=pcm;rate=24000');
      const audioBuf = Buffer.from(audioPart.inlineData.data, 'base64');
      if (audioBuf.length === 0) {
        throw new Error('Gemini TTS 回傳空的音訊內容');
      }

      await fs.writeFile(rawTmpPath, audioBuf);

      const rateFactor = parsePercentFactor(normalizeRate(rate), 1);
      const volFactor = parsePercentFactor(normalizeVolume(volume), 1);
      const filters = [];
      if (Math.abs(rateFactor - 1) > 0.01) {
        filters.push(`atempo=${rateFactor.toFixed(2)}`);
      }
      if (Math.abs(volFactor - 1) > 0.01) {
        filters.push(`volume=${volFactor.toFixed(2)}`);
      }

      const isPcm = /pcm|audio\/l16/i.test(mimeType);
      const rateMatch = /rate=(\d+)/i.exec(mimeType);
      const sampleRate = rateMatch ? rateMatch[1] : '24000';

      const ffArgs = ['-y'];
      if (isPcm) {
        ffArgs.push('-f', 's16le', '-ar', sampleRate, '-ac', '1', '-i', rawTmpPath);
      } else {
        ffArgs.push('-i', rawTmpPath);
      }
      if (filters.length > 0) {
        ffArgs.push('-af', filters.join(','));
      }
      ffArgs.push('-c:a', 'libmp3lame', '-b:a', '128k', '-f', 'mp3', mp3TmpPath);

      await execFileAsync(ffmpegPath, ffArgs, { windowsHide: true });
      await fs.rename(mp3TmpPath, outPath);
      try {
        await fs.unlink(rawTmpPath);
      } catch {
        // ignore
      }
      return outPath;
    } catch (err) {
      lastError = err;
      for (const p of [rawTmpPath, mp3TmpPath]) {
        try {
          await fs.unlink(p);
        } catch {
          // ignore
        }
      }
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 1200 * attempt));
      }
    }
  }

  throw new Error(`Gemini TTS 配音失敗（重試 ${retries} 次後）：${lastError?.message || lastError}`);
}

/**
 * Synthesizes text to an MP3 file using Microsoft Edge TTS or Google Gemini TTS.
 */
export async function synthesizeToFile({
  text,
  outPath,
  voice = 'zh-TW-HsiaoChenNeural',
  rate = '+0%',
  volume = '+0%',
  pitch = '+0Hz',
  ttsProvider = 'edge',
  ttsModel = GEMINI_TTS_MODELS[0].id,
  ttsStyle = DEFAULT_GEMINI_STYLE,
  apiKey = '',
  retries = 3,
}) {
  if (ttsProvider === 'gemini') {
    return synthesizeGeminiToFile({
      text,
      outPath,
      voice,
      ttsModel,
      ttsStyle,
      apiKey,
      rate,
      volume,
      retries,
    });
  }

  const cleanText = sanitizeForTts(text);
  if (!cleanText) {
    throw new Error('逐字稿內容為空，無法生成語音');
  }

  await fs.mkdir(path.dirname(path.resolve(outPath)), { recursive: true });
  const tempPath = `${outPath}.tmp`;

  let lastError = null;
  for (let attempt = 1; attempt <= retries; attempt++) {
    const tts = new MsEdgeTTS({
      connectionTimeoutMs: 15000,
      synthesisTimeoutMs: 60000,
    });
    try {
      await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_96KBITRATE_MONO_MP3);
      const prosody = {
        rate: normalizeRate(rate),
        volume: normalizeVolume(volume),
      };
      if (pitch && pitch !== '+0Hz' && pitch !== '0Hz') {
        prosody.pitch = pitch;
      }

      const { audioStream } = tts.toStream(cleanText, prosody);

      await new Promise((resolve, reject) => {
        const ws = createWriteStream(tempPath);
        let bytes = 0;

        audioStream.on('data', (chunk) => {
          bytes += chunk.length;
        });
        audioStream.on('error', (err) => {
          ws.destroy();
          reject(err);
        });
        ws.on('error', reject);
        ws.on('finish', () => {
          if (bytes === 0) {
            reject(new Error('Edge TTS 回傳空的音訊串流'));
          } else {
            resolve();
          }
        });
        audioStream.pipe(ws);
      });

      await fs.rename(tempPath, outPath);
      return outPath;
    } catch (err) {
      lastError = err;
      try {
        await fs.unlink(tempPath);
      } catch {
        // ignore
      }
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 800 * attempt));
      }
    } finally {
      try {
        tts.close();
      } catch {
        // ignore
      }
    }
  }

  throw new Error(`Edge TTS 配音失敗（重試 ${retries} 次後）：${lastError?.message || lastError}`);
}

/**
 * Generates or reuses cached MP3 files for all slides.
 */
export async function synthesizeSlides({
  slides,
  audioDir,
  cacheFile,
  voice = 'zh-TW-HsiaoChenNeural',
  rate = '+0%',
  volume = '+0%',
  pitch = '+0Hz',
  ttsProvider = 'edge',
  ttsModel = GEMINI_TTS_MODELS[0].id,
  ttsStyle = DEFAULT_GEMINI_STYLE,
  apiKey = '',
  force = false,
  onProgress = () => {},
}) {
  await fs.mkdir(audioDir, { recursive: true });

  let cache = {};
  try {
    const raw = await fs.readFile(cacheFile, 'utf8');
    cache = JSON.parse(raw);
  } catch {
    cache = {};
  }

  const results = [];
  for (let i = 0; i < slides.length; i++) {
    const slide = slides[i];
    const numStr = String(slide.index).padStart(3, '0');
    const mp3Path = path.join(audioDir, `slide-${numStr}.mp3`);
    const text = (slide.text || '').trim();

    if (!text) {
      results.push({
        index: slide.index,
        hasAudio: false,
        mp3Path: null,
        hash: 'silent',
        cached: false,
      });
      onProgress({
        type: 'tts',
        index: slide.index,
        current: i + 1,
        total: slides.length,
        status: 'silent',
      });
      continue;
    }

    const hash = computeTtsHash({
      text,
      voice,
      rate,
      volume,
      pitch,
      ttsProvider,
      ttsModel,
      ttsStyle,
    });
    const cacheKey = `slide-${numStr}`;
    let hit = false;

    if (!force && cache[cacheKey]?.hash === hash) {
      try {
        const stat = await fs.stat(mp3Path);
        if (stat.size > 0) hit = true;
      } catch {
        hit = false;
      }
    }

    if (hit) {
      onProgress({
        type: 'tts',
        index: slide.index,
        current: i + 1,
        total: slides.length,
        status: 'cached',
      });
    } else {
      onProgress({
        type: 'tts',
        index: slide.index,
        current: i + 1,
        total: slides.length,
        status: 'generating',
      });
      await synthesizeToFile({
        text,
        outPath: mp3Path,
        voice,
        rate,
        volume,
        pitch,
        ttsProvider,
        ttsModel,
        ttsStyle,
        apiKey,
      });
      cache[cacheKey] = {
        hash,
        ttsProvider,
        ttsModel: ttsProvider === 'gemini' ? ttsModel : undefined,
        voice,
        rate: normalizeRate(rate),
        volume: normalizeVolume(volume),
        updatedAt: new Date().toISOString(),
      };
      await fs.writeFile(cacheFile, JSON.stringify(cache, null, 2), 'utf8');
      onProgress({
        type: 'tts',
        index: slide.index,
        current: i + 1,
        total: slides.length,
        status: 'done',
      });
    }

    results.push({
      index: slide.index,
      hasAudio: true,
      mp3Path,
      hash,
      cached: hit,
    });
  }

  return results;
}
