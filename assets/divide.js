/* Viewer for Algorithm Divide (Dobrev et al.). All protocol logic runs in Rust (core/src/divide.rs).
 * Uses the Mobility Matters shared visual kit (assets/kit/*). Zero colour literals. */
import init, { DivideEngine, verify_divide } from './wasm/ring_bhs.js';
import { icon, registerIcons, renderIcons } from './kit/icons.js';
import {
  readTokens, createTheme, createToast, createTip,
  createShortcuts, createInspector, measurePanels, toggleClean,
} from './kit/shell.js';

registerIcons({
  bhsLogo: '<circle cx="12" cy="12" r="9" stroke-dasharray="3.5 2.5"/><circle cx="12" cy="12" r="4.5" fill="currentColor" stroke="none"/><circle cx="19" cy="6.5" r="2" fill="currentColor" stroke="none"/>',
});

const $ = (id) => document.getElementById(id);
const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const aid = (id) => `A${id + 1}`;
const MAX_VIEW_NODES = 64;

let config = null, engine = null, state = null, schedule = [], log = [], cursor = 0;
let selection = null, showHole = true, running = false, timer = null, rng = 1;
let themePalette = {};
let resolveReady;
const readyPromise = new Promise((r) => { resolveReady = r; });

const camera = { cx: 0, cy: 0, zoom: 1, insets: { left: 0, right: 0, top: 0, bottom: 0 } };
const toast = createToast($('toast'));
const tip = createTip($('tip'));

const inspector = createInspector($('inspector'), {
  noun: 'selection',
  onClose: () => { selection = null; inspector.show(false); renderRing(); },
  onCenter: () => {
    if (!selection || !state) return;
    const n = state.config.nodes;
    const idx = selection.kind === 'node' ? selection.id : state.agents[selection.id]?.memory.node ?? 0;
    const a = (idx * 2 * Math.PI) / n - Math.PI / 2;
    camera.cx = 0.88 * Math.cos(a);
    camera.cy = 0.88 * Math.sin(a);
    camera.zoom = Math.max(camera.zoom, 1.45);
    applyViewBox();
  },
});

const readTheme = () => {
  themePalette = readTokens({
    bg: '--canvas', surface: '--surface-solid', border: '--border-strong',
    text: '--text', text2: '--text-2', accent: '--accent',
    idle: '--s-idle', edgeNeutral: '--e-neutral', edgeSafe: '--e-safe', edgeSuspect: '--e-suspect',
  });
  if (state) renderInspector();
};

const themeCtrl = createTheme({ key: 'bhs-theme', button: $('theme'), onChange: readTheme });

function setPlayVisual(isPlaying) {
  const btn = $('play');
  btn.innerHTML = `${icon(isPlaying ? 'pause' : 'play', 18)}<span class="label">${isPlaying ? 'Pause' : 'Play'}</span>`;
}
function pause() { running = false; clearTimeout(timer); timer = null; setPlayVisual(false); }
function guarded(fn) { return (...a) => { try { fn(...a); } catch (e) { pause(); toast(String(e?.message || e), true); } }; }

function syncPanels() {
  const boxes = measurePanels(['toolbar', 'settings', 'hud', 'inspector', 'legend', 'timeline', 'tools', 'turn_caption']);
  const w = window.innerWidth || 1280, h = window.innerHeight || 720;
  camera.insets = {
    left: boxes.settings && boxes.settings.right < w * 0.65 ? boxes.settings.right + 12 : 16,
    right: boxes.hud && boxes.hud.left > w * 0.45 ? (w - boxes.hud.left) + 12 : 16,
    top: boxes.toolbar ? boxes.toolbar.bottom + 12 : 64,
    bottom: boxes.timeline ? (h - boxes.timeline.top) + 16 : 64,
  };
  applyViewBox();
}

function applyViewBox() {
  const svg = $('canvas');
  const rect = svg.getBoundingClientRect();
  const W = Math.max(240, rect.width || window.innerWidth || 1280);
  const H = Math.max(200, rect.height || window.innerHeight || 720);
  const ins = camera.insets;
  const availW = Math.max(180, W - ins.left - ins.right);
  const availH = Math.max(160, H - ins.top - ins.bottom);
  const pxPerWorld = Math.min(availW, availH) / (2.65 / camera.zoom);
  const vw = W / pxPerWorld, vh = H / pxPerWorld;
  const vx = camera.cx - (ins.left + availW / 2) / pxPerWorld;
  const vy = camera.cy - (ins.top + availH / 2) / pxPerWorld;
  svg.setAttribute('viewBox', `${vx.toFixed(4)} ${vy.toFixed(4)} ${vw.toFixed(4)} ${vh.toFixed(4)}`);
}
function fitGraph() { camera.cx = 0; camera.cy = 0; camera.zoom = 1; applyViewBox(); }
function zoomBy(f) { camera.zoom = Math.max(0.45, Math.min(4.5, camera.zoom * f)); applyViewBox(); }

function holeOptions() {
  const n = Number($('nodes').value);
  if (!Number.isInteger(n) || n < 3 || n > MAX_VIEW_NODES) return;
  const old = Number($('black_hole').value || Math.ceil((n * 2) / 3));
  $('black_hole').innerHTML = Array.from({ length: n - 1 }, (_, i) => `<option value="${i + 1}">v${i + 1}</option>`).join('');
  $('black_hole').value = Math.min(Math.max(old, 1), n - 1);
}

function rebuild(k) {
  engine?.free();
  engine = new DivideEngine(JSON.stringify(config));
  log = [];
  for (let i = 0; i < k; i++) { state = JSON.parse(engine.step(schedule[i])); log.push(state.last); }
  if (k === 0) state = JSON.parse(engine.snapshot());
  cursor = k;
}

function newRun(cfg, sched = []) {
  pause();
  config = cfg;
  schedule = sched;
  selection = null;
  inspector.show(false);
  rng = Number($('seed').value) || 1;
  rebuild(sched.length);
  render();
}

function act(agent) {
  if (!state.enabled.includes(agent)) throw new Error(`${aid(agent)} cannot act: terminated or destroyed.`);
  schedule = schedule.slice(0, cursor);
  state = JSON.parse(engine.step(agent));
  schedule.push(agent);
  log.push(state.last);
  cursor = schedule.length;
}

function chooseAgent() {
  const en = state.enabled, policy = $('policy').value;
  if (policy === 'favor0' || policy === 'favor1') { const a = Number(policy.at(-1)); return en.includes(a) ? a : en[0]; }
  if (policy === 'random') { rng ^= rng << 13; rng ^= rng >>> 17; rng ^= rng << 5; rng >>>= 0; return en[rng % en.length]; }
  const last = schedule[cursor - 1] ?? 1;
  return en.find((a) => a !== last) ?? en[0];
}

function advance() {
  if (cursor < schedule.length) { state = JSON.parse(engine.step(schedule[cursor])); log.push(state.last); cursor++; }
  else act(chooseAgent());
}

function areas(s) {
  const n = s.config.nodes, a = s.latest_assignment, m = s.agents.map((x) => x.memory);
  const rt = a ? a.right_target : m[0].target, lt = a ? a.left_target : m[1].target;
  const set = new Map();
  if (s.finished) return { set, rt, lt, stage: a ? a.stage : 1 };
  for (let v = rt, k = 0; k < n; v = (v + n - 1) % n, k++) { if (s.explored[v] && v !== rt) break; if (!s.explored[v]) set.set(v, 'area-r'); }
  for (let v = lt, k = 0; k < n; v = (v + 1) % n, k++) { if (s.explored[v] && v !== lt) break; if (!s.explored[v]) set.set(v, 'area-l'); }
  return { set, rt, lt, stage: a ? a.stage : 1 };
}

function renderRing() {
  const s = state, n = s.config.nodes, S = 260;
  const nodeR = n <= 16 ? 20 : n <= 32 ? 14 : 9;
  const agentR = n <= 20 ? 10 : 8;
  const coords = Array.from({ length: n }, (_, i) => {
    const a = (i * 2 * Math.PI) / n - Math.PI / 2;
    return [0.88 * S * Math.cos(a), 0.88 * S * Math.sin(a)];
  });
  const { set } = areas(s);

  let out = `<defs><radialGradient id="bhs-hole-grad" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="var(--n-hole)" stop-opacity="1"/><stop offset="100%" stop-color="var(--danger)" stop-opacity="0.55"/></radialGradient></defs>`;
  out += `<g transform="scale(${(1 / S).toFixed(6)})">`;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, [x1, y1] = coords[i], [x2, y2] = coords[j];
    const p0 = s.boards[i].ports[0], p1 = s.boards[j].ports[1];
    const cls = p0 === 'active' || p1 === 'active' ? 'probing' : p0 === 'safe' && p1 === 'safe' ? 'safe' : '';
    out += `<line class="bhs-edge ${cls}" x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}"/>`;
  }
  for (let i = 0; i < n; i++) {
    const [px, py] = coords[i];
    const isHole = showHole && i === s.config.black_hole;
    const area = set.get(i) || '';
    const isSel = selection?.kind === 'node' && selection.id === i;
    out += `<g class="bhs-node ${s.explored[i] ? 'safe' : ''} ${area} ${isHole ? 'hole' : ''} ${isSel ? 'selected' : ''}" data-node="${i}" role="button" tabindex="0" aria-label="Node v${i}">`;
    out += `<circle class="node-sel" cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${nodeR + 7}"/>`;
    if (i === 0) out += `<circle class="node-home-ring" cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${nodeR + 3.5}"/>`;
    if (isHole) {
      out += `<circle class="node-body" cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${nodeR}" style="fill:url(#bhs-hole-grad)"/>`;
      out += `<circle class="node-hole-halo" cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${nodeR + 4}"/>`;
    } else {
      out += `<circle class="node-body" cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${nodeR}"/>`;
    }
    out += `<text class="node-id" x="${px.toFixed(1)}" y="${py.toFixed(1)}">${i}</text></g>`;
    if (i === 0) out += `<text class="bhs-halo-label home" x="${px.toFixed(1)}" y="${(py - nodeR - 12).toFixed(1)}">HOME</text>`;
    if (isHole) out += `<text class="bhs-halo-label hole" x="${px.toFixed(1)}" y="${(py - nodeR - 12).toFixed(1)}">BH · OBS</text>`;
    if (s.boards[i].note) {
      const bx = px + nodeR * 0.78, by = py - nodeR * 0.78;
      out += `<g class="bhs-wb-badge written"><rect x="${(bx - 8).toFixed(1)}" y="${(by - 7).toFixed(1)}" width="16" height="14" rx="3"/><text x="${bx.toFixed(1)}" y="${by.toFixed(1)}">N</text></g>`;
    }
    const here = s.agents.filter((x) => x.alive && x.memory.node === i);
    const outAngle = Math.atan2(py, px);
    here.forEach((x, k) => {
      const spread = here.length <= 1 ? 0 : (k - 0.5) * 0.45;
      const dist = nodeR + agentR + 12;
      const ax = px + Math.cos(outAngle + spread) * dist, ay = py + Math.sin(outAngle + spread) * dist;
      const isSelA = selection?.kind === 'agent' && selection.id === x.memory.id;
      out += `<g class="bhs-agent ${x.memory.mode === 'probe_return' ? 'held' : ''} ${isSelA ? 'selected' : ''}" data-agent="${x.memory.id}" role="button" tabindex="0" aria-label="Agent ${aid(x.memory.id)}">`;
      out += `<circle class="agent-sel-ring" cx="${ax.toFixed(1)}" cy="${ay.toFixed(1)}" r="${agentR + 5}"/>`;
      if (x.memory.id === 1) out += `<circle class="agent-role-ring" cx="${ax.toFixed(1)}" cy="${ay.toFixed(1)}" r="${agentR + 2.5}"/>`;
      out += `<circle class="agent-disc" cx="${ax.toFixed(1)}" cy="${ay.toFixed(1)}" r="${agentR}"/>`;
      out += `<text class="agent-label" x="${ax.toFixed(1)}" y="${ay.toFixed(1)}">${aid(x.memory.id)}</text></g>`;
    });
  }
  out += '</g>';
  $('canvas').innerHTML = out;
  applyViewBox();
}

function renderInspector() {
  if (!selection || !state) { inspector.show(false); return; }
  inspector.show(true);
  const s = state, n = s.config.nodes;
  if (selection.kind === 'node') {
    const v = selection.id;
    const b = s.boards[v];
    const isHole = v === s.config.black_hole;
    inspector.title(`Node v${v}`, `<span class="chip"><i class="dot ${showHole && isHole ? 'dot-hole' : s.explored[v] ? 'dot-safe' : 'dot-unknown'}"></i>${showHole && isHole ? 'Black hole' : s.explored[v] ? 'Explored' : 'Unexplored'}</span>`);
    inspector.rows('identity', [
      ['Vertex', `v${v}${v === 0 ? ' (home)' : ''}`],
      ['Hazard truth', showHole ? `${isHole ? 'Black hole' : 'Safe'} <span class="observer-tag">observer</span>` : 'Hidden (press B)'],
    ]);
    inspector.rows('position', [['Ring', `n = ${n}`]]);
    inspector.rows('view', [
      ['Port 0 (CW)', `v${(v + 1) % n} · <span class="port-state ${b.ports[0]}">${b.ports[0]}</span>`],
      ['Port 1 (CCW)', `v${(v + n - 1) % n} · <span class="port-state ${b.ports[1]}">${b.ports[1]}</span>`],
    ]);
    const noteText = b.note
      ? (b.note.kind === 'assign' ? `Round ${b.note.stage}: A1→v${b.note.right_target}, A2→v${b.note.left_target}` : `Black hole is v${b.note.hole}`)
      : 'No whiteboard note';
    inspector.rows('memory', [['Latest note', esc(noteText)]]);
    inspector.rows('next', [['Agents here', s.agents.filter((a) => a.alive && a.memory.node === v).map((a) => aid(a.memory.id)).join(', ') || 'None']]);
    inspector.caption(`Node v${v} ports & whiteboard`);
    inspector.why('Cautious walk Rule 1 marks a port safe on return; Rule 2 forbids leaving through an active port.', 'Whiteboard rules');
  } else {
    const a = s.agents[selection.id];
    const m = a.memory;
    inspector.title(`Agent ${aid(m.id)}`, `<span class="chip"><i class="dot ${a.alive ? 'dot-idle' : 'dot-crash'}"></i>${a.alive ? 'Alive' : 'Lost'}</span>`);
    inspector.rows('identity', [['ID', aid(m.id)], ['Direction', m.port === 0 ? 'Clockwise (port 0)' : 'Counterclockwise (port 1)']]);
    inspector.rows('position', [['Node', a.alive ? `v${m.node}` : 'Destroyed (observer)'], ['Moves', String(s.moves[m.id])]]);
    inspector.rows('view', [['Local ports', `p0: ${s.boards[m.node].ports[0]}, p1: ${s.boards[m.node].ports[1]}`]]);
    inspector.rows('memory', [
      ['Cautious mode', esc(m.mode.replace('_', ' '))],
      ['Round / Target', `Round ${m.stage} · v${m.target}`],
      ['Known hole', m.known_hole !== null ? `v${m.known_hole}` : 'Unknown'],
    ]);
    inspector.rows('next', [['Enabled', s.enabled.includes(m.id) ? 'Yes' : 'No']]);
    inspector.caption(`${aid(m.id)} cautious-walk state`);
    inspector.why(
      m.known_hole !== null
        ? `${aid(m.id)} deduced black hole v${m.known_hole} from local whiteboard state and terminated.`
        : `Pure decide(memory, whiteboard, n) is strictly blind to the hole; delaying ${aid(m.id)} is indistinguishable from losing it.`,
      'Divide protocol',
    );
  }
}

function describe(e) {
  switch (e.kind) {
    case 'probe': return ['probe', `cautious step v${e.from} → v${e.to}; port marked active`];
    case 'probe_return': return ['probe', `returns v${e.from} → v${e.to}; port now safe (Rule 1)`];
    case 'advance': return ['move', `v${e.from} → v${e.to} through a safe port`];
    case 'travel': return ['travel', `crosses explored area v${e.from} → v${e.to}`];
    case 'area_complete': return ['complete', `finished its area at v${e.target}`];
    case 'assign': return ['proof', `no safe port on at v${e.at}: U=${e.unexplored_size}. Writes round ${e.stage}: A1→v${e.right_target}, A2→v${e.left_target}`];
    case 'adopt': return ['proof', `reads round ${e.stage} at v${e.at}; new target v${e.target}`];
    case 'identify': return ['complete', `|U|=1 at v${e.at}: black hole is v${e.hole}. Leaves note; terminates`];
    case 'learn_found': return ['complete', `reads note at v${e.at}: black hole is v${e.hole}; terminates`];
    case 'wait': return ['adversary', `waits at v${e.at}: active port blocks (Rule 2)`];
    case 'destroyed': return ['loss', `destroyed on arrival at v${e.at} (observer only)`];
    default: return ['move', JSON.stringify(e)];
  }
}

function render() {
  const s = state, n = s.config.nodes, mem = s.agents.map((a) => a.memory);
  renderRing();
  renderInspector();
  $('hud_time').textContent = String(s.steps);
  const stage = Math.max(...mem.map((m) => m.stage));
  $('hud_status').textContent = s.finished ? 'TERMINATED' : `Round ${stage}`;
  $('hud_status').className = `hud-status${s.finished ? ' ended' : ''}`;
  $('hud_moves').textContent = `${s.moves[0]} · ${s.moves[1]}`;
  $('hud_total').textContent = String(s.total_moves);
  $('hud_losses').textContent = String(s.agents.filter((a) => !a.alive).length);
  $('hud_outcome').textContent = s.outcome === 'running' ? 'Running' : s.outcome === 'solved' ? 'Solved' : 'Failed';
  $('hud_bar').style.width = `${Math.round((s.explored.filter(Boolean).length / Math.max(1, n - 1)) * 100)}%`;

  const { rt, lt } = areas(s);
  $('hud_interval').innerHTML = s.finished
    ? `<b>Done.</b> ${s.agents.filter((a) => a.alive).map((a) => `${aid(a.memory.id)} knows v${a.memory.known_hole}`).join('; ')}`
    : `<b>Round ${s.latest_assignment?.stage ?? 1}</b>: A1 → v${rt}, A2 → v${lt}`;

  const last = log[log.length - 1];
  const cap = $('turn_caption');
  if (last) {
    cap.hidden = false;
    cap.innerHTML = `<div class="cap-head">Action #${last.step} · ${aid(last.agent)}</div><div class="cap-body">${last.events.map((e) => esc(describe(e)[1])).join(' · ')}</div>`;
  } else {
    cap.hidden = true;
  }

  $('legend').innerHTML = [
    `<span class="item"><i class="dot dot-safe"></i>Safe link</span>`,
    `<span class="item"><i class="dot dot-suspect"></i>Active port</span>`,
    `<span class="item"><i class="dot dot-area-r"></i>A1 area</span>`,
    `<span class="item"><i class="dot dot-area-l"></i>A2 area</span>`,
    showHole ? `<span class="item"><i class="dot dot-hole"></i>Hole <span class="observer-tag">obs</span></span>` : '',
  ].filter(Boolean).join('');

  $('event_log').innerHTML = log.slice(-120).reverse().map((step) => step.events.map((e) => {
    const [k, t] = describe(e);
    return `<div class="log-row ${k === 'loss' ? 'loss' : k === 'complete' || k === 'proof' ? 'proof' : ''}"><span class="log-round">#${step.step}</span><span class="log-kind">${aid(step.agent)}</span><span>${esc(t)}</span></div>`;
  }).join('')).join('') || '<p class="sub">No actions yet.</p>';

  $('step_a1').disabled = !s.enabled.includes(0);
  $('step_a2').disabled = !s.enabled.includes(1);
  $('play').disabled = s.finished && cursor >= schedule.length;
  $('step_back').disabled = cursor === 0;
  $('timeline_range').disabled = schedule.length === 0;
  $('timeline_range').max = schedule.length;
  $('timeline_range').value = cursor;
  $('timeline_label').textContent = `Action ${cursor} / ${schedule.length}`;
  $('export_btn').disabled = false;
}

function tick() {
  if (!running) return;
  if (state.finished && cursor >= schedule.length) return pause();
  advance();
  render();
  timer = setTimeout(guarded(tick), Number($('playback').value));
}

function play() {
  if (running) return pause();
  running = true;
  setPlayVisual(true);
  tick();
}

function runVerify() {
  const n = config.nodes;
  if (n > 24) throw new Error('Exhaustive schedule check supports n ≤ 24.');
  $('verify_status').textContent = 'Checking every schedule…';
  setTimeout(guarded(() => {
    const rows = [];
    for (let h = 1; h < n; h++) rows.push(JSON.parse(verify_divide(n, h)));
    const ok = rows.every((r) => r.passed);
    $('verify_status').textContent = ok ? `PASS — all ${rows.length} hole locations pass for n=${n} under every schedule.` : 'A check failed.';
    $('verify_results').innerHTML = rows.map((r) => `<div class="verify-row ${r.passed ? '' : 'fail'}"><b>v${r.black_hole}: ${r.passed ? 'passed' : 'FAILED'}</b><span>${r.states} states · moves ${r.min_moves}–${r.max_moves} · ${r.max_stage} rounds</span></div>`).join('');
  }), 20);
}

const shortcuts = createShortcuts({
  overlay: $('shortcuts'),
  button: $('help'),
  rows: [
    { label: 'Play / pause', keys: [{ key: ' ', run: guarded(play) }] },
    { label: 'Step next scheduled agent', keys: [{ key: 'ArrowRight', run: guarded(() => { pause(); advance(); render(); }) }] },
    { label: 'Step back one action', keys: [{ key: 'ArrowLeft', run: guarded(() => { pause(); if (cursor > 0) { rebuild(cursor - 1); render(); } }) }] },
    { label: 'Step A1 / Step A2', keys: [{ key: '1', run: guarded(() => { pause(); act(0); render(); }) }, { key: '2', run: guarded(() => { pause(); act(1); render(); }) }] },
    { label: 'Reset run', keys: [{ key: 'r', run: guarded(() => newRun({ nodes: Number($('nodes').value), black_hole: Number($('black_hole').value) })) }] },
    { label: 'Toggle black hole (observer)', keys: [{ key: 'b', run: () => { showHole = !showHole; $('toggle_hole').setAttribute('aria-pressed', String(showHole)); render(); } }] },
    { label: 'Toggle trace drawer', keys: [{ key: 'l', run: () => { $('log_drawer').hidden = !$('log_drawer').hidden; $('log_btn').setAttribute('aria-pressed', String(!$('log_drawer').hidden)); } }] },
    { label: 'Toggle settings', keys: [{ key: 's', run: () => { $('settings').hidden = !$('settings').hidden; $('toggle_settings').setAttribute('aria-pressed', String(!$('settings').hidden)); requestAnimationFrame(syncPanels); } }] },
    { label: 'Fit view', keys: [{ key: 'f', shift: false, run: fitGraph }] },
    { label: 'Clean view', keys: [{ key: 'h', run: () => toggleClean() }] },
    { label: 'Cycle theme', keys: [{ key: 't', run: () => themeCtrl.cycle() }] },
    { label: 'Shortcuts', keys: [{ key: '?', run: () => shortcuts.open(!shortcuts.isOpen) }] },
  ],
});

async function main() {
  renderIcons();
  themeCtrl.apply(themeCtrl.current, false);
  if (window.innerWidth <= 1219 || window.innerHeight <= 560) {
    $('settings').hidden = true;
    $('toggle_settings').setAttribute('aria-pressed', 'false');
  }

  await init({ module_or_path: new URL('./wasm/ring_bhs_bg.wasm', import.meta.url) });
  $('loading').hidden = true;
  const q = new URLSearchParams(location.search);
  if (q.get('n')) $('nodes').value = Math.min(MAX_VIEW_NODES, Math.max(3, Number(q.get('n')) || 10));
  holeOptions();
  if (q.get('hole')) $('black_hole').value = q.get('hole');

  $('apply_run').disabled = false;
  $('reset').disabled = false;
  $('verify_start').disabled = false;

  $('nodes').addEventListener('input', holeOptions);
  $('apply_run').addEventListener('click', guarded(() => newRun({ nodes: Number($('nodes').value), black_hole: Number($('black_hole').value) })));
  $('reset').addEventListener('click', guarded(() => newRun({ nodes: Number($('nodes').value), black_hole: Number($('black_hole').value) })));
  $('step_a1').addEventListener('click', guarded(() => { pause(); act(0); render(); }));
  $('step_a2').addEventListener('click', guarded(() => { pause(); act(1); render(); }));
  $('policy').addEventListener('change', () => { $('seed_field').hidden = $('policy').value !== 'random'; });
  $('seed').addEventListener('change', () => { rng = Number($('seed').value) || 1; });
  $('play').addEventListener('click', guarded(play));
  $('step_back').addEventListener('click', guarded(() => { pause(); if (cursor > 0) { rebuild(cursor - 1); render(); } }));
  $('timeline_range').addEventListener('input', guarded(() => { pause(); rebuild(Number($('timeline_range').value)); render(); }));
  $('toggle_settings').addEventListener('click', () => { $('settings').hidden = !$('settings').hidden; $('toggle_settings').setAttribute('aria-pressed', String(!$('settings').hidden)); requestAnimationFrame(syncPanels); });
  $('close_settings').addEventListener('click', () => { $('settings').hidden = true; $('toggle_settings').setAttribute('aria-pressed', 'false'); requestAnimationFrame(syncPanels); });
  $('log_btn').addEventListener('click', () => { $('log_drawer').hidden = !$('log_drawer').hidden; $('log_btn').setAttribute('aria-pressed', String(!$('log_drawer').hidden)); });
  $('close_log').addEventListener('click', () => { $('log_drawer').hidden = true; $('log_btn').setAttribute('aria-pressed', 'false'); });
  $('verify_btn').addEventListener('click', () => { $('verify_panel').hidden = !$('verify_panel').hidden; $('verify_btn').setAttribute('aria-pressed', String(!$('verify_panel').hidden)); });
  $('close_verify').addEventListener('click', () => { $('verify_panel').hidden = true; $('verify_btn').setAttribute('aria-pressed', 'false'); });
  $('verify_start').addEventListener('click', guarded(runVerify));
  $('toggle_hole').addEventListener('click', () => { showHole = !showHole; $('toggle_hole').setAttribute('aria-pressed', String(showHole)); render(); });
  $('zoom_in').addEventListener('click', () => zoomBy(1.25));
  $('zoom_out').addEventListener('click', () => zoomBy(0.8));
  $('fit').addEventListener('click', fitGraph);
  $('fullscreen').addEventListener('click', () => { if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {}); else document.exitFullscreen?.().catch(() => {}); });

  $('canvas').addEventListener('click', (e) => {
    const a = e.target.closest('[data-agent]');
    if (a) { selection = { kind: 'agent', id: Number(a.dataset.agent) }; render(); return; }
    const g = e.target.closest('[data-node]');
    if (g) { selection = { kind: 'node', id: Number(g.dataset.node) }; render(); }
  });
  $('canvas').addEventListener('pointermove', (e) => {
    if (!state) return;
    const g = e.target.closest('[data-node]');
    if (g) {
      const id = Number(g.dataset.node);
      tip.show(`v${id}${showHole && id === state.config.black_hole ? ' · BH <span class="observer-tag">obs</span>' : ''}`, e.clientX, e.clientY);
      return;
    }
    tip.hide();
  });
  $('canvas').addEventListener('pointerleave', () => tip.hide());

  $('export_btn').addEventListener('click', guarded(() => {
    const blob = new Blob([engine.export()], { type: 'application/json' });
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `divide-n${config.nodes}-h${config.black_hole}.json` });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }));
  $('import_btn').addEventListener('click', () => $('import_file').click());
  $('import_file').addEventListener('change', async (e) => {
    const file = e.target.files[0]; e.target.value = ''; if (!file) return;
    try {
      const text = await file.text();
      const checked = DivideEngine.replay(text);
      const data = JSON.parse(text); checked.free();
      $('nodes').value = data.config.nodes; holeOptions(); $('black_hole').value = data.config.black_hole;
      newRun(data.config, data.schedule);
    } catch (err) { toast(String(err), true); }
  });

  window.addEventListener('resize', syncPanels);
  newRun({ nodes: Number($('nodes').value), black_hole: Number($('black_hole').value) });
  requestAnimationFrame(syncPanels);
  resolveReady();
}

window.bhs_divide = {
  ready: readyPromise,
  get state() { return state; },
};

main().catch((err) => { $('loading_text').textContent = String(err); toast(String(err), true); });
