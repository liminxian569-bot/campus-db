# 整合 AI Agent 之校園共同支出與分帳管理系統

以 SQL Server 關聯式資料庫，解決宿舍室友、社團、班級「共同支出記帳」與「月底結算」的困難，並提供可實際操作的網頁介面。

這是資料庫課程專題的 AI 升級版：在原本的資料庫與網頁之上，加入可以用中文對話記帳、查欠款、記還款、分析月報的 AI Agent。資料庫的 9 張帳務資料表、ERD、View、預存程序與正規化設計都沒有更動，AI 只能透過白名單工具呼叫既有的 View 與預存程序。

系統另外加入登入功能：使用者必須以姓名與密碼登入才能使用，帳號由管理者在 SSMS 建立，詳見〈登入系統〉一節。

## 版本演進

| 項目 | 原始版本 | AI 升級版 |
|---|---|---|
| 記帳方式 | 填寫表單 | 表單＋中文對話 |
| 查欠款、月報 | 切換分頁查看 | 也可以直接用問的 |
| 修改未確認的帳 | 重新填寫 | 「改成 600 元」「只有我跟陳大同分」 |
| 寫入安全 | 預存程序＋交易 | 再加上預覽確認、防重複寫入 |
| 答案正確性 | — | 後端驗證 AI 回答的每個金額 |
| 資料庫結構 | 9 張資料表 | 9 張帳務資料表完全不變；登入另用 1 張 `Accounts` |
| 登入驗證 | 無 | 姓名＋密碼登入，伺服器端 Session |
| 程式碼 | `v1-original` 分支 | `main` 分支（本頁） |
| 展示影片 | https://youtu.be/_mfbqzC61C0 | AI Agent https://youtu.be/Mt0QuExu1t0<br>登入功能 https://youtu.be/kHLNVH05iCg |

## 組員與分工

| 姓名 | 分工 |
|---|---|
| 李旻憲 | 競品分析、資料庫設計與 SQL 程式碼、網頁介面、AI Agent、展示影片錄製與剪輯、GitHub 報告統整 |
| 吳浚右 | 需求分析、專題規劃、GitHub |
| 林恆慶 | SWOT 分析、簡報、GitHub |
| 曾柏勛 | 報告、GitHub |
| 李佳恩 | 報告、GitHub |
| 陳永昕 | 報告、GitHub |

## 問題與方法摘要

**問題**：宿舍室友、社團、班級常有共同支出（水電、網路、場地、班服），多半靠 LINE 記帳本或 Excel 記錄，月底結算容易算錯，也不容易查出誰欠誰多少。

**方法**：以 SQL Server 建立關聯式資料庫，將使用者、群組、支出、分攤明細、還款分開存放（正規化至 3NF），由資料庫即時計算每人淨欠款；再以 Node.js 網頁呼叫資料庫的 View 與預存程序，讓使用者在瀏覽器操作。

- **9 張資料表**：核心分帳 6 張 `Users`、`ExpenseGroups`、`GroupMembers`（使用者與群組的 M:N 關聯表）、`Expenses`、`ExpenseShares`、`Settlements`；電子發票 3 張 `Invoices`、`InvoiceItems`、`InvoiceItemShares`
- **完整性約束**：付款人與還款雙方必須是該群組成員（複合外鍵）；金額以 `CHECK` 限制大於 0
- **交易控制**：新增支出時，支出與分攤明細在同一交易寫入，並在 `COMMIT` 前驗證「分攤加總＝支出總額」，任一條件不符即整筆 `ROLLBACK`
- **最小權限**：網頁使用的 `campus_app` 帳號只能讀取與執行預存程序，不能直接 `INSERT/UPDATE/DELETE` 資料表，所有寫入一定經過預存程序的驗證
- **即時查詢**：`vw_MemberBalance` 計算每人淨餘額；`vw_ExpenseIntegrity` 找出帳目異常的支出（正常應查無資料）
- **AI Agent**：使用者用中文對話記帳與查詢，Google Gemini 只能呼叫 10 個白名單工具（對應既有的 View 與預存程序），不能自己執行 SQL；記帳與還款先產生預覽，按「確認寫入」後才在交易中寫入；後端會核對 AI 回答中的每個金額與成員是否和資料庫一致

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
| 網頁執行環境 | Node.js 18.17 以上（套件：express、express-session、memorystore、mssql、dotenv、@anthropic-ai/sdk，見 `web/package.json`） |
| AI 模型 | Google Gemini API（`gemini-3.5-flash-lite`，Google AI Studio 免費金鑰）；未設定金鑰時 AI 面板無法使用，其餘功能不受影響 |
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
| 10 | `10_index_execution_plan.sql` | （選用）索引對月報表的影響，在獨立的測試資料庫執行，結束後自動刪除，不影響正式資料 |
| 11 | `11_accounts.sql` | 登入帳號資料表 `Accounts`、密碼雜湊函數與帳號管理預存程序；可重複執行，不會清除已建立的帳號，需在 06 之後執行 |
| 12 | `12_manage_accounts.sql` | 用 SSMS 建立、查詢、停用、啟用帳號與重設密碼（見〈登入系統〉） |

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

程式更新後請先重新執行一次 `npm install`。第一次使用前，先依〈登入系統〉建立登入帳號。看到「已連上 CampusSplitDB」後，用瀏覽器開啟 `localhost:3000`，登入後按「＋新增群組」建立群組、在「成員」分頁加入成員，就可以開始記帳。

- 若修改了 `06_create_app_login.sql` 裡的密碼，`.env` 的 `DB_PASSWORD` 也要一起改。
- 網站監聽所有網路介面：本機用 `localhost:3000` 開啟；同一個 Wi-Fi 的手機或電腦可用 `http://這台電腦的IP:3000` 連線展示（Windows 第一次可能要在防火牆允許 Node.js）。其他裝置一樣要先登入才能操作；網站使用 HTTP，請只在可信任的網路展示。

### 四、啟用 AI Agent（選用）

1. 到 Google AI Studio 申請 Gemini API 金鑰。
2. 在 `web/.env` 填入 `AI_PROVIDER=gemini` 與 `GEMINI_API_KEY=你的金鑰`（金鑰只放在本機 `.env`，不要上傳 GitHub）。
3. 重新 `npm start`，在網頁右側 AI 面板輸入例如「昨天晚餐我付了 800 元，大家平分」，確認預覽後按「確認寫入」。

## 登入系統

### 設計

- **登入方式**：姓名＋密碼。帳號只存在 SQL Server 的 `Accounts` 資料表，由管理者在 SSMS 建立與管理，不需要命令列；網頁沒有註冊、忘記密碼或第三方登入。
- **兩種身分分開**：「登入操作者」由後端 Session 決定；「帳務當事人」（付款、分攤、還款的成員）照原本方式選擇。登入後仍可以替其他成員記帳、查看全群組欠款與月報，AI 面板的「我是」選單也照常切換，不會改變登入操作者。
- **資料表**：新增 `Accounts`（`account_id`、`username`、`password_hash`、`created_at`、`last_login_at`、`is_active`），與原本 9 張帳務資料表沒有關聯，也沒有修改它們。
- **最小權限**：網頁帳號 `campus_app` 被拒絕直接讀寫 `Accounts`，只能執行登入用的 `sp_GetLoginAccount`、`sp_GetSessionAccount`、`sp_RecordLogin`；建立帳號、重設密碼、停用等管理預存程序也被拒絕，只有在 SSMS 以管理者身分登入才能執行。
- **密碼**：SQL Server 以 PBKDF2-HMAC-SHA256（600,000 次、16 位元組隨機鹽值）計算雜湊後儲存，格式為 `pbkdf2_sha256$次數$鹽值$雜湊`；Node.js 登入時用相同演算法重算比對。資料庫沒有明文密碼。

### 安全機制

| 項目 | 作法 |
|---|---|
| Session | 伺服器端 Session，Cookie 為 HttpOnly、SameSite=Lax，HTTPS 連線時自動加上 Secure；登入成功後重新產生 Session ID |
| 未登入 | 開啟主頁自動導向登入頁；所有帳務 API 與 AI API 回傳 401 |
| 錯誤提示 | 帳號不存在、密碼錯誤、帳號停用都只顯示「姓名或密碼不正確」 |
| 速率限制 | 同一姓名 15 分鐘內失敗 5 次、同一 IP 失敗 20 次，暫停登入 |
| CSRF | 每個 Session 一組 Token，所有寫入請求都要帶上，並檢查請求來源 |
| XSS | 登入者姓名以純文字顯示；Content-Security-Policy 只允許本站腳本 |
| SQL Injection | 全部使用參數化查詢與預存程序 |
| 登出／停用 | 登出後 Session 立即失效；帳號被停用後，已登入的人 10 秒內被登出 |
| AI 隔離 | 每個登入 Session 的 AI 對話與待確認操作分開保存，其他人無法確認或取消 |

登入操作者的 `account_id` 與姓名保存在後端的 `req.auth`，之後若要加入操作稽核，新增支出、刪除、還款與 AI 記帳都能直接取得真實操作者。

### 用 SSMS 管理帳號

1. **建立資料表（只需一次）**：在 SSMS 開啟並執行 `sql/11_accounts.sql`。已執行過 01～06、09 的資料庫直接執行即可，不會影響帳務資料；重複執行也不會清除帳號。
2. **開啟管理腳本**：在 SSMS 開啟 `sql/12_manage_accounts.sql`，只要改最上面三行再按 F5：

```sql
DECLARE @動作 NVARCHAR(20)  = N'建立';
DECLARE @姓名 NVARCHAR(50)  = N'王小明';
DECLARE @密碼 NVARCHAR(200) = N'至少8個字元的密碼';
```

| `@動作` | 需要填 | 結果 |
|---|---|---|
| `列出` | — | 列出所有帳號、狀態、最後登入時間（不顯示密碼與雜湊） |
| `建立` | 姓名、密碼 | 建立帳號，約需 5～10 秒計算雜湊 |
| `重設密碼` | 姓名、密碼 | 換成新密碼 |
| `停用` | 姓名 | 不能再登入；已登入的人 10 秒內被登出 |
| `啟用` | 姓名 | 恢復登入 |
| `產生密鑰` | — | 產生一行 `SESSION_SECRET=…` |

3. **設定 Session 密鑰（只需一次）**：把 `@動作` 改成 `產生密鑰` 執行，將結果那一行貼到 `web/.env`。沒有設定也能啟動，但每次重新啟動網站，所有人都要重新登入。
4. `npm start` 後開啟 `localhost:3000`，輸入姓名與密碼登入；右上角會顯示登入者姓名與「登出」按鈕。

**密碼安全注意**
- 密碼由 SQL Server 內的 `fn_HashPassword` 計算雜湊，不需要另外的工具；資料表裡只有雜湊值。
- 執行完「建立」或「重設密碼」後，把 `@密碼` 改回 `N''`，或不要存檔就關閉視窗，避免密碼留在 `.sql` 檔。
- 腳本在建立或重設密碼後會清除 SQL Server 的查詢計畫快取，避免含密碼的查詢文字留在快取中（需要管理者權限，本機安裝 SQL Server 的 Windows 帳號預設就有）。
- 雜湊與比對只發生在本機的 SQL Server 與網站，密碼不會傳到外部。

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

**索引與執行計畫（`10_index_execution_plan.sql`，10 萬筆支出、60 萬筆分攤，查詢單一群組當月 62 筆）**

| 情境 | 執行計畫 | 類別統計讀取頁數 | 分攤加總讀取頁數 |
|---|---|---:|---:|
| 沒有索引 | Clustered Index Scan | 864 | 864 |
| `IX_Expenses_Group_Date` | Index Seek ＋ Key Lookup | 約 298 | 5 |
| 涵蓋索引（`INCLUDE (category, amount)`，建議） | Index Seek | 6 | 6 |

在 SSMS 執行前勾選「包括實際執行計畫」（Ctrl＋M），即可在「執行計畫」分頁看到各輪的運算子。

**AI Agent 實測（真實 Gemini 模型，對照資料庫結果）**

| 輸入 | AI 的處理 | 結果 |
|---|---|---|
| 我現在欠誰錢 | 查詢 `vw_MemberBalance` | 回答淨餘額 +1061.16，與資料庫一致 |
| 晚餐我付了 800 元，大家平分 | 產生預覽 | 預覽各人分攤金額正確，尚未寫入 |
| 改成 600 元 → 只有我跟陳大同分 | 修改預覽 | 更新為每人 300 元 |
| 按「確認寫入」 | 呼叫預存程序 | 寫入成功，左側餘額同步更新 |
| 取消剛剛那筆 | — | 已寫入的紀錄拒絕用對話取消 |
| 本月月報 | 呼叫 `sp_MonthlyReport` | 總支出 4432 元，餐飲占 72.92%，與資料庫一致 |

自動化測試 52 組（金額驗證、多輪修改、重複寫入、Prompt Injection、金鑰保護）全數通過；加入 AI 後 27 組 SQL 測試仍全數通過。

**登入系統測試（`npm run test:auth`，獨立測試資料庫 `CampusSplitDB_AuthTest`）**：31 項全數通過，包含用 SSMS 預存程序建立的帳號可在網頁登入、正確與錯誤登入、空白輸入、未登入存取網頁／帳務 API／AI API、重新整理維持登入、登出與停用後失效、Session ID 重新產生、多帳號 Session 與 AI 預覽隔離、替其他成員記帳、「我是」切換、CSRF、SQL Injection、XSS、速率限制、密碼雜湊、最小權限、六個分頁與電子發票、區域網路登入。加入登入後，上述 27 組 SQL 測試與 52 組 AI 自動化測試（模擬 Gemini API）仍全數通過。執行方式：

```bash
cd web
set TEST_DB_NAME=CampusSplitDB_AuthTest
npm run test:auth
```

測試資料庫需先用 `npm run test:db-sql` 產生的腳本建立（名稱必須含 Test，測試程式拒絕對正式資料庫執行）。
