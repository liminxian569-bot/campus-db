const path = require('path');
const crypto = require('crypto');
const readline = require('readline');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const sql = require('mssql');
const bcrypt = require('bcryptjs');

const COST = 12;
const MIN_LEN = 8;

const usage = `用法（在 web 資料夾執行）：
  npm run account -- add            建立帳號（依提示輸入姓名與密碼）
  npm run account -- passwd 姓名     重設密碼
  npm run account -- disable 姓名    停用帳號
  npm run account -- enable 姓名     重新啟用帳號
  npm run account -- list           列出所有帳號（不會顯示密碼）
  npm run account -- secret         產生一組 SESSION_SECRET，貼到 web/.env`;

let rl = null;
let muted = false;

function prompt() {
  if (!rl) {
    rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: !!process.stdin.isTTY });
    const write = rl._writeToOutput.bind(rl);
    rl._writeToOutput = (s) => {
      if (!muted || s.startsWith(muted)) write(muted ? muted : s);
      else if (s === '\r\n' || s === '\n') write('\n');
      else write('*'.repeat([...s].length));
    };
  }
  return rl;
}

let piped = null;

async function ask(q) {
  if (!process.stdin.isTTY) {
    if (!piped) {
      let text = '';
      for await (const chunk of process.stdin) text += chunk;
      piped = text.split(/\r?\n/);
    }
    process.stdout.write(q);
    if (!piped.length || (piped.length === 1 && piped[0] === '')) throw new Error('輸入已結束');
    return piped.shift();
  }
  return new Promise((resolve) => prompt().question(q, (a) => resolve(a)));
}

async function askHidden(q) {
  muted = q;
  const a = await ask(q);
  muted = false;
  if (!process.stdin.isTTY) process.stdout.write('\n');
  return a;
}

async function newPassword() {
  const p1 = await askHidden('密碼（至少 8 個字元）：');
  if (p1.length < MIN_LEN) throw new Error(`密碼至少要 ${MIN_LEN} 個字元`);
  if (p1.length > 200) throw new Error('密碼太長');
  const p2 = await askHidden('再輸入一次密碼：');
  if (p1 !== p2) throw new Error('兩次輸入的密碼不一樣');
  return bcrypt.hash(p1, COST);
}

function connect() {
  const config = {
    server: process.env.DB_SERVER || 'localhost',
    database: process.env.DB_NAME || 'CampusSplitDB',
    user: process.env.DB_USER || 'campus_app',
    password: process.env.DB_PASSWORD || '',
    options: { encrypt: true, trustServerCertificate: true },
  };
  if (process.env.DB_INSTANCE) config.options.instanceName = process.env.DB_INSTANCE;
  else config.port = Number(process.env.DB_PORT || 1433);
  return sql.connect(config);
}

const name = (v) => String(v || '').normalize('NFC').trim();

async function main() {
  const [cmd, arg] = process.argv.slice(2);
  if (cmd === 'secret') { console.log(`SESSION_SECRET=${crypto.randomBytes(32).toString('hex')}`); return; }
  if (!['add', 'passwd', 'disable', 'enable', 'list'].includes(cmd)) { console.log(usage); return; }
  const pool = await connect();
  try {
    if (cmd === 'list') {
      const r = await pool.request().execute('sp_ListAccounts');
      console.table(r.recordset.map((x) => ({ 編號: x.account_id, 姓名: x.username, 啟用: x.is_active ? '是' : '否', 建立時間: x.created_at, 最後登入: x.last_login_at || '—' })));
      return;
    }
    if (cmd === 'add') {
      const user = name(await ask('姓名（登入時輸入）：'));
      if (!user) throw new Error('請輸入姓名');
      if (user.length > 50) throw new Error('姓名最多 50 個字');
      const hash = await newPassword();
      const r = await pool.request().input('username', sql.NVarChar(50), user).input('password_hash', sql.VarChar(100), hash).execute('sp_CreateAccount');
      console.log(`已建立帳號「${user}」（編號 ${r.recordset[0].new_account_id}）。`);
      return;
    }
    const user = name(arg);
    if (!user) throw new Error('請在指令後面加上姓名，例如：npm run account -- disable 王小明');
    if (cmd === 'passwd') {
      const hash = await newPassword();
      await pool.request().input('username', sql.NVarChar(50), user).input('password_hash', sql.VarChar(100), hash).execute('sp_SetAccountPassword');
      console.log(`已重設「${user}」的密碼。`);
      return;
    }
    await pool.request().input('username', sql.NVarChar(50), user).input('is_active', sql.Bit, cmd === 'enable' ? 1 : 0).execute('sp_SetAccountActive');
    console.log(`已${cmd === 'enable' ? '啟用' : '停用'}帳號「${user}」。${cmd === 'disable' ? '已登入的人會在 10 秒內被登出。' : ''}`);
  } finally {
    if (rl) rl.close();
    await pool.close();
  }
}

main().catch((err) => {
  const num = err.number || (err.originalError && err.originalError.info && err.originalError.info.number);
  if (num === 2812) console.error('資料庫還沒有帳號功能，請先在 SSMS 執行 sql/11_accounts.sql');
  else console.error(err.message);
  process.exitCode = 1;
});
