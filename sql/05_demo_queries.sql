USE CampusSplitDB;
GO

/* ---------- 1. 群組與成員 ---------- */
SELECT g.group_name AS 群組, g.group_type AS 類型, u.user_name AS 成員, gm.member_role AS 角色
FROM GroupMembers gm
JOIN ExpenseGroups g ON g.group_id = gm.group_id
JOIN Users u         ON u.user_id  = gm.user_id
ORDER BY g.group_id, gm.member_role, u.user_id;

/* ---------- 2. 宿舍群組的支出與分攤明細 ---------- */
SELECT e.expense_id, e.title AS 項目, payer.user_name AS 付款人, e.amount AS 金額,
       u.user_name AS 分攤者, s.share_amount AS 應付
FROM Expenses e
JOIN Users payer      ON payer.user_id = e.payer_id
JOIN ExpenseShares s  ON s.expense_id  = e.expense_id
JOIN Users u          ON u.user_id     = s.user_id
WHERE e.group_id = 1
ORDER BY e.expense_date, e.expense_id, u.user_id;

/* ---------- 3. 每人淨餘額 ---------- */
SELECT group_name AS 群組, user_name AS 成員, total_paid AS 代墊,
       total_owed AS 應分攤, settled_out AS 已還出, settled_in AS 已收回,
       net_balance AS 淨餘額
FROM vw_MemberBalance
ORDER BY group_id, net_balance DESC;

/* ---------- 4. 帳目平衡驗證：每個群組淨餘額總和必須為 0 ---------- */
SELECT group_id, group_name AS 群組, SUM(net_balance) AS 淨餘額總和
FROM vw_MemberBalance
GROUP BY group_id, group_name;

/* ---------- 5. 完整性檢查 View：正常應查無資料 ---------- */
SELECT * FROM vw_ExpenseIntegrity;

/* ---------- 6. 新增均分支出 ---------- */
EXEC sp_AddExpenseEqualSplit 1, 3, N'冷氣清潔', 800, N'日用品', '2026-11-25', N'1,2,3,4';
SELECT TOP 1 * FROM Expenses ORDER BY expense_id DESC;

/* ---------- 7. 新增不均分攤支出（每人金額不同）---------- */
EXEC sp_AddExpenseCustomSplit 1, 2, N'週末採買', 1000, N'日用品', '2026-11-28',
     N'[{"user_id":1,"amount":400},{"user_id":2,"amount":300},{"user_id":3,"amount":200},{"user_id":4,"amount":100}]';

/* ---------- 8. 交易控制：分攤名單混入非群組成員 → 整筆 ROLLBACK ---------- */
DECLARE @before INT = (SELECT COUNT(*) FROM Expenses);
BEGIN TRY
    EXEC sp_AddExpenseEqualSplit 1, 1, N'錯誤示範', 500, N'其他', '2026-11-25', N'1,2,6';
END TRY
BEGIN CATCH
    SELECT ERROR_NUMBER() AS 錯誤代碼, ERROR_MESSAGE() AS 錯誤訊息;
END CATCH;
SELECT @before AS 執行前筆數, (SELECT COUNT(*) FROM Expenses) AS 執行後筆數;
GO

/* ---------- 9. 交易控制：不均分攤加總 ≠ 總額 → 整筆 ROLLBACK ---------- */
DECLARE @before INT = (SELECT COUNT(*) FROM Expenses);
BEGIN TRY
    EXEC sp_AddExpenseCustomSplit 1, 1, N'金額對不上', 1000, N'其他', '2026-11-28',
         N'[{"user_id":1,"amount":500},{"user_id":2,"amount":400}]';
END TRY
BEGIN CATCH
    SELECT ERROR_NUMBER() AS 錯誤代碼, ERROR_MESSAGE() AS 錯誤訊息;
END CATCH;
SELECT @before AS 執行前筆數, (SELECT COUNT(*) FROM Expenses) AS 執行後筆數;
GO

/* ---------- 10. CHECK 約束：負數金額被拒絕 ---------- */
BEGIN TRY
    INSERT INTO Expenses (group_id, payer_id, title, amount, expense_date)
    VALUES (1, 1, N'負數測試', -100, '2026-11-25');
END TRY
BEGIN CATCH
    SELECT ERROR_MESSAGE() AS 錯誤訊息;
END CATCH;
GO

/* ---------- 11. 還款：超額還款會被拒絕 ---------- */
BEGIN TRY
    EXEC sp_AddSettlement 1, 4, 2, 99999;
END TRY
BEGIN CATCH
    SELECT ERROR_NUMBER() AS 錯誤代碼, ERROR_MESSAGE() AS 錯誤訊息;
END CATCH;

EXEC sp_AddSettlement 1, 4, 2, 200;
SELECT user_name AS 成員, net_balance AS 淨餘額
FROM vw_MemberBalance WHERE group_id = 1 ORDER BY net_balance DESC;

/* ---------- 12. 建議還款方式（最少轉帳次數，貪婪法）---------- */
EXEC sp_SuggestSettlements @group_id = 3;

/* ---------- 13. 月結報表 ---------- */
EXEC sp_MonthlyReport @group_id = 1, @year = 2026, @month = 11;
GO
