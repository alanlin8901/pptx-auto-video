# PPTX Auto Video — 投影片生成與台灣 AI 語音自動合成工作區

本專案為獨立工作區，目標是 **「本機一鍵全自動合成（免費、不限時數、免外部付費 API）」**：

1. **產出 9 頁可編輯 `.pptx`**：將 `assets/screenshots/` 的 5 張線上系統真實截圖嵌入對應投影片，並在每頁「備忘稿（Speaker Notes）」填入台灣繁體中文逐字稿。
2. **讀取備忘稿自動配音**：使用微軟免費高品質台灣中文語音（`edge-tts`：`zh-TW-HsiaoChenNeural` / `zh-TW-YunJheNeural`）依頁生成獨立 `.mp3` 音檔。
3. **自動合成 1080p MP4 教學影片**：將每頁投影片渲染為 1920×1080 圖片，搭配對應語音透過 `ffmpeg` 合成完整 MP4 教學影片（同時保留獨立 `.mp3` 與 `.pptx` 供日後微調）。

---

## 目前已備妥的素材

- `assets/screenshots/`：已從線上正式版（https://ai-course-support.ntustaicenter.workers.dev/ ）擷取的 5 張 `1440×900` 高解析度截圖：
  1. `01_過於簡略_僅得1分.png`
  2. `02_標記檢視_紅虛線籠統用語.png`
  3. `03_三段填寫_輔助架構.png`
  4. `04_一般範例_B項上限2分.png`
  5. `05_修改後_4項全達標.png`
- `SPEC.md`：完整的 9 頁投影片架構、對應截圖與逐頁配音旁白設計規格（交給下一個對話視窗即可直接實作）。

---

## 本機環境註記（供實作代理參考）

- 已安裝：`node v24.19.0`、`git`
- 尚未預裝全域 `python` / `ffmpeg`：實作時可直接採用 **Node.js 方案**（例如 `pptxgenjs` 產生 `.pptx`、`msedge-tts` 或 `node-edge-tts` 產台灣中文語音、以及 `ffmpeg-static` + `playwright`/`sharp` 或本機 PowerPoint COM 匯出投影片圖檔），完全不需手動安裝全域軟體即可一鍵跑通。

---

## 開新對話框後的建議第一句指令

> 請閱讀 `README.md` 與 `SPEC.md`，幫我在這個專案實作一鍵產出「9 頁可編輯 `.pptx`（含備忘稿逐字稿與 5 張截圖）」＋「台灣 AI 語音 `.mp3`（`zh-TW-HsiaoChenNeural`）」＋「完整 1080p `.mp4` 教學影片」的自動化腳本，並實際執行產生到 `output/`。
