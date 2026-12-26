USE CampusSplitDB;
GO
SET NOCOUNT ON;

DECLARE @動作 NVARCHAR(20)  = N'列出';
DECLARE @姓名 NVARCHAR(50)  = N'';
DECLARE @密碼 NVARCHAR(200) = N'';

IF @動作 = N'建立'
    EXEC sp_AdminCreateAccount @username = @姓名, @password = @密碼;
ELSE IF @動作 = N'重設密碼'
    EXEC sp_AdminResetPassword @username = @姓名, @password = @密碼;
ELSE IF @動作 = N'停用'
    EXEC sp_AdminSetActive @username = @姓名, @is_active = 0;
ELSE IF @動作 = N'啟用'
    EXEC sp_AdminSetActive @username = @姓名, @is_active = 1;
ELSE IF @動作 = N'產生密鑰'
    SELECT CONCAT('SESSION_SECRET=', LOWER(CONVERT(VARCHAR(64), CRYPT_GEN_RANDOM(32), 2))) AS 複製這一行貼到_web_env;
ELSE IF @動作 <> N'列出'
    THROW 50199, N'@動作 只能是：列出、建立、重設密碼、停用、啟用、產生密鑰', 1;

IF @動作 IN (N'建立', N'重設密碼')
    DBCC FREESYSTEMCACHE('SQL Plans') WITH NO_INFOMSGS;

IF @動作 <> N'產生密鑰'
    EXEC sp_AdminListAccounts;
GO
