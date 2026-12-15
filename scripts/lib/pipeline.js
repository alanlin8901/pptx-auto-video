import fs from 'node:fs/promises';
import path from 'node:path';
import { DEFAULT_CONFIG, loadTranscript } from './transcript.js';
import { synthesizeSlides } from './tts.js';
import { exportSlides } from './slides-export.js';
import { renderVideo } from './video.js';

export function getProjectWorkDir(pptxPath, outputRoot = path.resolve('output')) {
  const baseName = path.parse(pptxPath).name;
  return {
    baseName,
    workDir: path.join(outputRoot, baseName),
    slidesDir: path.join(outputRoot, baseName, 'slides'),
    audioDir: path.join(outputRoot, baseName, 'audio'),
    segmentsDir: path.join(outputRoot, baseName, 'segments'),
    cacheFile: path.join(outputRoot, baseName, 'tts-cache.json'),
    outputMp4Path: path.join(outputRoot, `${baseName}.mp4`),
    outputSrtPath: path.join(outputRoot, `${baseName}.srt`),
  };
}

/**
 * Full end-to-end pipeline:
 * 1. Load transcript (external file or .pptx notes or inline slides override)
 * 2. Export .pptx slides to 1920x1080 PNG (with cache)
 * 3. Synthesize per-slide MP3 audio via Edge TTS (with cache)
 * 4. Render 1080p MP4 + optional .srt subtitles via ffmpeg (with cache)
 */
export async function runPipeline({
  pptxPath,
  transcriptPath = null,
  slidesOverride = null,
  outputRoot = path.resolve('output'),
  outputMp4 = null,
  voice,
  rate,
  volume,
  pitch,
  ttsProvider,
  ttsModel,
  ttsStyle,
  apiKey,
  padStart,
  padEnd,
  silentDuration,
  generateSrt = true,
  slidesDirOverride = null,
  onlySlides = null,
  force = false,
  forceSlides = false,
  onProgress = () => {},
}) {
  const resolvedPptx = path.resolve(pptxPath);
  await fs.access(resolvedPptx);

  const dirs = getProjectWorkDir(resolvedPptx, outputRoot);
  await fs.mkdir(dirs.workDir, { recursive: true });

  // 1. Load transcript
  let loaded;
  if (slidesOverride && Array.isArray(slidesOverride)) {
    loaded = {
      source: 'web-ui',
      transcriptPath: null,
      settings: {},
      slides: slidesOverride,
    };
  } else {
    loaded = await loadTranscript(resolvedPptx, transcriptPath);
  }

  const effectiveTtsProvider = ttsProvider || loaded.settings.ttsProvider || 'edge';
  const effectiveTtsModel = ttsModel || loaded.settings.ttsModel || 'gemini-3.8-flash-tts';
  const effectiveTtsStyle = ttsStyle !== undefined ? ttsStyle : loaded.settings.ttsStyle;
  const effectiveVoice =
    voice ||
    loaded.settings.voice ||
    (effectiveTtsProvider === 'gemini' ? 'Kore' : DEFAULT_CONFIG.voice);
  const effectiveRate = rate || loaded.settings.rate || DEFAULT_CONFIG.rate;
  const effectiveVolume = volume || loaded.settings.volume || DEFAULT_CONFIG.volume;
  const effectivePitch = pitch || loaded.settings.pitch || '+0Hz';
  const effectivePadStart =
    padStart !== undefined && padStart !== null
      ? Number(padStart)
      : loaded.settings.padStart ?? DEFAULT_CONFIG.padStart;
  const effectivePadEnd =
    padEnd !== undefined && padEnd !== null
      ? Number(padEnd)
      : loaded.settings.padEnd ?? DEFAULT_CONFIG.padEnd;
  const effectiveSilent =
    silentDuration !== undefined && silentDuration !== null
      ? Number(silentDuration)
      : loaded.settings.silentDuration ?? DEFAULT_CONFIG.silentDuration;

  let targetSlides = loaded.slides;
  if (Array.isArray(onlySlides) && onlySlides.length > 0) {
    const allowed = new Set(onlySlides.map(Number));
    targetSlides = targetSlides.filter((s) => allowed.has(s.index));
    if (targetSlides.length === 0) {
      throw new Error(`--slides 指定的頁碼超出範圍（簡報共 ${loaded.slides.length} 頁）`);
    }
  }

  onProgress({
    type: 'init',
    source: loaded.source,
    totalSlides: loaded.slides.length,
    selectedSlides: targetSlides.length,
    voice: effectiveVoice,
    rate: effectiveRate,
    volume: effectiveVolume,
  });

  // 2. Export slides to 1920x1080 PNG
  const exportResult = await exportSlides({
    pptxPath: resolvedPptx,
    slidesDir: dirs.slidesDir,
    expectedCount: loaded.slides.length,
    slidesDirOverride,
    force: force || forceSlides,
    onProgress,
  });

  // 3. Synthesize TTS audio (Edge TTS or Gemini TTS)
  const audioResults = await synthesizeSlides({
    slides: targetSlides,
    audioDir: dirs.audioDir,
    cacheFile: dirs.cacheFile,
    voice: effectiveVoice,
    rate: effectiveRate,
    volume: effectiveVolume,
    pitch: effectivePitch,
    ttsProvider: effectiveTtsProvider,
    ttsModel: effectiveTtsModel,
    ttsStyle: effectiveTtsStyle,
    apiKey,
    force,
    onProgress,
  });

  // 4. Render 1080p MP4 & optional SRT
  const finalMp4 = outputMp4 ? path.resolve(outputMp4) : dirs.outputMp4Path;
  const finalSrt = generateSrt
    ? outputMp4
      ? finalMp4.replace(/\.mp4$/i, '.srt')
      : dirs.outputSrtPath
    : null;

  const videoResult = await renderVideo({
    slides: targetSlides,
    slideImages: exportResult.images,
    audioResults,
    segmentsDir: dirs.segmentsDir,
    outputMp4Path: finalMp4,
    outputSrtPath: finalSrt,
    padStart: effectivePadStart,
    padEnd: effectivePadEnd,
    silentDuration: effectiveSilent,
    force,
    onProgress,
  });

  return {
    ...videoResult,
    workDir: dirs.workDir,
    audioDir: dirs.audioDir,
    slidesDir: dirs.slidesDir,
    exportMethod: exportResult.method,
    voice: effectiveVoice,
    rate: effectiveRate,
    slideCount: targetSlides.length,
  };
}
