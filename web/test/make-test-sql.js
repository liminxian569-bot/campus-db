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
const files = ['01_create_database.sql', '02_create_tables.sql', '03_views_procedures.sql', '04_seed_data.sql', '06_create_app_login.sql', '09_invoice.sql', '11_accounts.sql', '07_test_cases.sql'];
for (const f of files) {
  const text = fs.readFileSync(path.join(src, f), 'utf8').replace(/CampusSplitDB/g, name);
  fs.writeFileSync(path.join(out, f), text);
}
console.log(`已在 ${out} 產生 ${files.length} 個指向 ${name} 的 SQL 檔（原本的 sql 資料夾沒有變動）。`);
console.log('請在 SSMS 依序執行 01、02、03、04、06、09、11，再執行 07 做回歸測試。');
