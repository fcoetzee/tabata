// Tabata workout logic: no DOM, no audio. Tested in test/core.test.mjs.

export const CFG = {
  blockPause: 30,   // s; from the end of a block's last exercise to work in the next block (block screen + get ready)
  leadIn: 10,       // s; get-ready countdown after any button (Start, tap, Skip) and before a block's first exercise
  beeps: 5,         // beeps in the last seconds before a bell
  // Used when the sheet gives no timing for an exercise (flagged on screen).
  fallback: { min: 1.5, reps: 2, pause: 20 },
};
// Settings the app lets you change: [key, label, min, max, step, unit].
export const EDIT = [
  ['blockPause', 'Gap between blocks', 15, 180, 5, 's'],
  ['leadIn', 'Get ready after a button', 5, 30, 1, 's'],
  ['beeps', 'Beeps before a bell', 0, 10, 1, ''],
];

export const repKey = (block, ex) => block + '|' + ex;

// All the workout's blocks, each holding only the exercises in it. Empty blocks dropped.
// e.w maps workout -> repetitions in it: 0 means the sheet's repetitions, x > 0 ("1 (x)" in the sheet) means x.
// pick: the user's rep choices for this workout, repKey -> 0..3 (absent = the workout's own count; 0 = left out).
// Each exercise gets defReps (the sheet's count, or x from "1 (x)" in the workout column) and reps
// (the count to run); sheetReps is set when reps differs from the sheet's count.
export function workoutBlocks(data, workout, cfg = CFG, pick = {}) {
  return data.blocks
    .map(b => ({
      name: b.name,
      ex: b.ex.filter(e => e.w[workout] != null).map(e => {
        const noTime = e.min == null || e.reps == null || e.pause == null;
        const x = noTime ? { ...e, ...cfg.fallback, noTime: true } : { ...e };
        const sheet = x.reps;
        x.defReps = e.w[workout] > 0 ? e.w[workout] : sheet;
        x.reps = pick[repKey(b.name, e.name)] ?? x.defReps;
        if (x.reps !== sheet) x.sheetReps = sheet;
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
