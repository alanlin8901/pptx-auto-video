import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import path from 'node:path';
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';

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

export function computeTtsHash({ text, voice, rate, volume, pitch }) {
  const payload = JSON.stringify({
    text: (text || '').trim(),
    voice: voice || 'zh-TW-HsiaoChenNeural',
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
 * Synthesizes text to an MP3 file using Microsoft Edge TTS.
 */
export async function synthesizeToFile({
  text,
  outPath,
  voice = 'zh-TW-HsiaoChenNeural',
  rate = '+0%',
  volume = '+0%',
  pitch = '+0Hz',
  retries = 3,
}) {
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

    const hash = computeTtsHash({ text, voice, rate, volume, pitch });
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
      });
      cache[cacheKey] = {
        hash,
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
