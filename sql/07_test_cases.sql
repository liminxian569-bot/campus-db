/* =========================================================
   測試案例：交易控制、約束與權限（共 27 組）
   需先執行 01～04、06 與 09（未執行 09 時，第 24～27 組會顯示失敗）；執行後會在資料庫中新增測試資料，
   若要回到初始狀態，請重新執行 01～04、06
   ========================================================= */
USE CampusSplitDB;
GO

SET NOCOUNT ON;
IF OBJECT_ID('tempdb..#r') IS NOT NULL DROP TABLE #r;
CREATE TABLE #r (no INT, 測試項目 NVARCHAR(100), 預期 NVARCHAR(60), 實際 NVARCHAR(200), 結果 NVARCHAR(4));
GO

-- 小工具：記錄結果
CREATE OR ALTER PROCEDURE #log @no INT, @name NVARCHAR(100), @expect NVARCHAR(60), @actual NVARCHAR(200), @ok BIT
AS INSERT INTO #r VALUES (@no, @name, @expect, @actual, CASE WHEN @ok = 1 THEN N'通過' ELSE N'失敗' END);
GO

DECLARE @id INT, @n INT, @b INT, @err INT, @msg NVARCHAR(200);
DECLARE @t TABLE (new_id INT);

/* 1. 均分：1200 元 4 人，每人 300 */
INSERT INTO @t EXEC sp_AddExpenseEqualSplit 1, 1, N'測試均分', 1200, N'其他', '2026-12-01', N'1,2,3,4';
SELECT @id = MAX(new_id) FROM @t; DELETE FROM @t;
SELECT @n = COUNT(*) FROM ExpenseShares WHERE expense_id = @id AND share_amount = 300;
DECLARE @a NVARCHAR(200) = CONCAT(@n, N' 人各 300'), @ok BIT = IIF(@n = 4, 1, 0);
EXEC #log 1, N'均分 1200 元給 4 人', N'每人 300', @a, @ok;

/* 2. 除不盡：100 元 3 人，加總仍為 100，尾差給編號最小者 */
INSERT INTO @t EXEC sp_AddExpenseEqualSplit 1, 1, N'測試除不盡', 100, N'其他', '2026-12-01', N'2,3,4';
SELECT @id = MAX(new_id) FROM @t; DELETE FROM @t;
SET @msg = (SELECT STRING_AGG(CONVERT(NVARCHAR(20), share_amount), N'、') WITHIN GROUP (ORDER BY user_id) FROM ExpenseShares WHERE expense_id = @id);
SET @ok = IIF(@msg = N'33.34、33.33、33.33', 1, 0);
EXEC #log 2, N'均分 100 元給 3 人（除不盡）', N'33.34、33.33、33.33', @msg, @ok;

/* 3. 自訂分攤：加總正確 */
INSERT INTO @t EXEC sp_AddExpenseCustomSplit 1, 2, N'測試自訂', 1000, N'其他', '2026-12-01',
    N'[{"user_id":1,"amount":400},{"user_id":2,"amount":300},{"user_id":3,"amount":300}]';
SELECT @id = MAX(new_id) FROM @t; DELETE FROM @t;
DECLARE @sum DECIMAL(12,2) = (SELECT SUM(share_amount) FROM ExpenseShares WHERE expense_id = @id);
SELECT @a = CONCAT(N'加總 ', @sum), @ok = IIF(@sum = 1000, 1, 0);
EXEC #log 3, N'自訂分攤 400+300+300', N'成功，加總 1000', @a, @ok;
GO

-- 預期會失敗的案例：檢查錯誤代碼，並確認 Expenses 筆數沒有改變（已 ROLLBACK）
CREATE OR ALTER PROCEDURE #expectError @no INT, @name NVARCHAR(100), @code INT, @sql NVARCHAR(MAX)
AS
BEGIN
    DECLARE @before INT = (SELECT COUNT(*) FROM Expenses) + (SELECT COUNT(*) FROM Settlements)
                        + (SELECT COUNT(*) FROM GroupMembers) + (SELECT COUNT(*) FROM ExpenseGroups);
    DECLARE @err INT = 0, @msg NVARCHAR(200) = N'沒有錯誤';
    BEGIN TRY
        EXEC sp_executesql @sql;
    END TRY
    BEGIN CATCH
        SELECT @err = ERROR_NUMBER(), @msg = ERROR_MESSAGE();
    END CATCH
    DECLARE @after INT = (SELECT COUNT(*) FROM Expenses) + (SELECT COUNT(*) FROM Settlements)
                       + (SELECT COUNT(*) FROM GroupMembers) + (SELECT COUNT(*) FROM ExpenseGroups);
    DECLARE @actual NVARCHAR(200) = CONCAT(@err, N' ', LEFT(@msg, 60), CASE WHEN @before = @after THEN N'（資料未變動）' ELSE N'（資料有變動！）' END);
    DECLARE @exp NVARCHAR(60) = CONCAT(N'錯誤 ', @code, N' 且資料未變動');
    DECLARE @ok BIT = IIF(@err = @code AND @before = @after, 1, 0);
    EXEC #log @no, @name, @exp, @actual, @ok;
END;
GO

EXEC #expectError 4,  N'分攤名單混入非群組成員',   50002, N'EXEC sp_AddExpenseEqualSplit 1, 1, N''x'', 500, N''其他'', ''2026-12-01'', N''1,2,6''';
EXEC #expectError 5,  N'自訂分攤加總 900 ≠ 1000',  50003, N'EXEC sp_AddExpenseCustomSplit 1, 1, N''x'', 1000, N''其他'', ''2026-12-01'', N''[{"user_id":1,"amount":500},{"user_id":2,"amount":400}]''';
EXEC #expectError 6,  N'付款人不屬於群組',         50004, N'EXEC sp_AddExpenseEqualSplit 1, 6, N''x'', 500, N''其他'', ''2026-12-01'', N''1,2''';
EXEC #expectError 7,  N'分攤名單為空',             50001, N'EXEC sp_AddExpenseEqualSplit 1, 1, N''x'', 500, N''其他'', ''2026-12-01'', N''''';
EXEC #expectError 8,  N'自訂分攤同一人重複出現',   50006, N'EXEC sp_AddExpenseCustomSplit 1, 1, N''x'', 200, N''其他'', ''2026-12-01'', N''[{"user_id":1,"amount":100},{"user_id":1,"amount":100}]''';
EXEC #expectError 9,  N'直接 INSERT 負數金額',       547, N'INSERT INTO Expenses (group_id, payer_id, title, amount, expense_date) VALUES (1, 1, N''x'', -100, ''2026-12-01'')';
EXEC #expectError 10, N'透過預存程序輸入金額 0',      547, N'EXEC sp_AddExpenseEqualSplit 1, 1, N''x'', 0, N''其他'', ''2026-12-01'', N''1,2''';
GO

/* 11. 正常還款 */
DECLARE @before INT = (SELECT COUNT(*) FROM Settlements);
EXEC sp_AddSettlement 1, 4, 2, 100;
DECLARE @after INT = (SELECT COUNT(*) FROM Settlements);
DECLARE @a NVARCHAR(200) = CONCAT(N'新增 ', @after - @before, N' 筆'), @ok BIT = IIF(@after - @before = 1, 1, 0);
EXEC #log 11, N'正常還款 100 元', N'新增 1 筆還款', @a, @ok;
GO

EXEC #expectError 12, N'還款金額超過欠款',     50010, N'EXEC sp_AddSettlement 1, 4, 2, 99999';
EXEC #expectError 13, N'沒有欠款的人還款',     50009, N'EXEC sp_AddSettlement 1, 2, 1, 10';
EXEC #expectError 14, N'還款給自己',           50008, N'EXEC sp_AddSettlement 1, 4, 4, 10';
GO

/* 15. 刪除支出：分攤明細一併刪除（ON DELETE CASCADE） */
DECLARE @id INT = (SELECT MAX(expense_id) FROM Expenses WHERE title = N'測試自訂');
EXEC sp_DeleteExpense @id;
DECLARE @left INT = (SELECT COUNT(*) FROM ExpenseShares WHERE expense_id = @id);
DECLARE @a NVARCHAR(200) = CONCAT(N'剩餘 ', @left, N' 筆'), @ok BIT = IIF(@left = 0, 1, 0);
EXEC #log 15, N'刪除支出時分攤明細一併刪除', N'剩餘分攤 0 筆', @a, @ok;
GO

/* 16. 同一學號加入第二個群組：沿用同一位使用者 */
DECLARE @users INT = (SELECT COUNT(*) FROM Users);
DECLARE @t TABLE (user_id INT, user_name NVARCHAR(50));
INSERT INTO @t EXEC sp_AddMember 2, N'', N'B11500001';
DECLARE @users2 INT = (SELECT COUNT(*) FROM Users);
DECLARE @a NVARCHAR(200) = CONCAT(N'使用者數 ', @users, N' → ', @users2), @ok BIT = IIF(@users = @users2, 1, 0);
EXEC #log 16, N'同一學號加入第二個群組', N'不新增使用者，沿用原本的人', @a, @ok;
GO

EXEC #expectError 17, N'重複加入同一位成員',       50016, N'EXEC sp_AddMember 1, N'''', N''B11500001''';
EXEC #expectError 18, N'移除已有帳務紀錄的成員',   50018, N'EXEC sp_RemoveMember 1, 1';
EXEC #expectError 19, N'刪除仍有支出的群組',       50019, N'EXEC sp_DeleteGroup 1';
GO

/* 20. 帳目平衡：每個群組淨餘額加總為 0，且完整性檢查查無異常 */
DECLARE @bad INT = (SELECT COUNT(*) FROM (SELECT group_id FROM vw_MemberBalance GROUP BY group_id HAVING SUM(net_balance) <> 0) x);
DECLARE @issues INT = (SELECT COUNT(*) FROM vw_ExpenseIntegrity);
DECLARE @a NVARCHAR(200) = CONCAT(N'不平衡 ', @bad, N' 組、異常 ', @issues, N' 筆'), @ok BIT = IIF(@bad = 0 AND @issues = 0, 1, 0);
EXEC #log 20, N'每個群組淨餘額加總為 0、無異常支出', N'不平衡 0 組、異常 0 筆', @a, @ok;
GO

/* 21. 最小權限：網頁帳號不能直接寫入資料表（需先執行 06） */
DECLARE @err INT = 0;
IF USER_ID(N'campus_app') IS NULL
    SET @err = -1;
ELSE
BEGIN
    EXECUTE AS USER = N'campus_app';
    BEGIN TRY
        INSERT INTO Expenses (group_id, payer_id, title, amount, expense_date) VALUES (1, 1, N'繞過', 1, '2026-12-01');
    END TRY
    BEGIN CATCH
        SET @err = ERROR_NUMBER();
    END CATCH
    REVERT;
END
DECLARE @a NVARCHAR(200) = IIF(@err = -1, N'尚未執行 06', CONCAT(N'錯誤 ', @err)), @ok BIT = IIF(@err = 229, 1, 0);
EXEC #log 21, N'網頁帳號 campus_app 直接 INSERT', N'錯誤 229（權限不足）', @a, @ok;
GO

/* 22～23. 還款時也檢查收款人：只能還給被欠錢的人，且不能超過他的應收金額
   依目前餘額動態挑選測試對象，不受前面測試資料影響 */
DECLARE @from INT, @to INT, @debt DECIMAL(12,2), @recv DECIMAL(12,2), @sql NVARCHAR(400);
SELECT TOP 1 @from = user_id, @debt = -net_balance FROM vw_MemberBalance WHERE group_id = 1 AND net_balance < 0 ORDER BY net_balance;
SELECT TOP 1 @to = user_id FROM vw_MemberBalance WHERE group_id = 1 AND net_balance <= 0 AND user_id <> @from;
SET @sql = CONCAT(N'EXEC sp_AddSettlement 1, ', @from, N', ', ISNULL(@to, 0), N', 1');
EXEC #expectError 22, N'還款給沒有應收款項的人', 50024, @sql;

SET @to = NULL;
SELECT TOP 1 @to = user_id, @recv = net_balance FROM vw_MemberBalance
WHERE group_id = 1 AND net_balance > 0 AND net_balance + 1 <= @debt ORDER BY net_balance;
SET @sql = CONCAT(N'EXEC sp_AddSettlement 1, ', @from, N', ', ISNULL(@to, 0), N', ', ISNULL(@recv, 0) + 1);
EXEC #expectError 23, N'還款金額超過收款人的應收金額', 50025, @sql;
GO

/* 24. 電子發票：依品項分攤，三張表都寫入，且分攤加總等於發票總額 */
IF OBJECT_ID(N'Invoices') IS NULL
    EXEC #log 24, N'電子發票依品項分攤', N'成功，分攤加總 = 發票總額', N'尚未執行 09', 0;
ELSE
BEGIN
    DECLARE @t TABLE (new_id INT);
    INSERT INTO @t EXEC sp_AddInvoiceExpense 1, 1, N'測試發票', N'餐飲',
        N'{"invoice_no":"TT00000001","invoice_date":"2026-12-01","seller_ubn":"12345678","total":100,
           "items":[{"name":"便當","qty":1,"price":70,"sharers":[1,2]},{"name":"紅茶","qty":1,"price":30,"sharers":[1,2,3]}]}';
    DECLARE @id INT = (SELECT MAX(new_id) FROM @t);
    DECLARE @sum DECIMAL(12,2) = (SELECT SUM(share_amount) FROM ExpenseShares WHERE expense_id = @id);
    DECLARE @items INT = (SELECT COUNT(*) FROM InvoiceItems ii JOIN Invoices i ON i.invoice_id = ii.invoice_id WHERE i.expense_id = @id);
    DECLARE @a NVARCHAR(200) = CONCAT(N'品項 ', @items, N' 筆、分攤加總 ', @sum), @ok BIT = IIF(@items = 2 AND @sum = 100, 1, 0);
    EXEC #log 24, N'電子發票依品項分攤', N'品項 2 筆、分攤加總 100', @a, @ok;
END
GO

EXEC #expectError 25, N'同一張發票重複記帳', 50020, N'EXEC sp_AddInvoiceExpense 1, 1, N''x'', N''餐飲'', N''{"invoice_no":"TT00000001","invoice_date":"2026-12-01","seller_ubn":"12345678","total":100,"items":[{"name":"a","qty":1,"price":100,"sharers":[1]}]}''';
EXEC #expectError 26, N'發票品項加總不等於總額', 50021, N'EXEC sp_AddInvoiceExpense 1, 1, N''x'', N''餐飲'', N''{"invoice_no":"TT00000002","invoice_date":"2026-12-01","seller_ubn":"12345678","total":100,"items":[{"name":"a","qty":1,"price":90,"sharers":[1]}]}''';
EXEC #expectError 27, N'發票品項沒有指定分攤的人', 50023, N'EXEC sp_AddInvoiceExpense 1, 1, N''x'', N''餐飲'', N''{"invoice_no":"TT00000003","invoice_date":"2026-12-01","seller_ubn":"12345678","total":100,"items":[{"name":"a","qty":1,"price":100,"sharers":[]}]}''';
GO

SELECT no AS 編號, 測試項目, 預期, 實際, 結果 FROM #r ORDER BY no;
SELECT COUNT(*) AS 總數, SUM(CASE WHEN 結果 = N'通過' THEN 1 ELSE 0 END) AS 通過數 FROM #r;
GO
