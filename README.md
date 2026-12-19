# 校園共同支出與分帳管理系統

以 SQL Server 關聯式資料庫，解決宿舍室友、社團、班級「共同支出記帳」與「月底結算」的困難，並提供可實際操作的網頁介面。

展示影片：https://youtu.be/_mfbqzC61C0

## 組員與分工

| 姓名 | 分工 |
|---|---|
| 李旻憲 | 競品分析、資料庫設計與 SQL 程式碼、網頁介面、展示影片錄製與剪輯、GitHub 報告統整 |
| 吳浚右 | 需求分析、專題規劃 |
| 林恆慶 | SWOT 分析、簡報 |
| 曾柏勛 | 報告 |
| 李佳恩 | 報告 |
| 陳永昕 | 報告 |

## 問題與方法摘要

**問題**：宿舍室友、社團、班級常有共同支出（水電、網路、場地、班服），多半靠 LINE 記帳本或 Excel 記錄，月底結算容易算錯，也不容易查出誰欠誰多少。

**方法**：以 SQL Server 建立關聯式資料庫，將使用者、群組、支出、分攤明細、還款分開存放（正規化至 3NF），由資料庫即時計算每人淨欠款；再以 Node.js 網頁呼叫資料庫的 View 與預存程序，讓使用者在瀏覽器操作。

- **9 張資料表**：核心分帳 6 張 `Users`、`ExpenseGroups`、`GroupMembers`（使用者與群組的 M:N 關聯表）、`Expenses`、`ExpenseShares`、`Settlements`；電子發票 3 張 `Invoices`、`InvoiceItems`、`InvoiceItemShares`
- **完整性約束**：付款人與還款雙方必須是該群組成員（複合外鍵）；金額以 `CHECK` 限制大於 0
- **交易控制**：新增支出時，支出與分攤明細在同一交易寫入，並在 `COMMIT` 前驗證「分攤加總＝支出總額」，任一條件不符即整筆 `ROLLBACK`
- **最小權限**：網頁使用的 `campus_app` 帳號只能讀取與執行預存程序，不能直接 `INSERT/UPDATE/DELETE` 資料表，所有寫入一定經過預存程序的驗證
- **即時查詢**：`vw_MemberBalance` 計算每人淨餘額；`vw_ExpenseIntegrity` 找出帳目異常的支出（正常應查無資料）

```mermaid
erDiagram
    Users ||--o{ GroupMembers : "加入"
    ExpenseGroups ||--o{ GroupMembers : "擁有"
    GroupMembers ||--o{ Expenses : "付款"
    Expenses ||--|{ ExpenseShares : "分攤為"
    Users ||--o{ ExpenseShares : "應付"
    GroupMembers ||--o{ Settlements : "還款／收款"
    Expenses ||--o| Invoices : "來源發票"
    Invoices ||--|{ InvoiceItems : "包含品項"
    InvoiceItems ||--|{ InvoiceItemShares : "分給"
    Users ||--o{ InvoiceItemShares : "分攤品項"
```

淨餘額 = 代墊金額 − 應分攤金額 + 已還出金額 − 已收回金額（正數：別人欠我；負數：我欠別人）

## 環境說明

| 項目 | 版本／說明 |
|---|---|
| 資料庫 | Microsoft SQL Server 2019 以上（需相容性層級 130 以上，才能使用 `STRING_SPLIT`、`OPENJSON`） |
| 管理工具 | SQL Server Management Studio (SSMS) |
| 網頁執行環境 | Node.js 18 以上（套件：express、mssql、dotenv，見 `web/package.json`） |
| 作業系統 | Windows 10／11 |

## 資料取得方式

本專題不使用外部或受版權限制的資料。`sql/04_seed_data.sql` 內為自行建立的**虛構測試資料**（6 位學生、3 個群組、11 筆支出、2 筆還款），執行即可產生，無需另外下載。

## 執行步驟

### 一、建立資料庫

1. 安裝 SQL Server 2019 與 SSMS，以 SSMS 連線到本機 SQL Server。
2. 依序開啟並執行（F5）`sql/` 內的檔案：

| 順序 | 檔案 | 內容 |
|---|---|---|
| 1 | `01_create_database.sql` | 建立 `CampusSplitDB` |
| 2 | `02_create_tables.sql` | 建立 6 張資料表與索引 |
| 3 | `03_views_procedures.sql` | 建立 View 與 Stored Procedure |
| 4 | `04_seed_data.sql` | 匯入虛構測試資料（**想從空白開始自己輸入資料，跳過這一支**） |
| 5 | `05_demo_queries.sql` | Demo 查詢，一段一段反白執行 |
| 6 | `06_create_app_login.sql` | 建立網頁專用帳號 `campus_app`（最小權限） |
| 7 | `07_test_cases.sql` | （選用）27 組交易、約束、權限與電子發票測試，需先執行 09；執行後需重跑 01～04、06、09 還原資料 |
| 8 | `08_performance_test.sql` | （選用）1,000／10,000 筆支出的查詢效能測試，執行後同樣需還原 |
| 9 | `09_invoice.sql` | 電子發票資料表與依品項分攤的預存程序 |

### 二、開啟 SQL Server 的網頁連線（只需設定一次）

1. **開啟 SQL 驗證**：在 SSMS 左側伺服器名稱按右鍵 →「屬性」→「安全性」→ 選「SQL Server 及 Windows 驗證模式」→ 確定。
2. **開啟 TCP/IP**：開啟「SQL Server 2019 設定管理員」→「SQL Server 網路設定」→ 點選自己的執行個體（例如「MSSQLSERVER 的通訊協定」或「SQLSERVER2019 的通訊協定」）→ 將「TCP/IP」設為「啟用」。
3. **固定連接埠 1433**（具名執行個體與 Express 版必做）：對「TCP/IP」按右鍵 →「內容」→「IP 位址」分頁 → 最下方「IPAll」的「TCP 動態通訊埠」清空、「TCP 通訊埠」填 `1433` → 確定。
4. **重新啟動服務**：在設定管理員的「SQL Server 服務」中，對 SQL Server 按右鍵 →「重新啟動」。
5. **確認**：在命令列執行 `netstat -ano | findstr 1433`，看到 `LISTENING` 即設定成功。

### 三、啟動網頁

```bash
cd web
npm install
copy .env.example .env      # macOS / Linux 用 cp
npm start
```

程式更新後請先重新執行一次 `npm install`。看到「已連上 CampusSplitDB」後，用瀏覽器開啟 `localhost:3000`，按「＋新增群組」建立群組、在「成員」分頁加入成員，就可以開始記帳。

- 若修改了 `06_create_app_login.sql` 裡的密碼，`.env` 的 `DB_PASSWORD` 也要一起改。

## 範例輸出

以下為執行 `01`～`04` 後，於 `05_demo_queries.sql` 取得的結果。

**每人淨餘額（宿舍群組，`vw_MemberBalance`）**

| 成員 | 代墊 | 應分攤 | 已還出 | 已收回 | 淨餘額 |
|---|---:|---:|---:|---:|---:|
| 陳大華 | 1950.00 | 1167.25 | 0 | 0 | 782.75 |
| 王小明 | 1800.00 | 1027.25 | 0 | 300.00 | 472.75 |
| 林怡君 | 359.00 | 1167.25 | 300.00 | 0 | -508.25 |
| 張志豪 | 420.00 | 1167.25 | 0 | 0 | -747.25 |

**帳目平衡驗證**：三個群組（實齋 305 室、吉他社、資管二A）的淨餘額總和皆為 `0.00`；`vw_ExpenseIntegrity` 查無資料。

**交易控制驗證**

| 測試 | 結果 |
|---|---|
| 分攤名單混入非群組成員 | 錯誤 `50002 分攤成員中有人不屬於此群組`，執行前後 `Expenses` 筆數相同 |
| 自訂分攤加總 900 ≠ 總額 1000 | 錯誤 `50003 分攤加總不等於支出總額`，執行前後 `Expenses` 筆數相同 |
| 還款金額超過欠款 | 錯誤 `50010 還款金額超過目前欠款` |
| 還款給沒有應收款項的人 | 錯誤 `50024 收款人目前沒有應收款項` |
| 同一張電子發票重複記帳 | 錯誤 `50020 這張發票已經記過帳了，不能重複記帳` |
| 輸入金額 `-100` | 被 `CK_Expenses_Amount` CHECK 約束拒絕 |
| 以 `campus_app` 直接 `INSERT` 資料表 | `The INSERT permission was denied`，只能透過預存程序寫入 |

**完整測試（`07_test_cases.sql`）**：27 組交易、約束、權限與電子發票測試全數通過。

**效能測試（`08_performance_test.sql`，開發機實測）**

| 支出筆數 | 分攤筆數 | 月結報表 | 淨餘額查詢 |
|---:|---:|---:|---:|
| 1,000 | 6,000 | 25 毫秒 | 8 毫秒 |
| 10,000 | 60,000 | 86 毫秒 | 32 毫秒 |

## AI 智慧分帳助手（`feature/claude-agent` 分支）

這個分支在原系統右側加上 AI 助手，可以用中文對話記帳、查欠款、記錄還款與查詢月報表。AI 模型可以在 **Google Gemini API（有免費額度）**、**Ollama 本機模型（免費、離線）**、**Anthropic Claude API** 三者之間切換，另有不需要任何模型的模擬模式。main 分支維持原本完成的版本，不受影響。

### 系統架構

```mermaid
flowchart LR
    U[使用者輸入中文] --> F[右側 AI 面板 ai.js]
    F -->|POST /api/ai/chat| A[Agent 迴圈<br>web/ai/agent.js]
    A -->|AI_PROVIDER| G[Gemini API]
    A -->|AI_PROVIDER| O[Ollama 本機模型]
    A -->|AI_PROVIDER| C[Claude API]
    A --> T[白名單工具<br>web/ai/tools.js]
    T -->|查詢| D[(SQL Server<br>View / 預存程序)]
    T -->|prepare_ 工具| P[待確認操作<br>web/ai/pending.js]
    P -->|使用者按「確認寫入」| D
    D --> F
```

- 三家模型共用同一套工具、系統提示與確認流程，差別只在 `web/ai/providers/` 裡把工具定義與對話紀錄轉成各家的格式（Claude：`tool_use`／`tool_result`；Gemini：`functionCall`／`functionResponse`；Ollama：`tool_calls`／`tool` 訊息）。
- 查詢工具：`get_group_members`、`get_group_balances`、`get_expenses`、`get_settlement_suggestions`、`get_monthly_report`，資料來自 `vw_MemberBalance`、`sp_SuggestSettlements`、`sp_MonthlyReport` 等既有物件。
- 寫入工具：`prepare_equal_expense`、`prepare_custom_expense`、`prepare_settlement` 只建立「待確認操作」（唯一編號、群組、完整參數、10 分鐘有效期限），不會寫入資料庫。使用者按「確認寫入」後，後端才呼叫既有的 `sp_AddExpenseEqualSplit`、`sp_AddExpenseCustomSplit`、`sp_AddSettlement`，交易控制與 COMMIT／ROLLBACK 完全沿用原本的預存程序。
- AI 不能執行任意 SQL、不能刪除群組、移除成員或刪除支出。原有的資料庫、預存程序與 `server.js` 的 API 都沒有修改，`server.js` 只多一行掛上 AI 路由。
- AI 實際執行的查詢與預存程序以 `[AI]`、`[AI 確認]` 標示在原本的「資料庫動作紀錄」。
- 傳給模型的只有成員編號與姓名、帳務數字，不包含學號。

### 設定方式

先在 `web` 資料夾執行 `npm install`，把 `web/.env.example` 裡 AI 相關的變數複製到自己的 `web/.env`，用 `AI_PROVIDER` 選擇模型，改完重新執行 `npm start`。右側面板標題旁會顯示目前使用的供應商與模型。

| `AI_PROVIDER` | 需要填的變數 | 說明 |
|---|---|---|
| `gemini` | `GEMINI_API_KEY`、`GEMINI_MODEL` | 到 Google AI Studio 建立 API Key，免費方案不用綁信用卡 |
| `ollama` | `OLLAMA_MODEL`（`OLLAMA_BASE_URL` 預設 `http://127.0.0.1:11434`） | 模型在自己電腦執行，不需要 API Key、不會把資料傳出去 |
| `anthropic` | `ANTHROPIC_API_KEY`、`ANTHROPIC_MODEL` | 需要到 Anthropic Console 儲值 |
| `mock` | 無 | 模擬模式，見下方說明 |
| 留空 | — | 有 `ANTHROPIC_API_KEY` 時沿用 Claude（相容舊設定），否則 AI 面板顯示「尚未設定」 |

選填：`GEMINI_TIMEOUT_MS`（預設 45000）、`OLLAMA_TIMEOUT_MS`（預設 180000）、`OLLAMA_NUM_CTX`（預設 8192，記憶體不足可改 4096）、`ANTHROPIC_TIMEOUT_MS`。舊設定 `AI_MODE=mock` 仍然有效。

**Gemini（免費 API）**

1. 用 Google 帳號登入 Google AI Studio，按「Get API key」建立金鑰。
2. `web/.env` 填：

```
AI_PROVIDER=gemini
GEMINI_API_KEY=你的金鑰
GEMINI_MODEL=gemini-3.8-flash
```

`gemini-3.8-flash`、`gemini-3.5-flash-lite` 目前都有免費額度，額度（每分鐘、每日次數）以 AI Studio 上顯示的為準；用完時面板會顯示「免費額度已用完或呼叫太頻繁」。注意：依 Google 的價目說明，**免費方案送出的內容會被用來改善 Google 的產品**，請只用展示資料，不要輸入真實個資。

**Ollama（本機模型）**

1. 到 ollama.com 下載安裝 Ollama 並開啟。
2. 在命令列下載支援工具呼叫的模型：`ollama pull qwen3:4b-instruct`（約 2.5 GB；記憶體 16 GB 以上可改用 `qwen3:8b`，理解力較好）。
3. `web/.env` 填：

```
AI_PROVIDER=ollama
OLLAMA_MODEL=qwen3:4b-instruct
```

本機模型的速度取決於電腦，沒有獨立顯示卡時一次回覆可能要數十秒。若 Ollama 沒開或模型沒下載，面板會提示「請確認已開啟 Ollama」或「請先執行 ollama pull」。

**模擬模式（`AI_PROVIDER=mock`）**：用固定規則解析幾種句型，不呼叫任何模型，只用來測試確認流程與資料庫串接。面板與每則回覆都會標示「模擬模式」，不代表真實 AI 的能力。

沒有設定或模型連不上時，只有 AI 面板會顯示錯誤，左邊原本的記帳、發票、還款、報表功能照常使用。

### 介面

- 桌面版 AI 面板預設寬 420 px（1600 px 寬的螢幕約為 73:27），可拖曳面板左緣調整寬度（340 px 到螢幕寬度 45%，最寬 720 px），雙擊拖曳把手恢復預設；鍵盤可用左右方向鍵調整。寬度與收合狀態會記在瀏覽器。
- 右上角「›」收合面板，收合後右側只留一條「AI 助手」窄欄，點一下展開。
- 快捷指令改為單列橫向滑動（滑鼠滾輪也能左右捲），可按「快捷」收合。
- 輸入框隨文字自動增高，最高 160 px 後出現捲軸；Enter 傳送，Shift + Enter 換行。
- 1100 px 以下改成右側抽屜，手機版全寬，以右下角「AI 助手」按鈕開啟。

### 安全設計

| 項目 | 做法 |
|---|---|
| 寫入前確認 | 寫入工具只建立預覽，必須由使用者按「確認寫入」 |
| 重複確認 | 待確認操作執行前先鎖定狀態，同時點兩次只會寫入一次，再按一次會回覆「已經寫入過了」 |
| 群組範圍 | 工具一律使用目前選擇的群組；預覽屬於其他群組時拒絕執行；切換群組或供應商會重開對話，舊的待確認操作全部失效 |
| 過期與取消 | 超過 10 分鐘、已取消或已失敗的操作都不能再執行 |
| 輸入驗證 | 後端檢查成員是否屬於群組、金額格式、日期、分攤加總；還款會先檢查還款人欠款與收款人應收，資料庫再檢查一次 |
| 工具白名單 | 模型呼叫不存在的工具時直接回錯誤，不會執行 |
| 防止捏造 | 回答含金額卻沒有查資料庫時，系統要求模型先查詢再回答；仍未查詢就在回覆加上「⚠ 這段回答沒有查詢資料庫」。模型說「請按確認」卻沒建立預覽時，也會要求它補建或改為詢問 |
| 錯誤處理 | 金鑰無效、額度用完、模型名稱錯誤、逾時、連線失敗、服務忙碌、Ollama 未開啟或模型未下載都會顯示中文說明，錯誤訊息不含金鑰 |
| 用量控制 | 每次回覆最多 1024 個 token，對話只保留最近 20 則，單次最多 6 輪工具呼叫 |
| 金鑰 | 只存在本機 `web/.env`（已列入 `.gitignore`），不會傳到前端，也不會寫進紀錄 |

本系統沒有正式的登入機制，群組選擇與「我是」選單只是展示用的操作範圍，不是身分驗證，請只在本機展示使用。

### 測試結果

測試環境：SQL Server 2022（Linux）、Node.js 22、Chrome 無頭瀏覽器、Ollama 0.40（2 核心 CPU、無顯示卡）。每次測試前用 01～06、09 重建資料庫。

**一、Ollama 本機模型實測（真實模型，`qwen3:4b-instruct`）**

這一組是真的由本機模型理解中文、決定呼叫哪個工具，不是模擬。

| # | 輸入 | 模型呼叫的工具 | 結果 |
|---|---|---|---|
| 1 | 今天晚餐我付了1200元，四個人平分（我是王小明） | `get_group_members` → `prepare_equal_expense` | 通過：預覽為王小明付款、四人各 300 元；按確認後寫入支出 |
| 2 | 今天午餐陳大華付了360元，王小明、陳大華、林怡君三個人平分 | `prepare_equal_expense` | 通過：三人各 120 元 |
| 3 | 現在誰欠誰多少？ | `get_group_balances` | 通過：四人淨額與 `vw_MemberBalance` 一致 |
| 4 | 大家應該怎麼還錢最簡單？ | `get_group_balances` → `get_settlement_suggestions` | 建議與 `sp_SuggestSettlements` 一致；但模型另外主動建立了 3 張還款預覽（未按確認，不會寫入） |
| 5 | 張志豪還給陳大華500元，幫我記一筆還款 | `prepare_settlement` | 通過：預覽顯示還款後餘額；按確認後寫入還款 |
| 6 | 幫我看2026年11月的月報表，哪一類花最多？ | `get_monthly_report` | 通過：水電 1,350 元、49.47%，與 `sp_MonthlyReport` 一致 |
| 7 | 林怡君付了950元的水電費，王小明分300、陳大華分300、林怡君分300 | `prepare_custom_expense` | 通過：後端擋下，回覆差 50 元，沒有建立預覽 |
| 8 | 小美昨天付了200元買衛生紙，大家平分 | 無 | 通過：回覆找不到「小美」並列出成員 |

每題約 20～160 秒（CPU 執行，有顯示卡會快很多）。調整過程中發現：較小的 `qwen2.5:3b` 會把欠款正負號講反、偶爾不查資料就回答金額；`qwen3:4b`（思考版）在 CPU 上太慢且會輸出推理過程，因此建議用 `qwen3:4b-instruct` 以上。即使是小模型，所有寫入仍須按確認，數字錯誤也不會直接進資料庫。

**二、Gemini 與 Claude：用本機假伺服器驗證串接（不是真實 API 測試）**

沒有使用真實的 Gemini 或 Claude 金鑰測試。以下用「模擬 Gemini／Claude API 回應的本機假伺服器」驗證請求格式、工具呼叫流程與錯誤處理，不代表真實模型的理解能力。

| # | 測試項目 | 結果 |
|---|---|---|
| 9 | Gemini 請求格式 | 通過：金鑰放在 `x-goog-api-key` 標頭（不在網址）、8 個工具、無 `additionalProperties`、無學號 |
| 10 | Gemini 工具迴圈 | 通過：`functionCall` → 執行工具 → `functionResponse` 回傳 → 建立均分預覽；保留 `thoughtSignature` |
| 11 | Gemini 錯誤 | 通過：金鑰無效、429 額度用完、404 模型不存在、503 忙碌、逾時、安全機制擋下，皆顯示中文說明，伺服器紀錄沒有金鑰 |
| 12 | Claude 工具迴圈與 401 | 通過：改寫成共用架構後仍可呼叫工具；金鑰無效顯示中文說明 |
| 13 | Ollama 錯誤 | 通過：Ollama 未開啟、模型未下載、逾時都有對應提示 |
| 14 | 設定切換 | 通過：12 種 `.env` 組合（留空、mock、舊 `AI_MODE`、各供應商缺變數、不支援的名稱）皆顯示正確狀態或缺少的變數 |

**三、模擬模式與原系統回歸**

| # | 測試項目 | 結果 |
|---|---|---|
| 15 | 模擬模式：均分、加總不一致、不存在成員、超額還款、月報表 | 通過 |
| 16 | 重複確認／其他群組確認 | 通過：同一預覽確認兩次只寫入一次；用其他群組確認回覆 409 |
| 17 | 介面 | 通過：1600 px 預設面板 420 px（73:27）；拖曳到 600、最寬 720、最窄 340；雙擊恢復；重新整理保留寬度；收合後主畫面放寬並出現窄欄；快捷指令單列滑動與收合；輸入框 30 → 91 → 160 px 後捲動；1280／1440／390 px 版面正常 |
| 18 | 27 組 SQL 回歸測試 | 27 / 27 通過（在剛重建的資料庫上執行；若先用 AI 新增過資料，部分依賴初始數字的測試會不符） |

**尚待人工驗證**：填入真實 Gemini 金鑰後的實際表現（中文理解、相對日期、多輪追問、免費額度是否足夠展示）；在自己電腦（有或沒有顯示卡）上 Ollama 的實際速度。

### 已知限制與未來擴充

- 待確認操作與對話紀錄存在伺服器記憶體，重新啟動 `npm start` 後會清空。
- 小型本機模型偶爾會在只詢問時主動建立預覽、或需要多問一次；預覽不會自動寫入。
- 模擬模式只認得固定句型。
- 沒有登入機制，「我是」選單只是讓 AI 知道「我」指的是誰。
- 未來可加入：登入與群組邀請、AI 修改支出（需新增修改支出的預存程序）、對話紀錄存入資料庫、串流顯示回覆。
