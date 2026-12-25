USE master;
GO

IF DB_ID(N'CampusIndexTest') IS NOT NULL
BEGIN
    ALTER DATABASE CampusIndexTest SET SINGLE_USER WITH ROLLBACK IMMEDIATE;
    DROP DATABASE CampusIndexTest;
END
GO

CREATE DATABASE CampusIndexTest;
GO

USE CampusIndexTest;
GO
SET NOCOUNT ON;

CREATE TABLE Expenses (
    expense_id    INT IDENTITY(1,1) PRIMARY KEY,
    group_id      INT            NOT NULL,
    payer_id      INT            NOT NULL,
    title         NVARCHAR(100)  NOT NULL,
    amount        DECIMAL(10,2)  NOT NULL CHECK (amount > 0),
    category      NVARCHAR(20)   NOT NULL DEFAULT N'其他',
    expense_date  DATE           NOT NULL,
    is_recurring  BIT            NOT NULL DEFAULT 0,
    created_at    DATETIME2      NOT NULL DEFAULT SYSDATETIME()
);

CREATE TABLE ExpenseShares (
    expense_id    INT           NOT NULL REFERENCES Expenses(expense_id),
    user_id       INT           NOT NULL,
    share_amount  DECIMAL(10,2) NOT NULL CHECK (share_amount >= 0),
    PRIMARY KEY (expense_id, user_id)
);

;WITH g AS (SELECT TOP (100) ROW_NUMBER() OVER (ORDER BY (SELECT NULL)) AS k FROM sys.all_objects),
      n AS (SELECT TOP (1000) ROW_NUMBER() OVER (ORDER BY (SELECT NULL)) AS i
            FROM sys.all_objects a CROSS JOIN sys.all_objects b)
INSERT INTO Expenses (group_id, payer_id, title, amount, category, expense_date)
SELECT g.k, (n.i % 6) + 1, CONCAT(N'測試支出 ', n.i), ((n.i % 50) + 1) * 6,
       CHOOSE((n.i % 4) + 1, N'水電', N'網路', N'餐飲', N'日用品'),
       DATEADD(DAY, n.i % 365, '2026-01-01')
FROM g CROSS JOIN n;

;WITH u AS (SELECT TOP (6) ROW_NUMBER() OVER (ORDER BY (SELECT NULL)) AS user_id FROM sys.all_objects)
INSERT INTO ExpenseShares (expense_id, user_id, share_amount)
SELECT e.expense_id, u.user_id, e.amount / 6
FROM Expenses e CROSS JOIN u;

SELECT (SELECT COUNT(*) FROM Expenses) AS 支出筆數,
       (SELECT COUNT(*) FROM ExpenseShares) AS 分攤筆數,
       (SELECT COUNT(*) FROM Expenses WHERE group_id = 50 AND expense_date >= '2026-12-01' AND expense_date < '2027-01-01') AS 查詢群組當月筆數;
GO

CREATE OR ALTER PROCEDURE run_monthly
AS
BEGIN
    SET NOCOUNT ON;
    SELECT category AS 類別, COUNT(*) AS 筆數, SUM(amount) AS 總金額
    FROM Expenses
    WHERE group_id = 50 AND expense_date >= '2026-12-01' AND expense_date < '2027-01-01'
    GROUP BY category
    ORDER BY SUM(amount) DESC;

    SELECT s.user_id AS 成員, SUM(s.share_amount) AS 本月應付
    FROM ExpenseShares s
    JOIN Expenses e ON e.expense_id = s.expense_id
    WHERE e.group_id = 50 AND e.expense_date >= '2026-12-01' AND e.expense_date < '2027-01-01'
    GROUP BY s.user_id;
END;
GO

PRINT N'===== 第 1 輪：沒有索引 =====';
CHECKPOINT; DBCC DROPCLEANBUFFERS WITH NO_INFOMSGS;
SET STATISTICS IO, TIME ON;
EXEC run_monthly WITH RECOMPILE;
SET STATISTICS IO, TIME OFF;
GO

CREATE INDEX IX_Expenses_Group_Date ON Expenses(group_id, expense_date);
GO

PRINT N'===== 第 2 輪：本專題的索引 IX_Expenses_Group_Date =====';
CHECKPOINT; DBCC DROPCLEANBUFFERS WITH NO_INFOMSGS;
SET STATISTICS IO, TIME ON;
EXEC run_monthly WITH RECOMPILE;
SET STATISTICS IO, TIME OFF;
GO

DROP INDEX IX_Expenses_Group_Date ON Expenses;
CREATE INDEX IX_Expenses_Group_Date ON Expenses(group_id, expense_date) INCLUDE (category, amount);
GO

PRINT N'===== 第 3 輪：涵蓋索引（加上 INCLUDE category, amount） =====';
CHECKPOINT; DBCC DROPCLEANBUFFERS WITH NO_INFOMSGS;
SET STATISTICS IO, TIME ON;
EXEC run_monthly WITH RECOMPILE;
SET STATISTICS IO, TIME OFF;
GO

USE master;
GO
ALTER DATABASE CampusIndexTest SET SINGLE_USER WITH ROLLBACK IMMEDIATE;
DROP DATABASE CampusIndexTest;
GO
