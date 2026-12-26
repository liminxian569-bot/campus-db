const fs = require('fs');
const path = require('path');

const name = process.env.TEST_DB_NAME || 'CampusSplitDB_AITest';
if (!/test/i.test(name) || !/^[A-Za-z0-9_]+$/.test(name)) {
  console.error('測試資料庫名稱必須只含英數字與底線，並包含 Test');
  process.exit(1);
}
const src = path.join(__dirname, '..', '..', 'sql');
const out = path.join(__dirname, 'test-db-sql');
fs.mkdirSync(out, { recursive: true });
const files = ['01_create_database.sql', '02_create_tables.sql', '03_views_procedures.sql', '04_seed_data.sql', '06_create_app_login.sql', '09_invoice.sql', '11_accounts.sql', '13_audit_logs.sql', '07_test_cases.sql'];
for (const f of files) {
  let text = fs.readFileSync(path.join(src, f), 'utf8').replace(/CampusSplitDB/g, name);
  if (f === '11_accounts.sql') text += '\nGRANT EXECUTE ON dbo.sp_AdminCreateAccount TO campus_app;\nGRANT EXECUTE ON dbo.sp_AdminSetActive TO campus_app;\nGRANT EXECUTE ON dbo.sp_AdminListAccounts TO campus_app;\nGO\n';
  if (f === '13_audit_logs.sql') text += [
    '',
    'CREATE OR ALTER PROCEDURE dbo.sp_TestOnly_UpdateExpense @expense_id INT, @title NVARCHAR(100), @category NVARCHAR(20)',
    'AS',
    'BEGIN',
    '    SET NOCOUNT ON;',
    '    UPDATE dbo.Expenses SET title = @title, category = @category WHERE expense_id = @expense_id;',
    "    IF @@ROWCOUNT = 0 THROW 50007, N'找不到這筆支出', 1;",
    'END;',
    'GO',
    'CREATE OR ALTER PROCEDURE dbo.sp_TestOnly_FailAfterWrite @group_id INT, @payer_id INT, @participants NVARCHAR(400)',
    'AS',
    'BEGIN',
    '    SET NOCOUNT ON;',
    '    BEGIN TRY',
    '        BEGIN TRANSACTION;',
    "        EXEC dbo.sp_AddExpenseEqualSplit @group_id, @payer_id, N'交易失敗測試', 300, N'其他', '2026-12-26', @participants;",
    "        THROW 50999, N'模擬寫入後發生錯誤', 1;",
    '    END TRY',
    '    BEGIN CATCH',
    '        IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;',
    '        THROW;',
    '    END CATCH',
    'END;',
    'GO',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(out, f), text);
}
console.log(`已在 ${out} 產生 ${files.length} 個指向 ${name} 的 SQL 檔（原本的 sql 資料夾沒有變動）。`);
console.log('請在 SSMS 依序執行 01、02、03、04、06、09、11、13，再執行 07 做回歸測試。');
