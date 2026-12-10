# Gemini 劃詞改稿台（v2.0 · 零 API Key · 免 `?edit=1`）

直接在線上站 <https://howtolivebetter.shorlol.workers.dev/>（以及 `dr-data.github.io`、`localhost`）劃詞詢問你瀏覽器已登入的免費版 [gemini.google.com](https://gemini.google.com/app)，將修改結果直接替換到頁面上預覽、釘選備註，並一鍵導出精確到 `book/xx-*.md` 的改稿 Prompt。

- **零 API Key、零費用**：複用瀏覽器已登入的 `gemini.google.com` 網頁對話。
- **免 `?edit=1` 參數、不受重定向影響**：整個改稿介面由你本地安裝的 Chrome 擴展以隔離 Shadow DOM + Chrome 原生側邊欄（Side Panel）注入，**不改 URL 參數，也不向普通訪客暴露任何代碼**。

## 安裝或更新步驟

1. Chrome 打開 `chrome://extensions`，開啟右上角 **「開發人員模式」**。
2. 若之前載入過舊版，點該擴展卡片上的 **重新載入（↻）** 按鈕；首次安裝則點 **「載入未封裝項目」** 並選擇 `tools/gemini-ext` 資料夾。
3. 確認 Chrome 已登入 <https://gemini.google.com/app>。
4. 直接打開 <https://howtolivebetter.shorlol.workers.dev/>（不用加 `?edit=1`）。

## 兩種使用方式

### 1. 頁內劃詞即改（Floating Bar）
在正文中用鼠標高亮選中任意詞語、句子或條目，上方立即浮出快捷欄：
- **`✦ 問 Gemini`**：打開可拖動的頁內浮窗自由提問（自動帶上該節該條全文上下文）。
- **`🇭🇰 港式改寫` / `✂️ 精簡` / `🔍 查香港資料`**：**一鍵直發 Gemini** 並實時流式回傳結果。
- **`✎ 直接改`**：不用等 AI，直接把選中詞句改成你想要的字並替換到頁面上。
- 點頁面上的綠色高亮改動處（`<mark>`），可隨時再次微調或一鍵撤銷。

### 2. 右側固定改稿台（Chrome Side Panel，不遮擋正文）
點瀏覽器右上角擴展圖標，或點頁面右下角 **`✦ Gemini 改稿`** 膠囊，即可在右側並排打開固定改稿台：
- 左側網頁每劃選一段文字，右側改稿台自動同步定位到對應的 `book/xx-*.md`、節號、條號與欄位。
- 下方實時匯總你在全書各節做過的所有詞句替換與備註，點擊即可跳回該條目、單條撤銷、**一鍵複製全部改動 Prompt** 或下載 `.md` 修改清單。

### 3. 一鍵寫入本地 `book/*.md` 並推送到 GitHub
在倉庫目錄啟動本地保存服務（僅監聽本機 `127.0.0.1:18923`，使用你 Mac 已登入的 `git` 憑證）：
```bash
node tools/save-server.mjs
```
（或在 Finder 直接雙擊 `tools/start-save-server.command`）

啟動後，點頁面右下角 **`⬆ 推送 GitHub`** 或側邊改稿台的 **`⬆ 寫入本地 book/*.md 並推送到 GitHub`**，即可自動把改動精確寫入對應章節與條號、同步統計並執行 `git commit` + `git push`。
