# ☁️ 桌機 ↔ iPhone 手機 APP 免費雲端自動同步設定指南

只需 **3 分鐘、免裝 Node.js、終身免費**，設定完一次之後：
- 女友在**桌機打卡＋填寫 Apple Watch 數據** → 自動秒傳雲端
- 女友打開 **iPhone 主畫面 APP** → 自動拉取並智慧合併最新紀錄、月曆與按摩存摺（雙邊離線各自操作也絕不互蓋！）

---

## 步驟 1：免費建立 Cloudflare Worker + KV（只需做一次）

1. 登入免費的 [Cloudflare Dashboard](https://dash.cloudflare.com/)。
2. 左側選單 **Storage & Databases → KV** → 點 **Create a namespace** → 命名為 `SLOWJOG_KV`。
3. 左側選單 **Compute (Workers & Pages) → Create → Create Worker**（名稱例如 `slowjog-wife-sync`）→ 點 **Deploy**。
4. 點右上角 **Edit code**，把本專案 [`worker/worker.js`](../worker/worker.js) 的全部程式碼複製貼上取代原本內容 → 點右上角 **Deploy**。
5. 回到該 Worker 頁面，點上方 **Settings**：
   - **Bindings → Add → KV Namespace**：
     - Variable name 填：`SLOWJOG_KV`
     - KV namespace 選擇剛剛建立的 `SLOWJOG_KV` → 儲存。
   - **Variables and Secrets → Add**：
     - Type 選 **Secret**
     - Variable name 填：`COUPLE_TOKEN`
     - Value 填一組你們專屬的秘密通關密碼（例如 `love180bpm2026`）→ 儲存。
6. 複製這個 Worker 的網址（格式像 `https://slowjog-wife-sync.你的帳號.workers.dev`）。

---

## 步驟 2：在桌機網站完成連線並同步現有資料

1. 打開你的桌機版超慢跑網站，點右上角 **⚙️（設定）** → 找到 **「☁️ 桌機 ↔ 手機雲端自動同步」**。
2. 貼上剛剛的 **Worker 網址** 與 **通關密碼 (`COUPLE_TOKEN`)**。
3. 點 **「連線測試並立即同步」**，畫面顯示 `☁️ 已同步` 即代表桌機目前所有的打卡與 Apple Watch 紀錄都已安全上傳到雲端！

---

## 步驟 3：3 秒把女友的 iPhone 手機 APP 配對完成

> ⚠️ **iPhone 小提醒**：iOS 會把 **Safari 瀏覽器** 與 **桌面「加入主畫面」的 PWA APP** 分開存放本機資料，因此請直接用以下兩種方式擇一配對：

- **方法 A（最快・適合已經加到主畫面的 iPhone）**：
  1. 在桌機設定視窗點 **「📋 複製手機一鍵配對碼」**，用 LINE 傳給女友。
  2. 女友打開 **iPhone 主畫面上的超慢跑 APP** → 點右上角 **⚙️** → 在「快速貼上配對碼」貼上並按 **「一鍵套用並同步」**，立刻就會看到桌機的全部紀錄與按摩存摺！
- **方法 B（掃描 QR Code・適合全新開啟或重新加入主畫面）**：
  1. 在桌機設定視窗點 **「📱 顯示手機配對 QR Code」**。
  2. 用 iPhone 相機掃描打開 → Safari 會自動帶入配對並同步完成 → 再點底部「分享 ⎋ → 加入主畫面」（註：若從已配對好的網址直接加入主畫面，或之後進主畫面 APP 再貼一次配對碼，即可永久自動同步）。

---

## 🎁 進階加值：iPhone 捷徑自動把 Apple Watch 數據送到網站（選用）

如果你希望女友連手動謄寫都省下來，可以在女友 iPhone 的 **「捷徑 (Shortcuts)」** 新增一個捷徑，跑完按一下就自動寫入雲端並出現在桌機與手機 APP：

- 動作：**「取得 URL 的內容」**
  - URL：`https://你的Worker網址/api/watch-sync`
  - 方法：`POST`
  - 標頭：`X-Couple-Token` = 你的通關密碼
  - 要求內文（JSON）：
    - `mode`：`attach`（自動補填到今天最新一筆超慢跑紀錄；若想直接新建一筆就留空或填 `create`）
    - `watchCalories`：活動能量 (kcal)
    - `watchHr`：平均心率 (bpm)
    - `watchDistance`：距離 (km)
    - `durationMinutes`：運動分鐘數（新建紀錄時使用）
