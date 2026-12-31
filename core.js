// Tabata workout logic: no DOM, no audio. Tested in test/core.test.mjs.

export const CFG = {
  blockPause: 30,   // s; from the end of a block's last exercise to work in the next block (block screen + get ready)
  leadIn: 10,       // s; get-ready countdown after any button (Start, tap, Skip) and before a block's first exercise
  beeps: 5,         // beeps in the last seconds before a bell
  focusAt: 30,      // s into each rep: say the focus again (0 = off; skipped when under 12 s of the rep would be left)
  // Used when the sheet gives no timing for an exercise (flagged on screen).
  fallback: { min: 1.5, reps: 2, pause: 20 },
};
// Settings the app lets you change: [key, label, min, max, step, unit].
export const EDIT = [
  ['blockPause', 'Gap between blocks', 15, 180, 5, 's'],
  ['leadIn', 'Get ready after a button', 5, 30, 1, 's'],
  ['beeps', 'Beeps before a bell', 0, 10, 1, ''],
  ['focusAt', 'Focus reminder into each rep', 0, 120, 5, 's'],
];

export const repKey = (block, ex) => block + '|' + ex;

// Say the focus again now? elapsed and left in s of the current work rep; said: already said this rep.
export const focusDue = (elapsed, left, at, said) => !said && at > 0 && elapsed >= at && left >= 12;

// All the workout's blocks, each holding only the exercises in it. Empty blocks dropped.
// e.w maps workout -> repetitions in it: 0 means the sheet's repetitions, x > 0 ("1 (x)" in the sheet) means x.
// e.wm (optional) maps workout -> minutes per repetition in it ("1 (x, y min)"); absent = the sheet's minutes.
// pick: the user's rep choices for this workout, repKey -> 0..3 (absent = the workout's own count; 0 = left out).
// mins: the user's minute choices, repKey -> minutes (absent = the workout's own).
// Each exercise gets defReps/defMin (the workout's own count and minutes) and reps/min (what runs);
// sheetReps/sheetMin are set when they differ from the sheet's.
export function workoutBlocks(data, workout, cfg = CFG, pick = {}, mins = {}) {
  return data.blocks
    .map(b => ({
      name: b.name,
      ex: b.ex.filter(e => e.w[workout] != null).map(e => {
        const noTime = e.min == null || e.reps == null || e.pause == null;
        const x = noTime ? { ...e, ...cfg.fallback, noTime: true } : { ...e };
        const sheet = x.reps, sheetMin = x.min, k = repKey(b.name, e.name);
        x.defReps = e.w[workout] > 0 ? e.w[workout] : sheet;
        x.reps = pick[k] ?? x.defReps;
        x.defMin = e.wm?.[workout] ?? sheetMin;
        x.min = mins[k] ?? x.defMin;
        if (x.reps !== sheet || x.min !== sheetMin) { x.sheetReps = sheet; x.sheetMin = sheetMin; }
        return x;
      }),
    }))
    .filter(b => b.ex.length);
}

// The ticked blocks as a list of timed segments (bi indexes the full block list):
//   block  block screen; blockPause - leadIn, so block screen + the first get-ready = blockPause
//   lead   get-ready countdown before an exercise, showing it: leadIn before a block's first exercise,
//          else the previous exercise's pause (at least leadIn). Name and focus are spoken at its start.
//   work   one repetition
//   rest   the exercise's pause between its repetitions (rep = the repetition that follows)
//   done   end
// Exercises set to 0 reps are left out, and so is a block with none left.
// A workout starts at its first lead: after the Start button you move within leadIn seconds.
export function timeline(blocks, on = blocks.map(() => true), cfg = CFG) {
  const seg = [];
  blocks.forEach((b, bi) => {
    const run = b.ex.map((e, ei) => ({ e, ei })).filter(x => x.e.reps > 0);
    if (!on[bi] || !run.length) return;
    seg.push({ kind: 'block', bi, dur: Math.max(0, cfg.blockPause - cfg.leadIn) });
    run.forEach(({ e, ei }, k) => {
      seg.push({ kind: 'lead', bi, ei, rep: 1, dur: k === 0 ? cfg.leadIn : Math.max(cfg.leadIn, run[k - 1].e.pause) });
      for (let r = 1; r <= e.reps; r++) {
        seg.push({ kind: 'work', bi, ei, rep: r, dur: Math.round(e.min * 60) });
        if (r < e.reps && e.pause > 0) seg.push({ kind: 'rest', bi, ei, rep: r + 1, dur: e.pause });
      }
    });
  });
  seg.push({ kind: 'done', dur: 0 });
  return seg;
}

export const startIndex = seg => { const i = seg.findIndex(s => s.kind === 'lead'); return i < 0 ? seg.length - 1 : i; };
export const total = (seg, from = startIndex(seg)) => seg.slice(from).reduce((s, x) => s + x.dur, 0);
export const mode = s => (s.kind === 'block' ? 'block' : s.kind === 'done' ? 'done' : 'exercise');
export const exerciseIndex = (seg, bi, ei) => seg.findIndex(s => s.kind === 'lead' && s.bi === bi && s.ei === ei);
export const blockLead = (seg, bi) => seg.findIndex(s => s.kind === 'lead' && s.bi === bi);

// Buttons land on a get-ready countdown (or the end), never on a block screen.
// Skip in an exercise: the next exercise's get-ready (also across blocks). Skip a block: the next block's.
export function skipFrom(seg, i) {
  const s = seg[i];
  for (let j = i + 1; j < seg.length; j++) {
    const t = seg[j];
    if (t.kind === 'done') return j;
    if (t.kind === 'lead' && (mode(s) !== 'exercise' || t.bi !== s.bi || t.ei !== s.ei)) {
      if (mode(s) === 'block' && t.bi === s.bi) continue;   // on a block screen: past this block
      return j;
    }
  }
  return seg.length - 1;
}
export function skipBlock(seg, i) {
  const bi = seg[i].bi;
  for (let j = i + 1; j < seg.length; j++) if (seg[j].kind === 'done' || (seg[j].kind === 'lead' && seg[j].bi !== bi)) return j;
  return seg.length - 1;
}

// What a segment ends with: beeps over its last seconds, then a bell. Work ends with the end bell
// (three strikes); a get-ready or a rest ends with the start bell (one strike). Block screens end silently.
export function ending(s) {
  if (s.kind === 'work') return 'end';
  if (s.kind === 'lead' || s.kind === 'rest') return 'start';
  return null;
}

// Minutes choices for one exercise: 15-s steps.
export const MIN_STEP = 0.25, MIN_LO = 0.25, MIN_HI = 15;
export const stepMin = (m, d) => Math.min(MIN_HI, Math.max(MIN_LO, Math.round((m + d * MIN_STEP) / MIN_STEP) * MIN_STEP));

// Effective [reps, minutes] of each exercise in a workout, repKey -> [r, m]; absent = not in it.
export function workoutCols(data, workout) {
  const out = {};
  for (const b of data.blocks) for (const e of b.ex) {
    if (e.w[workout] == null) continue;
    out[repKey(b.name, e.name)] = [e.w[workout] > 0 ? e.w[workout] : e.reps, e.wm?.[workout] ?? e.min];
  }
  return out;
}
// Put saved workouts (custom: name -> { ex: repKey -> [reps, minutes] }) into a copy of the data as
// workout columns. A saved workout with a sheet workout's name replaces that column.
export function withCustom(raw, custom) {
  const data = JSON.parse(JSON.stringify(raw));
  for (const [name, c] of Object.entries(custom)) {
    if (!data.workouts.includes(name)) data.workouts.push(name);
    for (const b of data.blocks) for (const e of b.ex) {
      const v = c.ex[repKey(b.name, e.name)];
      delete e.w[name]; if (e.wm) delete e.wm[name];
      if (!v) continue;
      e.w[name] = v[0];
      if (v[1] !== e.min) (e.wm = e.wm || {})[name] = v[1];
    }
  }
  return data;
}
export const sameCols = (a, b) => {
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every(k => b[k] && a[k][0] === b[k][0] && a[k][1] === b[k][1]);
};

// Workouts as CSV, the source build_data.py reads (the same layout it writes to workouts.csv).
// Row 1: "Tabata workouts", "version N" (the data version the workouts start from), when, app version.
// Row 2: Block, Exercise, Minutes, Reps, Pause (s), Focus, one column per workout.
// Workout cell: blank = not in it; 1 = the sheet's reps and minutes; "1 (x)" = x reps; "1 (x, y min)" = x reps of y min.
const num = v => (v == null ? '' : String(+v));
export function workoutCell(e, w) {
  if (e.w[w] == null) return '';
  const r = e.w[w] > 0 ? e.w[w] : e.reps, m = e.wm?.[w] ?? e.min;
  if (m !== e.min) return `1 (${r}, ${num(m)} min)`;
  return r !== e.reps ? `1 (${r})` : '1';
}
export function workoutsCsv(data, meta = {}) {
  const esc = v => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const rows = [['Tabata workouts', `version ${data.version || 0}`, meta.when || '', meta.app || ''].map(esc).join(',')];
  rows.push(['Block', 'Exercise', 'Minutes', 'Reps', 'Pause (s)', 'Focus', ...data.workouts].map(esc).join(','));
  for (const b of data.blocks) for (const e of b.ex)
    rows.push([b.name, e.name, num(e.min), num(e.reps), num(e.pause), e.focus, ...data.workouts.map(w => workoutCell(e, w))].map(esc).join(','));
  return rows.join('\n') + '\n';
}

// Log rows for analysis: one per repetition worked.
export const LOG_COLS = ['session_start', 'workout', 'block', 'exercise', 'rep', 'planned_s', 'worked_s', 'completed', 'finished_at'];
export function logCsv(sessions) {
  const esc = v => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const rows = [LOG_COLS.join(',')];
  for (const ss of sessions) for (const r of ss.reps)
    rows.push([ss.start, ss.workout, r.block, r.ex, r.rep, r.planned, r.worked, r.done ? 1 : 0, r.at].map(esc).join(','));
  return rows.join('\n');
}

export const mmss = sec => {
  sec = Math.max(0, Math.ceil(sec));
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
};
export const minutes = sec => (sec >= 3600 ? `${Math.floor(sec / 3600)} h ${Math.round((sec % 3600) / 60)} min` : `${Math.round(sec / 60)} min`);
