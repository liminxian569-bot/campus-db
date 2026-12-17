# 校園共同支出與分帳管理系統

以 SQL Server 關聯式資料庫，解決宿舍室友、社團、班級「共同支出記帳」與「月底結算」的困難，並提供可實際操作的網頁介面。

![網頁總覽](docs/screenshots/01_overview.png)

## 組員與分工

| 姓名 | 分工 |
|---|---|
| 李旻憲 | 競品分析、資料庫設計與 SQL 程式碼、網頁介面、GitHub 報告統整 |
| 吳浚右 | 需求分析、專題規劃 |
| 林恆慶 | SWOT 分析、簡報 |
| 曾柏勛 | 報告 |
| 李佳恩 | 報告 |
| 陳永昕 | 報告 |

## 問題與方法摘要

**問題**：宿舍室友、社團、班級常有共同支出（水電、網路、場地、班服），多半靠 LINE 記帳本或 Excel 記錄，月底結算容易算錯，也不容易查出誰欠誰多少。

**方法**：以 SQL Server 建立關聯式資料庫，將使用者、群組、支出、分攤明細、還款分開存放（正規化至 3NF），由資料庫即時計算每人淨欠款；再以 Node.js 網頁呼叫資料庫的 View 與預存程序，讓使用者在瀏覽器操作。

- **6 張資料表**：`Users`、`ExpenseGroups`、`GroupMembers`（使用者與群組的 M:N 關聯表）、`Expenses`、`ExpenseShares`、`Settlements`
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
```

淨餘額 = 代墊金額 − 應分攤金額 + 已還出金額 − 已收回金額（正數：別人欠我；負數：我欠別人）

### 預存程序與檢視表

| 名稱 | 類型 | 功能 |
|---|---|---|
| `sp_AddExpenseEqualSplit` | 預存程序 | 新增支出並均分；除不盡時無條件捨去到分，尾差由編號最小的成員負擔 |
| `sp_AddExpenseCustomSplit` | 預存程序 | 新增支出並自訂每人金額（JSON 傳入），加總不等於總額即 ROLLBACK |
| `sp_DeleteExpense` | 預存程序 | 刪除支出，分攤明細以 `ON DELETE CASCADE` 一併刪除 |
| `sp_AddSettlement` | 預存程序 | 記錄還款；還款人必須有欠款且不可超額還款（SERIALIZABLE 隔離等級） |
| `sp_SuggestSettlements` | 預存程序 | 建議還款方式（貪婪法：欠最多的人還給被欠最多的人，減少轉帳次數） |
| `sp_MonthlyReport` | 預存程序 | 月結報表：類別統計、每人本月代墊與應付 |
| `sp_CreateGroup` | 預存程序 | 建立群組 |
| `sp_AddMember` | 預存程序 | 加入成員；以學號辨識同一人，學號已存在就沿用，同一人可加入多個群組；群組第一位成員自動成為管理員 |
| `sp_RemoveMember` | 預存程序 | 移除成員；在群組內已有付款、分攤或還款紀錄的成員不能移除 |
| `sp_DeleteGroup` | 預存程序 | 刪除群組；群組內還有支出或還款紀錄時不能刪除 |
| `vw_MemberBalance` | 檢視表 | 每人淨餘額 |
| `vw_ExpenseIntegrity` | 檢視表 | 帳目完整性檢查 |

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

### 二、開啟 SQL Server 的網頁連線（只需設定一次）

1. **開啟 SQL 驗證**：在 SSMS 左側伺服器名稱按右鍵 →「屬性」→「安全性」→ 選「SQL Server 及 Windows 驗證模式」→ 確定。
2. **開啟 TCP/IP**：開啟「SQL Server 2019 設定管理員」→「SQL Server 網路設定」→「MSSQLSERVER 的通訊協定」（Express 版為 SQLEXPRESS）→ 將「TCP/IP」設為「啟用」。
3. **重新啟動服務**：在設定管理員的「SQL Server 服務」中，對 SQL Server 按右鍵 →「重新啟動」。
   - 若是 SQL Server Express，另外啟動「SQL Server Browser」服務。

### 三、啟動網頁

```bash
cd web
npm install
copy .env.example .env      # macOS / Linux 用 cp
npm start
```

看到「已連上 CampusSplitDB」後，用瀏覽器開啟 <http://localhost:3000>。

- 若使用 SQL Server Express，在 `.env` 刪掉 `DB_PORT`，改填 `DB_INSTANCE=SQLEXPRESS`。
- 若修改了 `06_create_app_login.sql` 裡的密碼，`.env` 的 `DB_PASSWORD` 也要一起改。

## 網頁功能

| 分頁 | 功能 | 對應的資料庫物件 |
|---|---|---|
| 總覽 | 「誰欠誰」平衡圖（以 0 為中心的淨餘額）、支出紀錄與分攤明細、刪除支出 | `vw_MemberBalance`、`sp_DeleteExpense` |
| 新增支出 | 均分或自訂金額，即時預覽每人應付 | `sp_AddExpenseEqualSplit`、`sp_AddExpenseCustomSplit` |
| 還款結算 | 建議還款方式（一鍵記錄）、手動記錄還款、還款紀錄 | `sp_SuggestSettlements`、`sp_AddSettlement` |
| 月報表 | 類別統計長條圖、每人本月消費 | `sp_MonthlyReport` |
| 成員 | 加入成員、移除成員、刪除群組 | `sp_AddMember`、`sp_RemoveMember`、`sp_DeleteGroup` |
| 群組列「＋新增群組」 | 建立新的宿舍、社團或班級群組 | `sp_CreateGroup` |

- **從零開始使用**：按「＋新增群組」建立群組，到「成員」分頁輸入姓名和學號加入成員，再到「新增支出」記帳，淨餘額、建議還款和月報表會立即重新計算。
- 右上角的**帳目驗證**會隨時檢查「群組淨餘額總和是否為 0」與「`vw_ExpenseIntegrity` 是否有異常」。
- 畫面下方的**資料庫動作紀錄**會顯示每個操作實際執行的 SQL；被資料庫拒絕時，也會顯示錯誤訊息。
- 新增支出勾選「示範模式」時，網頁不會先檢查，可直接觀察資料庫 `THROW` 並 `ROLLBACK`。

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
| 輸入金額 `-100` | 被 `CK_Expenses_Amount` CHECK 約束拒絕 |
| 以 `campus_app` 直接 `INSERT` 資料表 | `The INSERT permission was denied`，只能透過預存程序寫入 |

**網頁畫面**

| 交易 ROLLBACK 示範 | 建議還款方式 | 月報表 |
|---|---|---|
| ![rollback](docs/screenshots/02_rollback.png) | ![settle](docs/screenshots/03_settle.png) | ![report](docs/screenshots/04_report.png) |

## 展示影片

YouTube：（上傳後補上連結）

## 授權

本專案採用 [MIT License](LICENSE)。
