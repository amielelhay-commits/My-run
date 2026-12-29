'use strict';
const $ = id => document.getElementById(id);

/* ---------- storage ---------- */
const dbp = new Promise((ok, no) => {
  const r = indexedDB.open('runs-app', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('runs', { keyPath: 'id' });
  r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
});
async function tx(mode, fn) {
  const db = await dbp;
  return new Promise((ok, no) => {
    const t = db.transaction('runs', mode), req = fn(t.objectStore('runs'));
    t.oncomplete = () => ok(req.result); t.onerror = t.onabort = () => no(t.error);
  });
}
const put = r => tx('readwrite', s => s.put(r));
const del = id => tx('readwrite', s => s.delete(id));
const all = async () => (await tx('readonly', s => s.getAll())).filter(r => r.id !== 'current').sort((a, b) => b.date - a.date);
const get = id => tx('readonly', s => s.get(id));

/* ---------- math ---------- */
function meters(a, b) {
  const R = 6371000, p = Math.PI / 180;
  const h = Math.sin((b[0] - a[0]) * p / 2) ** 2 + Math.cos(a[0] * p) * Math.cos(b[0] * p) * Math.sin((b[1] - a[1]) * p / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
/* run = {id, date, note, segs:[{start, end|null, pts:[[lat,lon,time]]}]} */
function analyze(run, now = Date.now()) {
  const pts = []; let d = 0, moving = 0;
  run.segs.forEach((s, si) => {
    s.pts.forEach((p, i) => {
      if (i) d += meters(s.pts[i - 1], p);
      pts.push({ lat: p[0], lon: p[1], seg: si, d, t: moving + Math.max(0, p[2] - s.start) });
    });
    moving += (s.end ?? now) - s.start;
  });
  const last = run.segs[run.segs.length - 1];
  const total = last ? (last.end ?? now) - run.segs[0].start : 0;
  return { pts, d, moving, total };
}
/* speed (km/h) over a window of about ±50 m, never across a pause */
function series(a) {
  const P = a.pts, out = [];
  for (let i = 0, lo = 0, hi = 0; i < P.length; i++) {
    while (lo < i && (P[lo].seg !== P[i].seg || P[i].d - P[lo + 1].d >= 50)) lo++;
    if (hi < i) hi = i;
    while (hi + 1 < P.length && P[hi + 1].seg === P[i].seg && P[hi].d - P[i].d < 50) hi++;
    const dd = P[hi].d - P[lo].d, dt = (P[hi].t - P[lo].t) / 1000;
    if (dt > 0 && dd >= 20) out.push({ d: P[i].d, t: P[i].t, v: dd / dt * 3.6, seg: P[i].seg });
  }
  return out;
}
function tenMeters(a) {
  const out = [];
  [...new Set(a.pts.map(p => p.seg))].forEach(seg => {
    const q = a.pts.filter(p => p.seg === seg);
    let k = Math.ceil(q[0].d / 10) * 10, prev = null, i = 1;
    for (; k <= q[q.length - 1].d; k += 10) {
      while (q[i] && q[i].d < k) i++;
      if (!q[i]) break;
      const x = q[i - 1], y = q[i], t = x.t + (y.t - x.t) * (y.d > x.d ? (k - x.d) / (y.d - x.d) : 1);
      if (prev != null && t > prev) out.push({ d: k, t, v: 36000 / (t - prev), seg });
      prev = t;
    }
  });
  return out;
}
function at(P, d) { // interpolate time and position at distance d
  for (let i = 1; i < P.length; i++) if (P[i].d >= d) {
    const a = P[i - 1], b = P[i], f = b.d > a.d ? (d - a.d) / (b.d - a.d) : 1;
    return { t: a.t + (b.t - a.t) * f, lat: a.lat + (b.lat - a.lat) * f, lon: a.lon + (b.lon - a.lon) * f };
  }
  return null;
}
function splits(a) {
  const out = []; let prevT = 0;
  for (let k = 1; k * 1000 <= a.d; k++) {
    const x = at(a.pts, k * 1000);
    out.push({ km: k, len: 1000, time: x.t - prevT, cum: x.t }); prevT = x.t;
  }
  const rest = a.d - out.length * 1000;
  if (rest >= 50) out.push({ km: a.d / 1000, len: rest, time: a.moving - prevT, cum: a.moving, partial: true });
  return out;
}
/* longest stretch slower than 95% of average speed */
function slowStretch(s, avg) {
  let best = null, from = null;
  s.forEach((p, i) => {
    const slow = p.v < avg * 0.95;
    if (slow && !from) from = p;
    if (from && (!slow || i === s.length - 1)) {
      const len = p.d - from.d;
      if (len >= 200 && (!best || len > best.to.d - best.from.d)) best = { from, to: p, recovered: !slow };
      from = null;
    }
  });
  return best;
}

/* ---------- formatting ---------- */
function dur(ms) {
  const s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s % 60).padStart(2, '0');
}
const km = d => (d / 1000).toFixed(2);
const pace = (ms, d) => d >= 20 && ms > 0 ? dur(ms / (d / 1000)) : '–';
const speed = (ms, d) => d >= 20 && ms > 0 ? (d / (ms / 1000) * 3.6).toFixed(1) : '–';
const dateText = t => new Date(t).toLocaleString('he-IL', { weekday: 'short', day: 'numeric', month: 'numeric', year: '2-digit', hour: '2-digit', minute: '2-digit' });
function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
function stats(box, items) {
  box.replaceChildren(...items.map(([label, val, wide]) => {
    const d = el('div', 'stat' + (wide ? ' wide' : '')); d.append(el('span', '', label), el('b', '', val)); return d;
  }));
}

/* ---------- chart ---------- */
const chartFit = {};
function chart(box, a, liveView) {
  const s = tenMeters(a);
  const old = box.querySelector('.scroll');
  const keep = old && old.scrollLeft + old.clientWidth < old.scrollWidth - 20 ? old.scrollLeft : null;
  box.replaceChildren(el('h2', '', 'מהירות בכל 10 מטר'));
  if (s.length < 3) { box.append(el('p', 'mute', 'הגרף יופיע אחרי כמה עשרות מטרים.')); return; }
  const fit = !!chartFit[box.id];
  const bar = el('div', 'row');
  [['מפורט (גלילה)', false], ['כל הריצה במסך', true]].forEach(([text, v]) => {
    const b = el('button', v === fit ? 'primary small' : 'small', text);
    b.onclick = () => { chartFit[box.id] = v; chart(box, a, liveView); };
    bar.append(b);
  });
  const H = 240, T = 10, B = 40, L = 16, R = 24, AX = 30;
  const maxD = s[s.length - 1].d, avg = a.d / (a.moving / 1000) * 3.6;
  const room = Math.max(240, (box.clientWidth || 340) - 30 - AX);
  const W = fit ? room : Math.max(room, maxD / 10 * 4 + L + R);
  let lo = Math.min(...s.map(p => p.v)), hi = Math.max(...s.map(p => p.v));
  lo = Math.max(0, Math.floor(lo - 1)); hi = Math.ceil(hi + 1);
  const x = d => L + d / maxD * (W - L - R), y = v => T + (hi - v) / (hi - lo) * (H - T - B);
  const line = (x1, y1, x2, y2, c, dash) => `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="var(${c})" ${dash ? 'stroke-dasharray="4 4"' : ''}/>`;
  let axis = '', g = '';
  const vs = Math.max(1, Math.ceil((hi - lo) / 5));
  for (let v = lo; v <= hi; v += vs) { g += line(0, y(v), W, y(v), '--line'); axis += `<text x="${AX - 4}" y="${y(v) + 4}" text-anchor="end">${v}</text>`; }
  const ds = [100, 200, 500, 1000, 2000, 5000, 10000].find(n => n / maxD * (W - L - R) >= 55) || 20000;
  for (let d = 0; d <= maxD; d += ds) {
    const t = d ? at(a.pts, d)?.t : 0;
    g += line(x(d), H - B, x(d), H - B + 4, '--mute') + `<text x="${x(d)}" y="${H - 22}" text-anchor="middle">${d < 1000 ? d + ' m' : d / 1000 + ' km'}</text><text x="${x(d)}" y="${H - 8}" text-anchor="middle">${dur(t || 0)}</text>`;
  }
  g += line(0, y(avg), W, y(avg), '--mute', true);
  [...new Set(s.map(p => p.seg))].forEach((seg, i) => {
    const q = s.filter(p => p.seg === seg);
    g += `<polyline fill="none" stroke="var(--acc)" stroke-width="1.8" stroke-linejoin="round" points="${q.map(p => x(p.d).toFixed(1) + ',' + y(p.v).toFixed(1)).join(' ')}"/>`;
    if (i) g += line(x(q[0].d), T, x(q[0].d), H - B, '--pause', true) + `<text x="${x(q[0].d)}" y="${T + 10}" text-anchor="middle">⏸</text>`;
  });
  g += `<line class="cur" y1="${T}" y2="${H - B}" stroke="var(--fg)" opacity="0"/><circle class="dot" r="4" fill="var(--fg)" opacity="0"/>`;
  const wrap = el('div', 'plot');
  wrap.innerHTML = `<svg class="chart" width="${AX}" height="${H}">${axis}</svg><div class="scroll"><svg class="chart" width="${W}" height="${H}" role="img" aria-label="גרף מהירות (קמ״ש) בכל 10 מטר">${g}</svg></div>`;
  const scroll = wrap.lastChild, svg = scroll.firstChild, readout = el('div', 'readout', 'גע בגרף כדי לראות מרחק, זמן ומהירות');
  const show = e => {
    const d = (e.clientX - svg.getBoundingClientRect().left - L) / (W - L - R) * maxD;
    const p = s.reduce((m, q) => Math.abs(q.d - d) < Math.abs(m.d - d) ? q : m);
    readout.textContent = `${p.d - 10}–${p.d} מ' · זמן ${dur(p.t)} · ${p.v.toFixed(1)} קמ"ש · לק"מ ${dur(3600000 / p.v)}`;
    const c = svg.querySelector('.cur'), dot = svg.querySelector('.dot');
    c.setAttribute('x1', x(p.d)); c.setAttribute('x2', x(p.d)); c.setAttribute('opacity', .5);
    dot.setAttribute('cx', x(p.d)); dot.setAttribute('cy', y(p.v)); dot.setAttribute('opacity', 1);
  };
  svg.addEventListener('pointerdown', show); svg.addEventListener('pointermove', show);
  box.append(bar, wrap, readout, el('div', 'mute', `ציר אנכי: קמ"ש · קו מקווקו: ממוצע ${avg.toFixed(1)}`));
  if (liveView) scroll.scrollLeft = keep ?? scroll.scrollWidth;
  else {
    const slow = slowStretch(series(a), avg); // smoothed, so single noisy points don't decide
    box.append(el('p', '', !slow ? 'הקצב היה יציב: לא הייתה ירידה משמעותית לאורך 200 מטר ומעלה.'
      : `${slow.from.d < 150 ? 'התחלת לאט' : `המהירות ירדה אחרי ${km(slow.from.d)} ק"מ (${dur(slow.from.t)})`}${slow.recovered ? ` וחזרה לעלות אחרי ${km(slow.to.d)} ק"מ (${dur(slow.to.t)}).` : ' ולא חזרה עד הסוף.'}`));
  }
}

/* ---------- map ---------- */
const maps = {};
function drawMap(id, a, liveView, here) {
  const box = $(id);
  if (!window.L) { box.replaceChildren(el('p', '', 'המפה לא נטענה. בדוק חיבור לאינטרנט ופתח מחדש. נתוני הריצה נשמרים כרגיל.')); return; }
  let m = maps[id];
  if (!m) {
    box.replaceChildren();
    const map = L.map(box).setView([31.9, 35.2], 9);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap' }).addTo(map);
    m = maps[id] = { map, layer: L.layerGroup().addTo(map) };
  }
  m.map.invalidateSize(); m.layer.clearLayers();
  const pin = (p, text, cls) => L.marker([p.lat, p.lon], { icon: L.divIcon({ className: '', iconSize: [24, 24], html: `<div class="pin ${cls}">${text}</div>` }) }).addTo(m.layer);
  const P = a.pts;
  [...new Set(P.map(p => p.seg))].forEach((seg, i) => {
    const q = P.filter(p => p.seg === seg);
    L.polyline(q.map(p => [p.lat, p.lon]), { color: '#e8530e', weight: 5 }).addTo(m.layer);
    if (i) {
      const prev = P[P.indexOf(q[0]) - 1];
      L.polyline([[prev.lat, prev.lon], [q[0].lat, q[0].lon]], { color: '#8a5cf6', weight: 3, dashArray: '4 8' }).addTo(m.layer);
      pin(prev, '⏸', 'p').bindPopup(`עצירה אחרי ${km(prev.d)} ק"מ`);
    }
  });
  if (P.length) {
    pin(P[0], '▶', 's');
    for (let k = 1; k * 1000 <= a.d; k++) { const x = at(P, k * 1000); pin(x, k, '').bindPopup(`ק"מ ${k} · ${dur(x.t)}`); }
    if (!liveView) pin(P[P.length - 1], '■', 'e');
  }
  if (here) L.circleMarker(here, { radius: 7, color: '#fff', fillColor: '#1f6fe5', fillOpacity: 1 }).addTo(m.layer);
  if (liveView) { const c = here || (P.length && [P[P.length - 1].lat, P[P.length - 1].lon]); if (c) m.map.setView(c, 16); }
  else if (P.length) m.map.fitBounds(P.map(p => [p.lat, p.lon]), { padding: [24, 24], maxZoom: 17 });
}

/* ---------- live run ---------- */
let run = null, state = 'ready', watch = null, timer = null, wake = null, here = null, lastFix = 0, lastSave = 0, lastDraw = 0;

function watchGps() {
  if (watch != null) return;
  if (!navigator.geolocation) { $('gps').textContent = 'הדפדפן לא תומך במיקום.'; return; }
  watch = navigator.geolocation.watchPosition(onFix, err => {
    $('gps').textContent = err.code === 1
      ? 'אין הרשאת מיקום. באייפון: הגדרות ← פרטיות ואבטחה ← שירותי מיקום ← אתרי Safari ← "בעת שימוש", והפעל "מיקום מדויק".'
      : 'מחפש אות GPS… צא לשטח פתוח.';
  }, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
}
function stopGps() { if (watch != null) navigator.geolocation.clearWatch(watch); watch = null; here = null; }

function onFix(pos) {
  const { latitude: lat, longitude: lon, accuracy: acc } = pos.coords, now = Date.now();
  here = [lat, lon];
  $('gps').textContent = acc <= 30 ? `GPS מוכן (דיוק ${Math.round(acc)} מ')` : `אות GPS חלש (דיוק ${Math.round(acc)} מ'), ממתין לשיפור…`;
  if (state === 'running' && acc <= 30) {
    const seg = run.segs[run.segs.length - 1], prev = seg.pts[seg.pts.length - 1], p = [lat, lon, now];
    if (!prev) seg.pts.push(p);
    else {
      const d = meters(prev, p), dt = (now - prev[2]) / 1000;
      if (d >= 5 && d / Math.max(dt, 1) <= 12) {
        if (now - lastFix > 20000) liveNote(`היה נתק ב-GPS של ${dur(now - lastFix)}. המרחק בקטע הזה חושב בקו ישר.`);
        seg.pts.push(p);
      }
    }
    lastFix = now;
  }
  if (now - lastDraw > 3000) redraw();
}
function liveNote(t) { $('liveNote').hidden = !t; $('liveNote').textContent = t || ''; }

function tick() {
  const a = run ? analyze(run) : { pts: [], d: 0, moving: 0, total: 0 };
  // current pace: last 20 seconds of the active segment
  let cd = 0, ct = 0;
  const P = a.pts, end = P[P.length - 1];
  if (state === 'running' && end && Date.now() - lastFix < 10000) {
    let i = P.length - 1;
    while (i > 0 && P[i - 1].seg === end.seg && a.moving - P[i - 1].t <= 20000) i--;
    cd = end.d - P[i].d; ct = a.moving - P[i].t;
  }
  const now = ct > 5000 ? pace(ct, cd) : '–';
  stats($('liveStats'), [
    ['זמן ריצה', dur(a.moving), true], ['ק"מ', km(a.d), true],
    ['ממוצע לק"מ', pace(a.moving, a.d)], ['לק"מ במהירות הנוכחית', now]
  ]);
  $('lTime').textContent = dur(a.moving); $('lDist').textContent = km(a.d) + ' km';
  $('lPace').textContent = state === 'paused' ? 'בהשהיה' : `לק"מ: ממוצע ${pace(a.moving, a.d)} · עכשיו ${now}`;
  if (state === 'running' && Date.now() - lastSave > 5000) save();
}
function redraw() {
  if ($('live').hidden || document.hidden || !$('lock').hidden) return;
  lastDraw = Date.now();
  const a = run ? analyze(run) : { pts: [], d: 0, moving: 0 };
  drawMap('liveMap', a, true, here); chart($('liveChart'), a, true);
}
function save() {
  if (!run) return;
  lastSave = Date.now();
  put({ ...run, id: 'current', runId: run.id, hb: lastSave, state })
    .catch(() => liveNote('השמירה נכשלה. ייתכן שאין מקום פנוי בפלאפון.'));
}
function buttons() {
  $('start').hidden = state !== 'ready';
  $('pause').hidden = state !== 'running';
  $('resume').hidden = state !== 'paused';
  $('finish').hidden = $('discard').hidden = $('lockBtn').hidden = state === 'ready';
  $('liveTitle').textContent = state === 'paused' ? 'בהשהיה' : state === 'running' ? 'רץ עכשיו' : 'ריצה חדשה';
}
async function keepAwake() {
  if (state !== 'running' || document.hidden) return;
  try { wake = await navigator.wakeLock.request('screen'); }
  catch { liveNote('לא הצלחתי להשאיר את המסך דלוק. שנה זמנית: הגדרות ← תצוגה ובהירות ← נעילה אוטומטית ← אף פעם.'); }
}
function release() { wake?.release().catch(() => {}); wake = null; }

function begin() { // start or resume
  const now = Date.now();
  if (!run) run = { id: String(now), date: now, note: '', segs: [] };
  run.segs.push({ start: now, end: null, pts: [] });
  state = 'running'; lastFix = now; liveNote('');
  buttons(); watchGps(); keepAwake(); save(); tick();
}
function pauseRun() {
  run.segs[run.segs.length - 1].end = Date.now();
  state = 'paused'; release(); buttons(); save(); tick(); redraw();
}
function openLive() {
  show('live'); buttons(); watchGps(); tick(); redraw();
  clearInterval(timer); timer = setInterval(tick, 1000);
}
function closeLive() { clearInterval(timer); stopGps(); release(); liveNote(''); }

async function finish() {
  if (!confirm('לסיים ולשמור את הריצה?')) return;
  if (state === 'running') pauseRun();
  const done = { id: run.realId || run.id, date: run.date, note: run.note || '', segs: run.segs.filter(s => s.pts.length || s.end - s.start > 1000) };
  if (analyze(done).d < 20 && !confirm('כמעט לא נמדד מרחק. לשמור בכל זאת?')) return;
  try { await put(done); await del('current'); } catch { liveNote('השמירה נכשלה. הריצה עדיין כאן, נסה שוב.'); return; }
  run = null; state = 'ready'; closeLive(); openDetail(done.id);
}

/* ---------- screens ---------- */
function show(name) {
  for (const s of ['home', 'live', 'detail']) $(s).hidden = s !== name;
  scrollTo(0, 0);
}
async function home() {
  show('home');
  const runs = await all(), infos = runs.map(r => analyze(r));
  const d = infos.reduce((s, a) => s + a.d, 0), t = infos.reduce((s, a) => s + a.moving, 0);
  $('totals').textContent = runs.length ? `${runs.length} ריצות · ${km(d)} ק"מ · זמן ריצה כולל ${dur(t)}` : 'עדיין אין ריצות. לחץ "התחל ריצה" והן יופיעו כאן.';
  $('newRun').textContent = run ? 'חזרה לריצה הפתוחה' : 'התחל ריצה';
  $('list').replaceChildren(...runs.map((r, i) => {
    const a = infos[i], b = el('button', 'run-item'), top = el('strong');
    top.append(el('span', '', dateText(r.date)), el('span', '', km(a.d) + ' ק"מ'));
    b.append(top, el('div', 'mute', `זמן ${dur(a.moving)} · לק"מ ${pace(a.moving, a.d)} · ${speed(a.moving, a.d)} קמ"ש`));
    if (r.note) b.append(el('div', 'note', '📝 ' + r.note));
    b.onclick = () => openDetail(r.id);
    return b;
  }));
}
let viewing = null;
async function openDetail(id) {
  const r = viewing = await get(id); if (!r) return home();
  const a = analyze(r);
  show('detail');
  $('dTitle').textContent = dateText(r.date);
  stats($('dStats'), [
    ['זמן ריצה', dur(a.moving), true], ['ק"מ', km(a.d)], ['זמן לק"מ', pace(a.moving, a.d)],
    ['קמ"ש', speed(a.moving, a.d)], ['משך כולל (עם עצירות)', dur(a.total)]
  ]);
  $('note').value = r.note || ''; $('saved').textContent = '';
  drawMap('dMap', a, false); chart($('dChart'), a, false);
  const sp = splits(a), full = sp.filter(s => !s.partial).map(s => s.time);
  const tr = (cells, tag = 'td', cls = '') => { const row = el('tr', cls); row.append(...cells.map(c => el(tag, '', c))); return row; };
  $('splits').replaceChildren(tr(['ק"מ', 'זמן לק"מ', 'קמ"ש', 'זמן מצטבר'], 'th'), ...sp.map(s => tr(
    [s.partial ? s.km.toFixed(2) : s.km, pace(s.time, s.len), speed(s.time, s.len), dur(s.cum)], 'td',
    full.length > 1 && !s.partial ? (s.time === Math.min(...full) ? 'fast' : s.time === Math.max(...full) ? 'slow' : '') : '')));
}

/* ---------- export ---------- */
async function share(name, text, type) {
  const file = new File([text], name, { type });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = el('a'); a.href = URL.createObjectURL(file); a.download = name; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
const today = () => new Date().toISOString().slice(0, 10);
const validRun = r => r && typeof r.id === 'string' && r.id !== 'current' && Number.isFinite(r.date) && Array.isArray(r.segs) &&
  r.segs.every(s => Number.isFinite(s.start) && Number.isFinite(s.end) && Array.isArray(s.pts) && s.pts.every(p => Array.isArray(p) && p.slice(0, 3).every(Number.isFinite)));

$('backup').onclick = async () => share(`runs-backup-${today()}.json`, JSON.stringify({ runs: await all() }), 'application/json');
$('csv').onclick = async () => {
  const rows = (await all()).map(r => {
    const a = analyze(r);
    return [new Date(r.date).toLocaleDateString('en-GB'), km(a.d), dur(a.moving), pace(a.moving, a.d), speed(a.moving, a.d), dur(a.total),
      '"' + String(r.note || '').replace(/^[=+\-@]/, "'$&").replace(/"/g, '""') + '"'].join(',');
  });
  share(`runs-${today()}.csv`, '\ufeff' + ['תאריך,ק"מ,זמן ריצה,זמן לק"מ,קמ"ש,משך כולל,הערה'.replace(/([^,]*"[^,]*)/g, v => '"' + v.replace(/"/g, '""') + '"'), ...rows].join('\r\n'), 'text/csv');
};
$('restore').onclick = () => $('file').click();
$('file').onchange = async e => {
  const f = e.target.files[0]; if (!f) return;
  try {
    const list = JSON.parse(await f.text()).runs.filter(validRun);
    if (!list.length) throw 0;
    for (const r of list) await put(r);
    alert(`שוחזרו ${list.length} ריצות.`); home();
  } catch { alert('זה לא קובץ גיבוי תקין של האפליקציה.'); }
  e.target.value = '';
};
$('gpx').onclick = () => {
  const segs = viewing.segs.map(s => '<trkseg>' + s.pts.map(p => `<trkpt lat="${p[0]}" lon="${p[1]}"><time>${new Date(p[2]).toISOString()}</time></trkpt>`).join('') + '</trkseg>').join('');
  share(`run-${new Date(viewing.date).toISOString().slice(0, 10)}.gpx`, `<?xml version="1.0" encoding="UTF-8"?><gpx version="1.1" creator="my-runs" xmlns="http://www.topografix.com/GPX/1/1"><trk>${segs}</trk></gpx>`, 'application/gpx+xml');
};

/* ---------- events ---------- */
$('newRun').onclick = openLive;
$('start').onclick = begin;
$('resume').onclick = begin;
$('pause').onclick = pauseRun;
$('finish').onclick = finish;
$('back').onclick = () => { if (state === 'ready') closeLive(); home(); };
$('dBack').onclick = home;
$('discard').onclick = async () => {
  const saved = run.realId;
  if (!confirm(saved ? 'לבטל את ההמשך? הריצה השמורה תישאר כמו שהייתה.' : 'למחוק את הריצה הזו? אי אפשר לשחזר.')) return;
  await del('current'); run = null; state = 'ready'; closeLive(); home();
};
$('del').onclick = async () => { if (confirm('למחוק את הריצה? אי אפשר לשחזר.')) { await del(viewing.id); home(); } };
$('cont').onclick = () => {
  if (run) { alert('יש כבר ריצה פתוחה. סיים אותה קודם.'); return; }
  run = { ...structuredClone(viewing), realId: viewing.id }; state = 'paused'; save(); openLive();
};
let noteTimer;
$('note').oninput = () => {
  const r = viewing; r.note = $('note').value; $('saved').textContent = '';
  clearTimeout(noteTimer);
  noteTimer = setTimeout(async () => { if (await get(r.id)) { await put(r); $('saved').textContent = 'נשמר'; } }, 300);
};
$('lockBtn').onclick = () => { $('lock').hidden = false; tick(); };
let hold;
const cancelHold = () => { clearTimeout(hold); $('unlock').classList.remove('holding'); };
$('unlock').onpointerdown = () => { $('unlock').classList.add('holding'); hold = setTimeout(() => { cancelHold(); $('lock').hidden = true; redraw(); }, 1200); };
$('unlock').onpointerup = $('unlock').onpointercancel = $('unlock').onpointerleave = cancelHold;
$('unlock').oncontextmenu = e => e.preventDefault();

document.addEventListener('visibilitychange', () => {
  if (document.hidden) { if (run) save(); }
  else if (state === 'running') { keepAwake(); stopGps(); watchGps(); tick(); redraw(); }
});
addEventListener('pagehide', () => run && save());

/* ---------- boot ---------- */
(async () => {
  navigator.storage?.persist?.().catch(() => {});
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  const c = await get('current');
  if (c) { // app was closed in the middle of a run
    const { state: was, hb, runId, ...r } = c;
    run = { ...r, id: runId };
    const last = run.segs[run.segs.length - 1];
    if (last && last.end == null) last.end = hb;
    state = 'paused'; openLive();
    if (was === 'running') liveNote('האפליקציה נסגרה באמצע הריצה. שמרתי את מה שנמדד, לחץ "המשך" כדי להמשיך.');
  } else home();
})();
