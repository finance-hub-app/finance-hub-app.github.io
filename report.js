// Reports from the data: the report tabs of the Google Sheet, and PDF and Excel files. No DOM code in this file.
// Built on Store, so every number matches what the app shows.
import { shiftMonth, isoDate } from './store.js';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const monthName = m => `${MONTHS[+m.slice(5, 7) - 1]} ${m.slice(0, 4)}`;
const dayName = (d, o = { day: 'numeric', month: 'short', year: 'numeric' }) => new Date(d + 'T12:00').toLocaleDateString('en-GB', o);
const whole = n => Math.round(n || 0);
const fmt = n => whole(n).toLocaleString('en-US');
const money = n => (whole(n) < 0 ? '-' : '') + 'Rs ' + fmt(Math.abs(n));
const sum = rows => rows.reduce((t, r) => t + r.amount, 0);
const serial = iso => (Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) - Date.UTC(1899, 11, 30)) / 864e5;
const lastDay = m => isoDate(new Date(+m.slice(0, 4), +m.slice(5, 7), 0));
const PALETTE = ['#8a9896', '#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'];
const TEAL = '#1b5e55', PALE = '#dfeae7', INK = '#142322', GREY = '#576967', BLUE = '#1f57a8', RED = '#b02e26';

// The colour of a budget line, in the same order the app gives them.
function colours(store) {
  const now = isoDate(new Date()).slice(0, 7), names = [...new Set([...store.data.Budgets.map(r => r.category), ...store.plan(now).rows.map(r => r.category)])];
  return n => { const i = names.indexOf(n); return PALETTE[i >= 0 && i < 8 ? i + 1 : 0]; };
}
const grouped = (rows, key, total) => Object.entries(rows.reduce((o, r) => { o[r[key]] = (o[r[key]] || 0) + r.amount; return o; }, {}))
  .map(([name, amount]) => ({ name: name || '–', amount, n: rows.filter(r => (r[key] || '–') === (name || '–')).length, share: total ? amount / total : 0 })).sort((a, b) => b.amount - a.amount);

// What a report holds: everything, or only income, only expenses or only funds.
export const PARTS = { all: 'Everything', income: 'Income only', expenses: 'Expenses only', funds: 'Funds only' };
const parts = p => { const part = PARTS[p.part] ? p.part : 'all'; return { part, all: part === 'all', want: k => part === 'all' || part === k, label: part === 'all' ? '' : `  |  ${PARTS[part]}` }; };
// The period a report covers. kind: 'month' (value 2026-12), 'year' (2026) or 'custom' ({ from, to } as dates).
export function period(kind, v) {
  if (kind === 'month') return { kind, from: v + '-01', to: lastDay(v), title: monthName(v), name: 'Monthly report' };
  if (kind === 'year') return { kind, from: v + '-01-01', to: v + '-12-31', title: String(v), name: 'Yearly report' };
  const { from, to } = v;
  return { kind: 'custom', from, to, title: from === to ? dayName(from) : `${dayName(from)} to ${dayName(to)}`, name: 'Report' };
}

// Everything one report needs. A month counts in full (budget, left to spend) only when the period covers all of it.
export function model(store, p) {
  const inRange = r => r.date >= p.from && r.date <= p.to, main = store.spendFrom;
  const months = []; for (let m = p.from.slice(0, 7); m <= p.to.slice(0, 7); m = shiftMonth(m, 1)) months.push(m);
  const rows = months.map(m => {
    const M = store.month(m), full = p.from <= m + '-01' && p.to >= lastDay(m);
    const inc = M.inc.filter(inRange), exp = M.exp.filter(inRange).map(r => ({ ...r, from: store.paidFrom(r) }));
    const normal = exp.filter(r => r.from === main), spent = sum(normal), counts = full && !!(M.base || M.moved), budget = counts ? M.budget : 0;
    return { m, name: MONTHS[+m.slice(5) - 1], full, M, inc, exp, earned: sum(inc), budget, spent, left: counts ? budget - spent : 0, hasBudget: counts,
      special: sum(exp.filter(r => !r.from)), fromFunds: sum(exp.filter(r => r.from && r.from !== main)), all: sum(exp) };
  });
  const transfers = store.data.Transfers.filter(inRange).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const inc = rows.flatMap(r => r.inc).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const exp = rows.flatMap(r => r.exp).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const T = k => rows.reduce((t, r) => t + r[k], 0), earned = sum(inc), all = sum(exp), color = colours(store);
  const paidFrom = grouped(exp.map(r => ({ ...r, line: r.from ? (r.from === main ? `${main} (monthly budget)` : r.from) : 'Special events, from no line' })), 'line', all)
    .map(x => ({ ...x, color: color(x.name.replace(/ \(monthly budget\)$/, '')) }));
  const first = months[0], last = months.at(-1), inYear = store.funds(last, first), now = store.funds(last);
  const funds = [...new Set([...Object.keys(now), ...store.plan(last).rows.map(r => r.category)])].map(name => {
    const n = inYear[name] || { added: 0, spent: 0, in: 0, out: 0 }, b = now[name]?.balance || 0, moved = (n.in || 0) - (n.out || 0);
    return { name, color: color(name), before: b - (n.added - n.spent + moved), added: n.added, moved, spent: n.spent, balance: b };
  }).filter(f => Math.round(f.before) || Math.round(f.added) || Math.round(f.moved) || Math.round(f.spent) || Math.round(f.balance));
  const single = p.kind === 'month' ? rows[0] : null;
  return { ...p, main, rows, inc, exp, transfers, earned, all, budget: T('budget'), spent: T('spent'), left: T('left'), special: T('special'), fromFunds: T('fromFunds'),
    hasBudget: rows.some(r => r.hasBudget), partial: rows.some(r => !r.full), single, color,
    plan: single ? single.M.plan.rows.map(r => ({ ...r, color: color(r.category) })) : [], base: single?.M.base || 0,
    sources: grouped(inc, 'source', earned), cats: grouped(exp, 'category', all).map(c => ({ ...c, from: store.fundOf(c.name) })), paidFrom, funds, fundsTo: monthName(last), fundsFrom: monthName(first) };
}

/* ---------- Google Sheet: the report tabs ---------- */
const rgb = hex => ({ red: parseInt(hex.slice(1, 3), 16) / 255, green: parseInt(hex.slice(3, 5), 16) / 255, blue: parseInt(hex.slice(5, 7), 16) / 255 });
const NUM = '#,##0;[Red]-#,##0;"–"', PCT = '0%';
// A cell for the Sheets API. s: style name; v: string or number.
function cell(v, s = '') {
  const f = { verticalAlignment: 'MIDDLE', wrapStrategy: 'CLIP', textFormat: { fontFamily: 'Arial', fontSize: 10, foregroundColor: rgb(INK) } };
  const st = {
    title: () => { f.backgroundColor = rgb(TEAL); f.textFormat = { ...f.textFormat, fontSize: 18, bold: true, foregroundColor: rgb('#ffffff') }; },
    note: () => { f.textFormat = { ...f.textFormat, italic: true, foregroundColor: rgb(GREY) }; },
    band: () => { f.backgroundColor = rgb(PALE); f.textFormat = { ...f.textFormat, fontSize: 13, bold: true, foregroundColor: rgb(TEAL) }; },
    sub: () => { f.textFormat = { ...f.textFormat, bold: true, foregroundColor: rgb(TEAL) }; },
    th: () => { f.backgroundColor = rgb(TEAL); f.textFormat = { ...f.textFormat, bold: true, foregroundColor: rgb('#ffffff') }; f.horizontalAlignment = 'CENTER'; },
    label: () => { f.textFormat = { ...f.textFormat, foregroundColor: rgb(GREY) }; },
    big: () => { f.textFormat = { ...f.textFormat, fontSize: 14, bold: true }; f.numberFormat = { type: 'NUMBER', pattern: NUM }; f.horizontalAlignment = 'LEFT'; },
    num: () => { f.numberFormat = { type: 'NUMBER', pattern: NUM }; },
    pct: () => { f.numberFormat = { type: 'PERCENT', pattern: PCT }; },
    rate: () => { f.numberFormat = { type: 'NUMBER', pattern: '0.##"%"' }; },
    total: () => { f.textFormat = { ...f.textFormat, bold: true }; f.borders = { top: { style: 'SOLID_MEDIUM', colorStyle: { rgbColor: rgb(INK) } } }; },
    totalNum: () => { st.total(); f.numberFormat = { type: 'NUMBER', pattern: NUM }; },
  };
  st[s]?.();
  return { userEnteredValue: typeof v === 'number' ? { numberValue: Math.round(v * 100) / 100 } : { stringValue: String(v ?? '') }, userEnteredFormat: f };
}
// One tab: rows of cells, merged title rows and column widths.
function grid(cols, widths) {
  const rows = [], merges = [];
  const t = {
    rows, merges, cols, widths,
    line: (...cells) => rows.push(cells),
    gap: () => rows.push([]),
    across: () => merges.push([rows.length - 1, 0, cols]),
    head: (title, note) => { t.line(cell(title, 'title')); t.across(); t.line(cell(note, 'note')); t.across(); t.gap(); },
    band: s => { t.line(cell(s, 'band')); t.across(); },
    table: (heads, list, total) => { t.line(...heads.map(h => cell(h, 'th'))); list.forEach(r => t.line(...r)); if (total) t.line(...total); t.gap(); },
  };
  return t;
}
const yearsOf = store => [...new Set([...store.data.Income, ...store.data.Expenses].map(r => r.month).concat(store.data.Budgets.map(r => r.month)).map(m => m.slice(0, 4)))].sort().reverse();
const N = v => cell(v, 'num'), TN = v => cell(v, 'totalNum'), TL = s => cell(s, 'total');

// The three report tabs: Monthly, Yearly and Funds. `changed` is shown as the time they were made.
export function tabs(store, changed) {
  const note = `Made by Finance Hub from your entries on ${changed}. Changes typed here are replaced; add or edit entries in the app, or in the Income and Expenses tabs.`;
  const main = store.spendFrom, now = isoDate(new Date()).slice(0, 7);

  // Monthly: every month that has anything, newest first.
  const M = grid(6, [210, 120, 120, 150, 120, 120]);
  M.head('Finance Hub  |  Monthly', note);
  const months = [...new Set([...store.data.Income, ...store.data.Expenses, ...store.data.Budgets].map(r => r.month))].filter(m => m <= now).sort().reverse();
  for (const m of months) {
    const R = model(store, period('month', m));
    M.band(monthName(m));
    M.line(...['Income', 'Monthly budget', 'Spent from it', 'Left to spend', 'Special events', 'Paid from funds'].map(x => cell(x, 'label')));
    M.line(cell(R.earned, 'big'), cell(R.budget, 'big'), cell(R.spent, 'big'), cell(R.left, 'big'), cell(R.special, 'big'), cell(R.fromFunds, 'big'));
    M.gap();
    if (R.plan.length) M.table(['Budget line', 'Share', 'Amount', 'Kept in', 'Set aside'], R.plan.map(r => [cell(r.category), cell(r.percent, 'rate'), N(r.amount), cell(r.account), N(r.aside)]),
      [TL('Total'), cell(R.plan.reduce((t, r) => t + r.percent, 0), 'rate'), TN(R.plan.reduce((t, r) => t + r.amount, 0)), TL(''), TL('')]);
    if (R.sources.length) M.table(['Income source', 'Amount', 'Payments'], R.sources.map(s => [cell(s.name), N(s.amount), N(s.n)]), [TL('Total'), TN(R.earned), TN(R.inc.length)]);
    if (R.cats.length) M.table(['Expense category', 'Amount', 'Expenses', 'Paid from'], R.cats.map(c => [cell(c.name), N(c.amount), N(c.n), cell(c.from)]), [TL('Total'), TN(R.all), TN(R.exp.length), TL('')]);
    if (R.transfers.length) M.table(['Moved between funds', 'From', 'To', 'Amount', 'Date', 'Note'], R.transfers.map(t => [cell(''), cell(t.from), cell(t.to), N(t.amount), cell(dayName(t.date)), cell(t.note)]), [TL('Total'), TL(''), TL(''), TN(sum(R.transfers)), TL(''), TL('')]);
    const remark = store.setting('remark:' + m);
    if (remark) { M.line(cell('Remarks: ' + remark, 'note')); M.across(); M.gap(); }
    M.gap();
  }
  if (!months.length) M.line(cell('Nothing added yet.', 'note'));

  // Yearly: month by month, then by source and category.
  const Y = grid(8, [130, 115, 115, 115, 115, 115, 115, 115]);
  Y.head('Finance Hub  |  Yearly', note);
  for (const y of yearsOf(store)) {
    const R = model(store, period('year', y));
    Y.band(y);
    Y.table(['Month', 'Income', 'Monthly budget', 'Spent from it', 'Left to spend', 'Special events', 'Paid from funds', 'All spending'],
      R.rows.filter(r => r.earned || r.all || r.budget).map(r => [cell(r.name), N(r.earned), N(r.budget), N(r.spent), N(r.left), N(r.special), N(r.fromFunds), N(r.all)]),
      [TL(`Total ${y}`), TN(R.earned), TN(R.budget), TN(R.spent), TN(R.left), TN(R.special), TN(R.fromFunds), TN(R.all)]);
    if (R.sources.length) Y.table(['Income source', 'Amount', 'Share', 'Payments'], R.sources.map(s => [cell(s.name), N(s.amount), cell(s.share, 'pct'), N(s.n)]), [TL('Total'), TN(R.earned), TL(''), TN(R.inc.length)]);
    if (R.cats.length) Y.table(['Expense category', 'Amount', 'Share', 'Expenses'], R.cats.map(c => [cell(c.name), N(c.amount), cell(c.share, 'pct'), N(c.n)]), [TL('Total'), TN(R.all), TL(''), TN(R.exp.length)]);
    Y.gap();
  }

  // Funds: what each budget line holds now, then year by year.
  const F = grid(6, [210, 120, 120, 120, 120, 140]);
  F.head('Finance Hub  |  Funds', note);
  const all = store.funds('9999-12'), names = Object.keys(all);
  F.band('Balance now');
  const tot = f => names.reduce((t, k) => t + (all[k][f] || 0), 0);
  F.table(['Fund', 'Added', 'Moved in', 'Moved out', 'Spent', 'Balance'], names.map(k => [cell(k === main ? `${k} (monthly budget)` : k), N(all[k].added), N(all[k].in), N(all[k].out), N(all[k].spent), N(all[k].balance)]),
    [TL('Total'), TN(tot('added')), TN(tot('in')), TN(tot('out')), TN(tot('spent')), TN(tot('balance'))]);
  for (const y of yearsOf(store)) {
    const R = model(store, period('year', y));
    if (!R.funds.length) continue;
    F.band(`${y}`);
    F.table(['Fund', 'From before', `Added in ${y}`, `Moved in ${y}`, `Spent in ${y}`, `Balance at end of ${y}`], R.funds.map(f => [cell(f.name), N(f.before), N(f.added), N(f.moved), N(f.spent), N(f.balance)]));
  }
  F.line(cell(`Money is added to a fund when its line is marked "Set aside" in Budget. ${main} counts from the month's income. "Moved" is money shifted between funds (minus when it left).`, 'note')); F.across();
  return { Monthly: M, Yearly: Y, Funds: F };
}
// A short fingerprint, so the tabs are only rewritten when they would change.
export function fingerprint(t) { let h = 2166136261; const s = JSON.stringify(Object.values(t).map(g => [g.rows.slice(2), g.merges])); for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return (h >>> 0).toString(36) + s.length; }

/* ---------- PDF ---------- */
// Character widths of Helvetica and Helvetica-Bold for codes 32..126, in 1/1000 of the font size.
const HV = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];
const HB = [278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584];
// Only Latin-1 letters exist in the standard PDF fonts; anything else becomes "?".
const latin = s => String(s ?? '').replace(/[−–—]/g, '-').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/…/g, '...').replace(/[^\x20-\x7e\xa0-\xff]/g, '?');
const width = (s, size, bold) => [...s].reduce((t, ch) => t + ((bold ? HB : HV)[ch.charCodeAt(0) - 32] ?? 556), 0) * size / 1000;
const fit = (s, w, size, bold) => { s = latin(s); if (width(s, size, bold) <= w) return s; while (s && width(s + '...', size, bold) > w) s = s.slice(0, -1); return s + '...'; };
const col = hex => [1, 3, 5].map(i => (parseInt(hex.slice(i, i + 2), 16) / 255).toFixed(3)).join(' ');
const signed = n => (whole(n) < 0 ? '-' : '') + fmt(Math.abs(n));

export function pdf(store, p, made = new Date()) {
  const { part, all, want, label } = parts(p), R = model(store, p), W = 595, H = 842, X = 40, CW = W - 2 * X, BOTTOM = H - 48, pages = [];
  let ops, y;
  const page = () => { ops = []; pages.push(ops); y = 40; };
  const rect = (x, top, w, h, c) => ops.push(`${col(c)} rg ${x} ${(H - top - h).toFixed(1)} ${w} ${h} re f`);
  const text = (s, x, top, size = 9, c = INK, bold = false, align = 'left', w = 0) => {
    s = latin(s); const tx = align === 'right' ? x + w - width(s, size, bold) : align === 'center' ? x + (w - width(s, size, bold)) / 2 : x;
    ops.push(`BT /${bold ? 'F2' : 'F1'} ${size} Tf ${col(c)} rg ${tx.toFixed(1)} ${(H - top).toFixed(1)} Td (${s.replace(/[\\()]/g, '\\$&')}) Tj ET`);
  };
  const room = h => { if (y + h > BOTTOM) { page(); return true; } return false; };
  const title = (s, sub) => { room(70); y += 8; text(s, X, y + 12, 13, TEAL, true); y += 20; if (sub) { text(sub, X, y + 8, 8.5, GREY); y += 16; } else y += 2; };
  const empty = s => { text(s, X, y + 10, 9, GREY); y += 26; };
  // columns: [{ h: heading, w: width, right: bool, get: row => text, dot: row => colour, red: row => bool }]
  const table = (cols, list, totals) => {
    const head = () => { rect(X, y, CW, 20, TEAL); let x = X; for (const c of cols) { text(c.h, x + 6, y + 13.5, 8.5, '#ffffff', true, c.right ? 'right' : 'left', c.w - 12); x += c.w; } y += 20; };
    head();
    list.forEach((r, i) => {
      if (room(18)) head();
      if (i % 2) rect(X, y, CW, 18, '#f2f6f5');
      let x = X;
      for (const c of cols) { let tx = x + 6, tw = c.w - 12; if (c.dot) { rect(tx, y + 5.5, 7, 7, c.dot(r)); tx += 11; tw -= 11; } text(fit(c.get(r), tw, 8.5), tx, y + 12.5, 8.5, c.red?.(r) ? RED : INK, false, c.right ? 'right' : 'left', tw); x += c.w; }
      y += 18;
    });
    if (totals) { room(22); rect(X, y, CW, 1.2, INK); let x = X; cols.forEach((c, i) => { text(fit(totals[i] ?? '', c.w - 12, 8.5, true), x + 6, y + 14, 8.5, INK, true, c.right ? 'right' : 'left', c.w - 12); x += c.w; }); y += 22; }
    y += 10;
  };
  const Num = (h, w, k) => ({ h, w, right: true, get: r => fmt(r[k]) });
  const pct = s => Math.round(s * 100) + '%';
  page();
  rect(0, 0, W, 92, TEAL);
  text('Finance Hub', X, 42, 21, '#ffffff', true);
  text(`${R.name}  |  ${R.title}${label}`, X, 66, 12, '#cfe6e1');
  text(`Made on ${dayName(isoDate(made))}`, X, 66, 9, '#cfe6e1', false, 'right', CW);
  y = 112;
  const sumOf = (l, k) => l.reduce((t, f) => t + (f[k] || 0), 0);
  const boxes = {
    all: [['Income', R.earned, BLUE], ['All spending', R.all, INK], R.hasBudget ? ['Left to spend', R.left, R.left < 0 ? RED : INK] : ['Spent from monthly budget', R.spent, INK], ['Paid from funds', R.fromFunds, INK]],
    income: [['Income', R.earned, BLUE], ['Payments', R.inc.length, INK, 1], ['Sources', R.sources.length, INK, 1], ['Biggest source', R.sources[0]?.name || '-', INK, 2]],
    expenses: [['All spending', R.all, INK], R.hasBudget ? ['Left to spend', R.left, R.left < 0 ? RED : INK] : ['Spent from monthly budget', R.spent, INK], ['Paid from funds', R.fromFunds, INK], ['Special events', R.special, INK]],
    funds: [['Balance now', sumOf(R.funds, 'balance'), INK], ['Added', sumOf(R.funds, 'added'), INK], ['Moved between funds', sumOf(R.transfers, 'amount'), INK], ['Spent from funds', sumOf(R.funds, 'spent'), INK]],
  }[part], bw = (CW - 30) / 4;
  boxes.forEach(([k, v, c, plain], i) => { const x = X + i * (bw + 10); rect(x, y, bw, 56, '#eef2f1'); text(fit(k, bw - 20, 9), x + 12, y + 19, 9, GREY); text(fit(plain === 2 ? v : plain ? fmt(v) : money(v), bw - 20, 14, true), x + 12, y + 41, 14, c, true); });
  y += 66;
  if (R.partial && R.kind === 'custom' && part !== 'income') { text(`Monthly budget and "left to spend" count only months that are fully inside these dates. Fund balances count whole months (${R.fundsFrom} to ${R.fundsTo}).`, X, y + 6, 8, GREY); y += 18; }
  y += 6;

  const shown = R.rows.filter(r => r.earned || r.all || r.budget);
  if (R.rows.length > 1 && part === 'income') { title('Month by month'); table([{ h: 'Month', w: CW - 180, get: r => `${r.name} ${r.m.slice(0, 4)}${r.full ? '' : ' (part)'}` }, Num('Payments', 90, 'n'), Num('Income', 90, 'earned')], shown.map(r => ({ ...r, n: r.inc.length })), ['Total', fmt(R.inc.length), fmt(R.earned)]); }
  if (R.rows.length > 1 && part === 'expenses') {
    title('Month by month');
    table([{ h: 'Month', w: CW - 6 * 70, get: r => `${r.name} ${r.m.slice(0, 4)}${r.full ? '' : ' (part)'}` }, { ...Num('Budget', 70, 'budget'), get: r => r.hasBudget ? fmt(r.budget) : '-' }, Num('Spent', 70, 'spent'),
      { h: 'Left', w: 70, right: true, get: r => r.hasBudget ? signed(r.left) : '-', red: r => r.left < -0.5 }, Num('Special', 70, 'special'), Num('From funds', 70, 'fromFunds'), Num('All', 70, 'all')],
    shown, ['Total', R.hasBudget ? fmt(R.budget) : '-', fmt(R.spent), R.hasBudget ? signed(R.left) : '-', fmt(R.special), fmt(R.fromFunds), fmt(R.all)]);
  }
  if (R.rows.length > 1 && all) {
    title('Month by month');
    table([{ h: 'Month', w: CW - 6 * 70, get: r => `${r.name} ${r.m.slice(0, 4)}${r.full ? '' : ' (part)'}` }, Num('Income', 70, 'earned'), { ...Num('Budget', 70, 'budget'), get: r => r.hasBudget ? fmt(r.budget) : '-' }, Num('Spent', 70, 'spent'),
      { h: 'Left', w: 70, right: true, get: r => r.hasBudget ? signed(r.left) : '-', red: r => r.left < -0.5 }, Num('Special', 70, 'special'), Num('From funds', 70, 'fromFunds')],
    R.rows.filter(r => r.earned || r.all || r.budget), ['Total', fmt(R.earned), R.hasBudget ? fmt(R.budget) : '-', fmt(R.spent), R.hasBudget ? signed(R.left) : '-', fmt(R.special), fmt(R.fromFunds)]);
  }
  if (R.single && R.plan.length && (all || part === 'funds')) {
    title('Budget plan', `${money(R.base)} divided into these lines.`);
    table([{ h: 'Budget line', w: CW - 300, get: r => r.category, dot: r => r.color }, { h: 'Share', w: 60, right: true, get: r => `${r.percent}%` }, Num('Amount', 90, 'amount'), { h: 'Kept in', w: 90, get: r => r.account || '-' }, { h: 'Set aside', w: 60, right: true, get: r => r.moved ? fmt(r.aside) : '-' }],
      R.plan, ['Total', `${Math.round(R.plan.reduce((t, r) => t + r.percent, 0) * 100) / 100}%`, fmt(R.plan.reduce((t, r) => t + r.amount, 0)), '', '']);
  }
  if (want('income')) {
  title('Income by source');
  if (R.sources.length) table([{ h: 'Source', w: CW - 240, get: r => r.name }, Num('Amount', 90, 'amount'), { h: 'Share', w: 60, right: true, get: r => pct(r.share) }, Num('Payments', 90, 'n')], R.sources, ['Total', fmt(R.earned), '100%', fmt(R.inc.length)]);
  else empty('No income in this period.');
  }
  if (want('expenses')) {
  title('Spending by category');
  if (R.cats.length) table([{ h: 'Category', w: CW - 300, get: r => r.name }, Num('Amount', 90, 'amount'), { h: 'Share', w: 60, right: true, get: r => pct(r.share) }, Num('Expenses', 60, 'n'), { h: 'Normally paid from', w: 90, get: r => r.from }],
    R.cats, ['Total', fmt(R.all), '100%', fmt(R.exp.length), '']);
  else empty('Nothing was spent in this period.');
  if (R.paidFrom.length) { title('Where the money came from'); table([{ h: 'Paid from', w: CW - 240, get: r => r.name, dot: r => r.color }, Num('Amount', 90, 'amount'), { h: 'Share', w: 60, right: true, get: r => pct(r.share) }, Num('Expenses', 90, 'n')], R.paidFrom, ['Total', fmt(R.all), '100%', fmt(R.exp.length)]); }
  }
  if (R.funds.length && want('funds')) {
    title('Fund balances', R.fundsFrom === R.fundsTo ? `${R.fundsTo}. "From before" is what was there before this month.` : `${R.fundsFrom} to ${R.fundsTo}. "From before" is what was there before.`);
    table([{ h: 'Fund', w: CW - 360, get: r => r.name, dot: r => r.color }, { ...Num('From before', 75, 'before'), get: r => signed(r.before) }, Num('Added', 70, 'added'), { h: 'Moved', w: 70, right: true, get: r => Math.round(r.moved) ? (r.moved > 0 ? '+' : '') + signed(r.moved) : '-' }, Num('Spent', 70, 'spent'), { h: 'Balance', w: 75, right: true, get: r => signed(r.balance), red: r => r.balance < -0.5 }], R.funds);
  }
  if (R.transfers.length && want('funds')) {
    title('Moved between funds');
    table([{ h: 'Date', w: 82, get: r => dayName(r.date) }, { h: 'From', w: 110, get: r => r.from, dot: r => R.color(r.from) }, { h: 'To', w: 110, get: r => r.to, dot: r => R.color(r.to) }, { h: 'Note', w: CW - 82 - 220 - 80, get: r => r.note }, Num('Amount', 80, 'amount')], R.transfers, ['Total', '', '', '', fmt(sum(R.transfers))]);
  }
  const date = r => dayName(r.date, R.kind === 'month' ? { weekday: 'short', day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' });
  if (want('income')) {
  title('Income payments');
  if (R.inc.length) table([{ h: 'Date', w: 90, get: date }, { h: 'Source', w: 120, get: r => r.source }, { h: 'Note', w: CW - 300, get: r => r.note }, Num('Amount', 90, 'amount')], R.inc, ['Total', '', '', fmt(R.earned)]);
  else empty('No payments in this period.');
  }
  if (want('expenses')) {
  title('Expenses');
  if (R.exp.length) table([{ h: 'Date', w: 82, get: date }, { h: 'Category', w: 95, get: r => r.category }, { h: 'Note', w: CW - 82 - 95 - 115 - 75, get: r => r.note + (r.special ? (r.note ? ' (special event)' : 'Special event') : '') }, { h: 'Paid from', w: 115, get: r => r.from || 'No budget line' }, Num('Amount', 75, 'amount')],
    R.exp, ['Total', '', '', '', fmt(R.all)]);
  else empty('No expenses in this period.');
  }
  pages.forEach((o, i) => { ops = o; text(`Finance Hub  |  ${R.title}${label}`, X, H - 24, 8, GREY); text(`Page ${i + 1} of ${pages.length}`, X, H - 24, 8, GREY, false, 'right', CW); });

  // Writes the file: catalog, page tree, two fonts, then each page with its content.
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>'], kids = [];
  for (const o of pages) { const s = o.join('\n'); objs.push(`<< /Length ${s.length} >>\nstream\n${s}\nendstream`); kids.push(objs.length + 1); objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${objs.length} 0 R >>`); }
  objs[1] = `<< /Type /Pages /Kids [${kids.map(k => k + ' 0 R').join(' ')}] /Count ${kids.length} >>`;
  let out = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n'; const at = [];
  objs.forEach((o, i) => { at.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map(n => String(n).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info << /Title (Finance Hub - ${latin(R.title)}) /Producer (Finance Hub) >> >>\nstartxref\n${xref}\n%%EOF`;
  return Uint8Array.from(out, ch => ch.charCodeAt(0));
}

/* ---------- Excel ---------- */
const xml = s => String(s ?? '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const ref = (c, r) => { let s = ''; for (c++; c; c = Math.floor((c - 1) / 26)) s = String.fromCharCode(65 + (c - 1) % 26) + s; return s + r; };
// Style numbers in styles.xml below.
const XS = { head: 1, num: 2, date: 3, title: 4, total: 5, totalNum: 6, pct: 7, note: 8, band: 9, big: 10, rate: 11 };
function sheetXml(rows, widths, { freeze, filter, merges = [] } = {}) {
  const body = rows.map((cells, i) => `<row r="${i + 1}">${cells.map((c, j) => {
    if (c == null) return '';
    const [v, s] = Array.isArray(c) ? c : [c], st = s ? ` s="${XS[s]}"` : '', at = ref(j, i + 1);
    if (typeof v === 'number') return `<c r="${at}"${st}><v>${Math.round(v * 100) / 100}</v></c>`;
    if (typeof v === 'string' && v.startsWith('=')) return `<c r="${at}"${st}><f>${xml(v.slice(1))}</f></c>`;
    return `<c r="${at}" t="inlineStr"${st}><is><t xml:space="preserve">${xml(v)}</t></is></c>`;
  }).join('')}</row>`).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0">${freeze ? '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' : ''}</sheetView></sheetViews><cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${body}</sheetData>${filter ? `<autoFilter ref="${filter}"/>` : ''}${merges.length ? `<mergeCells count="${merges.length}">${merges.map(m => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>` : ''}</worksheet>`;
}
const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="4"><numFmt numFmtId="164" formatCode="#,##0;[Red]-#,##0"/><numFmt numFmtId="165" formatCode="ddd d mmm yyyy"/><numFmt numFmtId="166" formatCode="0%"/><numFmt numFmtId="167" formatCode="0.##&quot;%&quot;"/></numFmts>
<fonts count="6"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font><font><b/><sz val="18"/><color rgb="FF1B5E55"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font><font><i/><sz val="10"/><color rgb="FF576967"/><name val="Calibri"/></font><font><b/><sz val="13"/><color rgb="FF1B5E55"/><name val="Calibri"/></font></fonts>
<fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF1B5E55"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFDFEAE7"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left/><right/><top style="medium"><color rgb="FF142322"/></top><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="12"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="left"/></xf>
<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="0" fontId="3" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1"/>
<xf numFmtId="164" fontId="3" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1"/><xf numFmtId="166" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="0" fontId="4" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="0" fontId="5" fillId="3" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
<xf numFmtId="164" fontId="5" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyAlignment="1"><alignment horizontal="left"/></xf><xf numFmtId="167" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;

export function xlsx(store, p, made = new Date()) {
  const { part, all, want, label } = parts(p), R = model(store, p), S = [], merges = [], line = (...c) => S.push(c), gap = () => S.push([]), head = (...t) => line(...t.map(x => [x, 'head']));
  const band = t => { line(...Array.from({ length: 7 }, (_, i) => [i ? '' : t, 'band'])); merges.push(`A${S.length}:G${S.length}`); };
  const total = (...v) => line(['Total', 'total'], ...v.map(x => typeof x === 'number' ? [x, 'totalNum'] : [x, 'total']));
  line(['Finance Hub', 'title']); line([`${R.name}: ${R.title}${label.replace('  |  ', ', ')}. Made on ${dayName(isoDate(made))}.`, 'note']); gap();
  const sumOf = (l, k) => l.reduce((t, f) => t + (f[k] || 0), 0), box = {
    all: [['Income', R.earned], ['All spending', R.all], [R.hasBudget ? 'Left to spend' : 'Spent from monthly budget', R.hasBudget ? R.left : R.spent], ['Paid from funds', R.fromFunds], ['Special events', R.special]],
    income: [['Income', R.earned], ['Payments', R.inc.length], ['Sources', R.sources.length]],
    expenses: [['All spending', R.all], [R.hasBudget ? 'Left to spend' : 'Spent from monthly budget', R.hasBudget ? R.left : R.spent], ['Paid from funds', R.fromFunds], ['Special events', R.special]],
    funds: [['Balance now', sumOf(R.funds, 'balance')], ['Added', sumOf(R.funds, 'added')], ['Moved between funds', sumOf(R.transfers, 'amount')], ['Spent from funds', sumOf(R.funds, 'spent')]],
  }[part];
  head(...box.map(b => b[0]));
  line(...box.map(b => [b[1], 'big']));
  if (R.partial && R.kind === 'custom' && part !== 'income') line(['Monthly budget and "left to spend" count only months fully inside these dates. Fund balances count whole months.', 'note']);
  gap();
  if (R.rows.length > 1 && part === 'income') { band('Month by month'); head('Month', 'Payments', 'Income'); for (const r of R.rows) if (r.earned) line(`${r.name} ${r.m.slice(0, 4)}${r.full ? '' : ' (part)'}`, [r.inc.length, 'num'], [r.earned, 'num']); total(R.inc.length, R.earned); gap(); }
  if (R.rows.length > 1 && part === 'expenses') { band('Month by month'); head('Month', 'Monthly budget', 'Spent from it', 'Left to spend', 'Special events', 'Paid from funds', 'All spending'); for (const r of R.rows) if (r.all || r.budget) line(`${r.name} ${r.m.slice(0, 4)}${r.full ? '' : ' (part)'}`, [r.budget, 'num'], [r.spent, 'num'], [r.left, 'num'], [r.special, 'num'], [r.fromFunds, 'num'], [r.all, 'num']); total(R.budget, R.spent, R.left, R.special, R.fromFunds, R.all); gap(); }
  if (R.rows.length > 1 && all) {
    band('Month by month'); head('Month', 'Income', 'Monthly budget', 'Spent from it', 'Left to spend', 'Special events', 'Paid from funds', 'All spending');
    for (const r of R.rows) if (r.earned || r.all || r.budget) line(`${r.name} ${r.m.slice(0, 4)}${r.full ? '' : ' (part)'}`, [r.earned, 'num'], [r.budget, 'num'], [r.spent, 'num'], [r.left, 'num'], [r.special, 'num'], [r.fromFunds, 'num'], [r.all, 'num']);
    total(R.earned, R.budget, R.spent, R.left, R.special, R.fromFunds, R.all); gap();
  }
  if (R.single && R.plan.length && (all || part === 'funds')) {
    band(`Budget plan (${fmt(R.base)})`); head('Budget line', 'Share', 'Amount', 'Kept in', 'Set aside');
    for (const r of R.plan) line(r.category, [r.percent, 'rate'], [r.amount, 'num'], r.account, [r.aside, 'num']);
    total([R.plan.reduce((t, r) => t + r.percent, 0), 'rate'], R.plan.reduce((t, r) => t + r.amount, 0), '', ''); gap();
  }
  if (want('income')) {
  band('Income by source'); head('Source', 'Amount', 'Share', 'Payments');
  for (const s of R.sources) line(s.name, [s.amount, 'num'], [s.share, 'pct'], [s.n, 'num']);
  total(R.earned, '', R.inc.length); gap();
  }
  if (want('expenses')) {
  band('Spending by category'); head('Category', 'Amount', 'Share', 'Expenses', 'Normally paid from');
  for (const c of R.cats) line(c.name, [c.amount, 'num'], [c.share, 'pct'], [c.n, 'num'], c.from);
  total(R.all, '', R.exp.length, ''); gap();
  if (R.paidFrom.length) { band('Where the money came from'); head('Paid from', 'Amount', 'Share', 'Expenses'); for (const c of R.paidFrom) line(c.name, [c.amount, 'num'], [c.share, 'pct'], [c.n, 'num']); total(R.all, '', R.exp.length); gap(); }
  }
  if (R.funds.length && want('funds')) { band(`Fund balances (${R.fundsFrom === R.fundsTo ? R.fundsTo : `${R.fundsFrom} to ${R.fundsTo}`})`); head('Fund', 'From before', 'Added', 'Moved', 'Spent', 'Balance'); for (const f of R.funds) line(f.name, [f.before, 'num'], [f.added, 'num'], [f.moved, 'num'], [f.spent, 'num'], [f.balance, 'num']); gap(); }
  const list = (heads, rows, amountCol) => {
    const T = [heads.map(t => [t, 'head']), ...rows], end = T.length;
    T.push(heads.map((_, i) => i === 0 ? ['Total', 'total'] : i === amountCol ? [`=SUM(${ref(i, 2)}:${ref(i, Math.max(2, end))})`, 'totalNum'] : ['', 'total']));
    return [T, end];
  };
  const [I, ie] = list(['Date', 'Source', 'Amount', 'Note'], R.inc.map(r => [[serial(r.date), 'date'], r.source, [r.amount, 'num'], r.note]), 2);
  const [E, ee] = list(['Date', 'Category', 'Amount', 'Paid from', 'Special event', 'Note'], R.exp.map(r => [[serial(r.date), 'date'], r.category, [r.amount, 'num'], r.from || 'No budget line', r.special ? 'Yes' : '', r.note]), 2);
  const [TR, te] = list(['Date', 'From', 'To', 'Amount', 'Note'], R.transfers.map(r => [[serial(r.date), 'date'], r.from, r.to, [r.amount, 'num'], r.note]), 3);
  const sheets = [['Summary', sheetXml(S, [30, 16, 16, 16, 16, 16, 16, 16], { merges })],
    ...(want('income') ? [['Income', sheetXml(I, [18, 22, 14, 40], { freeze: true, filter: `A1:D${ie}` }), `$A$1:$D$${ie}`]] : []),
    ...(want('expenses') ? [['Expenses', sheetXml(E, [18, 22, 14, 24, 14, 40], { freeze: true, filter: `A1:F${ee}` }), `$A$1:$F$${ee}`]] : []),
    ...(want('funds') ? [['Transfers', sheetXml(TR, [18, 22, 22, 14, 40], { freeze: true, filter: `A1:E${te}` }), `$A$1:$E$${te}`]] : [])];
  const files = [
    ['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`],
    ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
    ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map(([n], i) => `<sheet name="${n}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets>${sheets.length > 1 ? `<definedNames>${sheets.slice(1).map(([n, , r], i) => `<definedName name="_xlnm._FilterDatabase" localSheetId="${i + 1}" hidden="1">${n}!${r}</definedName>`).join('')}</definedNames>` : ''}</workbook>`],
    ['xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
    ['xl/styles.xml', STYLES.replace(/\n/g, '')],
    ...sheets.map(([, x], i) => [`xl/worksheets/sheet${i + 1}.xml`, x]),
  ];
  return zip(files);
}
// A zip file without compression, which is all an .xlsx needs.
const CRC = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
const crc32 = b => { let c = ~0; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return ~c >>> 0; };
function zip(files) {
  const enc = new TextEncoder(), parts = [], dir = []; let off = 0;
  const u16 = n => [n & 255, n >> 8 & 255], u32 = n => [n & 255, n >> 8 & 255, n >> 16 & 255, n >>> 24 & 255];
  for (const [name, text] of files) {
    const n = enc.encode(name), d = enc.encode(text), c = crc32(d), common = [...u16(20), ...u16(0x800), ...u16(0), ...u16(0), ...u16(0x5c21), ...u32(c), ...u32(d.length), ...u32(d.length), ...u16(n.length), ...u16(0)];
    parts.push(Uint8Array.from([...u32(0x04034b50), ...common]), n, d);
    dir.push(Uint8Array.from([...u32(0x02014b50), ...u16(20), ...common, ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(off)]), n);
    off += 30 + n.length + d.length;
  }
  const size = dir.reduce((t, x) => t + x.length, 0);
  const all = [...parts, ...dir, Uint8Array.from([...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(files.length), ...u16(files.length), ...u32(size), ...u32(off), ...u16(0)])];
  const out = new Uint8Array(all.reduce((t, x) => t + x.length, 0)); let p = 0; for (const x of all) { out.set(x, p); p += x.length; }
  return out;
}

/* ---------- Google Sheet: design ---------- */
// Runs after a sync, on its own: if it fails, the sync has already finished and nothing in the data changes.
// The data tabs only get colours, widths and number formats, once per sheet. The report tabs are rewritten when they would change.
const LOOK = {
  Income: { color: '#3d8fe0', widths: [110, 90, 170, 110, 300] },
  Expenses: { color: '#e76624', widths: [110, 90, 170, 110, 300, 170, 90, 170] },
  Budgets: { color: '#f2a600', widths: [90, 190, 80, 170, 90] },
  Settings: { color: '#9aa9a7', widths: [220, 420] },
  Transfers: { color: '#6a4ce2', widths: [110, 90, 170, 170, 110, 300] },
};
const REPORTS = { Monthly: 7101, Yearly: 7102, Funds: 7103 };
export async function design(store, g) {
  const id = store.p.sheetId; if (!id) return false;
  const base = `${g.sheets}/${id}`, get = async () => (await g.call(`${base}?fields=sheets(properties(sheetId,title),bandedRanges(bandedRangeId))`)).sheets;
  let sheets = await get();
  const has = t => sheets.find(s => s.properties.title === t), requests = [], added = [];
  Object.keys(REPORTS).forEach((t, i) => {
    if (has(t)) return;
    const taken = sheets.some(s => s.properties.sheetId === REPORTS[t]);
    requests.push({ addSheet: { properties: { ...(!taken && { sheetId: REPORTS[t] }), title: t, index: i, tabColorStyle: { rgbColor: rgb(TEAL) }, gridProperties: { rowCount: 50, columnCount: 8, hideGridlines: true } } } });
    added.push(t);
  });
  const look = id + ':3', styled = store.p.designed === look;
  if (!styled) for (const [t, { color, widths }] of Object.entries(LOOK)) {
    const s = has(t); if (!s) continue;
    const sheetId = s.properties.sheetId, n = widths.length;
    requests.push({ updateSheetProperties: { properties: { sheetId, tabColorStyle: { rgbColor: rgb(color) } }, fields: 'tabColorStyle' } });
    requests.push({ repeatCell: { range: { sheetId, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: n + (t === 'Settings' || t === 'Expenses' ? 0 : 1) }, cell: { userEnteredFormat: { backgroundColor: rgb(TEAL), horizontalAlignment: 'CENTER', verticalAlignment: 'MIDDLE', textFormat: { bold: true, fontFamily: 'Arial', foregroundColor: rgb('#ffffff') } } }, fields: 'userEnteredFormat(backgroundColor,horizontalAlignment,verticalAlignment,textFormat)' } });
    requests.push({ updateDimensionProperties: { range: { sheetId, dimension: 'ROWS', startIndex: 0, endIndex: 1 }, properties: { pixelSize: 32 }, fields: 'pixelSize' } });
    widths.forEach((w, c) => requests.push({ updateDimensionProperties: { range: { sheetId, dimension: 'COLUMNS', startIndex: c, endIndex: c + 1 }, properties: { pixelSize: w }, fields: 'pixelSize' } }));
    if (!s.bandedRanges?.length) requests.push({ addBanding: { bandedRange: { range: { sheetId, startRowIndex: 0, startColumnIndex: 0, endColumnIndex: n }, rowProperties: { headerColorStyle: { rgbColor: rgb(TEAL) }, firstBandColorStyle: { rgbColor: rgb('#ffffff') }, secondBandColorStyle: { rgbColor: rgb('#f1f6f5') } } } } });
    const column = (c, format) => requests.push({ repeatCell: { range: { sheetId, startRowIndex: 1, startColumnIndex: c, endColumnIndex: c + 1 }, cell: { userEnteredFormat: format }, fields: `userEnteredFormat(${Object.keys(format).join(',')})` } });
    if (t === 'Transfers') { column(0, { horizontalAlignment: 'LEFT' }); column(1, { horizontalAlignment: 'LEFT' }); column(4, { numberFormat: { type: 'NUMBER', pattern: '#,##0' }, horizontalAlignment: 'RIGHT' }); }
    if (t === 'Income' || t === 'Expenses') { column(0, { horizontalAlignment: 'LEFT' }); column(1, { horizontalAlignment: 'LEFT' }); column(3, { numberFormat: { type: 'NUMBER', pattern: '#,##0' }, horizontalAlignment: 'RIGHT' }); }
    if (t === 'Budgets') { column(0, { horizontalAlignment: 'LEFT' }); column(2, { numberFormat: { type: 'NUMBER', pattern: '0.##"%"' }, horizontalAlignment: 'RIGHT' }); column(4, { horizontalAlignment: 'CENTER' }); }
  }
  if (requests.length) { await g.call(base + ':batchUpdate', 'POST', { requests }); sheets = await get(); }
  if (!styled) { store.load(); store.p.designed = look; store.save(); }

  const when = new Date().toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const T = tabs(store, when), sig = fingerprint(T) + ':' + id;
  if (sig === store.p.reports && !added.length) return true;
  const write = [];
  for (const [t, o] of Object.entries(T)) {
    const sheetId = has(t)?.properties.sheetId; if (sheetId == null) continue;
    write.push(
      { updateSheetProperties: { properties: { sheetId, gridProperties: { rowCount: o.rows.length + 20, columnCount: Math.max(o.cols, 8), hideGridlines: true } }, fields: 'gridProperties(rowCount,columnCount,hideGridlines)' } },
      { unmergeCells: { range: { sheetId } } },
      { updateCells: { range: { sheetId }, fields: 'userEnteredValue,userEnteredFormat' } },
      { updateCells: { start: { sheetId, rowIndex: 0, columnIndex: 0 }, rows: o.rows.map(values => ({ values })), fields: 'userEnteredValue,userEnteredFormat' } },
      ...o.merges.map(([r, c, n]) => ({ mergeCells: { range: { sheetId, startRowIndex: r, endRowIndex: r + 1, startColumnIndex: c, endColumnIndex: c + n }, mergeType: 'MERGE_ALL' } })),
      ...o.widths.map((w, c) => ({ updateDimensionProperties: { range: { sheetId, dimension: 'COLUMNS', startIndex: c, endIndex: c + 1 }, properties: { pixelSize: w }, fields: 'pixelSize' } })),
      { updateDimensionProperties: { range: { sheetId, dimension: 'ROWS', startIndex: 0, endIndex: 1 }, properties: { pixelSize: 46 }, fields: 'pixelSize' } },
    );
  }
  if (write.length) await g.call(base + ':batchUpdate', 'POST', { requests: write });
  store.load(); store.p.reports = sig; store.save();
  return true;
}
