/* =========================================================
   建立網頁程式專用的資料庫帳號（最小權限原則）
   - 只能 SELECT（讀取）與 EXECUTE（執行預存程序）
   - 不能直接 INSERT / UPDATE / DELETE 資料表
     → 所有寫入都必須經過預存程序的交易與驗證
   執行前請先把下面的密碼改成你自己的，並同步改 web/.env
   ========================================================= */
USE master;
GO

IF NOT EXISTS (SELECT 1 FROM sys.server_principals WHERE name = N'campus_app')
    CREATE LOGIN campus_app WITH PASSWORD = N'CampusApp_2026!', CHECK_POLICY = ON;
GO

USE CampusSplitDB;
GO

IF NOT EXISTS (SELECT 1 FROM sys.database_principals WHERE name = N'campus_app')
    CREATE USER campus_app FOR LOGIN campus_app;
GO

GRANT SELECT  ON SCHEMA::dbo TO campus_app;
GRANT EXECUTE ON SCHEMA::dbo TO campus_app;
DENY  INSERT, UPDATE, DELETE ON SCHEMA::dbo TO campus_app;
GO

SELECT dp.name AS 帳號, p.permission_name AS 權限, p.state_desc AS 狀態
FROM sys.database_permissions p
JOIN sys.database_principals dp ON dp.principal_id = p.grantee_principal_id
WHERE dp.name = N'campus_app';
GO
