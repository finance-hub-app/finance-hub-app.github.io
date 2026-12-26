// The row of months (or years) under the heading, as in Expense Diary: press one, slide the row, or pull the page itself
// sideways. The page is drawn again on every change, so the row starts where it was and then slides to the chosen month.
import { calm } from './motion.js';
const $ = s => document.querySelector(s), EASE = 'cubic-bezier(.22, 1, .36, 1)';
let app = null; // { month(), choose(m), pane(m) }: which month is shown, show another one, and the page of a month as HTML
export const bind = o => { app = o; };
// items: [value, name, small text]
export const row = (label, items, now) => `<div class="mstrip" role="group" aria-label="${label}">${items.map(([v, n, small]) => `<button type="button" data-do="pickmonth" data-v="${v}" ${v === now ? 'aria-current="true"' : ''}>${n}${small ? `<small>${small}</small>` : ''}</button>`).join('')}<i class="mbar"></i></div>`;
export const pane = html => `<div class="mslide whole"><div class="mpane">${html}</div></div>`;

/* ---------- the row and its line ---------- */
let strip = null, grab = null, drag = null, dragEnd = 0;
const middle = (s, b) => b.offsetLeft + b.offsetWidth / 2 - s.clientWidth / 2, tabs = s => [...s.querySelectorAll('button')], chosen = s => s.querySelector('[aria-current]');
const lineTo = (s, l, w) => { const i = s.querySelector('.mbar'); i.style.left = l + 'px'; i.style.width = w + 'px'; };
// The line under a point between two months.
function lineAt(s, x) {
  const l = tabs(s), c = b => b.offsetLeft + b.offsetWidth / 2, i = Math.max(0, l.findLastIndex(b => c(b) <= x)), a = l[i], b = l[i + 1] || a, p = a === b ? 0 : Math.max(0, Math.min(1, (x - c(a)) / (c(b) - c(a))));
  lineTo(s, a.offsetLeft + (b.offsetLeft - a.offsetLeft) * p, a.offsetWidth + (b.offsetWidth - a.offsetWidth) * p);
}
// Moves the row and its line together. The timer finishes it even if the browser skips the frames.
function slideTo(s, b) {
  const mine = strip, x0 = s.scrollLeft, x1 = middle(s, b), bar = s.querySelector('.mbar'), l0 = parseFloat(bar.style.left), w0 = parseFloat(bar.style.width), t0 = performance.now();
  const live = () => s.isConnected && strip === mine && !mine.touched && !drag?.on, put = p => { s.scrollLeft = x0 + (x1 - x0) * p; lineTo(s, l0 + (b.offsetLeft - l0) * p, w0 + (b.offsetWidth - w0) * p); };
  let done = calm(); if (done) return put(1);
  const step = t => { if (done || !live()) return; const p = Math.min(1, Math.max(0, (t - t0) / 380)); put(1 - (1 - p) ** 4); if (p < 1) requestAnimationFrame(step); else done = true; };
  requestAnimationFrame(step); setTimeout(() => { if (!done && live()) { done = true; put(1); } }, 460);
}
// Before a redraw: where the row stands. After it: put the new row there.
export function keep() { const s = strip && $('.mstrip'); if (s) { const i = getComputedStyle(s.querySelector('.mbar')); strip.x = s.scrollLeft; strip.l = parseFloat(i.left); strip.w = parseFloat(i.width); } }
export function place() {
  const s = $('.mstrip'); if (!s) { strip = null; return; }
  const b = chosen(s), kind = s.getAttribute('aria-label'), was = strip?.kind === kind ? strip : null, stay = was?.at === b.dataset.v;
  strip = { kind, at: b.dataset.v, touched: stay && was.touched };
  if (was && (!stay || was.touched)) { s.scrollLeft = was.x; lineTo(s, was.l, was.w); if (!stay) slideTo(s, b); } else { lineTo(s, b.offsetLeft, b.offsetWidth); s.scrollLeft = middle(s, b); }
  s.onpointerdown = s.onwheel = () => { strip.touched = true; };
  let finger = false, rest; // it settles once the finger is off and the row has come to rest
  const soon = () => { clearTimeout(rest); rest = setTimeout(() => { if (!finger && !grab) settle(s); }, 140); };
  s.ontouchstart = () => { finger = true; }; s.ontouchend = s.ontouchcancel = () => { finger = false; soon(); };
  s.onscroll = () => { if (strip?.touched) { lineAt(s, s.scrollLeft + s.clientWidth / 2); soon(); } };
}
// The row was moved by hand: the month nearest to the middle is the one shown.
function settle(s) {
  if (!strip?.touched || !s.isConnected) return; strip.touched = false;
  const x = s.scrollLeft + s.clientWidth / 2, off = b => Math.abs(b.offsetLeft + b.offsetWidth / 2 - x), b = tabs(s).reduce((a, b) => off(b) < off(a) ? b : a);
  b.dataset.v === strip.at ? slideTo(s, b) : toMonth(b.dataset.v);
}
// The row keeps its month in the middle when the window changes its size.
addEventListener('resize', () => { const s = $('.mstrip'), b = s && chosen(s); if (b && !drag?.on) { lineTo(s, b.offsetLeft, b.offsetWidth); s.scrollLeft = middle(s, b); } });

/* ---------- the page of a month ---------- */
// A picture of a month beside the live one.
const asGhost = g => { g.className = 'ghost'; g.inert = true; g.style.transform = ''; g.querySelectorAll('[id]').forEach(x => x.removeAttribute('id')); return g; };
// Shows another month: the old one slides out while the new one slides in. dx is how far a finger has already moved it.
export function toMonth(m, dx = 0) {
  if (m === app.month()) return;
  const dir = m > app.month() ? 1 : -1, old = !calm() && $('.mpane'), from = old && $('.mslide').getBoundingClientRect().top, ghost = old && old.cloneNode(true);
  app.choose(m);
  const box = $('.mslide'); if (!box || !ghost) return;
  if (box.getBoundingClientRect().top < 62) scrollBy(0, box.getBoundingClientRect().top - 76); // a page read far down starts again at its top
  asGhost(ghost).style.top = from - box.getBoundingClientRect().top + 'px'; box.append(ghost);
  const w = box.offsetWidth + 14, how = { duration: 380, easing: EASE }, at = x => ({ transform: `translateX(${x}px)` });
  box.querySelector('.mpane').animate([at(dir * w + dx), at(0)], how); ghost.animate([at(dx), at(-dir * w)], { ...how, fill: 'forwards' }); setTimeout(() => ghost.remove(), 420);
}

/* ---------- pulling the page sideways, with a finger or the mouse ---------- */
function pageOf(m) { const t = document.createElement('template'); t.innerHTML = pane(app.pane(m)); return t.content.querySelector('.mpane'); }
function shift(d, dx) {
  const l = $('.mpane'), box = $('.mslide'), s = $('.mstrip'); if (!l || !s) return;
  const w = box.offsetWidth + 14, b = chosen(s), n = dx < 0 ? b.nextElementSibling : b.previousElementSibling, to = n?.dataset.v; dx = to ? Math.max(-w, Math.min(w, dx)) : dx / 4;
  if (d.to !== to) {
    d.side?.remove(); d.side = null; d.to = to;
    if (to) { const g = d.side = asGhost(pageOf(to)), top = box.getBoundingClientRect().top; d.top = top < 62 ? 76 - top : 0; g.style.top = d.top + 'px'; box.append(g); d.tall = d.top + g.offsetHeight; }
  }
  d.dx = dx; const p = Math.abs(dx) / w; l.style.transform = `translateX(${dx}px)`;
  if (d.side) d.side.style.transform = `translateX(${dx + (dx < 0 ? w : -w)}px)`;
  box.style.height = to && d.tall > d.high ? d.high + (d.tall - d.high) * p + 'px' : '';
  if (to) { const x = middle(s, b) + (middle(s, n) - middle(s, b)) * p; strip.touched = false; s.scrollLeft = x; lineAt(s, x + s.clientWidth / 2); }
}
document.addEventListener('pointerdown', e => {
  drag = grab = null; if (!$('.mstrip') || !e.isPrimary || e.button) return;
  const s = e.target.closest('.mstrip'); if (s) { if (e.pointerType === 'mouse') grab = { s, x: e.clientX, left: s.scrollLeft, on: false }; return; } // a finger slides the row by itself
  if (e.target.closest('.mslide') && !e.target.closest('input, textarea, select, .scroll')) drag = { x: e.clientX, y: e.clientY, at: Date.now(), on: false, dx: 0 };
});
document.addEventListener('pointermove', e => {
  if (grab) { const dx = e.clientX - grab.x; if (!grab.on && Math.abs(dx) < 6) return; grab.on = true; strip.touched = true; grab.s.scrollLeft = grab.left - dx; lineAt(grab.s, grab.s.scrollLeft + grab.s.clientWidth / 2); return; }
  if (!drag) return; const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  if (!drag.on) {
    if (!$('.mpane') || Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { drag = null; return; } if (Math.abs(dx) < 10) return;
    drag.on = true; drag.x += Math.sign(dx) * 10; document.querySelectorAll('.mslide > .ghost').forEach(x => x.remove()); $('.mpane').getAnimations().forEach(a => a.cancel()); drag.high = $('.mpane').offsetHeight;
  }
  shift(drag, e.clientX - drag.x);
});
function drop(go) {
  if (grab) { const g = grab; grab = null; if (g.on) { dragEnd = Date.now(); settle(g.s); } else if (strip) strip.touched = false; return; }
  const d = drag; drag = null; if (!d?.on) return; dragEnd = Date.now();
  const box = $('.mslide'); if (!box) return; const w = box.offsetWidth + 14, fast = Date.now() - d.at < 300 && Math.abs(d.dx) > 30;
  if (go && d.to && (fast || Math.abs(d.dx) > w / 2)) return toMonth(d.to, d.dx);
  let done = false; const t0 = performance.now(), from = d.dx;
  const end = () => { if (done) return; done = true; d.side?.remove(); if (drag?.on) return; const l = $('.mpane'), s = $('.mstrip'); if (l) { l.style.transform = ''; $('.mslide').style.height = ''; } if (s) { const b = chosen(s); s.scrollLeft = middle(s, b); lineTo(s, b.offsetLeft, b.offsetWidth); } };
  const back = t => { if (done) return; if (drag?.on || !d.side?.isConnected && d.to) return end(); const p = Math.min(1, (t - t0) / 260); if (p === 1 || calm()) return end(); shift(d, from * (d.to ? 1 : 4) * (1 - p) ** 3); requestAnimationFrame(back); };
  requestAnimationFrame(back); setTimeout(end, 330);
}
document.addEventListener('pointerup', () => drop(true)); document.addEventListener('pointercancel', () => drop(false));
document.addEventListener('click', e => { if (Date.now() - dragEnd < 80) { e.stopPropagation(); e.preventDefault(); } }, true); // a slide is not a press
