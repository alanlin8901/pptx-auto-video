# 通用型 PPTX 逐字稿配音與轉檔 MP4 工具規格書（`SPEC.md`）

## 1. 使用情境
使用者已經有一份做好的 `.pptx` 簡報（不限主題與頁數），希望透過本工具：
1. 自己替每一頁填上或修改逐字稿（旁白）。
2. 免付費、免 API Key、不限時數地在本機生成自然的台灣中文 AI 語音。
3. 自動將投影片與對應語音合成為 1080p MP4 教學／簡報影片。

---

## 2. 建議支援的功能

### A. 兩種逐字稿來源（可並存）
1. **直接讀取 `.pptx` 備忘稿（Speaker Notes）**：直接從 `ppt/notesSlides/notesSlide*.xml` 抽出每一頁備忘稿文字。
2. **外部逐字稿檔（如 `transcript.json` 或 `transcript.md`）**：
   - 提供「先從 `.pptx` 產生逐字稿範本檔」的指令，讓使用者在文字編輯器快速填寫／修改每一頁旁白（並支援寫回 `.pptx` 備忘稿，或直接拿來配音）。
   - 若某頁沒有逐字稿，可設定預設靜音停留秒數（例如 `2.5` 秒）。

### B. 免費台灣中文 AI 配音（Microsoft Edge TTS）
- 免 API Key、本機呼叫、無字數與時數限制。
- 常用台灣中文語音：
  - `zh-TW-HsiaoChenNeural`（曉臻，自然女聲，預設）
  - `zh-TW-HsiaoYuNeural`（曉雨，清晰女聲）
  - `zh-TW-YunJheNeural`（雲哲，穩重男聲）
- 支援調整參數：語速（如 `+0%`、`-5%`、`+10%`）、音量、頁與頁之間的前後緩衝停頓（例如頁首 `0.3s`、頁尾 `0.5s`）。
- 支援**快取機制**：只修改第 4 頁逐字稿時，只需重配第 4 頁，不必全部重跑。

### C. `.pptx` 投影片轉高畫質圖片（1920×1080 PNG）
- Windows 環境優先支援透過 PowerPoint 自動化（PowerShell COM）無失真匯出 1080p PNG（完美保留字型、動畫靜態版面與圖表）；若無安裝 PowerPoint，則提供 LibreOffice headless 或讓使用者直接放入匯出圖片資料夾的備援模式。

### D. 自動合成 1080p MP4（與選用字幕）
- 使用 `ffmpeg`（建議套件內建 `ffmpeg-static`，免手動設環境變數）自動將每頁 PNG ＋ 對應 `.mp3` 合成單頁片段再無縫串接成完整 `output/<檔名>.mp4`（H.264 + AAC，相容 YouTube、Teams、PowerPoint 與各瀏覽器）。
- 保留每頁獨立 `.mp3` 音檔，並可選用同步輸出 `.srt` 字幕檔。

---

## 3. 建議指令介面（CLI，亦可選擇加上簡易本機網頁介面）

```powershell
# 1. 從做好的 PPT 抽出頁數與既有備忘稿，產生可編輯逐字稿檔
npm.cmd run extract -- input/my-slides.pptx

# 2. 編輯完逐字稿後，一鍵配音並轉檔成 1080p MP4
npm.cmd run render -- input/my-slides.pptx --voice zh-TW-HsiaoChenNeural --rate "+0%"
```
