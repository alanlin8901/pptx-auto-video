const state = {
  files: [],
  voices: [],
  geminiVoices: [],
  geminiTtsModels: [],
  defaultGeminiStyle: '',
  aiMeta: { hasGeminiKey: false, hasOpenAiKey: false },
  currentFile: null,
  slides: [],
  isRendering: false,
  isDrafting: false,
  preview: {
    slideIndex: null,
    key: null,
    btnPlay: null,
    btnStop: null,
  },
};

const els = {
  fileSelect: document.getElementById('fileSelect'),
  fileUpload: document.getElementById('fileUpload'),
  btnExportSlides: document.getElementById('btnExportSlides'),
  btnAiDraftTop: document.getElementById('btnAiDraftTop'),
  btnAiDraft: document.getElementById('btnAiDraft'),
  aiProviderSelect: document.getElementById('aiProviderSelect'),
  aiApiKeyInput: document.getElementById('aiApiKeyInput'),
  aiKeyStatus: document.getElementById('aiKeyStatus'),
  aiModelInput: document.getElementById('aiModelInput'),
  aiBaseUrlWrap: document.getElementById('aiBaseUrlWrap'),
  aiBaseUrlInput: document.getElementById('aiBaseUrlInput'),
  aiStyleSelect: document.getElementById('aiStyleSelect'),
  aiOnlyEmptyCheckbox: document.getElementById('aiOnlyEmptyCheckbox'),
  ttsProviderSelect: document.getElementById('ttsProviderSelect'),
  geminiModelWrap: document.getElementById('geminiModelWrap'),
  ttsModelSelect: document.getElementById('ttsModelSelect'),
  geminiStyleWrap: document.getElementById('geminiStyleWrap'),
  ttsStyleInput: document.getElementById('ttsStyleInput'),
  voiceSelectLabel: document.getElementById('voiceSelectLabel'),
  voiceSelect: document.getElementById('voiceSelect'),
  rateRange: document.getElementById('rateRange'),
  rateLabel: document.getElementById('rateLabel'),
  padStartInput: document.getElementById('padStartInput'),
  padEndInput: document.getElementById('padEndInput'),
  silentInput: document.getElementById('silentInput'),
  volumeInput: document.getElementById('volumeInput'),
  srtCheckbox: document.getElementById('srtCheckbox'),
  forceRenderCheckbox: document.getElementById('forceRenderCheckbox'),
  btnSaveMd: document.getElementById('btnSaveMd'),
  btnWritePptx: document.getElementById('btnWritePptx'),
  btnRender: document.getElementById('btnRender'),
  deckTitle: document.getElementById('deckTitle'),
  deckMeta: document.getElementById('deckMeta'),
  globalAudioControls: document.getElementById('globalAudioControls'),
  btnGlobalPause: document.getElementById('btnGlobalPause'),
  btnGlobalStop: document.getElementById('btnGlobalStop'),
  statusBadge: document.getElementById('statusBadge'),
  slidesList: document.getElementById('slidesList'),
  progressPanel: document.getElementById('progressPanel'),
  progressBar: document.getElementById('progressBar'),
  logBox: document.getElementById('logBox'),
  resultPanel: document.getElementById('resultPanel'),
  resultVideo: document.getElementById('resultVideo'),
  resultMeta: document.getElementById('resultMeta'),
  downloadMp4: document.getElementById('downloadMp4'),
  downloadSrt: document.getElementById('downloadSrt'),
  previewAudio: document.getElementById('previewAudio'),
};

function setStatus(text) {
  els.statusBadge.textContent = text;
}

function getGeminiApiKey() {
  if (els.aiProviderSelect.value === 'gemini' && els.aiApiKeyInput.value.trim()) {
    return els.aiApiKeyInput.value.trim();
  }
  return localStorage.getItem('pptx_ai_key_gemini') || '';
}

function syncTtsProviderUi(preferredVoice = null) {
  const provider = els.ttsProviderSelect.value;
  const isGemini = provider === 'gemini';
  els.geminiModelWrap.hidden = !isGemini;
  els.geminiStyleWrap.hidden = !isGemini;
  els.voiceSelectLabel.textContent = isGemini
    ? 'Gemini 語音角色（自動使用 .env 或上方 Gemini Key）'
    : '台灣中文語音（免費 Edge TTS）';

  const list = isGemini ? state.geminiVoices : state.voices;
  els.voiceSelect.innerHTML = list
    .map((v) => `<option value="${v.id}">${v.name}</option>`)
    .join('');

  if (preferredVoice && list.some((v) => v.id === preferredVoice)) {
    els.voiceSelect.value = preferredVoice;
  } else if (list.length > 0) {
    els.voiceSelect.value = list[0].id;
  }
}

function getSettings() {
  const rateNum = Number(els.rateRange.value);
  const rate = `${rateNum >= 0 ? '+' : ''}${rateNum}%`;
  return {
    ttsProvider: els.ttsProviderSelect.value,
    ttsModel: els.ttsModelSelect.value,
    ttsStyle: els.ttsStyleInput.value.trim(),
    voice: els.voiceSelect.value,
    rate,
    volume: els.volumeInput.value.trim() || '+0%',
    padStart: Number(els.padStartInput.value) || 0,
    padEnd: Number(els.padEndInput.value) || 0,
    silentDuration: Number(els.silentInput.value) || 2.5,
  };
}

function applySettings(settings) {
  if (!settings) return;
  if (settings.ttsProvider) {
    els.ttsProviderSelect.value = settings.ttsProvider;
  }
  if (settings.ttsModel) {
    els.ttsModelSelect.value = settings.ttsModel;
  }
  if (settings.ttsStyle !== undefined) {
    els.ttsStyleInput.value = settings.ttsStyle;
  }
  syncTtsProviderUi(settings.voice || null);
  if (settings.rate) {
    const num = parseInt(String(settings.rate).replace('%', ''), 10);
    if (!Number.isNaN(num)) {
      els.rateRange.value = num;
      els.rateLabel.textContent = `${num >= 0 ? '+' : ''}${num}%`;
    }
  }
  if (settings.volume) els.volumeInput.value = settings.volume;
  if (settings.padStart !== undefined) els.padStartInput.value = settings.padStart;
  if (settings.padEnd !== undefined) els.padEndInput.value = settings.padEnd;
  if (settings.silentDuration !== undefined) els.silentInput.value = settings.silentDuration;
}

function appendLog(line) {
  els.logBox.textContent += (els.logBox.textContent ? '\n' : '') + line;
  els.logBox.scrollTop = els.logBox.scrollHeight;
}

function renderSlides() {
  els.slidesList.innerHTML = '';
  for (const slide of state.slides) {
    const card = document.createElement('div');
    card.className = 'slide-card';

    const thumb = document.createElement('div');
    thumb.className = 'slide-thumb';
    if (slide.imageUrl) {
      const img = document.createElement('img');
      img.src = `${slide.imageUrl}?t=${Date.now()}`;
      img.alt = `Slide ${slide.index}`;
      thumb.appendChild(img);
    } else {
      thumb.textContent = `第 ${slide.index} 頁\n（點擊上方「匯出投影片預覽」顯示縮圖）`;
    }

    const body = document.createElement('div');
    body.className = 'slide-body';

    const head = document.createElement('div');
    head.className = 'slide-head';

    const title = document.createElement('div');
    title.className = 'slide-title';
    title.textContent = `Slide ${slide.index} — ${slide.title || ''}`;

    const controls = document.createElement('div');
    controls.className = 'slide-controls';

    const charCount = document.createElement('span');
    charCount.className = 'char-count';
    charCount.textContent = `${(slide.text || '').trim().length} 字`;

    const btnAiOne = document.createElement('button');
    btnAiOne.className = 'btn btn-secondary btn-sm';
    btnAiOne.textContent = '✨ AI 寫這頁';
    btnAiOne.addEventListener('click', () => runAiDraft({ slideIndex: slide.index }));

    const btnPreview = document.createElement('button');
    btnPreview.className = 'btn btn-secondary btn-sm';
    btnPreview.textContent = '▶ 試聽配音';

    const btnStop = document.createElement('button');
    btnStop.className = 'btn btn-secondary btn-sm';
    btnStop.textContent = '⏹ 停止';
    btnStop.hidden = true;
    btnStop.addEventListener('click', () => stopPreviewAudio());

    btnPreview.addEventListener('click', () => previewSlideTts(slide, btnPreview, btnStop));

    controls.append(charCount, btnAiOne, btnPreview, btnStop);
    head.append(title, controls);

    const textarea = document.createElement('textarea');
    textarea.className = 'slide-textarea';
    textarea.dataset.slideIndex = String(slide.index);
    textarea.placeholder = '輸入此頁旁白逐字稿（留空則靜音停留預設秒數）...';
    textarea.value = slide.text || '';
    textarea.addEventListener('input', () => {
      slide.text = textarea.value;
      charCount.textContent = `${slide.text.trim().length} 字`;
    });

    card.dataset.slideIndex = String(slide.index);
    body.append(head, textarea);
    card.append(thumb, body);
    els.slidesList.appendChild(card);
  }
}

function syncPreviewUi() {
  const { slideIndex, btnPlay, btnStop } = state.preview;
  const audio = els.previewAudio;
  const active = slideIndex != null && Boolean(audio.src);

  if (!active) {
    els.globalAudioControls.hidden = true;
    return;
  }

  els.globalAudioControls.hidden = false;
  if (audio.paused) {
    if (btnPlay) {
      btnPlay.textContent = '▶ 繼續試聽';
      btnPlay.classList.add('btn-playing');
    }
    if (btnStop) btnStop.hidden = false;
    els.btnGlobalPause.textContent = '▶ 繼續試聽';
    setStatus(`已暫停第 ${slideIndex} 頁試聽`);
  } else {
    if (btnPlay) {
      btnPlay.textContent = '⏸ 暫停';
      btnPlay.classList.add('btn-playing');
    }
    if (btnStop) btnStop.hidden = false;
    els.btnGlobalPause.textContent = '⏸ 暫停試聽';
    setStatus(`試聽第 ${slideIndex} 頁`);
  }
}

function stopPreviewAudio(updateStatus = true) {
  const audio = els.previewAudio;
  audio.pause();
  audio.currentTime = 0;
  audio.removeAttribute('src');
  audio.load();

  if (state.preview.btnPlay) {
    state.preview.btnPlay.textContent = '▶ 試聽配音';
    state.preview.btnPlay.classList.remove('btn-playing');
    state.preview.btnPlay.disabled = false;
  }
  if (state.preview.btnStop) {
    state.preview.btnStop.hidden = true;
  }
  state.preview = { slideIndex: null, key: null, btnPlay: null, btnStop: null };
  els.globalAudioControls.hidden = true;
  if (updateStatus) setStatus('已停止試聽');
}

async function toggleGlobalPreviewPause() {
  const audio = els.previewAudio;
  if (!state.preview.slideIndex || !audio.src) return;
  if (audio.paused) {
    try {
      await audio.play();
    } catch (err) {
      alert(`無法繼續播放：${err.message}`);
    }
  } else {
    audio.pause();
  }
  syncPreviewUi();
}

async function previewSlideTts(slide, btn, btnStop) {
  const text = (slide.text || '').trim();
  if (!text) {
    alert('此頁逐字稿為空，請先輸入旁白文字再試聽。');
    return;
  }

  const settings = getSettings();
  const previewKey = JSON.stringify({
    file: state.currentFile,
    slideIndex: slide.index,
    text,
    voice: settings.voice,
    rate: settings.rate,
    volume: settings.volume,
  });

  // Same slide + same text/settings: toggle pause / resume directly
  if (state.preview.key === previewKey && els.previewAudio.src) {
    if (els.previewAudio.paused) {
      try {
        await els.previewAudio.play();
      } catch (err) {
        alert(`無法繼續播放：${err.message}`);
      }
    } else {
      els.previewAudio.pause();
    }
    syncPreviewUi();
    return;
  }

  // Switching to another slide or new settings: stop current playback first
  stopPreviewAudio(false);

  btn.disabled = true;
  btn.textContent = '生成中...';
  setStatus(`生成第 ${slide.index} 頁語音...`);
  try {
    const res = await fetch('/api/preview-tts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        file: state.currentFile,
        text,
        ttsProvider: settings.ttsProvider,
        ttsModel: settings.ttsModel,
        ttsStyle: settings.ttsStyle,
        apiKey: getGeminiApiKey(),
        voice: settings.voice,
        rate: settings.rate,
        volume: settings.volume,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '試聽失敗');

    state.preview = {
      slideIndex: slide.index,
      key: previewKey,
      btnPlay: btn,
      btnStop,
    };
    els.previewAudio.src = `${data.audioUrl}?t=${Date.now()}`;
    await els.previewAudio.play();
    btn.disabled = false;
    syncPreviewUi();
  } catch (err) {
    stopPreviewAudio(false);
    setStatus('試聽失敗');
    alert(`試聽失敗：${err.message}`);
  }
}

async function loadFiles(selectRelPath = null) {
  const res = await fetch('/api/files');
  const data = await res.json();
  state.files = data.files || [];
  state.voices = data.voices || [];
  state.geminiVoices = data.geminiVoices || [];
  state.geminiTtsModels = data.geminiTtsModels || [];
  state.defaultGeminiStyle = data.defaultGeminiStyle || '';
  state.aiMeta = data.ai || { hasGeminiKey: false, hasOpenAiKey: false };
  syncAiProviderUi();

  els.ttsModelSelect.innerHTML = state.geminiTtsModels
    .map((m) => `<option value="${m.id}">${m.name}</option>`)
    .join('');
  if (!els.ttsStyleInput.value.trim() && state.defaultGeminiStyle) {
    els.ttsStyleInput.value = state.defaultGeminiStyle;
  }
  syncTtsProviderUi();

  els.fileSelect.innerHTML = '';
  if (state.files.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = '（尚無 .pptx，請上傳或放入 input/）';
    els.fileSelect.appendChild(opt);
    return;
  }

  for (const f of state.files) {
    const opt = document.createElement('option');
    opt.value = f.relPath;
    opt.textContent = `${f.relPath} (${(f.size / 1024 / 1024).toFixed(1)} MB)`;
    els.fileSelect.appendChild(opt);
  }

  const target = selectRelPath || state.currentFile || state.files[0].relPath;
  els.fileSelect.value = target;
  await inspectFile(target);
}

async function inspectFile(relPath) {
  if (!relPath) return;
  state.currentFile = relPath;
  setStatus('載入簡報中...');
  const res = await fetch(`/api/inspect?file=${encodeURIComponent(relPath)}`);
  const data = await res.json();
  if (!res.ok) {
    alert(data.error || '載入失敗');
    return;
  }

  state.slides = data.slides || [];
  applySettings(data.settings);

  els.deckTitle.textContent = `${data.baseName}.pptx（共 ${state.slides.length} 頁）`;
  els.deckMeta.textContent = data.transcriptPath
    ? `目前逐字稿來源：外部檔案 ${data.transcriptPath}`
    : `目前逐字稿來源：PPT 內建備忘稿（儲存後會建立外部 .transcript.md）`;

  renderSlides();

  if (data.videoUrl) {
    showResult(data.videoUrl, data.srtUrl, null);
  } else {
    els.resultPanel.hidden = true;
  }

  setStatus('就緒');
}

function showResult(videoUrl, srtUrl, durationSec) {
  els.resultPanel.hidden = false;
  els.resultVideo.src = videoUrl;
  els.downloadMp4.href = videoUrl;
  if (srtUrl) {
    els.downloadSrt.href = srtUrl;
    els.downloadSrt.hidden = false;
  } else {
    els.downloadSrt.hidden = true;
  }
  if (durationSec != null) {
    const mins = Math.floor(durationSec / 60);
    const secs = (durationSec % 60).toFixed(1);
    els.resultMeta.textContent = `影片總長：${mins > 0 ? `${mins} 分 ` : ''}${secs} 秒`;
  } else {
    els.resultMeta.textContent = '已載入先前轉檔完成的影片';
  }
}

async function saveTranscript(writeToPptx = false) {
  if (!state.currentFile) return;
  setStatus(writeToPptx ? '寫回 PPT 備忘稿...' : '儲存逐字稿...');
  const res = await fetch('/api/save-transcript', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      file: state.currentFile,
      format: 'md',
      writeToPptx,
      settings: getSettings(),
      slides: state.slides,
    }),
  });
  const data = await res.json();
  if (!res.ok) {
    alert(`儲存失敗：${data.error}`);
    setStatus('儲存失敗');
    return;
  }
  els.deckMeta.textContent = `已儲存至 ${data.transcriptPath}${writeToPptx ? `，並同步寫回 ${data.notesUpdated} 頁 PPT 備忘稿` : ''}`;
  setStatus('已儲存');
}

async function startRender() {
  if (!state.currentFile || state.isRendering) return;
  state.isRendering = true;
  els.btnRender.disabled = true;
  els.progressPanel.hidden = false;
  els.logBox.textContent = '';
  els.progressBar.style.width = '5%';
  setStatus('轉檔中...');

  try {
    const res = await fetch('/api/render', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        file: state.currentFile,
        settings: getSettings(),
        apiKey: getGeminiApiKey(),
        generateSrt: els.srtCheckbox.checked,
        force: els.forceRenderCheckbox.checked,
        slides: state.slides,
      }),
    });

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const total = Math.max(1, state.slides.length);

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parts = buffer.split('\n\n');
      buffer = parts.pop() || '';

      for (const block of parts) {
        const eventMatch = /^event:\s*(.+)$/m.exec(block);
        const dataMatch = /^data:\s*(.+)$/m.exec(block);
        if (!eventMatch || !dataMatch) continue;
        const event = eventMatch[1].trim();
        const data = JSON.parse(dataMatch[1]);

        if (event === 'progress') {
          if (data.type === 'init') {
            appendLog(`開始處理 ${data.selectedSlides} 頁｜語音 ${data.voice}｜語速 ${data.rate}`);
          } else if (data.type === 'export') {
            if (data.status === 'cached') {
              appendLog(`投影片圖片命中快取（${data.count} 張）`);
              els.progressBar.style.width = '25%';
            } else if (data.status === 'running') {
              appendLog(`正在匯出 1080p 投影片（${data.method}）...`);
            } else if (data.status === 'done') {
              appendLog(`完成匯出 ${data.count} 張投影片 PNG`);
              els.progressBar.style.width = '25%';
            }
          } else if (data.type === 'tts') {
            const pct = 25 + Math.round((data.current / total) * 35);
            els.progressBar.style.width = `${pct}%`;
            if (data.status === 'generating') appendLog(`[第 ${data.index} 頁] AI 配音中...`);
            if (data.status === 'cached') appendLog(`[第 ${data.index} 頁] 命中語音快取`);
            if (data.status === 'silent') appendLog(`[第 ${data.index} 頁] 靜音停留`);
          } else if (data.type === 'segment') {
            const pct = 60 + Math.round((data.current / total) * 32);
            els.progressBar.style.width = `${pct}%`;
            if (data.status === 'rendering') {
              appendLog(`[第 ${data.index} 頁] 合成 1080p 影片片段（${data.duration.toFixed(1)}s）...`);
            } else if (data.status === 'cached') {
              appendLog(`[第 ${data.index} 頁] 命中片段快取`);
            }
          } else if (data.type === 'concat') {
            els.progressBar.style.width = '95%';
            if (data.status === 'running') appendLog(`串接 ${data.count} 個片段成最終 MP4...`);
          }
        } else if (event === 'done') {
          els.progressBar.style.width = '100%';
          appendLog(`🎉 完成！輸出：${data.outputMp4Path}`);
          showResult(data.videoUrl, data.srtUrl, data.totalDuration);
          setStatus('轉檔完成');
        } else if (event === 'error') {
          appendLog(`❌ 錯誤：${data.message}`);
          setStatus('轉檔失敗');
          alert(`轉檔失敗：${data.message}`);
        }
      }
    }
  } catch (err) {
    appendLog(`❌ 錯誤：${err.message}`);
    setStatus('轉檔失敗');
  } finally {
    state.isRendering = false;
    els.btnRender.disabled = false;
  }
}

// Event bindings
els.ttsProviderSelect.addEventListener('change', () => syncTtsProviderUi());

els.rateRange.addEventListener('input', () => {
  const n = Number(els.rateRange.value);
  els.rateLabel.textContent = `${n >= 0 ? '+' : ''}${n}%`;
});

els.fileSelect.addEventListener('change', () => {
  stopPreviewAudio(false);
  inspectFile(els.fileSelect.value);
});

els.btnGlobalPause.addEventListener('click', toggleGlobalPreviewPause);
els.btnGlobalStop.addEventListener('click', () => stopPreviewAudio());
els.previewAudio.addEventListener('ended', () => {
  stopPreviewAudio(false);
  setStatus('試聽結束');
});
els.previewAudio.addEventListener('error', () => {
  if (state.preview.slideIndex != null) {
    stopPreviewAudio(false);
    setStatus('音檔播放失敗');
  }
});

els.fileUpload.addEventListener('change', async () => {
  const file = els.fileUpload.files?.[0];
  if (!file) return;
  setStatus('上傳中...');
  const buf = await file.arrayBuffer();
  const res = await fetch('/api/upload', {
    method: 'POST',
    headers: { 'x-filename': encodeURIComponent(file.name) },
    body: buf,
  });
  const data = await res.json();
  if (!res.ok) {
    alert(data.error || '上傳失敗');
    setStatus('上傳失敗');
    return;
  }
  els.fileUpload.value = '';
  await loadFiles(data.relPath);
});

els.btnExportSlides.addEventListener('click', async () => {
  if (!state.currentFile) return;
  els.btnExportSlides.disabled = true;
  setStatus('匯出投影片圖片中...');
  try {
    const res = await fetch('/api/export-slides', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ file: state.currentFile, force: true }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '匯出失敗');
    await inspectFile(state.currentFile);
    setStatus(`已匯出 ${data.count} 張投影片`);
  } catch (err) {
    alert(`匯出投影片失敗：${err.message}`);
    setStatus('匯出失敗');
  } finally {
    els.btnExportSlides.disabled = false;
  }
});

function syncAiProviderUi() {
  const provider = els.aiProviderSelect.value;
  const savedKey = localStorage.getItem(`pptx_ai_key_${provider}`) || '';
  els.aiApiKeyInput.value = savedKey;
  els.aiModelInput.placeholder = provider === 'openai' ? 'gpt-4o-mini' : 'gemini-2.5-flash';
  els.aiBaseUrlWrap.hidden = provider !== 'openai';
  els.aiBaseUrlInput.value = localStorage.getItem('pptx_ai_baseurl') || '';

  const hasEnv = provider === 'openai' ? state.aiMeta.hasOpenAiKey : state.aiMeta.hasGeminiKey;
  if (hasEnv && !savedKey) {
    els.aiKeyStatus.textContent = '（已偵測到本機 .env 金鑰，可留空）';
  } else if (savedKey) {
    els.aiKeyStatus.textContent = '（已儲存於瀏覽器）';
  } else {
    els.aiKeyStatus.textContent = '';
  }
}

async function runAiDraft({ slideIndex = null } = {}) {
  if (!state.currentFile || state.isDrafting) return;

  const provider = els.aiProviderSelect.value;
  const apiKey = els.aiApiKeyInput.value.trim();
  const baseUrl = els.aiBaseUrlInput.value.trim();
  const hasEnv = provider === 'openai' ? state.aiMeta.hasOpenAiKey : state.aiMeta.hasGeminiKey;
  const isLocal = provider === 'openai' && /^https?:\/\/(localhost|127\.0\.0\.1)/i.test(baseUrl);

  if (!apiKey && !hasEnv && !isLocal) {
    alert(
      `請先在左側「✨ AI 自動看圖產生逐字稿」貼上 ${
        provider === 'openai' ? 'OpenAI' : 'Google Gemini'
      } API Key（或在專案根目錄建立 .env 檔）。`
    );
    els.aiApiKeyInput.focus();
    return;
  }

  state.isDrafting = true;
  els.btnAiDraft.disabled = true;
  els.btnAiDraftTop.disabled = true;
  els.progressPanel.hidden = false;
  els.logBox.textContent = '';
  els.progressBar.style.width = '5%';
  setStatus(slideIndex ? `AI 撰寫第 ${slideIndex} 頁...` : 'AI 產生逐字稿中...');

  try {
    const res = await fetch('/api/ai-draft', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        file: state.currentFile,
        provider,
        apiKey,
        model: els.aiModelInput.value.trim() || undefined,
        baseUrl: baseUrl || undefined,
        style: els.aiStyleSelect.value,
        onlyEmpty: slideIndex ? false : els.aiOnlyEmptyCheckbox.checked,
        slideIndex,
        slides: state.slides,
      }),
    });

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parts = buffer.split('\n\n');
      buffer = parts.pop() || '';

      for (const block of parts) {
        const eventMatch = /^event:\s*(.+)$/m.exec(block);
        const dataMatch = /^data:\s*(.+)$/m.exec(block);
        if (!eventMatch || !dataMatch) continue;
        const event = eventMatch[1].trim();
        const data = JSON.parse(dataMatch[1]);

        if (event === 'progress') {
          if (data.type === 'export') {
            appendLog(data.message);
          } else if (data.type === 'skip') {
            appendLog(`[第 ${data.index} 頁] 已有逐字稿，略過`);
            els.progressBar.style.width = `${Math.round((data.current / data.total) * 95)}%`;
          } else if (data.type === 'drafting') {
            appendLog(`🤖 [第 ${data.index} 頁] AI 看圖撰寫旁白中...`);
            els.progressBar.style.width = `${Math.max(10, Math.round(((data.current - 0.5) / data.total) * 95))}%`;
          }
        } else if (event === 'slide') {
          const target = state.slides.find((s) => s.index === data.index);
          if (target) target.text = data.text;
          const card = els.slidesList.querySelector(`.slide-card[data-slide-index="${data.index}"]`);
          if (card) {
            const ta = card.querySelector('textarea');
            const cc = card.querySelector('.char-count');
            if (ta) ta.value = data.text;
            if (cc) cc.textContent = `${data.text.trim().length} 字`;
          }
          appendLog(`✅ [第 ${data.index} 頁] 已生成（${data.text.length} 字）`);
        } else if (event === 'done') {
          els.progressBar.style.width = '100%';
          appendLog(`✨ 完成！共自動生成 ${data.generated} 頁逐字稿（記得點擊「儲存外部逐字稿」或直接轉檔）`);
          setStatus(`AI 完成 ${data.generated} 頁`);
        } else if (event === 'error') {
          appendLog(`❌ 錯誤：${data.message}`);
          setStatus('AI 生成失敗');
          alert(`AI 自動產生逐字稿失敗：${data.message}`);
        }
      }
    }
  } catch (err) {
    appendLog(`❌ 錯誤：${err.message}`);
    setStatus('AI 生成失敗');
  } finally {
    state.isDrafting = false;
    els.btnAiDraft.disabled = false;
    els.btnAiDraftTop.disabled = false;
  }
}

els.aiProviderSelect.addEventListener('change', syncAiProviderUi);
els.aiApiKeyInput.addEventListener('input', () => {
  const provider = els.aiProviderSelect.value;
  localStorage.setItem(`pptx_ai_key_${provider}`, els.aiApiKeyInput.value.trim());
  syncAiProviderUi();
});
els.aiBaseUrlInput.addEventListener('input', () => {
  localStorage.setItem('pptx_ai_baseurl', els.aiBaseUrlInput.value.trim());
});
els.btnAiDraft.addEventListener('click', () => runAiDraft());
els.btnAiDraftTop.addEventListener('click', () => runAiDraft());

els.btnSaveMd.addEventListener('click', () => saveTranscript(false));
els.btnWritePptx.addEventListener('click', () => saveTranscript(true));
els.btnRender.addEventListener('click', startRender);

loadFiles();
