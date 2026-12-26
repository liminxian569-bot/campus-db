USE CampusSplitDB;
GO
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
SET NOCOUNT ON;
GO

IF OBJECT_ID(N'dbo.Accounts', N'U') IS NULL OR OBJECT_ID(N'dbo.Invoices', N'U') IS NULL
BEGIN
    RAISERROR(N'請先執行 09_invoice.sql 與 11_accounts.sql，再執行本檔', 16, 1);
    SET NOEXEC ON;
END
GO

IF OBJECT_ID(N'dbo.AuditLogs', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.AuditLogs (
        audit_id         BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_AuditLogs PRIMARY KEY,
        created_at       DATETIME2(3)   NOT NULL CONSTRAINT DF_AuditLogs_CreatedAt DEFAULT SYSDATETIME(),
        account_id       INT            NULL CONSTRAINT FK_AuditLogs_Account REFERENCES dbo.Accounts(account_id),
        operator_name    NVARCHAR(50)   NULL,
        db_login         NVARCHAR(128)  NOT NULL CONSTRAINT DF_AuditLogs_DbLogin DEFAULT ORIGINAL_LOGIN(),
        source           VARCHAR(10)    NOT NULL,
        request_ref      NVARCHAR(64)   NULL,
        action_type      VARCHAR(30)    NOT NULL,
        target_type      VARCHAR(20)    NOT NULL,
        target_id        INT            NOT NULL,
        group_id         INT            NULL,
        group_name       NVARCHAR(50)   NULL,
        subject_user_id  INT            NULL,
        subject_name     NVARCHAR(50)   NULL,
        amount           DECIMAL(10,2)  NULL,
        summary          NVARCHAR(400)  NOT NULL,
        old_value        NVARCHAR(MAX)  NULL,
        new_value        NVARCHAR(MAX)  NULL,
        tran_id          BIGINT         NOT NULL CONSTRAINT DF_AuditLogs_TranId DEFAULT CURRENT_TRANSACTION_ID(),
        CONSTRAINT CK_AuditLogs_Source CHECK (source IN ('manual', 'ai', 'db')),
        CONSTRAINT CK_AuditLogs_Actor CHECK (
            (source = 'db' AND account_id IS NULL) OR (source IN ('manual', 'ai') AND account_id IS NOT NULL)),
        CONSTRAINT CK_AuditLogs_Action CHECK (action_type IN (
            'EXPENSE_CREATE', 'INVOICE_EXPENSE_CREATE', 'EXPENSE_UPDATE', 'EXPENSE_DELETE',
            'SETTLEMENT_CREATE', 'SETTLEMENT_UPDATE', 'SETTLEMENT_DELETE',
            'GROUP_CREATE', 'GROUP_UPDATE', 'GROUP_DELETE',
            'MEMBER_ADD', 'MEMBER_UPDATE', 'MEMBER_REMOVE')),
        CONSTRAINT CK_AuditLogs_Target CHECK (target_type IN ('expense', 'settlement', 'group', 'member')),
        CONSTRAINT CK_AuditLogs_OldJson CHECK (old_value IS NULL OR ISJSON(old_value) = 1),
        CONSTRAINT CK_AuditLogs_NewJson CHECK (new_value IS NULL OR ISJSON(new_value) = 1),
        CONSTRAINT CK_AuditLogs_HasValue CHECK (old_value IS NOT NULL OR new_value IS NOT NULL)
    );
END
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_AuditLogs_CreatedAt' AND object_id = OBJECT_ID(N'dbo.AuditLogs'))
    CREATE INDEX IX_AuditLogs_CreatedAt ON dbo.AuditLogs (created_at DESC, audit_id DESC);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_AuditLogs_Group' AND object_id = OBJECT_ID(N'dbo.AuditLogs'))
    CREATE INDEX IX_AuditLogs_Group ON dbo.AuditLogs (group_id, created_at DESC);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_AuditLogs_Account' AND object_id = OBJECT_ID(N'dbo.AuditLogs'))
    CREATE INDEX IX_AuditLogs_Account ON dbo.AuditLogs (account_id, created_at DESC);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_AuditLogs_Target' AND object_id = OBJECT_ID(N'dbo.AuditLogs'))
    CREATE INDEX IX_AuditLogs_Target ON dbo.AuditLogs (target_type, target_id) INCLUDE (action_type, tran_id);
GO

CREATE OR ALTER FUNCTION dbo.fn_AuditMoney (@x DECIMAL(12,2))
RETURNS NVARCHAR(30)
AS
BEGIN
    DECLARE @s NVARCHAR(30) = CONVERT(NVARCHAR(30), CAST(@x AS MONEY), 1);
    RETURN CASE WHEN RIGHT(@s, 3) = N'.00' THEN LEFT(@s, LEN(@s) - 3) ELSE @s END;
END;
GO

CREATE OR ALTER FUNCTION dbo.fn_AuditActor ()
RETURNS TABLE
AS
RETURN
    SELECT a.account_id,
           a.username AS operator_name,
           CASE WHEN a.account_id IS NULL THEN 'db'
                WHEN CONVERT(VARCHAR(10), SESSION_CONTEXT(N'audit_source')) = 'ai' THEN 'ai'
                ELSE 'manual' END AS source,
           CASE WHEN a.account_id IS NULL THEN NULL
                ELSE CONVERT(NVARCHAR(64), SESSION_CONTEXT(N'audit_ref')) END AS request_ref
    FROM (SELECT TRY_CONVERT(INT, SESSION_CONTEXT(N'audit_account_id')) AS id) c
    LEFT JOIN dbo.Accounts a ON a.account_id = c.id AND a.is_active = 1;
GO

CREATE OR ALTER TRIGGER dbo.trg_AuditLogs_Protect ON dbo.AuditLogs
AFTER INSERT, UPDATE, DELETE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT EXISTS (SELECT 1 FROM inserted) AND NOT EXISTS (SELECT 1 FROM deleted) RETURN;
    IF NOT EXISTS (SELECT 1 FROM inserted)
        THROW 50301, N'操作稽核紀錄只能新增，不能刪除', 1;
    IF NOT EXISTS (SELECT 1 FROM deleted)
    BEGIN
        IF TRIGGER_NESTLEVEL() < 2
            THROW 50302, N'操作稽核紀錄只能由系統自動產生', 1;
        RETURN;
    END
    IF TRIGGER_NESTLEVEL() < 2
       OR UPDATE(created_at) OR UPDATE(account_id) OR UPDATE(operator_name) OR UPDATE(db_login)
       OR UPDATE(source) OR UPDATE(request_ref) OR UPDATE(tran_id) OR UPDATE(target_type) OR UPDATE(target_id)
       OR EXISTS (SELECT 1 FROM deleted WHERE tran_id <> CURRENT_TRANSACTION_ID() OR created_at < DATEADD(MINUTE, -30, SYSDATETIME()))
        THROW 50303, N'操作稽核紀錄已經確定，不能修改', 1;
END;
GO

CREATE OR ALTER TRIGGER dbo.trg_Expenses_Audit ON dbo.Expenses
AFTER INSERT, UPDATE, DELETE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT EXISTS (SELECT 1 FROM inserted) AND NOT EXISTS (SELECT 1 FROM deleted) RETURN;
    DECLARE @t BIGINT = CURRENT_TRANSACTION_ID();

    IF EXISTS (SELECT 1 FROM inserted) AND NOT EXISTS (SELECT 1 FROM deleted)
    BEGIN
        INSERT INTO dbo.AuditLogs (account_id, operator_name, source, request_ref, action_type, target_type, target_id,
                                   group_id, group_name, subject_user_id, subject_name, amount, summary, new_value)
        SELECT a.account_id, a.operator_name, a.source, a.request_ref, 'EXPENSE_CREATE', 'expense', i.expense_id,
               i.group_id, g.group_name, i.payer_id, u.user_name, i.amount,
               CONCAT(N'新增支出「', i.title, N'」', dbo.fn_AuditMoney(i.amount), N' 元，付款人 ', u.user_name),
               (SELECT i.expense_id, i.title, i.amount, i.category, CONVERT(CHAR(10), i.expense_date, 23) AS expense_date,
                       i.payer_id, u.user_name AS payer_name
                FOR JSON PATH, WITHOUT_ARRAY_WRAPPER)
        FROM inserted i
        CROSS JOIN dbo.fn_AuditActor() a
        LEFT JOIN dbo.ExpenseGroups g ON g.group_id = i.group_id
        LEFT JOIN dbo.Users u ON u.user_id = i.payer_id;
        RETURN;
    END

    IF EXISTS (SELECT 1 FROM inserted) AND EXISTS (SELECT 1 FROM deleted)
    BEGIN
        INSERT INTO dbo.AuditLogs (account_id, operator_name, source, request_ref, action_type, target_type, target_id,
                                   group_id, group_name, subject_user_id, subject_name, amount, summary, old_value, new_value)
        SELECT a.account_id, a.operator_name, a.source, a.request_ref, 'EXPENSE_UPDATE', 'expense', i.expense_id,
               i.group_id, g.group_name, i.payer_id, nu.user_name, i.amount,
               CONCAT(N'修改支出「', d.title, N'」',
                      IIF(d.amount <> i.amount, CONCAT(N'，金額 ', dbo.fn_AuditMoney(d.amount), N' → ', dbo.fn_AuditMoney(i.amount), N' 元'), N''),
                      IIF(d.title <> i.title, CONCAT(N'，項目改為「', i.title, N'」'), N''),
                      IIF(d.payer_id <> i.payer_id, CONCAT(N'，付款人 ', ou.user_name, N' → ', nu.user_name), N''),
                      IIF(d.category <> i.category, CONCAT(N'，類別 ', d.category, N' → ', i.category), N''),
                      IIF(d.expense_date <> i.expense_date, CONCAT(N'，日期 ', CONVERT(CHAR(10), d.expense_date, 23), N' → ', CONVERT(CHAR(10), i.expense_date, 23)), N'')),
               (SELECT d.expense_id, d.title, d.amount, d.category, CONVERT(CHAR(10), d.expense_date, 23) AS expense_date,
                       d.payer_id, ou.user_name AS payer_name FOR JSON PATH, WITHOUT_ARRAY_WRAPPER),
               (SELECT i.expense_id, i.title, i.amount, i.category, CONVERT(CHAR(10), i.expense_date, 23) AS expense_date,
                       i.payer_id, nu.user_name AS payer_name FOR JSON PATH, WITHOUT_ARRAY_WRAPPER)
        FROM inserted i
        JOIN deleted d ON d.expense_id = i.expense_id
        CROSS JOIN dbo.fn_AuditActor() a
        LEFT JOIN dbo.ExpenseGroups g ON g.group_id = i.group_id
        LEFT JOIN dbo.Users ou ON ou.user_id = d.payer_id
        LEFT JOIN dbo.Users nu ON nu.user_id = i.payer_id
        WHERE EXISTS (SELECT i.group_id, i.payer_id, i.title, i.amount, i.category, i.expense_date, i.is_recurring
                      EXCEPT SELECT d.group_id, d.payer_id, d.title, d.amount, d.category, d.expense_date, d.is_recurring);
        RETURN;
    END

    UPDATE l SET
        group_id = d.group_id, group_name = g.group_name, subject_user_id = d.payer_id, subject_name = u.user_name, amount = d.amount,
        summary = CONCAT(N'刪除支出「', d.title, N'」', dbo.fn_AuditMoney(d.amount), N' 元，付款人 ', u.user_name,
                         IIF(JSON_VALUE(l.old_value, '$.invoice.invoice_no') IS NULL, N'', CONCAT(N'（電子發票 ', JSON_VALUE(l.old_value, '$.invoice.invoice_no'), N'）'))),
        old_value = JSON_MODIFY(JSON_MODIFY(
            (SELECT d.expense_id, d.title, d.amount, d.category, CONVERT(CHAR(10), d.expense_date, 23) AS expense_date,
                    d.payer_id, u.user_name AS payer_name FOR JSON PATH, WITHOUT_ARRAY_WRAPPER),
            '$.shares', JSON_QUERY(l.old_value, '$.shares')),
            '$.invoice', JSON_QUERY(l.old_value, '$.invoice'))
    FROM dbo.AuditLogs l
    JOIN deleted d ON l.target_type = 'expense' AND l.target_id = d.expense_id
    LEFT JOIN dbo.ExpenseGroups g ON g.group_id = d.group_id
    LEFT JOIN dbo.Users u ON u.user_id = d.payer_id
    WHERE l.action_type = 'EXPENSE_DELETE' AND l.tran_id = @t;

    INSERT INTO dbo.AuditLogs (account_id, operator_name, source, request_ref, action_type, target_type, target_id,
                               group_id, group_name, subject_user_id, subject_name, amount, summary, old_value)
    SELECT a.account_id, a.operator_name, a.source, a.request_ref, 'EXPENSE_DELETE', 'expense', d.expense_id,
           d.group_id, g.group_name, d.payer_id, u.user_name, d.amount,
           CONCAT(N'刪除支出「', d.title, N'」', dbo.fn_AuditMoney(d.amount), N' 元，付款人 ', u.user_name),
           (SELECT d.expense_id, d.title, d.amount, d.category, CONVERT(CHAR(10), d.expense_date, 23) AS expense_date,
                   d.payer_id, u.user_name AS payer_name FOR JSON PATH, WITHOUT_ARRAY_WRAPPER)
    FROM deleted d
    CROSS JOIN dbo.fn_AuditActor() a
    LEFT JOIN dbo.ExpenseGroups g ON g.group_id = d.group_id
    LEFT JOIN dbo.Users u ON u.user_id = d.payer_id
    WHERE NOT EXISTS (SELECT 1 FROM dbo.AuditLogs l WHERE l.target_type = 'expense' AND l.target_id = d.expense_id
                      AND l.action_type = 'EXPENSE_DELETE' AND l.tran_id = @t);
END;
GO

CREATE OR ALTER TRIGGER dbo.trg_ExpenseShares_Audit ON dbo.ExpenseShares
AFTER INSERT, UPDATE, DELETE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT EXISTS (SELECT 1 FROM inserted) AND NOT EXISTS (SELECT 1 FROM deleted) RETURN;
    DECLARE @t BIGINT = CURRENT_TRANSACTION_ID();
    DECLARE @e TABLE (expense_id INT PRIMARY KEY, kind CHAR(1));

    INSERT INTO @e (expense_id, kind)
    SELECT x.expense_id,
           CASE WHEN e.expense_id IS NULL THEN 'D'
                WHEN EXISTS (SELECT 1 FROM dbo.AuditLogs l WHERE l.target_type = 'expense' AND l.target_id = x.expense_id
                             AND l.action_type IN ('EXPENSE_CREATE', 'INVOICE_EXPENSE_CREATE') AND l.tran_id = @t) THEN 'C'
                ELSE 'U' END
    FROM (SELECT expense_id FROM inserted UNION SELECT expense_id FROM deleted) x
    LEFT JOIN dbo.Expenses e ON e.expense_id = x.expense_id;

    UPDATE l SET new_value = JSON_MODIFY(l.new_value, '$.shares', JSON_QUERY(
        (SELECT s.user_id, u.user_name, s.share_amount FROM dbo.ExpenseShares s JOIN dbo.Users u ON u.user_id = s.user_id
         WHERE s.expense_id = l.target_id ORDER BY s.user_id FOR JSON PATH)))
    FROM dbo.AuditLogs l
    JOIN @e e ON e.kind = 'C' AND l.target_type = 'expense' AND l.target_id = e.expense_id
    WHERE l.action_type IN ('EXPENSE_CREATE', 'INVOICE_EXPENSE_CREATE') AND l.tran_id = @t;

    UPDATE l SET old_value = JSON_MODIFY(l.old_value, '$.shares', JSON_QUERY(
        (SELECT d.user_id, u.user_name, d.share_amount FROM deleted d JOIN dbo.Users u ON u.user_id = d.user_id
         WHERE d.expense_id = l.target_id ORDER BY d.user_id FOR JSON PATH)))
    FROM dbo.AuditLogs l
    JOIN @e e ON e.kind = 'D' AND l.target_type = 'expense' AND l.target_id = e.expense_id
    WHERE l.action_type = 'EXPENSE_DELETE' AND l.tran_id = @t;

    INSERT INTO dbo.AuditLogs (account_id, operator_name, source, request_ref, action_type, target_type, target_id, summary, old_value)
    SELECT a.account_id, a.operator_name, a.source, a.request_ref, 'EXPENSE_DELETE', 'expense', e.expense_id, N'刪除支出',
           JSON_MODIFY(N'{}', '$.shares', JSON_QUERY(
               (SELECT d.user_id, u.user_name, d.share_amount FROM deleted d JOIN dbo.Users u ON u.user_id = d.user_id
                WHERE d.expense_id = e.expense_id ORDER BY d.user_id FOR JSON PATH)))
    FROM @e e
    CROSS JOIN dbo.fn_AuditActor() a
    WHERE e.kind = 'D'
      AND NOT EXISTS (SELECT 1 FROM dbo.AuditLogs l WHERE l.target_type = 'expense' AND l.target_id = e.expense_id
                      AND l.action_type = 'EXPENSE_DELETE' AND l.tran_id = @t);

    INSERT INTO dbo.AuditLogs (account_id, operator_name, source, request_ref, action_type, target_type, target_id,
                               group_id, group_name, subject_user_id, subject_name, amount, summary, old_value, new_value)
    SELECT a.account_id, a.operator_name, a.source, a.request_ref, 'EXPENSE_UPDATE', 'expense', x.expense_id,
           x.group_id, g.group_name, x.payer_id, p.user_name, x.amount,
           CONCAT(N'修改支出「', x.title, N'」的分攤'),
           JSON_MODIFY(N'{}', '$.shares', JSON_QUERY(ISNULL(
               (SELECT b.user_id, u.user_name, b.share_amount
                FROM (SELECT s.user_id, s.share_amount FROM dbo.ExpenseShares s
                      WHERE s.expense_id = x.expense_id
                        AND NOT EXISTS (SELECT 1 FROM inserted i WHERE i.expense_id = s.expense_id AND i.user_id = s.user_id)
                      UNION ALL
                      SELECT d.user_id, d.share_amount FROM deleted d WHERE d.expense_id = x.expense_id) b
                JOIN dbo.Users u ON u.user_id = b.user_id ORDER BY b.user_id FOR JSON PATH), N'[]'))),
           JSON_MODIFY(N'{}', '$.shares', JSON_QUERY(ISNULL(
               (SELECT s.user_id, u.user_name, s.share_amount FROM dbo.ExpenseShares s JOIN dbo.Users u ON u.user_id = s.user_id
                WHERE s.expense_id = x.expense_id ORDER BY s.user_id FOR JSON PATH), N'[]')))
    FROM @e e
    JOIN dbo.Expenses x ON x.expense_id = e.expense_id
    CROSS JOIN dbo.fn_AuditActor() a
    LEFT JOIN dbo.ExpenseGroups g ON g.group_id = x.group_id
    LEFT JOIN dbo.Users p ON p.user_id = x.payer_id
    WHERE e.kind = 'U';
END;
GO

CREATE OR ALTER TRIGGER dbo.trg_Invoices_Audit ON dbo.Invoices
AFTER INSERT, UPDATE, DELETE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT EXISTS (SELECT 1 FROM inserted) AND NOT EXISTS (SELECT 1 FROM deleted) RETURN;
    DECLARE @t BIGINT = CURRENT_TRANSACTION_ID();

    UPDATE l SET
        action_type = 'INVOICE_EXPENSE_CREATE',
        summary = CONCAT(N'掃描電子發票 ', i.invoice_no, N' 記帳', STUFF(l.summary, 1, 4, N'')),
        new_value = JSON_MODIFY(l.new_value, '$.invoice', JSON_QUERY(
            (SELECT i.invoice_no, CONVERT(CHAR(10), i.invoice_date, 23) AS invoice_date, i.seller_ubn, i.total_amount
             FOR JSON PATH, WITHOUT_ARRAY_WRAPPER)))
    FROM dbo.AuditLogs l
    JOIN inserted i ON l.target_type = 'expense' AND l.target_id = i.expense_id
    WHERE l.action_type = 'EXPENSE_CREATE' AND l.tran_id = @t
      AND NOT EXISTS (SELECT 1 FROM deleted d WHERE d.invoice_id = i.invoice_id);

    UPDATE l SET old_value = JSON_MODIFY(l.old_value, '$.invoice', JSON_QUERY(
            (SELECT d.invoice_no, CONVERT(CHAR(10), d.invoice_date, 23) AS invoice_date, d.seller_ubn, d.total_amount
             FOR JSON PATH, WITHOUT_ARRAY_WRAPPER)))
    FROM dbo.AuditLogs l
    JOIN deleted d ON l.target_type = 'expense' AND l.target_id = d.expense_id
    WHERE l.action_type = 'EXPENSE_DELETE' AND l.tran_id = @t
      AND NOT EXISTS (SELECT 1 FROM dbo.Expenses e WHERE e.expense_id = d.expense_id);

    INSERT INTO dbo.AuditLogs (account_id, operator_name, source, request_ref, action_type, target_type, target_id, summary, old_value)
    SELECT a.account_id, a.operator_name, a.source, a.request_ref, 'EXPENSE_DELETE', 'expense', d.expense_id, N'刪除支出',
           JSON_MODIFY(N'{}', '$.invoice', JSON_QUERY(
               (SELECT d.invoice_no, CONVERT(CHAR(10), d.invoice_date, 23) AS invoice_date, d.seller_ubn, d.total_amount
                FOR JSON PATH, WITHOUT_ARRAY_WRAPPER)))
    FROM deleted d
    CROSS JOIN dbo.fn_AuditActor() a
    WHERE NOT EXISTS (SELECT 1 FROM dbo.Expenses e WHERE e.expense_id = d.expense_id)
      AND NOT EXISTS (SELECT 1 FROM dbo.AuditLogs l WHERE l.target_type = 'expense' AND l.target_id = d.expense_id
                      AND l.action_type = 'EXPENSE_DELETE' AND l.tran_id = @t);

    INSERT INTO dbo.AuditLogs (account_id, operator_name, source, request_ref, action_type, target_type, target_id,
                               group_id, group_name, subject_user_id, subject_name, amount, summary, old_value, new_value)
    SELECT a.account_id, a.operator_name, a.source, a.request_ref, 'EXPENSE_UPDATE', 'expense', x.expense_id,
           x.group_id, g.group_name, x.payer_id, p.user_name, x.amount,
           CONCAT(N'修改支出「', x.title, N'」的電子發票資料'),
           JSON_MODIFY(N'{}', '$.invoice', JSON_QUERY(
               (SELECT d.invoice_no, CONVERT(CHAR(10), d.invoice_date, 23) AS invoice_date, d.seller_ubn, d.total_amount
                FROM deleted d WHERE d.expense_id = x.expense_id FOR JSON PATH, WITHOUT_ARRAY_WRAPPER))),
           JSON_MODIFY(N'{}', '$.invoice', JSON_QUERY(
               (SELECT i.invoice_no, CONVERT(CHAR(10), i.invoice_date, 23) AS invoice_date, i.seller_ubn, i.total_amount
                FROM inserted i WHERE i.expense_id = x.expense_id FOR JSON PATH, WITHOUT_ARRAY_WRAPPER)))
    FROM dbo.Expenses x
    CROSS JOIN dbo.fn_AuditActor() a
    LEFT JOIN dbo.ExpenseGroups g ON g.group_id = x.group_id
    LEFT JOIN dbo.Users p ON p.user_id = x.payer_id
    WHERE x.expense_id IN (SELECT expense_id FROM inserted UNION SELECT expense_id FROM deleted)
      AND NOT EXISTS (SELECT 1 FROM dbo.AuditLogs l WHERE l.target_type = 'expense' AND l.target_id = x.expense_id
                      AND l.action_type IN ('EXPENSE_CREATE', 'INVOICE_EXPENSE_CREATE') AND l.tran_id = @t);
END;
GO

CREATE OR ALTER TRIGGER dbo.trg_InvoiceItems_Audit ON dbo.InvoiceItems
AFTER INSERT
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT EXISTS (SELECT 1 FROM inserted) RETURN;
    DECLARE @t BIGINT = CURRENT_TRANSACTION_ID();
    UPDATE l SET new_value = JSON_MODIFY(l.new_value, '$.invoice.items', JSON_QUERY(
        (SELECT ii.line_no, ii.item_name, ii.quantity, ii.unit_price, ii.line_amount
         FROM dbo.InvoiceItems ii WHERE ii.invoice_id = v.invoice_id ORDER BY ii.line_no FOR JSON PATH)))
    FROM dbo.AuditLogs l
    JOIN dbo.Invoices v ON l.target_type = 'expense' AND l.target_id = v.expense_id
    WHERE l.action_type = 'INVOICE_EXPENSE_CREATE' AND l.tran_id = @t
      AND v.invoice_id IN (SELECT invoice_id FROM inserted);
END;
GO

CREATE OR ALTER TRIGGER dbo.trg_Settlements_Audit ON dbo.Settlements
AFTER INSERT, UPDATE, DELETE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT EXISTS (SELECT 1 FROM inserted) AND NOT EXISTS (SELECT 1 FROM deleted) RETURN;
    DECLARE @op CHAR(1) = CASE WHEN NOT EXISTS (SELECT 1 FROM deleted) THEN 'I' WHEN NOT EXISTS (SELECT 1 FROM inserted) THEN 'D' ELSE 'U' END;

    INSERT INTO dbo.AuditLogs (account_id, operator_name, source, request_ref, action_type, target_type, target_id,
                               group_id, group_name, subject_user_id, subject_name, amount, summary, old_value, new_value)
    SELECT a.account_id, a.operator_name, a.source, a.request_ref,
           CASE @op WHEN 'I' THEN 'SETTLEMENT_CREATE' WHEN 'D' THEN 'SETTLEMENT_DELETE' ELSE 'SETTLEMENT_UPDATE' END,
           'settlement', COALESCE(i.settlement_id, d.settlement_id),
           COALESCE(i.group_id, d.group_id), g.group_name,
           COALESCE(i.from_user_id, d.from_user_id), COALESCE(fi.user_name, fd.user_name), COALESCE(i.amount, d.amount),
           CASE @op
               WHEN 'I' THEN CONCAT(N'新增還款：', fi.user_name, N' → ', ti.user_name, N' ', dbo.fn_AuditMoney(i.amount), N' 元')
               WHEN 'D' THEN CONCAT(N'刪除還款：', fd.user_name, N' → ', td.user_name, N' ', dbo.fn_AuditMoney(d.amount), N' 元')
               ELSE CONCAT(N'修改還款：', fd.user_name, N' → ', td.user_name, N' ', dbo.fn_AuditMoney(d.amount), N' 元 改為 ',
                           fi.user_name, N' → ', ti.user_name, N' ', dbo.fn_AuditMoney(i.amount), N' 元') END,
           CASE WHEN d.settlement_id IS NULL THEN NULL ELSE
               (SELECT d.settlement_id, d.from_user_id, fd.user_name AS from_name, d.to_user_id, td.user_name AS to_name, d.amount,
                       CONVERT(CHAR(19), d.settled_at, 120) AS settled_at FOR JSON PATH, WITHOUT_ARRAY_WRAPPER) END,
           CASE WHEN i.settlement_id IS NULL THEN NULL ELSE
               (SELECT i.settlement_id, i.from_user_id, fi.user_name AS from_name, i.to_user_id, ti.user_name AS to_name, i.amount,
                       CONVERT(CHAR(19), i.settled_at, 120) AS settled_at FOR JSON PATH, WITHOUT_ARRAY_WRAPPER) END
    FROM inserted i
    FULL JOIN deleted d ON d.settlement_id = i.settlement_id
    CROSS JOIN dbo.fn_AuditActor() a
    LEFT JOIN dbo.ExpenseGroups g ON g.group_id = COALESCE(i.group_id, d.group_id)
    LEFT JOIN dbo.Users fi ON fi.user_id = i.from_user_id
    LEFT JOIN dbo.Users ti ON ti.user_id = i.to_user_id
    LEFT JOIN dbo.Users fd ON fd.user_id = d.from_user_id
    LEFT JOIN dbo.Users td ON td.user_id = d.to_user_id
    WHERE @op <> 'U' OR EXISTS (SELECT i.group_id, i.from_user_id, i.to_user_id, i.amount, i.settled_at
                                EXCEPT SELECT d.group_id, d.from_user_id, d.to_user_id, d.amount, d.settled_at);
END;
GO

CREATE OR ALTER TRIGGER dbo.trg_ExpenseGroups_Audit ON dbo.ExpenseGroups
AFTER INSERT, UPDATE, DELETE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT EXISTS (SELECT 1 FROM inserted) AND NOT EXISTS (SELECT 1 FROM deleted) RETURN;
    DECLARE @op CHAR(1) = CASE WHEN NOT EXISTS (SELECT 1 FROM deleted) THEN 'I' WHEN NOT EXISTS (SELECT 1 FROM inserted) THEN 'D' ELSE 'U' END;

    INSERT INTO dbo.AuditLogs (account_id, operator_name, source, request_ref, action_type, target_type, target_id,
                               group_id, group_name, summary, old_value, new_value)
    SELECT a.account_id, a.operator_name, a.source, a.request_ref,
           CASE @op WHEN 'I' THEN 'GROUP_CREATE' WHEN 'D' THEN 'GROUP_DELETE' ELSE 'GROUP_UPDATE' END,
           'group', COALESCE(i.group_id, d.group_id), COALESCE(i.group_id, d.group_id), COALESCE(i.group_name, d.group_name),
           CASE @op
               WHEN 'I' THEN CONCAT(N'建立群組「', i.group_name, N'」（', i.group_type, N'）')
               WHEN 'D' THEN CONCAT(N'刪除群組「', d.group_name, N'」（', d.group_type, N'）')
               ELSE CONCAT(N'修改群組「', d.group_name, N'」（', d.group_type, N'）為「', i.group_name, N'」（', i.group_type, N'）') END,
           CASE WHEN d.group_id IS NULL THEN NULL ELSE
               (SELECT d.group_id, d.group_name, d.group_type FOR JSON PATH, WITHOUT_ARRAY_WRAPPER) END,
           CASE WHEN i.group_id IS NULL THEN NULL ELSE
               (SELECT i.group_id, i.group_name, i.group_type FOR JSON PATH, WITHOUT_ARRAY_WRAPPER) END
    FROM inserted i
    FULL JOIN deleted d ON d.group_id = i.group_id
    CROSS JOIN dbo.fn_AuditActor() a
    WHERE @op <> 'U' OR EXISTS (SELECT i.group_name, i.group_type EXCEPT SELECT d.group_name, d.group_type);
END;
GO

CREATE OR ALTER TRIGGER dbo.trg_GroupMembers_Audit ON dbo.GroupMembers
AFTER INSERT, UPDATE, DELETE
AS
BEGIN
    SET NOCOUNT ON;
    IF NOT EXISTS (SELECT 1 FROM inserted) AND NOT EXISTS (SELECT 1 FROM deleted) RETURN;
    DECLARE @op CHAR(1) = CASE WHEN NOT EXISTS (SELECT 1 FROM deleted) THEN 'I' WHEN NOT EXISTS (SELECT 1 FROM inserted) THEN 'D' ELSE 'U' END;

    INSERT INTO dbo.AuditLogs (account_id, operator_name, source, request_ref, action_type, target_type, target_id,
                               group_id, group_name, subject_user_id, subject_name, summary, old_value, new_value)
    SELECT a.account_id, a.operator_name, a.source, a.request_ref,
           CASE @op WHEN 'I' THEN 'MEMBER_ADD' WHEN 'D' THEN 'MEMBER_REMOVE' ELSE 'MEMBER_UPDATE' END,
           'member', COALESCE(i.user_id, d.user_id), COALESCE(i.group_id, d.group_id), g.group_name,
           COALESCE(i.user_id, d.user_id), u.user_name,
           CASE @op
               WHEN 'I' THEN CONCAT(N'加入成員 ', u.user_name, IIF(i.member_role = N'admin', N'（管理者）', N''))
               WHEN 'D' THEN CONCAT(N'移除成員 ', u.user_name)
               ELSE CONCAT(N'修改成員 ', u.user_name, N' 的角色：', d.member_role, N' → ', i.member_role) END,
           CASE WHEN d.user_id IS NULL THEN NULL ELSE
               (SELECT d.group_id, d.user_id, u.user_name, d.member_role FOR JSON PATH, WITHOUT_ARRAY_WRAPPER) END,
           CASE WHEN i.user_id IS NULL THEN NULL ELSE
               (SELECT i.group_id, i.user_id, u.user_name, i.member_role FOR JSON PATH, WITHOUT_ARRAY_WRAPPER) END
    FROM inserted i
    FULL JOIN deleted d ON d.group_id = i.group_id AND d.user_id = i.user_id
    CROSS JOIN dbo.fn_AuditActor() a
    LEFT JOIN dbo.ExpenseGroups g ON g.group_id = COALESCE(i.group_id, d.group_id)
    LEFT JOIN dbo.Users u ON u.user_id = COALESCE(i.user_id, d.user_id)
    WHERE @op <> 'U' OR EXISTS (SELECT i.member_role EXCEPT SELECT d.member_role);
END;
GO

CREATE OR ALTER PROCEDURE dbo.sp_GetAuditLogs
    @group_id     INT          = NULL,
    @account_id   INT          = NULL,
    @action_type  VARCHAR(30)  = NULL,
    @source       VARCHAR(10)  = NULL,
    @date_from    DATE         = NULL,
    @date_to      DATE         = NULL,
    @page         INT          = 1,
    @page_size    INT          = 20
AS
BEGIN
    SET NOCOUNT ON;
    IF @page IS NULL OR @page < 1 SET @page = 1;
    IF @page_size IS NULL OR @page_size < 1 OR @page_size > 100 SET @page_size = 20;
    DECLARE @from DATETIME2(3) = @date_from;
    DECLARE @to DATETIME2(3) = IIF(@date_to IS NULL, NULL, DATEADD(DAY, 1, CAST(@date_to AS DATETIME2(3))));

    SELECT COUNT(*) AS total
    FROM dbo.AuditLogs
    WHERE (@group_id IS NULL OR group_id = @group_id)
      AND (@account_id IS NULL OR account_id = @account_id)
      AND (@action_type IS NULL OR action_type = @action_type)
      AND (@source IS NULL OR source = @source)
      AND (@from IS NULL OR created_at >= @from)
      AND (@to IS NULL OR created_at < @to)
    OPTION (RECOMPILE);

    SELECT audit_id, CONVERT(CHAR(19), created_at, 120) AS created_at, account_id, operator_name,
           IIF(source = 'db', db_login, NULL) AS db_login, source, request_ref, action_type, target_type, target_id,
           group_id, group_name, subject_user_id, subject_name, amount, summary, old_value, new_value
    FROM dbo.AuditLogs
    WHERE (@group_id IS NULL OR group_id = @group_id)
      AND (@account_id IS NULL OR account_id = @account_id)
      AND (@action_type IS NULL OR action_type = @action_type)
      AND (@source IS NULL OR source = @source)
      AND (@from IS NULL OR created_at >= @from)
      AND (@to IS NULL OR created_at < @to)
    ORDER BY created_at DESC, audit_id DESC
    OFFSET (@page - 1) * @page_size ROWS FETCH NEXT @page_size ROWS ONLY
    OPTION (RECOMPILE);
END;
GO

CREATE OR ALTER PROCEDURE dbo.sp_GetAuditFilterOptions
AS
BEGIN
    SET NOCOUNT ON;
    SELECT account_id, MAX(operator_name) AS operator_name
    FROM dbo.AuditLogs WHERE account_id IS NOT NULL
    GROUP BY account_id ORDER BY MAX(operator_name);

    SELECT l.group_id, COALESCE(g.group_name, MAX(l.group_name)) AS group_name, IIF(g.group_id IS NULL, 1, 0) AS deleted
    FROM dbo.AuditLogs l LEFT JOIN dbo.ExpenseGroups g ON g.group_id = l.group_id
    WHERE l.group_id IS NOT NULL
    GROUP BY l.group_id, g.group_id, g.group_name ORDER BY l.group_id;

    SELECT action_type, COUNT(*) AS cnt FROM dbo.AuditLogs GROUP BY action_type ORDER BY action_type;
END;
GO

IF EXISTS (SELECT 1 FROM sys.database_principals WHERE name = N'campus_app')
BEGIN
    DENY SELECT, INSERT, UPDATE, DELETE, ALTER ON dbo.AuditLogs TO campus_app;
    DENY SELECT ON dbo.fn_AuditActor TO campus_app;
    GRANT EXECUTE ON dbo.sp_GetAuditLogs TO campus_app;
    GRANT EXECUTE ON dbo.sp_GetAuditFilterOptions TO campus_app;
END
GO

SELECT
    (SELECT COUNT(*) FROM sys.triggers WHERE name LIKE N'trg[_]%[_]Audit' OR name = N'trg_AuditLogs_Protect') AS 稽核觸發程序數,
    (SELECT COUNT(*) FROM dbo.AuditLogs) AS 目前稽核紀錄數,
    (SELECT COUNT(*) FROM sys.database_permissions p JOIN sys.database_principals dp ON dp.principal_id = p.grantee_principal_id
     WHERE dp.name = N'campus_app' AND p.state_desc = 'DENY' AND p.major_id = OBJECT_ID(N'dbo.AuditLogs')) AS campus_app_對稽核表的拒絕權限數;
GO

SET NOEXEC OFF;
GO
