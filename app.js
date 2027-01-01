import {
  CFG, EDIT, repKey, workoutBlocks, timeline, startIndex, total, exerciseIndex, blockLead, skipFrom, skipBlock, ending, logCsv, mmss, minutes,
  stepMin, workoutCols, withCustom, sameCols, workoutsCsv, focusDue,
} from './core.js';
import { DATA as RAW } from './data.js';

const $ = id => document.getElementById(id);
const APP_VERSION = 'v20';
const LS = 'tabata.v1';
let db;
try { db = JSON.parse(localStorage.getItem(LS)) || {}; } catch { db = {}; }
db.off = db.off || {};    // workout -> names of unticked blocks
db.reps = db.reps || {};  // workout -> { repKey(block, exercise): 0..3 } where the user changed the rep count
db.mins = db.mins || {};  // workout -> { repKey: minutes } where the user changed the minutes
db.custom = db.custom || {};  // workouts saved on the phone: name -> { ver: data version saved from, ex: { repKey: [reps, minutes] } }
// A newer data version that holds a saved workout under the same name has taken it in (from a CSV export):
// drop the phone copy if they match; if they differ, keep the phone's as "name (phone)" so nothing is lost.
for (const [name, c] of Object.entries(db.custom)) {
  if (!RAW.workouts.includes(name) || (RAW.version || 0) <= (c.ver || 0)) continue;
  delete db.custom[name];
  if (!sameCols(workoutCols(RAW, name), c.ex)) {
    let n = name + ' (phone)';
    for (let k = 2; RAW.workouts.includes(n) || db.custom[n]; k++) n = `${name} (phone ${k})`;
    db.custom[n] = c;
  }
}
let DATA;
const loadData = () => { DATA = withCustom(RAW, db.custom); };
loadData();
db.workout = DATA.workouts.includes(db.workout) ? db.workout : DATA.workouts[0];
db.cfg = db.cfg || {};
db.log = db.log || [];    // sessions: { start, end, workout, blocks, reps: [{ block, ex, rep, planned, worked, done, at }] }
// One-time repair: the 30 Dec 2026 Long-FW workout was split in two when the app lost it on the
// switch to Go/No-Go (before v17's resume). Join the 19:07 part onto the 18:28 one.
{
  const a = db.log.find(x => x.start === '2026-12-30 18:28:56' && x.workout === 'Long-FW');
  const b = db.log.find(x => x.start === '2026-12-30 19:07:09' && x.workout === 'Long-FW');
  if (a && b) {
    a.reps = a.reps.concat(b.reps); a.end = b.end || a.end;
    if (Array.isArray(a.blocks) && Array.isArray(b.blocks)) a.blocks = [...new Set(a.blocks.concat(b.blocks))];
    db.log = db.log.filter(x => x !== b);
    try { localStorage.setItem(LS, JSON.stringify(db)); } catch { /* storage full or blocked */ }
  }
}
const DEFAULTS = { ...CFG };
for (const [k] of EDIT) if (Number.isFinite(db.cfg[k])) CFG[k] = db.cfg[k];
const save = () => { try { localStorage.setItem(LS, JSON.stringify(db)); } catch { /* storage full or blocked */ } };
// ?speed=20 runs the clock 20x faster (for testing the flow).
const SPEED = +new URLSearchParams(location.search).get('speed') || 1;
const now = () => performance.now() * SPEED / 1000;
const pad = n => String(n).padStart(2, '0');
const stamp = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------- sound ----------
let ac = null;
function audio() {
  if (!ac) ac = new (window.AudioContext || window.webkitAudioContext)();
  if (ac.state === 'suspended') ac.resume();
  return ac;
}
function beep() {
  const a = audio(), t = a.currentTime, o = a.createOscillator(), g = a.createGain();
  o.frequency.value = 1000;
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.35, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.15);
  o.connect(g).connect(a.destination); o.start(t); o.stop(t + 0.2);
}
// Boxing-ring bell: inharmonic partials with a long decay. Start: one strike. End: three.
function strike(t) {
  const a = audio();
  for (const [k, amp] of [[1, 1], [2.76, 0.5], [5.4, 0.25], [8.93, 0.12]]) {
    const o = a.createOscillator(), g = a.createGain(), d = 2.4 / (1 + k * 0.5);
    o.frequency.value = 830 * k;
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.4 * amp, t + 0.004); g.gain.exponentialRampToValueAtTime(0.0001, t + d);
    o.connect(g).connect(a.destination); o.start(t); o.stop(t + d + 0.05);
  }
}
function bell(kind) {
  const t = audio().currentTime + 0.02;
  if (kind === 'end') for (let i = 0; i < 3; i++) strike(t + i * 0.3); else strike(t);
}
function speak(text) {
  if (!('speechSynthesis' in window) || !text) return;
  speechSynthesis.cancel();
  speechSynthesis.speak(new SpeechSynthesisUtterance(text));
}
const hush = () => { if ('speechSynthesis' in window) speechSynthesis.cancel(); };

// ---------- state ----------
// blocks: all of the workout's blocks; on: which are ticked; seg: the ticked ones as timed segments
// (core.js timeline); i: current segment. view: the screen showing; it follows the segment while
// running and stays where Up put it while paused.
const ST = { blocks: [], on: [], seg: [], i: 0, left: 0, endAt: 0, started: false, paused: true, view: 'home', lastBeep: null, sess: null, work: null, last: 0, focusSaid: false };
// Keep the screen on for the whole of a started workout, paused included. Android drops the lock
// whenever the app is hidden (and may drop it on its own): take it again on return and on every
// Start/Resume. If the phone refuses (e.g. Battery saver), say so on screen.
let wake = null, wakeNote = '';
async function lockScreen() {
  if (!ST.started || document.visibilityState !== 'visible' || (wake && !wake.released)) return;
  if (!('wakeLock' in navigator)) { wakeNote = 'Screen may sleep: this browser cannot keep it on'; return; }
  try {
    wake = await navigator.wakeLock.request('screen'); wakeNote = '';
    wake.addEventListener('release', () => { if (ST.started) setTimeout(lockScreen, 1000); });
  } catch { wake = null; wakeNote = 'Screen may sleep: turn off Battery saver'; }
  render();
}
function unlockScreen() { const w = wake; wake = null; if (w) w.release().catch(() => {}); }
// Hidden (another app, screen off, closed): pause and keep the place, so the workout can be resumed.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') { if (ST.started) { pause(); saveRun(); } }
  else if (ST.started) lockScreen();
});

const cur = () => ST.seg[ST.i];
const exOf = s => ST.blocks[s.bi].ex[s.ei];
const viewFor = s => (s.kind === 'block' ? 'blk' : s.kind === 'done' ? 'done' : 'ex');

function build() {
  const off = db.off[db.workout] || [];
  ST.blocks = workoutBlocks(DATA, db.workout, CFG, db.reps[db.workout], db.mins[db.workout]);
  ST.on = ST.blocks.map(b => !off.includes(b.name));
  ST.seg = timeline(ST.blocks, ST.on);
}
// After a tick or rep change: rebuild, keeping the place in the workout.
function rebuild() {
  const s = cur(), left = ST.left;
  build();
  if (!s) { ST.i = startIndex(ST.seg); return; }
  let j = ST.seg.findIndex(t => t.kind === s.kind && t.bi === s.bi && t.ei === s.ei && t.rep === s.rep);
  const same = j >= 0;
  // its block was unticked, or its rep was cut: go to the next exercise
  if (!same) j = ST.seg.findIndex(t => t.kind === 'lead' && (t.bi > s.bi || (t.bi === s.bi && t.ei > (s.ei ?? -1))));
  ST.i = j < 0 ? ST.seg.length - 1 : j;
  // same segment with new minutes: shift the time left by the change, at least 1 s
  ST.left = same ? Math.max(Math.min(1, left), left + ST.seg[j].dur - s.dur) : ST.seg[ST.i].dur;
  ST.endAt = now() + ST.left;
}

// 0 | 1 | 2 | 3 rep buttons for exercise ei of block bi (0 = leave it out); the workout's own count is outlined dashed.
const repLine = e => (e.reps ? `${e.reps} × ${mmss(e.min * 60)}` : 'left out') + (e.sheetReps ? ` (normally ${e.sheetReps} × ${mmss(e.sheetMin * 60)})` : '');
const repBtns = (bi, ei, e) => `<span class="ctrls"><span class="reps" role="group" aria-label="Reps for ${esc(e.name)}">`
  + [0, 1, 2, 3].map(n => `<button data-rep="${n}" data-rbi="${bi}" data-ei="${ei}" aria-pressed="${n === e.reps}" class="${n === e.defReps ? 'def' : ''}">${n}</button>`).join('') + '</span>'
  // − minutes +; the value shows orange when changed, and tapping it goes back to the workout's own
  + `<span class="mins" role="group" aria-label="Minutes for ${esc(e.name)}"><button data-min="-1" data-rbi="${bi}" data-ei="${ei}" aria-label="Fewer minutes">−</button>`
  + `<button data-min="0" data-rbi="${bi}" data-ei="${ei}" class="mv${e.min !== e.defMin ? ' chg' : ''}" aria-label="Back to ${mmss(e.defMin * 60)}">${mmss(e.min * 60)}<small>min</small></button>`
  + `<button data-min="1" data-rbi="${bi}" data-ei="${ei}" aria-label="More minutes">+</button></span></span>`;

function nextName() {
  const t = ST.seg[skipFrom(ST.seg, ST.i)];
  if (t.kind === 'lead') return (t.ei === 0 ? ST.blocks[t.bi].name + ': ' : '') + exOf(t).name;
  return 'End of workout';
}

// ---------- log ----------
function startSession() {
  ST.sess = { start: stamp(), end: null, workout: db.workout, blocks: ST.blocks.filter((b, bi) => ST.on[bi]).map(b => b.name), reps: [] };
  db.log.push(ST.sess); save();
}
function closeWork(done) {   // log the repetition being worked, if any
  const w = ST.work; ST.work = null;
  if (!w || !ST.sess) return;
  ST.sess.reps.push({ block: w.block, ex: w.ex, rep: w.rep, planned: w.planned, worked: Math.round(w.worked), done, at: stamp() });
  save();
}
function endSession() {
  closeWork(false);
  if (!ST.sess) return;
  ST.sess.end = stamp();
  if (!ST.sess.reps.length) db.log = db.log.filter(x => x !== ST.sess);
  ST.sess = null; delete db.run; save();
}

// ---------- resume after the app was closed ----------
// db.run: where a started workout stands, kept while it runs. Cleared when it ends or is left.
function saveRun() {
  if (!ST.started || !ST.sess) { if (db.run) { delete db.run; save(); } return; }
  const s = cur(), left = ST.paused ? ST.left : Math.max(0, ST.endAt - now());
  db.run = { workout: db.workout, start: ST.sess.start, seg: { kind: s.kind, bi: s.bi, ei: s.ei, rep: s.rep }, left,
    block: ST.blocks[s.bi] ? ST.blocks[s.bi].name : '', ex: s.ei != null ? exOf(s).name : '', work: ST.work, segWall: ST.segWall, at: stamp() };
  save();
}
const runSess = r => db.log.find(x => x.start === r.start);
function resumeRun() {
  const r = db.run;
  db.workout = r.workout; build();
  const j = ST.seg.findIndex(t => t.kind === r.seg.kind && t.bi === r.seg.bi && t.ei === r.seg.ei && t.rep === r.seg.rep);
  ST.i = j < 0 ? startIndex(ST.seg) : j;
  ST.left = j < 0 ? cur().dur : Math.min(r.left, cur().dur);
  ST.sess = runSess(r); ST.work = j >= 0 && cur().kind === 'work' ? r.work : null;
  ST.started = true; ST.paused = true; ST.lastBeep = null; ST.focusSaid = !!(r.work && r.work.focusSaid);
  ST.segWall = r.segWall || Date.now();
  ST.view = viewFor(cur());
  delete db.run;
  audio(); lockScreen(); resume();
}
function closeRun() {   // end the interrupted workout and keep what was done in History
  const r = db.run, ss = runSess(r);
  if (ss) {
    if (r.work) ss.reps.push({ block: r.work.block, ex: r.work.ex, rep: r.work.rep, planned: r.work.planned, worked: Math.round(r.work.worked), done: false, at: r.at });
    ss.end = r.at;
    if (!ss.reps.length) db.log = db.log.filter(x => x !== ss);
  }
  delete db.run; save(); render();
}

// ---------- running ----------
// byButton: Start, a tap or Skip. Lands on a get-ready, shortened to CFG.leadIn.
function enter(i, { byButton = false } = {}) {
  if (ST.work) closeWork(false);
  ST.i = i;
  const s = cur();
  const dur = byButton && s.kind === 'lead' ? Math.min(s.dur, CFG.leadIn) : s.dur;
  const prevWall = ST.segWall;
  ST.left = dur; ST.endAt = now() + dur; ST.lastBeep = null; ST.focusSaid = false; ST.segWall = Date.now();
  if (!ST.paused) ST.view = viewFor(s);
  const b = ST.blocks[s.bi];
  if (s.kind === 'block') {
    // The first exercise is announced here, so its get-ready that follows has no speech over the beeps.
    const e = b.ex[0];
    speak(`${b.name}. ${b.ex.length} exercise${b.ex.length > 1 ? 's' : ''}. First: ${e.name}.${e.focus ? ' Focus on ' + e.focus + '.' : ''}`);
  } else if (s.kind === 'lead') {
    const e = exOf(s);
    if (byButton || s.ei > 0) speak(`${byButton && s.ei === 0 ? b.name + '. ' : ''}${e.name}.${e.focus ? ' Focus on ' + e.focus + '.' : ''}`);
  } else if (s.kind === 'work') {
    // from: when this rep's get-ready or rest began, so Done credits time away (another app) even
    // if the rep itself started just before Done was pressed.
    const p = ST.seg[i - 1], from = p && (p.kind === 'lead' || p.kind === 'rest') && p.bi === s.bi && prevWall ? prevWall : Date.now();
    ST.work = { block: b.name, ex: exOf(s).name, rep: s.rep, planned: s.dur, worked: 0, wall: Date.now(), from };
  } else if (s.kind === 'rest') speak('Rest.');
  else if (s.kind === 'done') {
    speak('Workout complete.');
    endSession();
    ST.started = false; ST.paused = true; ST.view = 'done';
    unlockScreen();
  }
  render();
}
function go(i) {   // a button that starts or moves the workout: run from the get-ready at i
  audio();
  if (!ST.started) { ST.started = true; startSession(); lockScreen(); }
  ST.paused = false;
  enter(i, { byButton: true });
}
function pause() {
  if (ST.paused) return;
  ST.left = Math.max(0, ST.endAt - now()); ST.paused = true;
  hush(); render();
}
function resume() {
  if (!ST.started) return go(ST.i);
  ST.paused = false; ST.endAt = now() + ST.left; ST.view = viewFor(cur());
  lockScreen(); render();
}
// Done: this rep counts as done now, credited with the clock time since it (or its get-ready) began,
// time in another app included (the Go/No-Go exercise). Then on as if its timer had run out.
function complete() {
  if (!ST.started) return;
  const s = cur();
  if (!s || s.kind === 'block' || s.kind === 'done') return;
  const b = ST.blocks[s.bi], e = exOf(s);
  const wall = (Date.now() - (ST.work ? ST.work.from || ST.work.wall : ST.segWall)) / 1000;
  if (ST.work) { ST.work.worked = Math.max(ST.work.worked, wall); closeWork(true); }
  else if (ST.sess) { ST.sess.reps.push({ block: b.name, ex: e.name, rep: s.rep, planned: Math.round(e.min * 60), worked: Math.round(wall), done: true, at: stamp() }); save(); }
  const w = ST.seg.findIndex(t => t.kind === 'work' && t.bi === s.bi && t.ei === s.ei && t.rep === s.rep);
  audio(); bell('end');
  ST.paused = false;
  enter(w < 0 ? skipFrom(ST.seg, ST.i) : w + 1);
}
function skip() {
  const j = ST.view === 'ex' ? skipFrom(ST.seg, ST.i) : skipBlock(ST.seg, ST.i);
  if (!ST.started) { ST.i = j; return render(); }   // before the start: move the start point
  const wasPaused = ST.paused;
  ST.paused = false; enter(j, { byButton: true });
  if (wasPaused) pause();
}
function up() {
  if (ST.view === 'ex') { pause(); ST.view = 'blk'; }
  else if (ST.view === 'blk') { pause(); ST.view = 'wk'; }
  else if (ST.view === 'wk') {
    // Leaving a started workout takes a second tap within 3 s.
    if (ST.started && !(ST.leaveAt && performance.now() - ST.leaveAt < 3000)) {
      ST.leaveAt = performance.now(); $('wkUp').textContent = 'Up again to leave'; pause();
      setTimeout(() => { ST.leaveAt = 0; $('wkUp').textContent = 'Up'; }, 3000);
      return;
    }
    ST.leaveAt = 0; $('wkUp').textContent = 'Up';
    pause(); endSession(); ST.started = false; ST.view = 'home'; hush(); unlockScreen();
  }
  render();
}

function tick() {
  const t = now(), dt = t - ST.last; ST.last = t;
  if (ST.started && !ST.paused) {
    if (ST.work) ST.work.worked += dt;
    const s = cur(), left = ST.endAt - t, end = ending(s);
    ST.left = left;
    if (s.kind === 'work' && focusDue(s.dur - left, left, CFG.focusAt, ST.focusSaid)) {
      ST.focusSaid = true; if (ST.work) ST.work.focusSaid = true;
      const f = exOf(s).focus; if (f) speak('Focus on ' + f + '.');
    }
    if (t - (ST.savedAt || 0) > 2) { ST.savedAt = t; saveRun(); }
    const whole = Math.ceil(left);
    if (end && whole >= 1 && whole <= CFG.beeps && whole !== ST.lastBeep) { ST.lastBeep = whole; beep(); }
    if (left <= 0) {
      if (end) bell(end);
      if (s.kind === 'work') closeWork(true);
      enter(ST.i + 1);
      return;
    }
  }
  render();
}

// ---------- screens ----------
const memo = {};   // rebuild a list only when it changes: a rebuild under the finger swallows the tap
function setList(id, key, html) { if (memo[id] !== key) { memo[id] = key; $(id).innerHTML = html(); } }
function show(id) { document.querySelectorAll('.screen').forEach(s => s.classList.toggle('on', s.id === id)); }
const leftNow = () => (ST.started ? total(ST.seg, ST.i) - (cur().dur - Math.max(0, ST.left)) : total(ST.seg, ST.i));
const blockSecs = bi => timeline([ST.blocks[bi]]).slice(1).reduce((a, s) => a + s.dur, 0);

function renderHome() {
  setList('wkList', db.workout + JSON.stringify([db.off, db.reps, db.mins, db.custom]) + CFG.blockPause + CFG.leadIn, () => DATA.workouts.map(w => {
    const b = workoutBlocks(DATA, w, CFG, db.reps[w], db.mins[w]), off = db.off[w] || [], on = b.map(x => !off.includes(x.name));
    const n = b.filter((x, i) => on[i]).reduce((a, x) => a + x.ex.length, 0), nb = on.filter(Boolean).length;
    return `<button data-w="${esc(w)}" aria-pressed="${w === db.workout}"><span class="dot"></span><span><span class="nm">${esc(w)}</span>`
      + `<span class="sb">${nb} of ${b.length} blocks · ${n} exercises${db.custom[w] ? ' · <span class="flag">saved on phone</span>' : ''}</span></span><span class="tm">${minutes(total(timeline(b, on)))}</span></button>`;
  }).join(''));
  $('homeDel').hidden = !db.custom[db.workout];
  $('homeDel').textContent = RAW.workouts.includes(db.workout) ? `Undo phone changes to ${db.workout}` : `Delete ${db.workout}`;
  const r = db.run;
  $('resumeBox').hidden = !r;
  if (r) $('resumeLine').textContent = `${r.workout} · ${r.block}${r.ex ? ' · ' + r.ex : ''} · ${+r.at.slice(8, 10)} ${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][+r.at.slice(5, 7) - 1]} ${r.at.slice(11, 16)}`;
  $('cfgLine').textContent = `Gap between blocks ${CFG.blockPause} s · get ready ${CFG.leadIn} s after a button · beeps in the last ${CFG.beeps} s`;
}
function renderSettings() {
  setList('setList', JSON.stringify(CFG), () => EDIT.map(([k, lab, , , , u]) =>
    `<div class="kv"><span>${lab}</span><span class="step"><button data-k="${k}" data-d="-1" aria-label="Less">−</button><b>${CFG[k]}${u ? ' ' + u : ''}</b><button data-k="${k}" data-d="1" aria-label="More">+</button></span></div>`).join(''));
}
function renderHistory() {
  const L = db.log.slice().reverse();
  setList('histList', db.log.map(x => x.start + x.reps.length).join(), () => L.length ? L.map(ss => {
    const worked = ss.reps.reduce((a, r) => a + r.worked, 0), done = ss.reps.filter(r => r.done).length;
    return `<div class="hist"><div><span class="nm">${esc(ss.start.slice(0, 16))} · ${esc(ss.workout)}</span>`
      + `<span class="sb">${minutes(worked)} worked · ${done} of ${ss.reps.length} reps completed · ${esc(ss.blocks.join(', '))}</span></div>`
      + `<button class="del" data-start="${esc(ss.start)}" aria-label="Delete">×</button></div>`;
  }).join('') : '<div class="hist"><div class="mu">No workouts yet.</div></div>');
  $('histSum').textContent = `${db.log.length} workout${db.log.length === 1 ? '' : 's'}`;
}

function setPaused(id) {
  $(id).classList.toggle('paused', ST.started && ST.paused);
  $(id + 'Pause').textContent = !ST.started ? 'Start' : ST.paused ? 'Resume' : 'Pause';
}

function render() {
  show(ST.view);
  if (ST.view === 'home') return renderHome();
  if (ST.view === 'set') return renderSettings();
  if (ST.view === 'hist') return renderHistory();
  if (ST.view === 'done') { $('doneLine').textContent = `${db.workout} · ${minutes(total(ST.seg))}`; return; }
  const s = cur(), all = Math.max(1, total(ST.seg)), frac = 1 - leftNow() / all;
  const left = `${mmss(leftNow())} left`;
  if (ST.view === 'wk') {
    $('wkName').textContent = db.workout; $('wkLeft').textContent = left; $('wkBar').style.width = frac * 100 + '%';
    $('wkTot').textContent = minutes(all);
    setList('blkList', db.workout + '|' + s.bi + '|' + ST.on.join() + JSON.stringify([db.reps[db.workout], db.mins[db.workout]]), () => ST.blocks.map((b, bi) =>
      `<div class="wkRow${ST.on[bi] ? '' : ' off'}${bi === s.bi ? ' cur' : ''}">`
      + `<button class="tick" role="checkbox" aria-checked="${ST.on[bi]}" data-tick="${bi}" aria-label="Run ${esc(b.name)}"><i>${ST.on[bi] ? '✓' : ''}</i></button>`
      + `<button class="go" data-bi="${bi}"><span><span class="nm">${esc(b.name)}</span><span class="sb">${b.ex.length} exercise${b.ex.length > 1 ? 's' : ''}</span></span></button>`
      + `<span class="tm">${mmss(blockSecs(bi))}</span></div>`
      + b.ex.map((e, ei) => `<div class="wkEx${ST.on[bi] && e.reps ? '' : ' off'}"><button class="go" data-bi="${bi}" data-ei="${ei}"><span><span class="nm">${esc(e.name)}</span>`
        + `<span class="sb">${repLine(e)}</span></span></button>${repBtns(bi, ei, e)}</div>`).join('')).join(''));
    setPaused('wk');
    return;
  }
  const b = ST.blocks[s.bi];
  if (ST.view === 'blk') {
    $('blkPos').textContent = `Block ${ST.on.slice(0, s.bi + 1).filter(Boolean).length} of ${ST.on.filter(Boolean).length}`;
    $('blkLeft').textContent = left; $('blkBar').style.width = frac * 100 + '%';
    $('blkName').textContent = b.name;
    $('blkClock').textContent = s.kind === 'block' ? mmss(ST.left + CFG.leadIn) : '';   // time until work starts
    const sel = s.ei ?? 0;
    setList('exList', db.workout + '|' + s.bi + '|' + sel + '|' + b.ex.map(e => e.reps + '/' + e.min).join(), () => b.ex.map((e, ei) =>
      `<div class="exRow"><button data-ei="${ei}" aria-pressed="${ei === sel}" class="go${(s.ei != null && ei < s.ei) || !e.reps ? ' past' : ''}"><span class="dot"></span><span><span class="nm">${esc(e.name)}</span>`
      + `<span class="sb">${repLine(e)}${e.reps ? ` · rest ${e.pause} s` : ''}${e.noTime ? ' · <span class="flag">timing not set in sheet</span>' : ''}</span>`
      + `<span class="sb">${esc(e.focus)}</span></span></button>`
      + repBtns(s.bi, ei, e) + '</div>').join(''));
    setPaused('blk');
    return;
  }
  const e = exOf(s);
  $('ex').className = `screen run on k-${s.kind}` + (ST.started && ST.paused ? ' paused' : '');
  $('exPos').textContent = `${b.name} · ${s.ei + 1} of ${b.ex.length}`;
  $('exLeft').textContent = left; $('exBar').style.width = frac * 100 + '%';
  $('exPhase').textContent = s.kind === 'lead' ? 'Get ready' : s.kind === 'work' ? 'Work' : 'Rest';
  $('exWake').textContent = wakeNote; $('exWake').hidden = !wakeNote;
  $('exClock').textContent = s.kind === 'lead' && ST.left <= 60 ? String(Math.max(0, Math.ceil(ST.left))) : mmss(ST.left);
  $('exName').textContent = e.name;
  $('exFocus').textContent = e.focus;
  $('exRepBig').textContent = `Rep ${s.rep}/${e.reps}`;
  $('exRep').innerHTML = `${mmss(e.min * 60)} each${e.sheetReps ? ` (normally ${e.sheetReps} × ${mmss(e.sheetMin * 60)})` : ''}` + (e.noTime ? ' · <span class="flag">timing not set in sheet</span>' : '');
  $('exNext').textContent = s.kind === 'work' && s.rep < e.reps ? `Then rest ${e.pause} s` : s.kind === 'work' ? `Next: ${nextName()}` : '';
  $('exPause').textContent = ST.paused ? 'Resume' : 'Pause';
}

// ---------- wiring ----------
function openWorkout() {
  audio();
  build();
  ST.i = startIndex(ST.seg); ST.started = false; ST.paused = true; ST.view = 'wk';
  ST.left = ST.seg[ST.i].dur;
  render();
}
// Rep count for one exercise in this workout; picking the workout's own count clears the choice.
function setReps(bi, ei, n) {
  const b = ST.blocks[bi], e = b.ex[ei], k = repKey(b.name, e.name), p = { ...(db.reps[db.workout] || {}) };
  if (n === e.defReps) delete p[k]; else p[k] = n;
  db.reps[db.workout] = p; save();
  rebuild();
  render();
}
// Minutes for one exercise in this workout: d = -1 / +1 a step, 0 = back to the workout's own.
function setMin(bi, ei, d) {
  const b = ST.blocks[bi], e = b.ex[ei], k = repKey(b.name, e.name), p = { ...(db.mins[db.workout] || {}) };
  const m = d === 0 ? e.defMin : stepMin(e.min, d);
  if (m === e.defMin) delete p[k]; else p[k] = m;
  db.mins[db.workout] = p; save();
  rebuild();
  render();
}
// Save as a new workout: the ticked blocks, with the reps and minutes as set now. The workout it came
// from goes back to its own settings.
function saveAs() {
  const base = db.workout;
  let name = prompt('Name for the new workout', base + ' 2');
  if (name == null) return;
  name = name.trim().replace(/\s+/g, ' ');
  if (!name) return;
  if (DATA.workouts.includes(name) && name !== base && !confirm(`Replace the workout ${name}?`)) return;
  const ex = {};
  ST.blocks.forEach((b, bi) => { if (ST.on[bi]) for (const e of b.ex) if (e.reps > 0) ex[repKey(b.name, e.name)] = [e.reps, e.min]; });
  if (!Object.keys(ex).length) { $('wkNote').textContent = 'Nothing to save: every block or exercise is left out.'; return; }
  db.custom[name] = { ver: RAW.version || 0, ex };
  for (const w of new Set([base, name])) { delete db.reps[w]; delete db.mins[w]; delete db.off[w]; }
  loadData();
  $('wkNote').textContent = `Saved ${name}. Workouts CSV on the first screen exports it.`;
  if (!ST.started) { db.workout = name; save(); build(); ST.i = startIndex(ST.seg); ST.left = ST.seg[ST.i].dur; }
  else { save(); rebuild(); }
  render();
}
function deleteCustom() {
  const w = db.workout, sheet = RAW.workouts.includes(w);
  if (!db.custom[w] || !confirm(sheet ? `Undo the changes saved on the phone to ${w}?` : `Delete the workout ${w}?`)) return;
  delete db.custom[w];
  for (const x of [db.reps, db.mins, db.off]) delete x[w];
  loadData();
  if (!DATA.workouts.includes(db.workout)) db.workout = DATA.workouts[0];
  save(); renderHome();
}
// Defaults: back to the sheet's workout. On the workout screen every block ticked and every rep count
// the workout's own; on a block screen only that block's rep counts.
function defaults(bi) {
  const p = { ...(db.reps[db.workout] || {}) };
  const q = { ...(db.mins[db.workout] || {}) };
  if (bi == null) { delete db.reps[db.workout]; delete db.mins[db.workout]; delete db.off[db.workout]; }
  else {
    for (const e of ST.blocks[bi].ex) { const k = repKey(ST.blocks[bi].name, e.name); delete p[k]; delete q[k]; }
    db.reps[db.workout] = p; db.mins[db.workout] = q;
  }
  save();
  rebuild();
  render();
}
function toggleBlock(bi) {
  const name = ST.blocks[bi].name, off = new Set(db.off[db.workout] || []);
  if (off.has(name)) off.delete(name); else off.add(name);
  db.off[db.workout] = [...off]; save();
  rebuild();
  render();
}
async function download(name, text, note = 'histNote') {
  // Phone: open the share sheet, so the file can go to Drive, Gmail etc. Elsewhere: plain download.
  try {
    const f = new File([text], name, { type: 'text/csv' });
    if (navigator.canShare && navigator.canShare({ files: [f] })) {
      await navigator.share({ files: [f], title: name });
      $(note).textContent = `Shared ${name}.`;
      return;
    }
  } catch (e) { if (e && e.name === 'AbortError') return; }
  try {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' })); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    $(note).textContent = `Saved ${name}.`;
  } catch { $(note).textContent = 'Download blocked here.'; }
}

$('appVer').textContent = `${APP_VERSION} · data ${RAW.version || 0}`;
// All workouts, the saved ones included, as the CSV build_data.py takes as its source. Unsaved changes are not in it.
$('homeCsv').onclick = () => download(`tabata-workouts-v${RAW.version || 0}-${stamp().slice(0, 16).replace(/[ :]/g, '-')}.csv`,
  workoutsCsv({ ...DATA, version: RAW.version || 0 }, { when: stamp().slice(0, 16), app: 'app ' + APP_VERSION }), 'homeNote');
$('homeDel').onclick = deleteCustom;
$('wkSave').onclick = saveAs;
$('wkList').addEventListener('click', ev => { const b = ev.target.closest('button'); if (!b) return; db.workout = b.dataset.w; save(); renderHome(); });
$('openWk').onclick = () => { if (db.run) closeRun(); $('wkNote').textContent = ''; openWorkout(); };
$('openSet').onclick = () => { ST.view = 'set'; render(); };
$('openHist').onclick = () => { ST.view = 'hist'; $('histNote').textContent = ''; render(); };
$('setBack').onclick = $('histBack').onclick = () => { ST.view = 'home'; render(); };
$('setReset').onclick = () => { for (const [k] of EDIT) CFG[k] = DEFAULTS[k]; db.cfg = {}; save(); render(); };
$('setList').addEventListener('click', ev => {
  const b = ev.target.closest('button'); if (!b) return;
  const [k, , lo, hi, st] = EDIT.find(x => x[0] === b.dataset.k);
  CFG[k] = Math.min(hi, Math.max(lo, CFG[k] + st * +b.dataset.d)); db.cfg[k] = CFG[k]; save(); render();
});
$('histList').addEventListener('click', ev => {
  const b = ev.target.closest('.del'); if (!b) return;
  if (b.dataset.armed !== '1') { b.dataset.armed = '1'; b.textContent = 'Delete?'; setTimeout(() => { b.dataset.armed = ''; b.textContent = '×'; }, 3000); return; }
  db.log = db.log.filter(x => x.start !== b.dataset.start); save(); render();
});
$('histCsv').onclick = () => download(`tabata-log-${stamp().slice(0, 16).replace(/[ :]/g, '-')}.csv`, logCsv(db.log));
$('histCopy').onclick = async () => {
  try { await navigator.clipboard.writeText(logCsv(db.log)); $('histNote').textContent = 'Copied: paste into a spreadsheet or a file.'; }
  catch { $('histNote').textContent = 'Copy was refused here.'; }
};
$('blkList').addEventListener('click', ev => {
  const t = ev.target.closest('[data-tick]');
  if (t) return toggleBlock(+t.dataset.tick);
  const r = ev.target.closest('[data-rep]');
  if (r) return setReps(+r.dataset.rbi, +r.dataset.ei, +r.dataset.rep);
  const m = ev.target.closest('[data-min]');
  if (m) return setMin(+m.dataset.rbi, +m.dataset.ei, +m.dataset.min);
  const b = ev.target.closest('[data-bi]'); if (!b) return;
  const bi = +b.dataset.bi;
  if (!ST.on[bi]) toggleBlock(bi);   // tapping an unticked block's name ticks it and starts there
  const i = b.dataset.ei != null ? exerciseIndex(ST.seg, bi, +b.dataset.ei) : blockLead(ST.seg, bi);
  if (i >= 0) go(i);   // not if it is left out (0 reps)
});
$('exList').addEventListener('click', ev => {
  const r = ev.target.closest('[data-rep]');
  if (r) return setReps(cur().bi, +r.dataset.ei, +r.dataset.rep);
  const m = ev.target.closest('[data-min]');
  if (m) return setMin(cur().bi, +m.dataset.ei, +m.dataset.min);
  const b = ev.target.closest('button'); if (!b) return;
  const i = exerciseIndex(ST.seg, cur().bi, +b.dataset.ei);
  if (i >= 0) go(i);
});
$('wkDef').onclick = () => defaults();
$('blkDef').onclick = () => defaults(cur().bi);
for (const v of ['wk', 'blk', 'ex']) {
  $(v + 'Pause').onclick = () => { audio(); ST.paused ? resume() : pause(); };
  $(v + 'Skip').onclick = skip;
  if ($(v + 'Done')) $(v + 'Done').onclick = complete;
  $(v + 'Up').onclick = up;
}
$('doneBack').onclick = () => { ST.view = 'home'; render(); };
window.addEventListener('pagehide', () => { if (ST.started) { pause(); saveRun(); } });
$('resumeGo').onclick = resumeRun;
$('resumeEnd').onclick = closeRun;
ST.last = now();
render();
setInterval(tick, 100);
window.__tb = { ST, get DATA() { return DATA; }, RAW, CFG, db, workoutsCsv };

if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
