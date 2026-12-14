import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { detectKeynoteApp, isKeynoteFile } from './keynote.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXPORT_PS1 = path.resolve(__dirname, '..', 'export-slides.ps1');

function runProcess(command, args, { onLine } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      stdout += text;
      if (onLine) {
        for (const line of text.split(/\r?\n/)) {
          if (line.trim()) onLine(line.trim());
        }
      }
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        reject(new Error(`${command} 執行失敗 (exit ${code}): ${stderr.trim() || stdout.trim()}`));
      }
    });
  });
}

async function listSlideImagesInDir(dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const images = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isFile() && /\.(png|jpe?g|webp)$/i.test(entry.name)) {
      images.push(full);
    } else if (entry.isDirectory() && !entry.name.startsWith('.')) {
      // PowerPoint for Mac sometimes exports Slide1.PNG into a nested folder
      const nested = await fs.readdir(full, { withFileTypes: true });
      for (const n of nested) {
        if (n.isFile() && /\.(png|jpe?g|webp)$/i.test(n.name)) {
          images.push(path.join(full, n.name));
        }
      }
    }
  }
  images.sort((a, b) =>
    path.basename(a).localeCompare(path.basename(b), undefined, { numeric: true, sensitivity: 'base' })
  );
  return images;
}

/**
 * Normalizes exported slide images into slidesDir/slide-001.png, slide-002.png, ...
 */
async function normalizeSlideImages(slidesDir, rawImages) {
  const tempDir = path.join(slidesDir, '.norm-tmp');
  await fs.mkdir(tempDir, { recursive: true });
  const moved = [];
  for (let i = 0; i < rawImages.length; i++) {
    const ext = path.extname(rawImages[i]).toLowerCase() || '.png';
    const tmpTarget = path.join(tempDir, `slide-${String(i + 1).padStart(3, '0')}${ext}`);
    await fs.rename(rawImages[i], tmpTarget);
    moved.push(tmpTarget);
  }
  const finalImages = [];
  for (const tmpFile of moved) {
    const finalPath = path.join(slidesDir, path.basename(tmpFile));
    await fs.rename(tmpFile, finalPath);
    finalImages.push(finalPath);
  }
  await fs.rm(tempDir, { recursive: true, force: true });
  return finalImages;
}

async function exists(p) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function exportMacKeynote(pptxPath, slidesDir, appPath = '/Applications/Keynote.app') {
  const escapedApp = appPath.replace(/"/g, '\\"');
  const absPptx = path.resolve(pptxPath);
  const pdfTmpDir = path.resolve(slidesDir, '.keynote-pdf-tmp');
  await fs.mkdir(pdfTmpDir, { recursive: true });
  const tempPdfPath = path.resolve(pdfTmpDir, `export-${Date.now()}-${process.pid}.pdf`);

  // Exporting as slide images from Keynote uses 1x point size (often 960x540 for PowerPoint slides),
  // which looks blurry when upscaled to 1080p. Export vector PDF at Best quality and rasterize at 1920px.
  const script = `
on run argv
  set pptxFile to POSIX file (item 1 of argv)
  set outPdfFile to POSIX file (item 2 of argv)
  set targetPosix to item 1 of argv
  tell application "${escapedApp}"
    set wasOpen to false
    set doc to missing value
    repeat with d in documents
      try
        if (POSIX path of (file of d as alias)) is targetPosix then
          set doc to d
          set wasOpen to true
          exit repeat
        end if
      end try
    end repeat
    if doc is missing value then
      set doc to open pptxFile
    end if
    export doc to outPdfFile as PDF with properties {PDF image quality:Best}
    if not wasOpen then
      close doc saving no
    end if
  end tell
end run
`;
  try {
    await runProcess('osascript', ['-e', script, absPptx, tempPdfPath]);
    const stat = await fs.stat(tempPdfPath).catch(() => null);
    if (!stat || stat.size === 0) {
      throw new Error('Keynote 未產出 PDF 檔案');
    }
    await convertPdfToPngMac(tempPdfPath, slidesDir, 1920);
  } finally {
    await fs.rm(pdfTmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function convertPdfToPngMac(pdfPath, slidesDir, targetWidth = 1920) {
  const jxaScript = `
ObjC.import("Foundation");
ObjC.import("AppKit");
ObjC.import("PDFKit");
ObjC.import("CoreGraphics");

function run(argv) {
  const pdfPath = argv[0];
  const outDir = argv[1];
  const targetWidth = Number(argv[2] || 1920);

  const url = $.NSURL.fileURLWithPath(pdfPath);
  const doc = $.PDFDocument.alloc.initWithURL(url);
  if (!doc || doc.isNil()) {
    throw new Error("無法開啟 PDF：" + pdfPath);
  }

  const count = doc.pageCount;
  for (let i = 0; i < count; i++) {
    const page = doc.pageAtIndex(i);
    const bounds = page.boundsForBox($.kPDFDisplayBoxMediaBox);
    const pw = bounds.size.width;
    const ph = bounds.size.height;
    const scale = targetWidth / pw;
    const w = Math.round(pw * scale);
    const h = Math.round(ph * scale);

    const rep = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(
      null, w, h, 8, 4, true, false, $.NSCalibratedRGBColorSpace, 0, 0
    );
    const ctx = $.NSGraphicsContext.graphicsContextWithBitmapImageRep(rep);
    $.NSGraphicsContext.saveGraphicsState;
    $.NSGraphicsContext.setCurrentContext(ctx);
    ctx.imageInterpolation = $.NSImageInterpolationHigh;

    $.NSColor.whiteColor.setFill;
    $.NSRectFill($.NSMakeRect(0, 0, w, h));

    const cgCtx = ctx.CGContext;
    $.CGContextScaleCTM(cgCtx, scale, scale);
    $.CGContextTranslateCTM(cgCtx, -bounds.origin.x, -bounds.origin.y);
    page.drawWithBoxToContext($.kPDFDisplayBoxMediaBox, cgCtx);

    $.NSGraphicsContext.restoreGraphicsState;

    const pngData = rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({}));
    const num = String(i + 1).padStart(3, "0");
    const outPath = outDir + "/slide-" + num + ".png";
    pngData.writeToFileAtomically(outPath, true);
  }
  return "CONVERTED=" + count;
}
`;
  await runProcess('osascript', [
    '-l',
    'JavaScript',
    '-e',
    jxaScript,
    path.resolve(pdfPath),
    path.resolve(slidesDir),
    String(targetWidth),
  ]);
}

async function exportMacPowerPoint(pptxPath, slidesDir) {
  // PowerPoint for Mac's AppleScript `save as PNG` silently writes nothing on modern Office,
  // and `save as PDF` fails silently when the HFS output path contains non-ASCII characters.
  // Export to a pure-ASCII temporary PDF path, then rasterize to 1920px PNG via native macOS PDFKit.
  const absPptx = path.resolve(pptxPath);
  const pptxBaseName = path.basename(absPptx);
  const workspaceTmpBase = path.resolve(slidesDir, '..', '..', '.ppt-pdf-tmp');
  const isAsciiPath = (p) => /^[\x20-\x7E]+$/.test(p);
  const pdfTmpDir = isAsciiPath(workspaceTmpBase)
    ? workspaceTmpBase
    : path.join(os.tmpdir(), 'pptx-auto-video-pdf-tmp');

  await fs.mkdir(pdfTmpDir, { recursive: true });
  const tempPdfPath = path.join(pdfTmpDir, `export-${Date.now()}-${process.pid}.pdf`);

  const script = `
on run argv
  set pptxFile to POSIX file (item 1 of argv)
  set outPdfHfs to (POSIX file (item 2 of argv)) as text
  set targetName to item 3 of argv
  tell application "Microsoft PowerPoint"
    set wasOpen to false
    set pres to missing value
    repeat with i from 1 to (count of presentations)
      set p to presentation i
      try
        if (name of p) is targetName then
          set pres to p
          set wasOpen to true
          exit repeat
        end if
      end try
    end repeat
    if pres is missing value then
      open pptxFile
      delay 1
      set pres to active presentation
    end if
    save pres in outPdfHfs as save as PDF
    if not wasOpen then
      close pres saving no
    end if
  end tell
end run
`;

  try {
    await runProcess('osascript', ['-e', script, absPptx, tempPdfPath, pptxBaseName]);
    const stat = await fs.stat(tempPdfPath).catch(() => null);
    if (!stat || stat.size === 0) {
      throw new Error('Microsoft PowerPoint 未產出 PDF 檔案（請確認已授予自動化／檔案存取權限）');
    }
    await convertPdfToPngMac(tempPdfPath, slidesDir, 1920);
  } finally {
    await fs.rm(tempPdfPath, { force: true }).catch(() => {});
    const remaining = await fs.readdir(pdfTmpDir).catch(() => []);
    if (remaining.length === 0) {
      await fs.rm(pdfTmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

/**
 * Exports all slides from a .pptx to 1920x1080 PNG files.
 * Supports:
 * 1. Manual pre-exported slides directory (`slidesDirOverride`)
 * 2. Windows PowerPoint COM automation (default on Windows, pixel-perfect)
 * 3. LibreOffice headless fallback
 * Uses mtime+size caching so unchanged .pptx files don't re-export on every render.
 */
export async function exportSlides({
  pptxPath,
  slidesDir,
  expectedCount,
  slidesDirOverride = null,
  force = false,
  onProgress = () => {},
}) {
  if (slidesDirOverride) {
    const manualImages = await listSlideImagesInDir(slidesDirOverride);
    if (manualImages.length === 0) {
      throw new Error(`指定的投影片圖片資料夾內找不到任何 PNG/JPG 圖片：${slidesDirOverride}`);
    }
    return {
      method: 'manual',
      cached: true,
      images: manualImages,
    };
  }

  await fs.mkdir(slidesDir, { recursive: true });
  const metaPath = path.join(slidesDir, '.export-meta.json');
  const pptxStat = await fs.stat(pptxPath);
  const signature = `${pptxStat.size}:${Math.floor(pptxStat.mtimeMs)}`;

  if (!force) {
    try {
      const meta = JSON.parse(await fs.readFile(metaPath, 'utf8'));
      if (meta.signature === signature) {
        const existing = await listSlideImagesInDir(slidesDir);
        if (existing.length > 0 && (!expectedCount || existing.length === expectedCount)) {
          onProgress({ type: 'export', status: 'cached', count: existing.length });
          return {
            method: meta.method || 'powerpoint-com',
            cached: true,
            images: existing,
          };
        }
      }
    } catch {
      // cache miss
    }
  }

  // Clean old slide PNGs before exporting
  const oldFiles = await fs.readdir(slidesDir);
  for (const f of oldFiles) {
    if (/^slide-\d+\.png$/i.test(f)) {
      await fs.unlink(path.join(slidesDir, f));
    }
  }

  const isKeynote = isKeynoteFile(pptxPath);

  // Strategy 1: Windows PowerPoint COM automation
  if (process.platform === 'win32' && !isKeynote) {
    try {
      onProgress({ type: 'export', status: 'running', method: 'powerpoint-com' });
      await runProcess(
        'powershell.exe',
        [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          EXPORT_PS1,
          '-PptxPath',
          path.resolve(pptxPath),
          '-OutputDir',
          path.resolve(slidesDir),
          '-Width',
          '1920',
          '-Height',
          '1080',
        ],
        {
          onLine: (line) => {
            const m = /^EXPORTED=(\d+)\/(\d+)$/.exec(line);
            if (m) {
              onProgress({
                type: 'export',
                status: 'progress',
                current: parseInt(m[1], 10),
                total: parseInt(m[2], 10),
              });
            }
          },
        }
      );

      const images = await listSlideImagesInDir(slidesDir);
      if (images.length > 0) {
        await fs.writeFile(
          metaPath,
          JSON.stringify({ signature, method: 'powerpoint-com', count: images.length }, null, 2),
          'utf8'
        );
        onProgress({ type: 'export', status: 'done', count: images.length });
        return { method: 'powerpoint-com', cached: false, images };
      }
    } catch (ppErr) {
      onProgress({
        type: 'export',
        status: 'warn',
        message: `PowerPoint COM 匯出失敗，嘗試 LibreOffice 備援：${ppErr.message}`,
      });
    }
  }

  // Strategy 2: macOS native Keynote / Microsoft PowerPoint via AppleScript
  if (process.platform === 'darwin') {
    const detectedKeynotePath = await detectKeynoteApp();
    if (isKeynote && !detectedKeynotePath) {
      throw new Error('處理 .key 簡報檔需要在 macOS 上安裝 Keynote（或 Keynote Creator Studio）。');
    }

    const macStrategies = [
      ...(detectedKeynotePath
        ? [
            {
              name: 'macos-keynote',
              appPath: detectedKeynotePath,
              fn: (p, d) => exportMacKeynote(p, d, detectedKeynotePath),
            },
          ]
        : []),
      ...(!isKeynote
        ? [
            {
              name: 'macos-powerpoint',
              appPath: '/Applications/Microsoft PowerPoint.app',
              fn: exportMacPowerPoint,
            },
          ]
        : []),
    ];

    for (const strat of macStrategies) {
      if (!(await exists(strat.appPath))) continue;
      try {
        onProgress({ type: 'export', status: 'running', method: strat.name });
        await strat.fn(pptxPath, slidesDir);
        const rawImages = await listSlideImagesInDir(slidesDir);
        if (rawImages.length > 0) {
          const images = await normalizeSlideImages(slidesDir, rawImages);
          await fs.writeFile(
            metaPath,
            JSON.stringify({ signature, method: strat.name, count: images.length }, null, 2),
            'utf8'
          );
          onProgress({ type: 'export', status: 'done', count: images.length });
          return { method: strat.name, cached: false, images };
        }
      } catch (macErr) {
        onProgress({
          type: 'export',
          status: 'warn',
          message: `${strat.name} 匯出失敗，嘗試下一個方式：${macErr.message}`,
        });
      }
    }
  }

  // Strategy 3: LibreOffice headless fallback (+ pdftoppm for multi-slide PDF->PNG)
  try {
    onProgress({ type: 'export', status: 'running', method: 'libreoffice' });
    const pdfDir = path.join(slidesDir, '.pdf-tmp');
    await fs.mkdir(pdfDir, { recursive: true });
    await runProcess('soffice', [
      '--headless',
      '--convert-to',
      'pdf',
      '--outdir',
      path.resolve(pdfDir),
      path.resolve(pptxPath),
    ]);
    const pdfFiles = (await fs.readdir(pdfDir)).filter((f) => f.toLowerCase().endsWith('.pdf'));
    if (pdfFiles.length > 0) {
      const pdfPath = path.join(pdfDir, pdfFiles[0]);
      try {
        if (process.platform === 'darwin') {
          await convertPdfToPngMac(pdfPath, slidesDir, 1920);
        } else {
          await runProcess('pdftoppm', ['-png', '-r', '150', pdfPath, path.join(slidesDir, 'slide')]);
        }
      } finally {
        await fs.rm(pdfDir, { recursive: true, force: true });
      }
    } else {
      await fs.rm(pdfDir, { recursive: true, force: true });
    }

    const rawImages = await listSlideImagesInDir(slidesDir);
    if (rawImages.length > 0) {
      const images = await normalizeSlideImages(slidesDir, rawImages);
      await fs.writeFile(
        metaPath,
        JSON.stringify({ signature, method: 'libreoffice', count: images.length }, null, 2),
        'utf8'
      );
      onProgress({ type: 'export', status: 'done', count: images.length });
      return { method: 'libreoffice', cached: false, images };
    }
  } catch {
    // fall through
  }

  throw new Error(
    '無法自動匯出投影片圖片（Windows 需 Microsoft PowerPoint；macOS 需內建 Keynote 或 PowerPoint；亦可安裝 LibreOffice + poppler）。您也可以先手動將投影片匯出為 PNG 資料夾，再使用 --slides-dir <資料夾> 參數。'
  );
}
