const KEYWORDS = [
  ['電費', '水電'], ['水費', '水電'], ['瓦斯', '水電'], ['網路', '網路'],
  ['火鍋', '餐飲'], ['晚餐', '餐飲'], ['午餐', '餐飲'], ['早餐', '餐飲'], ['宵夜', '餐飲'], ['飲料', '餐飲'], ['披薩', '餐飲'],
  ['衛生紙', '日用品'], ['洗衣精', '日用品'], ['垃圾袋', '日用品'], ['場地', '場地'], ['器材', '器材'], ['班費', '班費'],
];

const fmt = (n) => Number(n).toLocaleString('zh-TW', { minimumFractionDigits: 0, maximumFractionDigits: 2 });

function parse(text, ctx, today) {
  const found = ctx.members
    .map((m) => ({ m, i: text.indexOf(m.user_name) }))
    .filter((x) => x.i >= 0)
    .sort((a, b) => a.i - b.i)
    .map((x) => x.m);
  const amountMatch = text.match(/(\d+(?:\.\d{1,2})?)\s*(?:元|塊)/);
  const amount = amountMatch ? Number(amountMatch[1]) : null;
  const date = /前天/.test(text) ? today(-2).date : /昨天/.test(text) ? today(-1).date : today().date;
  const kw = KEYWORDS.find(([k]) => text.includes(k));
  const custom = [...text.matchAll(/([\u4e00-\u9fff]{2,4})\s*分\s*(\d+(?:\.\d{1,2})?)\s*(?:元|塊)?/g)]
    .map((x) => ({ name: x[1], amount: Number(x[2]) }))
    .filter((x) => ctx.members.some((m) => m.user_name === x.name));
  let payer = null;
  for (const m of ctx.members) {
    if (new RegExp(`${m.user_name}(先)?(付|幫|出|墊)`).test(text)) { payer = m; break; }
  }
  const mePaid = /我(先)?(付|出|墊)/.test(text);
  let participants = null;
  if (/大家|全部|所有|平分|四個室友|每個人/.test(text)) participants = ctx.members.map((m) => m.user_id);
  const only = text.match(/只有(.+?)(?:分|平分|兩個人)/);
  if (only) {
    participants = ctx.members.filter((m) => only[1].includes(m.user_name)).map((m) => m.user_id);
    if (/我/.test(only[1]) && ctx.me && !participants.includes(ctx.me.user_id)) participants.unshift(ctx.me.user_id);
  }
  const excluded = ctx.members.filter((m) => new RegExp(`${m.user_name}不用分`).test(text)).map((m) => m.user_id);
  if (excluded.length) participants = (participants || ctx.members.map((m) => m.user_id)).filter((id) => !excluded.includes(id));
  return { found, amount, date, title: kw ? kw[0] : null, category: kw ? kw[1] : '其他', custom, payer, mePaid, participants };
}

module.exports = async function mockAgent({ s, ctx, call, message, today }) {
  const p = parse(message, ctx, today);
  const t = today();
  const name = (id) => (ctx.members.find((m) => m.user_id === id) || {}).user_name;

  const codeMatch = message.match(/\bP(\d+)\b/i);
  const preview = codeMatch ? `P${codeMatch[1]}` : undefined;
  if (/取消|算了|不要了|不記了/.test(message) && !/還款建議/.test(message)) {
    const r = await call('cancel_preview', { preview });
    return r.ok ? `${r.status}。` : r.error;
  }
  if (/改成|改為|換成|修改|只有.{0,12}(分|兩|三|四)|日期改|改到/.test(message)) {
    const change = { preview };
    const amt = message.match(/(\d+(?:\.\d{1,2})?)\s*(?:元|塊)/);
    if (amt) change.amount = Number(amt[1]);
    if (/昨天/.test(message)) change.expense_date = today(-1).date;
    else if (/前天/.test(message)) change.expense_date = today(-2).date;
    else if (/今天/.test(message)) change.expense_date = today().date;
    const only = message.match(/只有(.+?)(?:兩|三|四|分|平分)/);
    if (only) {
      const ids = ctx.members.filter((m) => only[1].includes(m.user_name)).map((m) => m.user_id);
      if (/我/.test(only[1])) {
        if (!ctx.me) return '請先在上方「我是」選單選擇你是哪位成員，我才知道「我」是誰。';
        ids.unshift(ctx.me.user_id);
      }
      const unknown = only[1].replace(/我|跟|和|與|、|,|，|\s/g, ' ').split(' ').filter((w) => w && !ctx.members.some((m) => m.user_name === w));
      if (unknown.length) return `這個群組找不到成員「${unknown[0]}」，請確認名字。`;
      change.participant_ids = [...new Set(ids)];
    }
    if (Object.keys(change).length === 1) return '請告訴我要改成什麼，例如「改成 600 元」或「只有我跟陳大華兩個人分」。';
    const r = await call('modify_preview', change);
    if (!r.ok) return `無法修改預覽：${r.error}`;
    const each = r.preview.shares ? `，${r.preview.shares.map((x) => `${x.name} ${fmt(x.amount)} 元`).join('、')}` : '';
    return `已把 ${r.preview_code} 更新為第 ${r.version} 版：${fmt(r.preview.amount)} 元${each}。舊的預覽已失效，請按新卡片的「確認寫入」。`;
  }

  if (s.draft && !/欠|還款建議|怎麼還|月報|這個月/.test(message)) {
    const d = s.draft;
    if (!d.payer_id) {
      if (p.payer) d.payer_id = p.payer.user_id;
      else if (p.mePaid && ctx.me) d.payer_id = ctx.me.user_id;
    }
    if (!d.participant_ids && p.participants) d.participant_ids = p.participants;
    if (!d.payer_id || !d.participant_ids) {
      return `還缺少${!d.payer_id ? '付款人' : ''}${!d.payer_id && !d.participant_ids ? '和' : ''}${!d.participant_ids ? '分攤成員' : ''}，請再告訴我。`;
    }
    s.draft = null;
    const r = await call('prepare_equal_expense', d);
    if (!r.ok) return `無法建立預覽：${r.error}`;
    return `已建立「${d.title}」${fmt(d.amount)} 元的平均分攤預覽，請確認下方卡片的內容，按「確認」才會寫入資料庫。`;
  }

  if (/還款建議|怎麼還|應該.*還錢/.test(message)) {
    const r = await call('get_settlement_suggestions', {});
    if (!r.suggestions.length) return '目前大家都結清了，不需要轉帳。';
    return `建議的還款方式（以貪婪法簡化債務、減少轉帳次數）：\n${r.suggestions.map((x, i) => `${i + 1}. ${x.from} → ${x.to}：${fmt(x.amount)} 元`).join('\n')}`;
  }

  if (/還/.test(message) && !/還沒|還有/.test(message) && (p.found.length || /還款/.test(message))) {
    if (p.found.length < 2 || !p.amount) return '請告訴我是誰還給誰、還了多少錢，例如「張家豪還王小明 300 元」。';
    const r = await call('prepare_settlement', { from_user_id: p.found[0].user_id, to_user_id: p.found[1].user_id, amount: p.amount });
    if (!r.ok) return `無法建立還款預覽：${r.error}`;
    return `已建立還款預覽：${p.found[0].user_name} 還給 ${p.found[1].user_name} ${fmt(p.amount)} 元。請按「確認」才會寫入資料庫。`;
  }

  const monthMatch = message.match(/(\d{1,2})\s*月/);
  if (/月報|這個月|本月|比例|占/.test(message) || (monthMatch && /支出|分析|統計|代墊/.test(message))) {
    const [y, mNow] = t.date.split('-').map(Number);
    const month = monthMatch ? Number(monthMatch[1]) : mNow;
    const r = await call('get_monthly_report', { year: y, month });
    if (!r.ok) return r.error;
    if (!r.categories.length) return `${y} 年 ${month} 月沒有任何支出。`;
    if (/餐飲/.test(message)) {
      const c = r.categories.find((x) => x.category === '餐飲');
      return c ? `${month} 月餐飲支出 ${c.count} 筆，共 ${fmt(c.amount)} 元，占總支出 ${c.percent}%。` : `${month} 月沒有餐飲支出。`;
    }
    if (/代墊最多/.test(message)) {
      const top = [...r.members].sort((a, b) => b.paid - a.paid)[0];
      return `${month} 月代墊最多的是 ${top.name}，共 ${fmt(top.paid)} 元。`;
    }
    if (/水電/.test(message) && /比例|占/.test(message)) {
      const c = r.categories.find((x) => x.category === '水電');
      return c ? `${month} 月水電費 ${fmt(c.amount)} 元，占總支出 ${fmt(r.total)} 元的 ${c.percent}%。` : `${month} 月沒有水電支出。`;
    }
    return `${y} 年 ${month} 月共支出 ${fmt(r.total)} 元：\n\n| 類別 | 筆數 | 金額 | 比例 |\n|---|---:|---:|---:|\n${r.categories.map((c) => `| ${c.category} | ${c.count} | ${fmt(c.amount)} | ${c.percent}% |`).join('\n')}\n\n已切換到「月報表」分頁。`;
  }

  if (/欠|結清|帳務狀況|餘額/.test(message)) {
    const r = await call('get_group_balances', {});
    if (!r.members.length) return '這個群組還沒有成員。';
    if (/我/.test(message) && !p.found.length) {
      if (!r.me) return '請先在上方「我是」選單選擇你是哪位成員，我才知道「我」是誰。';
      return `${r.me.name}目前${r.me.status}（全部帳目，已含還款）。`;
    }
    if (p.found.length) {
      const x = r.members.find((mm) => mm.user_id === p.found[0].user_id);
      if (x.net_balance < 0) return `${x.name}目前欠 ${fmt(-x.net_balance)} 元。`;
      if (x.net_balance > 0) return `${x.name}目前沒有欠款，別人還欠他 ${fmt(x.net_balance)} 元。`;
      return `${x.name}目前已經結清。`;
    }
    if (/最多/.test(message)) {
      const x = [...r.members].sort((a, b) => a.net_balance - b.net_balance)[0];
      return x.net_balance < 0 ? `目前欠最多錢的是 ${x.name}，欠 ${fmt(-x.net_balance)} 元。` : '目前沒有人欠錢。';
    }
    if (/結清/.test(message)) {
      const owing = r.members.filter((x) => x.net_balance !== 0);
      return owing.length ? `還沒結清，有 ${owing.length} 位成員的餘額不是 0。` : '所有人都已經結清。';
    }
    return `目前帳務狀況（餘額加總 ${fmt(r.balance_sum)} 元）：\n\n| 成員 | 淨餘額 | 狀態 |\n|---|---:|---|\n${r.members.map((x) => `| ${x.name} | ${x.net_balance > 0 ? '+' : ''}${fmt(x.net_balance)} | ${x.net_balance > 0 ? '別人欠他' : x.net_balance < 0 ? '他欠別人' : '已結清'} |`).join('\n')}`;
  }

  if (p.amount && /付|花|記一筆|買|出/.test(message)) {
    const title = p.title || '共同支出';
    const who = message.match(/([\u4e00-\u9fff]{2,4}?)(?:先)?(?:付|幫)/);
    if (!p.payer && !p.mePaid && who && !/^(我|今天|昨天|前天|大家|誰)/.test(who[1]) && !/我/.test(who[1]) && !ctx.members.some((m) => m.user_name === who[1])) {
      return `這個群組找不到成員「${who[1]}」，請確認名字，或先到「成員」分頁加入他。`;
    }
    let payerId = p.payer ? p.payer.user_id : null;
    if (!payerId && p.mePaid) {
      if (!ctx.me) return '請先在上方「我是」選單選擇你是哪位成員，我才知道「我」是誰。';
      payerId = ctx.me.user_id;
    }
    if (p.custom.length) {
      if (!payerId) return '請問這筆是誰付款的？';
      const shares = p.custom.map((c) => ({ user_id: ctx.members.find((m) => m.user_name === c.name).user_id, amount: c.amount }));
      const r = await call('prepare_custom_expense', { title, amount: p.amount, category: p.category, expense_date: p.date, payer_id: payerId, shares });
      if (!r.ok) return `無法建立預覽：${r.error}`;
      return `已建立「${title}」${fmt(p.amount)} 元的自訂分攤預覽，付款人是 ${name(payerId)}。請按「確認」才會寫入資料庫。`;
    }
    const draft = { title, amount: p.amount, category: p.category, expense_date: p.date, payer_id: payerId, participant_ids: p.participants };
    if (!payerId || !p.participants) {
      s.draft = draft;
      const ask = [!payerId && `由誰付款`, !p.participants && '有哪些成員需要分攤'].filter(Boolean).join('？');
      return `請問這筆${title}${ask}？`;
    }
    const r = await call('prepare_equal_expense', draft);
    if (!r.ok) return `無法建立預覽：${r.error}`;
    return `已建立「${title}」${fmt(p.amount)} 元的平均分攤預覽，每人分攤請看下方卡片。請按「確認」才會寫入資料庫。`;
  }

  return '模擬模式只認得固定句型，例如：「王小明付了 1200 元電費，大家平分」「誰目前欠最多錢？」「張家豪還王小明 300 元」「幫我分析這個月的支出」。切換到 Gemini、Ollama 或 Claude 等真實模型後，就能理解一般口語。';
};
