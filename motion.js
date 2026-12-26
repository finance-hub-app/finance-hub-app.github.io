// Movement between one drawing of the page and the next, in the manner of Expense Diary. The app redraws everything on each
// change; here the old picture is remembered and the new one starts from it: what was pressed grows into its window or page,
// sums count, bars stretch, and rows move to their new places. Nothing here changes data, and it all stays off when the
// device asks for less movement.
const EASE = 'cubic-bezier(.22, 1, .36, 1)', $ = s => document.querySelector(s), all = (s, r = document) => [...r.querySelectorAll(s)];
const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches || document.hidden;
const NUMS = '.hero > b, .tile b, .funds > div > b, main .sums b, .ends strong', BARS = '.bar i, .cols .plot i';
const onScreen = r => r && r.width && r.bottom > 0 && r.top < innerHeight, near = r => r.bottom > -200 && r.top < innerHeight + 200;

/* ---------- what was pressed last ---------- */
let pressed = null;
const nameOf = b => JSON.stringify([b.dataset.go, b.dataset.do, b.dataset.id, b.dataset.v, b.dataset.kind]);
document.addEventListener('click', e => { const b = e.target.closest('#app [data-go], #app [data-do]'); if (b) pressed = { name: nameOf(b), rect: b.getBoundingClientRect(), fill: b.matches('.fab, .quick, .btn:not(.alt)'), at: performance.now() }; }, true);
const justNow = () => pressed && performance.now() - pressed.at < 700 && onScreen(pressed.rect) ? pressed : null;
const findAgain = p => p && all('#app [data-go], #app [data-do]').find(b => nameOf(b) === p.name && b.offsetWidth);
// A box (left, top, width; height H) drawn small inside the rectangle that was pressed: same width, cut to its height.
const mini = (r, box, H, top = 0) => { const k = r.width / box.width; return { transformOrigin: `0px ${top}px`, transform: `translate(${r.left - box.left}px, ${r.top - box.top - top}px) scale(${k})`, clipPath: `inset(${top}px 0px ${Math.max(0, H - top - r.height / k)}px 0px round ${10 / k}px)` }; };
const whole = (H, top = 0, view = innerHeight, round = 0) => ({ transformOrigin: `0px ${top}px`, transform: 'translate(0px, 0px) scale(1)', clipPath: `inset(${top}px 0px ${Math.max(0, H - top - view)}px 0px round ${round}px)` });

/* ---------- a window grows out of the button or row that opened it, and goes back into it ---------- */
let from = null;
const mine = d => d.getAnimations().filter(a => a.id === 'grow');
export function grow(d) {
  mine(d).forEach(a => a.cancel()); from = null; if (still()) return;
  from = justNow(); if (!from) return; // otherwise it simply rises, as written in the styles
  const box = { left: d.offsetLeft, top: d.offsetTop, width: d.offsetWidth }, H = d.offsetHeight;
  d.animate([{ ...mini(from.rect, box, H), opacity: 1 }, { ...whole(H, 0, H, 14), opacity: 1 }], { id: 'grow', duration: 460, easing: EASE });
  const veil = document.createElement('i'); veil.className = 'veil' + (from.fill ? ' fill' : ''); veil.style.height = d.scrollHeight + 'px'; d.append(veil);
  veil.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 300, easing: 'ease-out', fill: 'forwards' }); setTimeout(() => veil.remove(), 320);
}
export function shrink(d, box) {
  const p = from; from = null; mine(d).forEach(a => a.cancel()); if (still() || !box.width) return;
  const r = findAgain(p)?.getBoundingClientRect(), H = box.height; if (!onScreen(r)) return;
  const a = d.animate([{ ...whole(H, 0, H, 14), opacity: 1 }, { opacity: 1, offset: .45 }, { ...mini(r, box, H), opacity: 0 }], { id: 'grow', duration: 340, easing: 'cubic-bezier(.4, 0, .2, 1)', fill: 'forwards' });
  setTimeout(() => a.cancel(), 420); // by now the window is hidden; the next one starts clean
}
// Another window's content in the same frame.
export function swap(d) { if (!still()) d.firstElementChild?.animate([{ opacity: 0, transform: 'translateX(18px)' }, { opacity: 1, transform: 'none' }], { duration: 300, easing: EASE }); }

/* ---------- before and after a redraw ---------- */
const rect = x => x.getBoundingClientRect();
const read = b => { const m = /^(\D*)([\d,]+)(\D*)$/.exec(b.textContent.trim()); return m && !b.childElementCount ? { v: +m[2].replace(/,/g, ''), pre: m[1], post: m[3] } : null; };
const home = x => { const s = x.closest('section, .tilebox'); return s ? (s.querySelector('h2')?.firstChild?.textContent || s.querySelector('[data-go]')?.dataset.go || 's' + [...s.parentNode.children].indexOf(s)) : 'top'; };
// The same things in both drawings: by the section they are in and their place there.
const keyed = (list, own) => { const n = {}, m = new Map(); for (const x of list) { const k = home(x) + '|' + (own?.(x) ?? ''); n[k] = (n[k] || 0) + 1; m.set(k + '|' + n[k], x); } return m; };
const label = x => x.closest('.rank')?.firstElementChild?.firstChild?.textContent ?? x.closest('.funds > div')?.querySelector('[data-v]')?.dataset.v ?? x.closest('[data-v]')?.dataset.v ?? '';
const rowKey = x => x.dataset.id || x.textContent;
const size = i => i.style.height || i.style.width;
const blocks = main => all('section, .tilebox, .note', main);
export function before(view) {
  const main = $('#app main'); if (!main || still()) return { view, first: !main };
  const map = (m, f) => new Map([...m].map(([k, x]) => [k, f(x)]));
  return { view, main, box: rect(main), nums: map(keyed(all(NUMS, main), label), read), bars: map(keyed(all(BARS, main), label), size), blocks: map(keyed(blocks(main)), x => rect(x).top),
    rows: new Map(all('section .row[data-id], section .day', main).map(x => [rowKey(x), { el: x, r: rect(x), off: rect(x).top - rect(x.closest('section')).top }]).filter(([, x]) => near(x.r))),
    chips: map(keyed(all('main [aria-pressed]'), nameOf), x => x.getAttribute('aria-pressed')), nav: (n => n && rect(n))($('nav [aria-current]')) };
}
// view: { page, key, month }. key is the option that is open in Settings.
let last = null;
const counted = new Set(); // sums and bars run up once on each page after the app is opened
export function after(b) {
  const v = b.view, old = last, main = $('#app main'); last = v; if (still() || !main) return;
  const once = () => { const k = v.page + '/' + v.key; if (counted.has(k)) return; counted.add(k); run(main, null); };
  if (b.first) { enter(main); once(); $('.fab')?.animate([{ transform: 'scale(.3)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 520, delay: 180, easing: 'cubic-bezier(.34, 1.4, .64, 1)', fill: 'backwards' }); return; }
  if (v.page !== old?.page || v.key !== old?.key) {
    const n = $('nav [aria-current]'), r = n && rect(n);
    if (r && b.nav) n.animate([{ transform: `translate(${b.nav.left - r.left}px, ${b.nav.top - r.top}px)` }, { transform: 'none' }], { duration: 420, easing: EASE, pseudoElement: '::before' });
    if (v.key && !old?.key && justNow()) into(main, b); else if (old?.key && v.page === 'settings') back(main, b, old); else enter(main);
    return once();
  }
  if (v.month !== old.month) { run(main, b); return slide(main, v.month > old.month ? 1 : -1); }
  run(main, b); chips(b, main); rows(b, main); shift(b, main);
}
// The parts of a page rise one after another.
const parts = main => [...main.children].flatMap(x => x.matches('.two, .tiles, .options') ? [...x.children] : x);
function enter(main) {
  parts(main).forEach((x, i) => x.matches('header') ? x.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 240, easing: 'ease' })
    : x.animate([{ opacity: 0, transform: 'translateY(16px)' }, { opacity: 1, transform: 'none' }], { duration: 420, delay: Math.min(i, 7) * 34, easing: EASE, fill: 'backwards' }));
}
// Another month or year comes in from the side it lies on.
function slide(main, way) {
  main.querySelector('header h1')?.animate([{ opacity: 0, transform: `translateX(${way * 22}px)` }, { opacity: 1, transform: 'none' }], { duration: 340, easing: EASE });
  parts(main).filter(x => !x.matches('header, .note')).forEach((x, i) => x.animate([{ opacity: 0, transform: `translateX(${way * 30}px)` }, { opacity: 1, transform: 'none' }], { duration: 380, delay: Math.min(i, 5) * 26, easing: EASE, fill: 'backwards' }));
}
// The old page stays behind (or in front) as a picture of itself for as long as the movement lasts.
function ghostOf(b, front) {
  const g = b.main; g.inert = true; g.setAttribute('aria-hidden', 'true'); g.className = 'mainghost'; all('[id]', g).forEach(x => x.removeAttribute('id'));
  Object.assign(g.style, { left: b.box.left + 'px', top: b.box.top + 'px', width: b.box.width + 'px', zIndex: front ? 2 : 0 }); document.body.append(g); setTimeout(() => g.remove(), 480); return g;
}
function into(main, b) {
  const g = ghostOf(b, false), m = rect(main);
  main.classList.add('growing'); main.animate([mini(pressed.rect, m, main.offsetHeight), whole(main.offsetHeight, 0, innerHeight - m.top)], { duration: 480, easing: EASE });
  setTimeout(() => main.classList.remove('growing'), 480); g.animate([{ opacity: 1 }, { opacity: .25 }], { duration: 460, easing: 'ease', fill: 'forwards' });
}
function back(main, b, old) {
  const t = all('[data-go]', main).find(x => x.dataset.go === 'settings/' + old.key), r = t && rect(t), g = ghostOf(b, true);
  main.animate([{ opacity: .35 }, { opacity: 1 }], { duration: 360, easing: 'ease' });
  if (!onScreen(r)) return g.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 220, fill: 'forwards' });
  const top = Math.max(0, -b.box.top), H = g.offsetHeight;
  g.animate([{ ...whole(H, top), opacity: 1 }, { opacity: 1, offset: .5 }, { ...mini(r, b.box, H, top), opacity: 0 }], { duration: 420, easing: 'cubic-bezier(.4, 0, .2, 1)', fill: 'forwards' });
}
// Sums run from what they were to what they are, and bars stretch with them. A redraw in the middle goes on from where it was.
let turn = 0;
function run(main, b) {
  const old = b?.nums, list = [...keyed(all(NUMS, main), label)].map(([k, el]) => ({ el, to: read(el), a: old ? old.get(k) : { v: 0 }, text: el.textContent })).filter(x => x.to && x.a && x.a.v !== x.to.v && (!old || x.a.pre === x.to.pre));
  const grew = b?.bars;
  for (const [k, i] of keyed(all(BARS, main), label)) {
    const side = i.style.height ? 'height' : 'width', to = i.style[side], a = grew ? grew.get(k) : '0%';
    if (a !== undefined && a !== to) i.animate([{ [side]: a }, { [side]: to }], { duration: 700, easing: EASE });
  }
  if (!list.length) return;
  const me = ++turn, t0 = performance.now(), T = 640, end = () => { if (me === turn) list.forEach(x => { x.el.textContent = x.text; }); };
  const put = p => list.forEach(x => { x.el.textContent = x.to.pre + Math.round(x.a.v + (x.to.v - x.a.v) * p).toLocaleString('en-US') + x.to.post; });
  const step = t => { if (me !== turn) return; const p = Math.min(1, Math.max(0, (t - t0) / T)); if (p < 1) { put(1 - (1 - p) ** 4); requestAnimationFrame(step); } else end(); };
  put(0); requestAnimationFrame(step); setTimeout(end, T + 120);
}
// A button that was just chosen or let go; "Done" pops.
function chips(b, main) {
  for (const [k, x] of keyed(all('[aria-pressed]', main), nameOf)) {
    const o = b.chips.get(k), n = x.getAttribute('aria-pressed'); if (o === undefined || o === n) continue;
    x.animate(x.matches('.aside') && n === 'true' ? [{ transform: 'scale(.88)' }, { transform: 'scale(1.06)', offset: .5 }, { transform: 'none' }] : [{ opacity: .45 }, { opacity: 1 }], { duration: 320, easing: 'ease' });
  }
}
// Whole cards move when something above them came or went; new ones rise.
function shift(b, main) {
  for (const [k, x] of keyed(blocks(main))) {
    const o = b.blocks.get(k), t = rect(x).top;
    if (o === undefined) x.animate([{ opacity: 0, transform: 'translateY(16px)' }, { opacity: 1, transform: 'none' }], { duration: 400, easing: EASE });
    else if (Math.abs(o - t) > 1 && Math.abs(o - t) < innerHeight) x.animate([{ transform: `translateY(${o - t}px)` }, { transform: 'none' }], { duration: 420, easing: EASE });
  }
}
// Rows that stay move to their new place, new ones come up, gone ones fade where they stood.
function rows(b, main) {
  const seen = new Set(); let n = 0, g = 0;
  for (const x of all('section .row[data-id], section .day', main)) {
    const k = rowKey(x), o = b.rows.get(k), r = rect(x); seen.add(k); if (!near(r)) continue;
    if (o) { const dy = o.off - (r.top - rect(x.closest('section')).top); if (Math.abs(dy) > 1) x.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: 440, easing: EASE }); }
    else x.animate([{ opacity: 0, transform: 'translateY(14px) scale(.97)' }, { opacity: 1, transform: 'none' }], { duration: 360, delay: 60 + Math.min(n++, 8) * 24, easing: EASE, fill: 'backwards' });
  }
  for (const [k, o] of b.rows) if (!seen.has(k) && g++ < 14) {
    const e = o.el; e.inert = true; e.classList.add('rowghost'); Object.assign(e.style, { top: o.r.top + 'px', left: o.r.left + 'px', width: o.r.width + 'px' }); document.body.append(e);
    e.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.95)' }], { duration: 200, easing: 'ease-out', fill: 'forwards' }); setTimeout(() => e.remove(), 210);
  }
}

/* ---------- the heading stays at the top and gets a shade when the page is scrolled ---------- */
const bar = () => document.documentElement.classList.toggle('scrolled', scrollY > 14);
addEventListener('scroll', bar, { passive: true }); bar();
