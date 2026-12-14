import fs from 'node:fs/promises';
import path from 'node:path';
import { inspectPptx } from './pptx.js';

export const DEFAULT_CONFIG = {
  voice: 'zh-TW-HsiaoChenNeural',
  rate: '+0%',
  volume: '+0%',
  padStart: 0.3,
  padEnd: 0.5,
  silentDuration: 2.5,
};

/**
 * Formats slides into a clean, human-editable Markdown transcript.
 */
export function formatTranscriptMarkdown(slides, pptxName, config = DEFAULT_CONFIG) {
  const lines = [
    `# ${pptxName} — 逐頁配音逐字稿`,
    '',
    `<!-- 設定區（可選，CLI 參數會覆蓋此處設定）`,
    `voice: ${config.voice}`,
    `rate: ${config.rate}`,
    `volume: ${config.volume}`,
    `padStart: ${config.padStart}`,
    `padEnd: ${config.padEnd}`,
    `silentDuration: ${config.silentDuration}`,
    `-->`,
    '',
    '> 說明：在每個 `## Slide N` 下方填寫該頁要配音的旁白文字；若某頁留空，將以靜音畫面停留預設秒數（預設 2.5 秒）。',
    '> 如需替單頁指定靜音秒數，可在該頁加入 `<!-- duration: 4.0 -->`。',
    '',
  ];

  for (const slide of slides) {
    const safeTitle = (slide.title || '').replace(/\r?\n/g, ' ').trim();
    lines.push(`## Slide ${slide.index}${safeTitle ? ` — ${safeTitle}` : ''}`);
    if (slide.snippet && slide.snippet !== safeTitle) {
      lines.push(`<!-- 投影片摘要：${slide.snippet.replace(/-->/g, '-- >')} -->`);
    }
    lines.push('');
    if (slide.notes && slide.notes.trim()) {
      lines.push(slide.notes.trim());
    } else {
      lines.push('');
    }
    lines.push('');
  }

  return lines.join('\n');
}

/**
 * Formats slides into a structured JSON transcript.
 */
export function formatTranscriptJson(slides, pptxName, config = DEFAULT_CONFIG) {
  const payload = {
    source: pptxName,
    settings: {
      voice: config.voice,
      rate: config.rate,
      volume: config.volume,
      padStart: config.padStart,
      padEnd: config.padEnd,
      silentDuration: config.silentDuration,
    },
    slides: slides.map((s) => ({
      index: s.index,
      title: s.title || `第 ${s.index} 頁`,
      snippet: s.snippet || '',
      text: (s.notes || '').trim(),
      duration: null,
    })),
  };
  return JSON.stringify(payload, null, 2) + '\n';
}

/**
 * Parses a Markdown transcript back into settings + slide items.
 */
export function parseTranscriptMarkdown(content) {
  const settings = {};
  const configMatch = /<!--[\s\S]*?-->/.exec(content);
  if (configMatch) {
    for (const line of configMatch[0].split(/\r?\n/)) {
      const m = /^\s*(voice|rate|volume|padStart|padEnd|silentDuration)\s*:\s*(.+?)\s*$/.exec(line);
      if (m) {
        const [, key, rawVal] = m;
        if (key === 'padStart' || key === 'padEnd' || key === 'silentDuration') {
          const num = Number(rawVal);
          if (!Number.isNaN(num)) settings[key] = num;
        } else {
          settings[key] = rawVal;
        }
      }
    }
  }

  const slides = [];
  const sectionRegex = /^##\s+(?:Slide|第)\s*(\d+)(?:\s*頁)?(?:\s*[—\-–:]\s*(.*))?$/gim;
  const matches = [...content.matchAll(sectionRegex)];

  for (let i = 0; i < matches.length; i++) {
    const match = matches[i];
    const index = parseInt(match[1], 10);
    const title = (match[2] || '').trim();
    const bodyStart = match.index + match[0].length;
    const bodyEnd = i + 1 < matches.length ? matches[i + 1].index : content.length;
    let body = content.slice(bodyStart, bodyEnd);

    let duration = null;
    const durMatch = /<!--\s*duration\s*:\s*([0-9.]+)\s*-->/i.exec(body);
    if (durMatch) {
      const num = Number(durMatch[1]);
      if (!Number.isNaN(num) && num > 0) duration = num;
    }

    // Strip HTML comments
    body = body.replace(/<!--[\s\S]*?-->/g, '').trim();

    slides.push({
      index,
      title,
      text: body,
      duration,
    });
  }

  return { settings, slides };
}

/**
 * Parses a JSON transcript back into settings + slide items.
 */
export function parseTranscriptJson(content) {
  const data = JSON.parse(content);
  const settings = data.settings || {};
  const slides = (data.slides || []).map((s, idx) => ({
    index: Number(s.index ?? idx + 1),
    title: String(s.title ?? ''),
    text: String(s.text ?? s.notes ?? '').trim(),
    duration: s.duration != null ? Number(s.duration) : null,
  }));
  return { settings, slides };
}

/**
 * Extracts slides from a .pptx and writes a transcript file (.md or .json).
 */
export async function extractTranscriptFile(pptxPath, { format = 'md', outPath } = {}) {
  const slides = await inspectPptx(pptxPath);
  const ext = format.toLowerCase() === 'json' ? 'json' : 'md';
  const parsed = path.parse(pptxPath);
  const targetPath = outPath || path.join(parsed.dir, `${parsed.name}.transcript.${ext}`);

  const content =
    ext === 'json'
      ? formatTranscriptJson(slides, parsed.base)
      : formatTranscriptMarkdown(slides, parsed.base);

  await fs.mkdir(path.dirname(path.resolve(targetPath)), { recursive: true });
  await fs.writeFile(targetPath, content, 'utf8');

  const withNotesCount = slides.filter((s) => s.notes && s.notes.trim()).length;
  return {
    outPath: targetPath,
    slideCount: slides.length,
    withNotesCount,
    slides,
  };
}

/**
 * Auto-discovers a sibling transcript file (.md or .json) for a given .pptx path.
 */
export async function findTranscriptForPptx(pptxPath) {
  const parsed = path.parse(pptxPath);
  const candidates = [
    path.join(parsed.dir, `${parsed.name}.transcript.json`),
    path.join(parsed.dir, `${parsed.name}.transcript.md`),
    path.join(parsed.dir, 'transcript.json'),
    path.join(parsed.dir, 'transcript.md'),
  ];
  for (const candidate of candidates) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      // continue
    }
  }
  return null;
}

/**
 * Loads slide transcripts either from an external transcript file or from .pptx speaker notes.
 */
export async function loadTranscript(pptxPath, transcriptPath = null) {
  const pptxSlides = await inspectPptx(pptxPath);
  let resolvedTranscriptPath = transcriptPath;
  let source = 'pptx-notes';

  if (!resolvedTranscriptPath) {
    resolvedTranscriptPath = await findTranscriptForPptx(pptxPath);
  }

  let fileSettings = {};
  const externalMap = new Map();

  if (resolvedTranscriptPath) {
    const raw = await fs.readFile(resolvedTranscriptPath, 'utf8');
    const ext = path.extname(resolvedTranscriptPath).toLowerCase();
    const parsed = ext === '.json' ? parseTranscriptJson(raw) : parseTranscriptMarkdown(raw);
    fileSettings = parsed.settings || {};
    for (const item of parsed.slides) {
      externalMap.set(item.index, item);
    }
    source = `file:${resolvedTranscriptPath}`;
  }

  const mergedSlides = pptxSlides.map((s) => {
    const extItem = externalMap.get(s.index);
    return {
      index: s.index,
      title: extItem?.title || s.title,
      snippet: s.snippet,
      text: extItem ? extItem.text : (s.notes || '').trim(),
      duration: extItem?.duration ?? null,
    };
  });

  return {
    source,
    transcriptPath: resolvedTranscriptPath,
    settings: fileSettings,
    slides: mergedSlides,
  };
}
