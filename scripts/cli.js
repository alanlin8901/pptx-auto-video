#!/usr/bin/env node
import path from 'node:path';
import fs from 'node:fs/promises';
import {
  DEFAULT_CONFIG,
  extractTranscriptFile,
  formatTranscriptJson,
  formatTranscriptMarkdown,
  loadTranscript,
} from './lib/transcript.js';
import { writeNotesToPptx } from './lib/pptx.js';
import { GEMINI_TTS_MODELS, GEMINI_VOICES, TAIWAN_VOICES } from './lib/tts.js';
import { getProjectWorkDir, runPipeline } from './lib/pipeline.js';
import { exportSlides } from './lib/slides-export.js';
import { draftSlideFromImage, resolveApiKey } from './lib/ai-draft.js';

function parseArgs(argv) {
  const positionals = [];
  const flags = {};

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const eqIdx = arg.indexOf('=');
      if (eqIdx !== -1) {
        flags[arg.slice(2, eqIdx)] = arg.slice(eqIdx + 1);
      } else {
        const key = arg.slice(2);
        const next = argv[i + 1];
        if (next && !next.startsWith('--')) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positionals.push(arg);
    }
  }
  return { positionals, flags };
}

function formatDuration(seconds) {
  const mins = Math.floor(seconds / 60);
  const secs = (seconds % 60).toFixed(1);
  return mins > 0 ? `${mins} 分 ${secs} 秒` : `${secs} 秒`;
}

function printHelp() {
  console.log(`
PPTX Auto Video — 做好的 .pptx 上逐字稿 → AI 自動配音 → 轉檔 1080p MP4

用法：
  1. 抽出逐字稿範本（支援 .md 或 .json）：
     npm.cmd run extract -- <簡報.pptx> [--format md|json] [--out <輸出檔>]

  2. AI 自動看投影片圖片生成逐字稿（支援 Gemini / OpenAI / Ollama 本機）：
     npm.cmd run draft -- <簡報.pptx> [--provider gemini|openai] [--model <模型>] [--api-key <金鑰>] [--base-url <網址>] [--style teaching|concise|storytelling] [--only-empty] [--slides 1-3]

  3. 一鍵配音並轉檔成 1080p MP4：
     npm.cmd run render -- <簡報.pptx> [選項]
       --transcript <路徑>    指定外部逐字稿檔（未指定時會自動偵測同目錄 .transcript.md/.json，否則讀取 PPT 備忘稿）
       --tts-provider <引擎>  edge（免費微軟，預設）或 gemini（Google Gemini 3.8 Flash TTS）
       --tts-model <模型>     Gemini TTS 模型（預設 gemini-3.8-flash-tts）
       --tts-style <語氣>     Gemini TTS 語氣指示（預設為自然台灣大學講師口吻）
       --api-key <金鑰>       Gemini API Key（未填時自動讀取專案根目錄 .env 的 GEMINI_API_KEY）
       --voice <語音ID>       台灣語音（Edge 預設 zh-TW-HsiaoChenNeural；Gemini 預設 Kore）
       --rate <語速>          例如 "+0%"、"-10%"、"+15%"（預設 "+0%"）
       --volume <音量>        例如 "+0%"、"+10%"（預設 "+0%"）
       --pad-start <秒>       每頁開頭緩衝停頓秒數（預設 0.3）
       --pad-end <秒>         每頁結尾緩衝停頓秒數（預設 0.5）
       --silent <秒>          無逐字稿頁面的靜音停留秒數（預設 2.5）
       --slides <頁碼>        只轉檔指定頁碼（測試用，例如 "1,2,3" 或 "1-3"）
       --slides-dir <資料夾>  使用手動匯出的投影片圖片資料夾（跳過 PowerPoint 匯出）
       --out <輸出.mp4>       自訂輸出 MP4 路徑（預設 output/<簡報名>.mp4）
       --no-srt               不產生 .srt 字幕檔
       --force                忽略快取，全部重新配音與轉檔

  3. 將外部逐字稿寫回 .pptx 備忘稿：
     npm.cmd run write-notes -- <簡報.pptx> --transcript <逐字稿檔> [--out <新簡報.pptx>]

  4. 查看內建台灣中文語音清單：
     npm.cmd run voices

  5. 啟動本機網頁操作介面：
     npm.cmd run ui
`);
}

function parseSlideSelection(spec) {
  if (!spec || typeof spec !== 'string') return null;
  const set = new Set();
  for (const part of spec.split(',')) {
    const trimmed = part.trim();
    const rangeMatch = /^(\d+)\s*-\s*(\d+)$/.exec(trimmed);
    if (rangeMatch) {
      const start = parseInt(rangeMatch[1], 10);
      const end = parseInt(rangeMatch[2], 10);
      for (let n = Math.min(start, end); n <= Math.max(start, end); n++) set.add(n);
    } else if (/^\d+$/.test(trimmed)) {
      set.add(parseInt(trimmed, 10));
    }
  }
  return [...set].sort((a, b) => a - b);
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (!command || command === 'help' || command === '--help' || command === '-h') {
    printHelp();
    return;
  }

  const { positionals, flags } = parseArgs(rest);

  if (command === 'voices') {
    console.log('\n內建免費微軟台灣中文語音（Microsoft Edge TTS）：\n');
    for (const v of TAIWAN_VOICES) {
      console.log(`  ${v.id.padEnd(26)} ${v.name}`);
    }
    console.log('\nGoogle Gemini TTS 模型（--tts-provider gemini）：\n');
    for (const m of GEMINI_TTS_MODELS) {
      console.log(`  ${m.id.padEnd(32)} ${m.name}`);
    }
    console.log('\nGoogle Gemini TTS 語音（--voice）：\n');
    for (const v of GEMINI_VOICES) {
      console.log(`  ${v.id.padEnd(14)} ${v.name}`);
    }
    console.log('');
    return;
  }

  if (command === 'extract') {
    const pptxPath = positionals[0];
    if (!pptxPath) {
      console.error('錯誤：請提供 .pptx 檔案路徑，例如：npm.cmd run extract -- input/slides.pptx');
      process.exit(1);
    }
    const format = typeof flags.format === 'string' ? flags.format : 'md';
    const outPath = typeof flags.out === 'string' ? flags.out : undefined;

    const result = await extractTranscriptFile(pptxPath, { format, outPath });
    console.log(`\n✅ 已抽出 ${result.slideCount} 頁投影片（其中 ${result.withNotesCount} 頁已有備忘稿）`);
    console.log(`📄 逐字稿檔案：${path.resolve(result.outPath)}`);
    console.log(`\n下一步：編輯上述逐字稿後，執行：`);
    console.log(`  npm.cmd run render -- "${pptxPath}" --transcript "${result.outPath}"\n`);
    return;
  }

  if (command === 'draft') {
    const pptxPath = positionals[0];
    if (!pptxPath) {
      console.error('錯誤：請提供 .pptx 檔案路徑，例如：npm.cmd run draft -- input/slides.pptx');
      process.exit(1);
    }

    const provider = typeof flags.provider === 'string' ? flags.provider : 'gemini';
    const model = typeof flags.model === 'string' ? flags.model : undefined;
    const baseUrl = typeof flags['base-url'] === 'string' ? flags['base-url'] : undefined;
    const style = typeof flags.style === 'string' ? flags.style : 'teaching';
    const customPrompt = typeof flags.prompt === 'string' ? flags.prompt : '';
    const onlyEmpty = Boolean(flags['only-empty']);
    const onlySlides = parseSlideSelection(flags.slides);
    const apiKey = await resolveApiKey(provider, typeof flags['api-key'] === 'string' ? flags['api-key'] : '');

    const loaded = await loadTranscript(pptxPath);
    const dirs = getProjectWorkDir(path.resolve(pptxPath));
    console.log(`\n✨ 開始使用 AI（${provider}${model ? ` / ${model}` : ''}）看圖產生逐字稿...`);

    const exported = await exportSlides({
      pptxPath: path.resolve(pptxPath),
      slidesDir: dirs.slidesDir,
      expectedCount: loaded.slides.length,
    });
    console.log(`🖼️  已備妥 ${exported.images.length} 張投影片圖片\n`);

    const allowedSet = onlySlides ? new Set(onlySlides) : null;
    let prevText = '';
    let generatedCount = 0;

    for (let i = 0; i < loaded.slides.length; i++) {
      const slide = loaded.slides[i];
      const existing = (slide.text || '').trim();
      if (allowedSet && !allowedSet.has(slide.index)) {
        prevText = existing || prevText;
        continue;
      }
      if (onlyEmpty && existing) {
        console.log(`⏭️  [第 ${slide.index} 頁] 已有逐字稿，略過`);
        prevText = existing;
        continue;
      }

      const imgPath = exported.images[slide.index - 1] || exported.images[i];
      process.stdout.write(`🤖 [第 ${slide.index}/${loaded.slides.length} 頁] AI 撰寫中...`);
      const text = await draftSlideFromImage({
        imagePath: imgPath,
        slideIndex: slide.index,
        totalSlides: loaded.slides.length,
        previousText: prevText,
        provider,
        model,
        apiKey,
        baseUrl,
        style,
        customPrompt,
      });
      slide.text = text;
      slide.notes = text;
      prevText = text;
      generatedCount++;
      console.log(` 完成（${text.length} 字）`);
    }

    const format = typeof flags.format === 'string' && flags.format.toLowerCase() === 'json' ? 'json' : 'md';
    const parsed = path.parse(pptxPath);
    const outPath = typeof flags.out === 'string' ? flags.out : path.join(parsed.dir, `${parsed.name}.transcript.${format}`);
    const cfg = { ...DEFAULT_CONFIG, ...(loaded.settings || {}) };
    const content =
      format === 'json'
        ? formatTranscriptJson(loaded.slides, parsed.base, cfg)
        : formatTranscriptMarkdown(loaded.slides, parsed.base, cfg);
    await fs.writeFile(outPath, content, 'utf8');

    console.log(`\n✅ 已完成 ${generatedCount} 頁 AI 逐字稿生成！`);
    console.log(`📄 逐字稿檔案：${path.resolve(outPath)}\n`);
    return;
  }

  if (command === 'write-notes') {
    const pptxPath = positionals[0];
    const transcriptPath = typeof flags.transcript === 'string' ? flags.transcript : positionals[1];
    if (!pptxPath || !transcriptPath) {
      console.error('錯誤：請提供 .pptx 與 --transcript <逐字稿檔>');
      process.exit(1);
    }
    const loaded = await loadTranscript(pptxPath, transcriptPath);
    const outPptx = typeof flags.out === 'string' ? flags.out : pptxPath;
    const res = await writeNotesToPptx(pptxPath, loaded.slides, outPptx);
    console.log(`\n✅ 已將 ${res.updatedCount} 頁逐字稿寫入簡報備忘稿：${path.resolve(res.outputPath)}\n`);
    return;
  }

  if (command === 'render') {
    const pptxPath = positionals[0];
    if (!pptxPath) {
      console.error('錯誤：請提供 .pptx 檔案路徑，例如：npm.cmd run render -- input/slides.pptx');
      process.exit(1);
    }

    console.log(`\n🎬 開始處理簡報：${pptxPath}`);
    const onlySlides = parseSlideSelection(flags.slides);

    const res = await runPipeline({
      pptxPath,
      transcriptPath: typeof flags.transcript === 'string' ? flags.transcript : null,
      outputMp4: typeof flags.out === 'string' ? flags.out : null,
      ttsProvider: typeof flags['tts-provider'] === 'string' ? flags['tts-provider'] : undefined,
      ttsModel: typeof flags['tts-model'] === 'string' ? flags['tts-model'] : undefined,
      ttsStyle: typeof flags['tts-style'] === 'string' ? flags['tts-style'] : undefined,
      apiKey: typeof flags['api-key'] === 'string' ? flags['api-key'] : undefined,
      voice: typeof flags.voice === 'string' ? flags.voice : undefined,
      rate: typeof flags.rate === 'string' ? flags.rate : undefined,
      volume: typeof flags.volume === 'string' ? flags.volume : undefined,
      padStart: flags['pad-start'] !== undefined ? Number(flags['pad-start']) : undefined,
      padEnd: flags['pad-end'] !== undefined ? Number(flags['pad-end']) : undefined,
      silentDuration: flags.silent !== undefined ? Number(flags.silent) : undefined,
      generateSrt: !flags['no-srt'],
      slidesDirOverride: typeof flags['slides-dir'] === 'string' ? flags['slides-dir'] : null,
      onlySlides,
      force: Boolean(flags.force),
      forceSlides: Boolean(flags['force-slides']),
      onProgress: (ev) => {
        if (ev.type === 'init') {
          console.log(`   逐字稿來源：${ev.source}`);
          console.log(`   處理頁數：${ev.selectedSlides} / ${ev.totalSlides} 頁`);
          console.log(`   配音設定：${ev.voice} | 語速 ${ev.rate} | 音量 ${ev.volume}\n`);
        } else if (ev.type === 'export') {
          if (ev.status === 'cached') {
            console.log(`🖼️  投影片圖片：命中快取（共 ${ev.count} 張 1080p PNG）`);
          } else if (ev.status === 'running') {
            console.log(`🖼️  正在匯出 1080p 投影片圖片（方式：${ev.method}）...`);
          } else if (ev.status === 'progress') {
            process.stdout.write(`\r   匯出進度：${ev.current}/${ev.total} 頁`);
          } else if (ev.status === 'done') {
            console.log(`\n   ✅ 完成匯出 ${ev.count} 張 1080p PNG\n`);
          } else if (ev.status === 'warn') {
            console.warn(`\n   ⚠️ ${ev.message}`);
          }
        } else if (ev.type === 'tts') {
          if (ev.status === 'cached') {
            console.log(`🎙️  [第 ${ev.index} 頁] 命中語音快取 (${ev.current}/${ev.total})`);
          } else if (ev.status === 'silent') {
            console.log(`🔇 [第 ${ev.index} 頁] 無逐字稿，使用靜音停留 (${ev.current}/${ev.total})`);
          } else if (ev.status === 'generating') {
            process.stdout.write(`🎙️  [第 ${ev.index} 頁] 正在 AI 配音 (${ev.current}/${ev.total})...`);
          } else if (ev.status === 'done') {
            console.log(' 完成');
          }
        } else if (ev.type === 'segment') {
          if (ev.status === 'cached') {
            console.log(`🎞️  [第 ${ev.index} 頁] 命中影片片段快取（${ev.duration.toFixed(1)}s）`);
          } else if (ev.status === 'rendering') {
            process.stdout.write(`🎞️  [第 ${ev.index} 頁] 合成 1080p 片段（${ev.duration.toFixed(1)}s）...`);
          } else if (ev.status === 'done') {
            console.log(' 完成');
          }
        } else if (ev.type === 'concat') {
          if (ev.status === 'running') {
            console.log(`\n🔗 正在串接 ${ev.count} 個片段成最終 1080p MP4...`);
          }
        }
      },
    });

    console.log(`\n🎉 轉檔完成！`);
    console.log(`   📹 影片檔案：${res.outputMp4Path}`);
    if (res.outputSrtPath) {
      console.log(`   📝 字幕檔案：${res.outputSrtPath}`);
    }
    console.log(`   🎧 單頁音檔：${res.audioDir}`);
    console.log(`   ⏱️  影片總長：${formatDuration(res.totalDuration)}\n`);
    return;
  }

  console.error(`未知指令：${command}`);
  printHelp();
  process.exit(1);
}

main().catch((err) => {
  console.error(`\n❌ 執行失敗：${err.message}`);
  process.exit(1);
});
