/* =========================================================
   效能測試：大量支出下的月結報表與餘額查詢時間
   會建立「效能測試」群組並灌入大量資料；測完請重新執行 01～04、06 還原
   ========================================================= */
USE CampusSplitDB;
GO
SET NOCOUNT ON;

DECLARE @rounds TABLE (n INT);
INSERT INTO @rounds VALUES (1000), (10000);

IF OBJECT_ID('tempdb..#perf') IS NOT NULL DROP TABLE #perf;
CREATE TABLE #perf (支出筆數 INT, 分攤筆數 INT, 月結報表_毫秒 INT, 淨餘額查詢_毫秒 INT);

DECLARE @n INT, @g INT, @t0 DATETIME2, @ms1 INT, @ms2 INT;
DECLARE c CURSOR LOCAL FAST_FORWARD FOR SELECT n FROM @rounds ORDER BY n;
OPEN c; FETCH NEXT FROM c INTO @n;
WHILE @@FETCH_STATUS = 0
BEGIN
    -- 建立測試群組與 6 位成員（沿用 04 的 6 位使用者）
    INSERT INTO ExpenseGroups (group_name, group_type) VALUES (CONCAT(N'效能測試 ', @n), N'宿舍');
    SET @g = SCOPE_IDENTITY();
    INSERT INTO GroupMembers (group_id, user_id) SELECT @g, user_id FROM Users WHERE user_id <= 6;

    -- 灌入 @n 筆支出，全部落在 2026 年 12 月，每筆 6 人均分（金額取 6 的倍數，可整除）
    ;WITH nums AS (SELECT TOP (@n) ROW_NUMBER() OVER (ORDER BY (SELECT NULL)) AS i
                   FROM sys.all_objects a CROSS JOIN sys.all_objects b)
    INSERT INTO Expenses (group_id, payer_id, title, amount, category, expense_date)
    SELECT @g, (i % 6) + 1, CONCAT(N'測試支出 ', i), ((i % 50) + 1) * 6,
           CHOOSE((i % 4) + 1, N'水電', N'網路', N'餐飲', N'日用品'),
           DATEADD(DAY, i % 31, '2026-12-01')
    FROM nums;

    INSERT INTO ExpenseShares (expense_id, user_id, share_amount)
    SELECT e.expense_id, gm.user_id, e.amount / 6
    FROM Expenses e JOIN GroupMembers gm ON gm.group_id = e.group_id
    WHERE e.group_id = @g;

    DBCC DROPCLEANBUFFERS WITH NO_INFOMSGS;  -- 清除快取，測最慢的情況

    SET @t0 = SYSDATETIME();
    EXEC sp_MonthlyReport @group_id = @g, @year = 2026, @month = 12;
    SET @ms1 = DATEDIFF(MILLISECOND, @t0, SYSDATETIME());

    SET @t0 = SYSDATETIME();
    SELECT * FROM vw_MemberBalance WHERE group_id = @g;
    SET @ms2 = DATEDIFF(MILLISECOND, @t0, SYSDATETIME());

    INSERT INTO #perf VALUES (@n, @n * 6, @ms1, @ms2);
    FETCH NEXT FROM c INTO @n;
END
CLOSE c; DEALLOCATE c;

SELECT * FROM #perf ORDER BY 支出筆數;
GO
