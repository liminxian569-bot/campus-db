USE CampusSplitDB;
GO
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
GO

/* =========================================================
   View 1：每人淨餘額
   淨餘額 = 代墊 − 應分攤 + 已還出 − 已收回
   正數：別人欠我；負數：我欠別人
   ========================================================= */
CREATE OR ALTER VIEW vw_MemberBalance
AS
SELECT
    gm.group_id,
    g.group_name,
    gm.user_id,
    u.user_name,
    ISNULL(paid.total, 0)     AS total_paid,
    ISNULL(owed.total, 0)     AS total_owed,
    ISNULL(sent.total, 0)     AS settled_out,
    ISNULL(recv.total, 0)     AS settled_in,
    ISNULL(paid.total, 0) - ISNULL(owed.total, 0)
      + ISNULL(sent.total, 0) - ISNULL(recv.total, 0) AS net_balance
FROM GroupMembers gm
JOIN ExpenseGroups g ON g.group_id = gm.group_id
JOIN Users u         ON u.user_id  = gm.user_id
LEFT JOIN (SELECT group_id, payer_id, SUM(amount) AS total
           FROM Expenses GROUP BY group_id, payer_id) paid
       ON paid.group_id = gm.group_id AND paid.payer_id = gm.user_id
LEFT JOIN (SELECT e.group_id, s.user_id, SUM(s.share_amount) AS total
           FROM ExpenseShares s JOIN Expenses e ON e.expense_id = s.expense_id
           GROUP BY e.group_id, s.user_id) owed
       ON owed.group_id = gm.group_id AND owed.user_id = gm.user_id
LEFT JOIN (SELECT group_id, from_user_id, SUM(amount) AS total
           FROM Settlements GROUP BY group_id, from_user_id) sent
       ON sent.group_id = gm.group_id AND sent.from_user_id = gm.user_id
LEFT JOIN (SELECT group_id, to_user_id, SUM(amount) AS total
           FROM Settlements GROUP BY group_id, to_user_id) recv
       ON recv.group_id = gm.group_id AND recv.to_user_id = gm.user_id;
GO

/* =========================================================
   View 2：帳目完整性檢查
   列出「分攤加總 ≠ 支出總額」或「分攤者不是群組成員」的支出
   正常情況下這個 View 應該查不到任何資料
   ========================================================= */
CREATE OR ALTER VIEW vw_ExpenseIntegrity
AS
SELECT e.expense_id,
       e.group_id,
       e.title,
       e.amount,
       ISNULL(s.share_total, 0) AS share_total,
       ISNULL(s.non_member_cnt, 0) AS non_member_cnt,
       CASE WHEN ISNULL(s.share_total, 0) <> e.amount THEN N'分攤加總不等於總額'
            ELSE N'分攤者不是群組成員' END AS problem
FROM Expenses e
LEFT JOIN (SELECT es.expense_id,
                  SUM(es.share_amount) AS share_total,
                  SUM(CASE WHEN gm.user_id IS NULL THEN 1 ELSE 0 END) AS non_member_cnt
           FROM ExpenseShares es
           JOIN Expenses e2 ON e2.expense_id = es.expense_id
           LEFT JOIN GroupMembers gm ON gm.group_id = e2.group_id AND gm.user_id = es.user_id
           GROUP BY es.expense_id) s
       ON s.expense_id = e.expense_id
WHERE ISNULL(s.share_total, 0) <> e.amount
   OR ISNULL(s.non_member_cnt, 0) > 0;
GO

/* =========================================================
   SP 1：新增支出（均分）
   @participants 以逗號分隔的 user_id，例如 N'1,2,3,4'
   除不盡時：每人先無條件捨去到小數第 2 位，尾差由 user_id 最小者負擔
   ========================================================= */
CREATE OR ALTER PROCEDURE sp_AddExpenseEqualSplit
    @group_id     INT,
    @payer_id     INT,
    @title        NVARCHAR(100),
    @amount       DECIMAL(10,2),
    @category     NVARCHAR(20),
    @expense_date DATE,
    @participants NVARCHAR(400)
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;

    BEGIN TRY
        DECLARE @p TABLE (user_id INT PRIMARY KEY);
        INSERT INTO @p (user_id)
        SELECT DISTINCT TRY_CAST(LTRIM(RTRIM(value)) AS INT)
        FROM STRING_SPLIT(@participants, ',')
        WHERE LTRIM(RTRIM(value)) <> '';

        DECLARE @n INT = (SELECT COUNT(*) FROM @p);

        BEGIN TRANSACTION;

        IF @n = 0 OR EXISTS (SELECT 1 FROM @p WHERE user_id IS NULL)
            THROW 50001, N'至少要有一位分攤成員，且成員編號必須是數字', 1;

        IF NOT EXISTS (SELECT 1 FROM GroupMembers WHERE group_id = @group_id AND user_id = @payer_id)
            THROW 50004, N'付款人不屬於此群組', 1;

        IF EXISTS (SELECT 1 FROM @p p
                   WHERE NOT EXISTS (SELECT 1 FROM GroupMembers gm
                                     WHERE gm.group_id = @group_id AND gm.user_id = p.user_id))
            THROW 50002, N'分攤成員中有人不屬於此群組', 1;

        INSERT INTO Expenses (group_id, payer_id, title, amount, category, expense_date)
        VALUES (@group_id, @payer_id, @title, @amount, ISNULL(NULLIF(@category, N''), N'其他'), @expense_date);

        DECLARE @expense_id INT = SCOPE_IDENTITY();
        DECLARE @share DECIMAL(10,2) = ROUND(@amount / @n, 2, 1);
        DECLARE @first INT = (SELECT MIN(user_id) FROM @p);

        INSERT INTO ExpenseShares (expense_id, user_id, share_amount)
        SELECT @expense_id, user_id,
               CASE WHEN user_id = @first THEN @amount - @share * (@n - 1) ELSE @share END
        FROM @p;

        -- 最後把關：分攤加總必須等於總額，否則整筆 ROLLBACK
        IF (SELECT SUM(share_amount) FROM ExpenseShares WHERE expense_id = @expense_id) <> @amount
            THROW 50003, N'分攤加總不等於支出總額', 1;

        COMMIT TRANSACTION;
        SELECT @expense_id AS new_expense_id;
    END TRY
    BEGIN CATCH
        IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
        THROW;
    END CATCH
END;
GO

/* =========================================================
   SP 2：新增支出（不均分攤，每人金額自訂）
   @shares 為 JSON，例如 N'[{"user_id":1,"amount":300},{"user_id":2,"amount":200}]'
   ========================================================= */
CREATE OR ALTER PROCEDURE sp_AddExpenseCustomSplit
    @group_id     INT,
    @payer_id     INT,
    @title        NVARCHAR(100),
    @amount       DECIMAL(10,2),
    @category     NVARCHAR(20),
    @expense_date DATE,
    @shares       NVARCHAR(MAX)
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;

    BEGIN TRY
        IF ISJSON(@shares) <> 1
            THROW 50005, N'分攤資料格式錯誤', 1;

        DECLARE @s TABLE (user_id INT NOT NULL, share_amount DECIMAL(10,2) NOT NULL);
        INSERT INTO @s (user_id, share_amount)
        SELECT user_id, amount
        FROM OPENJSON(@shares) WITH (user_id INT '$.user_id', amount DECIMAL(10,2) '$.amount')
        WHERE amount > 0;

        BEGIN TRANSACTION;

        IF NOT EXISTS (SELECT 1 FROM @s)
            THROW 50001, N'至少要有一位分攤成員', 1;

        IF EXISTS (SELECT user_id FROM @s GROUP BY user_id HAVING COUNT(*) > 1)
            THROW 50006, N'同一位成員不能重複出現', 1;

        IF NOT EXISTS (SELECT 1 FROM GroupMembers WHERE group_id = @group_id AND user_id = @payer_id)
            THROW 50004, N'付款人不屬於此群組', 1;

        IF EXISTS (SELECT 1 FROM @s s
                   WHERE NOT EXISTS (SELECT 1 FROM GroupMembers gm
                                     WHERE gm.group_id = @group_id AND gm.user_id = s.user_id))
            THROW 50002, N'分攤成員中有人不屬於此群組', 1;

        IF (SELECT SUM(share_amount) FROM @s) <> @amount
            THROW 50003, N'分攤加總不等於支出總額', 1;

        INSERT INTO Expenses (group_id, payer_id, title, amount, category, expense_date)
        VALUES (@group_id, @payer_id, @title, @amount, ISNULL(NULLIF(@category, N''), N'其他'), @expense_date);

        DECLARE @expense_id INT = SCOPE_IDENTITY();

        INSERT INTO ExpenseShares (expense_id, user_id, share_amount)
        SELECT @expense_id, user_id, share_amount FROM @s;

        COMMIT TRANSACTION;
        SELECT @expense_id AS new_expense_id;
    END TRY
    BEGIN CATCH
        IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
        THROW;
    END CATCH
END;
GO

/* =========================================================
   SP 3：刪除支出（分攤明細由 ON DELETE CASCADE 一併刪除）
   ========================================================= */
CREATE OR ALTER PROCEDURE sp_DeleteExpense
    @expense_id INT
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;

    BEGIN TRY
        BEGIN TRANSACTION;

        IF NOT EXISTS (SELECT 1 FROM Expenses WHERE expense_id = @expense_id)
            THROW 50007, N'找不到這筆支出', 1;

        DELETE FROM Expenses WHERE expense_id = @expense_id;

        COMMIT TRANSACTION;
    END TRY
    BEGIN CATCH
        IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
        THROW;
    END CATCH
END;
GO

/* =========================================================
   SP 4：記錄還款
   規則：還款人必須真的欠錢，且還款金額不能超過他目前欠的金額
   ========================================================= */
CREATE OR ALTER PROCEDURE sp_AddSettlement
    @group_id     INT,
    @from_user_id INT,
    @to_user_id   INT,
    @amount       DECIMAL(10,2)
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;

    BEGIN TRY
        -- SERIALIZABLE：避免兩個人同時對同一位成員記還款，造成超額還款
        SET TRANSACTION ISOLATION LEVEL SERIALIZABLE;
        BEGIN TRANSACTION;

        IF @from_user_id = @to_user_id
            THROW 50008, N'還款人和收款人不能是同一人', 1;

        IF NOT EXISTS (SELECT 1 FROM GroupMembers WHERE group_id = @group_id AND user_id = @from_user_id)
           OR NOT EXISTS (SELECT 1 FROM GroupMembers WHERE group_id = @group_id AND user_id = @to_user_id)
            THROW 50002, N'還款人或收款人不屬於此群組', 1;

        DECLARE @from_balance DECIMAL(12,2) =
            (SELECT net_balance FROM vw_MemberBalance
             WHERE group_id = @group_id AND user_id = @from_user_id);

        IF @from_balance >= 0
            THROW 50009, N'還款人目前沒有欠款', 1;

        IF @amount > -@from_balance
            THROW 50010, N'還款金額超過目前欠款', 1;

        -- 收款人也要檢查：只能還給「別人欠他錢」的人，且不能還超過他應收的金額，
        -- 否則收款人會從應收變成欠款，帳目反而更亂
        DECLARE @to_balance DECIMAL(12,2) =
            (SELECT net_balance FROM vw_MemberBalance
             WHERE group_id = @group_id AND user_id = @to_user_id);

        IF @to_balance <= 0
            THROW 50024, N'收款人目前沒有應收款項', 1;

        IF @amount > @to_balance
            THROW 50025, N'還款金額超過收款人的應收金額', 1;

        INSERT INTO Settlements (group_id, from_user_id, to_user_id, amount)
        VALUES (@group_id, @from_user_id, @to_user_id, @amount);

        COMMIT TRANSACTION;
        SELECT SCOPE_IDENTITY() AS new_settlement_id;
    END TRY
    BEGIN CATCH
        IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
        THROW;
    END CATCH
END;
GO

/* =========================================================
   SP 5：建議還款方式（貪婪法，減少轉帳次數）
   每次讓「欠最多的人」還給「被欠最多的人」，直到全部歸零
   最多 n−1 筆轉帳（n 為有餘額的人數）
   ========================================================= */
CREATE OR ALTER PROCEDURE sp_SuggestSettlements
    @group_id INT
AS
BEGIN
    SET NOCOUNT ON;

    DECLARE @b TABLE (user_id INT PRIMARY KEY, bal DECIMAL(12,2));
    INSERT INTO @b (user_id, bal)
    SELECT user_id, net_balance
    FROM vw_MemberBalance
    WHERE group_id = @group_id AND net_balance <> 0;

    DECLARE @r TABLE (step INT IDENTITY(1,1), from_user_id INT, to_user_id INT, amount DECIMAL(12,2));
    DECLARE @debtor INT, @creditor INT, @d DECIMAL(12,2), @c DECIMAL(12,2), @x DECIMAL(12,2);

    WHILE EXISTS (SELECT 1 FROM @b WHERE bal < 0) AND EXISTS (SELECT 1 FROM @b WHERE bal > 0)
    BEGIN
        SELECT TOP 1 @debtor = user_id, @d = -bal FROM @b WHERE bal < 0 ORDER BY bal ASC, user_id;
        SELECT TOP 1 @creditor = user_id, @c = bal FROM @b WHERE bal > 0 ORDER BY bal DESC, user_id;

        SET @x = CASE WHEN @d < @c THEN @d ELSE @c END;

        INSERT INTO @r (from_user_id, to_user_id, amount) VALUES (@debtor, @creditor, @x);
        UPDATE @b SET bal = bal + @x WHERE user_id = @debtor;
        UPDATE @b SET bal = bal - @x WHERE user_id = @creditor;
    END

    SELECT r.step, r.from_user_id, fu.user_name AS from_name,
           r.to_user_id, tu.user_name AS to_name, r.amount
    FROM @r r
    JOIN Users fu ON fu.user_id = r.from_user_id
    JOIN Users tu ON tu.user_id = r.to_user_id
    ORDER BY r.step;
END;
GO

/* =========================================================
   SP 6：月結報表（兩個結果集：類別統計、每人本月消費）
   ========================================================= */
CREATE OR ALTER PROCEDURE sp_MonthlyReport
    @group_id INT,
    @year     INT,
    @month    INT
AS
BEGIN
    SET NOCOUNT ON;

    IF @month NOT BETWEEN 1 AND 12
        THROW 50011, N'月份必須介於 1 到 12', 1;

    DECLARE @start DATE = DATEFROMPARTS(@year, @month, 1);
    DECLARE @end   DATE = DATEADD(MONTH, 1, @start);

    SELECT category            AS 類別,
           COUNT(*)            AS 筆數,
           SUM(amount)         AS 總金額
    FROM Expenses
    WHERE group_id = @group_id AND expense_date >= @start AND expense_date < @end
    GROUP BY category
    ORDER BY SUM(amount) DESC;

    SELECT u.user_name                         AS 成員,
           ISNULL(p.paid, 0)                   AS 本月代墊,
           ISNULL(o.owed, 0)                   AS 本月應付,
           ISNULL(p.paid, 0) - ISNULL(o.owed, 0) AS 本月差額
    FROM GroupMembers gm
    JOIN Users u ON u.user_id = gm.user_id
    LEFT JOIN (SELECT payer_id, SUM(amount) AS paid
               FROM Expenses
               WHERE group_id = @group_id AND expense_date >= @start AND expense_date < @end
               GROUP BY payer_id) p ON p.payer_id = gm.user_id
    LEFT JOIN (SELECT s.user_id, SUM(s.share_amount) AS owed
               FROM ExpenseShares s JOIN Expenses e ON e.expense_id = s.expense_id
               WHERE e.group_id = @group_id AND e.expense_date >= @start AND e.expense_date < @end
               GROUP BY s.user_id) o ON o.user_id = gm.user_id
    WHERE gm.group_id = @group_id
    ORDER BY 本月差額 DESC;
END;
GO

/* =========================================================
   SP 7：建立群組
   ========================================================= */
CREATE OR ALTER PROCEDURE sp_CreateGroup
    @group_name NVARCHAR(50),
    @group_type NVARCHAR(10)
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;

    BEGIN TRY
        SET @group_name = LTRIM(RTRIM(@group_name));
        IF @group_name IS NULL OR @group_name = N''
            THROW 50012, N'請輸入群組名稱', 1;

        BEGIN TRANSACTION;
        INSERT INTO ExpenseGroups (group_name, group_type) VALUES (@group_name, @group_type);
        DECLARE @group_id INT = SCOPE_IDENTITY();
        COMMIT TRANSACTION;

        SELECT @group_id AS new_group_id;
    END TRY
    BEGIN CATCH
        IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
        THROW;
    END CATCH
END;
GO

/* =========================================================
   SP 8：加入成員
   以學號辨識同一個人：學號已存在就沿用該使用者（同一人可加入多個群組），
   不存在就先建立使用者。群組的第一位成員自動成為 admin
   ========================================================= */
CREATE OR ALTER PROCEDURE sp_AddMember
    @group_id   INT,
    @user_name  NVARCHAR(50),
    @student_no NVARCHAR(20)
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;

    BEGIN TRY
        SET @user_name  = LTRIM(RTRIM(@user_name));
        SET @student_no = UPPER(LTRIM(RTRIM(@student_no)));

        BEGIN TRANSACTION;

        IF NOT EXISTS (SELECT 1 FROM ExpenseGroups WHERE group_id = @group_id)
            THROW 50013, N'找不到這個群組', 1;

        IF @student_no IS NULL OR @student_no = N''
            THROW 50014, N'請輸入學號', 1;

        DECLARE @user_id INT = (SELECT user_id FROM Users WHERE student_no = @student_no);

        IF @user_id IS NULL
        BEGIN
            IF @user_name IS NULL OR @user_name = N''
                THROW 50015, N'新成員請輸入姓名', 1;
            INSERT INTO Users (student_no, user_name) VALUES (@student_no, @user_name);
            SET @user_id = SCOPE_IDENTITY();
        END

        IF EXISTS (SELECT 1 FROM GroupMembers WHERE group_id = @group_id AND user_id = @user_id)
            THROW 50016, N'這位成員已經在群組裡', 1;

        INSERT INTO GroupMembers (group_id, user_id, member_role)
        VALUES (@group_id, @user_id,
                CASE WHEN EXISTS (SELECT 1 FROM GroupMembers WHERE group_id = @group_id)
                     THEN N'member' ELSE N'admin' END);

        COMMIT TRANSACTION;
        SELECT @user_id AS user_id, (SELECT user_name FROM Users WHERE user_id = @user_id) AS user_name;
    END TRY
    BEGIN CATCH
        IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
        THROW;
    END CATCH
END;
GO

/* =========================================================
   SP 9：移除成員
   成員在此群組只要有任何帳務紀錄（付款、分攤、還款）就不能移除，避免帳目失去依據
   ========================================================= */
CREATE OR ALTER PROCEDURE sp_RemoveMember
    @group_id INT,
    @user_id  INT
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;

    BEGIN TRY
        BEGIN TRANSACTION;

        IF NOT EXISTS (SELECT 1 FROM GroupMembers WHERE group_id = @group_id AND user_id = @user_id)
            THROW 50017, N'這位成員不在群組裡', 1;

        IF EXISTS (SELECT 1 FROM Expenses WHERE group_id = @group_id AND payer_id = @user_id)
           OR EXISTS (SELECT 1 FROM ExpenseShares s JOIN Expenses e ON e.expense_id = s.expense_id
                      WHERE e.group_id = @group_id AND s.user_id = @user_id)
           OR EXISTS (SELECT 1 FROM Settlements WHERE group_id = @group_id
                      AND (from_user_id = @user_id OR to_user_id = @user_id))
            THROW 50018, N'這位成員已有帳務紀錄，為了保留帳目不能移除', 1;

        DELETE FROM GroupMembers WHERE group_id = @group_id AND user_id = @user_id;

        COMMIT TRANSACTION;
    END TRY
    BEGIN CATCH
        IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
        THROW;
    END CATCH
END;
GO

/* =========================================================
   SP 10：刪除群組（群組內還有支出或還款紀錄時不能刪）
   ========================================================= */
CREATE OR ALTER PROCEDURE sp_DeleteGroup
    @group_id INT
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;

    BEGIN TRY
        BEGIN TRANSACTION;

        IF NOT EXISTS (SELECT 1 FROM ExpenseGroups WHERE group_id = @group_id)
            THROW 50013, N'找不到這個群組', 1;

        IF EXISTS (SELECT 1 FROM Expenses WHERE group_id = @group_id)
           OR EXISTS (SELECT 1 FROM Settlements WHERE group_id = @group_id)
            THROW 50019, N'群組裡還有支出或還款紀錄，不能刪除', 1;

        DELETE FROM GroupMembers  WHERE group_id = @group_id;
        DELETE FROM ExpenseGroups WHERE group_id = @group_id;

        COMMIT TRANSACTION;
    END TRY
    BEGIN CATCH
        IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
        THROW;
    END CATCH
END;
GO

SELECT name AS 物件名稱,
       CASE type WHEN 'V' THEN N'View' WHEN 'P' THEN N'Stored Procedure' END AS 類型
FROM sys.objects
WHERE type IN ('V', 'P')
ORDER BY type DESC, name;
GO
