/* BlackHoleSearch simulator application (Ring Lab + General-Graph BHS S#32–S#36).
 * Uses the Mobility Matters shared visual kit (assets/kit/*). Zero colour literals. */
import init from './wasm/ring_bhs.js';
import { Session, ACTIONS, POLICIES, actionLabel, key as ruleKey } from './session.js';
import { GraphSession } from './graph-session.js';
import { placementWeight, placementCount, executionCount, formatCount } from './coverage.js';
import {
  ALGORITHMS, BHS_SCHEMA, EXAMPLES, EXPLAIN_INFO, LINK_ALIASES,
  isRingAlgo, nodeCountOf, locksForAlgorithm, buildRingConfig, buildGraphConfig,
} from './settings.js';
import { icon, registerIcons, renderIcons } from './kit/icons.js';
import { buildSettings } from './kit/settings-kit.js';
import {
  readTokens, createTheme, createToast, createTip,
  createShortcuts, createInspector, measurePanels, toggleClean,
} from './kit/shell.js';
import {
  readLink, linkQuery, pageAddress, setUpEmbed,
  whenFirstSeen, copyText, buildEmbedDialog, hostMessages,
} from './kit/link-kit.js';

registerIcons({
  bhsLogo: '<circle cx="12" cy="12" r="9" stroke-dasharray="3.5 2.5"/><circle cx="12" cy="12" r="4.5" fill="currentColor" stroke="none"/><circle cx="19" cy="6.5" r="2" fill="currentColor" stroke="none"/>',
});

const $ = (id) => document.getElementById(id);
const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const aid = (id) => `A${id + 1}`;
const PHASES = {
  timed_probe: 'Timed out-and-back probe',
  timed_assess: 'Home receipt deadline',
  two_forward_one_back: 'Two forward, one back',
  solo: 'Solo exploration',
  solo_wait: 'Wait for epoch deadline',
  pair_probe: 'Leader out',
  pair_return: 'Leader back',
  pair_advance: 'Pair advance / check',
  retreat: 'Return to home',
  handoff: 'Report at home',
  patrol: 'Perpetual patrol',
};
const SPEED_DELAY = { '1': 1000, '5': 350, '10': 180, '20': 90, '100': 25, Infinity: 4 };
const SPEED_ORDER = ['1', '5', '10', '20', '100', 'Infinity', 'turn:0.25', 'turn:1', 'turn:3'];
const BEATS = ['Who', 'Look', 'Decide', 'Move'];

// Application state
let mode = 'ring'; // 'ring' | 'graph'
let session = null; // Session | GraphSession
let appState = 'loading'; // 'loading' | 'ready' | 'running' | 'paused' | 'ended'
let running = false;
let timer = null;
let stopAtPatrolCycle = 1;
let selection = null; // { kind: 'node' | 'agent' | 'edge', id: number } | null
let selectedEdgeId = null;
let showHole = true; // observer-only overlay toggle (B)
let showFaults = true; // observer-only overlay toggle
let draftFaultAgents = new Set([0]);
let choices = new Map();
let choiceEvent = '';
let beatIndex = 0; // 0 = idle/move complete, 1..4 = inspection beats
let beatTimer = null;
let suite = null;
let suiteTimer = null;
let lockedControls = null;
let isDirty = false;
let resolveReady;
const readyPromise = new Promise((r) => { resolveReady = r; });

// SVG camera state (world coords in [-1.35, 1.35])
const camera = { cx: 0, cy: 0, zoom: 1, insets: { left: 0, right: 0, top: 0, bottom: 0 } };
let themePalette = {};

const toast = createToast($('toast'));
const tip = createTip($('tip'));

const renderer = {
  get frame() { return session?.state ?? null; },
  get theme() { return themePalette; },
  get options() { return { showHole, showFaults }; },
  get selected() { return selection; },
  readTheme() {
    themePalette = readTokens({
      bg: '--canvas', surface: '--surface-solid', border: '--border-strong',
      text: '--text', text2: '--text-2', accent: '--accent', danger: '--danger',
      idle: '--s-idle', moving: '--s-moving', held: '--s-held', done: '--s-done',
      crash: '--f-crash', byzantine: '--f-byzantine',
      edgeNeutral: '--e-neutral', edgeSafe: '--e-safe', edgeSuspect: '--e-suspect',
      edgeDanger: '--e-danger', edgeActive: '--e-active',
      hole: '--n-hole', home: '--n-home', pebble: '--n-pebble',
      outline: '--c-outline',
    });
    if (session) { renderGraph(); renderInspector(); }
  },
  setInsets(boxes) {
    const w = window.innerWidth || 1280;
    const h = window.innerHeight || 720;
    const left = boxes.settings && boxes.settings.right < w * 0.65 ? boxes.settings.right + 12 : 16;
    const right = boxes.hud && boxes.hud.left > w * 0.45 ? (w - boxes.hud.left) + 12 : 16;
    const top = boxes.toolbar ? boxes.toolbar.bottom + 12 : 64;
    const bottom = boxes.timeline ? (h - boxes.timeline.top) + 16 : 64;
    camera.insets = { left, right, top, bottom };
    applyViewBox();
  },
};

const themeCtrl = createTheme({
  key: 'bhs-theme',
  button: $('theme'),
  onChange: () => renderer.readTheme(),
});

// Populate algorithm select
const algoSel = $('algorithm');
algoSel.innerHTML = ALGORITHMS.map((a) => `<option value="${a.id}">${esc(a.label)}</option>`).join('');

// Build declarative settings panel
const settings = buildSettings($('settings_body'), BHS_SCHEMA, (changedKey, values) => {
  if (changedKey === 'algorithm') return;
  if (changedKey === 'control_mode') {
    pause();
    if (session) render();
    return;
  }
  if (changedKey === 'preset' && mode === 'ring' && session) {
    pause();
    if (values.preset !== 'custom') {
      for (const id of session.config.byzantine) session.setPolicy(id, values.preset);
    }
    choiceEvent = '';
    renderFaultSlots();
    render();
    return;
  }
  if (changedKey === null || ['fault_bound', 'hole_kind', 'fault_kind'].includes(changedKey)) {
    refreshModelLocks(values.algorithm);
  }
  markDirty(true);
  renderFaultSlots();
  syncUrl();
}, {
  info: EXPLAIN_INFO,
  storage: 'bhs',
  hooks: {
    refreshed(values) { renderFaultSlots(values); },
  },
});

const inspector = createInspector($('inspector'), {
  noun: 'selection',
  onClose: () => { selection = null; inspector.show(false); renderGraph(); },
  onCenter: () => centerOnSelection(),
});

const link = readLink(location.search, BHS_SCHEMA, {
  aliases: LINK_ALIASES,
  extra: (q, given) => {
    if (q.get('verify') === '1' && !q.get('algorithm')) given.algorithm = 'timed_scouts';
  },
});

if (link.embed) setUpEmbed(link);

function syncPanels() {
  const boxes = measurePanels(['toolbar', 'settings', 'hud', 'inspector', 'legend', 'timeline', 'tools', 'turn_caption', 'model_notes']);
  renderer.setInsets(boxes);
}

function setSettingsOpen(open) {
  $('settings').hidden = !open;
  $('toggle_settings').setAttribute('aria-pressed', String(open));
  requestAnimationFrame(syncPanels);
}

function setLogOpen(open) {
  $('log_drawer').hidden = !open;
  $('log_btn').setAttribute('aria-pressed', String(open));
  if (open) {
    $('verify_panel').hidden = true;
    $('verify_btn').setAttribute('aria-pressed', 'false');
  }
  requestAnimationFrame(syncPanels);
}

function setVerifyOpen(open) {
  $('verify_panel').hidden = !open;
  $('verify_btn').setAttribute('aria-pressed', String(open));
  if (open) {
    $('log_drawer').hidden = true;
    $('log_btn').setAttribute('aria-pressed', 'false');
  }
  requestAnimationFrame(syncPanels);
}

function markDirty(on) {
  isDirty = Boolean(on);
  $('dirty').hidden = !isDirty;
}

function isPerTurnSpeed() {
  return String($('playback').value).startsWith('turn:');
}

function turnSeconds() {
  const v = String($('playback').value);
  return v.startsWith('turn:') ? Number(v.slice(5)) || 1 : 0;
}

function currentDelayMs() {
  const v = String($('playback').value);
  if (v.startsWith('turn:')) return Math.max(120, Math.round((turnSeconds() * 1000) / 4));
  return SPEED_DELAY[v] ?? 180;
}

function setPlayVisual(isPlaying) {
  const btn = $('play');
  btn.innerHTML = `${icon(isPlaying ? 'pause' : 'play', 18)}<span class="label">${isPlaying ? 'Pause' : 'Play'}</span>`;
  btn.title = isPlaying ? 'Pause (Space)' : 'Play (Space)';
  btn.setAttribute('aria-label', isPlaying ? 'Pause' : 'Play');
}

function pause() {
  running = false;
  clearTimeout(timer);
  timer = null;
  clearTimeout(beatTimer);
  beatTimer = null;
  beatIndex = 0;
  setPlayVisual(false);
  if (session && appState === 'running') {
    appState = isSessionEnded() ? 'ended' : 'paused';
    host.update('update');
  }
}

function isSessionEnded() {
  if (!session) return false;
  if (mode === 'ring') return session.state.phase === 'done';
  return session.done;
}

function guarded(fn) {
  return (...args) => {
    try { fn(...args); }
    catch (err) { pause(); toast(String(err?.message || err), true); }
  };
}

function caseLinkQuery(speedOverride = null) {
  const extra = (parts) => {
    if (draftFaultAgents.size) parts.push(['faults', [...draftFaultAgents].sort((a, b) => a - b).join(',')]);
  };
  return linkQuery(
    { values: settings.values, algorithm: algoSel.value, playback: speedOverride ?? $('playback').value },
    BHS_SCHEMA,
    {
      aliases: LINK_ALIASES,
      defaultSpeed: '10',
      extra,
      omit: (s, v) => (s.showIf && !s.showIf(v)) || Boolean(settings.frozen[s.key]),
    },
  );
}

function syncUrl() {
  if (link.embed) return;
  const q = caseLinkQuery();
  const next = q ? `${location.pathname}?${q}` : location.pathname;
  try { history.replaceState(null, '', next); } catch {}
}

// ------------------------------------------------------------ Fault Slots UI
function maxFaultAllowed(vals = settings?.values) {
  const algo = algoSel.value;
  if (algo === 'timed_scouts') return Math.max(1, Number(vals?.fault_bound) || 1);
  if (isRingAlgo(algo)) return 1;
  return Math.max(0, Math.min(Number(vals?.agents) || 4, 6));
}

function renderFaultSlots(vals = settings?.values) {
  const hostEl = document.getElementById('fault_slots');
  if (!hostEl || !vals) return;
  const algo = algoSel.value;
  const count = isRingAlgo(algo)
    ? (algo === 'timed_scouts' ? 2 * (Number(vals.fault_bound) || 1) + 2 : 5)
    : (Number(vals.agents) || 4);
  const bound = maxFaultAllowed(vals);
  const showPicker = isRingAlgo(algo) || vals.fault_kind !== 'none';

  draftFaultAgents = new Set([...draftFaultAgents].filter((id) => id < count).slice(0, Math.max(1, bound)));
  if (!showPicker) draftFaultAgents.clear();

  let html = '';
  if (showPicker) {
    const label = isRingAlgo(algo)
      ? 'Byzantine agents'
      : vals.fault_kind === 'crash'
        ? 'Crashing agents'
        : vals.fault_kind === 'strong_byzantine'
          ? 'Strong Byzantine agents'
          : 'Weak Byzantine agents';
    html += `<div class="slot-head"><span>${label} <span class="observer-tag">observer</span></span><span class="sub">${draftFaultAgents.size} / ${bound}</span></div>`;
    html += `<div class="identity-picker" id="identity_picker">${Array.from({ length: count }, (_, id) =>
      `<button type="button" data-fault-agent="${id}" aria-pressed="${draftFaultAgents.has(id)}">${aid(id)}</button>`).join('')}</div>`;
  }

  if (mode === 'ring' && session && session.config.byzantine.length) {
    html += `<div class="slot-head" style="margin-top:8px"><span>Per-agent default action</span></div>`;
    html += `<div class="agent-policies" id="agent_policies">${session.config.byzantine.map((id) =>
      `<label>${aid(id)}<select data-policy-agent="${id}" aria-label="Default action for ${aid(id)}">${POLICIES.map((a) =>
        `<option value="${a}" ${session.policies[id] === a ? 'selected' : ''}>${actionLabel(a)}</option>`).join('')}</select></label>`).join('')}</div>`;
  }
  hostEl.innerHTML = html;

  if (mode === 'ring' && session) {
    $('rule_agent').innerHTML = session.config.byzantine.map((id) => `<option value="${id}">${aid(id)}</option>`).join('');
    $('save_rule').disabled = session.config.byzantine.length === 0;
  } else {
    $('rule_agent').innerHTML = '';
    $('save_rule').disabled = true;
  }
}

document.getElementById('settings_body').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-fault-agent]');
  if (!btn) return;
  const id = Number(btn.dataset.faultAgent);
  const bound = maxFaultAllowed();
  if (draftFaultAgents.has(id)) draftFaultAgents.delete(id);
  else if (draftFaultAgents.size < bound) draftFaultAgents.add(id);
  renderFaultSlots();
  markDirty(true);
  syncUrl();
});

document.getElementById('settings_body').addEventListener('change', guarded((e) => {
  const sel = e.target.closest('[data-policy-agent]');
  if (!sel || mode !== 'ring' || !session) return;
  session.setPolicy(Number(sel.dataset.policyAgent), sel.value);
  settings.set('preset', 'custom', false);
  choiceEvent = '';
  pause();
  render();
}));

// ------------------------------------------------------------ Run Creation
function refreshModelLocks(algo) {
  const gray = !isRingAlgo(algo) && settings.values.hole_kind === 'gray';
  if (gray && settings.values.fault_kind === 'crash') settings.set('fault_kind', 'none', false);
  settings.fields.fault_kind.querySelector('option[value="crash"]').disabled = gray;
  settings.freeze(locksForAlgorithm(algo, settings.values));
}

function applyAlgorithmLocks(algo) {
  settings.setContext({ algorithm: algo });
  refreshModelLocks(algo);
  $('verify_btn').hidden = algo !== 'timed_scouts';
  if (algo !== 'timed_scouts') setVerifyOpen(false);
  $('tab_schedule').hidden = !isRingAlgo(algo);
}

function createRun({ resetCamera = false } = {}) {
  pause();
  const algo = algoSel.value;
  applyAlgorithmLocks(algo);
  const nextMode = isRingAlgo(algo) ? 'ring' : 'graph';
  const config = nextMode === 'ring'
    ? buildRingConfig(settings.values, draftFaultAgents)
    : buildGraphConfig(settings.values, draftFaultAgents);
  const next = nextMode === 'ring' ? new Session(config) : new GraphSession(config);
  session?.dispose();
  session = next;
  mode = nextMode;
  choiceEvent = '';
  choices.clear();
  selection = null;
  selectedEdgeId = null;
  inspector.show(false);

  if (mode === 'ring') {
    if (settings.values.preset !== 'custom') {
      for (const id of config.byzantine) session.setPolicy(id, settings.values.preset);
    }
    draftFaultAgents = new Set(config.byzantine);
  }

  markDirty(false);
  appState = 'ready';
  $('play').disabled = false;
  $('step_event').disabled = false;
  $('step_time').disabled = false;
  $('reset').disabled = false;
  $('verify_start').disabled = algo !== 'timed_scouts';

  renderFaultSlots();
  if (resetCamera) fitGraph();
  render();
  syncUrl();
  host.update('update');
}

// ------------------------------------------------------------ Camera & ViewBox
function applyViewBox() {
  const svg = $('canvas');
  const rect = svg.getBoundingClientRect();
  const W = Math.max(240, rect.width || window.innerWidth || 1280);
  const H = Math.max(200, rect.height || window.innerHeight || 720);
  const ins = camera.insets;
  const availW = Math.max(180, W - ins.left - ins.right);
  const availH = Math.max(160, H - ins.top - ins.bottom);
  const fitPx = Math.min(availW, availH);
  // World box [-1.28, 1.28] fits comfortably inside fitPx
  const worldSpan = 2.65 / camera.zoom;
  const pxPerWorld = fitPx / worldSpan;
  const vw = W / pxPerWorld;
  const vh = H / pxPerWorld;
  // Center world (cx, cy) in the unobstructed region [ins.left..W-ins.right, ins.top..H-ins.bottom]
  const centerPxX = ins.left + availW / 2;
  const centerPxY = ins.top + availH / 2;
  const vx = camera.cx - centerPxX / pxPerWorld;
  const vy = camera.cy - centerPxY / pxPerWorld;
  svg.setAttribute('viewBox', `${vx.toFixed(4)} ${vy.toFixed(4)} ${vw.toFixed(4)} ${vh.toFixed(4)}`);
}

function fitGraph() {
  camera.cx = 0;
  camera.cy = 0;
  camera.zoom = 1;
  applyViewBox();
}

function zoomBy(factor) {
  camera.zoom = Math.max(0.45, Math.min(4.5, camera.zoom * factor));
  applyViewBox();
}

function getLayout() {
  if (!session) return [];
  if (mode === 'graph') return session.state.layout;
  const n = session.state.config.nodes;
  return Array.from({ length: n }, (_, i) => {
    const a = (i * 2 * Math.PI) / n - Math.PI / 2;
    return [0.88 * Math.cos(a), 0.88 * Math.sin(a)];
  });
}

function centerOnSelection() {
  if (!selection || !session) return;
  const layout = getLayout();
  let pt = null;
  if (selection.kind === 'node') pt = layout[selection.id];
  else if (selection.kind === 'agent') {
    const a = session.state.agents[selection.id];
    if (a) pt = layout[a.node];
  }
  if (pt) {
    camera.cx = pt[0];
    camera.cy = pt[1];
    camera.zoom = Math.max(camera.zoom, 1.45);
    applyViewBox();
  }
}

// Drag pan & wheel zoom on SVG stage
(() => {
  const svg = $('canvas');
  let drag = null;
  svg.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('[data-node], [data-agent], [data-edge]')) return;
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, cx: camera.cx, cy: camera.cy, moved: false };
    svg.setPointerCapture(e.pointerId);
    svg.classList.add('panning');
  });
  svg.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const vb = svg.viewBox.baseVal;
    const rect = svg.getBoundingClientRect();
    if (!rect.width || !vb.width) return;
    const dx = ((e.clientX - drag.x) / rect.width) * vb.width;
    const dy = ((e.clientY - drag.y) / rect.height) * vb.height;
    if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 4) drag.moved = true;
    camera.cx = drag.cx - dx;
    camera.cy = drag.cy - dy;
    applyViewBox();
  });
  const endDrag = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    svg.classList.remove('panning');
    drag = null;
  };
  svg.addEventListener('pointerup', endDrag);
  svg.addEventListener('pointercancel', endDrag);
  svg.addEventListener('wheel', (e) => {
    if (link.embed && !e.ctrlKey && !e.metaKey) return; // let host article scroll!
    e.preventDefault();
    zoomBy(Math.exp(-e.deltaY * 0.0015));
  }, { passive: false });
})();

// ------------------------------------------------------------ SVG Rendering
function worldToSvg(p) {
  return [p[0] * 260, p[1] * 260];
}

function renderGraph() {
  if (!session) return;
  const svg = $('canvas');
  const s = session.state;
  const layout = getLayout();
  const n = layout.length;
  const pts = layout.map((p) => [p[0], p[1]]);
  // Draw in normalized world coords scaled by 1 (viewBox is ~[-1.3..1.3]), using a <g transform="scale(0.0038)"> so stroke widths stay in intuitive px!
  const S = 260;
  const coords = pts.map(([x, y]) => [x * S, y * S]);
  const nodeR = n <= 12 ? 20 : n <= 22 ? 15 : 11;
  const agentR = n <= 16 ? 10 : 8;

  let out = `<defs>
    <radialGradient id="bhs-hole-grad" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="var(--n-hole)" stop-opacity="1"/>
      <stop offset="72%" stop-color="var(--n-hole)" stop-opacity="0.95"/>
      <stop offset="100%" stop-color="var(--danger)" stop-opacity="0.55"/>
    </radialGradient>
    <marker id="bhs-arrow-accent" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M1,1 L9,5 L1,9 Z" fill="var(--accent)"/>
    </marker>
  </defs>`;
  out += `<g transform="scale(${(1 / S).toFixed(6)})">`;

  if (mode === 'ring') {
    out += renderRingGeometry(s, coords, nodeR, agentR);
  } else {
    out += renderGeneralGraphGeometry(s, coords, nodeR, agentR);
  }

  out += '</g>';
  svg.innerHTML = out;
  applyViewBox();
}

function renderRingGeometry(s, coords, nodeR, agentR) {
  const n = s.config.nodes;
  let out = '';
  const activeMoves = s.next_moves || [];
  const writersNow = new Set((s.pending || []).map((p) => p.agent));
  const lastRoundBoard = (s.board || []).filter((m) => m.round === s.round);

  // Edges
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const [x1, y1] = coords[i], [x2, y2] = coords[j];
    const isMovingEdge = activeMoves.some((m) => (m.from === i && m.to === j) || (m.to === i && m.from === j));
    const cls = `${s.edges[i]} ${isMovingEdge && (beatIndex === 0 || beatIndex === 4) ? 'active' : ''}`;
    out += `<line class="bhs-edge ${cls}" x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}"/>`;
  }

  // Beat 3: dashed move-intent arrows
  if (beatIndex === 3 && activeMoves.length) {
    for (const m of activeMoves) {
      const [x1, y1] = coords[m.from], [x2, y2] = coords[m.to];
      const dx = x2 - x1, dy = y2 - y1, d = Math.hypot(dx, dy) || 1;
      out += `<line class="bhs-move-intent" x1="${(x1 + dx / d * (nodeR + 4)).toFixed(1)}" y1="${(y1 + dy / d * (nodeR + 4)).toFixed(1)}" x2="${(x2 - dx / d * (nodeR + 6)).toFixed(1)}" y2="${(y2 - dy / d * (nodeR + 6)).toFixed(1)}"/>`;
    }
  }

  // Port labels when n <= 20
  if (n <= 20) {
    for (let i = 0; i < n; i++) {
      const [px, py] = coords[i];
      for (const port of [0, 1]) {
        const other = coords[(i + (port === 0 ? 1 : n - 1)) % n];
        const dx = other[0] - px, dy = other[1] - py, d = Math.hypot(dx, dy) || 1;
        const dist = Math.hypot(px, py) || 1;
        const lx = px + (dx / d) * (nodeR + 14) - (px / dist) * 10;
        const ly = py + (dy / d) * (nodeR + 14) - (py / dist) * 10;
        out += `<text class="bhs-port-label" x="${lx.toFixed(1)}" y="${ly.toFixed(1)}">${port}</text>`;
      }
    }
  }

  // Nodes
  for (let i = 0; i < n; i++) {
    const [px, py] = coords[i];
    const isHole = showHole && i === s.config.black_hole;
    const isHome = i === 0;
    const isSel = selection?.kind === 'node' && selection.id === i;
    const msgs = (s.board || []).filter((m) => m.node === i);
    const writtenNow = lastRoundBoard.some((m) => m.node === i);
    const deadHere = s.agents.filter((a) => !a.alive && i === s.config.black_hole);

    out += `<g class="bhs-node ${s.visited[i] ? 'safe' : ''} ${isHole ? 'hole' : ''} ${isSel ? 'selected' : ''}" data-node="${i}" role="button" tabindex="0" aria-label="Node v${i}">`;
    out += `<circle class="node-sel" cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${nodeR + 7}"/>`;
    if (isHome) out += `<circle class="node-home-ring" cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${nodeR + 3.5}"/>`;
    if (isHole) {
      out += `<circle class="node-body" cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${nodeR}" style="fill:url(#bhs-hole-grad)"/>`;
      out += `<circle class="node-hole-halo" cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${nodeR + 4}"/>`;
    } else {
      out += `<circle class="node-body" cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${nodeR}"/>`;
    }
    out += `<text class="node-id" x="${px.toFixed(1)}" y="${py.toFixed(1)}">${i}</text>`;
    out += '</g>';

    if (isHome) out += `<text class="bhs-halo-label home" x="${px.toFixed(1)}" y="${(py - nodeR - 12).toFixed(1)}">HOME</text>`;
    if (isHole) out += `<text class="bhs-halo-label hole" x="${px.toFixed(1)}" y="${(py - nodeR - 12).toFixed(1)}">BH · OBS</text>`;

    // Whiteboard badge
    if (msgs.length > 0) {
      const bx = px + nodeR * 0.78, by = py - nodeR * 0.78;
      out += `<g class="bhs-wb-badge ${writtenNow || beatIndex === 2 ? 'written' : ''}"><rect x="${(bx - 8).toFixed(1)}" y="${(by - 7).toFixed(1)}" width="16" height="14" rx="3"/><text x="${bx.toFixed(1)}" y="${by.toFixed(1)}">${msgs.length}</text></g>`;
    }
    // Observer loss count badge on hole
    if (isHole && deadHere.length > 0) {
      const bx = px + nodeR + 8, by = py + nodeR - 2;
      out += `<g class="bhs-loss-badge"><rect x="${(bx - 12).toFixed(1)}" y="${(by - 8).toFixed(1)}" width="24" height="16" rx="8"/><text x="${bx.toFixed(1)}" y="${by.toFixed(1)}">-${deadHere.length}</text></g>`;
    }
  }

  // Agents arranged along outward arc at each node
  for (let i = 0; i < n; i++) {
    const [px, py] = coords[i];
    const living = s.agents.filter((a) => a.alive && a.node === i);
    const outAngle = Math.atan2(py, px);
    living.slice(0, 6).forEach((agent, idx) => {
      const count = Math.min(6, living.length);
      const spread = count <= 1 ? 0 : (idx - (count - 1) / 2) * 0.42;
      const dist = nodeR + agentR + 12;
      const ax = px + Math.cos(outAngle + spread) * dist;
      const ay = py + Math.sin(outAngle + spread) * dist;
      const isByzVis = showFaults && agent.byzantine;
      const isMoving = activeMoves.some((m) => m.agent === agent.id);
      const isWho = (beatIndex === 1 || beatIndex === 2) && (writersNow.has(agent.id) || isMoving);
      const isHeld = !isMoving && s.phase !== 'patrol';
      const stateCls = isByzVis ? 'byz' : (beatIndex === 4 && isMoving) ? 'moving' : isHeld ? 'held' : '';
      const isSel = selection?.kind === 'agent' && selection.id === agent.id;
      out += `<g class="bhs-agent ${stateCls} ${isSel ? 'selected' : ''}" data-agent="${agent.id}" role="button" tabindex="0" aria-label="Agent ${aid(agent.id)}">`;
      out += `<circle class="agent-sel-ring" cx="${ax.toFixed(1)}" cy="${ay.toFixed(1)}" r="${agentR + 5}"/>`;
      if (isWho) out += `<circle class="agent-who-ring" cx="${ax.toFixed(1)}" cy="${ay.toFixed(1)}" r="${agentR + 3.5}"/>`;
      if (isByzVis) out += `<circle class="agent-byz-ring" cx="${ax.toFixed(1)}" cy="${ay.toFixed(1)}" r="${agentR + 2.5}"/>`;
      out += `<circle class="agent-disc" cx="${ax.toFixed(1)}" cy="${ay.toFixed(1)}" r="${agentR}"/>`;
      out += `<text class="agent-label" x="${ax.toFixed(1)}" y="${ay.toFixed(1)}">${aid(agent.id)}</text>`;
      out += '</g>';

      // Beat 2 look / Beat 3 decide callout chip
      if (beatIndex === 2 && (writersNow.has(agent.id) || isMoving)) {
        out += `<g class="bhs-beat-callout"><rect x="${(ax - 24).toFixed(1)}" y="${(ay - agentR - 19).toFixed(1)}" width="48" height="15" rx="4"/><text x="${ax.toFixed(1)}" y="${(ay - agentR - 11.5).toFixed(1)}">read v${i}</text></g>`;
      } else if (beatIndex === 3 && writersNow.has(agent.id)) {
        const chosen = choices.get(agent.id) ?? 'silence';
        const cCls = chosen === 'silence' ? 'omitted' : 'forged';
        out += `<g class="bhs-beat-callout ${cCls}"><rect x="${(ax - 28).toFixed(1)}" y="${(ay - agentR - 19).toFixed(1)}" width="56" height="15" rx="4"/><text x="${ax.toFixed(1)}" y="${(ay - agentR - 11.5).toFixed(1)}">${chosen === 'silence' ? 'omit' : chosen}</text></g>`;
      }
    });
  }

  return out;
}

function renderGeneralGraphGeometry(s, coords, nodeR, agentR) {
  const n = s.nodes;
  let out = '';
  const lastEvents = s.last_events || [];
  const holesSet = new Set(s.holes || []);
  const startSet = new Set(s.initial_positions || []);
  const isDispersed = s.config.placement?.kind === 'dispersed';
  const isGray = s.config.hole_kind?.kind === 'gray';
  const isTokens = s.config.comm === 'tokens';
  const isF2f = s.config.comm === 'f2f';
  const isAsync = s.config.timing === 'async';

  // Identify edges traversed in last_events
  const activeEdges = new Set();
  const inTransitAgents = new Map();
  const f2fNodes = new Set();
  const forgedAgents = new Set();
  for (const ev of lastEvents) {
    if (ev.kind === 'move_safe' || ev.kind === 'probe_return_complete') {
      const a = Math.min(ev.from, ev.to), b = Math.max(ev.from, ev.to);
      activeEdges.add(`${a}:${b}`);
      if (isAsync && beatIndex !== 0) inTransitAgents.set(ev.agent, { from: ev.from, to: ev.to, frac: 0.58 });
    } else if (ev.kind === 'probe_start') {
      const linkObj = (s.edges || []).find((e) => (e.u === ev.from && e.port_u === ev.port) || (e.v === ev.from && e.port_v === ev.port));
      if (linkObj) {
        activeEdges.add(`${linkObj.u}:${linkObj.v}`);
        const target = linkObj.u === ev.from ? linkObj.v : linkObj.u;
        if (isAsync) inTransitAgents.set(ev.agent, { from: ev.from, to: target, frac: 0.52 });
      }
    } else if (ev.kind === 'f2f_exchange') {
      f2fNodes.add(ev.node);
    } else if (ev.kind === 'byzantine_action' && ev.forged_id !== null && ev.forged_id !== undefined) {
      forgedAgents.add(ev.agent);
    }
  }
  // Also show async ProbeReturn agents on edge if active
  if (isAsync) {
    for (const a of s.agents) {
      if (a.alive && a.mode?.kind === 'probe_return' && !inTransitAgents.has(a.id)) {
        inTransitAgents.set(a.id, { from: a.mode.from_node, to: a.node, frac: 0.65 });
      }
    }
  }

  // Edges
  for (const e of s.edges) {
    const [x1, y1] = coords[e.u], [x2, y2] = coords[e.v];
    const canon = `${Math.min(e.u, e.v)}:${Math.max(e.u, e.v)}`;
    const isBlVis = showHole && e.black_link;
    const isSelEdge = selectedEdgeId === e.id;
    const cls = !e.available
      ? 'absent'
      : activeEdges.has(canon)
        ? 'active'
        : e.state;
    out += `<line class="bhs-edge-hit" data-edge="${e.id}" x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}"/>`;
    if (isBlVis) {
      out += `<line class="bhs-edge-bl-casing" x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}"/>`;
      out += `<line class="bhs-edge-bl-core" x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}"/>`;
    } else {
      out += `<line class="bhs-edge ${cls} ${isSelEdge ? 'selected-edge' : ''}" x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}"/>`;
    }

    // Port labels at both ends (when <= 20 nodes and <= 36 edges)
    if (n <= 20 && s.edges.length <= 36) {
      const dx = x2 - x1, dy = y2 - y1, d = Math.hypot(dx, dy) || 1;
      const nx = -dy / d, ny = dx / d;
      const p1x = x1 + (dx / d) * (nodeR + 11) + nx * 6;
      const p1y = y1 + (dy / d) * (nodeR + 11) + ny * 6;
      const p2x = x2 - (dx / d) * (nodeR + 11) + nx * 6;
      const p2y = y2 - (dy / d) * (nodeR + 11) + ny * 6;
      out += `<text class="bhs-port-label" x="${p1x.toFixed(1)}" y="${p1y.toFixed(1)}">${e.port_u}</text>`;
      out += `<text class="bhs-port-label" x="${p2x.toFixed(1)}" y="${p2y.toFixed(1)}">${e.port_v}</text>`;

      // Token markers on ports (comm === tokens)
      if (isTokens) {
        const tu = s.port_tokens?.[e.u]?.[e.port_u] || 0;
        const tv = s.port_tokens?.[e.v]?.[e.port_v] || 0;
        if (tu > 0) {
          const tx = x1 + (dx / d) * (nodeR + 4);
          const ty = y1 + (dy / d) * (nodeR + 4);
          out += `<circle class="bhs-port-token" cx="${tx.toFixed(1)}" cy="${ty.toFixed(1)}" r="4.5"/>`;
        }
        if (tv > 0) {
          const tx = x2 - (dx / d) * (nodeR + 4);
          const ty = y2 - (dy / d) * (nodeR + 4);
          out += `<circle class="bhs-port-token" cx="${tx.toFixed(1)}" cy="${ty.toFixed(1)}" r="4.5"/>`;
        }
      }
    }
  }

  // Nodes
  for (let i = 0; i < n; i++) {
    const [px, py] = coords[i];
    const isHole = showHole && holesSet.has(i);
    const isHome = startSet.has(i);
    const isSel = selection?.kind === 'node' && selection.id === i;
    const board = s.boards[i];
    const hasLooseTokens = isTokens && ((s.node_tokens?.[i] || 0) > 0 || (s.port_tokens?.[i]?.some((c) => c > 0)));
    const grayCls = isHole && isGray ? (s.hole_active ? 'gray-active' : 'gray-dormant') : '';

    out += `<g class="bhs-node ${s.visited[i] ? 'safe' : ''} ${isHole ? 'hole' : ''} ${grayCls} ${isSel ? 'selected' : ''}" data-node="${i}" role="button" tabindex="0" aria-label="Node v${i}">`;
    out += `<circle class="node-sel" cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${nodeR + 7}"/>`;
    if (isHome) out += `<circle class="node-home-ring ${isDispersed ? 'faint' : ''}" cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${nodeR + 3.5}"/>`;
    if (hasLooseTokens) out += `<circle class="node-pebble-ring" cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${nodeR + 6}"/>`;
    if (isHole) {
      out += `<circle class="node-body" cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${nodeR}" style="fill:url(#bhs-hole-grad)"/>`;
      out += `<circle class="node-hole-halo" cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${nodeR + 4}"/>`;
    } else {
      out += `<circle class="node-body" cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${nodeR}"/>`;
    }
    out += `<text class="node-id" x="${px.toFixed(1)}" y="${py.toFixed(1)}">${i}</text>`;
    out += '</g>';

    if (isHome && !isDispersed) out += `<text class="bhs-halo-label home" x="${px.toFixed(1)}" y="${(py - nodeR - 12).toFixed(1)}">HOME</text>`;
    if (isHole) {
      const tag = isGray ? (s.hole_active ? 'GH·ACT' : 'GH·OFF') : 'BH·OBS';
      out += `<text class="bhs-halo-label hole" x="${px.toFixed(1)}" y="${(py - nodeR - 12).toFixed(1)}">${tag}</text>`;
    }

    // Whiteboard version badge (whiteboard mode only)
    if (s.config.comm === 'whiteboard' && board && board.version > 0) {
      const bx = px + nodeR * 0.78, by = py - nodeR * 0.78;
      out += `<g class="bhs-wb-badge"><rect x="${(bx - 8).toFixed(1)}" y="${(by - 7).toFixed(1)}" width="16" height="14" rx="3"/><text x="${bx.toFixed(1)}" y="${by.toFixed(1)}">${board.version}</text></g>`;
    }

    // F2F co-location bracket
    if (isF2f && f2fNodes.has(i)) {
      out += `<path class="bhs-f2f-bracket" d="M ${(px - nodeR - 5).toFixed(1)} ${(py + nodeR + 2).toFixed(1)} Q ${px.toFixed(1)} ${(py + nodeR + 14).toFixed(1)} ${(px + nodeR + 5).toFixed(1)} ${(py + nodeR + 2).toFixed(1)}"/>`;
    }
  }

  // Agents: in-transit on edge OR clustered on node
  for (const [agentId, tr] of inTransitAgents) {
    const a = s.agents[agentId];
    if (!a || !a.alive) continue;
    const [x1, y1] = coords[tr.from], [x2, y2] = coords[tr.to];
    const mx = x1 + (x2 - x1) * tr.frac;
    const my = y1 + (y2 - y1) * tr.frac;
    out += `<line class="bhs-transit-rem" x1="${mx.toFixed(1)}" y1="${my.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}"/>`;
    out += renderAgentToken(a, mx, my, agentR, 'moving', forgedAgents.has(a.id));
  }

  for (let i = 0; i < n; i++) {
    const [px, py] = coords[i];
    const here = s.agents.filter((a) => !inTransitAgents.has(a.id) && a.node === i && (a.alive || a.crashed));
    const baseAngle = Math.hypot(px, py) > 10 ? Math.atan2(py, px) : Math.PI / 2;
    here.slice(0, 6).forEach((a, idx) => {
      const count = Math.min(6, here.length);
      const spread = count <= 1 ? 0 : (idx - (count - 1) / 2) * 0.45;
      const dist = nodeR + agentR + 10;
      const ax = px + Math.cos(baseAngle + spread) * dist;
      const ay = py + Math.sin(baseAngle + spread) * dist;
      const stateCls = a.crashed
        ? 'crashed'
        : !a.alive
          ? 'dead'
          : (showFaults && a.byzantine)
            ? 'byz'
            : a.mode?.kind === 'done'
              ? 'done'
              : a.mode?.kind === 'probe_return' || a.mode?.kind === 'gray_probe'
                ? 'held'
                : '';
      out += renderAgentToken(a, ax, ay, agentR, stateCls, forgedAgents.has(a.id));
    });
  }

  return out;
}

function renderAgentToken(a, ax, ay, agentR, stateCls, forgedNow) {
  const isByzVis = showFaults && a.byzantine;
  const isSel = selection?.kind === 'agent' && selection.id === a.id;
  let out = `<g class="bhs-agent ${stateCls} ${isSel ? 'selected' : ''}" data-agent="${a.id}" role="button" tabindex="0" aria-label="Agent ${aid(a.id)}">`;
  out += `<circle class="agent-sel-ring" cx="${ax.toFixed(1)}" cy="${ay.toFixed(1)}" r="${agentR + 5}"/>`;
  if (isByzVis) out += `<circle class="agent-byz-ring" cx="${ax.toFixed(1)}" cy="${ay.toFixed(1)}" r="${agentR + 2.5}"/>`;
  out += `<circle class="agent-disc" cx="${ax.toFixed(1)}" cy="${ay.toFixed(1)}" r="${agentR}"/>`;
  if (a.crashed || !a.alive) {
    const r = agentR * 0.48;
    out += `<line class="agent-cross" x1="${(ax - r).toFixed(1)}" y1="${(ay - r).toFixed(1)}" x2="${(ax + r).toFixed(1)}" y2="${(ay + r).toFixed(1)}"/>`;
    out += `<line class="agent-cross" x1="${(ax + r).toFixed(1)}" y1="${(ay - r).toFixed(1)}" x2="${(ax - r).toFixed(1)}" y2="${(ay + r).toFixed(1)}"/>`;
  } else {
    out += `<text class="agent-label" x="${ax.toFixed(1)}" y="${ay.toFixed(1)}">${aid(a.id)}</text>`;
  }
  out += '</g>';
  if (showFaults && (a.strong_byzantine || forgedNow)) {
    out += `<text class="bhs-agent-forged" x="${ax.toFixed(1)}" y="${(ay - agentR - 5).toFixed(1)}">id?</text>`;
  }
  return out;
}

// ------------------------------------------------------------ Inspector (B5)
function renderInspector() {
  if (!selection || !session) { inspector.show(false); return; }
  inspector.show(true);
  const s = session.state;

  if (selection.kind === 'node') {
    const v = selection.id;
    const isHole = mode === 'ring' ? v === s.config.black_hole : (s.holes || []).includes(v);
    const isVisited = Boolean(s.visited?.[v]);
    const isHome = mode === 'ring' ? v === 0 : (s.initial_positions || []).includes(v);
    const chipDot = showHole && isHole ? 'dot-hole' : isVisited ? 'dot-safe' : 'dot-unknown';
    const chipText = showHole && isHole ? 'Black/Gray hole' : isVisited ? 'Safe' : 'Unexplored';
    inspector.title(`Node v${v}`, `<span class="chip"><i class="dot ${chipDot}"></i>${chipText}</span>`);

    const idRows = [['Vertex', `v${v}${isHome ? ' (home/start)' : ''}`]];
    if (showHole) {
      const holeLabel = isHole
        ? (mode === 'graph' && s.config.hole_kind?.kind === 'gray'
          ? `Gray hole (${s.hole_active ? 'active' : 'dormant'})`
          : 'Black hole')
        : 'Safe vertex';
      idRows.push(['Ground truth', `${holeLabel} <span class="observer-tag">observer</span>`]);
    } else {
      idRows.push(['Hazard status', 'Hidden (press B to reveal observer truth)']);
    }
    inspector.rows('identity', idRows);

    const layout = getLayout();
    const p = layout[v] || [0, 0];
    inspector.rows('position', [
      ['Topology', mode === 'ring' ? `Ring (n=${s.config.nodes})` : `${s.topology} (n=${s.nodes})`],
      ['Coordinates', `${p[0].toFixed(2)}, ${p[1].toFixed(2)}`],
    ]);

    if (mode === 'ring') {
      const msgs = (s.board || []).filter((m) => m.node === v);
      const here = s.agents.filter((a) => a.alive && a.node === v);
      inspector.rows('view', [
        ['Port 0 (CW)', `v${(v + 1) % s.config.nodes} (${s.edges[v]})`],
        ['Port 1 (CCW)', `v${(v + s.config.nodes - 1) % s.config.nodes} (${s.edges[(v + s.config.nodes - 1) % s.config.nodes]})`],
        ['Agents here', here.length ? here.map((a) => aid(a.id)).join(', ') : 'None'],
      ]);
      const wbHtml = msgs.length
        ? `<div class="wb-list">${msgs.slice(-12).reverse().map((m) =>
          `<div class="wb-msg ${esc(m.kind)}"><small>${aid(m.agent)} · R${m.round} · E${m.event + 1}</small>${esc(m.text)}</div>`).join('')}</div>`
        : 'Empty whiteboard';
      inspector.rows('memory', [['Whiteboard', `${msgs.length} record(s)`], ['Records', wbHtml]]);
      inspector.rows('next', [['Certified?', s.inferred_hole === v ? 'Yes (certified hole)' : 'Not certified']]);
      inspector.caption(`Node v${v} local ports & whiteboard`);
      inspector.why(
        msgs.length
          ? `Honest agents read only these ${msgs.length} attributed whiteboard record(s) when visiting v${v}; omissions leave no trace.`
          : null,
        'Whiteboard inspection',
        'No records written at this node yet.',
      );
    } else {
      const board = s.boards[v];
      const inc = s.edges.filter((e) => e.u === v || e.v === v);
      const here = s.agents.filter((a) => a.node === v && (a.alive || a.crashed));
      inspector.rows('view', [
        ['Degree', String(inc.length)],
        ['Ports', inc.map((e) => {
          const pIdx = e.u === v ? e.port_u : e.port_v;
          const nbr = e.u === v ? e.v : e.u;
          const mark = board?.ports?.[pIdx]?.kind || 'unexplored';
          return `p${pIdx}→v${nbr} (${mark})`;
        }).join(', ') || '—'],
        ['Agents here', here.length ? here.map((a) => aid(a.id)).join(', ') : 'None'],
      ]);
      const memRows = [['Comm model', s.config.comm]];
      if (s.config.comm === 'whiteboard' && board) {
        memRows.push(['WB version', String(board.version)]);
        memRows.push(['Safe known', `${board.safe_nodes.length} nodes`]);
        if (board.note) memRows.push(['Note', esc(JSON.stringify(board.note))]);
      } else if (s.config.comm === 'tokens') {
        const pt = (board?.port_tokens || []).map((c, idx) => (c > 0 ? `p${idx}:${c}` : null)).filter(Boolean).join(', ');
        memRows.push(['Node tokens', String(board?.node_tokens || 0)]);
        memRows.push(['Port tokens', pt || 'None']);
      } else {
        memRows.push(['Node memory', 'None (F2F only)']);
      }
      inspector.rows('memory', memRows);
      const blCount = inc.filter((e) => e.black_link).length;
      inspector.rows('next', [
        ['Available edges', `${inc.filter((e) => e.available).length} / ${inc.length}`],
        ['Black links', showHole ? `${blCount} <span class="observer-tag">observer</span>` : 'Hidden (press B)'],
      ]);
      inspector.caption(`Node v${v} incident ports (${s.config.comm})`);
      inspector.why(
        `Agents arriving at v${v} see degree ${inc.length} and local ${s.config.comm} state; honest decisions never read the observer hazard map.`,
        'Local node view',
      );
    }
    drawInspectorInset({ kind: 'node', id: v });
    return;
  }

  if (selection.kind === 'agent') {
    const a = s.agents[selection.id];
    if (!a) { inspector.show(false); return; }
    const isByzVis = showFaults && a.byzantine;
    const dotCls = a.crashed || !a.alive ? 'dot-crash' : isByzVis ? 'dot-byzantine' : 'dot-idle';
    const statusTxt = a.crashed ? 'Crashed' : !a.alive ? 'Lost' : (isByzVis ? 'Byzantine' : 'Alive');
    inspector.title(`Agent ${aid(a.id)}`, `<span class="chip"><i class="dot ${dotCls}"></i>${statusTxt}</span>`);

    const idRows = [['ID', aid(a.id)], ['Role', esc(a.role || 'agent')]];
    if (showFaults) {
      const faultLbl = a.crashed ? 'Crash fault' : a.strong_byzantine ? 'Strong Byzantine (forges IDs)' : a.byzantine ? 'Weak Byzantine (message lies)' : 'Honest';
      idRows.push(['Fault truth', `${faultLbl} <span class="observer-tag">observer</span>`]);
    } else {
      idRows.push(['Fault truth', 'Hidden (enable Show faults)']);
    }
    inspector.rows('identity', idRows);

    inspector.rows('position', [
      ['Current node', a.alive ? `v${a.node}` : `Lost at v${a.node}`],
      ['Alive', a.alive ? 'Yes' : 'No'],
    ]);

    if (mode === 'ring') {
      const seenCount = (a.seen || []).filter(Boolean).length;
      const move = (s.next_moves || []).find((m) => m.agent === a.id);
      inspector.rows('view', [
        ['Safe nodes seen', `${seenCount} / ${s.config.nodes - 1}`],
        ['Current WB', `${(s.board || []).filter((m) => m.node === a.node).length} records at v${a.node}`],
      ]);
      inspector.rows('memory', [
        ['Walk step', esc(a.walk_step ?? a.role ?? '—')],
        ['Known hole', a.known_hole !== null ? `v${a.known_hole}` : 'Unknown'],
        ['Evidence IDs', (a.evidence || []).length ? a.evidence.map(aid).join(', ') : 'None'],
      ]);
      inspector.rows('next', [
        ['Next move', move ? `v${move.from} → v${move.to}` : 'Wait / stay'],
        ['Patrol port', String(a.patrol_port ?? '—')],
      ]);
      inspector.caption(`${aid(a.id)} local ring knowledge`);
      inspector.why(
        a.known_hole !== null
          ? `${aid(a.id)} certified v${a.known_hole} purely from local whiteboard evidence and now patrols the safe path.`
          : move
            ? `${aid(a.id)} follows protocol phase "${PHASES[s.operation] || s.operation}" and moves v${move.from} → v${move.to}.`
            : `${aid(a.id)} waits at v${a.node} in phase "${PHASES[s.operation] || s.operation}".`,
        'Protocol decision',
      );
    } else {
      const modeKind = a.mode?.kind || 'explore';
      inspector.rows('view', [
        ['Own safe nodes', `${(a.own_safe_nodes || []).length} / ${s.nodes}`],
        ['Trusted safe', `${(a.safe_nodes || []).length} nodes, ${(a.safe_edges || []).length} edges`],
      ]);
      inspector.rows('memory', [
        ['Cautious mode', esc(modeKind.replace(/_/g, ' '))],
        ['Moves / Tokens', `${a.moves} moves · ${a.tokens} tokens`],
        ['Known holes', a.known_holes ? a.known_holes.map((h) => `v${h}`).join(', ') || 'None' : 'Undecided'],
        ['Known black links', a.known_black_links ? a.known_black_links.map(([u, v]) => `(${u},${v})`).join(', ') || 'None' : 'Undecided'],
      ]);
      inspector.rows('next', [
        ['Wait streak', String(a.wait_streak || 0)],
        ['Suspected gray', (a.suspected_gray || []).map((g) => `v${g}`).join(', ') || 'None'],
      ]);
      inspector.caption(`${aid(a.id)} local graph knowledge`);
      const whyMsg = a.death_cause
        ? `Stopped: ${JSON.stringify(a.death_cause)} (observer record).`
        : modeKind === 'probe_return'
          ? `Cautious walk Rule 1: returning to v${a.mode.from_node} via port ${a.mode.return_port} to mark the probed link safe.`
          : modeKind === 'done'
            ? `Terminated after deducing the hazard set from local exploration and ${s.config.comm}.`
            : `Exploring via pure decide_honest() using only local memory and ${s.config.comm}; completely blind to hidden hazards.`;
      inspector.why(whyMsg, 'Cautious walk & local knowledge');
    }
    drawInspectorInset({ kind: 'agent', id: a.id });
  }
}

function drawInspectorInset(sel) {
  const canvas = inspector.inset;
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth || 220;
  const h = canvas.clientHeight || 92;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  ctx.scale(dpr, dpr);
  const t = themePalette;
  ctx.fillStyle = t.bg || 'transparent';
  ctx.fillRect(0, 0, w, h);

  const s = session.state;
  const center = sel.kind === 'node' ? sel.id : s.agents[sel.id]?.node ?? 0;
  const cx = w / 2, cy = h / 2, rad = Math.min(w, h) * 0.34;

  // Gather incident neighbors
  let nbrs = [];
  if (mode === 'ring') {
    const n = s.config.nodes;
    nbrs = [
      { port: 0, to: (center + 1) % n, state: s.edges[center] },
      { port: 1, to: (center + n - 1) % n, state: s.edges[(center + n - 1) % n] },
    ];
  } else {
    nbrs = (s.edges || [])
      .filter((e) => e.u === center || e.v === center)
      .slice(0, 8)
      .map((e) => ({
        port: e.u === center ? e.port_u : e.port_v,
        to: e.u === center ? e.v : e.u,
        state: e.available ? e.state : 'absent',
      }));
  }

  ctx.font = '600 10px ui-monospace, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  nbrs.forEach((nb, i) => {
    const a = (i * 2 * Math.PI) / Math.max(1, nbrs.length) - (nbrs.length === 2 ? 0 : Math.PI / 2);
    const nx = cx + Math.cos(a) * rad * 1.45;
    const ny = cy + Math.sin(a) * rad;
    ctx.beginPath();
    ctx.strokeStyle = nb.state === 'safe' ? t.edgeSafe : nb.state === 'dangerous' ? t.edgeDanger : nb.state === 'suspected' ? t.edgeSuspect : t.edgeNeutral;
    ctx.lineWidth = nb.state === 'safe' ? 2.2 : 1.6;
    ctx.setLineDash(nb.state === 'safe' ? [] : [4, 3]);
    ctx.moveTo(cx, cy);
    ctx.lineTo(nx, ny);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.beginPath();
    ctx.arc(nx, ny, 9, 0, Math.PI * 2);
    ctx.fillStyle = t.surface;
    ctx.fill();
    ctx.strokeStyle = t.border;
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.fillStyle = t.text2;
    ctx.fillText(`v${nb.to}`, nx, ny);
  });

  ctx.beginPath();
  ctx.arc(cx, cy, 13, 0, Math.PI * 2);
  ctx.fillStyle = sel.kind === 'agent' ? t.idle : t.surface;
  ctx.fill();
  ctx.strokeStyle = t.accent;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fillStyle = sel.kind === 'agent' ? t.surface : t.text;
  ctx.fillText(sel.kind === 'agent' ? aid(sel.id) : `v${center}`, cx, cy);
}

// ------------------------------------------------------------ Caption, HUD, Brief, Legend, Logs
function renderCaption() {
  const el = $('turn_caption');
  const s = session.state;

  if (mode === 'ring') {
    const eventKey = `${s.round}:${session.transitions.length}`;
    if (choiceEvent !== eventKey) {
      choices.clear();
      for (const p of s.pending) {
        const rec = session.transitions[session.cursor]?.find((d) => d.agent === p.agent);
        let action = rec?.action;
        if (!action) { try { action = session.resolve(p); } catch { action = 'silence'; } }
        choices.set(p.agent, action);
      }
      choiceEvent = eventKey;
    }
    const interactivePause = s.pending.length > 0 && settings.values.control_mode === 'interactive' && session.cursor === session.transitions.length;
    const showCaption = interactivePause || beatIndex > 0 || isPerTurnSpeed();
    el.hidden = !showCaption;
    el.classList.toggle('adversary-active', interactivePause);
    if (!showCaption) return;

    const beatHtml = `<div class="beat-bar">${BEATS.map((b, i) => `<span class="beat-pill ${beatIndex === i + 1 ? 'active' : ''}">${i + 1}. ${b}</span>`).join('')}</div>`;
    const moves = (s.next_moves || []).map((m) => `${aid(m.agent)}: v${m.from} → v${m.to}`).join('; ');
    const head = interactivePause
      ? `Writing opportunity · Event ${s.event + 1} (Round ${s.round + 1})`
      : `Round ${s.round} · ${PHASES[s.operation] || s.operation}`;
    const body = s.phase === 'done'
      ? 'All agents destroyed; no surviving certificate.'
      : beatIndex === 1
        ? `Acting: ${[...new Set([...s.pending.map((p) => aid(p.agent)), ...(s.next_moves || []).map((m) => aid(m.agent))])].join(', ') || 'Guards assess home board'}.`
        : beatIndex === 2
          ? `Reading local whiteboards (${s.board.length} total records across the ring). Honest agents are blind to the observer marker.`
          : beatIndex === 3
            ? (moves ? `Next move intent: ${moves}.` : 'Holding position while evaluating local records.')
            : (moves ? `Active group: ${s.active_group}. ${moves}.` : `Active group: ${s.active_group}.`);

    let choicesHtml = '';
    if (interactivePause) {
      choicesHtml = `<div class="decision-choices">${s.pending.map((p) =>
        `<fieldset class="decision-agent"><legend>${aid(p.agent)} at v${p.node} <span class="observer-tag">adversary</span></legend><div class="choice-row">${ACTIONS.map((action) => {
          const port = action === 'false0' ? 0 : 1;
          const allowed = p.allowed.includes(action);
          return `<button type="button" class="choice-btn" data-choice-agent="${p.agent}" data-choice="${action}" aria-pressed="${choices.get(p.agent) === action}" ${allowed ? '' : 'disabled'}><span>${actionLabel(action)}</span><small>${action === 'silence' ? 'No record' : `v${p.targets[port]}${allowed ? '' : ' · actual BH'}`}</small></button>`;
        }).join('')}</div></fieldset>`).join('')}</div>
        <div class="caption-actions"><button type="button" class="btn primary small" data-action="commit">Write &amp; continue</button><span class="sub">Choices branch replay from this round.</span></div>`;
    }
    el.innerHTML = `${beatHtml}<div class="cap-head">${esc(head)}</div><div class="cap-body">${esc(body)}</div>${choicesHtml}`;
    return;
  }

  // General-graph BHS caption
  const showCap = beatIndex > 0 || isPerTurnSpeed() || s.step > 0;
  el.hidden = !showCap;
  el.classList.remove('adversary-active');
  if (!showCap) return;
  const beatHtml = `<div class="beat-bar">${BEATS.map((b, i) => `<span class="beat-pill ${beatIndex === i + 1 ? 'active' : ''}">${i + 1}. ${b}</span>`).join('')}</div>`;
  const last = s.last_events || [];
  const head = `Step ${s.step} · ${s.topology.toUpperCase()} (${s.config.timing}, ${s.config.comm})`;
  const body = last.length
    ? last.slice(0, 3).map(describeGraphEvent).join(' · ')
    : s.outcome === 'solved'
      ? `Solved! Honest survivors deduced hazards using ${s.config.comm}.`
      : 'Ready to explore. Honest agents are strictly blind to hidden holes and black links.';
  el.innerHTML = `${beatHtml}<div class="cap-head">${esc(head)}</div><div class="cap-body">${esc(body)}</div>`;
}

$('turn_caption').addEventListener('click', guarded((e) => {
  const cBtn = e.target.closest('[data-choice]');
  if (cBtn && !cBtn.disabled) {
    choices.set(Number(cBtn.dataset.choiceAgent), cBtn.dataset.choice);
    renderCaption();
    return;
  }
  if (e.target.closest('[data-action="commit"]') && mode === 'ring' && session) {
    pause();
    const ev = session.state.event;
    const decisions = session.state.pending.map((p) => ({ agent: p.agent, action: choices.get(p.agent) }));
    session.advance(decisions);
    for (const d of decisions) {
      const k = ruleKey(ev, d.agent);
      if (session.overrides.has(k)) session.overrides.set(k, { event: ev, ...d });
    }
    render();
  }
}));

function describeGraphEvent(ev) {
  switch (ev.kind) {
    case 'probe_start': return `${aid(ev.agent)} probes p${ev.port} from v${ev.from}${ev.is_gray_probe ? ' (gray re-probe)' : ''}`;
    case 'move_safe': return `${aid(ev.agent)} traverses safe edge v${ev.from}→v${ev.to}`;
    case 'probe_return_complete': return `${aid(ev.agent)} completes cautious return v${ev.from}→v${ev.to} (p${ev.safe_port} safe)`;
    case 'destroyed': return `${aid(ev.agent)} destroyed (${ev.cause?.kind || 'hazard'}) [observer]`;
    case 'crashed': return `${aid(ev.agent)} crashed at v${ev.node} [observer]`;
    case 'temporal_delay': return `${aid(ev.agent)} delayed at v${ev.node} p${ev.port} (temporal edge absent)`;
    case 'gray_hole_pass': return `${aid(ev.agent)} passed dormant gray hole v${ev.node} [observer]`;
    case 'f2f_exchange': return `F2F exchange at v${ev.node} (${ev.agents.map(aid).join(', ')})`;
    case 'token_placed': return `${aid(ev.agent)} placed token at v${ev.node} p${ev.port}`;
    case 'token_picked': return `${aid(ev.agent)} picked token at v${ev.node} p${ev.port}`;
    case 'byzantine_action': return `${aid(ev.agent)} Byzantine${ev.forged_id !== null ? ` (forged ${aid(ev.forged_id)})` : ''}: ${ev.detail}`;
    case 'terminated': return `${aid(ev.agent)} terminated: holes [${ev.holes.map((h) => `v${h}`).join(',')}]`;
    default: return ev.kind;
  }
}

function renderHud() {
  const s = session.state;
  if (mode === 'ring') {
    $('hud_unit').textContent = 'Round';
    $('hud_time').textContent = String(s.round);
    const ended = s.phase === 'done';
    const patrol = s.phase === 'patrol';
    $('hud_status').textContent = ended ? 'All lost' : patrol ? `Patrol #${s.patrol_cycles}` : PHASES[s.operation] || s.operation;
    $('hud_status').className = `hud-status${ended || patrol ? ' ended' : ''}`;
    const safeVisited = s.visited.filter(Boolean).length;
    const safeTotal = s.config.nodes - 1;
    $('hud_safe').textContent = `${safeVisited} / ${safeTotal}`;
    $('hud_bar').style.width = `${Math.round((safeVisited / Math.max(1, safeTotal)) * 100)}%`;
    $('hud_alive').textContent = `${s.agents.filter((a) => a.alive).length} / ${s.config.agents}`;
    $('hud_losses').textContent = String(s.agents.filter((a) => !a.alive).length);
    $('hud_hazards').textContent = `${s.edges.filter((e) => e === 'dangerous').length} / 2`;
    $('hud_gray_row').hidden = true;
    if (s.config.algorithm === 'timed_scouts') {
      $('hud_evidence').innerHTML = s.inferred_hole === null
        ? `Testing <b>v${s.depth}</b> · ${s.receipts.length} RETURN_OK receipt(s)`
        : `Certified <b>BH v${s.inferred_hole}</b> (0 receipts after ${s.config.fault_bound + 1} slots)`;
    } else {
      const ev = (s.support || []).flatMap((ids, node) => (ids.length ? [{ ids, node }] : []));
      $('hud_evidence').innerHTML = ev.length
        ? ev.map(({ ids, node }) => `<b>v${node}</b>: ${ids.map(aid).join(', ')} (${ids.length}/2 IDs)`).join(' · ')
        : 'No two-ID trail evidence yet.';
    }
    return;
  }

  $('hud_unit').textContent = s.config.timing === 'sync' ? 'Round' : 'Step';
  $('hud_time').textContent = String(s.step);
  $('hud_status').textContent = session.replayLimited ? 'REPLAY LIMIT' : s.outcome.toUpperCase();
  $('hud_status').className = `hud-status${session.done ? ' ended' : ''}`;
  const safeVisited = s.visited.filter(Boolean).length;
  const safeTotal = Math.max(1, s.nodes - s.holes.length);
  $('hud_safe').textContent = `${safeVisited} / ${safeTotal}`;
  $('hud_bar').style.width = `${Math.min(100, Math.round((safeVisited / safeTotal) * 100))}%`;
  const alive = s.agents.filter((a) => a.alive && !a.crashed).length;
  $('hud_alive').textContent = `${alive} / ${s.agents.length}`;
  $('hud_losses').textContent = String(s.agents.length - alive);
  const discH = s.summary.discovered_holes.length;
  const discB = s.summary.discovered_black_links.length;
  const totalHaz = s.holes.length + s.black_links.length;
  $('hud_hazards').textContent = `${discH + discB} / ${totalHaz}`;

  const isGray = s.config.hole_kind?.kind === 'gray';
  $('hud_gray_row').hidden = !isGray || !showHole;
  if (isGray && showHole) {
    $('hud_gray').innerHTML = `<span class="hud-gray-pill ${s.hole_active ? 'active' : 'dormant'}">${s.hole_active ? 'active' : 'dormant'}</span>`;
  }
  const m = s.metrics;
  $('hud_evidence').innerHTML = s.outcome === 'solved'
    ? `<b>Solved:</b> ${s.summary.discovered_holes.map((h) => `v${h}`).join(', ') || s.summary.discovered_black_links.map(([u, v]) => `(${u},${v})`).join(', ')}`
    : `Moves: <b>${s.summary.total_moves}</b> · WB ${m.whiteboard_writes} · F2F ${m.f2f_exchanges} · Tok ${m.token_placements}`;
}

function renderBrief() {
  const el = $('model_notes');
  const algoMeta = ALGORITHMS.find((a) => a.id === algoSel.value) || ALGORITHMS[0];
  const s = session.state;
  const folded = el.classList.contains('folded');
  const chips = mode === 'ring'
    ? [
        `<span class="chip-tag locked">Ring (n=${s.config.nodes})</span>`,
        `<span class="chip-tag locked">Sync</span>`,
        `<span class="chip-tag locked">Whiteboard</span>`,
        `<span class="chip-tag">f ≤ ${s.config.fault_bound}</span>`,
      ]
    : [
        `<span class="chip-tag">${esc(s.topology)} (n=${s.nodes})</span>`,
        `<span class="chip-tag">${esc(s.config.timing)}</span>`,
        `<span class="chip-tag">${esc(s.config.comm)}</span>`,
        `<span class="chip-tag">${esc(s.summary.dynamics)}</span>`,
        `<span class="chip-tag">${esc(s.config.hole_kind.kind)} hole</span>`,
      ];

  let stagesHtml = '';
  if (mode === 'ring') {
    let cards = [];
    if (s.config.algorithm === 'timed_scouts') {
      cards = [
        { b: `${s.config.fault_bound + 1} Scouts`, s: `A1–A${s.config.fault_bound + 1}`, sm: s.phase === 'patrol' ? 'Done' : `Slot: A${Math.min(s.scout + 1, s.config.fault_bound + 1)}`, cur: s.phase !== 'patrol' },
        { b: `${s.config.fault_bound + 1} Guards`, s: `A${s.config.fault_bound + 2}–A${s.config.agents}`, sm: s.phase === 'patrol' ? 'Patrolling' : 'At home', cur: s.phase === 'patrol' },
        { b: `Depth v${s.depth}`, s: `${s.receipts.length} receipts`, sm: `n = ${s.config.nodes}`, cur: false },
      ];
    } else if (s.config.algorithm === 'one_two_two') {
      cards = [
        { b: '1 · A1', s: 'Solo', sm: s.stage === 0 ? 'Active' : 'Interrupted', cur: s.stage === 0 && s.phase !== 'patrol' },
        { b: '2 · P1', s: 'A2, A3', sm: s.pair_released[0] === null ? 'At home' : `R${s.pair_released[0]}`, cur: s.stage === 1 && s.phase !== 'patrol' },
        { b: '2 · P2', s: 'A4, A5', sm: s.pair_released[1] === null ? 'At home' : `R${s.pair_released[1]}`, cur: s.stage === 2 && s.phase !== 'patrol' },
      ];
    } else {
      cards = s.agents.map((a) => ({ b: aid(a.id), s: a.walk_step || a.role, sm: `Launch R${a.release_round}`, cur: a.alive && a.walk_step !== 'waiting' }));
    }
    stagesHtml = `<div class="stage-cards">${cards.map((c) => `<div class="stage-card ${c.cur ? 'current' : ''}"><b>${esc(c.b)}</b><span>${esc(c.s)}</span><small>${esc(c.sm)}</small></div>`).join('')}</div>`;
  }

  el.innerHTML = `<button type="button" class="brief-head" aria-expanded="${!folded}"><span class="chev">${icon('chevron', 14)}</span><span class="brief-name">${esc(algoMeta.short)}</span><span class="brief-count">${mode === 'ring' ? `n=${s.config.nodes} · ${s.config.agents} agents` : `${s.topology} · ${s.agents.length} agents`}</span></button>`
    + `<div class="brief-body"${folded ? ' hidden' : ''}><p class="brief-rule">${esc(algoMeta.brief)}</p><div class="brief-chips">${chips.join('')}</div>${stagesHtml}</div>`;
}

$('model_notes').addEventListener('click', (e) => {
  if (!e.target.closest('.brief-head')) return;
  const el = $('model_notes');
  el.classList.toggle('folded');
  renderBrief();
  requestAnimationFrame(syncPanels);
});

function renderLegend() {
  const s = session.state;
  const safeNodes = s.visited.filter(Boolean).length;
  const aliveAgents = s.agents.filter((a) => a.alive && !a.crashed).length;
  const byzCount = s.agents.filter((a) => a.byzantine).length;
  const deadCount = s.agents.length - aliveAgents;
  const items = [
    `<span class="item"><i class="dot dot-safe"></i>Safe <span class="count">${safeNodes}</span></span>`,
    `<span class="item"><i class="dot dot-unknown"></i>Unexplored</span>`,
    `<span class="item"><i class="dot dot-suspect"></i>Probing / Suspect</span>`,
    `<span class="item"><i class="dot dot-danger"></i>Certified danger</span>`,
    `<span class="item"><i class="dot dot-idle"></i>Honest <span class="count">${aliveAgents}</span></span>`,
  ];
  if (showFaults && byzCount > 0) items.push(`<span class="item"><i class="dot dot-byzantine"></i>Byzantine <span class="count">${byzCount}</span></span>`);
  if (deadCount > 0) items.push(`<span class="item"><i class="dot dot-crash"></i>Lost/Crash <span class="count">${deadCount}</span></span>`);
  if (showHole) items.push(`<span class="item"><i class="dot dot-hole"></i>Hole <span class="observer-tag">obs</span></span>`);
  if (mode === 'graph' && s.config.comm === 'tokens') items.push(`<span class="item"><i class="dot dot-pebble"></i>Token</span>`);
  $('legend').innerHTML = items.join('');
}

function renderTimeline() {
  const max = mode === 'ring' ? session.transitions.length : session.maxCursor;
  const cur = session.cursor;
  $('timeline_range').max = max;
  $('timeline_range').value = cur;
  $('timeline_range').disabled = max === 0;
  $('step_back').disabled = cur === 0;
  const unit = mode === 'ring' || session.state.config.timing === 'sync' ? 'Round' : 'Step';
  $('timeline_label').textContent = `${unit} ${cur} / ${max}`;

  // Temporal presence strip (B8)
  const strip = $('presence_strip');
  if (mode === 'graph' && session.state.config.dynamics?.kind !== 'static' && session.state.edges.length > 0) {
    const edge = session.state.edges.find((e) => e.id === selectedEdgeId) || session.state.edges[0];
    const start = session.state.presence_window_start || 0;
    strip.hidden = false;
    strip.innerHTML = `<span>Edge (${edge.u},${edge.v})</span><div class="presence-cells">${session.edgePresence(edge).map((ok, i) =>
      `<span class="presence-cell ${ok ? '' : 'absent'} ${start + i === session.state.rounds ? 'now' : ''}" title="Round ${start + i}: ${ok ? 'present' : 'absent'}"></span>`).join('')}</div>`;
  } else {
    strip.hidden = true;
  }
}

function renderLogs() {
  const s = session.state;
  if (mode === 'ring') {
    $('event_log').innerHTML = (s.log || []).slice(-120).reverse().map((l) =>
      `<div class="log-row ${esc(l.kind)}"><span class="log-round">R${String(l.round).padStart(3, '0')}</span><span class="log-kind">${esc(l.kind)}</span><span>${esc(l.text)}</span></div>`).join('')
      || '<p class="sub">No events logged yet.</p>';
    const rows = new Map((s.decisions || []).map((d) => [ruleKey(d.event, d.agent), { ...d, recorded: true }]));
    for (const [k, r] of session.overrides) rows.set(k, { ...rows.get(k), ...r, override: true });
    $('schedule_list').innerHTML = rows.size
      ? [...rows.values()].slice(-80).sort((a, b) => a.event - b.event || a.agent - b.agent).map((row) =>
        `<div class="schedule-row"><span><small>EVENT ${row.event + 1} · ${aid(row.agent)}${row.recorded ? ` · R${row.round}` : ''}</small><br>${actionLabel(row.action)}${row.override ? ' · override' : ''}</span>${row.override ? `<button type="button" class="btn small" data-remove-event="${row.event}" data-remove-agent="${row.agent}" aria-label="Remove override">${icon('close', 13)}</button>` : ''}</div>`).join('')
      : '<p class="sub">No overrides scheduled.</p>';
  } else {
    $('event_log').innerHTML = (s.events || []).slice(-120).reverse().map((ev) => {
      const k = ev.kind === 'destroyed' || ev.kind === 'crashed' ? 'loss' : ev.kind === 'terminated' ? 'proof' : ev.kind === 'byzantine_action' ? 'byzantine' : 'move';
      return `<div class="log-row ${k}"><span class="log-round">S${String(ev.step ?? 0).padStart(3, '0')}</span><span class="log-kind">${esc(ev.kind.replace(/_/g, ' '))}</span><span>${esc(describeGraphEvent(ev))}</span></div>`;
    }).join('') || '<p class="sub">No events logged yet.</p>';
  }
}

function render() {
  if (!session) return;
  renderGraph();
  renderHud();
  renderBrief();
  renderLegend();
  renderTimeline();
  renderCaption();
  renderInspector();
  renderLogs();
  const s = session.state;
  const ended = isSessionEnded();
  const interactiveWait = mode === 'ring' && s.pending.length > 0 && settings.values.control_mode === 'interactive' && session.cursor === session.transitions.length;
  $('step_event').disabled = ended || interactiveWait;
  $('step_time').disabled = ended || interactiveWait;
  $('play').disabled = false;
  if (ended && appState === 'running') { pause(); appState = 'ended'; host.update('end'); }
  if (suite?.active) lockSuite(true);
}

// ------------------------------------------------------------ Playback & 4-Beat Stepping
function stepFine() {
  if (!session || isSessionEnded()) return;
  if (mode === 'ring') session.advance();
  else session.advance();
  if (isSessionEnded()) appState = 'ended';
  render();
  host.update(isSessionEnded() ? 'end' : 'update');
}

function stepCoarse() {
  if (!session || isSessionEnded()) return;
  if (mode === 'ring') session.advance();
  else session.advanceRound();
  if (isSessionEnded()) appState = 'ended';
  render();
  host.update(isSessionEnded() ? 'end' : 'update');
}

function tick() {
  if (!running || !session) return;
  if (mode === 'ring') {
    const waiting = session.state.pending.length > 0 && settings.values.control_mode === 'interactive' && session.cursor === session.transitions.length;
    if (waiting || session.state.phase === 'done') { pause(); render(); return; }
  } else if (session.done) {
    if (link.loop) { createRun(); play(); return; }
    pause(); appState = 'ended'; render(); host.update('end'); return;
  }

  if (isPerTurnSpeed()) {
    // 4-beat per-turn animation: 1 Who -> 2 Look -> 3 Decide -> 4 Move (advance)
    if (beatIndex < 3) {
      beatIndex++;
      renderGraph();
      renderCaption();
      timer = setTimeout(guarded(tick), currentDelayMs());
      return;
    }
    beatIndex = 4;
    if (mode === 'ring') session.advance();
    else session.advance();
    render();
    if (mode === 'ring' && (session.state.phase === 'done' || session.state.patrol_cycles >= stopAtPatrolCycle)) {
      if (link.loop) { timer = setTimeout(() => { createRun(); play(); }, 800); return; }
      pause(); appState = 'ended'; host.update('end'); return;
    }
    if (mode === 'graph' && session.done) {
      if (link.loop) { timer = setTimeout(() => { createRun(); play(); }, 800); return; }
      pause(); appState = 'ended'; host.update('end'); return;
    }
    beatIndex = 0;
    timer = setTimeout(guarded(tick), currentDelayMs());
    return;
  }

  beatIndex = 0;
  if (mode === 'ring') session.advance();
  else session.advance();
  render();
  if (mode === 'ring' && (session.state.phase === 'done' || session.state.patrol_cycles >= stopAtPatrolCycle)) {
    if (link.loop) { timer = setTimeout(() => { createRun(); play(); }, 600); return; }
    pause(); appState = 'ended'; host.update('end'); return;
  }
  if (mode === 'graph' && session.done) {
    if (link.loop) { timer = setTimeout(() => { createRun(); play(); }, 600); return; }
    pause(); appState = 'ended'; host.update('end'); return;
  }
  timer = setTimeout(guarded(tick), currentDelayMs());
}

function play() {
  if (!session) return;
  if (isSessionEnded()) createRun();
  if (running) { pause(); return; }
  if (mode === 'ring') stopAtPatrolCycle = session.state.patrol_cycles + 1;
  running = true;
  appState = 'running';
  setPlayVisual(true);
  tick();
}

function stepSpeed(delta) {
  const sel = $('playback');
  const idx = SPEED_ORDER.indexOf(sel.value);
  const next = SPEED_ORDER[Math.max(0, Math.min(SPEED_ORDER.length - 1, (idx < 0 ? 2 : idx) + delta))];
  sel.value = next;
  toast(`Speed: ${sel.options[sel.selectedIndex]?.textContent || next}`);
  syncUrl();
}

// ------------------------------------------------------------ Examples Menu
function applyExample(ex) {
  algoSel.value = ex.algorithm;
  applyAlgorithmLocks(ex.algorithm);
  draftFaultAgents = new Set(ex.byzantine || []);
  settings.freeze({});
  settings.apply(ex.settings);
  createRun({ resetCamera: true });
  $('examples_menu').hidden = true;
  $('examples').setAttribute('aria-expanded', 'false');
  toast(`Loaded example: ${ex.title}`);
}

$('examples_menu').innerHTML = EXAMPLES.map((ex) =>
  `<button type="button" class="btn menu-item" role="menuitem" data-example="${ex.id}"><span class="text"><span class="title">${esc(ex.title)}</span><span class="note">${esc(ex.note)}</span></span></button>`).join('');

$('examples').addEventListener('click', () => {
  const menu = $('examples_menu');
  const open = menu.hidden;
  menu.hidden = !open;
  $('export_menu').hidden = true;
  $('examples').setAttribute('aria-expanded', String(open));
  if (open) {
    const r = $('examples').getBoundingClientRect();
    menu.style.left = `${Math.min(window.innerWidth - 260, Math.max(8, r.left))}px`;
    menu.style.top = `${r.bottom + 6}px`;
    menu.style.right = 'auto';
    menu.style.bottom = 'auto';
  }
});
$('examples_menu').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-example]');
  if (!btn) return;
  const ex = EXAMPLES.find((x) => x.id === btn.dataset.example);
  if (ex) applyExample(ex);
});

// ------------------------------------------------------------ Export, PNG, Share, Embed
const embedDialog = buildEmbedDialog({
  query: (speed) => caseLinkQuery(speed),
  speeds: () => [...$('playback').options].map((o) => [o.value, o.textContent]),
  speed: () => $('playback').value,
}, toast, { frameTitle: 'Black Hole Search simulation' });
renderIcons(document.getElementById('embed_dialog'));

async function exportPng() {
  const svg = $('canvas');
  const rect = svg.getBoundingClientRect();
  const w = Math.max(800, Math.round(rect.width * 2));
  const h = Math.max(600, Math.round(rect.height * 2));
  const clone = svg.cloneNode(true);
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('width', w);
  clone.setAttribute('height', h);
  // Inline computed CSS variables from root so standalone SVG renders identically in light/dark
  const rootStyle = getComputedStyle(document.documentElement);
  const vars = ['--canvas', '--surface-solid', '--border-strong', '--text', '--text-2', '--text-3', '--accent', '--accent-text', '--accent-weak', '--danger', '--s-idle', '--s-moving', '--s-held', '--s-done', '--f-crash', '--f-byzantine', '--e-neutral', '--e-safe', '--e-suspect', '--e-danger', '--e-active', '--n-hole', '--n-home', '--n-pebble', '--c-outline', '--light-1', '--light-5', '--mono', '--font'];
  const varCss = `:root { ${vars.map((k) => `${k}:${rootStyle.getPropertyValue(k).trim()}`).join(';')} }`;
  const styleText = [...document.styleSheets].flatMap((sh) => {
    try { return [...sh.cssRules].map((r) => r.cssText); } catch { return []; }
  }).filter((r) => /\.bhs-/.test(r)).join('\n');
  const styleEl = document.createElementNS('http://www.w3.org/2000/svg', 'style');
  styleEl.textContent = `${varCss}\n${styleText}`;
  clone.prepend(styleEl);

  const xml = new XMLSerializer().serializeToString(clone);
  const blob = new Blob([xml], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = reject;
      i.src = url;
    });
    const out = document.createElement('canvas');
    out.width = w;
    out.height = h;
    const ctx = out.getContext('2d');
    ctx.fillStyle = themePalette.bg || rootStyle.getPropertyValue('--canvas').trim();
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    const pngUrl = out.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = pngUrl;
    a.download = `bhs-${algoSel.value}-step${session.cursor}.png`;
    a.click();
    toast('PNG image exported');
    return pngUrl;
  } finally {
    URL.revokeObjectURL(url);
  }
}

$('export').addEventListener('click', () => {
  const menu = $('export_menu');
  const open = menu.hidden;
  menu.hidden = !open;
  $('examples_menu').hidden = true;
  $('export').setAttribute('aria-expanded', String(open));
});

$('export_menu').addEventListener('click', guarded(async (e) => {
  const item = e.target.closest('[data-export]');
  if (!item) return;
  $('export_menu').hidden = true;
  $('export').setAttribute('aria-expanded', 'false');
  const act = item.dataset.export;
  if (act === 'png') {
    await exportPng();
  } else if (act === 'json') {
    const data = session.export();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = Object.assign(document.createElement('a'), { href: url, download: `bhs-${algoSel.value}-${session.cursor}.json` });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('Run JSON exported');
  } else if (act === 'import') {
    $('import_file').click();
  } else if (act === 'link') {
    const full = `${pageAddress()}?${caseLinkQuery()}`;
    if (await copyText(full)) toast('Link copied to clipboard');
    else toast(full);
  } else if (act === 'embed') {
    embedDialog.open();
  }
}));

$('import_file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  pause();
  try {
    if (file.size > 10_000_000) throw new Error('Run files must be smaller than 10 MB.');
    const data = JSON.parse(await file.text());
    if (data.format === 'ring-bhs-run') {
      const next = Session.import(data);
      session?.dispose();
      mode = 'ring';
      session = next;
      algoSel.value = next.config.algorithm;
      applyAlgorithmLocks(next.config.algorithm);
      draftFaultAgents = new Set(next.config.byzantine);
      settings.apply({ nodes: next.config.nodes, black_hole: String(next.config.black_hole), fault_bound: next.config.fault_bound, launch_gap: next.config.launch_gap, preset: 'custom' });
      markDirty(false);
      renderFaultSlots();
      render();
      toast('Imported ring BHS run');
    } else if (data.format === 'ring-bhs-graph-run') {
      session?.dispose();
      mode = 'graph';
      algoSel.value = 'graph_bhs';
      applyAlgorithmLocks('graph_bhs');
      session = new GraphSession(data.config);
      markDirty(false);
      render();
      toast('Imported general-graph BHS config');
    } else {
      throw new Error('Unrecognised run file format.');
    }
  } catch (err) {
    toast(String(err?.message || err), true);
  }
});

// ------------------------------------------------------------ Exhaustive Verification Suite
function lockSuite(locked) {
  const controls = [...document.querySelectorAll('button, input, select')].filter((el) => !['verify_stop', 'verify_export', 'playback', 'toggle_hole', 'toggle_faults', 'close_verify'].includes(el.id));
  if (locked) {
    lockedControls ??= new Map();
    for (const el of controls) {
      if (!lockedControls.has(el)) lockedControls.set(el, el.disabled);
      el.disabled = true;
    }
    $('verify_stop').disabled = false;
  } else {
    for (const [el, disabled] of lockedControls ?? []) el.disabled = disabled;
    lockedControls = null;
    $('verify_stop').disabled = true;
  }
}

function suiteStatus() {
  if (!suite) return;
  const passed = suite.results.filter((r) => r.passed).length;
  $('verify_progress').max = suite.total;
  $('verify_progress').value = passed;
  const complete = suite.verified && passed === suite.total;
  $('verify_status').textContent = `${complete ? 'PASS — all classes verified.' : `${passed} / ${suite.total} classes verified.`} ${suite.active ? `Autoplay: ${Math.min(suite.tourIndex + 1, suite.total)} / ${suite.total}.` : suite.tourIndex === suite.total ? 'Autoplay complete.' : 'Stopped.'}`;
  const placements = placementCount(suite.f);
  $('verify_coverage').textContent = `n=${suite.nodes}, f≤${suite.f}: ${suite.nodes - 1} holes × ${formatCount(placements)} placements · ${suite.checks.toLocaleString()} transitions · ${formatCount(suite.executions)} histories.`;
  $('verify_results').innerHTML = suite.results.slice(-40).map((r) =>
    `<div class="verify-row ${r.passed ? '' : 'fail'}"><b>${r.passed ? 'PASS' : 'FAIL'} · v${r.black_hole} · ${r.faulty_scouts} faulty scouts</b><span>${r.rounds} rounds · ${r.honest_survivors} honest guards survive</span><small>${formatCount(placementWeight(suite.f, r.faulty_scouts))} placements · ${r.branches} transitions</small></div>`).join('');
  $('verify_export').disabled = !suite.results.length;
}

function stopSuite() {
  if (!suite) return;
  suite.active = false;
  suite.worker?.terminate();
  clearTimeout(suiteTimer);
  suiteTimer = null;
  lockSuite(false);
  render();
  suiteStatus();
}

function tourTick() {
  if (!suite?.active) return;
  try {
    const result = suite.results[suite.tourIndex];
    if (!result) {
      if (suite.verified) { stopSuite(); return; }
      suiteTimer = setTimeout(tourTick, 100);
      return;
    }
    if (!suite.tourStarted) {
      session?.dispose();
      mode = 'ring';
      session = new Session(result.config);
      draftFaultAgents = new Set(result.config.byzantine);
      suite.tourStarted = true;
    }
    const batch = Math.min(2000, Math.max(1, Math.ceil(result.rounds / 45)));
    session.advanceTour(batch);
    render();
    if (session.state.demo_complete) { suite.tourIndex++; suite.tourStarted = false; }
    suiteStatus();
    suiteTimer = setTimeout(tourTick, Math.min(180, currentDelayMs()));
  } catch (err) { stopSuite(); toast(String(err?.message || err), true); }
}

$('verify_start').addEventListener('click', guarded(() => {
  createRun();
  if (mode !== 'ring' || session.config.algorithm !== 'timed_scouts') {
    throw new Error('Select Timed scouts to run the exhaustive verifier.');
  }
  const { nodes, fault_bound: f } = session.config;
  const worker = new Worker(new URL('./verify-worker.js', import.meta.url), { type: 'module' });
  suite = { nodes, f, worker, active: true, verified: false, total: (nodes - 1) * (f + 1), results: [], checks: 0, executions: 0n, tourIndex: 0, tourStarted: false };
  lockSuite(true);
  suiteStatus();
  worker.onmessage = ({ data }) => {
    if (!suite.active) return;
    if (data.type === 'case') {
      suite.results.push(data.result);
      suite.checks += data.result.branches;
      if (data.result.passed) suite.executions += executionCount(data.result);
      suiteStatus();
      if (!data.result.passed) { stopSuite(); toast(data.result.error || 'Verification failed.', true); }
    } else if (data.type === 'complete') {
      suite.verified = true;
      worker.terminate();
      suiteStatus();
    } else if (data.type === 'error' || data.type === 'failed') {
      stopSuite();
      toast(data.error || 'Verification failed.', true);
    }
  };
  worker.onerror = (ev) => { stopSuite(); toast(ev.message || 'Verifier worker failed.', true); };
  worker.postMessage({ nodes, fault_bound: f });
  tourTick();
}));
$('verify_stop').addEventListener('click', stopSuite);
$('verify_export').addEventListener('click', guarded(() => {
  if (!suite) return;
  const data = { format: 'ring-bhs-verification', version: 1, algorithm: 'timed_scouts', nodes: suite.nodes, fault_bound: suite.f, complete: suite.verified, classes_expected: suite.total, proof: 'PROOF.md', results: suite.results };
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: `ring-bhs-proof-n${suite.nodes}-f${suite.f}.json` });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}));

// ------------------------------------------------------------ Event Wiring & Shortcuts
algoSel.addEventListener('change', guarded(() => {
  applyAlgorithmLocks(algoSel.value);
  createRun({ resetCamera: true });
}));
$('play').addEventListener('click', guarded(play));
$('step_event').addEventListener('click', guarded(() => { pause(); stepFine(); }));
$('step_time').addEventListener('click', guarded(() => { pause(); stepCoarse(); }));
$('reset').addEventListener('click', guarded(() => createRun()));
$('playback').addEventListener('change', () => { syncUrl(); if (session) renderCaption(); });
$('toggle_settings').addEventListener('click', () => setSettingsOpen($('settings').hidden));
$('close_settings').addEventListener('click', () => setSettingsOpen(false));
$('defaults').addEventListener('click', guarded(() => {
  draftFaultAgents = new Set([0]);
  settings.reset();
  createRun({ resetCamera: true });
  toast('Settings restored to defaults');
}));
$('log_btn').addEventListener('click', () => setLogOpen($('log_drawer').hidden));
$('close_log').addEventListener('click', () => setLogOpen(false));
$('verify_btn').addEventListener('click', () => setVerifyOpen($('verify_panel').hidden));
$('close_verify').addEventListener('click', () => setVerifyOpen(false));

$('tab_trace').addEventListener('click', () => {
  $('tab_trace').setAttribute('aria-pressed', 'true');
  $('tab_schedule').setAttribute('aria-pressed', 'false');
  $('log_trace_pane').hidden = false;
  $('log_schedule_pane').hidden = true;
});
$('tab_schedule').addEventListener('click', () => {
  $('tab_trace').setAttribute('aria-pressed', 'false');
  $('tab_schedule').setAttribute('aria-pressed', 'true');
  $('log_trace_pane').hidden = true;
  $('log_schedule_pane').hidden = false;
});

$('add_rule').addEventListener('submit', guarded((e) => {
  e.preventDefault();
  if (mode !== 'ring' || !session) return;
  pause();
  session.setOverride({ event: Number($('rule_event').value) - 1, agent: Number($('rule_agent').value), action: $('rule_action').value });
  choiceEvent = '';
  render();
  toast('Adversarial override saved');
}));
$('schedule_list').addEventListener('click', guarded((e) => {
  const btn = e.target.closest('[data-remove-event]');
  if (!btn || mode !== 'ring' || !session) return;
  pause();
  session.removeOverride(Number(btn.dataset.removeEvent), Number(btn.dataset.removeAgent));
  choiceEvent = '';
  render();
}));

$('step_back').addEventListener('click', guarded(() => {
  pause();
  if (session.cursor > 0) { session.seek(session.cursor - 1); choiceEvent = ''; render(); }
}));
$('timeline_range').addEventListener('input', guarded(() => {
  pause();
  session.seek(Number($('timeline_range').value));
  choiceEvent = '';
  render();
}));

$('zoom_in').addEventListener('click', () => zoomBy(1.25));
$('zoom_out').addEventListener('click', () => zoomBy(0.8));
$('fit').addEventListener('click', fitGraph);

function toggleHoleOverlay() {
  showHole = !showHole;
  $('toggle_hole').setAttribute('aria-pressed', String(showHole));
  toast(showHole ? 'Observer overlay: black/gray holes & black links shown' : 'Observer overlay: hazards hidden (agent view)');
  render();
}
function toggleFaultsOverlay() {
  showFaults = !showFaults;
  $('toggle_faults').setAttribute('aria-pressed', String(showFaults));
  toast(showFaults ? 'Observer overlay: fault identities shown' : 'Observer overlay: fault identities hidden');
  render();
}
$('toggle_hole').addEventListener('click', toggleHoleOverlay);
$('toggle_faults').addEventListener('click', toggleFaultsOverlay);

$('fullscreen').addEventListener('click', () => {
  if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
  else document.exitFullscreen?.().catch(() => {});
});
document.addEventListener('fullscreenchange', () => {
  const fs = Boolean(document.fullscreenElement);
  $('fullscreen').setAttribute('aria-pressed', String(fs));
  $('fullscreen').innerHTML = icon(fs ? 'exitFullscreen' : 'fullscreen', 18);
});

// Click & hover on SVG graph (nodes, agents, edges)
function selectTarget(target) {
  const agentEl = target.closest('[data-agent]');
  if (agentEl) {
    selection = { kind: 'agent', id: Number(agentEl.dataset.agent) };
    renderGraph();
    renderInspector();
    requestAnimationFrame(syncPanels);
    return;
  }
  const nodeEl = target.closest('[data-node]');
  if (nodeEl) {
    selection = { kind: 'node', id: Number(nodeEl.dataset.node) };
    renderGraph();
    renderInspector();
    requestAnimationFrame(syncPanels);
    return;
  }
  const edgeEl = target.closest('[data-edge]');
  if (edgeEl) {
    selectedEdgeId = Number(edgeEl.dataset.edge);
    renderGraph();
    renderTimeline();
  }
}

$('canvas').addEventListener('click', (e) => selectTarget(e.target));
$('canvas').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectTarget(e.target); }
});
$('canvas').addEventListener('pointermove', (e) => {
  if (!session) return;
  const s = session.state;
  const agentEl = e.target.closest('[data-agent]');
  if (agentEl) {
    const a = s.agents[Number(agentEl.dataset.agent)];
    if (a) {
      const roleTip = showFaults && a.byzantine ? 'Byzantine <span class="observer-tag">observer</span>' : 'Agent';
      tip.show(`${aid(a.id)} (${roleTip}) · v${a.node}`, e.clientX, e.clientY);
      return;
    }
  }
  const nodeEl = e.target.closest('[data-node]');
  if (nodeEl) {
    const id = Number(nodeEl.dataset.node);
    const isHole = mode === 'ring' ? id === s.config.black_hole : (s.holes || []).includes(id);
    const holeTip = showHole && isHole ? ' · Hole <span class="observer-tag">observer</span>' : '';
    tip.show(`v${id}${holeTip}`, e.clientX, e.clientY);
    return;
  }
  tip.hide();
});
$('canvas').addEventListener('pointerleave', () => tip.hide());

document.addEventListener('click', (e) => {
  if (!$('export_menu').hidden && !e.target.closest('#export_menu, #export')) {
    $('export_menu').hidden = true;
    $('export').setAttribute('aria-expanded', 'false');
  }
  if (!$('examples_menu').hidden && !e.target.closest('#examples_menu, #examples')) {
    $('examples_menu').hidden = true;
    $('examples').setAttribute('aria-expanded', 'false');
  }
});

// Single-table shortcuts via shell.js (in embed mode, only Space works!)
const shortcuts = createShortcuts({
  overlay: $('shortcuts'),
  button: $('help'),
  guard: (e) => {
    if (link.embed && e.key !== ' ') return true;
    return false;
  },
  rows: [
    { label: 'Play / pause', keys: [{ key: ' ', run: guarded(play) }] },
    { label: 'Step one atomic action / write', keys: [{ key: 'ArrowRight', shift: false, run: guarded(() => { pause(); stepFine(); }) }] },
    { label: 'Step one full round', keys: [{ key: 'ArrowRight', shift: true, run: guarded(() => { pause(); stepCoarse(); }) }] },
    { label: 'Step back on timeline', keys: [{ key: 'ArrowLeft', run: guarded(() => { pause(); if (session.cursor > 0) { session.seek(session.cursor - 1); render(); } }) }] },
    { label: 'Reset run with current settings', keys: [{ key: 'r', run: guarded(() => createRun()) }] },
    { label: 'Slower / faster speed', keys: [{ key: '[', run: () => stepSpeed(-1) }, { key: ']', run: () => stepSpeed(1) }] },
    { label: 'Toggle black hole overlay (observer)', keys: [{ key: 'b', run: toggleHoleOverlay }] },
    { label: 'Toggle execution trace & schedule drawer', keys: [{ key: 'l', run: () => setLogOpen($('log_drawer').hidden) }] },
    { label: 'Toggle settings panel', keys: [{ key: 's', run: () => setSettingsOpen($('settings').hidden) }] },
    { label: 'Fit graph in view', keys: [{ key: 'f', shift: false, run: fitGraph }] },
    { label: 'Full screen', keys: [{ key: 'f', shift: true, run: () => $('fullscreen').click() }] },
    { label: 'Zoom in / out', keys: [{ key: '+', run: () => zoomBy(1.25) }, { key: '=', run: () => zoomBy(1.25), hidden: true }, { key: '-', run: () => zoomBy(0.8) }] },
    { label: 'Clean view (hide panels)', keys: [{ key: 'h', run: () => { const on = toggleClean(); toast(on ? 'Clean view (H to restore)' : 'Panels restored'); } }] },
    { label: 'Cycle theme (system / light / dark)', keys: [{ key: 't', run: () => { themeCtrl.cycle(); toast(`Theme: ${themeCtrl.current}`); } }] },
    { label: 'Show this shortcuts list', keys: [{ key: '?', run: () => shortcuts.open(!shortcuts.isOpen) }] },
    { label: 'Close inspector / drawer / dialog', keys: [{ key: 'Escape', always: true, run: () => {
      if (!$('log_drawer').hidden) setLogOpen(false);
      else if (!$('verify_panel').hidden) setVerifyOpen(false);
      else if (selection) { selection = null; inspector.show(false); renderGraph(); }
    } }] },
    { label: 'Pan · click node or agent to inspect', show: 'Drag / Click' },
  ],
});

// Host postMessage API (mm:*) via link-kit.js
const host = hostMessages({
  sim: 'bhs',
  origin: link.origin,
  state: () => ({
    state: appState,
    algorithm: algoSel.value,
    mode,
    round: session ? (mode === 'ring' ? session.state.round : session.state.step) : 0,
    cursor: session?.cursor ?? 0,
    ended: isSessionEnded(),
    outcome: mode === 'ring' ? (session?.state.phase ?? 'ready') : (session?.state.outcome ?? 'running'),
  }),
  methods: {
    play: () => { if (!running) play(); },
    pause: () => pause(),
    step: ({ unit = 'event', count = 1 } = {}) => {
      pause();
      const n = Math.max(1, Math.min(200, Number(count) || 1));
      for (let i = 0; i < n; i++) {
        if (unit === 'round' || unit === 'time') stepCoarse();
        else stepFine();
      }
    },
    reset: () => createRun(),
    set: ({ key, value, settings: batch, algorithm, speed } = {}) => {
      if (algorithm && ALGORITHMS.some((a) => a.id === algorithm)) {
        algoSel.value = algorithm;
        applyAlgorithmLocks(algorithm);
      }
      if (speed && [...$('playback').options].some((o) => o.value === String(speed))) {
        $('playback').value = String(speed);
      }
      if (batch && typeof batch === 'object') settings.apply(batch);
      if (key !== undefined) settings.set(key, value);
      createRun();
    },
  },
});

// Expose standard test handle window.bhs
window.bhs = {
  ready: readyPromise,
  get state() { return appState; },
  settings,
  renderer,
  get session() { return session; },
  get stats() {
    if (!session) return {};
    const s = session.state;
    return mode === 'ring'
      ? { round: s.round, safe: s.visited.filter(Boolean).length, alive: s.agents.filter((a) => a.alive).length, losses: s.agents.filter((a) => !a.alive).length, inferred_hole: s.inferred_hole }
      : { step: s.step, safe: s.visited.filter(Boolean).length, alive: s.agents.filter((a) => a.alive && !a.crashed).length, outcome: s.outcome, topology: s.topology };
  },
  select(target) {
    if (target === null) { selection = null; inspector.show(false); renderGraph(); return; }
    if (typeof target === 'number') selection = { kind: 'node', id: target };
    else if (target && typeof target === 'object') selection = { kind: target.kind || 'node', id: Number(target.id ?? 0) };
    renderGraph();
    renderInspector();
    requestAnimationFrame(syncPanels);
  },
  caseLink: () => `${pageAddress()}?${caseLinkQuery()}`,
  host,
  examples: EXAMPLES,
  applyExample,
  exportPng,
};

// Responsive panel measurement
window.addEventListener('resize', () => {
  if (window.innerWidth <= 1219 && !$('settings').hidden) setSettingsOpen(false);
  syncPanels();
});

// ------------------------------------------------------------ Boot
async function boot() {
  renderIcons();
  // Theme: link theme never overwrites user preference (save = false)
  if (link.theme) themeCtrl.apply(link.theme, false);
  else themeCtrl.apply(themeCtrl.current, false);

  // Start with settings closed on tablets/phones (<= 1219px) or short screens (<= 560px)
  if (window.innerWidth <= 1219 || window.innerHeight <= 560) setSettingsOpen(false);

  // Apply URL parameters before creating initial run
  const initAlgo = ALGORITHMS.some((a) => a.id === link.algorithm) ? link.algorithm : 'timed_scouts';
  algoSel.value = initAlgo;
  applyAlgorithmLocks(initAlgo);
  if (link.params.get('faults')) {
    draftFaultAgents = new Set(link.params.get('faults').split(',').map(Number).filter(Number.isInteger));
  }
  if (Object.keys(link.settings).length) settings.apply(link.settings);
  if (link.speed) {
    const mapped = link.speed === 'max' ? 'Infinity' : link.speed;
    if ([...$('playback').options].some((o) => o.value === mapped)) $('playback').value = mapped;
  }

  try {
    await init({ module_or_path: new URL('./wasm/ring_bhs_bg.wasm', import.meta.url) });
    $('loading').hidden = true;
    createRun({ resetCamera: true });
    requestAnimationFrame(syncPanels);
    resolveReady();
    host.ready();
    if (link.params.get('verify') === '1') {
      setVerifyOpen(true);
      $('verify_start').click();
    } else if (link.embed && link.autoplay) {
      whenFirstSeen(() => { if (!running) play(); });
    }
  } catch (err) {
    $('loading_text').textContent = `WASM engine failed to load: ${String(err)}`;
    toast(String(err), true);
  }
}

boot();
