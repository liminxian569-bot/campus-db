USE CampusSplitDB;
GO
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
GO

IF OBJECT_ID(N'dbo.Accounts', N'U') IS NULL
BEGIN
    CREATE TABLE Accounts (
        account_id     INT IDENTITY(1,1) CONSTRAINT PK_Accounts PRIMARY KEY,
        username       NVARCHAR(50)  NOT NULL CONSTRAINT UQ_Accounts_Username UNIQUE,
        password_hash  VARCHAR(100)  NOT NULL,
        created_at     DATETIME2     NOT NULL CONSTRAINT DF_Accounts_CreatedAt DEFAULT SYSDATETIME(),
        last_login_at  DATETIME2     NULL,
        is_active      BIT           NOT NULL CONSTRAINT DF_Accounts_IsActive DEFAULT 1,
        CONSTRAINT CK_Accounts_Username CHECK (LEN(LTRIM(RTRIM(username))) > 0),
        CONSTRAINT CK_Accounts_Hash CHECK (password_hash LIKE '$2[aby]$%' AND LEN(password_hash) = 60)
    );
END
GO

CREATE OR ALTER PROCEDURE sp_GetLoginAccount
    @username NVARCHAR(50)
AS
BEGIN
    SET NOCOUNT ON;
    SELECT account_id, username, password_hash, is_active
    FROM Accounts
    WHERE username = @username;
END;
GO

CREATE OR ALTER PROCEDURE sp_GetSessionAccount
    @account_id INT
AS
BEGIN
    SET NOCOUNT ON;
    SELECT account_id, username, is_active
    FROM Accounts
    WHERE account_id = @account_id;
END;
GO

CREATE OR ALTER PROCEDURE sp_RecordLogin
    @account_id INT
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE Accounts SET last_login_at = SYSDATETIME() WHERE account_id = @account_id;
END;
GO

CREATE OR ALTER PROCEDURE sp_CreateAccount
    @username      NVARCHAR(50),
    @password_hash VARCHAR(100)
AS
BEGIN
    SET NOCOUNT ON;
    SET @username = LTRIM(RTRIM(@username));
    IF @username IS NULL OR @username = N''
        THROW 50101, N'請輸入姓名', 1;
    IF EXISTS (SELECT 1 FROM Accounts WHERE username = @username)
        THROW 50102, N'這個姓名已經有帳號', 1;
    INSERT INTO Accounts (username, password_hash) VALUES (@username, @password_hash);
    SELECT CAST(SCOPE_IDENTITY() AS INT) AS new_account_id;
END;
GO

CREATE OR ALTER PROCEDURE sp_SetAccountPassword
    @username      NVARCHAR(50),
    @password_hash VARCHAR(100)
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE Accounts SET password_hash = @password_hash WHERE username = @username;
    IF @@ROWCOUNT = 0
        THROW 50103, N'找不到這個帳號', 1;
END;
GO

CREATE OR ALTER PROCEDURE sp_SetAccountActive
    @username  NVARCHAR(50),
    @is_active BIT
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE Accounts SET is_active = @is_active WHERE username = @username;
    IF @@ROWCOUNT = 0
        THROW 50103, N'找不到這個帳號', 1;
END;
GO

CREATE OR ALTER PROCEDURE sp_ListAccounts
AS
BEGIN
    SET NOCOUNT ON;
    SELECT account_id, username, is_active,
           CONVERT(char(16), created_at, 120)    AS created_at,
           CONVERT(char(16), last_login_at, 120) AS last_login_at
    FROM Accounts
    ORDER BY account_id;
END;
GO

IF EXISTS (SELECT 1 FROM sys.database_principals WHERE name = N'campus_app')
    DENY SELECT, INSERT, UPDATE, DELETE ON dbo.Accounts TO campus_app;
GO

SELECT t.name AS 資料表,
       (SELECT COUNT(*) FROM Accounts) AS 帳號數,
       (SELECT COUNT(*) FROM sys.database_permissions p
        JOIN sys.database_principals dp ON dp.principal_id = p.grantee_principal_id
        WHERE dp.name = N'campus_app' AND p.major_id = t.object_id AND p.state_desc = 'DENY') AS campus_app_拒絕權限數
FROM sys.tables t
WHERE t.name = N'Accounts';
GO
