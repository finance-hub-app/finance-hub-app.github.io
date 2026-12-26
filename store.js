// Data model, calculations and Google Sheets sync. No DOM code in this file.
export const TABLES = {
  Income: { heads: ['Date', 'Month', 'Source', 'Amount', 'Note', 'ID'], keys: ['date', 'month', 'source', 'amount', 'note', 'id'] },
  Expenses: { heads: ['Date', 'Month', 'Category', 'Amount', 'Note', 'Special', 'ID', 'Paid from'], keys: ['date', 'month', 'category', 'amount', 'note', 'special', 'id', 'from'] },
  Budgets: { heads: ['Month', 'Category', 'Percent', 'Account', 'Moved', 'ID'], keys: ['month', 'category', 'percent', 'account', 'moved', 'id'] },
  Settings: { heads: ['Key', 'Value'], keys: ['id', 'value'] },
  Transfers: { heads: ['Date', 'Month', 'From', 'To', 'Amount', 'Note', 'ID'], keys: ['date', 'month', 'from', 'to', 'amount', 'note', 'id'] },
};
const NAMES = Object.keys(TABLES);
// What a new account starts with. The first sync copies it into that account's Settings tab,
// so changing this later never changes an account that already exists.
export const DEFAULTS = {
  sources: ['Salary', 'Freelance', 'Business', 'Others'],
  categories: ['Groceries', 'Bills', 'Transport', 'Health', 'Shopping', 'Personal'],
  spendFrom: 'Daily Expenses',
  plan: [
    ['Daily Expenses', 50, 'Bank Account'], ['Savings', 20, 'Bank Account'], ['Emergency Fund', 15, 'Bank Account'],
    ['Investing', 10, 'Bank Account'], ['Charity', 5, 'Cash']],
};
const STARTERS = { sources: () => DEFAULTS.sources.join(' | '), categories: () => DEFAULTS.categories.join(' | '), spendFrom: () => DEFAULTS.spendFrom, plan: () => JSON.stringify(DEFAULTS.plan) };

export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const pad = n => String(n).padStart(2, '0');
export const isoDate = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const shiftMonth = (m, n) => { const [y, k] = m.split('-').map(Number); return isoDate(new Date(y, k - 1 + n, 1)).slice(0, 7); };

// "56000 + 15000" and "1,25,000" are both fine; anything else is NaN.
export function parseAmount(v) {
  if (typeof v === 'number') return v;
  const s = String(v ?? '').replace(/(rs\.?|pkr|[,\s])/gi, '');
  if (!/^\d+(\.\d+)?(\+\d+(\.\d+)?)*$/.test(s)) return NaN;
  return s.split('+').reduce((a, b) => a + Number(b), 0);
}
export function parseDate(v) {
  if (typeof v === 'number' && v > 20000 && v < 80000) return new Date((Math.floor(v) - 25569) * 864e5).toISOString().slice(0, 10);
  const s = String(v ?? '').trim();
  let y, m, d, k;
  if ((k = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/))) [, y, m, d] = k;
  else if ((k = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/))) [, d, m, y] = k;
  else return '';
  const t = new Date(+y, m - 1, +d);
  return t.getMonth() === m - 1 && t.getDate() === +d ? isoDate(t) : '';
}

/* ---------- local profiles (one per Google account, plus "local") ---------- */
const LS = globalThis.localStorage;
const P = 'hisaab:p:';
const blank = email => ({ email, sheetId: '', data: Object.fromEntries(NAMES.map(t => [t, []])), queue: {}, lastSync: 0 });
export class Store {
  constructor(email) { this.email = email || 'local'; this.load(); }
  load() { const raw = LS.getItem(P + this.email); this.p = raw ? JSON.parse(raw) : blank(this.email); for (const t of NAMES) this.p.data[t] ||= []; }
  save() { LS.setItem(P + this.email, JSON.stringify(this.p)); }
  get data() { return this.p.data; }
  get pending() { return Object.keys(this.p.queue).length; }
  get count() { return NAMES.reduce((n, t) => n + this.data[t].length, 0); }
  // Every change re-reads storage first, so two open tabs cannot lose each other's entries.
  apply(ops) {
    this.load();
    const q = this.p.queue;
    for (const o of ops) {
      const op = { ...o, tag: uid() }, key = o.table + '|' + o.row.id;
      // `was` is the row's earlier ID, so a renamed row changes in place in the sheet. It is kept until the sheet has the new one.
      if (op.was) { const old = o.table + '|' + op.was; op.was = q[old]?.was ?? op.was; delete q[old]; } else if (q[key]?.was) op.was = q[key].was;
      applyOp(this.p.data, o); q[key] = op;
    }
    this.save();
  }
  put(table, row) { this.apply([{ op: 'put', table, row }]); }
  del(table, id) { this.apply([{ op: 'del', table, row: { id } }]); }
  clear() { LS.removeItem(P + this.email); this.load(); }

  setting(k) { return this.data.Settings.find(r => r.id === k)?.value ?? ''; }
  set(k, v) { v === '' ? this.del('Settings', k) : this.put('Settings', { id: k, value: String(v) }); }
  list(k) { const v = this.setting(k); return v ? v.split('|').map(s => s.trim()).filter(Boolean) : DEFAULTS[k]; }
  get spendFrom() { return this.setting('spendFrom') || DEFAULTS.spendFrom; }
  // The plan used before any month has been saved.
  get startPlan() {
    try { const p = JSON.parse(this.setting('plan')); if (p.length && p.every(r => r[0] && typeof r[1] === 'number')) return p; } catch {}
    return DEFAULTS.plan;
  }
  // The budget line an expense category is paid from; unset means the monthly expenses line.
  fundOf(category) { return this.setting('from:' + category) || this.spendFrom; }
  // The line one expense is taken from. A special event carries its own choice in the Special column:
  // "Yes" means it is only recorded and not taken from any line (shown here as '').
  // An ordinary expense uses its category's line, unless another one was chosen for it.
  paidFrom(r) { return !r.special ? r.from || this.fundOf(r.category) : /^(yes|y|true|x)$/i.test(r.special) ? '' : r.special; }
  base(m) {
    const set = parseAmount(this.setting('income:' + m));
    return Number.isNaN(set) ? this.data.Income.reduce((t, r) => r.month === m ? t + r.amount : t, 0) : set;
  }
  // One budget line month by month, oldest first, with the balance carried from month to month and year to year.
  // A fund's money counts once it is marked as set aside. The monthly line counts as soon as there is income, like "Left to spend".
  ledger(name) {
    const main = name === this.spendFrom, out = {}, months = new Set(), tin = {}, tout = {};
    for (const r of this.data.Transfers) {
      if (r.to === name) { tin[r.month] = (tin[r.month] || 0) + r.amount; months.add(r.month); }
      if (r.from === name) { tout[r.month] = (tout[r.month] || 0) + r.amount; months.add(r.month); }
    }
    for (const r of this.data.Expenses) if (this.paidFrom(r) === name) { out[r.month] = (out[r.month] || 0) + r.amount; months.add(r.month); }
    for (const r of this.data.Budgets) if (main || r.category === name) months.add(r.month);
    if (main) {
      for (const r of this.data.Income) months.add(r.month);
      for (const r of this.data.Settings) if (r.id.startsWith('income:')) months.add(r.id.slice(7));
    }
    let balance = 0;
    return [...months].sort().map(month => {
      const l = (main ? this.plan(month).rows : this.data.Budgets.filter(r => r.month === month)).find(r => r.category === name);
      const due = l ? this.base(month) * l.percent / 100 : 0;
      const added = main ? due : l ? asideOf(l, due) : 0, more = main ? 0 : due - added, spent = out[month] || 0, moved = { in: tin[month] || 0, out: tout[month] || 0 };
      balance += added - spent + moved.in - moved.out;
      return { month, added, spent, balance, waiting: more < 1 ? 0 : more, in: moved.in, out: moved.out };
    }).filter(r => r.added || r.spent || r.waiting || r.in || r.out);
  }
  // Totals of every line for the months in [from, to].
  funds(to, from = '') {
    const names = new Set([this.spendFrom, ...this.data.Budgets.map(r => r.category), ...this.data.Expenses.map(r => this.paidFrom(r)).filter(Boolean), ...this.data.Transfers.flatMap(r => [r.from, r.to])]), res = {};
    for (const k of names) {
      const rows = this.ledger(k).filter(r => r.month >= from && r.month <= to), sum = f => rows.reduce((t, r) => t + r[f], 0), added = sum('added'), spent = sum('spent'), tin = sum('in'), tout = sum('out');
      if (added || spent || tin || tout) res[k] = { added, spent, in: tin, out: tout, balance: added - spent + tin - tout };
    }
    return res;
  }

  plan(month) {
    const all = this.data.Budgets, own = all.filter(r => r.month === month);
    if (own.length) return { saved: true, rows: own };
    const last = all.map(r => r.month).filter(m => m < month).sort().pop();
    const src = last ? all.filter(r => r.month === last) : this.startPlan.map(([category, percent, account = '']) => ({ category, percent, account }));
    return { saved: false, from: last, rows: src.map(r => ({ month, category: r.category, percent: r.percent, account: r.account, moved: '', id: planId(month, r.category) })) };
  }
  // What the month's budget lines had set aside, written down as amounts. Run before the month's income changes,
  // so an older "Yes" keeps meaning the money that was moved then.
  freeze(month) {
    const base = this.base(month);
    return !base ? [] : this.data.Budgets.filter(r => r.month === month && r.moved && Number.isNaN(parseAmount(r.moved))).map(r => ({ op: 'put', table: 'Budgets', row: { ...r, moved: String(cents(base * r.percent / 100)) } }));
  }
  // The everyday line's balance from the months before this one.
  before(m) { return this.ledger(this.spendFrom).filter(r => r.month < m).pop()?.balance || 0; }
  // Changes a name everywhere it is used. kind: 'sources', 'categories' or 'funds'.
  rename(kind, from, to) {
    const ops = [], put = (table, row, was) => ops.push({ op: 'put', table, row, ...(was && was !== row.id && { was }) });
    const rows = (t, k) => { for (const r of this.data[t]) if (r[k] === from) put(t, { ...r, [k]: to }); }, set = (id, value, was) => put('Settings', { id, value }, was);
    if (kind === 'funds') {
      for (const r of this.data.Budgets) if (r.category === from) put('Budgets', { ...r, category: to, id: planId(r.month, to) }, r.id);
      rows('Expenses', 'special'); rows('Expenses', 'from');
      for (const r of this.data.Transfers) if (r.from === from || r.to === from) put('Transfers', { ...r, from: r.from === from ? to : r.from, to: r.to === from ? to : r.to });
      if (this.spendFrom === from) set('spendFrom', to);
      for (const r of this.data.Settings) if (r.id.startsWith('from:') && r.value === from) set(r.id, to);
      if (this.startPlan.some(r => r[0] === from)) set('plan', JSON.stringify(this.startPlan.map(r => r[0] === from ? [to, ...r.slice(1)] : r)));
    } else {
      rows(kind === 'sources' ? 'Income' : 'Expenses', kind === 'sources' ? 'source' : 'category');
      set(kind, this.list(kind).map(x => x === from ? to : x).join(' | '));
      const own = kind === 'categories' && this.setting('from:' + from);
      if (own) set('from:' + to, own, 'from:' + from);
    }
    return ops;
  }
  // Freezes a month's plan. "soft" rows never overwrite a plan another device already saved.
  planOps(month) { const p = this.plan(month); return p.saved ? [] : p.rows.map(row => ({ op: 'put', table: 'Budgets', row, soft: true })); }

  month(m) {
    const inc = this.data.Income.filter(r => r.month === m), exp = this.data.Expenses.filter(r => r.month === m);
    const sum = a => a.reduce((t, r) => t + r.amount, 0);
    const earned = sum(inc), manual = !Number.isNaN(parseAmount(this.setting('income:' + m)));
    const base = this.base(m), plan = this.plan(m);
    const rows = plan.rows.map(r => { const amount = base * r.percent / 100, aside = asideOf(r, amount); return { ...r, amount, aside, done: !!r.moved && amount - aside < 1 }; });
    const percent = Math.round(rows.reduce((t, r) => t + r.percent, 0) * 100) / 100;
    const limit = rows.find(r => r.category === this.spendFrom)?.amount ?? 0, tr = this.data.Transfers.filter(r => r.month === m);
    const moved = sum(tr.filter(r => r.to === this.spendFrom)) - sum(tr.filter(r => r.from === this.spendFrom)), budget = limit + moved;
    // Each expense counts once: in the monthly budget, from a fund, or as a special event taken from no line.
    const main = this.spendFrom, funded = exp.filter(r => this.paidFrom(r) && this.paidFrom(r) !== main);
    const normal = exp.filter(r => this.paidFrom(r) === main), spent = sum(normal);
    return { m, inc, exp, earned, base, manual, plan: { ...plan, rows }, percent, limit, moved, budget, transfers: tr, spent, left: budget - spent, special: sum(exp.filter(r => !this.paidFrom(r))), normal, funded, fromFunds: sum(funded), remark: this.setting('remark:' + m) };
  }
}
// The latest reminder day of this month whose time has come ('' before the first one). The Android app has the same days in Reminder.java.
export const REMIND_DAYS = [1, 5, 10, 15, 20, 25, 30];
export function dueReminder(now, at) {
  if (!/^\d\d:\d\d$/.test(at)) return '';
  const time = `${pad(now.getHours())}:${pad(now.getMinutes())}`, day = REMIND_DAYS.filter(d => d < now.getDate() || (d === now.getDate() && time >= at)).pop();
  return day ? isoDate(new Date(now.getFullYear(), now.getMonth(), day)) : '';
}
const cents = n => Math.round(n * 100) / 100;
// Money set aside for a budget line: the amount in "Moved". A plain "Yes" means all of it.
const asideOf = (r, due) => { if (!r.moved) return 0; const n = parseAmount(r.moved); return Number.isNaN(n) ? due : n; };
export const planId = (m, c) => m + '|' + c;
export const by = (rows, key) => rows.reduce((o, r) => { o[r[key]] = (o[r[key]] || 0) + r.amount; return o; }, {});

function applyOp(data, { op, table, row, was }) {
  let i = data[table].findIndex(r => r.id === row.id);
  if (i < 0 && was) i = data[table].findIndex(r => r.id === was);
  if (op === 'del') { if (i >= 0) data[table].splice(i, 1); } else if (i >= 0) data[table][i] = row; else data[table].push(row);
}

/* ---------- Google ---------- */
const FILE = 'Finance Hub – Income, Budget & Expenses';
export class ApiError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
export class Google {
  constructor(token, cfg = {}) {
    this.token = token;
    this.sheets = cfg.sheetsUrl || 'https://sheets.googleapis.com/v4/spreadsheets';
    this.drive = cfg.driveUrl || 'https://www.googleapis.com/drive/v3';
  }
  async call(url, method = 'GET', body) {
    let r;
    try { r = await fetch(url, { method, headers: { Authorization: 'Bearer ' + this.token, ...(body && { 'Content-Type': 'application/json' }) }, body: body && JSON.stringify(body) }); }
    catch { throw new ApiError(0, 'No connection'); }
    if (!r.ok) { let m = ''; try { m = (await r.json()).error.message; } catch {} throw new ApiError(r.status, m || 'Google error ' + r.status); }
    return r.json();
  }
  async me() { return (await this.call(this.drive + '/about?fields=user(emailAddress)')).user; }
  async findOrCreate() {
    const q = encodeURIComponent("appProperties has { key='hisaab' and value='1' } and trashed=false");
    const { files } = await this.call(`${this.drive}/files?q=${q}&orderBy=createdTime&fields=files(id)`);
    if (files.length) return files[0].id;
    return this.create('1');
  }
  // The app's mark on a sheet: 1 = in use, 0 = an earlier one, new = being prepared.
  async create(mark) { return (await this.call(this.drive + '/files?fields=id', 'POST', { name: FILE, mimeType: 'application/vnd.google-apps.spreadsheet', appProperties: { hisaab: mark } })).id; }
  mark(id, mark, name) { return this.call(`${this.drive}/files/${id}?fields=id`, 'PATCH', { name, appProperties: { hisaab: mark } }); }
  async earlier() {
    const q = encodeURIComponent("appProperties has { key='hisaab' and value='0' } and trashed=false");
    return (await this.call(`${this.drive}/files?q=${q}&orderBy=createdTime desc&fields=files(id,name)`)).files;
  }
  // Adds whatever tabs are missing in one atomic request; returns title -> sheetId.
  async ensureTabs(id) {
    const cols = {}, get = async () => Object.fromEntries((await this.call(`${this.sheets}/${id}?fields=sheets.properties(sheetId,title,gridProperties.columnCount)`)).sheets.map(({ properties: p }) => { cols[p.title] = p.gridProperties?.columnCount; return [p.title, p.sheetId]; }));
    const have = await get(), requests = [];
    // A sheet made before a column was added gets room for it; its heading is written by sync().
    for (const n of NAMES) if (n in have && cols[n] < TABLES[n].heads.length) requests.push({ appendDimension: { sheetId: have[n], dimension: 'COLUMNS', length: TABLES[n].heads.length - cols[n] } });
    const isNew = !NAMES.some(n => n in have);
    if (isNew) requests.push({ updateSpreadsheetProperties: { properties: { locale: 'en_GB' }, fields: 'locale' } });
    const cell = v => ({ userEnteredValue: { stringValue: v }, userEnteredFormat: { textFormat: { bold: true }, backgroundColor: { red: .88, green: .93, blue: .91 } } });
    NAMES.forEach((n, i) => {
      if (n in have) return;
      const sheetId = 7001 + i, { heads } = TABLES[n];
      requests.push({ addSheet: { properties: { sheetId, title: n, gridProperties: { rowCount: 1000, columnCount: heads.length, frozenRowCount: 1 } } } });
      requests.push({ updateCells: { start: { sheetId, rowIndex: 0, columnIndex: 0 }, rows: [{ values: heads.map(cell) }], fields: 'userEnteredValue,userEnteredFormat' } });
      const a = heads.indexOf('Amount'), d = heads.indexOf('ID');
      if (a > 0) requests.push({ repeatCell: { range: { sheetId, startRowIndex: 1, startColumnIndex: a, endColumnIndex: a + 1 }, cell: { userEnteredFormat: { numberFormat: { type: 'NUMBER', pattern: '#,##0' } } }, fields: 'userEnteredFormat.numberFormat' } });
      if (d > 0) requests.push({ updateDimensionProperties: { range: { sheetId, dimension: 'COLUMNS', startIndex: d, endIndex: d + 1 }, properties: { hiddenByUser: true }, fields: 'hiddenByUser' } });
    });
    if (isNew) {
      [['Income Summary', 'Income', 'Source'], ['Expenses Summary', 'Expenses', 'Category']].forEach(([title, tab], i) => {
        if (title in have) return;
        const sheetId = 7011 + i;
        const formulaValue = `=IFERROR(QUERY(${tab}!A:F,"select B, sum(D) where D is not null group by B pivot C label B 'Month'",1),"No entries yet")`;
        requests.push({ addSheet: { properties: { sheetId, title, gridProperties: { rowCount: 200, columnCount: 30, frozenRowCount: 1 } } } });
        requests.push({ updateCells: { start: { sheetId, rowIndex: 0, columnIndex: 0 }, rows: [{ values: [{ userEnteredValue: { formulaValue } }] }], fields: 'userEnteredValue' } });
      });
      const first = Object.values(have);
      if (first.length === 1) requests.push({ deleteSheet: { sheetId: first[0] } });
    }
    if (!requests.length) return have;
    await this.call(`${this.sheets}/${id}:batchUpdate`, 'POST', { requests });
    return get();
  }
  async read(id) {
    const r = NAMES.map(n => `ranges=${n}!A:${'ABCDEFGH'[TABLES[n].heads.length - 1]}`).join('&');
    const { valueRanges } = await this.call(`${this.sheets}/${id}/values:batchGet?${r}&valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER`);
    return Object.fromEntries(NAMES.map((n, i) => [n, valueRanges[i].values || []]));
  }
}

function readRow(table, cells, seen) {
  const { keys } = TABLES[table], r = {};
  keys.forEach((k, i) => { r[k] = cells[i] ?? ''; });
  if (Object.values(r).every(v => String(v).trim() === '')) return null;
  const str = k => { r[k] = String(r[k]).trim(); };
  if (table === 'Settings') { str('id'); str('value'); return r.id && !seen.has(r.id) ? r : { bad: !r.id }; }
  if (table === 'Transfers') {
    r.date = parseDate(r.date); r.amount = parseAmount(r.amount); r.month = r.date.slice(0, 7); ['from', 'to', 'note', 'id'].forEach(str);
    if (!r.date || !(r.amount > 0) || !r.from || !r.to) return { bad: true };
    if (!r.id || seen.has(r.id)) r.id = uid();
    return r;
  }
  if (table === 'Budgets') {
    if (typeof r.month === 'number') r.month = parseDate(r.month).slice(0, 7);
    ['month', 'category', 'account', 'moved'].forEach(str);
    r.percent = typeof r.percent === 'number' ? r.percent : parseFloat(r.percent);
    if (!/^\d{4}-\d\d$/.test(r.month) || !r.category || Number.isNaN(r.percent)) return { bad: true };
    r.id = planId(r.month, r.category);
    return seen.has(r.id) ? { bad: false } : r;
  }
  r.date = parseDate(r.date); r.amount = parseAmount(r.amount); r.month = r.date.slice(0, 7);
  str(table === 'Income' ? 'source' : 'category'); str('note'); str('id'); if ('special' in r) { str('special'); str('from'); }
  if (!r.date || Number.isNaN(r.amount)) return { bad: true };
  if (table === 'Income') r.source ||= 'Others'; else r.category ||= 'Personal';
  // Rows typed or copied straight in the sheet get their own ID.
  if (!r.id || seen.has(r.id)) r.id = uid();
  return r;
}
const cellsOf = (table, row) => TABLES[table].keys.map(k => row[k] ?? '');

// Checks a backup file's text. Returns its usable rows, or null when it is not a Finance Hub backup.
export function readBackup(text) {
  let j; try { j = JSON.parse(text); } catch { return null; }
  if (!j || NAMES.some(t => t !== 'Transfers' && !Array.isArray(j[t]))) return null;
  const data = {}; let bad = 0;
  for (const t of NAMES.filter(t => Array.isArray(j[t]))) {
    const seen = new Set(); data[t] = [];
    for (const row of j[t]) {
      const r = row && typeof row === 'object' ? readRow(t, cellsOf(t, row), seen) : { bad: true };
      if (!r || 'bad' in r) { if (r?.bad) bad++; continue; }
      seen.add(r.id); data[t].push(r);
    }
  }
  return { data, bad };
}
// Puts a backup's rows back. With `replace`, rows that are not in the backup are removed.
export function restore(store, data, replace) {
  store.load();
  const ops = [];
  for (const t of NAMES.filter(t => data[t])) {
    const now = new Map(store.data[t].map(r => [r.id, r])), same = (a, b) => JSON.stringify(cellsOf(t, a)) === JSON.stringify(cellsOf(t, b));
    for (const row of data[t]) { const old = now.get(row.id); if (!old || !same(old, row)) ops.push({ op: 'put', table: t, row }); now.delete(row.id); }
    if (replace) for (const id of now.keys()) if (!(t === 'Settings' && id in STARTERS)) ops.push({ op: 'del', table: t, row: { id } });
  }
  store.apply(ops);
  return ops.length;
}

export async function sync(store, g, { stay, hops = 0 } = {}) {
  store.load();
  const id = store.p.sheetId || await g.findOrCreate();
  const tabs = await g.ensureTabs(id);
  const sent = { ...store.p.queue };
  const raw = await g.read(id);
  const data = {}, at = {}, updates = [], appends = {}, deletes = [];
  let bad = 0;
  for (const t of NAMES) {
    const { heads, keys } = TABLES[t];
    const top = heads.map((_, i) => String(raw[t][0]?.[i] ?? '').trim());
    if (t === 'Expenses' && !top.at(-1) && heads.every((h, i) => i === heads.length - 1 || top[i] === h)) {
      await g.call(`${g.sheets}/${id}/values:batchUpdate`, 'POST', { valueInputOption: 'RAW', data: [{ range: `${t}!A1`, values: [heads] }] }); top[heads.length - 1] = heads.at(-1);
    }
    if (heads.some((h, i) => top[i] !== h)) throw new ApiError(-1, `The column headings in the "${t}" tab were changed. Put them back as: ${heads.join(', ')}`);
    data[t] = []; at[t] = {};
    const seen = new Set();
    raw[t].slice(1).forEach((cells, i) => {
      const r = readRow(t, cells, seen);
      if (!r) return;
      if ('bad' in r) { if (r.bad) bad++; return; }
      seen.add(r.id); data[t].push(r); at[t][r.id] = i + 2;
      if (JSON.stringify(cellsOf(t, r)) !== JSON.stringify(keys.map((_, k) => cells[k] ?? ''))) updates.push([t, i + 2, r]);
    });
  }
  // This sheet was left for another one. What was written here before that belongs to this sheet; newer entries wait for the new one.
  const [next, since] = (data.Settings.find(r => r.id === 'movedTo')?.value || '').split('|');
  if (next && next !== id && !stay) for (const [k, o] of Object.entries(sent)) if (o.op === 'put' && ['Income', 'Expenses', 'Transfers'].includes(o.table) && parseInt(o.row.id.slice(0, 8), 36) > +since) delete sent[k];
  const planned = new Set(data.Budgets.map(r => r.month)), known = new Set(data.Settings.map(r => r.id));
  for (const o of Object.values(sent)) {
    if (o.soft && (o.table === 'Settings' ? known.has(o.row.id) : planned.has(o.row.month))) continue;
    const n = at[o.table][o.row.id] ?? (o.was && at[o.table][o.was]);
    if (o.op === 'del') { if (n) deletes.push([o.table, n]); } else if (n) updates.push([o.table, n, o.row]); else (appends[o.table] ||= []).push(o.row);
    applyOp(data, o);
  }
  for (const [k, value] of Object.entries(STARTERS)) if (!data.Settings.some(r => r.id === k)) {
    const row = { id: k, value: value() };
    data.Settings.push(row); (appends.Settings ||= []).push(row);
  }
  const base = `${g.sheets}/${id}`;
  // Updates first, while row numbers are valid; then appends (always below the data) and bottom-up deletes in one atomic request.
  if (updates.length) await g.call(base + '/values:batchUpdate', 'POST', { valueInputOption: 'RAW', data: updates.map(([t, n, r]) => ({ range: `${t}!A${n}`, values: [cellsOf(t, r)] })) });
  const removals = deletes.sort((a, b) => b[1] - a[1]).map(([t, n]) => ({ deleteDimension: { range: { sheetId: tabs[t], dimension: 'ROWS', startIndex: n - 1, endIndex: n } } }));
  const requests = [], cell = v => v === '' ? {} : { userEnteredValue: typeof v === 'number' ? { numberValue: v } : { stringValue: String(v) } };
  // appendCells writes below the last row with data and leaves the sheet's formatting alone.
  for (const [t, rows] of Object.entries(appends)) requests.push({ appendCells: { sheetId: tabs[t], rows: rows.map(r => ({ values: cellsOf(t, r).map(cell) })), fields: 'userEnteredValue' } });
  requests.push(...removals);
  if (requests.length) await g.call(base + ':batchUpdate', 'POST', { requests });

  // Anything entered while the request was running stays queued on top of the fresh data.
  store.load();
  for (const [k, o] of Object.entries(sent)) if (store.p.queue[k]?.tag === o.tag) delete store.p.queue[k];
  if (next && next !== id && !stay && hops < 5) { store.save(); adopt(store, { ...blank(store.email), sheetId: next }); return { ...await sync(store, g, { hops: hops + 1 }), moved: true }; }
  for (const o of Object.values(store.p.queue)) applyOp(data, o);
  Object.assign(store.p, { data, sheetId: id, lastSync: Date.now() });
  store.save();
  return { bad };
}

// Changes to another sheet's data on this device; anything still waiting to be sent goes along.
function adopt(store, p) {
  store.load(); const queue = store.p.queue;
  store.p = { ...p, queue }; for (const o of Object.values(queue)) applyOp(store.p.data, o);
  store.save();
}
// Leaves the present sheet for a new, empty one, or for an earlier one (`to`). The sheet that is left stays in Drive as it is, with a
// pointer in its Settings tab by which the user's other devices follow. Until that pointer is written nothing has changed.
export async function switchSheet(store, g, { keep, to, today }) {
  await sync(store, g);
  if (store.pending) throw new ApiError(-1, 'Some entries are still being saved. Try again in a moment.');
  const old = store.p.sheetId, next = new Store(store.email + '#next'); next.clear();
  try {
    next.p.sheetId = to || await g.create('new'); next.save();
    if (!to && keep) {
      const same = r => ['sources', 'categories', 'spendFrom'].includes(r.id) || r.id.startsWith('from:');
      next.apply([...store.data.Settings.filter(same), { id: 'plan', value: JSON.stringify(store.plan(today.slice(0, 7)).rows.map(r => [r.category, r.percent, r.account])) }].map(row => ({ op: 'put', table: 'Settings', row })));
    }
    await sync(next, g, { stay: true });
    if (next.setting('movedTo')) { next.del('Settings', 'movedTo'); await sync(next, g, { stay: true }); }
    const point = new Store(store.email + '#old'); point.clear(); point.p.sheetId = old; point.save();
    try { point.put('Settings', { id: 'movedTo', value: next.p.sheetId + '|' + Date.now() }); await sync(point, g, { stay: true }); } finally { point.clear(); }
    adopt(store, next.p);
  } finally { next.clear(); }
  // Only the marks and names in Drive are left; devices find their way without them.
  try { await g.mark(store.p.sheetId, '1', FILE); await g.mark(old, '0', `Finance Hub (until ${today})`); } catch (e) { console.warn('The old sheet keeps its name:', e.message); }
}

// Queue everything this device holds (first login, or after the sheet was deleted).
// Plans and settings made before signing in never overwrite the ones the account already has.
export function queueAll(store, from = store) {
  store.apply(NAMES.flatMap(t => from.data[t].map(row => ({ op: 'put', table: t, row, ...(from !== store && (t === 'Budgets' || t === 'Settings') && { soft: true }) }))));
}
