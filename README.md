# PPTX Auto Video — 做好的 PPT 上逐字稿、AI 自動配音與轉檔 MP4 工具

這是一個**通用型本機自動化工具**：拿任何一份已經做好的 PowerPoint（`.pptx`），加上逐頁逐字稿後，在本機免費、免 API Key、不限時數地完成 **AI 台灣中文配音 → 投影片轉 1080p PNG → 自動對齊秒數合成 1080p MP4 影片與 `.srt` 字幕**。

---

## 核心功能

- **三種逐字稿來源（支援 AI 自動看圖寫稿）**：
  - 直接讀取 `.pptx` 內建「備忘稿（Speaker Notes）」。
  - 支援抽出與編輯外部逐字稿檔（`.transcript.md` 或 `.transcript.json`），並可一鍵寫回 `.pptx` 備忘稿。
  - **✨ AI 自動看投影片產生逐字稿**：透過網頁介面「✨ AI 自動產生逐字稿」按鈕或 `npm.cmd run draft`，自動把每頁投影片圖片交給 Google Gemini（有免費額度）、OpenAI 或本機 Ollama 視覺模型撰寫台灣中文口語旁白。
  - 若某頁沒有逐字稿，會自動以靜音畫面停留指定秒數（預設 `2.5` 秒，也可替單頁自訂秒數）。
- **免費台灣中文 AI 配音（Microsoft Edge TTS）**：
  - `zh-TW-HsiaoChenNeural` — 曉臻（自然女聲，預設）
  - `zh-TW-HsiaoYuNeural` — 曉雨（清晰女聲）
  - `zh-TW-YunJheNeural` — 雲哲（穩重男聲）
  - 可調整語速（如 `-10%`、`+0%`、`+15%`）、音量、頁首／頁尾緩衝停頓秒數。
- **智慧快取機制**：
  - 投影片 PNG、單頁 `.mp3` 語音與單頁影片片段皆有快取；只修改第 4 頁逐字稿時，只需重配與重合成第 4 頁，不必全部重跑。
- **零門檻本機跨平台環境（Windows / macOS）**：
  - 內建 `ffmpeg-static`，免手動安裝設定 PATH。
  - **Windows** 自動透過 Microsoft PowerPoint COM 無失真匯出 `1920×1080` PNG；**macOS** 自動透過 AppleScript 呼叫內建免費 Keynote，或透過 Mac 版 PowerPoint 匯出 PDF 後以 macOS 內建 `PDFKit` 轉為 `1920×1080` PNG；另提供 LibreOffice 與 `--slides-dir` 手動圖片資料夾備援模式。
  - macOS 使用時只需將下列指令中的 `npm.cmd` 改為 `npm` 即可（詳見下方「macOS 使用注意事項」）。
- **雙介面操作**：提供 **CLI 指令** 與 **本機網頁介面（Web UI）**（支援投影片縮圖對照編輯、單頁即時試聽配音、即時轉檔進度與影片預覽下載）。

---

## 快速開始

### 0. 安裝相依套件（首次使用）

```powershell
npm.cmd install
```

### 方式一：本機網頁介面（推薦，適合反覆編輯與試聽）

```powershell
npm.cmd run ui
```

啟動後以瀏覽器開啟 `http://127.0.0.1:3456`：
1. 選擇現有 `.pptx`（放在 `input/` 或專案根目錄）或直接上傳 `.pptx`。
2. 點擊「匯出投影片預覽」即可對照每頁縮圖撰寫／修改逐字稿；也可在左側填入 Gemini / OpenAI API Key（或本機 Ollama 網址）點擊 **「✨ AI 自動產生逐字稿」**（或單頁 **「✨ AI 寫這頁」**）讓 AI 看圖自動寫好旁白。
3. 調整台灣男女聲與語速，隨時點擊單頁「▶ 試聽配音」。
4. 點擊「🚀 開始配音並轉檔 1080p MP4」，完成後可直接預覽並下載 `.mp4` 與 `.srt`。

### 方式二：指令列（CLI）

```powershell
# 1. 從做好的 PPT 抽出頁數與既有備忘稿，產生可編輯的 .transcript.md（或加上 --format json）
npm.cmd run extract -- "input/my-slides.pptx"

# 1b.（選用）用 AI 自動看投影片圖片生成逐字稿（可在根目錄 .env 設定 GEMINI_API_KEY 或用 --api-key）
npm.cmd run draft -- "input/my-slides.pptx" --provider gemini --only-empty

# 2. 編輯完逐字稿後，一鍵配音並轉檔成 1080p MP4（自動產出 .mp4 與 .srt）
npm.cmd run render -- "input/my-slides.pptx" --voice zh-TW-HsiaoChenNeural --rate "+0%"

# 3. 進階範例：換成男聲、加快 10%、只先測試轉檔第 1~3 頁
npm.cmd run render -- "input/my-slides.pptx" --voice zh-TW-YunJheNeural --rate "+10%" --slides 1-3

# 4. （選用）把編輯好的外部逐字稿寫回 .pptx 備忘稿
npm.cmd run write-notes -- "input/my-slides.pptx" --transcript "input/my-slides.transcript.md"

# 5. 查看內建台灣中文語音清單
npm.cmd run voices
```

### 常用 CLI 參數一覽

| 參數 | 說明 | 預設值 |
|---|---|---|
| `--transcript <路徑>` | 指定外部逐字稿（`.md` / `.json`）；未指定時自動尋找同目錄 `.transcript.md`／`.json`，否則讀取 PPT 備忘稿 | 自動偵測 |
| `--voice <語音ID>` | 台灣中文語音（`zh-TW-HsiaoChenNeural`、`zh-TW-HsiaoYuNeural`、`zh-TW-YunJheNeural`） | `zh-TW-HsiaoChenNeural` |
| `--rate <語速>` | 語速增減，例如 `-10%`、`+0%`、`+15%` | `+0%` |
| `--volume <音量>` | 音量增減，例如 `+0%`、`+10%` | `+0%` |
| `--pad-start <秒>` | 每頁配音開頭的緩衝靜音秒數 | `0.3` |
| `--pad-end <秒>` | 每頁配音結尾的緩衝靜音秒數 | `0.5` |
| `--silent <秒>` | 無逐字稿頁面的靜音停留秒數 | `2.5` |
| `--slides <頁碼>` | 僅轉檔指定頁碼（如 `1-3` 或 `1,4,5`），方便快速試看 | 全部 |
| `--slides-dir <資料夾>` | 使用手動匯出的投影片圖片資料夾（跳過 PowerPoint 匯出） | 自動匯出 |
| `--out <路徑>` | 自訂輸出 `.mp4` 檔案路徑 | `output/<簡報名>.mp4` |
| `--no-srt` | 不輸出 `.srt` 字幕檔 | 預設輸出 |
| `--force` | 忽略快取，全部重新匯出、配音與合成 | 啟用快取 |

---

## macOS 使用注意事項

1. **指令差異**：請將本文件指令中的 `npm.cmd` 改為 `npm`（例如 `npm install`、`npm run ui`）。
2. **使用 Mac 版 Microsoft PowerPoint 匯出時需手動點「Grant Access / 授予存取權」**：
   - 首次執行時，macOS 會跳出「允許終端機控制 Microsoft PowerPoint」的**自動化（Automation）權限**提示，請點「允許」。
   - 因 Mac 版 Office 受 macOS 沙盒保護，PowerPoint 開啟新檔案或匯出暫存 PDF 時，會跳出 **「Grant File Access（授予檔案存取權）」** 視窗。若發現匯出進度停住不動，**請切換到 Microsoft PowerPoint 視窗並點擊「Grant Access / 授予存取權」**，匯出即會繼續完成。
   - 若之後想要**完全不跳授權視窗**，可改裝 App Store 免費的 **Keynote**（程式會優先使用），或安裝 LibreOffice（`brew install --cask libreoffice`，macOS 上會自動用系統內建 `PDFKit` 轉成 PNG，不需額外安裝 `poppler`）。
3. **匯入既有外部逐字稿**：
   - 將 `<簡報名>.transcript.md`（或 `.transcript.json`）放在與 `.pptx` **同一個資料夾**（例如同在 `input/` 或同在專案根目錄），網頁介面選擇該簡報時即會自動載入；CLI 亦可用 `--transcript <路徑>` 指定。

---

## 目錄結構

- `input/` — 放置你做好的 `.pptx` 簡報與（選用）逐字稿檔
- `scripts/` — CLI、本機伺服器與核心模組（`pptx.js`、`transcript.js`、`tts.js`、`slides-export.js`、`video.js`、`pipeline.js`、`export-slides.ps1`）
- `public/` — 本機網頁操作介面（HTML / CSS / JS）
- `output/` — 產出目錄（單頁 `.mp3`、1080p 投影片 `.png`、`.srt` 字幕、最終 `.mp4` 影片；已加入 `.gitignore`）
