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

/**
 * Splits a slide's narration into readable subtitle lines (<= ~24 CJK chars per cue).
 */
function splitSubtitleChunks(text, maxChars = 24) {
  const cleaned = text.replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return [];

  // Split first by Chinese/English sentence punctuation
  const rawParts = cleaned
    .split(/(?<=[。！？；，、,.!?;])/)
    .map((p) => p.trim())
    .filter(Boolean);

  const chunks = [];
  let current = '';

  for (const part of rawParts) {
    if (!current) {
      if (part.length <= maxChars) {
        current = part;
      } else {
        for (let i = 0; i < part.length; i += maxChars) {
          chunks.push(part.slice(i, i + maxChars));
        }
      }
    } else if (current.length + part.length <= maxChars) {
      current += part;
    } else {
      chunks.push(current);
      if (part.length <= maxChars) {
        current = part;
      } else {
        current = '';
        for (let i = 0; i < part.length; i += maxChars) {
          chunks.push(part.slice(i, i + maxChars));
        }
      }
    }
  }
  if (current) chunks.push(current);

  // Avoid orphan punctuation or 1-2 char trailing chunks
  const merged = [];
  for (const chunk of chunks) {
    if (merged.length > 0 && (/^[。！？；，、,.!?;…]+$/.test(chunk) || chunk.length <= 2)) {
      merged[merged.length - 1] += chunk;
    } else {
      merged.push(chunk);
    }
  }
  return merged;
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
    const totalWeight = chunks.reduce((sum, c) => sum + Math.max(1, c.length), 0);

    let cursor = speechStart;
    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      const weight = Math.max(1, chunk.length);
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
