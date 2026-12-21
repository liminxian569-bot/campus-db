const WEEK = ['日', '一', '二', '三', '四', '五', '六'];

function ymd(d) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(d);
}

function today(offsetDays = 0) {
  const date = ymd(new Date(Date.now() + offsetDays * 86400000));
  return { date, weekday: WEEK[new Date(`${date}T12:00:00Z`).getUTCDay()] };
}

function addDays(date, n) {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function calendar() {
  const t = today();
  const dow = new Date(`${t.date}T12:00:00Z`).getUTCDay();
  const monday = addDays(t.date, -((dow + 6) % 7));
  const [y, m] = t.date.split('-').map(Number);
  const prev = m === 1 ? { year: y - 1, month: 12 } : { year: y, month: m - 1 };
  return {
    today: t.date,
    weekday: t.weekday,
    yesterday: addDays(t.date, -1),
    dayBefore: addDays(t.date, -2),
    thisWeek: [monday, t.date],
    lastWeek: [addDays(monday, -7), addDays(monday, -1)],
    thisMonth: { year: y, month: m },
    lastMonth: prev,
  };
}

function monthFromText(text) {
  const c = calendar();
  const s = String(text);
  const full = s.match(/(20\d{2})\s*[年/-]\s*(\d{1,2})\s*月?/);
  if (full && Number(full[2]) >= 1 && Number(full[2]) <= 12) return { year: Number(full[1]), month: Number(full[2]) };
  if (/上個?月/.test(s)) return c.lastMonth;
  if (/這個?月|本月/.test(s)) return c.thisMonth;
  const only = s.match(/(?<![\d年])(\d{1,2})\s*月/);
  if (only) {
    const month = Number(only[1]);
    if (month < 1 || month > 12) return null;
    const year = month > c.thisMonth.month ? c.thisMonth.year - 1 : c.thisMonth.year;
    return { year, month };
  }
  return null;
}

module.exports = { today, calendar, monthFromText, addDays };
