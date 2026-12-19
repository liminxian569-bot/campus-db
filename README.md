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

## Claude AI 智慧分帳助手（`feature/claude-agent` 分支）

這個分支在原系統右側加上 AI 助手，可以用中文對話完成記帳、查欠款、記錄還款與查詢月報表。main 分支維持原本完成的版本，不受影響。

### 系統架構

```mermaid
flowchart LR
    U[使用者輸入中文] --> F[右側 AI 面板 ai.js]
    F -->|POST /api/ai/chat| A[Claude Agent<br>web/ai/agent.js]
    A <-->|Tool Use| C[Claude API]
    A --> T[白名單工具<br>web/ai/tools.js]
    T -->|查詢| D[(SQL Server<br>View / 預存程序)]
    T -->|prepare_ 工具| P[待確認操作<br>web/ai/pending.js]
    P -->|使用者按「確認寫入」| D
    D --> F
```

- 查詢工具：`get_group_members`、`get_group_balances`、`get_expenses`、`get_settlement_suggestions`、`get_monthly_report`，資料來自 `vw_MemberBalance`、`sp_SuggestSettlements`、`sp_MonthlyReport` 等既有物件。
- 寫入工具：`prepare_equal_expense`、`prepare_custom_expense`、`prepare_settlement` 只會建立「待確認操作」（唯一編號、群組、完整參數、10 分鐘有效期限），不會寫入資料庫。使用者在預覽卡片按「確認寫入」後，後端才呼叫既有的 `sp_AddExpenseEqualSplit`、`sp_AddExpenseCustomSplit`、`sp_AddSettlement`，交易控制與 COMMIT／ROLLBACK 完全沿用原本的預存程序。
- AI 不能執行任意 SQL、不能刪除群組、移除成員或刪除支出。
- AI 實際執行的查詢與預存程序會以 `[AI]`、`[AI 確認]` 標示，顯示在原本的「資料庫動作紀錄」。
- 傳給 Claude 的只有成員編號與姓名、帳務數字，不包含學號。

### 設定方式

1. 到 Anthropic Console 申請 API Key 並儲值。
2. 在 `web` 資料夾執行 `npm install`（會安裝 `@anthropic-ai/sdk`）。
3. 在 `web/.env` 加上下面兩行，再重新執行 `npm start`：

| 變數 | 說明 |
|---|---|
| `ANTHROPIC_API_KEY` | 你的 API Key，只存在本機 `.env`，不會傳到前端，也不要上傳到 GitHub |
| `ANTHROPIC_MODEL` | 使用的模型名稱，例如 `claude-sonnet-5-5` |
| `AI_MODE` | 留空即可；填 `mock` 會改用模擬模式 |

沒有設定 API Key 時，右側面板會顯示「尚未設定 API Key」，左邊原本的功能照常使用。

**模擬模式（`AI_MODE=mock`）**：用固定規則解析幾種句型，不呼叫 Claude，只用來測試確認流程與資料庫串接。面板與每則回覆都會標示「模擬模式」，不代表真實 Claude 的能力。

### 安全設計

| 項目 | 做法 |
|---|---|
| 寫入前確認 | 寫入工具只建立預覽，必須由使用者按「確認寫入」 |
| 重複確認 | 待確認操作執行前先鎖定狀態，同時點兩次只會寫入一次，再按一次會回覆「已經寫入過了」 |
| 群組範圍 | 工具一律使用目前選擇的群組；預覽屬於其他群組時拒絕執行；切換群組會重開對話，舊的待確認操作全部失效 |
| 過期與取消 | 超過 10 分鐘、已取消或已失敗的操作都不能再執行 |
| 輸入驗證 | 後端檢查成員是否屬於群組、金額格式、日期、分攤加總；還款會先檢查還款人欠款與收款人應收，資料庫再檢查一次 |
| 錯誤處理 | API Key 無效、額度不足、模型名稱錯誤、逾時、連線失敗、服務忙碌都會顯示中文說明，錯誤訊息不含 API Key |
| 用量控制 | 每次回覆最多 1024 個 token，對話只保留最近 20 則，單次最多 6 輪工具呼叫 |

本系統沒有正式的登入機制，群組選擇與「我是」選單只是展示用的操作範圍，不是身分驗證，請只在本機展示使用。

### 測試結果

測試環境：SQL Server 2022（Linux）、Node.js、Chrome 無頭瀏覽器。**尚未用真實的 Claude API 測試**，真實模式只用「模擬 Claude API 回應的本機假伺服器」驗證 SDK 串接、工具呼叫與錯誤處理。

| # | 測試項目 | 方式 | 結果 |
|---|---|---|---|
| 1 | 平均分攤記帳 | 模擬模式：1,200 元電費四人均分 → 確認 | 通過，每人 300 元，寫入支出 |
| 2 | 自訂金額分攤 | 模擬模式：火鍋 1,000 元，250／300／200／250 → 確認 | 通過，呼叫 `sp_AddExpenseCustomSplit` |
| 3 | 分攤加總不一致 | 模擬模式：合計 950 元 | 通過，回覆差 50 元，沒有建立預覽 |
| 4 | 不存在的成員 | 模擬模式與假伺服器（payer_id 999） | 通過，提示找不到成員 |
| 5 | 資料不足多輪追問 | 模擬模式：「記一筆 500 元的晚餐」→「王小明付款，全部成員平分」 | 通過，先追問再產生預覽 |
| 6 | 查詢成員欠款 | 模擬模式：指定成員、欠最多、帳務狀況、是否結清 | 通過，數字與 `vw_MemberBalance` 一致 |
| 7 | 正常與超額還款 | 模擬模式：還 99,999 元、照建議金額還款 | 通過，超額被擋下，正常還款寫入 |
| 8 | 月報表 | 模擬模式：餐飲支出、代墊最多、水電比例、12 月分析 | 通過，並自動切換到月報表分頁 |
| 9 | 切換群組不混淆 | 用其他群組編號確認預覽、切換群組後確認舊預覽 | 通過，分別回覆 409 |
| 10 | 重複點擊確認 | 同時送出兩次確認 | 通過，只新增 1 筆支出 |
| 11 | 取消後不寫入 | 取消後再確認 | 通過，回覆已取消，支出筆數不變 |
| 12 | 過期操作 | 將有效期限設為過去後確認 | 通過，回覆 410 |
| 13 | API 錯誤與逾時 | 假伺服器回傳 500、529、401、額度不足、延遲 8 秒 | 通過，皆顯示中文錯誤，記錄中沒有 API Key |
| 14 | 未設定 API Key | 清空 `ANTHROPIC_API_KEY` | 通過，AI 回覆 503；手動記帳與發票記帳正常 |
| 15 | 左側即時更新 | 瀏覽器：AI 記帳確認後 | 通過，支出紀錄、餘額與動作紀錄同步更新 |
| 16 | 原有功能 | 手動記帳、電子發票記帳 API | 通過 |
| 17 | 27 組 SQL 回歸測試 | 執行 `07_test_cases.sql` | 27 / 27 通過 |

**尚待人工驗證**：填入真實 API Key 後，確認 Claude 能正確理解一般口語、相對日期（昨天、上週）、「他」「剛剛那筆」等上下文，以及缺少資訊時會先追問。

### 已知限制與未來擴充

- 待確認操作與對話紀錄存在伺服器記憶體，重新啟動 `npm start` 後會清空。
- 模擬模式只認得固定句型。
- 沒有登入機制，「我是」選單只是讓 AI 知道「我」指的是誰。
- 未來可加入：登入與群組邀請、AI 修改支出（需新增修改支出的預存程序）、對話紀錄存入資料庫。
