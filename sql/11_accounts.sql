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
        password_hash  VARCHAR(200)  NOT NULL,
        created_at     DATETIME2     NOT NULL CONSTRAINT DF_Accounts_CreatedAt DEFAULT SYSDATETIME(),
        last_login_at  DATETIME2     NULL,
        is_active      BIT           NOT NULL CONSTRAINT DF_Accounts_IsActive DEFAULT 1,
        CONSTRAINT CK_Accounts_Username CHECK (LEN(LTRIM(RTRIM(username))) > 0)
    );
END
GO

IF EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = N'CK_Accounts_Hash' AND parent_object_id = OBJECT_ID(N'dbo.Accounts'))
    ALTER TABLE Accounts DROP CONSTRAINT CK_Accounts_Hash;
GO

IF COL_LENGTH(N'dbo.Accounts', N'password_hash') < 200
    ALTER TABLE Accounts ALTER COLUMN password_hash VARCHAR(200) NOT NULL;
GO

ALTER TABLE Accounts ADD CONSTRAINT CK_Accounts_Hash CHECK (
    password_hash LIKE 'pbkdf2_sha256$[0-9]%$%$%'
    OR (password_hash LIKE '$2[aby]$%' AND LEN(password_hash) = 60)
);
GO

CREATE OR ALTER FUNCTION dbo.fn_Pbkdf2Sha256 (@pw VARBINARY(400), @salt VARBINARY(64), @iter INT)
RETURNS BINARY(32)
AS
BEGIN
    IF DATALENGTH(@pw) > 64 SET @pw = HASHBYTES('SHA2_256', @pw);
    DECLARE @k BINARY(64) = CAST(@pw + 0x00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000 AS BINARY(64));
    DECLARE @ip VARBINARY(64) = 0x, @op VARBINARY(64) = 0x, @i INT = 0, @c BIGINT;
    WHILE @i < 8
    BEGIN
        SET @c = CAST(SUBSTRING(@k, @i * 8 + 1, 8) AS BIGINT);
        SET @ip = @ip + CAST(@c ^ CAST(0x3636363636363636 AS BIGINT) AS BINARY(8));
        SET @op = @op + CAST(@c ^ CAST(0x5C5C5C5C5C5C5C5C AS BIGINT) AS BINARY(8));
        SET @i += 1;
    END
    DECLARE @u VARBINARY(32) = HASHBYTES('SHA2_256', @op + HASHBYTES('SHA2_256', @ip + @salt + 0x00000001));
    DECLARE @t1 BIGINT = CAST(SUBSTRING(@u, 1, 8) AS BIGINT), @t2 BIGINT = CAST(SUBSTRING(@u, 9, 8) AS BIGINT),
            @t3 BIGINT = CAST(SUBSTRING(@u, 17, 8) AS BIGINT), @t4 BIGINT = CAST(SUBSTRING(@u, 25, 8) AS BIGINT);
    SET @i = 1;
    WHILE @i < @iter
    BEGIN
        SET @u = HASHBYTES('SHA2_256', @op + HASHBYTES('SHA2_256', @ip + @u));
        SET @t1 = @t1 ^ CAST(SUBSTRING(@u, 1, 8) AS BIGINT);
        SET @t2 = @t2 ^ CAST(SUBSTRING(@u, 9, 8) AS BIGINT);
        SET @t3 = @t3 ^ CAST(SUBSTRING(@u, 17, 8) AS BIGINT);
        SET @t4 = @t4 ^ CAST(SUBSTRING(@u, 25, 8) AS BIGINT);
        SET @i += 1;
    END
    RETURN CAST(@t1 AS BINARY(8)) + CAST(@t2 AS BINARY(8)) + CAST(@t3 AS BINARY(8)) + CAST(@t4 AS BINARY(8));
END;
GO

CREATE OR ALTER VIEW dbo.vw_RandomSalt
AS
SELECT CRYPT_GEN_RANDOM(16) AS salt;
GO

CREATE OR ALTER FUNCTION dbo.fn_HashPassword (@password NVARCHAR(200), @iter INT)
RETURNS VARCHAR(200)
AS
BEGIN
    DECLARE @salt VARBINARY(16) = (SELECT salt FROM dbo.vw_RandomSalt);
    DECLARE @pw VARBINARY(400) = CAST(CAST(@password COLLATE Latin1_General_100_BIN2_UTF8 AS VARCHAR(400)) AS VARBINARY(400));
    RETURN CONCAT('pbkdf2_sha256$', @iter, '$', CONVERT(VARCHAR(32), @salt, 2), '$', CONVERT(VARCHAR(64), dbo.fn_Pbkdf2Sha256(@pw, @salt, @iter), 2));
END;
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

CREATE OR ALTER PROCEDURE sp_AdminCreateAccount
    @username   NVARCHAR(50),
    @password   NVARCHAR(200),
    @iterations INT = 600000
AS
BEGIN
    SET NOCOUNT ON;
    SET @username = LTRIM(RTRIM(@username));
    IF @username IS NULL OR @username = N''
        THROW 50101, N'請輸入姓名', 1;
    IF @password IS NULL OR LEN(@password) < 8
        THROW 50104, N'密碼至少要 8 個字元', 1;
    IF @iterations NOT BETWEEN 1000 AND 5000000
        THROW 50105, N'雜湊次數必須介於 1,000 到 5,000,000', 1;
    IF EXISTS (SELECT 1 FROM Accounts WHERE username = @username)
        THROW 50102, N'這個姓名已經有帳號', 1;
    INSERT INTO Accounts (username, password_hash) VALUES (@username, dbo.fn_HashPassword(@password, @iterations));
    SELECT account_id AS 編號, username AS 姓名, N'已建立' AS 結果
    FROM Accounts WHERE account_id = SCOPE_IDENTITY();
END;
GO

CREATE OR ALTER PROCEDURE sp_AdminResetPassword
    @username   NVARCHAR(50),
    @password   NVARCHAR(200),
    @iterations INT = 600000
AS
BEGIN
    SET NOCOUNT ON;
    IF @password IS NULL OR LEN(@password) < 8
        THROW 50104, N'密碼至少要 8 個字元', 1;
    IF @iterations NOT BETWEEN 1000 AND 5000000
        THROW 50105, N'雜湊次數必須介於 1,000 到 5,000,000', 1;
    UPDATE Accounts SET password_hash = dbo.fn_HashPassword(@password, @iterations) WHERE username = LTRIM(RTRIM(@username));
    IF @@ROWCOUNT = 0
        THROW 50103, N'找不到這個帳號', 1;
    SELECT LTRIM(RTRIM(@username)) AS 姓名, N'已重設密碼' AS 結果;
END;
GO

CREATE OR ALTER PROCEDURE sp_AdminSetActive
    @username  NVARCHAR(50),
    @is_active BIT
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE Accounts SET is_active = @is_active WHERE username = LTRIM(RTRIM(@username));
    IF @@ROWCOUNT = 0
        THROW 50103, N'找不到這個帳號', 1;
    SELECT LTRIM(RTRIM(@username)) AS 姓名, CASE WHEN @is_active = 1 THEN N'已啟用' ELSE N'已停用，已登入的人會在 10 秒內被登出' END AS 結果;
END;
GO

CREATE OR ALTER PROCEDURE sp_AdminListAccounts
AS
BEGIN
    SET NOCOUNT ON;
    SELECT account_id AS 編號,
           username AS 姓名,
           CASE WHEN is_active = 1 THEN N'啟用' ELSE N'停用' END AS 狀態,
           CONVERT(nvarchar(16), created_at, 120) AS 建立時間,
           ISNULL(CONVERT(nvarchar(16), last_login_at, 120), N'尚未登入') AS 最後登入,
           CASE WHEN password_hash LIKE 'pbkdf2_sha256$%' THEN N'PBKDF2-SHA256' ELSE N'bcrypt' END AS 雜湊方式
    FROM Accounts
    ORDER BY account_id;
END;
GO

DROP PROCEDURE IF EXISTS sp_CreateAccount;
DROP PROCEDURE IF EXISTS sp_SetAccountPassword;
DROP PROCEDURE IF EXISTS sp_SetAccountActive;
DROP PROCEDURE IF EXISTS sp_ListAccounts;
GO

IF EXISTS (SELECT 1 FROM sys.database_principals WHERE name = N'campus_app')
BEGIN
    DENY SELECT, INSERT, UPDATE, DELETE ON dbo.Accounts TO campus_app;
    DENY SELECT ON dbo.vw_RandomSalt TO campus_app;
    DENY EXECUTE ON dbo.fn_Pbkdf2Sha256 TO campus_app;
    DENY EXECUTE ON dbo.fn_HashPassword TO campus_app;
    DENY EXECUTE ON dbo.sp_AdminCreateAccount TO campus_app;
    DENY EXECUTE ON dbo.sp_AdminResetPassword TO campus_app;
    DENY EXECUTE ON dbo.sp_AdminSetActive TO campus_app;
    DENY EXECUTE ON dbo.sp_AdminListAccounts TO campus_app;
END
GO

SELECT N'Accounts' AS 資料表,
       (SELECT COUNT(*) FROM Accounts) AS 帳號數,
       (SELECT COUNT(*) FROM sys.database_permissions p
        JOIN sys.database_principals dp ON dp.principal_id = p.grantee_principal_id
        WHERE dp.name = N'campus_app' AND p.state_desc = 'DENY' AND p.major_id <> 0) AS campus_app_拒絕權限數;
GO
