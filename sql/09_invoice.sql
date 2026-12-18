/* =========================================================
   期末延伸：掃電子發票自動記帳，依品項分攤
   需先執行 01～03（建議在 06 之前或之後皆可）
   - Invoices：一張發票對應一筆支出，發票號碼不可重複（同一張發票不能記兩次帳）
   - InvoiceItems：發票上的每個品項
   - InvoiceItemShares：每個品項由哪些人分攤
   分攤規則：每個品項由勾選的人均分，除不盡的尾差給該品項中編號最小的人，
            再把每個人在各品項的金額加總，寫入 ExpenseShares
   ========================================================= */
USE CampusSplitDB;
GO
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
GO

CREATE TABLE Invoices (
    invoice_id    INT IDENTITY(1,1) PRIMARY KEY,
    expense_id    INT           NOT NULL UNIQUE,
    invoice_no    CHAR(10)      NOT NULL
        CONSTRAINT UQ_Invoices_No UNIQUE
        CONSTRAINT CK_Invoices_No CHECK (invoice_no LIKE '[A-Z][A-Z][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]'),
    invoice_date  DATE          NOT NULL,
    seller_ubn    CHAR(8)       NOT NULL,
    total_amount  DECIMAL(10,2) NOT NULL,
    CONSTRAINT FK_Invoices_Expense FOREIGN KEY (expense_id)
        REFERENCES Expenses(expense_id) ON DELETE CASCADE
);
GO

CREATE TABLE InvoiceItems (
    invoice_id   INT           NOT NULL,
    line_no      INT           NOT NULL,
    item_name    NVARCHAR(100) NOT NULL,
    quantity     DECIMAL(10,2) NOT NULL,
    unit_price   DECIMAL(10,2) NOT NULL,
    line_amount  AS CAST(quantity * unit_price AS DECIMAL(12,2)) PERSISTED,
    CONSTRAINT PK_InvoiceItems PRIMARY KEY (invoice_id, line_no),
    CONSTRAINT FK_InvoiceItems_Invoice FOREIGN KEY (invoice_id)
        REFERENCES Invoices(invoice_id) ON DELETE CASCADE
);
GO

CREATE TABLE InvoiceItemShares (
    invoice_id  INT NOT NULL,
    line_no     INT NOT NULL,
    user_id     INT NOT NULL,
    CONSTRAINT PK_InvoiceItemShares PRIMARY KEY (invoice_id, line_no, user_id),
    CONSTRAINT FK_InvoiceItemShares_Item FOREIGN KEY (invoice_id, line_no)
        REFERENCES InvoiceItems(invoice_id, line_no) ON DELETE CASCADE,
    CONSTRAINT FK_InvoiceItemShares_User FOREIGN KEY (user_id) REFERENCES Users(user_id)
);
GO

/* =========================================================
   SP：用發票新增支出（依品項分攤）
   @invoice 為 JSON，例如：
   {"invoice_no":"AB12345678","invoice_date":"2026-12-17","seller_ubn":"12345678","total":232,
    "items":[{"name":"大亨堡","qty":2,"price":45,"sharers":[1,2]},
             {"name":"可樂","qty":2,"price":29,"sharers":[2,3]}]}
   ========================================================= */
CREATE OR ALTER PROCEDURE sp_AddInvoiceExpense
    @group_id  INT,
    @payer_id  INT,
    @title     NVARCHAR(100),
    @category  NVARCHAR(20),
    @invoice   NVARCHAR(MAX)
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;

    BEGIN TRY
        IF ISJSON(@invoice) <> 1
            THROW 50005, N'發票資料格式錯誤', 1;

        DECLARE @no CHAR(10)       = JSON_VALUE(@invoice, '$.invoice_no');
        DECLARE @date DATE         = TRY_CAST(JSON_VALUE(@invoice, '$.invoice_date') AS DATE);
        DECLARE @ubn CHAR(8)       = ISNULL(JSON_VALUE(@invoice, '$.seller_ubn'), '00000000');
        DECLARE @total DECIMAL(10,2) = TRY_CAST(JSON_VALUE(@invoice, '$.total') AS DECIMAL(10,2));

        -- 品項
        DECLARE @items TABLE (line_no INT PRIMARY KEY, item_name NVARCHAR(100), quantity DECIMAL(10,2), unit_price DECIMAL(10,2), sharers NVARCHAR(MAX));
        INSERT INTO @items
        SELECT CAST([key] AS INT) + 1,
               LEFT(JSON_VALUE(value, '$.name'), 100),
               TRY_CAST(JSON_VALUE(value, '$.qty') AS DECIMAL(10,2)),
               TRY_CAST(JSON_VALUE(value, '$.price') AS DECIMAL(10,2)),
               JSON_QUERY(value, '$.sharers')
        FROM OPENJSON(@invoice, '$.items');

        -- 每個品項的分攤人
        DECLARE @sh TABLE (line_no INT, user_id INT, PRIMARY KEY (line_no, user_id));
        INSERT INTO @sh
        SELECT DISTINCT i.line_no, TRY_CAST(s.value AS INT)
        FROM @items i CROSS APPLY OPENJSON(i.sharers) s;

        BEGIN TRANSACTION;

        IF @date IS NULL OR @total IS NULL OR @total <= 0
            THROW 50022, N'發票日期或金額不正確', 1;

        IF EXISTS (SELECT 1 FROM Invoices WHERE invoice_no = @no)
            THROW 50020, N'這張發票已經記過帳了，不能重複記帳', 1;

        IF NOT EXISTS (SELECT 1 FROM @items)
            THROW 50001, N'發票沒有任何品項', 1;

        IF EXISTS (SELECT 1 FROM @items WHERE item_name IS NULL OR quantity IS NULL OR unit_price IS NULL)
            THROW 50005, N'品項資料不完整', 1;

        IF EXISTS (SELECT 1 FROM @items i WHERE NOT EXISTS (SELECT 1 FROM @sh s WHERE s.line_no = i.line_no))
            THROW 50023, N'每個品項至少要有一位分攤的人', 1;

        IF NOT EXISTS (SELECT 1 FROM GroupMembers WHERE group_id = @group_id AND user_id = @payer_id)
            THROW 50004, N'付款人不屬於此群組', 1;

        IF EXISTS (SELECT 1 FROM @sh s WHERE s.user_id IS NULL OR NOT EXISTS
                    (SELECT 1 FROM GroupMembers gm WHERE gm.group_id = @group_id AND gm.user_id = s.user_id))
            THROW 50002, N'分攤成員中有人不屬於此群組', 1;

        IF (SELECT SUM(CAST(quantity * unit_price AS DECIMAL(12,2))) FROM @items) <> @total
            THROW 50021, N'品項金額加總與發票總額不符', 1;

        -- 寫入支出、發票、品項、品項分攤
        INSERT INTO Expenses (group_id, payer_id, title, amount, category, expense_date)
        VALUES (@group_id, @payer_id, ISNULL(NULLIF(@title, N''), CONCAT(N'發票 ', @no)), @total,
                ISNULL(NULLIF(@category, N''), N'其他'), @date);
        DECLARE @expense_id INT = SCOPE_IDENTITY();

        INSERT INTO Invoices (expense_id, invoice_no, invoice_date, seller_ubn, total_amount)
        VALUES (@expense_id, @no, @date, @ubn, @total);
        DECLARE @invoice_id INT = SCOPE_IDENTITY();

        INSERT INTO InvoiceItems (invoice_id, line_no, item_name, quantity, unit_price)
        SELECT @invoice_id, line_no, item_name, quantity, unit_price FROM @items;

        INSERT INTO InvoiceItemShares (invoice_id, line_no, user_id)
        SELECT @invoice_id, line_no, user_id FROM @sh;

        -- 依品項計算每人應付：品項金額 ÷ 人數（無條件捨去到分），尾差給該品項編號最小的人
        ;WITH per_item AS (
            SELECT s.line_no, s.user_id,
                   CAST(i.quantity * i.unit_price AS DECIMAL(12,2)) AS line_amount,
                   COUNT(*) OVER (PARTITION BY s.line_no) AS n,
                   MIN(s.user_id) OVER (PARTITION BY s.line_no) AS first_user
            FROM @sh s JOIN @items i ON i.line_no = s.line_no
        ), split AS (
            SELECT user_id,
                   CASE WHEN user_id = first_user
                        THEN line_amount - ROUND(line_amount / n, 2, 1) * (n - 1)
                        ELSE ROUND(line_amount / n, 2, 1) END AS share
            FROM per_item
        )
        INSERT INTO ExpenseShares (expense_id, user_id, share_amount)
        SELECT @expense_id, user_id, SUM(share)
        FROM split
        GROUP BY user_id;

        IF (SELECT SUM(share_amount) FROM ExpenseShares WHERE expense_id = @expense_id) <> @total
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
   View：發票品項與分攤人（網頁顯示用）
   ========================================================= */
CREATE OR ALTER VIEW vw_InvoiceItemDetail
AS
SELECT inv.expense_id, inv.invoice_no, inv.invoice_date, inv.seller_ubn,
       it.line_no, it.item_name, it.quantity, it.unit_price, it.line_amount,
       STRING_AGG(u.user_name, N'、') WITHIN GROUP (ORDER BY u.user_id) AS sharers
FROM Invoices inv
JOIN InvoiceItems it ON it.invoice_id = inv.invoice_id
JOIN InvoiceItemShares s ON s.invoice_id = it.invoice_id AND s.line_no = it.line_no
JOIN Users u ON u.user_id = s.user_id
GROUP BY inv.expense_id, inv.invoice_no, inv.invoice_date, inv.seller_ubn,
         it.line_no, it.item_name, it.quantity, it.unit_price, it.line_amount;
GO

SELECT name AS 新增物件, type_desc AS 類型
FROM sys.objects
WHERE name IN (N'Invoices', N'InvoiceItems', N'InvoiceItemShares', N'sp_AddInvoiceExpense', N'vw_InvoiceItemDetail')
ORDER BY type_desc, name;
GO
