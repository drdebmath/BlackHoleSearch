#!/usr/bin/env node
/* Generate BlackHoleSearch flowcharts from one set of chart definitions:
 *   docs/flowcharts.md   Mermaid charts + real Rust source of every named function
 *   docs.html            Interactive themed SVG page (assets/docs.css, assets/docs.js)
 *
 *   node scripts/gen-flowcharts.mjs           # write both files
 *   node scripts/gen-flowcharts.mjs --check   # fail if either is out of date
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const REPO_URL = 'https://github.com/drdebmath/BlackHoleSearch/blob/main';

const LIB = 'crates/bhs-core/src/lib.rs';
const TIMED = 'crates/bhs-core/src/timed.rs';
const DIVIDE = 'crates/bhs-core/src/divide.rs';
const GRAPH = 'crates/bhs-core/src/graph_bhs.rs';

const len = (s) => [...s].length;
function esc(s, quote = true) {
  s = s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  return quote ? s.replaceAll('"', '&quot;').replaceAll("'", '&#x27;') : s;
}
function fmt(x, d = 1) {
  const k = d === 0 ? 2 : 4;
  if (Number.isInteger(x * k) && !Number.isInteger((x * k) / 2)) {
    const t = x * 10 ** d;
    const lo = Math.floor(t);
    return ((lo % 2 === 0 ? lo : lo + 1) / 10 ** d).toFixed(d);
  }
  return x.toFixed(d);
}

const node = (id, title, col, row, kind = 'step', func = null, sub = null, desc = '') => ({ id, title, col, row, kind, func, sub, desc });
const edge = (from, to, label = null, route = 'auto') => ({ from, to, label, route });

const CHARTS = [
  {
    id: 'round-cycle',
    title: 'A synchronous ring round',
    short: 'Read/write phase, adversarial choices, then movement',
    blurb: 'Every synchronous ring round separates local whiteboard writes from edge traversals. Byzantine agents can only omit their own write or append an attributed false warning at a scheduled writing opportunity.',
    notes: [
      'Honest agents never read the observer black-hole coordinate; destruction occurs only on arrival.',
      'Invalid explicit false warnings (pointing at the real hole) are rejected atomically.',
    ],
    lanes: ['rows', [['Entry & dispatch', 0, 1], ['Read & write phase', 2, 3], ['Movement & arrival', 4, 5]]],
    nodes: [
      node('r_start', 'Advance one round', 1, 0, 'entry', [LIB, 'step'], 'Simulation::step()', 'Validates algorithm dispatch and runs one synchronous round of the ring simulation.'),
      node('r_algo', 'Which algorithm?', 1, 1, 'decision', null, 'TimedScouts · 1,2,2 · F/F/B', 'Dispatches to step_timed(), step_ffb(), or the staged 1,2,2 state machine.'),
      node('r_wr', 'Collect active writers', 1, 2, 'step', [LIB, 'writers'], 'writers()', 'Determines which live agents have a prescribed whiteboard write in this round.'),
      node('r_write', 'Apply writes & choices', 1, 3, 'step', [LIB, 'write'], 'write()', 'Commits honest records and applies Byzantine silence or legal false-warning decisions.'),
      node('r_moves', 'Compute next moves', 1, 4, 'step', [LIB, 'next_moves'], 'next_moves()', 'Computes every prescribed edge traversal for the movement phase; waiting agents stay put.'),
      node('r_done', 'Round complete', 1, 5, 'end', null, 'destroy on hole arrival', 'Updates positions, removes agents that entered the hole, and advances the round counter.'),
    ],
    edges: [
      edge('r_start', 'r_algo'),
      edge('r_algo', 'r_wr', '1,2,2'),
      edge('r_wr', 'r_write'),
      edge('r_write', 'r_moves'),
      edge('r_moves', 'r_done'),
    ],
  },
  {
    id: 'timed-scouts',
    title: 'Timed scouts (general f)',
    short: '2f + 2 agents, non-overlapping slots, local home deduction',
    blurb: 'For each depth d = 1..n-1, the f + 1 scouts take turns walking d edges clockwise and d edges back to leave RETURN_OK(d) at home. After all f + 1 deadlines, guards deduce locally from the home board alone.',
    notes: [
      'At least one scout and one guard are honest for every f > 0 (see PROOF.md).',
      'False warnings cannot forge a RETURN_OK receipt, so 0 receipts after f + 1 slots certifies v_d.',
    ],
    lanes: ['rows', [['Mission slot', 0, 2], ['Home assessment', 3, 5]]],
    nodes: [
      node('t_step', 'Step timed scouts', 1, 0, 'entry', [TIMED, 'step_timed'], 'step_timed()', 'Executes one round of either a scout out-and-back slot or the separate home assessment round.'),
      node('t_wr', 'Check home receipt write', 1, 1, 'step', [TIMED, 'timed_writers'], 'timed_writers()', 'Only the active scout that just completed its 2d round-trip may write RETURN_OK(d) at home.'),
      node('t_mv', 'Move active scout', 1, 2, 'step', [TIMED, 'timed_next_moves'], 'timed_next_moves()', 'Only the scout holding the current slot walks d steps clockwise then d steps back; all others wait.'),
      node('t_rcpt', 'Read home receipts', 1, 3, 'step', [TIMED, 'timed_receipts'], 'timed_receipts()', 'At the end of all f + 1 slots for depth d, guards read genuine RETURN_OK(d) receipts at home.'),
      node('t_dec', 'Any RETURN_OK(d)?', 1, 4, 'decision', null, 'receipts.is_empty()', 'One receipt proves v_d safe; zero receipts proves v_d is the black hole.'),
      node('t_patrol', 'Certify & patrol safe path', 2, 4, 'end', null, 'guards patrol 2(n-2)', 'Every surviving guard locally certifies v_d and begins periodic safe-path patrol.'),
      node('t_next', 'Advance to depth d + 1', 1, 5, 'out', null, 'depth += 1', 'Resets scout slot to 0 and probes the next clockwise vertex.'),
    ],
    edges: [
      edge('t_step', 't_wr'),
      edge('t_wr', 't_mv'),
      edge('t_mv', 't_rcpt'),
      edge('t_rcpt', 't_dec'),
      edge('t_dec', 't_patrol', 'no'),
      edge('t_dec', 't_next', 'yes'),
    ],
  },
  {
    id: 'one-two-two',
    title: '1,2,2 (solo + two cautious pairs)',
    short: 'A1 solo epoch, then staged cautious pairs P1 and P2',
    blurb: 'A1 explores clockwise alone for n rounds. If A1 does not return by the epoch deadline, cautious pair P1=(A2,A3) explores with leader-out / leader-back / pair-advance; P2=(A4,A5) activates only if P1 fails to deliver a certificate.',
    notes: [
      'A hole is certified only by interrupted own trails from two distinct agent IDs.',
      'A Byzantine follower may omit the home report, triggering P2 activation cleanly.',
    ],
    lanes: ['rows', [['Local evidence', 0, 1], ['Certification & handoff', 2, 4]]],
    nodes: [
      node('o_sup', 'Inspect local support', 1, 0, 'entry', [LIB, 'local_support'], 'local_support()', 'Counts distinct agent IDs with interrupted own departure trails at the current node.'),
      node('o_check', 'Two distinct IDs?', 1, 1, 'decision', null, 'support.len() >= 2', 'False warnings and missing reports never contribute an independent own-trail ID.'),
      node('o_cert', 'Certify black hole', 2, 1, 'step', [LIB, 'certify'], 'certify()', 'Records the certified black hole for present agents and marks incident edges dangerous.'),
      node('o_ret', 'Begin retreat to home', 1, 2, 'step', [LIB, 'begin_retreat'], 'begin_retreat()', 'Surviving pair follower records the interruption and walks back to home v0.'),
      node('o_rel', 'Release next cautious pair', 1, 3, 'step', [LIB, 'release_pair'], 'release_pair()', 'Releases P1 after A1 epoch expiry, or P2 if P1 fails to deliver a valid certificate home.'),
      node('o_end', 'Patrol safe path', 2, 3, 'end', null, 'perpetual patrol', 'Once certified at home, survivors patrol the n - 1 safe vertices indefinitely.'),
    ],
    edges: [
      edge('o_sup', 'o_check'),
      edge('o_check', 'o_cert', 'yes'),
      edge('o_check', 'o_ret', 'no'),
      edge('o_ret', 'o_rel'),
      edge('o_cert', 'o_end'),
      edge('o_rel', 'o_end', null, 'elbow'),
    ],
  },
  {
    id: 'two-forward-one-back',
    title: 'Two forward, one back',
    short: 'All-agent repeating 0, 0, 1 walk with staggered launch gap',
    blurb: 'Every agent repeats port sequence 0, 0, 1 from its launch round. Each second-forward departure records a backward-return obligation on the local whiteboard; two expired obligations certify the next clockwise neighbor.',
    notes: [
      'Simultaneous starts (gap = 0) can lose all agents honestly without fabricating success.',
      'A 3-round launch gap separates full F,F,B cycles so trailing readers witness expired obligations.',
    ],
    lanes: ['rows', [['F,F,B step', 0, 3]]],
    nodes: [
      node('f_step', 'Advance F,F,B round', 1, 0, 'entry', [LIB, 'step_ffb'], 'step_ffb()', 'Runs one synchronous round for all launched walkers following the 0, 0, 1 pattern.'),
      node('f_wr', 'Record obligations', 1, 1, 'step', [LIB, 'ffb_writers'], 'ffb_writers()', 'Each agent departing on its second forward move logs a backward-return obligation.'),
      node('f_sup', 'Check expired obligations', 1, 2, 'step', [LIB, 'ffb_support'], 'ffb_support()', 'Counts distinct IDs whose recorded return obligation expired without a return entry.'),
      node('f_mv', 'Execute 0, 0, 1 or patrol', 1, 3, 'end', [LIB, 'ffb_next_moves'], 'ffb_next_moves()', 'Agents with a local two-ID certificate switch to safe-path patrol; others continue 0, 0, 1.'),
    ],
    edges: [
      edge('f_step', 'f_wr'),
      edge('f_wr', 'f_sup'),
      edge('f_sup', 'f_mv'),
    ],
  },
  {
    id: 'verifier-reduction',
    title: 'Exhaustive verifier reduction',
    short: 'Quotient over scout-slot symmetry and non-return messages',
    blurb: 'Verifies every black-hole location and every placement of up to f Byzantine agents across every adaptive legal message history. Equivalent states are merged using the proved symmetry reduction in PROOF.md.',
    notes: [
      'Full proof and theorem statement live in PROOF.md.',
      'Guards never write, and non-return records never alter guard control flow, collapsing the state space.',
    ],
    lanes: ['rows', [['Class enumeration', 0, 1], ['Branch quotient', 2, 4]]],
    nodes: [
      node('v_entry', 'Verify symmetry class', 1, 0, 'entry', [TIMED, 'verify'], 'verify()', 'Exact checker (exposed to the browser as verify_timed_case in bhs-wasm) verifying one (n, f, hole, faulty_scouts) equivalence class.'),
      node('v_run', 'Explore message tree', 1, 1, 'step', [TIMED, 'verify'], 'timed::verify()', 'DFS over all legal Byzantine actions per writing opportunity for the class.'),
      node('v_red', 'Reduce irrelevant board', 1, 2, 'step', [TIMED, 'reduce'], 'reduce()', 'Normalizes non-RETURN_OK records that cannot affect honest control state.'),
      node('v_eq', 'Compare control states', 1, 3, 'decision', [TIMED, 'same_control'], 'same_control()', 'Checks whether two reduced branches yield identical future honest transitions.'),
      node('v_ok', 'Class verified', 2, 3, 'end', null, 'passed = true', 'Confirms exact losses = f + 1, honest survivors >= 1, and valid two-period patrol.'),
    ],
    edges: [
      edge('v_entry', 'v_run'),
      edge('v_run', 'v_red'),
      edge('v_red', 'v_eq'),
      edge('v_eq', 'v_ok', 'yes'),
    ],
  },
  {
    id: 'divide',
    title: 'Algorithm Divide (2-agent async)',
    short: 'Dobrev et al. cautious walk & halving unexplored intervals',
    blurb: 'Two honest asynchronous agents start at home v0 and halve the unexplored interval U_i in rounds. Cautious walk ensures at most one agent enters the black hole; the survivor re-splits U or identifies |U| = 1.',
    notes: [
      'decide(memory, whiteboard, n) is a pure function with zero access to the hole coordinate.',
      'Delaying an agent is completely indistinguishable to its partner from losing it.',
    ],
    lanes: ['rows', [['Atomic action', 0, 2], ['Exhaustive schedule check', 3, 3]]],
    nodes: [
      node('d_act', 'Scheduler picks agent', 1, 0, 'entry', [DIVIDE, 'act'], 'Core::act()', 'The asynchronous adversary selects one enabled agent to perform an atomic read/write/move.'),
      node('d_dec', 'Pure local decision', 1, 1, 'step', [DIVIDE, 'decide'], 'decide()', 'Reads only the agent memory and local whiteboard ports/note; applies Cautious Walk Rules 1 & 2.'),
      node('d_spl', 'Halve unexplored arc', 1, 2, 'step', [DIVIDE, 'split'], 'split()', 'Computes the new clockwise and counterclockwise targets when an agent finishes its half.'),
      node('d_ver', 'Verify every interleaving', 2, 2, 'end', [DIVIDE, 'verify'], 'divide::verify()', 'Memoized DFS checking every atomic interleaving for n <= 24.'),
    ],
    edges: [
      edge('d_act', 'd_dec'),
      edge('d_dec', 'd_spl'),
      edge('d_spl', 'd_ver'),
    ],
  },
  {
    id: 'general-graph',
    title: 'General-graph BHS (S#32–S#36)',
    short: 'Arbitrary topologies, F2F/tokens, faults, gray holes & temporal',
    blurb: 'Generalized cautious-walk BHS over port-labelled rings, trees, grids, complete graphs, hypercubes, and custom graphs. Supports rooted and dispersed teams, whiteboards, face-to-face exchange, tokens, and temporal edges. Gray-hole evidence requires synchronous timing without crash faults. Asynchronous face-to-face probes have no witness timeout.',
    notes: [
      'Honest decisions go strictly through decide_honest(), blind to hidden holes and black links.',
      'Exposed to the browser via GraphEngine in crates/bhs-core/src/lib.rs with deterministic per-topology layouts.',
    ],
    lanes: ['rows', [['Step dispatch', 0, 2], ['Decision & outcome', 3, 4]]],
    nodes: [
      node('g_once', 'Step general graph', 1, 0, 'entry', [GRAPH, 'step_once'], 'step_once()', 'Advances one synchronous round or one asynchronous agent activation.'),
      node('g_sync', 'Synchronous round', 0, 1, 'step', [GRAPH, 'step_sync'], 'step_sync()', 'Applies crashes, F2F exchanges, whiteboard/token reads, and simultaneous honest + Byzantine moves.'),
      node('g_async', 'Asynchronous step', 2, 1, 'step', [GRAPH, 'step_async'], 'step_async()', 'Picks one enabled agent via round-robin, seeded random, or adversarial delay policy.'),
      node('g_dec', 'Pure honest decision', 1, 2, 'step', [GRAPH, 'decide_honest'], 'decide_honest()', 'Cautious walk, safe-subgraph sync, gray-hole re-probing, and local hazard deduction.'),
      node('g_eval', 'Evaluate outcome', 1, 3, 'end', [GRAPH, 'evaluate_outcome'], 'evaluate_outcome()', 'Checks Solved (exact hazard set deduced), Failed (no honest survivors), or Incomplete (quiescent).'),
    ],
    edges: [
      edge('g_once', 'g_sync', 'sync'),
      edge('g_once', 'g_async', 'async'),
      edge('g_sync', 'g_dec'),
      edge('g_async', 'g_dec'),
      edge('g_dec', 'g_eval'),
    ],
  },
];

// ---- Source extraction ----
const reEscape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const lstrip = (s) => s.replace(/^\s+/, '');

function extract(file, name) {
  const lines = fs.readFileSync(path.join(ROOT, file), 'utf-8').split(/\r?\n/);
  const start = new RegExp(`^\\s*(pub(\\([a-z]+\\))? )?(const )?fn ${reEscape(name)}\\b`);
  for (let i = 0; i < lines.length; i++) {
    if (!start.test(lines[i])) continue;
    const indent = lines[i].slice(0, lines[i].length - lstrip(lines[i]).length);
    let first = i;
    while (first > 0 && /^\s*(\/\/\/|#\[)/.test(lines[first - 1])) first--;
    for (let j = i; j < lines.length; j++) {
      if (lines[j] === indent + '}') {
        const slice = lines.slice(first, Math.min(j + 1, first + 85));
        const body = slice.map((l) => (l.startsWith(indent) ? l.slice(indent.length) : l));
        if (j + 1 > first + 85) body.push('    // … (truncated in flowchart view; open full file on GitHub)');
        return [first + 1, body.join('\n')];
      }
    }
    break;
  }
  console.error(`gen-flowcharts: function \`${name}\` not found in ${file}`);
  process.exit(1);
}

// ---- Syntax highlighting ----
const KEYWORDS = new Set('as break const continue crate dyn else enum fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait type unsafe use where while true false Some None Ok Err'.split(' '));
const TOKEN = new RegExp([
  String.raw`(?<comment>//[^\n]*|/\*[\s\S]*?\*/)`,
  String.raw`(?<string>"(?:\\.|[^"\\])*")`,
  String.raw`(?<attr>#\[[^\]\n]*\])`,
  String.raw`(?<number>\b\d[\d_]*(?:\.\d[\d_]*)?(?:usize|u64|u32|f64)?\b)`,
  String.raw`(?<macro>\b[a-z_][a-z0-9_]*!)`,
  String.raw`(?<ident>\b[A-Za-z_][A-Za-z0-9_]*\b)`,
].join('|'), 'g');
const TOKEN_CLASS = { comment: 'com', string: 'str', attr: 'attr', number: 'num', macro: 'fn' };

function highlight(src) {
  const tokens = [];
  let pos = 0;
  for (const m of src.matchAll(TOKEN)) {
    if (m.index > pos) tokens.push([null, src.slice(pos, m.index)]);
    const text = m[0];
    const kind = Object.keys(m.groups).find((k) => m.groups[k] !== undefined);
    let cls = TOKEN_CLASS[kind] ?? null;
    const end = m.index + text.length;
    if (kind === 'ident') {
      if (KEYWORDS.has(text)) cls = 'kw';
      else if (/[A-Z]/.test(text[0])) cls = 'ty';
      else if (src.slice(end, end + 1) === '(') cls = 'fn';
    }
    tokens.push([cls, text]);
    pos = end;
  }
  tokens.push([null, src.slice(pos)]);
  const lines = [];
  let current = [];
  for (const [cls, text] of tokens) {
    text.split('\n').forEach((part, k) => {
      if (k) { lines.push(current.join('')); current = []; }
      if (part) {
        const e = esc(part, false);
        current.push(cls ? `<span class="${cls}">${e}</span>` : e);
      }
    });
  }
  lines.push(current.join(''));
  return lines;
}

// ---- SVG Layout ----
const COL = 280, ROW = 98, CARD_MIN = 180, CARD_MAX = 256, TOP_PAD = 30, CHAR = 6.9, SUB_CHAR = 6.6;
let LEFT_PAD = 0.6;
const xcol = (col) => 40 + (col + LEFT_PAD) * COL;
const yrow = (row, top) => top + row * ROW + ROW / 2;

function wrap(text, limit) {
  const lines = [];
  let cur = '';
  for (const w of text.split(/\s+/).filter(Boolean)) {
    if (cur && len(cur) + 1 + len(w) > limit) { lines.push(cur); cur = w; }
    else cur = `${cur} ${w}`.trim();
  }
  if (cur) lines.push(cur);
  return lines;
}

function place(chart) {
  LEFT_PAD = 0.6;
  const top = chart.lanes[0] === 'cols' ? TOP_PAD : 12;
  const placed = {};
  for (const n of chart.nodes) {
    const title = wrap(n.title, 26);
    const sub = n.sub !== null ? n.sub : n.func ? `${n.func[1]}()` : null;
    const textW = Math.max(...title.map((t) => len(t) * CHAR), ...(sub ? [len(sub) * SUB_CHAR] : []));
    const w = Math.min(CARD_MAX + (n.func ? 28 : 0), Math.max(CARD_MIN, textW + 58 + (n.func ? 30 : 0)));
    const h = 22 + 17 * title.length + (sub ? 17 : 0);
    placed[n.id] = { ...n, sub, lines: title, cx: xcol(n.col), cy: yrow(n.row, top), hw: w / 2, hh: Math.max(26, h / 2) };
  }
  return [placed, top];
}

function rounded(points, r = 10) {
  const f = (x, y) => `${fmt(x)},${fmt(y)}`;
  if (points.length < 3) return 'M' + points.map(([x, y]) => f(x, y)).join(' L');
  const d = [`M${f(...points[0])}`];
  for (let i = 0; i + 2 < points.length; i++) {
    const [x0, y0] = points[i], [x1, y1] = points[i + 1], [x2, y2] = points[i + 2];
    const l1 = Math.max(1e-6, Math.abs(x1 - x0) + Math.abs(y1 - y0));
    const l2 = Math.max(1e-6, Math.abs(x2 - x1) + Math.abs(y2 - y1));
    const rr = Math.min(r, l1 / 2, l2 / 2);
    const ax = x1 - ((x1 - x0) / l1) * rr, ay = y1 - ((y1 - y0) / l1) * rr;
    const bx = x1 + ((x2 - x1) / l2) * rr, by = y1 + ((y2 - y1) / l2) * rr;
    d.push(`L${f(ax, ay)} Q${f(x1, y1)} ${f(bx, by)}`);
  }
  d.push(`L${f(...points[points.length - 1])}`);
  return d.join(' ');
}

function route(a, b, how) {
  if (how === 'elbow') {
    const x1 = a.cx, y1 = a.cy + a.hh;
    const x2 = b.cx + (a.cx > b.cx ? b.hw : -b.hw);
    return [[[x1, y1], [x1, b.cy], [x2, b.cy]], [x1, (y1 + b.cy) / 2]];
  }
  if (Math.abs(a.cx - b.cx) < 1) {
    const s = b.cy > a.cy ? 1 : -1;
    const y1 = a.cy + s * a.hh, y2 = b.cy - s * b.hh;
    return [[[a.cx, y1], [b.cx, y2]], [a.cx, (y1 + y2) / 2]];
  }
  if (Math.abs(a.cy - b.cy) < 1) {
    const s = b.cx > a.cx ? 1 : -1;
    const x1 = a.cx + s * a.hw, x2 = b.cx - s * b.hw;
    return [[[x1, a.cy], [x2, b.cy]], [(x1 + x2) / 2, a.cy]];
  }
  const s = b.cx > a.cx ? 1 : -1, v = b.cy > a.cy ? 1 : -1;
  const x1 = a.cx + s * a.hw, y2 = b.cy - v * b.hh;
  return [[[x1, a.cy], [b.cx, a.cy], [b.cx, y2]], [(x1 + b.cx) / 2, a.cy]];
}

const tone = (label) => (!label ? 'plain' : /^yes\b/i.test(label) ? 'yes' : /^no\b/i.test(label) ? 'no' : 'plain');
const OVAL = '<rect x="-7.5" y="-4.5" width="15" height="9" rx="4.5" class="ic-bg"/>';
const ICONS = {
  entry: OVAL,
  step: '<rect x="-7" y="-4.8" width="14" height="9.6" rx="1" class="ic-bg"/>',
  decision: '<path d="M0,-7.2 L7.2,0 L0,7.2 L-7.2,0 Z" class="ic-bg"/>',
  end: OVAL,
  out: '<path d="M-4.3,-4.8 H8 L4.3,4.8 H-8 Z" class="ic-bg"/>',
};

function svgChart(chart) {
  const [P, top] = place(chart);
  const maxCol = Math.max(...chart.nodes.map((n) => n.col));
  const maxRow = Math.max(...chart.nodes.map((n) => n.row));
  const width = Math.trunc(xcol(maxCol + 0.5) + 40);
  const height = Math.trunc(top + (maxRow + 1) * ROW + 24);
  const out = [`<svg viewBox="0 0 ${width} ${height}" data-width="${width}" data-height="${height}" role="img" aria-label="${esc(chart.title)} flowchart">`];
  out.push('<defs>' + ['plain', 'yes', 'no', 'hot'].map((t) =>
    `<marker id="ah-${chart.id}-${t}" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse"><path d="M1,1 L9,5 L1,9 Z" class="ah ah-${t}"/></marker>`).join('') + '</defs>');

  const [, bands] = chart.lanes;
  out.push('<g class="lanes">');
  bands.forEach(([label, a, b], k) => {
    const y0 = top + a * ROW + 4, y1 = top + (b + 1) * ROW - 4;
    out.push(`<rect class="lane${k % 2 ? ' alt' : ''}" x="12" y="${y0}" width="${width - 24}" height="${y1 - y0}" rx="14"/>`);
    out.push(`<text class="lane-label" x="28" y="${y0 + 20}">${esc(label.toUpperCase())}</text>`);
  });
  out.push('</g>');

  out.push('<g class="edges">');
  const chips = [];
  for (const e of chart.edges) {
    const [pts, [lx, ly]] = route(P[e.from], P[e.to], e.route);
    const t = tone(e.label);
    out.push(`<path class="edge e-${t}" data-from="${e.from}" data-to="${e.to}" d="${rounded(pts)}" marker-end="url(#ah-${chart.id}-${t})" data-tone="${t}"/>`);
    if (e.label) {
      const w = 7 * len(e.label) + 16;
      chips.push(`<g class="chip c-${t}" data-from="${e.from}" data-to="${e.to}"><rect x="${fmt(lx - w / 2)}" y="${fmt(ly - 10)}" width="${w}" height="20" rx="10"/><text x="${fmt(lx)}" y="${fmt(ly + 0.5)}" dominant-baseline="middle">${esc(e.label)}</text></g>`);
    }
  }
  out.push('</g><g class="nodes">');
  chart.nodes.forEach((n0, i) => {
    const p = P[n0.id], { cx: x, cy: y, hw, hh } = p;
    out.push(`<g class="node k-${p.kind}${p.func ? ' has-code' : ''}" data-id="${p.id}" tabindex="0" role="button" aria-label="Step ${i + 1}: ${esc(p.lines.join(' '))}">`);
    out.push(`<rect class="card" x="${fmt(x - hw)}" y="${fmt(y - hh)}" width="${fmt(2 * hw)}" height="${fmt(2 * hh)}" rx="12"/>`);
    out.push(`<rect class="bar" x="${fmt(x - hw)}" y="${fmt(y - hh + 10)}" width="4" height="${fmt(2 * hh - 20)}" rx="2"/>`);
    out.push(`<g class="icon" transform="translate(${fmt(x - hw + 22)},${fmt(y)})">${ICONS[p.kind]}</g>`);
    const tx = x - hw + 40;
    const lines = p.lines.length + (p.sub ? 1 : 0);
    const ty = y - (lines - 1) * 8.5;
    p.lines.forEach((line, k) => out.push(`<text class="title" x="${fmt(tx)}" y="${fmt(ty + 17 * k)}" dominant-baseline="middle">${esc(line)}</text>`));
    if (p.sub) out.push(`<text class="sub" x="${fmt(tx)}" y="${fmt(ty + 17 * p.lines.length)}" dominant-baseline="middle">${esc(p.sub)}</text>`);
    if (p.func) out.push(`<g class="code-tag" transform="translate(${fmt(x + hw - 18)},${fmt(y - hh + 13)})"><rect x="-12" y="-8" width="24" height="16" rx="5"/><text x="0" y="0.5" dominant-baseline="middle">&lt;/&gt;</text></g>`);
    out.push('</g>');
  });
  out.push('</g><g class="chips">' + chips.join('') + '</g></svg>');
  return out.join('\n');
}

function functionsOf(chart) {
  const seen = new Set(), out = [];
  for (const n of chart.nodes) {
    if (n.func && !seen.has(n.func.join('\0'))) { seen.add(n.func.join('\0')); out.push(n.func); }
  }
  return out;
}

const mText = (t) => t.replaceAll('"', '#quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
function mermaid(chart) {
  const [P] = place(chart);
  const shapes = { entry: ['([', '])'], end: ['([', '])'], out: ['[/', '/]'], step: ['[', ']'], decision: ['{', '}'] };
  const out = ['```mermaid', 'flowchart TD'];
  const [, bands] = chart.lanes;
  bands.forEach(([label, a, b], k) => {
    const members = chart.nodes.filter((n) => a <= n.row && n.row <= b);
    if (!members.length) return;
    out.push(`    subgraph lane${k}["${mText(label)}"]`);
    for (const n of members) {
      const [s, e] = shapes[n.kind];
      const sub = P[n.id].sub;
      out.push(`        ${n.id}${s}"${mText(n.title)}${sub ? `<br/><small>${mText(sub)}</small>` : ''}"${e}`);
    }
    out.push('    end');
  });
  for (const e of chart.edges) out.push(`    ${e.from}${e.label ? ` -- "${mText(e.label)}" --> ` : ' --> '}${e.to}`);
  out.push('```');
  return out.join('\n');
}

function markdown() {
  const out = [
    '# BlackHoleSearch Flowcharts',
    '',
    'How the BlackHoleSearch Rust/WASM engine runs, as flowcharts, each followed by the real Rust source of every function it names. Interactive version: [`docs.html`](../docs.html). Mathematical proof: [`PROOF.md`](../PROOF.md).',
    '',
    '> Generated by [`scripts/gen-flowcharts.mjs`](../scripts/gen-flowcharts.mjs). Do not edit by hand.',
    '',
    '## Contents',
    '',
  ];
  CHARTS.forEach((c, i) => {
    const anchor = `${i + 1}. ${c.title}`.toLowerCase().replace(/[^a-z0-9 -]/g, '').replaceAll(' ', '-');
    out.push(`${i + 1}. [${c.title}](#${anchor}) — ${c.short}`);
  });
  CHARTS.forEach((c, i) => {
    out.push('', '---', '', `## ${i + 1}. ${c.title}`, '', c.blurb, '', mermaid(c), '');
    out.push(...c.notes.map((n) => `- ${n}`));
    for (const [file, name] of functionsOf(c)) {
      const [line, src] = extract(file, name);
      out.push('', `\`${name}\` — [\`${file}:${line}\`](../${file}#L${line})`, '', '```rust', src, '```');
    }
  });
  return out.join('\n') + '\n';
}

const PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>How it works · Black Hole Search</title>
  <meta name="description" content="Interactive flowcharts of the BlackHoleSearch Rust/WASM core with real source code per step.">
  <!-- Generated by scripts/gen-flowcharts.mjs; edits here are overwritten. -->
  <script>
    (() => {
      let t = "system";
      try { t = localStorage.getItem("bhs-theme") || "system"; } catch {}
      if (t === "light" || t === "dark") document.documentElement.dataset.theme = t;
    })();
  </script>
  <link rel="stylesheet" href="assets/kit/tokens.css">
  <link rel="stylesheet" href="assets/kit/chrome.css">
  <link rel="stylesheet" href="assets/docs.css">
</head>
<body class="docs">
  <header class="docs-bar">
    <a class="btn" href="./" title="Back to simulator"><span data-icon="bhsLogo" data-size="20"></span><span class="brand-name">BHS</span></a>
    <span class="crumb">How it works</span>
    <span class="spacer"></span>
    <a class="btn outline" href="PROOF.md" target="_blank" rel="noopener"><span data-icon="book" data-size="14"></span>PROOF.md</a>
    <button id="theme" class="btn" title="Theme" aria-label="Theme"><span data-icon="moon"></span></button>
    <a class="btn outline open-sim" href="./"><span data-icon="play" data-size="14"></span>Open simulator</a>
  </header>
  <div class="docs-main">
    <nav class="docs-nav" aria-label="Charts">
      <a class="sim-card" href="./">
        <span class="sim-card-icon" data-icon="play" data-size="16"></span>
        <span><span class="sim-card-title">Open the simulator</span><span class="sim-card-sub">Run the protocols these charts describe</span></span>
      </a>
      <div class="nav-title">Flowcharts</div>
      __NAV__
      <div class="nav-title">Legend</div>
      <ul class="legend-list">
        <li><svg width="18" height="18" viewBox="-9 -9 18 18" class="k-entry">__IC_ENTRY__</svg>Start</li>
        <li><svg width="18" height="18" viewBox="-9 -9 18 18" class="k-step">__IC_STEP__</svg>Step</li>
        <li><svg width="18" height="18" viewBox="-9 -9 18 18" class="k-decision">__IC_DECISION__</svg>Decision</li>
        <li><svg width="18" height="18" viewBox="-9 -9 18 18" class="k-end">__IC_END__</svg>Finish</li>
        <li><svg width="18" height="18" viewBox="-9 -9 18 18" class="k-out">__IC_OUT__</svg>Pass end</li>
        <li><span class="tag">&lt;/&gt;</span>Rust source</li>
      </ul>
      <p class="nav-foot">Generated directly from <code>crates/bhs-core/src/*.rs</code>. See <a href="PROOF.md">PROOF.md</a> for the general-f theorem.</p>
    </nav>
    <main class="docs-content">
__CHARTS__
    </main>
    <aside id="detail" class="docs-detail" aria-live="polite">
      <div class="detail-empty">
        <div class="detail-empty-title">Click any step</div>
        <p>to inspect its explanation and, for steps marked <span class="tag">&lt;/&gt;</span>, the exact Rust function behind it.</p>
      </div>
      <div class="detail-body" hidden>
        <div class="detail-head">
          <span id="d_kind" class="kind-chip"></span>
          <span class="spacer"></span>
          <div class="tour-ctl">
            <button id="d_prev" class="btn small" title="Previous step (←)" aria-label="Previous step"><span data-icon="chevron" data-size="14" class="flip"></span></button>
            <span id="d_pos" class="num"></span>
            <button id="d_next" class="btn small" title="Next step (→)" aria-label="Next step"><span data-icon="chevron" data-size="14"></span></button>
          </div>
          <button id="d_close" class="btn small" title="Close (Esc)" aria-label="Close"><span data-icon="close" data-size="14"></span></button>
        </div>
        <h2 id="d_title"></h2>
        <div id="d_sub" class="detail-sub"></div>
        <p id="d_desc"></p>
        <div id="d_links" class="detail-links"></div>
        <section id="d_code" hidden>
          <div class="code-head"><span id="d_file"></span><span class="spacer"></span>
            <button id="d_copy" class="btn small outline">Copy</button>
            <a id="d_github" class="btn small outline" target="_blank" rel="noopener">GitHub</a></div>
          <pre class="code"><code id="d_src"></code></pre>
        </section>
      </div>
    </aside>
  </div>
  <script id="doc-data" type="application/json">__DATA__</script>
  <script type="module" src="assets/docs.js"></script>
</body>
</html>
`;

function page() {
  const nav = [], sections = [], data = { repo: REPO_URL, charts: {} };
  CHARTS.forEach((c, i) => {
    const k = i + 1;
    nav.push(`<a class="nav-item" href="#${c.id}" data-chart="${c.id}"><span class="nav-num">${k}</span><span><span class="nav-name">${esc(c.title)}</span><span class="nav-short">${esc(c.short)}</span></span></a>`);
    const notes = c.notes.map((n) => `<li>${esc(n)}</li>`).join('');
    sections.push(
      `<section class="chart" data-chart="${c.id}" hidden>`
      + `<div class="chart-head"><div><div class="eyebrow">Chart ${k} of ${CHARTS.length}</div><h1>${esc(c.title)}</h1><p class="blurb">${esc(c.blurb)}</p></div></div>`
      + `<div class="stage-wrap"><div class="stage" tabindex="0" aria-label="Chart canvas">${svgChart(c)}</div>`
      + `<div class="stage-tools"><button class="btn primary small tour-start"><span data-icon="play" data-size="13"></span>Guided tour</button>`
      + `<span class="stage-hint">Click a step for Rust source · drag to pan · Ctrl + scroll to zoom</span>`
      + `<button class="btn small" data-zoom="out" aria-label="Zoom out"><span data-icon="minus" data-size="15"></span></button>`
      + `<span class="zoom-level num">100%</span>`
      + `<button class="btn small" data-zoom="in" aria-label="Zoom in"><span data-icon="plus" data-size="15"></span></button>`
      + `<button class="btn small" data-zoom="fit" aria-label="Fit"><span data-icon="fit" data-size="15"></span></button></div></div>`
      + `<details class="notes" open><summary>Notes</summary><ul>${notes}</ul></details></section>`,
    );
    const [P] = place(c);
    const chart = { title: c.title, order: c.nodes.map((n) => n.id), nodes: {} };
    for (const n of c.nodes) {
      const labels = {};
      for (const e of c.edges) if (e.from === n.id && e.label) labels[e.to] = e.label;
      const entry = {
        title: n.title, sub: P[n.id].sub, kind: n.kind, desc: n.desc,
        out: c.edges.filter((e) => e.from === n.id).map((e) => e.to),
        in: c.edges.filter((e) => e.to === n.id).map((e) => e.from),
        labels,
      };
      if (n.func) {
        const [file, name] = n.func;
        const [line, src] = extract(file, name);
        entry.code = { name, path: file, line, source: src, html: highlight(src) };
      }
      chart.nodes[n.id] = entry;
    }
    data.charts[c.id] = chart;
  });
  let text = PAGE;
  for (const k of Object.keys(ICONS)) text = text.replaceAll(`__IC_${k.toUpperCase()}__`, () => ICONS[k]);
  const json = JSON.stringify(data).replaceAll('</', '<\\/');
  return text.replace('__NAV__', () => nav.join('\n      ')).replace('__CHARTS__', () => sections.join('\n')).replace('__DATA__', () => json);
}

const outputs = { 'docs/flowcharts.md': markdown(), 'docs.html': page() };
const checkOnly = process.argv.includes('--check');
const stale = [];
for (const [file, text] of Object.entries(outputs)) {
  const full = path.join(ROOT, file);
  const current = fs.existsSync(full) ? fs.readFileSync(full, 'utf-8').replace(/\r\n/g, '\n') : null;
  if (checkOnly) {
    if (current !== text) stale.push(file);
  } else {
    fs.writeFileSync(full, text);
    console.log(`wrote ${file}`);
  }
}
if (stale.length) {
  console.log(`FAIL out of date: ${stale.join(', ')} (run node scripts/gen-flowcharts.mjs)`);
  process.exit(1);
}
if (checkOnly) console.log('ok   flowcharts are up to date');
