import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';

const KEYNOTE_APP_CANDIDATES = [
  '/Applications/Keynote.app',
  '/Applications/Keynote Creator Studio.app',
];

function runOsascript(args) {
  return new Promise((resolve, reject) => {
    const child = spawn('osascript', args, {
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
        reject(new Error(`Keynote AppleScript 執行失敗 (exit ${code}): ${stderr.trim() || stdout.trim()}`));
      }
    });
  });
}

async function exists(p) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * Finds installed Keynote app path on macOS (supports both classic Keynote.app and Keynote Creator Studio.app).
 */
export async function detectKeynoteApp() {
  if (process.platform !== 'darwin') return null;
  for (const candidate of KEYNOTE_APP_CANDIDATES) {
    if (await exists(candidate)) return candidate;
  }
  return null;
}

export function isKeynoteFile(filePath) {
  return path.extname(String(filePath || '')).toLowerCase() === '.key';
}

export function isSupportedDeckFile(filePath) {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  return ext === '.pptx' || ext === '.key';
}

/**
 * Inspects a .key presentation via macOS Keynote AppleScript,
 * returning slide index, title, snippet, and presenter notes.
 */
export async function inspectKeynote(keyPath) {
  const appPath = await detectKeynoteApp();
  if (!appPath) {
    throw new Error('處理 .key 簡報檔需要在 macOS 上安裝 Keynote（或 Keynote Creator Studio）。');
  }

  const absPath = path.resolve(keyPath);
  const escapedApp = appPath.replace(/"/g, '\\"');
  const script = `
on run argv
  set keyFile to POSIX file (item 1 of argv)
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
      set doc to open keyFile
    end if
    set outText to ""
    set slideCount to count of slides of doc
    repeat with i from 1 to slideCount
      set s to slide i of doc
      set t to ""
      try
        set t to (object text of default title item of s) as text
      end try
      set n to ""
      try
        set n to (presenter notes of s) as text
      end try
      set outText to outText & "<<<SLIDE_START>>>" & (i as text) & linefeed
      set outText to outText & "<<<TITLE>>>" & t & linefeed
      set outText to outText & "<<<NOTES>>>" & n & linefeed
      set outText to outText & "<<<SLIDE_END>>>" & linefeed
    end repeat
    if not wasOpen then
      close doc saving no
    end if
    return outText
  end tell
end run
`;

  const { stdout } = await runOsascript(['-e', script, absPath]);
  const slides = [];
  const blockRegex = /<<<SLIDE_START>>>(\d+)\r?\n<<<TITLE>>>([\s\S]*?)\r?\n<<<NOTES>>>([\s\S]*?)\r?\n<<<SLIDE_END>>>/g;
  let m;
  while ((m = blockRegex.exec(stdout)) !== null) {
    const index = parseInt(m[1], 10);
    const title = m[2].replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
    const notes = m[3].replace(/\r\n/g, '\n').trim();
    slides.push({
      index,
      slidePath: `keynote:slide-${index}`,
      notesPath: null,
      title: title || `第 ${index} 頁`,
      snippet: title,
      notes,
    });
  }

  if (slides.length === 0) {
    throw new Error(`無法從 Keynote 簡報讀取投影片頁數：${path.basename(absPath)}`);
  }

  return slides;
}

/**
 * Writes presenter notes back into a .key file via macOS Keynote AppleScript.
 */
export async function writeNotesToKeynote(keyPath, notesInput) {
  const appPath = await detectKeynoteApp();
  if (!appPath) {
    throw new Error('寫回 .key 備忘稿需要在 macOS 上安裝 Keynote（或 Keynote Creator Studio）。');
  }

  const notesMap = new Map();
  if (notesInput instanceof Map) {
    for (const [k, v] of notesInput.entries()) notesMap.set(Number(k), String(v ?? ''));
  } else if (Array.isArray(notesInput)) {
    for (const item of notesInput) notesMap.set(Number(item.index), String(item.text ?? ''));
  }

  const absPath = path.resolve(keyPath);
  const escapedApp = appPath.replace(/"/g, '\\"');
  const entries = [...notesMap.entries()].sort((a, b) => a[0] - b[0]);

  // Pass index/text pairs as argv after absPath
  const argv = [absPath];
  for (const [idx, text] of entries) {
    argv.push(String(idx), text);
  }

  const script = `
on run argv
  set keyFile to POSIX file (item 1 of argv)
  set targetPosix to item 1 of argv
  set pairCount to ((count of argv) - 1) div 2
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
      set doc to open keyFile
    end if
    set totalSlides to count of slides of doc
    set updated to 0
    repeat with k from 1 to pairCount
      set idx to (item (2 * k) of argv) as integer
      set noteText to item (2 * k + 1) of argv
      if idx >= 1 and idx <= totalSlides then
        set presenter notes of slide idx of doc to noteText
        set updated to updated + 1
      end if
    end repeat
    save doc
    if not wasOpen then
      close doc saving yes
    end if
    return updated as text
  end tell
end run
`;

  const { stdout } = await runOsascript(['-e', script, ...argv]);
  const updatedCount = parseInt(stdout.trim(), 10) || 0;
  return { updatedCount, outputPath: absPath };
}
