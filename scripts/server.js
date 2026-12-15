import http from 'node:http';
import fs from 'node:fs/promises';
import { createReadStream, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeNotesToPptx } from './lib/pptx.js';
import {
  DEFAULT_CONFIG,
  formatTranscriptJson,
  formatTranscriptMarkdown,
  loadTranscript,
} from './lib/transcript.js';
import {
  DEFAULT_GEMINI_STYLE,
  GEMINI_TTS_MODELS,
  GEMINI_VOICES,
  TAIWAN_VOICES,
  computeTtsHash,
  synthesizeToFile,
} from './lib/tts.js';
import { exportSlides } from './lib/slides-export.js';
import { getProjectWorkDir, runPipeline } from './lib/pipeline.js';
import { AI_PROVIDERS, draftSlideFromImage, resolveApiKey } from './lib/ai-draft.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const INPUT_DIR = path.join(ROOT_DIR, 'input');
const OUTPUT_DIR = path.join(ROOT_DIR, 'output');

const PORT = Number(process.env.PORT || 3456);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.srt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
};

function safeResolveIn(baseDir, relPath) {
  const resolved = path.resolve(baseDir, relPath);
  const rel = path.relative(baseDir, resolved);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('不合法的檔案路徑');
  }
  return resolved;
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : {};
}

async function listPptxFiles() {
  const results = [];
  const scanDirs = [
    { dir: INPUT_DIR, prefix: 'input' },
    { dir: ROOT_DIR, prefix: '' },
  ];

  for (const { dir, prefix } of scanDirs) {
    try {
      const entries = await fs.readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        const lower = entry.name.toLowerCase();
        const isPptx = entry.isFile() && lower.endsWith('.pptx');
        const isKey = (entry.isFile() || entry.isDirectory()) && lower.endsWith('.key');
        if (!isPptx && !isKey) continue;
        if (entry.name.startsWith('~$') || entry.name.startsWith('.')) continue;
        const fullPath = path.join(dir, entry.name);
        const stat = await fs.stat(fullPath);
        const relPath = prefix ? `${prefix}/${entry.name}` : entry.name;
        results.push({
          name: entry.name,
          relPath,
          size: stat.size,
          mtimeMs: stat.mtimeMs,
        });
      }
    } catch {
      // ignore missing dir
    }
  }

  results.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return results;
}

function serveFileWithRange(req, res, filePath) {
  let stat;
  try {
    stat = statSync(filePath);
    if (!stat.isFile()) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
  } catch {
    res.writeHead(404);
    res.end('Not Found');
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME[ext] || 'application/octet-stream';
  const range = req.headers.range;

  if (range) {
    const parts = range.replace(/bytes=/, '').split('-');
    const start = parseInt(parts[0], 10);
    const end = parts[1] ? parseInt(parts[1], 10) : stat.size - 1;
    const chunkSize = end - start + 1;
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${stat.size}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': chunkSize,
      'Content-Type': contentType,
    });
    createReadStream(filePath, { start, end }).pipe(res);
  } else {
    res.writeHead(200, {
      'Content-Length': stat.size,
      'Content-Type': contentType,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-cache',
    });
    createReadStream(filePath).pipe(res);
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = decodeURIComponent(url.pathname);

    // API: list files & voices
    if (req.method === 'GET' && pathname === '/api/files') {
      const files = await listPptxFiles();
      const hasGeminiKey = Boolean(await resolveApiKey('gemini', '', ROOT_DIR));
      const hasOpenAiKey = Boolean(await resolveApiKey('openai', '', ROOT_DIR));
      return sendJson(res, 200, {
        files,
        voices: TAIWAN_VOICES,
        geminiVoices: GEMINI_VOICES,
        geminiTtsModels: GEMINI_TTS_MODELS,
        defaultGeminiStyle: DEFAULT_GEMINI_STYLE,
        defaults: DEFAULT_CONFIG,
        ai: {
          providers: AI_PROVIDERS,
          hasGeminiKey,
          hasOpenAiKey,
        },
      });
    }

    // API: AI auto-draft transcript (SSE stream)
    if (req.method === 'POST' && pathname === '/api/ai-draft') {
      const body = await readJsonBody(req);
      const pptxPath = safeResolveIn(ROOT_DIR, body.file);
      const dirs = getProjectWorkDir(pptxPath, OUTPUT_DIR);

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });

      const sendEvent = (event, data) => {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      };

      try {
        const provider = body.provider === 'openai' ? 'openai' : 'gemini';
        const apiKey = await resolveApiKey(provider, body.apiKey, ROOT_DIR);
        const slides = Array.isArray(body.slides) ? body.slides : (await loadTranscript(pptxPath)).slides;

        sendEvent('progress', { type: 'export', message: '正在確認投影片圖片...' });
        const exported = await exportSlides({
          pptxPath,
          slidesDir: dirs.slidesDir,
          expectedCount: slides.length,
        });

        const singleIndex = body.slideIndex ? Number(body.slideIndex) : null;
        const onlyEmpty = Boolean(body.onlyEmpty);
        let prevText = '';
        let generated = 0;

        for (let i = 0; i < slides.length; i++) {
          const slide = slides[i];
          const existing = String(slide.text || '').trim();

          if (singleIndex && slide.index !== singleIndex) {
            prevText = existing || prevText;
            continue;
          }
          if (!singleIndex && onlyEmpty && existing) {
            sendEvent('progress', {
              type: 'skip',
              index: slide.index,
              current: i + 1,
              total: slides.length,
            });
            prevText = existing;
            continue;
          }

          const imagePath = exported.images[slide.index - 1] || exported.images[i];
          if (!imagePath) {
            throw new Error(`找不到第 ${slide.index} 頁投影片圖片`);
          }

          sendEvent('progress', {
            type: 'drafting',
            index: slide.index,
            current: singleIndex ? 1 : i + 1,
            total: singleIndex ? 1 : slides.length,
          });

          const text = await draftSlideFromImage({
            imagePath,
            slideIndex: slide.index,
            totalSlides: slides.length,
            previousText: prevText,
            provider,
            model: body.model || undefined,
            apiKey,
            baseUrl: body.baseUrl || undefined,
            style: body.style || 'teaching',
            customPrompt: body.customPrompt || '',
          });

          prevText = text;
          generated++;
          sendEvent('slide', { index: slide.index, text });
        }

        sendEvent('done', { generated });
      } catch (err) {
        sendEvent('error', { message: err.message });
      } finally {
        res.end();
      }
      return;
    }

    // API: upload .pptx into input/
    if (req.method === 'POST' && pathname === '/api/upload') {
      const rawName = req.headers['x-filename'];
      if (!rawName) return sendJson(res, 400, { error: '缺少 x-filename 檔名標頭' });
      const fileName = path.basename(decodeURIComponent(String(rawName)));
      const lowerName = fileName.toLowerCase();
      if (!lowerName.endsWith('.pptx') && !lowerName.endsWith('.key')) {
        return sendJson(res, 400, { error: '只支援上傳 .pptx 或 .key 簡報檔案' });
      }
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const buf = Buffer.concat(chunks);
      await fs.mkdir(INPUT_DIR, { recursive: true });
      const destPath = path.join(INPUT_DIR, fileName);
      await fs.writeFile(destPath, buf);
      return sendJson(res, 200, {
        ok: true,
        relPath: `input/${fileName}`,
        name: fileName,
      });
    }

    // API: inspect pptx + load transcript + check cached thumbnails/output
    if (req.method === 'GET' && pathname === '/api/inspect') {
      const relPath = url.searchParams.get('file');
      if (!relPath) return sendJson(res, 400, { error: '請提供 file 參數' });
      const pptxPath = safeResolveIn(ROOT_DIR, relPath);
      const loaded = await loadTranscript(pptxPath);
      const dirs = getProjectWorkDir(pptxPath, OUTPUT_DIR);

      const slidesWithAssets = await Promise.all(
        loaded.slides.map(async (s) => {
          const numStr = String(s.index).padStart(3, '0');
          const imgPath = path.join(dirs.slidesDir, `slide-${numStr}.png`);
          const audioPath = path.join(dirs.audioDir, `slide-${numStr}.mp3`);
          let imageUrl = null;
          let audioUrl = null;
          try {
            await fs.access(imgPath);
            imageUrl = `/output/${encodeURIComponent(dirs.baseName)}/slides/slide-${numStr}.png`;
          } catch {}
          try {
            await fs.access(audioPath);
            audioUrl = `/output/${encodeURIComponent(dirs.baseName)}/audio/slide-${numStr}.mp3`;
          } catch {}
          return { ...s, imageUrl, audioUrl };
        })
      );

      let videoUrl = null;
      let srtUrl = null;
      try {
        await fs.access(dirs.outputMp4Path);
        videoUrl = `/output/${encodeURIComponent(`${dirs.baseName}.mp4`)}`;
      } catch {}
      try {
        await fs.access(dirs.outputSrtPath);
        srtUrl = `/output/${encodeURIComponent(`${dirs.baseName}.srt`)}`;
      } catch {}

      return sendJson(res, 200, {
        relPath,
        baseName: dirs.baseName,
        source: loaded.source,
        transcriptPath: loaded.transcriptPath ? path.relative(ROOT_DIR, loaded.transcriptPath) : null,
        settings: { ...DEFAULT_CONFIG, ...loaded.settings },
        slides: slidesWithAssets,
        videoUrl,
        srtUrl,
      });
    }

    // API: export slide thumbnails
    if (req.method === 'POST' && pathname === '/api/export-slides') {
      const body = await readJsonBody(req);
      const pptxPath = safeResolveIn(ROOT_DIR, body.file);
      const dirs = getProjectWorkDir(pptxPath, OUTPUT_DIR);
      const result = await exportSlides({
        pptxPath,
        slidesDir: dirs.slidesDir,
        force: Boolean(body.force),
      });
      const imageUrls = result.images.map(
        (img) => `/output/${encodeURIComponent(dirs.baseName)}/slides/${encodeURIComponent(path.basename(img))}`
      );
      return sendJson(res, 200, {
        ok: true,
        method: result.method,
        cached: result.cached,
        count: result.images.length,
        imageUrls,
      });
    }

    // API: save transcript (.md / .json) and optionally write back to .pptx notes
    if (req.method === 'POST' && pathname === '/api/save-transcript') {
      const body = await readJsonBody(req);
      const pptxPath = safeResolveIn(ROOT_DIR, body.file);
      const format = body.format === 'json' ? 'json' : 'md';
      const parsed = path.parse(pptxPath);
      const outTranscript = path.join(parsed.dir, `${parsed.name}.transcript.${format}`);
      const slides = (body.slides || []).map((s, idx) => ({
        index: Number(s.index ?? idx + 1),
        title: s.title || `第 ${idx + 1} 頁`,
        snippet: s.snippet || '',
        notes: s.text || '',
        text: s.text || '',
      }));
      const cfg = { ...DEFAULT_CONFIG, ...(body.settings || {}) };

      const content =
        format === 'json'
          ? formatTranscriptJson(slides, parsed.base, cfg)
          : formatTranscriptMarkdown(slides, parsed.base, cfg);
      await fs.writeFile(outTranscript, content, 'utf8');

      let notesUpdated = 0;
      if (body.writeToPptx) {
        const resNotes = await writeNotesToPptx(pptxPath, slides, pptxPath);
        notesUpdated = resNotes.updatedCount;
      }

      return sendJson(res, 200, {
        ok: true,
        transcriptPath: path.relative(ROOT_DIR, outTranscript),
        notesUpdated,
      });
    }

    // API: preview single-slide TTS
    if (req.method === 'POST' && pathname === '/api/preview-tts') {
      const body = await readJsonBody(req);
      const pptxPath = safeResolveIn(ROOT_DIR, body.file);
      const dirs = getProjectWorkDir(pptxPath, OUTPUT_DIR);
      const text = String(body.text || '').trim();
      if (!text) return sendJson(res, 400, { error: '此頁逐字稿為空，無法試聽' });

      const ttsProvider = body.ttsProvider === 'gemini' ? 'gemini' : 'edge';
      const ttsModel = body.ttsModel || GEMINI_TTS_MODELS[0].id;
      const ttsStyle = body.ttsStyle !== undefined ? body.ttsStyle : DEFAULT_GEMINI_STYLE;
      const voice = body.voice || (ttsProvider === 'gemini' ? 'Kore' : DEFAULT_CONFIG.voice);
      const rate = body.rate || DEFAULT_CONFIG.rate;
      const volume = body.volume || DEFAULT_CONFIG.volume;
      const apiKey = body.apiKey || '';
      const hash = computeTtsHash({
        text,
        voice,
        rate,
        volume,
        ttsProvider,
        ttsModel,
        ttsStyle,
      });

      const previewDir = path.join(dirs.workDir, 'previews');
      await fs.mkdir(previewDir, { recursive: true });
      const mp3Name = `preview-${hash}.mp3`;
      const mp3Path = path.join(previewDir, mp3Name);

      try {
        const stat = await fs.stat(mp3Path);
        if (stat.size === 0) throw new Error('empty');
      } catch {
        await synthesizeToFile({
          text,
          outPath: mp3Path,
          voice,
          rate,
          volume,
          ttsProvider,
          ttsModel,
          ttsStyle,
          apiKey,
        });
      }

      return sendJson(res, 200, {
        ok: true,
        audioUrl: `/output/${encodeURIComponent(dirs.baseName)}/previews/${mp3Name}`,
      });
    }

    // API: full render with SSE progress stream
    if (req.method === 'POST' && pathname === '/api/render') {
      const body = await readJsonBody(req);
      const pptxPath = safeResolveIn(ROOT_DIR, body.file);
      const dirs = getProjectWorkDir(pptxPath, OUTPUT_DIR);

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });

      const sendEvent = (event, data) => {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      };

      try {
        const result = await runPipeline({
          pptxPath,
          slidesOverride: Array.isArray(body.slides) ? body.slides : null,
          outputRoot: OUTPUT_DIR,
          ttsProvider: body.settings?.ttsProvider,
          ttsModel: body.settings?.ttsModel,
          ttsStyle: body.settings?.ttsStyle,
          apiKey: body.apiKey || '',
          voice: body.settings?.voice,
          rate: body.settings?.rate,
          volume: body.settings?.volume,
          padStart: body.settings?.padStart,
          padEnd: body.settings?.padEnd,
          silentDuration: body.settings?.silentDuration,
          generateSrt: body.generateSrt !== false,
          force: Boolean(body.force),
          onProgress: (ev) => sendEvent('progress', ev),
        });

        sendEvent('done', {
          videoUrl: `/output/${encodeURIComponent(`${dirs.baseName}.mp4`)}?t=${Date.now()}`,
          srtUrl: result.outputSrtPath
            ? `/output/${encodeURIComponent(`${dirs.baseName}.srt`)}?t=${Date.now()}`
            : null,
          totalDuration: result.totalDuration,
          slideCount: result.slideCount,
          outputMp4Path: path.relative(ROOT_DIR, result.outputMp4Path),
          outputSrtPath: result.outputSrtPath ? path.relative(ROOT_DIR, result.outputSrtPath) : null,
        });
      } catch (err) {
        sendEvent('error', { message: err.message });
      } finally {
        res.end();
      }
      return;
    }

    // Serve output files (video/audio/slides/srt)
    if (req.method === 'GET' && pathname.startsWith('/output/')) {
      const rel = pathname.slice('/output/'.length);
      const filePath = safeResolveIn(OUTPUT_DIR, rel);
      return serveFileWithRange(req, res, filePath);
    }

    // Serve static frontend files
    if (req.method === 'GET') {
      const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
      const filePath = safeResolveIn(PUBLIC_DIR, rel);
      return serveFileWithRange(req, res, filePath);
    }

    res.writeHead(404);
    res.end('Not Found');
  } catch (err) {
    sendJson(res, 500, { error: err.message || '伺服器內部錯誤' });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`\n🚀 PPTX Auto Video 本機介面已啟動：http://127.0.0.1:${PORT}`);
  console.log(`   將 .pptx 放進 input/ 或直接拖曳上傳即可使用（按 Ctrl+C 停止伺服器）\n`);
});
