import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import ffmpegPath from 'ffmpeg-static';

function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d.toString('utf8')));
    child.stderr.on('data', (d) => (stderr += d.toString('utf8')));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        const tail = stderr.trim().split(/\r?\n/).slice(-8).join('\n');
        reject(new Error(`ffmpeg 執行失敗 (exit ${code}):\n${tail}`));
      }
    });
  });
}

/**
 * Probes audio duration in seconds using ffmpeg -i (no separate ffprobe needed).
 */
export async function probeAudioDuration(audioPath) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, ['-i', audioPath], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (d) => (stderr += d.toString('utf8')));
    child.on('error', reject);
    child.on('close', () => {
      const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(stderr);
      if (!m) {
        reject(new Error(`無法讀取音檔長度：${audioPath}`));
        return;
      }
      const hours = parseInt(m[1], 10);
      const mins = parseInt(m[2], 10);
      const secs = parseFloat(m[3]);
      resolve(hours * 3600 + mins * 60 + secs);
    });
  });
}

function formatSrtTime(totalSeconds) {
  const msTotal = Math.max(0, Math.round(totalSeconds * 1000));
  const hours = Math.floor(msTotal / 3600000);
  const mins = Math.floor((msTotal % 3600000) / 60000);
  const secs = Math.floor((msTotal % 60000) / 1000);
  const ms = msTotal % 1000;
  return (
    String(hours).padStart(2, '0') +
    ':' +
    String(mins).padStart(2, '0') +
    ':' +
    String(secs).padStart(2, '0') +
    ',' +
    String(ms).padStart(3, '0')
  );
}

function stripSubtitlePunctuation(str) {
  return String(str || '')
    // Remove brackets/quotes directly so Chinese phrases stay continuous without awkward spaces
    .replace(/[「」『』《》〈〉（）()【】[\]""''‘’“”]/g, '')
    .replace(/[，。！？；：、…—–]/g, ' ')
    .replace(/(?<!\d)[.,!?;:](?!\d)/g, ' ')
    .replace(/[!?；：]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function visualLength(str) {
  let len = 0;
  for (const ch of str) {
    len += /[\x00-\x7F]/.test(ch) ? 0.55 : 1;
  }
  return len;
}

const BREAK_AFTER_CHARS = new Set([
  '的', '與', '和', '及', '或', '是', '在', '為', '把', '將', '並', '但', '若',
  '而', '以', '中', '前', '後', '時', '會', '可', '就', '都', '也', '讓', '從',
  '到', '對', '跟', '示', '後', '上', '下',
]);

const BREAK_BEFORE_CHARS = new Set([
  '是', '在', '為', '可', '會', '就', '並', '但', '若', '讓', '把', '將', '從',
  '對', '跟', '只', '不', '再', '也', '都', '已', '即', '直', '如', '協', '快',
]);

/**
 * Wraps a long single-clause subtitle into 2 balanced lines using `\n`
 * without breaking English words/numbers or awkward boundaries.
 */
function wrapSubtitleLines(text, maxLineVisual = 18) {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean || visualLength(clean) <= maxLineVisual) return clean;

  const chars = [...clean];
  const totalVis = visualLength(clean);
  const targetVis = totalVis / 2;

  let bestIdx = -1;
  let bestScore = Infinity;
  let cumVis = 0;

  for (let i = 1; i < chars.length; i++) {
    cumVis += /[\x00-\x7F]/.test(chars[i - 1]) ? 0.55 : 1;
    // Keep both halves reasonably balanced (30% ~ 72%)
    if (cumVis < totalVis * 0.3 || cumVis > totalVis * 0.72) continue;

    const prev = chars[i - 1];
    const curr = chars[i];

    // Never split inside an ASCII word or number (e.g. "AI", "1080p", "3.5")
    if (/[A-Za-z0-9.]/.test(prev) && /[A-Za-z0-9.%]/.test(curr)) continue;

    let penalty = Math.abs(cumVis - targetVis);
    if (prev === ' ' || curr === ' ') {
      penalty -= 2.5;
    } else if (BREAK_AFTER_CHARS.has(prev)) {
      penalty -= 1.6;
    } else if (BREAK_BEFORE_CHARS.has(curr)) {
      penalty -= 1.2;
    }

    if (penalty < bestScore) {
      bestScore = penalty;
      bestIdx = i;
    }
  }

  if (bestIdx === -1) return clean;

  const left = chars.slice(0, bestIdx).join('').trim();
  const right = chars.slice(bestIdx).join('').trim();
  if (!left || !right) return clean;
  return `${left}\n${right}`;
}

/**
 * Splits a slide's narration into complete, punctuation-free subtitle cues.
 * Long clauses stay in one timestamp and wrap into 2 lines with `\n`.
 */
export function splitSubtitleChunks(text, maxLineVisual = 18) {
  const normalized = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];

  // Split by natural sentence/clause boundaries (keep decimal numbers like 3.5 intact)
  const rawClauses = normalized
    .split(/(?:[。！？；，、…\n]+|(?<!\d)[.,!?;:](?!\d)\s*)/)
    .map((part) => stripSubtitlePunctuation(part))
    .filter(Boolean);

  if (rawClauses.length === 0) return [];

  // Merge very short orphan fragments (e.g. "第一", "以及", "如圖 3 所示") with neighbor
  const clauses = [];
  for (let i = 0; i < rawClauses.length; i++) {
    const cur = rawClauses[i];
    if (visualLength(cur) <= 6 && i + 1 < rawClauses.length) {
      const next = rawClauses[i + 1];
      const combinedVis = visualLength(cur) + visualLength(next) + 0.55;
      // If combining exceeds one line, put a line break cleanly between the two clauses
      const sep = combinedVis > maxLineVisual ? '\n' : ' ';
      rawClauses[i + 1] = `${cur}${sep}${next}`;
    } else if (visualLength(cur) <= 6 && clauses.length > 0) {
      const prev = clauses[clauses.length - 1];
      const sep = prev.includes('\n') || visualLength(prev) + visualLength(cur) > maxLineVisual ? '\n' : ' ';
      clauses[clauses.length - 1] = prev.includes('\n') ? `${prev} ${cur}` : `${prev}${sep}${cur}`;
    } else {
      clauses.push(cur);
    }
  }

  return clauses.map((c) => (c.includes('\n') ? c : wrapSubtitleLines(c, maxLineVisual)));
}

/**
 * Generates an SRT subtitle string from timed slide segments.
 */
export function buildSrt(timeline) {
  const entries = [];
  let cueIndex = 1;

  for (const item of timeline) {
    if (!item.text || !item.hasAudio) continue;
    const chunks = splitSubtitleChunks(item.text);
    if (chunks.length === 0) continue;

    const speechStart = item.startTime + item.padStart;
    const speechDuration = Math.max(0.2, item.audioDuration);
    const weights = chunks.map((c) => Math.max(1, c.replace(/\s+/g, '').length));
    const totalWeight = weights.reduce((sum, w) => sum + w, 0);

    let cursor = speechStart;
    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      const weight = weights[i];
      const dur = (speechDuration * weight) / totalWeight;
      const start = cursor;
      const end = i === chunks.length - 1 ? speechStart + speechDuration : cursor + dur;
      cursor = end;

      entries.push(`${cueIndex}\n${formatSrtTime(start)} --> ${formatSrtTime(end)}\n${chunk}\n`);
      cueIndex++;
    }
  }

  return entries.join('\n');
}

async function computeFileQuickHash(filePath) {
  const stat = await fs.stat(filePath);
  return `${stat.size}:${Math.floor(stat.mtimeMs)}`;
}

/**
 * Renders each slide into a cached 1080p MP4 segment and concatenates them into a final MP4.
 */
export async function renderVideo({
  slides,
  slideImages,
  audioResults,
  segmentsDir,
  outputMp4Path,
  outputSrtPath = null,
  padStart = 0.3,
  padEnd = 0.5,
  silentDuration = 2.5,
  fps = 30,
  force = false,
  onProgress = () => {},
}) {
  await fs.mkdir(segmentsDir, { recursive: true });
  await fs.mkdir(path.dirname(path.resolve(outputMp4Path)), { recursive: true });

  const segCachePath = path.join(segmentsDir, '.segment-cache.json');
  let segCache = {};
  try {
    segCache = JSON.parse(await fs.readFile(segCachePath, 'utf8'));
  } catch {
    segCache = {};
  }

  const audioMap = new Map(audioResults.map((a) => [a.index, a]));
  const segmentPaths = [];
  const timeline = [];
  let elapsed = 0;

  for (let i = 0; i < slides.length; i++) {
    const slide = slides[i];
    const imagePath = slideImages[slide.index - 1] || slideImages[i];
    if (!imagePath) {
      throw new Error(`找不到第 ${slide.index} 頁的投影片圖片`);
    }

    const audio = audioMap.get(slide.index);
    const numStr = String(slide.index).padStart(3, '0');
    const segPath = path.join(segmentsDir, `seg-${numStr}.mp4`);
    const segKey = `seg-${numStr}`;

    let audioDuration = 0;
    let totalDuration = 0;
    const hasAudio = Boolean(audio?.hasAudio && audio?.mp3Path);

    if (hasAudio) {
      audioDuration = await probeAudioDuration(audio.mp3Path);
      totalDuration = padStart + audioDuration + padEnd;
    } else {
      totalDuration = slide.duration && slide.duration > 0 ? slide.duration : silentDuration;
    }

    const imgSig = await computeFileQuickHash(imagePath);
    const segHash = crypto
      .createHash('sha256')
      .update(
        JSON.stringify({
          imgSig,
          audioHash: audio?.hash || 'silent',
          padStart,
          padEnd,
          totalDuration: Number(totalDuration.toFixed(3)),
          fps,
        })
      )
      .digest('hex')
      .slice(0, 16);

    let hit = false;
    if (!force && segCache[segKey] === segHash) {
      try {
        const stat = await fs.stat(segPath);
        if (stat.size > 0) hit = true;
      } catch {
        hit = false;
      }
    }

    if (hit) {
      onProgress({
        type: 'segment',
        index: slide.index,
        current: i + 1,
        total: slides.length,
        status: 'cached',
        duration: totalDuration,
      });
    } else {
      onProgress({
        type: 'segment',
        index: slide.index,
        current: i + 1,
        total: slides.length,
        status: 'rendering',
        duration: totalDuration,
      });

      const vf = 'scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2:black,format=yuv420p';

      if (hasAudio) {
        const delayMs = Math.round(padStart * 1000);
        const af = `adelay=${delayMs}|${delayMs},apad=pad_dur=${padEnd.toFixed(3)},aresample=44100`;
        await runFfmpeg([
          '-y',
          '-loop', '1',
          '-framerate', String(fps),
          '-i', imagePath,
          '-i', audio.mp3Path,
          '-vf', vf,
          '-af', af,
          '-c:v', 'libx264',
          '-tune', 'stillimage',
          '-preset', 'veryfast',
          '-crf', '20',
          '-r', String(fps),
          '-c:a', 'aac',
          '-b:a', '192k',
          '-ac', '2',
          '-ar', '44100',
          '-t', totalDuration.toFixed(3),
          '-movflags', '+faststart',
          segPath,
        ]);
      } else {
        await runFfmpeg([
          '-y',
          '-loop', '1',
          '-framerate', String(fps),
          '-i', imagePath,
          '-f', 'lavfi',
          '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100',
          '-vf', vf,
          '-c:v', 'libx264',
          '-tune', 'stillimage',
          '-preset', 'veryfast',
          '-crf', '20',
          '-r', String(fps),
          '-c:a', 'aac',
          '-b:a', '192k',
          '-ac', '2',
          '-ar', '44100',
          '-t', totalDuration.toFixed(3),
          '-movflags', '+faststart',
          segPath,
        ]);
      }

      segCache[segKey] = segHash;
      await fs.writeFile(segCachePath, JSON.stringify(segCache, null, 2), 'utf8');
      onProgress({
        type: 'segment',
        index: slide.index,
        current: i + 1,
        total: slides.length,
        status: 'done',
        duration: totalDuration,
      });
    }

    segmentPaths.push(segPath);
    timeline.push({
      index: slide.index,
      title: slide.title,
      text: (slide.text || '').trim(),
      hasAudio,
      startTime: elapsed,
      endTime: elapsed + totalDuration,
      padStart: hasAudio ? padStart : 0,
      padEnd: hasAudio ? padEnd : 0,
      audioDuration,
      totalDuration,
    });
    elapsed += totalDuration;
  }

  // Concatenate all segments seamlessly
  onProgress({ type: 'concat', status: 'running', count: segmentPaths.length });
  const concatListPath = path.join(segmentsDir, 'concat.txt');
  const concatContent = segmentPaths
    .map((p) => `file '${path.resolve(p).replace(/'/g, "'\\''")}'`)
    .join('\n');
  await fs.writeFile(concatListPath, concatContent, 'utf8');

  await runFfmpeg([
    '-y',
    '-f', 'concat',
    '-safe', '0',
    '-i', concatListPath,
    '-c', 'copy',
    '-movflags', '+faststart',
    outputMp4Path,
  ]);
  onProgress({ type: 'concat', status: 'done', totalDuration: elapsed });

  let srtWritten = null;
  if (outputSrtPath) {
    const srtContent = buildSrt(timeline);
    await fs.writeFile(outputSrtPath, srtContent, 'utf8');
    srtWritten = outputSrtPath;
  }

  return {
    outputMp4Path,
    outputSrtPath: srtWritten,
    totalDuration: elapsed,
    timeline,
  };
}
