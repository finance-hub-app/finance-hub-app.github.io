import { CONFIG } from './config.js';
import { Store, Google, sync, switchSheet, queueAll, readBackup, restore, parseAmount, isoDate, shiftMonth, planId, by, uid, dueReminder } from './store.js';
import { HELP } from './help.js';
import * as motion from './motion.js';
import * as strip from './strip.js';
import { design, pdf, xlsx, period, monthName, PARTS } from './report.js';

const $ = s => document.querySelector(s), LS = localStorage;
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const fmt = n => (Math.round(n) || 0).toLocaleString('en-US'), rs = n => 'Rs ' + fmt(n);
const round2 = n => Math.round(n * 100) / 100;
const thisMonth = () => isoDate(new Date()).slice(0, 7);
const mName = (m, o = { month: 'long', year: 'numeric' }) => new Date(m + '-01T00:00').toLocaleDateString('en-GB', o);
const dName = d => new Date(d + 'T00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
const PAGES = { home: 'Home', income: 'Income', budget: 'Budget', expenses: 'Expenses', year: 'Year' };

let store = new Store(LS.getItem('hisaab:active'));
// Settings is a page with options; each option opens a page of its own, such as #settings/sources.
const OPTIONS = { sources: ['Income sources', 'income', 'setsources'], categories: ['Expense categories', 'expenses', 'setcats'], funds: ['Budget lines and funds', 'budget', 'setfunds'], remind: ['Income reminder', 'bell', 'remind'], theme: ['Appearance', 'moon', 'theme'], backup: ['Backup', 'report', 'backup'] };
let month = thisMonth(), page, part, last = 'home', filter = '', span = 'month'; // span: how far "By source" on the Income page looks
function route(h) { const [p, v] = h.split('/'); page = PAGES[p] || p === 'settings' ? p : 'home'; part = page === 'settings' && Object.hasOwn(OPTIONS, v || '') ? v : ''; if (page !== 'settings') last = page; }
route(location.hash.slice(1));
let status = '', statusErr = '', busy = false, again = false, timer, toastT;

/* ---------- sign-in: full-page redirect, so no popup can be blocked ---------- */
const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const here = location.origin + location.pathname.replace(/index\.html$/, '');
const token = () => { const t = JSON.parse(LS.getItem('hisaab:token') || 'null'); return t && t.exp > Date.now() + 60e3 ? t : null; };
function signIn(mode) {
  if (!CONFIG.clientId) return toast('Google sign-in is not set up yet. Follow SETUP.md first.');
  const state = crypto.randomUUID();
  sessionStorage.setItem('hisaab:auth', JSON.stringify({ state, mode }));
  const q = new URLSearchParams({ client_id: CONFIG.clientId, redirect_uri: here, response_type: 'token', scope: SCOPE, state });
  if (mode === 'choose') q.set('prompt', 'select_account'); else q.set('login_hint', store.email);
  if (mode === 'silent') q.set('prompt', 'none');
  location.href = (CONFIG.authUrl || 'https://accounts.google.com/o/oauth2/v2/auth') + '?' + q;
}
async function finishSignIn() {
  if (!/(^#|&)(access_token|error)=/.test(location.hash)) return;
  const q = new URLSearchParams(location.hash.slice(1)), saved = JSON.parse(sessionStorage.getItem('hisaab:auth') || 'null');
  sessionStorage.removeItem('hisaab:auth');
  history.replaceState(null, '', here);
  if (!saved || q.get('state') !== saved.state) return;
  if (!q.get('access_token')) { if (saved.mode !== 'silent') toast('Sign-in was cancelled.'); return; }
  if (!(q.get('scope') || '').split(' ').includes(SCOPE)) return toast('Google Drive permission was not allowed. Sign in again and tick it.');
  const t = { t: q.get('access_token'), exp: Date.now() + Number(q.get('expires_in') || 3600) * 1000 };
  try { t.email = (await new Google(t.t, CONFIG).me()).emailAddress; } catch (e) { return toast('Sign-in failed: ' + e.message); }
  LS.setItem('hisaab:token', JSON.stringify(t));
  LS.setItem('hisaab:active', t.email);
  store = new Store(t.email);
  const local = new Store('local');
  if (local.count && confirm(`Move the entries already on this device into ${t.email}?`)) { queueAll(store, local); local.clear(); }
}
function signOut() {
  if (store.pending && !confirm(`${store.pending} changes are not in Google Sheets yet. They stay on this device until you sign in to this account again. Sign out?`)) return;
  LS.removeItem('hisaab:token'); LS.removeItem('hisaab:active');
  store = new Store(); status = statusErr = '';
  closeDlg(); render();
}

/* ---------- sync ---------- */
const signedIn = () => store.email !== 'local';
const ready = () => signedIn() && token()?.email === store.email;
const typing = () => document.activeElement?.tagName === 'TEXTAREA' || !!document.activeElement?.closest('main input,main select');
function later() { clearTimeout(timer); timer = setTimeout(runSync, 700); }
async function runSync() {
  if (!ready() || !navigator.onLine) return paintStatus();
  if (busy) { again = true; return; }
  busy = true; paintStatus();
  const s = store;
  try {
    const g = new Google(token().t, CONFIG), { bad, moved } = await sync(s, g);
    if (moved) toast('Finance Hub now uses the sheet you chose on another device.');
    // The sheet's colours and report tabs. A failure here never stops or undoes the sync.
    try { await design(s, g); } catch (e) { console.warn('Sheet design was not updated:', e.message); }
    status = ''; statusErr = bad ? `${bad} row${bad > 1 ? 's' : ''} in your Google Sheet could not be read (check the date and amount). They were left untouched.` : '';
  } catch (e) {
    if (e.status === 401) LS.removeItem('hisaab:token');
    const quiet = e.status === 0 || e.status === 401;
    status = quiet ? '' : e.status === 404 ? 'missing' : 'error';
    statusErr = quiet ? '' : e.status === 404 ? 'Your Google Sheet was not found. It may have been deleted.' : e.message || String(e);
  }
  busy = false;
  if (s === store) { store.load(); typing() ? paintStatus() : render(); }
  if (again) { again = false; later(); }
}
// The whole app changes over to a new sheet, or back to an earlier one.
async function changeSheet(o) {
  if (!ready() || !navigator.onLine) return toast('Connect to Google first: press the status at the top, then try again.');
  while (busy) await new Promise(r => setTimeout(r, 200));
  busy = true; paintStatus(); toast('Preparing the sheet…');
  try { await switchSheet(store, new Google(token().t, CONFIG), { ...o, today: isoDate(new Date()) }); earlierOf = ''; filter = ''; month = thisMonth(); go('home'); toast(o.to ? 'You are back on the earlier sheet.' : 'A fresh start. Your old sheet is in your Google Drive.'); }
  catch (e) { toast('Nothing was changed. ' + (e.status === 0 ? 'The connection was lost.' : e.message)); }
  busy = false; runSync();
}
let earlierOf = '', oldSheets = null; // earlier sheets of the account they were looked up for
async function findEarlier() {
  if (!ready() || earlierOf === store.email) return;
  const who = earlierOf = store.email; oldSheets = null;
  try { const l = await new Google(token().t, CONFIG).earlier(); if (who === earlierOf) oldSheets = l; } catch { earlierOf = ''; return; }
  if (part === 'backup' && !typing()) render();
}
function statusText() {
  if (!signedIn()) return 'Only on this device';
  if (busy) return 'Syncing…';
  if (!navigator.onLine) return store.pending ? `Offline, ${store.pending} waiting` : 'Offline';
  if (!ready()) return 'Tap to reconnect';
  if (status) return 'Sync problem';
  if (store.pending) return `${store.pending} waiting`;
  return store.p.lastSync ? 'Saved to Sheets' : 'Connecting…';
}
function paintStatus() { const b = $('#status'); if (b) { b.textContent = statusText(); const bad = status || (signedIn() && !ready()) || !navigator.onLine; b.className = 'chip stat' + (bad ? ' amber' : signedIn() ? ' fine' : ''); b.innerHTML = `<i></i><span>${b.textContent}</span>`; } }
function change(ops) { store.apply(ops); render(); later(); }

/* ---------- pages ---------- */
const empty = t => `<p class="empty">${t}</p>`;
function entry(kind, r) {
  const group = r.source || r.category, fund = r.category && store.paidFrom(r), shown = fund && (r.special || fund !== store.spendFrom);
  const sub = [r.note && group, r.special && 'Special event', shown && 'from ' + fund].filter(Boolean).join(', ').replace(/^from/, 'From');
  return `<button class="row" data-do="edit" data-kind="${kind}" data-id="${esc(r.id)}"><span>${esc(r.note || group)}${sub ? `<small>${esc(sub)}</small>` : ''}</span><span class="amt ${kind === 'Income' ? 'in' : ''}">${fmt(r.amount)}</span></button>`;
}
const newest = a => [...a].sort((x, y) => y.date.localeCompare(x.date) || y.id.localeCompare(x.id));
function byDay(kind, rows) {
  let d = '', h = '';
  for (const r of newest(rows)) { if (r.date !== d) h += `<div class="day">${dName(d = r.date)}</div>`; h += entry(kind, r); }
  return h;
}
const PATHS = {
  home: 'M3 11l9-8 9 8M5.5 9.5V20h13V9.5M10 20v-6h4v6', income: 'M12 3v13M6.5 11l5.5 5.5 5.5-5.5M4 21h16', budget: 'M12 3a9 9 0 1 0 9 9h-9zM16 3.5A9 9 0 0 1 20.5 8H16z',
  expenses: 'M5 3h14v18l-3.5-2-3.5 2-3.5-2L5 21zM9 8h6M9 12h6', year: 'M4 21h16M6.5 17v-6M12 17V5M17.5 17v-9', down: 'M6 9.5l6 6 6-6', info: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 11v5.5M12 7.5v.01', report: 'M6 3h9l4 4v14H6zM14.5 3v4.5H19M9.5 12h6M9.5 16h6', download: 'M12 4v11M7.5 10.5 12 15l4.5-4.5M5 20h14', gear: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 4.5v5M9 14.5v5', plus: 'M12 5v14M5 12h14', check: 'M5 12.5l4.5 4.5L19 7.5', transfer: 'M4 8.5h14.5M15 5l3.5 3.5L15 12M20 15.5H5.5M9 12l-3.5 3.5L9 19', bell: 'M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 1.5h-15zM10 20.5h4', moon: 'M20 14.5A8.5 8.5 0 1 1 9.500 4a7 7 0 0 0 10.500 10.500z', edit: 'M4 20l1-4.500L16 4.500l3.500 3.500L8.500 19z', history: 'M3.5 12a8.5 8.5 0 1 0 2.6-6.1M3.5 4.5v4h4M12 7.5V12l3 2', cal: 'M4 6h16v14H4zM4 10.5h16M8 3.5V7M16 3.5V7', left: 'M14.5 5l-7 7 7 7', right: 'M9.5 5l7 7-7 7',
};
const icon = n => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${PATHS[n]}"/></svg>`;
const tip = k => `<button type="button" class="info" data-do="help" data-v="${k}" aria-label="About: ${esc(HELP(store.spendFrom)[k][0])}" title="What is this?">${icon('info')}</button>`;
const bar = (v, max) => `<div class="bar"><i class="${v > max ? 'x' : ''}" style="width:${max > 0 ? Math.min(100, v / max * 100) : v > 0 ? 100 : 0}%"></i></div>`;
const line = (label, amt, sub = '', cls = '') => `<div class="row"><span>${label}${sub ? `<small>${sub}</small>` : ''}</span><span class="amt ${cls}">${amt}</span></div>`;
const diff = M => !M.base && !M.moved ? '<span class="mute">–</span>' : Math.round(M.spent) === Math.round(M.budget) ? 'On budget' : M.spent > M.budget ? `<span class="over">+ ${fmt(M.spent - M.budget)}</span>` : `<span class="ok">- ${fmt(M.budget - M.spent)}</span>`;
// Each budget line keeps one colour everywhere, in the order the lines were first used.
function dot(name) {
  const names = [...new Set([...store.data.Budgets.map(r => r.category), ...store.plan(thisMonth()).rows.map(r => r.category)])], i = names.indexOf(name);
  return `var(--c${i >= 0 && i < 8 ? i + 1 : 0})`;
}
const mark = name => `<i class="dot" style="background:${dot(name)}"></i>`;
// Amounts by name as one-colour bars, largest first.
function ranked(sums, tone = '', sub = () => '') {
  const list = Object.entries(sums).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]), top = list[0]?.[1];
  return list.map(([k, v]) => `<div class="rank ${tone}"><span>${esc(k)}${sub(k) ? `<small>${sub(k)}</small>` : ''}</span><b>${fmt(v)}</b><div class="bar"><i style="width:${Math.max(1, v / top * 100)}%"></i></div></div>`).join('');
}
// What earlier months left in, or took out of, the everyday line. The month's own budget stays separate.
function earlier(M) {
  const b = store.before(M.m); if (Math.abs(b) < 1) return '';
  return `<p class="prev ${b < 0 ? 'over' : ''}">${b < 0 ? `Earlier months were overspent by <strong>${rs(-b)}</strong>` : `<strong>${rs(b)}</strong> is left over from earlier months`}, so ${esc(store.spendFrom)} holds <strong>${rs(b + M.left)}</strong> in all.</p>`;
}
function spendBar(M) {
  if (!M.base && !M.moved) return `<span class="mute">Spent so far${tip('left')}</span><b>${rs(M.spent)}</b><p class="mute">Add this month’s income and your spending limit appears here.</p>`;
  const [y, k] = M.m.split('-').map(Number), days = M.m === thisMonth() ? new Date(y, k, 0).getDate() - new Date().getDate() + 1 : 0;
  return `<span class="mute">${M.left < 0 ? 'Over your monthly budget by' : 'Left to spend this month'}${tip('left')}</span><b class="${M.left < 0 ? 'over' : ''}">${rs(Math.abs(M.left))}</b>${bar(M.spent, M.budget)}
<div class="ends"><span><strong>${fmt(M.spent)}</strong> spent</span><span><strong>${fmt(M.budget)}</strong> monthly budget</span></div>${Math.round(M.moved) ? `<p class="mute small">Includes ${fmt(Math.abs(M.moved))} moved ${M.moved > 0 ? 'in from' : 'out to'} other funds.</p>` : ''}${M.base ? '' : '<p class="mute small">No income added for this month yet.</p>'}${earlier(M)}${days && M.left > 0 ? `<p class="pace">That is about <strong>${rs(M.left / days)} a day</strong> for the ${days > 1 ? `${days} days` : 'day'} left.</p>` : ''}`;
}
// Every fund over all months, whatever month is on screen.
// A table that stays closed until asked for; the choice is remembered on this device.
const unfolded = k => LS.getItem('hisaab:open:' + k) === '1';
const fold = (k, title, key, total, html) => `<section><div class="head fold"><div><h2>${title}${tip(key)}</h2><p class="mute">Year total <strong>${fmt(total)}</strong></p></div><button class="chip" data-do="fold" data-v="${k}" aria-expanded="${unfolded(k)}" aria-label="${unfolded(k) ? 'Hide' : 'Show'} ${title}">${unfolded(k) ? 'Hide' : 'Show'}${icon('down')}</button></div>${unfolded(k) ? html : ''}</section>`;
function fundTiles(all = store.funds('9999-12'), start) {
  const names = new Set([...store.plan(thisMonth()).rows.map(r => r.category), ...Object.keys(all)]);
  return `<div class="funds">${[...names].map(k => {
    const f = all[k] || { added: 0, spent: 0, balance: 0 }, pair = (t, v) => `<div class="pair"><span>${t}</span><span>${fmt(v)}</span></div>`;
    return `<div><div class="fhead"><span>${mark(k)}${esc(k)}</span><button class="rep" data-do="report" data-v="${esc(k)}" aria-label="${esc(k)} report" title="See report">${icon('report')}</button></div><b class="${f.balance < -.5 ? 'over' : ''}">${fmt(f.balance)}</b>${start && Math.round(f.start || 0) ? pair('From before', f.start) : ''}${pair('Added', f.added)}${Math.round(f.in || 0) ? pair('Moved in', f.in) : ''}${Math.round(f.out || 0) ? pair('Moved out', f.out) : ''}${pair('Spent', f.spent)}</div>`;
  }).join('')}</div>`;
}
const steps = M => `<section class="steps"><h2>Start ${mName(M.m, { month: 'long' })} in three steps${tip('steps')}</h2><ol>
<li><div><strong>Add your income</strong><span>Your budget is worked out from it.</span></div><button class="btn" data-do="add" data-kind="Income">Add income</button></li>
<li><div><strong>Set money aside</strong><span>Move it to each bank or envelope, then mark it in Budget.</span></div></li>
<li><div><strong>Add expenses as you spend</strong><span>Home shows what is left.</span></div></li></ol></section>`;

const views = {
  home(M) {
    const moved = M.plan.rows.filter(r => r.done).length, n = M.plan.rows.length;
    const tile = (to, name, label, value, sub, cls = '') => `<div class="tilebox">${tip({ income: 'income', expenses: 'spending', budget: 'set' }[to])}<button class="tile" data-go="${to}">${icon(name)}<span>${label}</span><b class="${cls}">${value}</b><small>${sub}</small></button></div>`;
    const other = [M.special && `${fmt(M.special)} on special events`, M.fromFunds && `${fmt(M.fromFunds)} paid from funds`].filter(Boolean);
    const count = M.inc.length;
    return `${!M.base && !M.exp.length && !M.moved ? steps(M) : `<section class="hero">${spendBar(M)}</section>`}
<div class="tiles">${tile('income', 'income', 'Income', fmt(M.earned), count ? `${count} payment${count > 1 ? 's' : ''}` : 'Nothing added yet', 'in')}${tile('expenses', 'expenses', 'All spending', fmt(M.spent + M.special + M.fromFunds), other.length ? 'Includes ' + other.join(' and ') : 'This month')}${tile('budget', 'check', 'Set aside', `${moved} of ${n}`, moved === n ? 'All done' : `${n - moved} budget line${n - moved > 1 ? 's' : ''} to go`)}</div>
<section><h2>Fund balances${tip('funds')}</h2><p class="mute">What you have now, counting every month.</p>${fundTiles()}</section>
<div class="two"><section><div class="head"><h2>Recent expenses${tip('recent')}</h2><button class="chip" data-go="expenses">See all</button></div>${newest(M.exp).slice(0, 5).map(r => entry('Expenses', r)).join('') || empty('No expenses this month.')}</section>
<div>${M.exp.length ? `<section><h2>Spending by category${tip('bycat')}</h2>${ranked(by(M.exp, 'category'))}</section>` : ''}<section><h2>Remarks${tip('remarks')}</h2><textarea id="remark" aria-label="Remarks for this month" placeholder="Anything to remember about this month">${esc(M.remark)}</textarea></section></div></div>`;
  },
  income(M) {
    const year = M.m.slice(0, 4), rows = span === 'month' ? M.inc : store.data.Income.filter(r => span === 'all' || r.month.startsWith(year)), s = by(rows, 'source'), sum = rows.reduce((t, r) => t + r.amount, 0);
    const what = { month: mName(M.m), year, all: rows.length ? 'Since ' + mName(rows.reduce((a, r) => r.month < a ? r.month : a, rows[0].month)) : 'All time' }[span];
    const count = k => { const n = rows.filter(r => r.source === k).length; return `${n} payment${n === 1 ? '' : 's'}, ${Math.round(s[k] / sum * 100)}%`; };
    return `<section class="hero"><span class="mute">Income this month${tip('income')}</span><b class="in">${rs(M.earned)}</b><button class="btn" data-do="add" data-kind="Income">${icon('plus')}Add income</button></section>
<div class="two"><section><h2>Payments received${tip('payments')}</h2>${byDay('Income', M.inc) || empty('No income added for this month.')}</section>
<section><h2>By source${tip('sources')}</h2><div class="seg" role="group" aria-label="Period">${[['month', 'Month'], ['year', 'Year'], ['all', 'All time']].map(([v, t]) => `<button type="button" data-do="span" data-v="${v}" aria-pressed="${span === v}">${t}</button>`).join('')}</div>
${rows.length ? `<div class="spansum"><span class="mute">${what}</span><b class="in">${rs(sum)}</b></div>` : ''}${ranked(s, 'blue', count) || empty(span === 'month' ? 'No income in this month.' : span === 'year' ? `No income in ${year}.` : 'Your sources appear here once you add a payment.')}</section></div>`;
  },
  budget(M) {
    const rest = M.base * (100 - M.percent) / 100, moved = M.plan.rows.filter(r => r.done).length, n = M.plan.rows.length;
    const warn = M.percent === 100 ? '' : `<p class="warn">${rest > 0 || M.percent < 100 ? `${round2(100 - M.percent)}% (${rs(rest)}) is not allocated to anything yet.` : `Your lines add up to ${M.percent}%, which is ${rs(-rest)} more than you have.`}</p>`;
    return `<section class="hero"><span class="mute">${M.manual ? 'Amount to budget, set by you' : 'Amount to budget, from this month’s income'}${tip('amount')}</span><b>${rs(M.base)}</b>
<div class="split" role="img" aria-label="How the budget is split">${M.plan.rows.filter(r => r.percent > 0).map(r => `<i style="flex:${r.percent};background:${dot(r.category)}" title="${esc(r.category)}: ${r.percent}%, ${rs(r.amount)}"></i>`).join('')}</div>${warn}
<div class="chips"><button class="chip" data-do="plan">Edit the split</button><button class="chip" data-do="base">${M.manual ? 'Change amount' : 'Use a different amount'}</button>${M.manual ? `<button class="chip" data-do="base-auto">Use total income (${fmt(M.earned)})</button>` : ''}</div></section>
<section><div class="head"><div><h2>${moved} of ${n} set aside${tip('aside')}</h2><p class="mute">Move the money first, then press Set aside.</p></div><div class="chips">${M.base && moved < n ? '<button class="chip" data-do="allmoved">Mark all</button>' : ''}<button class="chip ic" data-do="transfer">${icon('transfer')}Transfer</button></div></div>
${M.plan.rows.map(r => `<div class="row plan"><span>${mark(r.category)}<span>${esc(r.category)}<small>${r.percent}%${r.account ? ' to ' + esc(r.account) : ''}</small>${r.moved && !r.done ? `<small class="amber">${fmt(r.amount - r.aside)} more to move</small>` : r.done && r.aside - r.amount >= 1 ? `<small>${fmt(r.aside)} set aside, ${fmt(r.aside - r.amount)} more than planned</small>` : ''}</span></span><span class="amt">${fmt(r.amount)}</span><button class="aside" aria-pressed="${r.done}" aria-label="${esc(r.category)}: set aside" data-do="moved" data-id="${esc(r.id)}" ${M.base || r.moved ? '' : 'disabled'}>${r.done ? icon('check') + 'Done' : r.moved ? '+ ' + fmt(r.amount - r.aside) : 'Set aside'}</button></div>`).join('')}
${M.base ? '' : '<p class="mute" style="margin-top:10px">Add income first, so there is money to set aside.</p>'}</section>
${M.transfers.length ? `<section><div class="head"><h2>Moved between funds${tip('moved')}</h2><button class="chip" data-do="transfers">All transfers</button></div>${newest(M.transfers).map(transferRow).join('')}</section>` : ''}`;
  },
  expenses(M) {
    const cats = [...new Set([...store.list('categories'), ...M.exp.map(r => r.category)])], events = M.exp.filter(r => r.special);
    if (filter && filter !== '*' && !cats.includes(filter)) filter = '';
    const bal = store.funds('9999-12'), rows = M.exp.filter(r => !filter || (filter === '*' ? r.special : r.category === filter));
    const ch = (v, t) => `<button class="chip" aria-pressed="${filter === v}" data-do="filter" data-v="${esc(v)}">${esc(t)}</button>`;
    return `<section class="hero">${spendBar(M)}<button class="btn" data-do="add" data-kind="Expenses">${icon('plus')}Add expense</button></section>
<div class="two"><section><h2>All expenses${tip('list')}</h2><div class="chips" style="margin:10px 0 14px">${ch('', 'All')}${cats.map(c => ch(c, c)).join('')}${ch('*', 'Special events')}</div>${byDay('Expenses', rows) || empty(filter ? 'Nothing here for this month.' : 'No expenses this month.')}</section>
<div><section><h2>From your monthly budget${tip('monthly')}</h2>${ranked(by(M.normal, 'category')) || empty('Nothing spent yet.')}${line('<b>Total</b>', fmt(M.spent))}</section>
${events.length ? `<section><h2>Special events${tip('special')}</h2>${Object.entries(by(events.map(r => ({ ...r, from: store.paidFrom(r) })), 'from')).map(([k, v]) => line(k ? `${mark(k)}From ${esc(k)}` : 'Not taken from any budget line', fmt(v))).join('')}</section>` : ''}
${M.fromFunds ? `<section><h2>Paid from funds${tip('fromfunds')}</h2>${Object.entries(by(M.funded.map(r => ({ ...r, from: store.paidFrom(r) })), 'from')).map(([k, v]) => line(mark(k) + esc(k), fmt(v), `${fmt(bal[k]?.balance)} left in this fund`)).join('')}</section>` : ''}</div></div>`;
  },
  year() {
    const y = month.slice(0, 4), Ms = Array.from({ length: 12 }, (_, i) => store.month(`${y}-${String(i + 1).padStart(2, '0')}`));
    const inYear = store.funds(y + '-12', y + '-01'), all = store.funds(y + '-12');
    const src = [...new Set([...store.list('sources'), ...Ms.flatMap(M => M.inc.map(r => r.source))])], cat = [...new Set([...store.list('categories').filter(c => store.fundOf(c) === store.spendFrom), ...Ms.flatMap(M => M.normal.map(r => r.category))])];
    const tot = f => Ms.reduce((t, M) => t + f(M), 0), c = n => `<td>${n ? fmt(n) : '<span class="mute">–</span>'}</td>`;
    const table = (heads, row, foot) => `<div class="scroll"><table><thead><tr><th>Month</th>${heads.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${Ms.map(M => `<tr><th scope="row"><button data-do="open" data-v="${M.m}">${mName(M.m, { month: 'long' })}</button></th>${row(M)}</tr>`).join('')}</tbody><tfoot><tr><th>Year total</th>${foot}</tr></tfoot></table></div>`;
    const budget = M => M.budget, yb = tot(budget), ys = tot(M => M.spent), out = M => M.spent + M.special + M.fromFunds, top = Math.max(1, ...Ms.map(M => Math.max(M.earned, out(M))));
    const funds = {};
    for (const [k, f] of Object.entries(all)) { const n = inYear[k] || { added: 0, spent: 0, balance: 0 }; funds[k] = { ...n, start: f.balance - n.balance, balance: f.balance }; }
    const col = (v, cls) => `<i class="${cls}" style="height:${v / top * 100}%"></i>`;
    return `<section><h2>Income and spending${tip('chart')}</h2><div class="sums"><div><span class="mute">Income</span><b>${fmt(tot(M => M.earned))}</b></div><div><span class="mute">All spending</span><b>${fmt(tot(out))}</b></div></div>
<div class="key"><span><i class="a"></i>Income</span><span><i class="b"></i>All spending</span><span class="mute">Select a month to open it</span></div>
<div class="cols">${Ms.map(M => { const full = mName(M.m, { month: 'long' }); return `<button data-do="open" data-v="${M.m}" aria-label="${full}: income ${fmt(M.earned)}, spending ${fmt(out(M))}"><span class="plot">${col(M.earned, 'a')}${col(out(M), 'b')}</span><span>${full.slice(0, 3)}</span><span class="tip"><strong>${full}</strong><br>Income ${fmt(M.earned)}<br>Spending ${fmt(out(M))}</span></button>`; }).join('')}</div></section>
<section><h2>Fund balances at the end of ${y}${tip('yearfunds')}</h2>${fundTiles(funds, true)}</section>
${fold('income', 'Income by month', 'incometable', tot(M => M.earned), table([...src, 'Total'], M => { const s = by(M.inc, 'source'); return src.map(n => c(s[n])).join('') + c(M.earned); }, src.map(n => c(tot(M => by(M.inc, 'source')[n] || 0))).join('') + c(tot(M => M.earned))))}
${fold('expenses', 'Expenses by month', 'expensetable', ys, table([...cat, 'Total', 'Budget', 'Difference', 'Special events', 'Paid from funds'], M => { const s = by(M.normal, 'category'); return cat.map(n => c(s[n])).join('') + c(M.spent) + c(budget(M)) + `<td>${diff(M)}</td>` + c(M.special) + c(M.fromFunds); }, cat.map(n => c(tot(M => by(M.normal, 'category')[n] || 0))).join('') + c(ys) + c(yb) + `<td>${diff({ base: yb, budget: yb, spent: ys })}</td>` + c(tot(M => M.special)) + c(tot(M => M.fromFunds))))}`;
  },
};

// Months from the first one with anything in it (at least a year back) to two months ahead; years likewise.
const firstMonth = m => ['Income', 'Expenses', 'Budgets', 'Transfers'].reduce((a, t) => store.data[t].reduce((b, r) => r.month < b ? r.month : b, a), m);
function monthRow() {
  const cur = thisMonth(), first = firstMonth(shiftMonth(cur, -11)), end = shiftMonth(cur, 2), l = [];
  for (let m = month < first ? month : first; m <= (month > end ? month : end); m = shiftMonth(m, 1)) l.push([m, mName(m, { month: 'long' }), m.slice(0, 4) === cur.slice(0, 4) ? '' : m.slice(0, 4)]);
  return strip.row('Month', l, month);
}
function yearRow() {
  const cur = +thisMonth().slice(0, 4), y = +month.slice(0, 4), l = [];
  for (let i = Math.min(+firstMonth(cur - 1 + '-01').slice(0, 4), y); i <= Math.max(cur, y); i++) l.push([i + month.slice(4), i, '']);
  return strip.row('Year', l, month);
}
strip.bind({ month: () => month, choose: m => { month = m; render(); }, pane: m => { const now = month; month = m; try { return views[page](store.month(m)); } finally { month = now; } } });
function render(top) {
  const was = motion.before({ page, key: part, month: page === 'year' ? month.slice(0, 4) : month });
  const yr = page === 'year', cur = yr ? month.slice(0, 4) === thisMonth().slice(0, 4) : month === thisMonth();
  const kind = page === 'income' ? 'Income' : 'Expenses';
  strip.keep();
  $('#app').innerHTML = `<nav aria-label="Pages"><div class="name">Finance Hub</div>${Object.entries(PAGES).map(([k, v]) => `<button data-go="${k}" ${k === page ? 'aria-current="page"' : ''}><span>${icon(k)}${v}</span></button>`).join('')}<button class="quick" data-do="add" data-kind="Expenses">${icon('plus')}Add expense</button></nav>
<main><header>${page === 'settings' ? `<div class="month plain"><button class="ib" data-do="back" aria-label="Back">${icon('left')}</button><h1>${part ? OPTIONS[part][0] + tip(OPTIONS[part][2]) : 'Settings'}</h1></div><button id="status" data-do="status"></button>` : `<div class="month plain"><h1>${PAGES[page]}</h1></div>${cur ? '' : `<button class="chip now" data-do="today">${yr ? 'This year' : 'This month'}</button>`}<button id="status" data-do="status"></button><button class="ib gear" data-do="export" aria-label="Download a report" title="Download a report">${icon('download')}</button><button class="ib gear" data-do="settings" aria-label="Settings" title="Settings">${icon('gear')}</button>`}</header>
${page === 'settings' ? '' : yr ? yearRow() : monthRow()}${signedIn() || page === 'settings' ? '' : '<div class="note"><span>Sign in with Google to save to your own Google Sheet and see it on your phone and PC.</span><button class="btn" data-do="signin">Sign in with Google</button></div>'}${statusErr ? `<div class="note"><span>${esc(statusErr)}</span>${status === 'missing' ? '<button class="btn" data-do="recreate">Create a new sheet</button>' : ''}</div>` : ''}
${page === 'settings' ? settingsPage() : strip.pane(views[page](store.month(month)))}</main>${page === 'home' ? `<button class="btn fab" data-do="add" data-kind="${kind}">${icon('plus')}Expense</button>` : ''}`;
  if (top) scrollTo(0, 0);
  paintStatus();
  strip.place();
  motion.after(was);
  if (part === 'backup') findEarlier();
}

/* ---------- dialogs ---------- */
function open(html, onSubmit, wide) {
  const d = $('#dlg'); d.className = wide ? 'wide' : '';
  d.innerHTML = `<form novalidate>${html}</form>`;
  d.querySelector('form').onsubmit = e => { e.preventDefault(); const err = onSubmit?.(new FormData(e.target, e.submitter)); if (err) d.querySelector('.err').textContent = err; else closeDlg(); };
  opened = written();
  if (d.open) return motion.swap(d);
  d.showModal(); d.scrollTop = 0; motion.grow(d);
}
// Leaving a window: at once when nothing was written in it, otherwise it asks first.
let opened = '', outside = false;
const written = () => { const f = $('#dlg form'); return f ? JSON.stringify([...new FormData(f)]) : ''; };
function leave() { if (opened !== null && written() !== opened) ask('Discard changes?', 'What you wrote here has not been saved.', 'Discard', closeDlg); else closeDlg(); }
function ask(title, words, yes, go, no = 'Keep editing') {
  let d = $('#ask');
  if (!d) { d = document.createElement('dialog'); d.id = 'ask'; document.body.append(d); d.addEventListener('cancel', e => { e.preventDefault(); d.close(); }); d.addEventListener('click', e => { if (e.target === d && off(d, e)) d.close(); }); }
  d.className = words.startsWith('<') ? 'long' : ''; d.innerHTML = `<h2>${title}</h2>${words.startsWith('<') ? words : `<p>${words}</p>`}<div><button type="button" class="btn alt" data-do="asked">${no}</button><button type="button" class="btn" data-do="asked" data-v="1">${yes}</button></div>`;
  d.go = go; if (!d.open) d.showModal();
}
// A press beside the window leaves it, unless it began inside or only closed the calendar or an info box.
const off = (d, e) => { const r = d.getBoundingClientRect(); return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom; };
document.addEventListener('pointerdown', e => { const d = $('#dlg'); outside = e.target === d && off(d, e) && !document.querySelector('#dlg :popover-open'); }, true);
$('#dlg').addEventListener('click', e => { if (outside && e.target === e.currentTarget && off(e.currentTarget, e)) leave(); });
function closeDlg() { const d = $('#dlg'); if (!d.open) return; const { left, top, width, height } = d.getBoundingClientRect(); d.close(); motion.shrink(d, { left, top, width, height }); }
$('#dlg').addEventListener('cancel', e => { if (e.target !== e.currentTarget) return; e.preventDefault(); leave(); });
const acts = (label, left = '') => `<p class="err" role="alert"></p><div class="acts">${left ? `<span class="left">${left}</span>` : ''}<button type="button" class="btn alt" data-do="close">Cancel</button><button class="btn">${label}</button></div>`;
function entryDialog(kind, r) {
  const inc = kind === 'Income', key = inc ? 'source' : 'category', list = store.list(inc ? 'sources' : 'categories');
  const last = LS.getItem('hisaab:last:' + key);
  const v = r || { date: month === thisMonth() ? isoDate(new Date()) : month + '-01', [key]: list.includes(last) ? last : list[0] };
  const opts = list.includes(v[key]) ? list : [v[key], ...list];
  const bal = store.funds('9999-12'), lines = inc ? [] : [...new Set([...fundNames(v.date.slice(0, 7)), ...opts.map(c => store.fundOf(c)), store.paidFrom(v)].filter(Boolean))];
  const froms = lines.map(x => [x, x === store.spendFrom ? `${x} (monthly budget)` : `${x} (${rs(bal[x]?.balance || 0)} left)`]), chosen = inc ? '' : store.paidFrom(v) || 'Yes', NONE = '<option value="Yes">No budget line, just record it</option>';
  open(`<h2>${r ? 'Edit' : 'Add'} ${inc ? 'income' : 'expense'}</h2>
<label class="big">Amount (PKR)<input name="amount" inputmode="decimal" autocomplete="off" placeholder="0" value="${r ? r.amount : ''}" autofocus></label><p id="sumup" class="mute" aria-live="polite"></p>
<fieldset><legend>${inc ? 'Where is it from?' : 'What is it for?'}</legend><div class="pills">${opts.map(o => `<label><input type="radio" name="${key}" value="${esc(o)}" ${o === v[key] ? 'checked' : ''}><span>${esc(o)}</span></label>`).join('')}</div></fieldset>
${inc ? '' : `<label>Take it from<select name="from">${v.special ? NONE : ''}${froms.map(([x, t]) => `<option value="${esc(x)}" ${x === chosen ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>`}
<fieldset><legend>Date</legend><div class="when"><button type="button" class="chip" data-do="when" data-v="0">Today</button><button type="button" class="chip" data-do="when" data-v="1">Yesterday</button>${dateField('date', v.date, 'Date')}</div></fieldset>
<label>Note (optional)<input name="note" maxlength="300" autocomplete="off" value="${esc(v.note)}"></label>
${inc ? '' : `<label class="check"><input type="checkbox" name="special" ${v.special ? 'checked' : ''}><span>Special event<small id="specinfo"></small></span></label>`}
${acts('Save', r ? `<button type="button" class="btn danger" data-do="delete" data-kind="${kind}" data-id="${esc(r.id)}">Delete</button>` : '')}`, f => {
    const amount = parseAmount(f.get('amount')), date = f.get('date');
    if (!(amount > 0)) return 'Enter an amount, for example 1500.';
    if (!/^\d{4}-\d\d-\d\d$/.test(date)) return 'Choose a date.';
    const row = { id: r?.id || uid(), date, month: date.slice(0, 7), [key]: f.get(key), amount, note: f.get('note').trim() };
    if (!inc) { const own = f.get('from'); row.special = f.get('special') ? own : ''; row.from = !row.special && own !== store.fundOf(row.category) ? own : ''; }
    LS.setItem('hisaab:last:' + key, row[key]);
    change([...store.planOps(row.month), ...(inc ? [...store.freeze(row.month), ...(r && r.month !== row.month ? store.freeze(r.month) : [])] : []), { op: 'put', table: kind, row }]);
    toast(row.month === month ? 'Saved' : `Saved in ${mName(row.month)}`);
  });
  const form = $('#dlg form'), total = () => { const n = parseAmount(form.amount.value); $('#sumup').textContent = n >= 1000 ? rs(n) : ''; };
  form.amount.oninput = total; total(); pressWhen();
  if (inc) return;
  // The fund follows the category until one is chosen by hand. A special event may also come from no line at all.
  let hand = !!(r && (r.special || r.from));
  const usual = () => { const own = store.fundOf(form.category.value); return form.special.checked && own === store.spendFrom ? 'Yes' : own; };
  const info = () => { $('#specinfo').textContent = !form.special.checked ? 'Such as Eid or a wedding.' : form.from.value === 'Yes' ? 'Only recorded. To use a fund, choose it in “Take it from”.' : `Taken from ${form.from.value}.`; };
  form.onchange = e => {
    if (e.target === form.from) hand = true;
    if (e.target === form.special) { if (form.special.checked) form.from.insertAdjacentHTML('afterbegin', NONE); else { if (form.from.value === 'Yes') hand = false; form.from.querySelector('[value=Yes]')?.remove(); } }
    if (!hand && (e.target === form.special || e.target.name === 'category')) form.from.value = usual();
    info();
  };
  info();
}
/* ---------- a small calendar for choosing a date ---------- */
const dShort = d => new Date(d + 'T12:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
const dLong = d => new Date(d + 'T12:00').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
// A button showing the date; the value itself travels in a hidden field of the same name.
const dateField = (name, v, label) => `<input type="hidden" name="${name}" value="${v}"><button type="button" class="datebtn" data-do="cal" data-v="${name}" aria-haspopup="dialog" aria-expanded="false" aria-label="${label}: ${dLong(v)}">${icon('cal')}<span>${dShort(v)}</span>${icon('down')}</button>`;
function setDate(name, d) {
  const f = $('#dlg form'), b = f?.querySelector(`[data-do=cal][data-v=${name}]`); if (!b) return;
  f.elements[name].value = d; b.querySelector('span').textContent = dShort(d); b.setAttribute('aria-label', b.getAttribute('aria-label').replace(/:.*/, ': ' + dLong(d)));
  pressWhen(); f.dispatchEvent(new Event('change', { bubbles: true }));
}
// "Today" and "Yesterday" look pressed when they are the chosen date.
function pressWhen() {
  const f = $('#dlg form'), v = f?.elements.date?.value;
  f?.querySelectorAll('[data-do=when]').forEach(c => { const t = new Date(); t.setDate(t.getDate() - c.dataset.v); c.setAttribute('aria-pressed', isoDate(t) === v); });
}
let cal = {}, calShut = 0;
// The month in the calendar: weeks start on Monday, the chosen day is filled, today has a ring, and a dot marks days with entries.
function calHtml() {
  const m = cal.m, today = isoDate(new Date()), chosen = $('#dlg form').elements[cal.name].value, first = new Date(+m.slice(0, 4), +m.slice(5, 7) - 1, 1), n = new Date(+m.slice(0, 4), +m.slice(5, 7), 0).getDate();
  const used = new Set([...store.data.Income, ...store.data.Expenses].filter(r => r.month === m).map(r => r.date)), days = Array((first.getDay() + 6) % 7).fill('');
  for (let i = 1; i <= n; i++) days.push(`${m}-${String(i).padStart(2, '0')}`);
  return `<div class="calhead"><button type="button" class="ib" data-do="calm" data-v="-1" aria-label="Previous month">${icon('left')}</button><b>${mName(m)}</b><button type="button" class="ib" data-do="calm" data-v="1" aria-label="Next month">${icon('right')}</button></div>
<div class="calgrid">${['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map(w => `<span class="wd">${w}</span>`).join('')}${days.map(d => !d ? '<span></span>' : `<button type="button" data-do="calday" data-v="${d}" class="${d === today ? 'today' : ''} ${d > today ? 'later' : ''}" aria-pressed="${d === chosen}" aria-label="${dLong(d)}${used.has(d) ? ', has entries' : ''}">${+d.slice(8)}${used.has(d) ? '<i></i>' : ''}</button>`).join('')}</div>
<div class="calfoot"><button type="button" class="chip" data-do="calday" data-v="${today}">Today</button></div>`;
}
// Opens below the date button, or above it when there is no room.
function placeCal() {
  const p = $('#calpop'), b = $(`#dlg [data-do=cal][data-v=${cal.name}]`); if (!p || !b) return;
  const r = b.getBoundingClientRect(), w = p.offsetWidth, h = p.offsetHeight, up = r.bottom + h + 10 > innerHeight && r.top > h + 10;
  p.style.left = Math.max(10, Math.min(r.left, innerWidth - w - 10)) + 'px';
  p.style.top = (up ? r.top - h - 6 : Math.max(10, Math.min(r.bottom + 6, innerHeight - h - 10))) + 'px';
}
function openCal(name, b) {
  if (Date.now() - calShut < 350 && cal.name === name) return; // the press that just closed it
  let p = $('#calpop');
  if (!p) {
    p = document.createElement('div'); p.id = 'calpop'; p.className = 'calpick'; p.popover = 'auto'; p.setAttribute('role', 'dialog'); p.setAttribute('aria-label', 'Choose a date');
    p.addEventListener('beforetoggle', e => { if (e.newState === 'closed') { calShut = Date.now(); $('#dlg [data-do=cal][aria-expanded=true]')?.setAttribute('aria-expanded', 'false'); } });
  }
  $('#dlg').append(p);
  cal = { name, m: $('#dlg form').elements[name].value.slice(0, 7) };
  p.innerHTML = calHtml(); p.showPopover(); b.setAttribute('aria-expanded', 'true'); placeCal();
  p.querySelector('.calgrid [aria-pressed=true]')?.focus();
}
/* ---------- moving money between funds ---------- */
const transferRow = t => `<button class="row" data-do="edit" data-kind="Transfers" data-id="${esc(t.id)}"><span>${mark(t.from)}${esc(t.from)} <span class="arrow" aria-label="to">→</span> ${mark(t.to)}${esc(t.to)}<small>${dName(t.date)}${t.note ? ' · ' + esc(t.note) : ''}</small></span><span class="amt">${fmt(t.amount)}</span></button>`;
// Every fund there is: this month's budget lines and any line that has money.
const fundNames = m => [...new Set([store.spendFrom, ...store.plan(m).rows.map(r => r.category), ...Object.keys(store.funds('9999-12'))])];
function transferDialog(r) {
  const bal = store.funds('9999-12'), left = k => bal[k]?.balance || 0, names = fundNames(month);
  if (r) for (const k of [r.from, r.to]) if (!names.includes(k)) names.push(k);
  const from = r?.from || names.filter(k => k !== store.spendFrom).sort((a, b) => left(b) - left(a))[0] || names[0], to = r?.to || (from === store.spendFrom ? names.find(k => k !== from) : store.spendFrom);
  const opts = v => names.map(k => `<option value="${esc(k)}" ${k === v ? 'selected' : ''}>${esc(k)} (${rs(left(k))})</option>`).join('');
  const day = r?.date || (month === thisMonth() ? isoDate(new Date()) : month + '-01');
  open(`<div class="dhead"><h2>${r ? 'Edit transfer' : 'Move money between funds'}${tip('transfer')}</h2><button type="button" class="ib" data-do="transfers" aria-label="Transfer history" title="Transfer history">${icon('history')}</button></div>
<div class="fromto"><label>From<select name="from">${opts(from)}</select></label><button type="button" class="ib swap" data-do="swapfunds" aria-label="Swap From and To" title="Swap">${icon('transfer')}</button><label>To<select name="to">${opts(to)}</select></label></div>
<label class="big">Amount (PKR)<input name="amount" inputmode="decimal" autocomplete="off" placeholder="0" value="${r ? r.amount : ''}" autofocus></label><p id="sumup" class="mute" aria-live="polite"></p>
<fieldset><legend>Date</legend><div class="when"><button type="button" class="chip" data-do="when" data-v="0">Today</button><button type="button" class="chip" data-do="when" data-v="1">Yesterday</button>${dateField('date', day, 'Date')}</div></fieldset>
<label>Note (optional)<input name="note" maxlength="300" autocomplete="off" placeholder="Why it was moved" value="${esc(r?.note)}"></label>
${acts(r ? 'Save' : 'Move money', r ? `<button type="button" class="btn danger" data-do="delete" data-kind="Transfers" data-id="${esc(r.id)}">Delete</button>` : '')}`, f => {
    const amount = parseAmount(f.get('amount')), date = f.get('date'), a = f.get('from'), b = f.get('to');
    if (a === b) return 'Choose two different funds.';
    if (!(amount > 0)) return 'Enter an amount, for example 5000.';
    if (!/^\d{4}-\d\d-\d\d$/.test(date)) return 'Choose a date.';
    const has = left(a) + (r && r.from === a ? r.amount : 0) - (r && r.to === a ? r.amount : 0);
    if (amount > Math.round(has) && !confirm(`${a} has only ${rs(has)}. Move ${rs(amount)} anyway? Its balance will go below zero.`)) return 'Nothing was moved.';
    change([{ op: 'put', table: 'Transfers', row: { id: r?.id || uid(), date, month: date.slice(0, 7), from: a, to: b, amount, note: f.get('note').trim() } }]);
    toast(r ? 'Transfer saved' : `Moved ${rs(amount)} from ${a} to ${b}`);
  });
  const form = $('#dlg form'), total = () => { const n = parseAmount(form.amount.value); $('#sumup').textContent = n >= 1000 ? rs(n) : ''; };
  form.amount.oninput = total; total(); pressWhen();
}
// All transfers, newest first, by month.
function transfersDialog() {
  const all = newest(store.data.Transfers), by = {};
  for (const t of all) (by[t.month] ||= []).push(t);
  open(`<div class="dhead"><h2>Transfer history${tip('transfers')}</h2><button type="button" class="chip ic" data-do="transfer">${icon('transfer')}New</button></div>
${all.length ? Object.entries(by).map(([m, l]) => `<div class="day hmonth">${mName(m)}<span>${fmt(l.reduce((t, x) => t + x.amount, 0))}</span></div>${l.map(transferRow).join('')}`).join('') : empty('No transfers yet. Use “Move money” to shift money from one fund to another.')}
<div class="acts"><button type="button" class="btn" data-do="close">Close</button></div>`, null, true);
}
function planTotal() {
  const t = round2([...document.querySelectorAll('[name=pct]')].reduce((a, i) => a + (Number(i.value) || 0), 0));
  $('#sum').innerHTML = `Total <b class="${t === 100 ? 'ok' : 'over'}">${t}%</b>${t === 100 ? '' : t < 100 ? `, ${round2(100 - t)}% left to allocate` : `, ${round2(t - 100)}% too much`}`;
}
function planDialog() {
  const M = store.month(month);
  const row = r => `<div class="prow"><input type="hidden" name="was" value="${esc(r.category)}"><input name="cat" aria-label="Category" placeholder="Category" value="${esc(r.category)}"><input name="pct" aria-label="Percent" inputmode="decimal" placeholder="%" value="${r.percent ?? ''}"><input class="acc" name="acc" aria-label="Where it is kept" placeholder="Bank or envelope" value="${esc(r.account)}"><button type="button" class="ib" data-do="rmline" aria-label="Remove line">×</button></div>`;
  open(`<h2>${mName(month)} plan</h2><p class="small mute" style="margin-bottom:8px">Changes apply to this month, and to later months that have no saved plan yet.</p><div id="lines">${M.plan.rows.map(row).join('')}</div>
<button type="button" class="chip" id="addline">Add a line</button><p id="sum" style="margin-top:12px"></p>${acts('Save plan')}`, f => {
    const acc = f.getAll('acc'), pct = f.getAll('pct');
    const rows = f.getAll('cat').map((c, i) => ({ category: c.trim(), percent: Number(pct[i] || 0), account: acc[i].trim() })).filter(r => r.category || r.percent);
    if (!rows.length) return 'Keep at least one line.';
    if (rows.some(r => !r.category || !(r.percent >= 0))) return 'Every line needs a name and a percentage.';
    if (new Set(rows.map(r => r.category.toLowerCase())).size < rows.length) return 'Two lines have the same name.';
    const known = fundNames(month).map(x => x.toLowerCase());
    f.getAll('was').forEach((was, i) => {
      const to = f.getAll('cat')[i].trim();
      if (!was || !to || was === to || rows.some(r => r.category === was) || (known.includes(to.toLowerCase()) && to.toLowerCase() !== was.toLowerCase())) return;
      if (confirm(`Is "${to}" the same fund as "${was}"?\n\nOK: rename it everywhere and keep its balance.\nCancel: "${to}" is a new fund that starts from zero.`)) store.apply(store.rename('funds', was, to));
    });
    const old = Object.fromEntries(store.month(month).plan.rows.map(r => [r.id, r]));
    const puts = rows.map(r => { const id = planId(month, r.category), o = old[id], moved = !o?.moved ? '' : Number.isNaN(parseAmount(o.moved)) && o.aside ? String(round2(o.aside)) : o.moved; delete old[id]; return { op: 'put', table: 'Budgets', row: { month, ...r, moved, id } }; });
    change([...Object.keys(old).map(id => ({ op: 'del', table: 'Budgets', row: { id } })), ...puts]);
    toast('Plan saved');
  }, true);
  planTotal(); $('#lines').oninput = planTotal;
  $('#addline').onclick = () => { $('#lines').insertAdjacentHTML('beforeend', row({ category: '' })); $('#lines .prow:last-child input').focus(); };
}
function reportDialog(name, year) {
  const all = store.ledger(name), now = +thisMonth().slice(0, 4), years = all.map(r => +r.month.slice(0, 4));
  const first = Math.min(now, ...years), last = Math.max(now, ...years), y = Math.min(last, Math.max(first, year));
  const rows = all.filter(r => +r.month.slice(0, 4) === y), start = all.filter(r => +r.month.slice(0, 4) < y).pop()?.balance || 0;
  const sum = k => rows.reduce((t, r) => t + r[k], 0), left = rows.at(-1)?.balance ?? start, cls = v => v < -.5 ? 'over' : '';
  const amt = (v, sign) => Math.round(v) ? `${sign}${fmt(v)}` : '<span class="mute">–</span>';
  const turn = (to, label, sign) => `<button type="button" class="ib" data-do="ryear" data-v="${esc(name)}" data-y="${to}" aria-label="${label}" ${to < first || to > last ? 'disabled' : ''}>${sign}</button>`;
  open(`<h2>${mark(name)}${esc(name)} report${tip('report')}</h2>
<div class="ryear">${turn(y - 1, 'Previous year', '‹')}<strong>${y}</strong>${turn(y + 1, 'Next year', '›')}</div>
<div class="rtotal"><h3>Full year ${y}</h3><div class="sums"><div><span class="mute">Added</span><b>${fmt(sum('added'))}</b></div><div><span class="mute">Spent</span><b>${fmt(sum('spent'))}</b></div>${Math.round(sum('in') - sum('out')) ? `<div><span class="mute">Moved</span><b>${sum('in') - sum('out') > 0 ? '+' : '-'} ${fmt(Math.abs(sum('in') - sum('out')))}</b></div>` : ''}<div><span class="mute">Left</span><b class="${cls(left)}">${fmt(left)}</b></div></div>${Math.round(start) ? `<p class="mute">Left includes ${fmt(start)} carried over from ${y - 1}.</p>` : ''}</div>
${rows.length ? `<div class="rhead rgrid"><span>Month</span><span>Added</span><span>Spent</span><span>Left</span></div>` : empty(`Nothing recorded in ${y}.`)}
${rows.map(r => `<div class="rmonth"><div class="rgrid"><strong>${mName(r.month, { month: 'long' })}</strong><span class="ok">${amt(r.added, '+ ')}</span><span>${amt(r.spent, '- ')}</span><strong class="${cls(r.balance)}">${fmt(r.balance)}</strong></div>${Math.round(r.waiting) ? `<p class="mute">${fmt(r.waiting)} budgeted, not set aside yet</p>` : ''}${store.data.Transfers.filter(t => t.month === r.month && (t.from === name || t.to === name)).sort((a, b) => a.date.localeCompare(b.date)).map(t => t.to === name
    ? `<p class="moved in">+ ${fmt(t.amount)} moved in from ${esc(t.from)}<small>${dName(t.date)}${t.note ? ' · ' + esc(t.note) : ''}</small></p>`
    : `<p class="moved out">- ${fmt(t.amount)} moved out to ${esc(t.to)}<small>${dName(t.date)}${t.note ? ' · ' + esc(t.note) : ''}</small></p>`).join('')}</div>`).join('')}
${Math.round(left) ? `<p class="carry">${left < 0 ? `The ${fmt(-left)} overspent` : `The ${fmt(left)} left`} ${y < now ? 'carried' : 'carries'} over into ${y + 1}.</p>` : ''}
<div class="acts"><button type="button" class="btn" data-do="close">Close</button></div>`, null, true);
}
// A PDF or Excel file for one month, one year or any dates.
function exportDialog() {
  const today = isoDate(new Date()), now = today.slice(0, 7), used = [...store.data.Income, ...store.data.Expenses, ...store.data.Budgets].map(r => r.month).filter(m => m <= now);
  const months = [...new Set([now, month <= now ? month : now, ...used])].sort().reverse(), years = [...new Set(months.map(m => m.slice(0, 4)))];
  const end = month === now ? today : month < now ? isoDate(new Date(+month.slice(0, 4), +month.slice(5, 7), 0)) : today, start = (month <= now ? month : now) + '-01';
  const radio = (v, t, s, on) => `<label><input type="radio" name="kind" value="${v}" ${on ? 'checked' : ''}><span>${t}<small>${s}</small></span></label>`;
  open(`<h2>Download a report${tip('export')}</h2>
<fieldset class="choice"><legend>Which period?</legend>${radio('month', 'One month', 'Budget plan, income, spending and funds.', page !== 'year')}${radio('year', 'One year', 'Month by month, with totals.', page === 'year')}${radio('custom', 'Choose dates', 'From any day to any day.')}</fieldset>
<div class="pick" data-for="month"><label>Month<select name="m">${months.map(m => `<option value="${m}" ${m === (month <= now ? month : now) ? 'selected' : ''}>${monthName(m)}</option>`).join('')}</select></label></div>
<div class="pick" data-for="year"><label>Year<select name="y">${years.map(y => `<option ${y === month.slice(0, 4) ? 'selected' : ''}>${y}</option>`).join('')}</select></label></div>
<div class="pick dates" data-for="custom"><div><span class="lab">From</span>${dateField('from', start, 'From')}</div><div><span class="lab">To</span>${dateField('to', end, 'To')}</div></div>
<label class="part">What to include<select name="part">${Object.entries(PARTS).map(([k, t]) => `<option value="${k}" ${k === (LS.getItem('hisaab:part') || 'all') ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
<p class="err" role="alert"></p><div class="acts"><button type="button" class="btn alt" data-do="close">Cancel</button><button class="btn alt" name="as" value="xlsx">Excel</button><button class="btn" name="as" value="pdf">PDF</button></div>`, f => {
    const kind = f.get('kind'), as = f.get('as') || 'pdf';
    let p;
    if (kind === 'month') p = period('month', f.get('m'));
    else if (kind === 'year') p = period('year', f.get('y'));
    else {
      const from = f.get('from'), to = f.get('to');
      if (!/^\d{4}-\d\d-\d\d$/.test(from) || !/^\d{4}-\d\d-\d\d$/.test(to)) return 'Choose both dates.';
      if (from > to) return 'The first date must come before the second.';
      p = period('custom', { from, to });
    }
    p.part = f.get('part') || 'all'; LS.setItem('hisaab:part', p.part);
    const name = `Finance Hub - ${p.part === 'all' ? '' : PARTS[p.part].replace(' only', '') + ' - '}${kind === 'custom' ? `${p.from} to ${p.to}` : p.title}.${as}`;
    const bytes = as === 'pdf' ? pdf(store, p) : xlsx(store, p);
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([bytes], { type: as === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
    a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    toast(`${as === 'pdf' ? 'PDF' : 'Excel file'} downloaded`);
  });
  const form = $('#dlg form'), show = () => form.querySelectorAll('.pick').forEach(d => { d.hidden = d.dataset.for !== form.kind.value; });
  form.addEventListener('change', show); show(); opened = null; // nothing to lose here
}
/* ---------- income reminder: only in the phone app and the PC software ---------- */
const PHONE = globalThis.Phone, DESKTOP = globalThis.Desktop;
const remindAt = () => LS.getItem('hisaab:remind') || '10:00';
const noIncome = () => !store.data.Income.some(r => r.month === thisMonth());
const canRemind = !!(PHONE?.notifyOk || DESKTOP);
function reminderSetting() {
  const at = remindAt(), hours = Array.from({ length: 18 }, (_, i) => i + 6), blocked = PHONE && at !== 'off' && !PHONE.notifyOk();
  return `<p class="mute">${PHONE ? 'A notification' : 'A Windows notification while Finance Hub is open'}, if no income is added for the month by the 1st, 5th, 10th and every 5 days after.</p><select id="remind" aria-label="Income reminder"><option value="off">Off</option>${hours.map(h => `<option value="${String(h).padStart(2, '0')}:00" ${+at.slice(0, 2) === h ? 'selected' : ''}>At ${h % 12 || 12}:00 ${h < 12 ? 'AM' : 'PM'}</option>`).join('')}</select>${blocked ? '<p class="small" style="margin-top:10px">Notifications are turned off for Finance Hub on this phone. <button type="button" class="chip" data-do="notify">Turn on</button></p>' : ''}`;
}
// The phone schedules its own notifications, also while the app is closed. The PC software checks here while it is open;
// a reminder whose day passed while it was closed is shown once when it opens.
function remind() {
  if (!noIncome()) return PHONE?.quiet?.();
  const due = DESKTOP && dueReminder(new Date(), remindAt());
  if (!due || LS.getItem('hisaab:reminded') === due) return;
  LS.setItem('hisaab:reminded', due);
  DESKTOP.remind(`No income added for ${mName(thisMonth(), { month: 'long' })} yet`, 'Click to add it, so your budget can be worked out.');
}
// Opened from the reminder. The sync has just run, so income added on another device is already here.
function fromReminder() {
  if (!sessionStorage.getItem('hisaab:add')) return;
  sessionStorage.removeItem('hisaab:add'); month = thisMonth(); go('income');
  if (noIncome()) entryDialog('Income'); else toast(`Income for ${mName(month, { month: 'long' })} is already added.`);
}
function settingsPage() {
  const account = signedIn()
    ? `<p style="overflow-wrap:anywhere">${esc(store.email)}</p><div class="chips">${store.p.sheetId ? `<a class="chip" style="color:inherit" target="_blank" rel="noopener" href="https://docs.google.com/spreadsheets/d/${esc(store.p.sheetId)}/edit">Open my Google Sheet</a>` : ''}<button type="button" class="chip" data-do="signin">Switch account</button><button type="button" class="chip" data-do="signout">Sign out</button></div><p class="small mute">Each account has its own sheet. Switching never mixes their entries.</p>`
    : '<p class="mute">Entries are only on this device. Sign in to save them to your own Google Sheet and see them on your phone and PC.</p><div class="chips"><button type="button" class="btn" data-do="signin">Sign in with Google</button></div>';
  if (!part) return `<section class="account"><h2>Google account${tip('account')}</h2>${account}</section>
<div class="options">${Object.entries(OPTIONS).filter(([k]) => k !== 'remind' || canRemind).map(([k, [name, i]]) => `<button type="button" class="option" data-go="settings/${k}">${icon(i)}<span>${name}</span></button>`).join('')}</div>`;
  const uses = (t, k, n, one, many) => { const c = store.data[t].filter(r => r[k] === n).length; return `${c} ${c === 1 ? one : many}`; };
  const tools = (k, n) => `<button type="button" class="ib" data-do="rename" data-k="${k}" data-v="${esc(n)}" aria-label="Rename ${esc(n)}" title="Rename">${icon('edit')}</button>${k === 'funds' ? '' : `<button type="button" class="ib" data-do="unlist" data-k="${k}" data-v="${esc(n)}" aria-label="Remove ${esc(n)}" title="Remove">×</button>`}`;
  const names = fundNames(thisMonth());
  const pick = (c, attr) => { const v = c ? store.fundOf(c) : store.spendFrom; return `<select ${attr}>${[...new Set([...names, v])].map(n => `<option value="${esc(n)}" ${n === v ? 'selected' : ''}>${esc(n)}${n === store.spendFrom ? ' (monthly budget)' : ''}</option>`).join('')}</select>`; };
  const body = {
    sources: () => `<p class="mute">Where your income comes from. You choose one when you add income.</p>${store.list('sources').map(n => `<div class="srow"><span>${esc(n)}<small>${uses('Income', 'source', n, 'payment', 'payments')}</small></span>${tools('sources', n)}</div>`).join('')}
<div class="add"><input id="new-sources" aria-label="New source" placeholder="New source" maxlength="40"><button type="button" class="btn alt" data-do="enlist" data-k="sources">Add</button></div>`,
    categories: () => `<p class="mute">Choose which budget line each category is paid from. Any line other than the monthly budget uses the balance you have built up in it.</p>${store.list('categories').map(c => `<div class="srow cat"><span>${esc(c)}<small>${uses('Expenses', 'category', c, 'expense', 'expenses')}</small></span>${tools('categories', c)}${pick(c, `data-from="${esc(c)}" aria-label="${esc(c)} is paid from"`)}</div>`).join('')}
<div class="crow new"><input id="new-categories" aria-label="New category" placeholder="New category" maxlength="40">${pick('', 'id="new-from" aria-label="New category is paid from"')}<button type="button" class="btn alt" data-do="enlist" data-k="categories">Add</button></div>`,
    funds: () => { const all = store.funds('9999-12'); return `<p class="mute">Renaming keeps the balance and changes the name in every month. To add or remove a line, use “Edit the split” in <button type="button" class="link" data-go="budget">Budget</button>.</p>${names.map(n => `<div class="srow"><span>${mark(n)}<span>${esc(n)}<small>${rs(all[n]?.balance || 0)}${n === store.spendFrom ? ', monthly budget' : ''}</small></span></span>${tools('funds', n)}</div>`).join('')}
<h2 class="sub">Monthly budget line${tip('main')}</h2><p class="mute">Everyday expenses are counted against this line each month.</p><select id="spendFrom" aria-label="Monthly budget line">${names.map(n => `<option ${n === store.spendFrom ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>`; },
    remind: reminderSetting,
    theme: () => `<p class="mute">“Same as device” follows your phone or computer.</p><div class="chips">${[['', 'Same as device'], ['light', 'Light'], ['dark', 'Dark']].map(([v, t]) => `<button type="button" class="chip" aria-pressed="${(LS.getItem('hisaab:theme') || '') === v}" data-do="theme" data-v="${v}">${t}</button>`).join('')}</div>`,
    backup: () => '<p class="mute">A file with everything you have recorded.</p><div class="chips"><button type="button" class="chip" data-do="backup">Download a copy</button><button type="button" class="chip" data-do="pickfile">Restore from a file</button></div>' + (!signedIn() ? '' : `<h2 class="sub">Start with a new sheet${tip('fresh')}</h2><p class="mute">For a new beginning: Finance Hub becomes empty and writes to a new Google Sheet. The present sheet stays in your Google Drive.</p>
<label class="check"><input type="checkbox" id="keepnames" checked><span>Keep my names and budget split<small>Income sources, categories, budget lines and percentages. All amounts and balances start from zero.</small></span></label>
<button type="button" class="btn alt" data-do="fresh">Start with a new sheet</button>
${oldSheets?.length && earlierOf === store.email ? `<h2 class="sub">Earlier sheets</h2>${oldSheets.map(f => `<div class="srow old"><span>${esc(f.name)}</span><a class="chip" style="color:inherit" target="_blank" rel="noopener" href="https://docs.google.com/spreadsheets/d/${esc(f.id)}/edit">Open</a><button type="button" class="chip" data-do="usesheet" data-id="${esc(f.id)}">Use again</button></div>`).join('')}` : ''}`),
  };
  return `<section class="onepart">${part === 'remind' && !canRemind ? '<p class="mute">Reminders are in the phone app and the PC software.</p>' : body[part]()}</section>`;
}
// A new name for a source, a category or a fund, also in everything already recorded.
function renameDialog(kind, from) {
  const what = { sources: 'income source', categories: 'expense category', funds: 'budget line' }[kind];
  const taken = kind === 'funds' ? fundNames(thisMonth()).concat(store.data.Budgets.map(r => r.category)) : [...store.list(kind), ...store.data[kind === 'sources' ? 'Income' : 'Expenses'].map(r => r[kind === 'sources' ? 'source' : 'category'])];
  open(`<h2>Rename ${what}</h2><p class="mute">Entries from earlier months change too, so nothing is split in two.</p><label>New name<input name="n" maxlength="40" autocomplete="off" value="${esc(from)}" autofocus></label>${acts('Rename')}`, f => {
    const to = f.get('n').replace(/\|/g, ' ').replace(/\s+/g, ' ').trim();
    if (!to) return 'Enter a name.';
    if (to === from) return;
    if (taken.some(x => x !== from && x.toLowerCase() === to.toLowerCase())) return 'That name is already used. Choose another one.';
    if (kind === 'funds' && /^(yes|y|true|x)$/i.test(to)) return 'Choose another name.';
    const k = 'hisaab:last:' + (kind === 'sources' ? 'source' : 'category'); if (kind !== 'funds' && LS.getItem(k) === from) LS.setItem(k, to);
    if (filter === from) filter = to;
    change(store.rename(kind, from, to));
    toast(`Renamed to ${to}`);
  });
  $('#dlg [name=n]').select();
}
// A small box beside the "i". Pressing anywhere else, scrolling or Esc closes it.
let helpBox, helpShut = {};
function help(k, btn) {
  const open = helpBox?.isConnected && helpBox.matches(':popover-open');
  if (open) helpBox.hidePopover();
  if ((open && helpBox.from === btn) || (helpShut.from === btn && Date.now() - helpShut.at < 350)) return;
  helpBox?.remove();
  const [title, what, how] = HELP(store.spendFrom)[k], box = helpBox = document.createElement('div');
  box.className = 'help'; box.popover = 'auto'; box.from = btn;
  box.innerHTML = `<strong>${esc(title)}</strong><p>${esc(what)}</p><p>${esc(how)}</p>`;
  (btn.closest('dialog') || document.body).append(box);
  box.addEventListener('beforetoggle', e => { if (e.newState === 'closed') { helpShut = { from: btn, at: Date.now() }; btn.setAttribute('aria-expanded', 'false'); } });
  box.showPopover(); btn.setAttribute('aria-expanded', 'true');
  const r = btn.getBoundingClientRect(), w = box.offsetWidth, h = box.offsetHeight, mid = r.left + r.width / 2;
  const left = Math.max(10, Math.min(mid - 30, innerWidth - w - 10)), up = r.bottom + h + 12 > innerHeight && r.top > h + 12;
  box.style.left = left + 'px';
  box.style.top = (up ? r.top - h - 5 : Math.max(10, Math.min(r.bottom + 5, innerHeight - h - 10))) + 'px';
  box.style.setProperty('--at', mid - left + 'px');
  box.classList.toggle('up', up);
  addEventListener('scroll', e => { if (e.target !== box && box.isConnected) box.hidePopover(); }, { capture: true, once: true });
}
function saveCopy(name) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(store.data, null, 1)], { type: 'application/json' }));
  a.download = `${name}-${isoDate(new Date())}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
async function restoreDialog(f) {
  const b = readBackup(await f.text());
  if (!b) return toast('That is not a Finance Hub backup file.');
  const { Income: inc, Expenses: exp, Budgets: plans } = b.data, months = [...inc, ...exp, ...plans].map(r => r.month).sort(), n = (k, one, many) => `<li>${fmt(k)} ${k === 1 ? one : many}</li>`;
  if (!months.length && !b.data.Settings.length) return toast('That backup is empty.');
  const span = months.length ? months[0] === months.at(-1) ? mName(months[0]) : `${mName(months[0])} to ${mName(months.at(-1))}` : '';
  open(`<h2>Restore this backup?</h2><p class="mute" style="overflow-wrap:anywhere">${esc(f.name)}</p>
<div class="rtotal" style="margin-top:12px">${span ? `<h3>${span}</h3>` : ''}<ul>${n(inc.length, 'income payment', 'income payments')}${n(exp.length, 'expense', 'expenses')}${n(new Set(plans.map(r => r.month)).size, 'monthly budget', 'monthly budgets')}</ul>${b.bad ? `<p class="over">${b.bad} damaged row${b.bad > 1 ? 's' : ''} will be skipped.</p>` : ''}</div>
<fieldset class="choice"><legend>${signedIn() ? `It will go into ${esc(store.email)}` : 'It will go onto this device'}</legend>
<label><input type="radio" name="how" value="keep" checked><span>Bring back what is in the file<small>Entries added since the backup stay. Entries that are also in the file go back to how they were in it.</small></span></label>
<label><input type="radio" name="how" value="replace"><span>Replace everything<small>Entries that are not in the file are deleted. A copy of what you have now is downloaded first.</small></span></label></fieldset>${acts('Restore')}`, form => {
    const all = form.get('how') === 'replace';
    if (all && store.count) { if (!confirm('Delete everything that is not in this file?')) return 'Nothing was changed.'; saveCopy('finance-hub-before-restore'); }
    const k = restore(store, b.data, all); change([]);
    toast(k ? 'Backup restored' : 'Everything in this file is already here.');
  });
}
function pickFile() {
  const i = document.createElement('input'); i.type = 'file'; i.accept = '.json,application/json';
  i.onchange = () => i.files[0] && restoreDialog(i.files[0]); i.click();
}
function toast(text, undo) {
  const e = $('#toast'); e.textContent = text;
  const hide = () => e.matches(':popover-open') && e.hidePopover();
  if (undo) { const b = document.createElement('button'); b.textContent = 'Undo'; b.onclick = () => { undo(); hide(); }; e.append(b); }
  hide(); e.showPopover(); clearTimeout(toastT); toastT = setTimeout(hide, undo ? 7000 : 3500);
}

/* ---------- actions ---------- */
const theme = () => { document.documentElement.style.colorScheme = LS.getItem('hisaab:theme') || ''; };
const setAside = (r, moved) => ({ op: 'put', table: 'Budgets', row: { month: r.month, category: r.category, percent: r.percent, account: r.account, moved, id: r.id } });
const setFrom = (c, fund) => store.set('from:' + c, fund === store.spendFrom ? '' : fund);
const act = {
  add: d => entryDialog(d.kind),
  edit: d => { const r = store.data[d.kind].find(x => x.id === d.id); if (r) d.kind === 'Transfers' ? transferDialog(r) : entryDialog(d.kind, r); },
  transfer: () => transferDialog(), transfers: () => transfersDialog(),
  delete: d => {
    const row = store.data[d.kind].find(x => x.id === d.id), s = store;
    closeDlg(); if (!row) return;
    change([...(d.kind === 'Income' ? store.freeze(row.month) : []), { op: 'del', table: d.kind, row: { id: d.id } }]);
    toast('Deleted', () => { if (s === store) change([{ op: 'put', table: d.kind, row }]); });
  },
  moved: d => { const r = store.month(month).plan.rows.find(r => r.id === d.id); if (r) change([...store.planOps(month), setAside(r, r.done ? '' : String(round2(r.amount)))]); },
  allmoved: () => change([...store.planOps(month), ...store.month(month).plan.rows.filter(r => !r.done && r.amount).map(r => setAside(r, String(round2(r.amount))))]),
  report: d => reportDialog(d.v, +month.slice(0, 4)),
  ryear: d => reportDialog(d.v, +d.y),
  help: (d, b) => help(d.v, b),
  when: d => { const t = new Date(); t.setDate(t.getDate() - d.v); setDate('date', isoDate(t)); },
  cal: (d, b) => openCal(d.v, b),
  swapfunds: () => { const f = $('#dlg form'), a = f.from.value; f.from.value = f.to.value; f.to.value = a; },
  calm: d => { cal.m = shiftMonth(cal.m, +d.v); $('#calpop').innerHTML = calHtml(); placeCal(); $(`#calpop [data-do=calm][data-v="${d.v}"]`).focus(); },
  calday: d => { const name = cal.name; setDate(name, d.v); $('#calpop').hidePopover(); $(`#dlg [data-do=cal][data-v=${name}]`)?.focus(); },
  theme: d => { LS.setItem('hisaab:theme', d.v); theme(); render(); },
  back: () => go(part ? 'settings' : last), rename: d => renameDialog(d.k, d.v),
  fold: d => { LS.setItem('hisaab:open:' + d.v, unfolded(d.v) ? '' : '1'); render(); $(`[data-do=fold][data-v=${d.v}]`)?.focus(); },
  pickmonth: d => strip.toMonth(d.v),
  today: () => strip.toMonth(thisMonth()),
  open: d => { month = d.v; go('home'); },
  filter: d => { filter = d.v; render(); }, span: d => { span = d.v; render(); },
  plan: planDialog,
  rmline: (d, b) => { b.closest('.prow').remove(); planTotal(); },
  base: () => open(`<h2>Budget amount for ${mName(month)}</h2><label class="big">Amount (PKR)<input name="a" inputmode="decimal" autocomplete="off" value="${store.month(month).base || ''}" autofocus></label>${acts('Save')}`, f => {
    const a = parseAmount(f.get('a')); if (!(a > 0)) return 'Enter an amount.';
    store.apply(store.freeze(month)); store.set('income:' + month, a); change(store.planOps(month));
  }),
  'base-auto': () => { store.apply(store.freeze(month)); store.set('income:' + month, ''); change([]); },
  export: exportDialog, settings: () => go('settings'), close: () => leave(), asked: d => { const a = $('#ask'); a.close(); if (d.v) a.go(); }, signin: () => signIn('choose'), signout: signOut,
  status: () => !signedIn() ? signIn('choose') : !ready() ? signIn('hint') : runSync(),
  recreate: () => { store.load(); store.p.sheetId = ''; store.save(); queueAll(store); status = statusErr = ''; runSync(); },
  enlist: d => {
    const v = $('#new-' + d.k).value.replace(/\|/g, ' ').trim(), l = store.list(d.k);
    if (!v) return;
    if (!l.some(x => x.toLowerCase() === v.toLowerCase())) {
      store.set(d.k, [...l, v].join(' | '));
      if (d.k === 'categories') setFrom(v, $('#new-from').value);
      change([]); toast(`${v} added`);
    } else toast('That name is already there.');
    $('#new-' + d.k)?.focus();
  },
  unlist: d => { const l = store.list(d.k).filter(x => x !== d.v); if (!l.length) return toast('Keep at least one.'); const was = store.setting(d.k) || store.list(d.k).join(' | '), s = store; store.set(d.k, l.join(' | ')); change([]); toast(`${d.v} removed. Its old entries stay.`, () => { if (s === store) { store.set(d.k, was); change([]); } }); },
  fresh: () => {
    const keep = $('#keepnames').checked, n = ['Income', 'Expenses', 'Transfers'].reduce((t, k) => t + store.data[k].length, 0);
    ask('Are you sure?', `<p>Finance Hub will start with a new, empty sheet. This is what happens:</p><ul>
<li><b>The app becomes empty.</b> Your ${n} ${n === 1 ? 'entry' : 'entries'}, budgets and remarks no longer show here.</li>
<li><b>All fund balances start from zero.</b></li>
<li>${keep ? 'Your income sources, categories and budget split <b>stay</b>.' : 'Your income sources, categories and budget split <b>go back to the standard ones</b>.'}</li>
<li><b>Nothing is deleted.</b> The old sheet stays in your Google Drive, and you can come back to it from this page.</li>
<li><b>Your other devices change too.</b> Update Finance Hub on your phone and PC first: an old version keeps writing to the old sheet.</li></ul>`, 'Yes, start new', () => changeSheet({ keep }), 'Cancel');
  },
  usesheet: d => ask('Use this sheet again?', 'The app will show what is in it, on all your devices. The present sheet stays in your Google Drive.', 'Use it', () => changeSheet({ to: d.id }), 'Cancel'),
  notify: () => { PHONE.askNotify(true); },
  backup: () => saveCopy('finance-hub'), pickfile: pickFile,
};
function go(p) { route(p); history.replaceState(null, '', '#' + p); render(true); }
document.addEventListener('click', e => { const b = e.target.closest('[data-do],[data-go]'); if (!b) return; b.dataset.go ? go(b.dataset.go) : act[b.dataset.do](b.dataset, b); });
document.addEventListener('change', e => {
  if (e.target.id === 'remark') { store.set('remark:' + month, e.target.value.trim()); later(); paintStatus(); toast('Remark saved'); }
  if (e.target.id === 'remind') { LS.setItem('hisaab:remind', e.target.value); if (PHONE && e.target.value !== 'off' && !PHONE.notifyOk()) PHONE.askNotify(false); toast(e.target.value === 'off' ? 'Reminder turned off' : 'Reminder saved'); }
  if (e.target.id === 'spendFrom') { store.set('spendFrom', e.target.value); change([]); toast('Saved'); }
  if (e.target.dataset.from) { setFrom(e.target.dataset.from, e.target.value); change([]); toast('Saved'); }
});
addEventListener('storage', e => { if (e.key?.startsWith('hisaab:p:')) { store.load(); if (!typing()) render(); } });
addEventListener('online', runSync); addEventListener('offline', paintStatus);

// Google's pass lasts an hour. Renew it without a tap when the app is opened; try once, then show "Tap to reconnect".
function renew() {
  if (!CONFIG.clientId || !signedIn() || ready() || !navigator.onLine || $('#dlg').open || typing()) return false;
  if (Date.now() - Number(sessionStorage.getItem('hisaab:tried') || 0) < 10 * 60e3) return false;
  sessionStorage.setItem('hisaab:tried', Date.now()); signIn('silent'); return true;
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && !renew()) runSync(); });
setInterval(() => { if (!document.hidden) runSync(); }, 60e3);

theme();
if (new URLSearchParams(location.search).get('add') === 'income') { sessionStorage.setItem('hisaab:add', '1'); history.replaceState(null, '', here + location.hash); }
await finishSignIn();
render();
if (!renew()) {
  await runSync(); fromReminder(); remind();
  if (PHONE?.notifyOk && signedIn() && remindAt() !== 'off' && !PHONE.notifyOk() && !LS.getItem('hisaab:asked')) { LS.setItem('hisaab:asked', '1'); PHONE.askNotify(false); }
}
setInterval(remind, 60e3);
if ('serviceWorker' in navigator && !CONFIG.mock) navigator.serviceWorker.register('sw.js');
