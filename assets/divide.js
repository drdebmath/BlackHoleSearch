// Viewer for Algorithm Divide. All protocol logic runs in Rust (core/src/divide.rs).
import init, { DivideEngine, verify_divide } from './wasm/ring_bhs.js?v=4';

const $ = id => document.getElementById(id);
const esc = v => String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const aid = id => `A${id + 1}`;
const MAX_VIEW_NODES = 64;
let config = null, engine = null, state = null, schedule = [], log = [], cursor = 0;
let selectedNode = 0, running = false, timer = null, rng = 1;

function showError(e) { $('error').textContent = String(e?.message || e); $('error').hidden = false; }
function guarded(fn) { return (...a) => { try { $('error').hidden = true; fn(...a); } catch (e) { pause(); showError(e); } }; }
function pause() { running = false; clearTimeout(timer); timer = null; $('play').textContent = '▶ Play'; }

function holeOptions() {
  const n = Number($('nodes').value);
  if (!Number.isInteger(n) || n < 3 || n > MAX_VIEW_NODES) return;
  const old = Number($('black-hole').value || Math.ceil(n * 2 / 3));
  $('black-hole').innerHTML = Array.from({ length: n - 1 }, (_, i) => `<option value="${i + 1}">v${i + 1}</option>`).join('');
  $('black-hole').value = Math.min(Math.max(old, 1), n - 1);
}

/** Rebuild the engine and replay `schedule[0..k]`; the Rust engine validates every action. */
function rebuild(k) {
  engine?.free();
  engine = new DivideEngine(JSON.stringify(config));
  log = [];
  for (let i = 0; i < k; i++) { state = JSON.parse(engine.step(schedule[i])); log.push(state.last); }
  if (k === 0) state = JSON.parse(engine.snapshot());
  cursor = k;
}
function newRun(cfg, sched = []) {
  pause(); config = cfg; schedule = sched; selectedNode = 0; rng = Number($('seed').value) || 1;
  rebuild(sched.length); render();
}
function act(agent) {
  if (!state.enabled.includes(agent)) throw new Error(`${aid(agent)} cannot act: it has terminated or was destroyed.`);
  schedule = schedule.slice(0, cursor); // acting after a rewind replaces the continuation
  state = JSON.parse(engine.step(agent)); schedule.push(agent); log.push(state.last); cursor = schedule.length;
}
function chooseAgent() {
  const en = state.enabled, policy = $('policy').value;
  if (policy === 'favor0' || policy === 'favor1') { const a = Number(policy.at(-1)); return en.includes(a) ? a : en[0]; }
  if (policy === 'random') { rng ^= rng << 13; rng ^= rng >>> 17; rng ^= rng << 5; rng >>>= 0; return en[rng % en.length]; }
  const last = schedule[cursor - 1] ?? 1; return en.find(a => a !== last) ?? en[0];
}
function advance() {
  if (cursor < schedule.length) { state = JSON.parse(engine.step(schedule[cursor])); log.push(state.last); cursor++; }
  else act(chooseAgent());
}

// The interval the agents are working on, read from the latest note (or the initial split).
function areas(s) {
  const n = s.config.nodes;
  const a = s.latest_assignment;
  const m = s.agents.map(x => x.memory);
  const rt = a ? a.right_target : m[0].target, lt = a ? a.left_target : m[1].target;
  const set = new Map();
  if (s.finished) return { set, text: '' };
  // Highlight the still-unexplored part of each assigned area (observer view of the ports).
  for (let v = rt, k = 0; k < n; v = (v + n - 1) % n, k++) { if (s.explored[v] && v !== rt) break; if (!s.explored[v]) set.set(v, 'area-r'); }
  for (let v = lt, k = 0; k < n; v = (v + 1) % n, k++) { if (s.explored[v] && v !== lt) break; if (!s.explored[v]) set.set(v, 'area-l'); }
  return { set, rt, lt, stage: a ? a.stage : 1 };
}

function renderRing() {
  const s = state, n = s.config.nodes, r = 209, cx = 350, cy = 282;
  const radius = n <= 16 ? 21 : n <= 32 ? 14 : 9;
  const pos = Array.from({ length: n }, (_, i) => { const a = i * 2 * Math.PI / n - Math.PI / 2; return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) }; });
  const { set } = areas(s);
  let svg = `<title>Ring with ${n} nodes after ${s.steps} actions.</title>`;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, a = pos[i], b = pos[j];
    const p0 = s.boards[i].ports[0], p1 = s.boards[j].ports[1];
    const cls = p0 === 'active' || p1 === 'active' ? 'probing' : p0 === 'safe' && p1 === 'safe' ? 'safe' : '';
    svg += `<line class="ring-edge ${cls}" x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}"><title>v${i}–v${j}: port 0 at v${i} ${p0}, port 1 at v${j} ${p1}</title></line>`;
  }
  for (let i = 0; i < n; i++) {
    const p = pos[i], hole = $('show-truth').checked && i === s.config.black_hole;
    const area = set.get(i) || '';
    const label = `v${i}${i === 0 ? ', home' : ''}${hole ? ', black hole (observer)' : ''}, ${s.explored[i] ? 'explored' : 'unexplored'}${area ? `, in ${area === 'area-r' ? 'A1' : 'A2'}'s area` : ''}`;
    svg += `<g class="node ${s.explored[i] ? 'safe' : 'unexplored-u'} ${area} ${hole ? 'hole' : ''} ${selectedNode === i ? 'selected' : ''}" data-node="${i}" role="button" tabindex="0" aria-label="Inspect ${label}"><title>${label}</title><circle class="selection" cx="${p.x}" cy="${p.y}" r="${radius + 7}"/><circle cx="${p.x}" cy="${p.y}" r="${radius}"/><text x="${p.x}" y="${p.y + 5}" ${n > 32 ? 'style="font-size:9px"' : n > 16 ? 'style="font-size:11px"' : ''}>${i}</text></g>`;
    if (i === 0 || hole) svg += `<text class="node-label" x="${p.x}" y="${p.y - radius - 11}">${i === 0 ? 'HOME' : 'BH'}</text>`;
    if (s.boards[i].note) svg += `<text class="node-label" x="${p.x + radius + 6}" y="${p.y - radius + 2}" style="fill:var(--amber)">✉</text>`;
    s.agents.filter(x => x.alive && x.memory.node === i).forEach((x, k, all) => {
      const xx = p.x + (k - (all.length - 1) / 2) * 25, yy = p.y + radius + 21;
      svg += `<g class="agent-token ${x.memory.id === 1 ? 'a2' : ''}"><title>${aid(x.memory.id)} at v${i}: ${x.memory.mode}</title><circle cx="${xx}" cy="${yy}" r="11"/><text x="${xx}" y="${yy + 3.5}">${aid(x.memory.id)}</text></g>`;
    });
  }
  $('ring').innerHTML = svg;
}

function describe(e) {
  switch (e.kind) {
    case 'probe': return ['probe', `cautious step v${e.from} → v${e.to}; port marked active`];
    case 'probe_return': return ['probe', `returns v${e.from} → v${e.to}; port now safe (Rule 1)`];
    case 'advance': return ['move', `v${e.from} → v${e.to} through a safe port`];
    case 'travel': return ['travel', `crosses explored area v${e.from} → v${e.to}`];
    case 'area_complete': return ['complete', `finished its area at v${e.target}`];
    case 'assign': return ['proof', `no safe port on at v${e.at}: U = ${e.unexplored_size} nodes from v${e.unexplored_first}. Writes round ${e.stage}: A1 → v${e.right_target}, A2 → v${e.left_target}`];
    case 'adopt': return ['proof', `reads round ${e.stage} at v${e.at}; new target v${e.target}`];
    case 'identify': return ['complete', `|U| = 1 at v${e.at}: black hole is v${e.hole}. Leaves a note; terminates`];
    case 'learn_found': return ['complete', `reads the note at v${e.at}: black hole is v${e.hole}; terminates`];
    case 'wait': return ['adversary', `waits at v${e.at}: only an active port leads on (Rule 2)`];
    case 'destroyed': return ['loss', `destroyed on arrival at v${e.at} (observer only)`];
    default: return ['move', JSON.stringify(e)];
  }
}
function render() {
  const s = state, n = s.config.nodes, mem = s.agents.map(a => a.memory);
  renderRing();
  $('run-label').textContent = `${n} NODES · 2 AGENTS · ASYNCHRONOUS`;
  $('step-number').textContent = String(s.steps).padStart(2, '0');
  const stage = Math.max(...mem.map(m => m.stage));
  $('phase-label').textContent = s.finished ? 'TERMINATED' : `ROUND ${stage}`;
  const holder = mem.find(m => m.known_hole !== null);
  $('ring-status').textContent = s.finished ? (s.outcome === 'solved' ? `Hole identified: v${holder.known_hole}` : 'Search failed') : s.enabled.length === 2 ? 'Both agents active' : `Only ${aid(s.enabled[0])} active`;
  const { rt, lt } = areas(s);
  $('interval').innerHTML = s.finished ? `<b>Done.</b> Survivors: ${s.agents.filter(a => a.alive).map(a => `${aid(a.memory.id)} knows v${a.memory.known_hole}`).join('; ')}.`
    : `<b>Round ${s.latest_assignment?.stage ?? 1}</b> split (agents’ view): A1 explores clockwise to <b>v${rt}</b>, A2 counterclockwise to <b>v${lt}</b>. ${s.latest_assignment ? 'Newest note on a whiteboard.' : 'Initial split of U₁ = v1…v' + (n - 1) + '.'}`;
  $('moves').textContent = `${s.moves[0]} · ${s.moves[1]}`;
  $('total-moves').textContent = s.total_moves;
  $('loss-count').textContent = s.agents.filter(a => !a.alive).length;
  $('outcome').textContent = s.outcome === 'running' ? 'Running' : s.outcome === 'solved' ? 'Solved' : 'Failed';
  const b = s.boards[selectedNode];
  $('selected-node').textContent = `v${selectedNode}`;
  const note = b.note ? (b.note.kind === 'assign' ? `Round ${b.note.stage}: A1 → v${b.note.right_target}, A2 → v${b.note.left_target}` : `Black hole is v${b.note.hole}`) : null;
  $('whiteboard').innerHTML = `<div class="port-row"><span>Port 0 → v${(selectedNode + 1) % n}</span><span class="port-state ${b.ports[0]}">${b.ports[0]}</span></div><div class="port-row"><span>Port 1 → v${(selectedNode + n - 1) % n}</span><span class="port-state ${b.ports[1]}">${b.ports[1]}</span></div>${note ? `<div class="message safe"><small>Note (latest overwrites)</small>${esc(note)}</div>` : '<p class="empty">No note at this node.</p>'}`;
  $('roster').innerHTML = s.agents.map(a => { const m = a.memory; return `<div class="agent-chip ${m.id === 1 ? 'a2' : ''} ${a.alive ? '' : 'dead'}">${aid(m.id)} · ${m.port === 0 ? 'clockwise' : 'counterclockwise'}<span>${a.alive ? `v${m.node}` : 'lost'}</span><small>mode ${m.mode.replace('_', ' ')} · round ${m.stage} · target v${m.target} · moves ${s.moves[m.id]}${m.known_hole !== null ? ` · knows hole v${m.known_hole}` : ''}</small></div>`; }).join('');
  $('event-log').innerHTML = log.map(step => step.events.map(e => { const [k, t] = describe(e); return `<div class="log-row ${k === 'loss' ? 'loss' : k === 'complete' || k === 'proof' ? 'proof' : ''}"><span class="log-round">#${step.step}</span><span class="log-kind">${aid(step.agent)}</span><span>${esc(t)}</span></div>`; }).join('')).join('');
  for (const [id, a] of [['step-a1', 0], ['step-a2', 1]]) $(id).disabled = !s.enabled.includes(a);
  $('play').disabled = s.finished && cursor >= schedule.length;
  $('back').disabled = $('restart').disabled = cursor === 0;
  $('export').disabled = false;
  $('timeline').disabled = schedule.length === 0; $('timeline').max = schedule.length; $('timeline').value = cursor;
  $('timeline-label').textContent = `${cursor} / ${schedule.length}`;
  const url = new URL(location); url.searchParams.set('n', n); url.searchParams.set('hole', s.config.black_hole); history.replaceState(null, '', url);
}

function tick() { if (!running) return; if (state.finished && cursor >= schedule.length) return pause(); advance(); render(); timer = setTimeout(guarded(tick), Number($('speed').value)); }

function runVerify() {
  const n = config.nodes, rows = [];
  if (n > 24) throw new Error('The exhaustive checker supports n ≤ 24 in the browser and CLI.');
  $('verify-status').textContent = 'Checking…';
  setTimeout(guarded(() => {
    for (let h = 1; h < n; h++) rows.push(JSON.parse(verify_divide(n, h)));
    const ok = rows.every(r => r.passed);
    $('verify-status').textContent = ok ? `All ${rows.length} black-hole positions pass for n = ${n}, under every schedule.` : 'A check failed; see below.';
    $('verify-results').innerHTML = rows.map(r => `<div class="verify-row ${r.passed ? '' : 'fail'}"><b>v${r.black_hole}: ${r.passed ? 'passed' : 'FAILED'}</b><span>${r.states} states · ${r.terminal_states} terminal · moves ${r.min_moves}–${r.max_moves} · up to ${r.max_stage} rounds</span>${r.error ? `<small>${esc(r.error)}</small>` : ''}</div>`).join('');
  }), 20);
}

async function main() {
  await init({ module_or_path: new URL('./wasm/ring_bhs_bg.wasm?v=4', import.meta.url) });
  $('engine-status').textContent = 'Rust/Wasm ready';
  const q = new URLSearchParams(location.search);
  if (q.get('n')) $('nodes').value = Math.min(MAX_VIEW_NODES, Math.max(3, Number(q.get('n')) || 10));
  holeOptions(); if (q.get('hole')) $('black-hole').value = q.get('hole');
  $('build').disabled = $('verify-start').disabled = false;
  $('nodes').addEventListener('input', holeOptions);
  $('setup').addEventListener('submit', guarded(e => { e.preventDefault(); newRun({ nodes: Number($('nodes').value), black_hole: Number($('black-hole').value) }); }));
  $('step-a1').addEventListener('click', guarded(() => { pause(); act(0); render(); }));
  $('step-a2').addEventListener('click', guarded(() => { pause(); act(1); render(); }));
  $('policy').addEventListener('change', () => { $('seed-field').hidden = $('policy').value !== 'random'; });
  $('seed').addEventListener('change', () => { rng = Number($('seed').value) || 1; });
  $('play').addEventListener('click', guarded(() => { if (running) return pause(); running = true; $('play').textContent = '❚❚ Pause'; tick(); }));
  $('back').addEventListener('click', guarded(() => { pause(); rebuild(cursor - 1); render(); }));
  $('restart').addEventListener('click', guarded(() => { pause(); rebuild(0); render(); }));
  $('timeline').addEventListener('input', guarded(() => { pause(); rebuild(Number($('timeline').value)); render(); }));
  $('show-truth').addEventListener('change', guarded(render));
  $('ring').addEventListener('click', e => { const g = e.target.closest('[data-node]'); if (g) { selectedNode = Number(g.dataset.node); render(); } });
  $('ring').addEventListener('keydown', e => { const g = e.target.closest('[data-node]'); if (g && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); selectedNode = Number(g.dataset.node); render(); } });
  $('export').addEventListener('click', guarded(() => {
    const blob = new Blob([engine.export()], { type: 'application/json' });
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `divide-n${config.nodes}-h${config.black_hole}.json` });
    a.click(); URL.revokeObjectURL(a.href);
  }));
  $('import').addEventListener('change', async e => {
    const file = e.target.files[0]; e.target.value = ''; if (!file) return;
    try {
      const text = await file.text();
      const checked = DivideEngine.replay(text); // validates every action in Rust
      const data = JSON.parse(text); checked.free();
      $('nodes').value = data.config.nodes; holeOptions(); $('black-hole').value = data.config.black_hole;
      newRun(data.config, data.schedule); $('error').hidden = true;
    } catch (err) { showError(err); }
  });
  $('verify-start').addEventListener('click', guarded(runVerify));
  newRun({ nodes: Number($('nodes').value), black_hole: Number($('black-hole').value) });
}
main().catch(showError);
