import init from './wasm/ring_bhs.js';
import { Session, ACTIONS, POLICIES, actionLabel, key } from './session.js';

const $ = id => document.getElementById(id);
const esc = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const phases = { write: 'WRITING OPPORTUNITY', depart: 'SCOUT DEPARTURE', return: 'RETURN ROUND', assess: 'OBSERVE THE RETURN', move: 'ADVANCE THE TEAM', backtrack: 'SAFE BACKTRACK', done: 'SEARCH COMPLETE' };
let session = null;
let running = false;
let timer = null;
let selectedNode = 0;
let draftByzantine = new Set([0]);
let choices = new Map();
let choiceEvent = '';

function showError(error) { $('error').textContent = String(error?.message || error); $('error').hidden = false; }
function clearError() { $('error').hidden = true; }
function pause() { running = false; clearTimeout(timer); timer = null; $('play').textContent = '▶ Play'; }
function guarded(fn) { return (...args) => { try { clearError(); fn(...args); } catch (error) { pause(); showError(error); } }; }

function nodeOptions() {
  const count = Number($('nodes').value);
  if (!Number.isInteger(count) || count < 3 || count > 40) return;
  const old = Number($('black-hole').value || 5);
  $('black-hole').innerHTML = Array.from({ length: count - 1 }, (_, i) => `<option value="${i + 1}">v${i + 1}</option>`).join('');
  $('black-hole').value = Math.min(old, count - 1);
}
function identityPicker() {
  const count = Number($('agent-count').value);
  if (!Number.isInteger(count) || count < 3 || count > 20) return;
  draftByzantine = new Set([...draftByzantine].filter(id => id < count));
  $('identity-picker').innerHTML = Array.from({ length: count }, (_, id) => `<button type="button" data-agent="${id}" aria-label="A${id} Byzantine" aria-pressed="${draftByzantine.has(id)}">A${id}</button>`).join('');
  $('fault-count').textContent = `f = ${draftByzantine.size}`;
}
function markDirty() { $('dirty').hidden = false; }
function loadConfig(config) {
  $('nodes').value = config.nodes; nodeOptions(); $('black-hole').value = config.black_hole;
  $('agent-count').value = config.agents; draftByzantine = new Set(config.byzantine); identityPicker(); $('dirty').hidden = true;
}
function renderPolicies() {
  $('agent-policies').innerHTML = session.config.byzantine.map(id => `<label>A${id}<select data-policy-agent="${id}" aria-label="Default action for A${id}">${POLICIES.map(action => `<option value="${action}" ${session.policies[id] === action ? 'selected' : ''}>${actionLabel(action)}</option>`).join('')}</select></label>`).join('');
  $('rule-agent').innerHTML = session.config.byzantine.map(id => `<option value="${id}">A${id}</option>`).join('');
  $('save-rule').disabled = session.config.byzantine.length === 0;
}
function replaceSession(next) {
  pause(); session?.dispose(); session = next; selectedNode = 0; choiceEvent = ''; choices.clear();
  loadConfig(session.config); renderPolicies(); render();
}
function createRun(event) {
  event?.preventDefault();
  const config = { nodes: Number($('nodes').value), black_hole: Number($('black-hole').value), agents: Number($('agent-count').value), byzantine: [...draftByzantine].sort((a, b) => a - b) };
  const next = new Session(config);
  const preset = $('preset').value;
  if (preset !== 'custom') for (const id of config.byzantine) next.setPolicy(id, preset);
  replaceSession(next);
}

function renderRing() {
  const s = session.state;
  const n = s.config.nodes;
  const r = 209, cx = 350, cy = 282;
  const radius = n <= 16 ? 21 : n <= 26 ? 15 : 11;
  const positions = Array.from({ length: n }, (_, i) => {
    const a = i * 2 * Math.PI / n - Math.PI / 2;
    return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a), angle: a };
  });
  let content = `<title>Ring with ${n} nodes. Round ${s.round}. Home v0; team at v${s.base}.</title>`;
  for (let i = 0; i < n; i++) {
    const a = positions[i], b = positions[(i + 1) % n];
    const active = s.target !== null && ((s.base === i && s.target === (i + 1) % n) || (s.target === i && s.base === (i + 1) % n));
    content += `<line class="ring-edge ${s.edges[i]} ${active && s.phase !== 'write' ? 'active' : ''}" x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}"/>`;
  }
  for (let i = 0; i < n; i++) {
    const p = positions[i];
    const hole = $('show-truth').checked && i === s.config.black_hole;
    const living = s.agents.filter(a => a.alive && a.node === i);
    const label = `v${i}${i === 0 ? ', home' : ''}${hole ? ', black hole (observer truth)' : ''}, ${s.visited[i] ? 'verified safe' : 'unexplored'}, ${living.length} agents`;
    content += `<g class="node ${s.visited[i] ? 'safe' : ''} ${hole ? 'hole' : ''} ${selectedNode === i ? 'selected' : ''}" data-node="${i}" role="button" tabindex="0" aria-label="Inspect ${label}"><title>${label}</title><circle class="selection" cx="${p.x}" cy="${p.y}" r="${radius + 7}"/><circle cx="${p.x}" cy="${p.y}" r="${radius}"/><text x="${p.x}" y="${p.y + 5}" ${n > 26 ? 'style="font-size:10px"' : ''}>${i}</text></g>`;
    if (i === 0 || hole) content += `<text class="node-label" x="${p.x}" y="${p.y - radius - 13}">${i === 0 ? 'HOME' : 'BH'}</text>`;
    if (n <= 20) for (const port of [0, 1]) {
      const other = positions[(i + (port === 0 ? 1 : n - 1)) % n];
      const dx = other.x - p.x, dy = other.y - p.y, distance = Math.hypot(dx, dy);
      content += `<text class="port-label" x="${p.x + dx / distance * (radius + 15) + (cx - p.x) / r * 12}" y="${p.y + dy / distance * (radius + 15) + (cy - p.y) / r * 12 + 4}" text-anchor="middle">${port}</text>`;
    }
    living.slice(0, 5).forEach((agent, j) => {
      const extra = j === 4 && living.length > 5;
      const x = p.x + (j - (Math.min(5, living.length) - 1) / 2) * 25;
      const y = p.y + radius + 23;
      const title = extra ? living.slice(4).map(a => `A${a.id}`).join(', ') : `A${agent.id}: ${agent.byzantine ? 'Byzantine' : 'honest'} at v${i}`;
      content += `<g class="agent-token ${agent.byzantine && !extra ? 'byz' : ''}"><title>${title}</title><circle cx="${x}" cy="${y}" r="11"/><text x="${x}" y="${y + 3.5}">${extra ? `+${living.length - 4}` : agent.id}</text></g>`;
    });
  }
  $('ring').innerHTML = content;
  $('phase-label').textContent = phases[s.phase];
  $('round-number').textContent = String(s.round).padStart(2, '0');
  $('ring-status').textContent = s.phase === 'done' ? `Black hole v${s.inferred_hole} isolated` : s.target !== null && s.phase !== 'write' ? `v${s.base} → v${s.target}` : `Team at v${s.base}`;
}

function renderDecision() {
  const s = session.state;
  const eventKey = `${s.round}:${session.transitions.length}`;
  if (choiceEvent !== eventKey) {
    choices.clear();
    for (const pending of s.pending) {
      const recorded = session.transitions[session.cursor]?.find(d => d.agent === pending.agent);
      let action = recorded?.action;
      if (!action) { try { action = session.resolve(pending); } catch { action = 'silence'; } }
      choices.set(pending.agent, action);
    }
    choiceEvent = eventKey;
  }
  $('decision-heading').textContent = s.pending.length ? 'Choose the next write' : s.phase === 'done' ? 'Run complete' : 'Next protocol action';
  if (s.pending.length) {
    $('decision-context').innerHTML = `<strong>Event ${s.event + 1} · v${s.base}</strong><br>Writing in round ${s.round + 1}. Choose one action for each Byzantine agent. The other agents write their observed evidence.`;
  } else if (s.phase === 'done') {
    $('decision-context').textContent = s.result;
  } else {
    const descriptions = {
      write: 'Only honest agents are writing. Their messages record physical observations.',
      depart: `A${s.scout} will probe v${s.target}. Every other agent stays at v${s.base}.`,
      return: `A${s.scout} is due back at v${s.base}. This round permits the scheduled return.`,
      assess: 'The waiting team checks whether the scout physically returned. No message alone can prove danger.',
      move: `The team will advance to v${s.target} along the verified safe edge.`,
      backtrack: `Both ports here are classified. The team will backtrack safely to v${s.target}.`,
    };
    $('decision-context').textContent = descriptions[s.phase];
  }
  $('decision-choices').innerHTML = s.pending.map(p => `<fieldset class="decision-agent"><legend>A${p.agent} at v${p.node}</legend>${ACTIONS.map(action => {
    const port = action === 'false0' ? 0 : 1;
    const allowed = p.allowed.includes(action);
    return `<button type="button" class="choice-button" data-choice-agent="${p.agent}" data-choice="${action}" aria-pressed="${choices.get(p.agent) === action}" ${allowed ? '' : 'disabled'} ${allowed ? '' : 'title="This neighbor is the actual black hole, so this would not be a false message"'}><span>${actionLabel(action)}</span><small>${action === 'silence' ? 'No record' : `v${p.targets[port]}${allowed ? '' : ' · actual BH'}`}</small></button>`;
  }).join('')}</fieldset>`).join('');
  $('commit').hidden = !s.pending.length;
  $('commit').disabled = !s.pending.length;
  $('branch-note').textContent = session.cursor < session.transitions.length ? 'Replay: Play follows the recorded run. Write & continue branches here and replaces later rounds.' : 'Rewind to any round to choose another continuation.';
}

function renderBoard() {
  const messages = session.state.board.filter(m => m.node === selectedNode);
  $('selected-node').textContent = `v${selectedNode}`;
  $('whiteboard').innerHTML = messages.length ? [...messages].reverse().map(m => `<div class="message ${m.kind}"><small>A${m.agent} · round ${m.round} · event ${m.event + 1}</small>${esc(m.text)}</div>`).join('') : '<p class="empty">No messages at this node yet.</p>';
}
function renderSchedule() {
  const rows = new Map(session.state.decisions.map(d => [key(d.event, d.agent), { ...d, recorded: true }]));
  for (const [k, rule] of session.overrides) rows.set(k, { ...rows.get(k), ...rule, override: true });
  $('schedule-list').innerHTML = rows.size ? [...rows.values()].sort((a, b) => a.event - b.event || a.agent - b.agent).map(row => `<div class="schedule-row"><span><small>EVENT ${row.event + 1} · A${row.agent}${row.recorded ? ` · R${row.round}` : ''}</small><br>${actionLabel(row.action)}${row.override ? ' · override' : ''}</span>${row.override ? `<button data-remove-event="${row.event}" data-remove-agent="${row.agent}" aria-label="Remove override for event ${row.event + 1}, A${row.agent}">×</button>` : ''}</div>`).join('') : '<p class="empty">No overrides. Choose actions live, or add an event above.</p>';
}
function render() {
  const s = session.state;
  renderRing(); renderDecision(); renderBoard(); renderSchedule();
  $('run-label').textContent = `${s.config.nodes} NODES · ${s.config.agents} AGENTS · f = ${s.config.byzantine.length}`;
  $('safe-count').textContent = `${s.visited.filter(Boolean).length} / ${s.config.nodes - 1}`;
  $('alive-count').textContent = `${s.agents.filter(a => a.alive).length} / ${s.config.agents}`;
  $('loss-count').textContent = s.agents.filter(a => !a.alive).length;
  $('danger-count').textContent = `${s.edges.filter(e => e === 'dangerous').length} / 2`;
  $('roster').innerHTML = s.agents.map(a => `<span class="agent-chip ${a.byzantine ? 'byz' : ''} ${a.alive ? '' : 'dead'}" title="${a.byzantine ? 'Byzantine' : 'Honest'}${a.identified ? '; false warning exposed' : ''}">A${a.id} · ${a.alive ? `v${a.node}` : 'lost'}${a.identified ? ' !' : ''}</span>`).join('');
  $('event-log').innerHTML = [...s.log].reverse().map(log => `<div class="log-row ${log.kind}"><span class="log-round">R${String(log.round).padStart(3, '0')}</span><span class="log-kind">${log.kind}</span><span>${esc(log.text)}</span></div>`).join('');
  $('timeline').max = session.transitions.length; $('timeline').value = session.cursor;
  $('timeline').disabled = !session.transitions.length;
  $('timeline-label').textContent = `${session.cursor} / ${session.transitions.length}`;
  $('back').disabled = session.cursor === 0; $('restart').disabled = session.cursor === 0;
  $('step').disabled = s.phase === 'done' || (s.pending.length > 0 && $('control-mode').value === 'interactive' && session.cursor === session.transitions.length);
  $('play').disabled = s.phase === 'done'; $('export').disabled = false;
}
function tick() {
  if (!running) return;
  const waiting = session.state.pending.length > 0 && $('control-mode').value === 'interactive' && session.cursor === session.transitions.length;
  if (waiting || session.state.phase === 'done') { pause(); render(); return; }
  try {
    session.advance(); render();
    if (session.state.phase === 'done') { pause(); return; }
    timer = setTimeout(tick, Number($('speed').value));
  } catch (error) { pause(); showError(error); render(); }
}

$('setup').addEventListener('submit', guarded(createRun));
$('nodes').addEventListener('input', () => { nodeOptions(); markDirty(); });
$('agent-count').addEventListener('input', () => { identityPicker(); markDirty(); });
$('black-hole').addEventListener('change', markDirty);
$('identity-picker').addEventListener('click', event => {
  const button = event.target.closest('[data-agent]'); if (!button) return;
  const id = Number(button.dataset.agent);
  if (draftByzantine.has(id)) draftByzantine.delete(id); else draftByzantine.add(id);
  identityPicker(); markDirty();
});
$('preset').addEventListener('change', guarded(() => {
  pause(); if (!session) return;
  if ($('preset').value !== 'custom') for (const id of session.config.byzantine) session.setPolicy(id, $('preset').value);
  choiceEvent = ''; renderPolicies(); render();
}));
$('agent-policies').addEventListener('change', guarded(event => {
  const id = Number(event.target.dataset.policyAgent); session.setPolicy(id, event.target.value);
  $('preset').value = 'custom'; choiceEvent = ''; pause(); render();
}));
$('control-mode').addEventListener('change', () => { pause(); if (session) render(); });
$('decision-choices').addEventListener('click', event => {
  const button = event.target.closest('[data-choice]'); if (!button || button.disabled) return;
  choices.set(Number(button.dataset.choiceAgent), button.dataset.choice); renderDecision();
});
$('commit').addEventListener('click', guarded(() => {
  pause();
  const event = session.state.event;
  const decisions = session.state.pending.map(p => ({ agent: p.agent, action: choices.get(p.agent) }));
  session.advance(decisions);
  for (const decision of decisions) {
    const k = key(event, decision.agent);
    if (session.overrides.has(k)) session.overrides.set(k, { event, ...decision });
  }
  selectedNode = session.state.base; render();
}));
$('step').addEventListener('click', guarded(() => { pause(); session.advance(); render(); }));
$('play').addEventListener('click', guarded(() => {
  if (running) { pause(); return; }
  running = true; $('play').textContent = 'Ⅱ Pause'; tick();
}));
$('back').addEventListener('click', guarded(() => { pause(); session.seek(session.cursor - 1); choiceEvent = ''; render(); }));
$('restart').addEventListener('click', guarded(() => { pause(); session.seek(0); choiceEvent = ''; render(); }));
$('timeline').addEventListener('input', guarded(() => { pause(); session.seek(Number($('timeline').value)); choiceEvent = ''; render(); }));
$('show-truth').addEventListener('change', () => { if (session) renderRing(); });
function inspectNode(event) {
  const node = event.target.closest('[data-node]'); if (!node) return;
  selectedNode = Number(node.dataset.node); renderRing(); renderBoard();
  if (event.type === 'keydown') $('ring').querySelector(`[data-node="${selectedNode}"]`)?.focus();
}
$('ring').addEventListener('click', inspectNode);
$('ring').addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); inspectNode(event); } });
$('add-rule').addEventListener('submit', guarded(event => {
  event.preventDefault(); pause();
  session.setOverride({ event: Number($('rule-event').value) - 1, agent: Number($('rule-agent').value), action: $('rule-action').value });
  choiceEvent = ''; render();
}));
$('schedule-list').addEventListener('click', guarded(event => {
  const button = event.target.closest('[data-remove-event]'); if (!button) return;
  pause(); session.removeOverride(Number(button.dataset.removeEvent), Number(button.dataset.removeAgent)); choiceEvent = ''; render();
}));
$('export').addEventListener('click', guarded(() => {
  const blob = new Blob([JSON.stringify(session.export(), null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob); const link = document.createElement('a');
  link.href = url; link.download = `ring-bhs-n${session.config.nodes}-round${session.cursor}.json`; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}));
$('import').addEventListener('change', async event => {
  const file = event.target.files[0]; if (!file) return;
  pause(); clearError();
  try {
    if (file.size > 1000000) throw new Error('Run files must be smaller than 1 MB.');
    const next = Session.import(JSON.parse(await file.text()));
    replaceSession(next); $('preset').value = 'custom';
  } catch (error) { showError(error); }
  event.target.value = '';
});

nodeOptions(); identityPicker();
try {
  await init();
  $('engine-status').textContent = '● Rust / Wasm ready';
  $('build').disabled = false;
  createRun();
} catch (error) {
  $('engine-status').textContent = 'Engine unavailable';
  showError(`The WebAssembly engine could not load. Serve this folder over HTTP (or use the GitHub Pages URL), then reload. ${String(error)}`);
}
