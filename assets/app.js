import init from './wasm/ring_bhs.js?v=3';
import { Session, ACTIONS, POLICIES, actionLabel, key } from './session.js?v=3';
import { placementWeight, placementCount, executionCount, formatCount } from './coverage.js?v=3';

const $ = id => document.getElementById(id);
const esc = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const phases = { timed_probe: 'TIMED OUT-AND-BACK PROBE', timed_assess: 'HOME RECEIPT DEADLINE', two_forward_one_back: 'TWO FORWARD · ONE BACK', solo: 'SOLO EXPLORATION', solo_wait: 'WAIT FOR EPOCH DEADLINE', pair_probe: 'LEADER OUT', pair_return: 'LEADER BACK', pair_advance: 'PAIR ADVANCE / CHECK', retreat: 'RETURN TO HOME', handoff: 'REPORT AT HOME', patrol: 'PERPETUAL PATROL' };
const aid = id => `A${id + 1}`;
let session = null;
let running = false;
let timer = null;
let stopAtPatrolCycle = 1;
let selectedNode = 0;
let draftByzantine = new Set([0]);
let choices = new Map();
let choiceEvent = '';
let suite = null;
let suiteTimer = null;
let lockedControls = null;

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
  if (!Number.isInteger(count) || count < 4 || count > 26) return;
  draftByzantine = new Set([...draftByzantine].filter(id => id < count));
  $('identity-picker').innerHTML = Array.from({ length: count }, (_, id) => `<button type="button" data-agent="${id}" aria-label="${aid(id)} Byzantine" aria-pressed="${draftByzantine.has(id)}">${aid(id)}</button>`).join('');
  $('fault-count').textContent = `${draftByzantine.size} selected / ${$('algorithm').value === 'timed_scouts' ? $('fault-bound').value : 1} allowed`;
}
function markDirty() { $('dirty').hidden = false; }
function loadConfig(config) {
  $('algorithm').value = config.algorithm; $('launch-gap').value = config.launch_gap; $('fault-bound').value = config.fault_bound; updateAlgorithmForm();
  $('nodes').value = config.nodes; nodeOptions(); $('black-hole').value = config.black_hole;
  $('agent-count').value = config.agents; draftByzantine = new Set(config.byzantine); identityPicker(); $('dirty').hidden = true;
}
function renderPolicies() {
  $('agent-policies').innerHTML = session.config.byzantine.map(id => `<label>${aid(id)}<select data-policy-agent="${id}" aria-label="Default action for ${aid(id)}">${POLICIES.map(action => `<option value="${action}" ${session.policies[id] === action ? 'selected' : ''}>${actionLabel(action)}</option>`).join('')}</select></label>`).join('');
  $('rule-agent').innerHTML = session.config.byzantine.map(id => `<option value="${id}">${aid(id)}</option>`).join('');
  $('save-rule').disabled = session.config.byzantine.length === 0;
}
function replaceSession(next) {
  pause(); session?.dispose(); session = next; selectedNode = 0; choiceEvent = ''; choices.clear();
  loadConfig(session.config); renderPolicies(); render();
}
function createRun(event) {
  event?.preventDefault();
  const config = { nodes: Number($('nodes').value), black_hole: Number($('black-hole').value), agents: Number($('agent-count').value), algorithm: $('algorithm').value, fault_bound: $('algorithm').value === 'timed_scouts' ? Number($('fault-bound').value) : 1, launch_gap: Number($('launch-gap').value), byzantine: [...draftByzantine].sort((a, b) => a - b) };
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
  let content = `<title>Ring with ${n} nodes. Round ${s.round}. Home v0. Active stage: ${s.active_group}.</title>`;
  for (let i = 0; i < n; i++) {
    const a = positions[i], b = positions[(i + 1) % n];
    const active = s.next_moves.some(m => (m.from === i && m.to === (i + 1) % n) || (m.to === i && m.from === (i + 1) % n));
    content += `<line class="ring-edge ${s.edges[i]} ${active ? 'active' : ''}" x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}"/>`;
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
      const title = extra ? living.slice(4).map(a => `${aid(a.id)}`).join(', ') : `${aid(agent.id)}: ${agent.byzantine ? 'Byzantine' : 'honest'} at v${i}`;
      content += `<g class="agent-token ${agent.byzantine && !extra ? 'byz' : ''}"><title>${title}</title><circle cx="${x}" cy="${y}" r="11"/><text x="${x}" y="${y + 3.5}">${extra ? `+${living.length - 4}` : aid(agent.id)}</text></g>`;
    });
  }
  $('ring').innerHTML = content;
  $('phase-label').textContent = s.phase === 'done' ? 'ALL AGENTS LOST' : s.phase === 'patrol' ? 'PERPETUAL PATROL' : phases[s.operation];
  $('round-number').textContent = String(s.round).padStart(2, '0');
  $('ring-status').textContent = s.active_group;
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
  $('decision-heading').textContent = s.phase === 'done' ? 'All agents lost' : s.pending.length ? 'Choose the next write' : 'Next protocol round';
  const descriptions = {
    timed_probe: `Only A${s.scout + 1} has this mission slot: ${s.depth} edges clockwise, ${s.depth} back, then a completed-trip receipt at home. Everyone else waits. Silence and warnings cannot establish safety.`,
    timed_assess: `Every scout deadline for v${s.depth} has expired. Guards now read only their home whiteboard: at least one RETURN_OK means safe; none means black hole because ${s.config.fault_bound + 1} scouts include an honest agent.`,
    two_forward_one_back: s.phase === 'done' ? 'All five agents were destroyed. No surviving search certificate was obtained. Rewind to inspect the run or change the launch gap.' : s.phase === 'patrol' ? `Survivors independently patrol their certified safe paths. Patrol periods: ${s.patrol_cycles}.` : 'Each launched agent repeats forward, forward, backward. An agent stops this pattern only when destroyed or when local two-ID evidence lets it switch to safe-path patrol.',
    solo: `Only A1 walks clockwise. A2–A5 remain at home until the n=${s.config.nodes} round epoch deadline.`,
    solo_wait: `A1 has not completed its epoch. P1 and P2 stay at home until round ${s.config.nodes}; they receive no remote death notification.`,
    pair_probe: `${s.active_group}: the leader probes alone while its follower waits. Two valid earlier trails at this node can instead identify the hole before another probe.`,
    pair_return: `${s.active_group}: the leader is due back; its follower stays at v${s.base}. Other agents remain at home.`,
    pair_advance: `${s.active_group}: if the leader returned, only this pair advances. Otherwise its follower records the interruption and retreats.`,
    retreat: 'Only the returning stage members move toward home. Agents at home have not yet received their evidence.',
    handoff: 'The returning agents report at home. A valid two-ID certificate starts patrol; otherwise P2 is activated.',
    patrol: `Survivors patrol independently, reversing at the certified boundaries. Completed patrol periods: ${s.patrol_cycles}.`,
  };
  const moves = s.next_moves.map(m => `${aid(m.agent)}: v${m.from} → v${m.to}`).join('; ');
  $('decision-context').innerHTML = `<strong>Round ${s.round + 1} · ${esc(s.active_group)}</strong><br>${esc(descriptions[s.operation])}${moves ? `<p class="next-moves">${esc(moves)}</p>` : '<p class="next-moves">No movement this round.</p>'}${s.pending.length ? `<p class="help">Writing event ${s.event + 1}. Only the active writer receives an adversarial choice.</p>` : ''}`;
  $('decision-choices').innerHTML = s.pending.map(p => `<fieldset class="decision-agent"><legend>${aid(p.agent)} at v${p.node}</legend><p class="help">Replaces: ${p.replaces.join(", ")}</p>${ACTIONS.map(action => {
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
  $('whiteboard').innerHTML = messages.length ? messages.slice(-80).reverse().map(m => `<div class="message ${m.kind}"><small>${aid(m.agent)} · round ${m.round} · event ${m.event + 1}</small>${esc(m.text)}</div>`).join('') : '<p class="empty">No messages at this node yet.</p>';
}
function renderSchedule() {
  const rows = new Map(session.state.decisions.map(d => [key(d.event, d.agent), { ...d, recorded: true }]));
  for (const [k, rule] of session.overrides) rows.set(k, { ...rows.get(k), ...rule, override: true });
  $('schedule-list').innerHTML = rows.size ? [...rows.values()].slice(-100).sort((a, b) => a.event - b.event || a.agent - b.agent).map(row => `<div class="schedule-row"><span><small>EVENT ${row.event + 1} · ${aid(row.agent)}${row.recorded ? ` · R${row.round}` : ''}</small><br>${actionLabel(row.action)}${row.override ? ' · override' : ''}</span>${row.override ? `<button data-remove-event="${row.event}" data-remove-agent="${row.agent}" aria-label="Remove override for event ${row.event + 1}, ${aid(row.agent)}">×</button>` : ''}</div>`).join('') : '<p class="empty">No overrides. Choose actions live, or add an event above.</p>';
}
function renderStages() {
  const s = session.state;
  let groups = [
    { label: '1 · A1', role: 'Solo explorer', status: s.stage === 0 ? (s.operation === 'solo' ? 'Walking alone' : 'Epoch timeout pending') : 'Interrupted' },
    { label: '2 · A2, A3', role: 'Cautious pair P1', status: s.pair_released[0] === null ? 'Waiting at home' : `Released R${s.pair_released[0]}` },
    { label: '2 · A4, A5', role: 'Cautious pair P2', status: s.pair_released[1] === null ? (s.phase === 'patrol' ? 'Not needed for search' : 'Waiting at home') : `Released R${s.pair_released[1]}` },
  ];
  if (s.config.algorithm === 'two_forward_one_back') groups = s.agents.map(a => ({label: aid(a.id), role: a.walk_step, status: `Launch R${a.release_round}`}));
  if (s.config.algorithm === 'timed_scouts') groups = [
    { label: `${s.config.fault_bound + 1} SCOUTS`, role: `A1–A${s.config.fault_bound + 1}`, status: s.phase === 'patrol' ? 'Trips interrupted at the hole' : `Only A${Math.min(s.scout + 1, s.config.fault_bound + 1)} has the current slot` },
    { label: `${s.config.fault_bound + 1} GUARDS`, role: `A${s.config.fault_bound + 2}–A${s.config.agents}`, status: s.phase === 'patrol' ? 'Patrolling the safe path' : 'Waiting at home' },
    { label: `CANDIDATE v${s.depth}`, role: `Known n = ${s.config.nodes}`, status: `${s.receipts.length} completed-trip receipts` },
  ];
  $('stage-strip').classList.toggle('all-walkers', s.config.algorithm === 'two_forward_one_back');
  $('stage-strip').innerHTML = groups.map((group, i) => `<div class="stage-card ${(s.config.algorithm === 'one_two_two' ? s.stage === i && s.phase !== 'patrol' : s.config.algorithm === 'timed_scouts' ? (s.phase === 'patrol' ? i === 1 : i === 0) : s.agents[i].alive && s.agents[i].walk_step !== 'waiting') ? 'current' : ''}"><b>${group.label}</b><span>${group.role}</span><small>${group.status}</small></div>`).join('');
  if (s.config.algorithm === 'timed_scouts') {
    $('evidence').innerHTML = s.inferred_hole === null ? `<p>Testing v${s.depth}. Home has ${s.receipts.length} RETURN_OK receipt(s) for this depth.</p><p class="help">Safety needs one genuine completed trip. The black-hole decision waits for all ${s.config.fault_bound + 1} scout slots, including the honest scout’s deadline.</p>` : `<p class="evidence-row"><b>BH v${s.inferred_hole}</b><br>No completed-trip receipts after ${s.config.fault_bound + 1} deadlines.<br><small>A safe trip would have produced an honest receipt. Every guard made this deduction locally at home.</small></p>`;
    return;
  }
  const evidence = s.support.flatMap((ids, node) => ids.length ? [{ ids, node }] : []);
  $('evidence').innerHTML = evidence.length ? evidence.map(({ ids, node }) => `<p class="evidence-row"><b>v${node} · ${ids.length}/2 IDs</b><br>${ids.map(aid).join(', ')}<br><small>${ids.length >= 2 ? 'Two own trails certify the hole' : 'Insufficient independent evidence'}</small></p>`).join('') : '<p class="empty">No interrupted own trails confirmed yet. False warnings and missing reports do not add independent IDs.</p>';
}
function render() {
  const s = session.state;
  renderRing(); renderDecision(); renderBoard(); renderSchedule(); renderStages();
  $('run-label').textContent = `${s.config.nodes} NODES · ${s.config.algorithm === 'timed_scouts' ? `TIMED SCOUTS · f ≤ ${s.config.fault_bound} · ${s.config.agents} AGENTS` : s.config.algorithm === 'one_two_two' ? '1,2,2 · n KNOWN' : 'F → F → B · ALL AGENTS'}`;
  $('safe-count').textContent = `${s.visited.filter(Boolean).length} / ${s.config.nodes - 1}`;
  $('alive-count').textContent = `${s.agents.filter(a => a.alive).length} / ${s.config.agents}`;
  $('loss-count').textContent = s.agents.filter(a => !a.alive).length;
  $('danger-count').textContent = `${s.edges.filter(e => e === 'dangerous').length} / 2`;
  $('roster').innerHTML = s.agents.map(a => `<span class="agent-chip ${a.byzantine ? 'byz' : ''} ${a.alive ? '' : 'dead'}" title="${a.byzantine ? 'Byzantine' : 'Honest'}${a.identified ? '; false warning exposed' : ''}"><b>${aid(a.id)} · ${a.alive ? `v${a.node}` : 'lost'}${a.identified ? ' !' : ''}</b><span>${a.walk_step ?? a.role}</span><small>${a.known_hole === null ? 'No certificate received' : `Knows BH v${a.known_hole}`}</small></span>`).join('');
  $('event-log').innerHTML = s.log.slice(-150).reverse().map(log => `<div class="log-row ${log.kind}"><span class="log-round">R${String(log.round).padStart(3, '0')}</span><span class="log-kind">${log.kind}</span><span>${esc(log.text)}</span></div>`).join('');
  $('timeline').max = session.transitions.length; $('timeline').value = session.cursor;
  $('timeline').disabled = !session.transitions.length;
  $('timeline-label').textContent = `${session.cursor} / ${session.transitions.length}`;
  $('back').disabled = session.cursor === 0; $('restart').disabled = session.cursor === 0;
  $('step').disabled = s.phase === 'done' || (s.pending.length > 0 && $('control-mode').value === 'interactive' && session.cursor === session.transitions.length);
  $('play').disabled = s.phase === 'done'; $('export').disabled = false;
  if (suite?.active) lockSuite(true);
}
function tick() {
  if (!running) return;
  const waiting = session.state.pending.length > 0 && $('control-mode').value === 'interactive' && session.cursor === session.transitions.length;
  if (waiting || session.state.phase === 'done') { pause(); render(); return; }
  try {
    session.advance(); render();
    if (session.state.phase === 'done' || session.state.patrol_cycles >= stopAtPatrolCycle) { pause(); return; }
    timer = setTimeout(tick, Number($('speed').value));
  } catch (error) { pause(); showError(error); render(); }
}

function updateAlgorithmForm() {
  const ffb = $('algorithm').value === 'two_forward_one_back';
  const timed = $('algorithm').value === 'timed_scouts';
  $('fault-bound-field').hidden = !timed; $('fault-bound').disabled = !timed;
  $('verification-panel').hidden = !timed;
  $('agent-count').value = timed ? 2 * Number($('fault-bound').value) + 2 : 5;
  $('team-hint').textContent = timed ? '2f + 2 agents · f + 1 scouts, f + 1 guards' : '5 agents · fault bound 1';
  const bound = timed ? Number($('fault-bound').value) : 1;
  draftByzantine = new Set([...draftByzantine].filter(id => id < Number($('agent-count').value)).slice(0, bound));
  identityPicker();
  $('launch-gap-field').hidden = !ffb;
  $('role-help').textContent = timed ? `Select at most ${bound} Byzantine agents. The first ${bound + 1} are scouts; the remaining ${bound + 1} wait at home, then patrol. Every agent knows n and f.` : ffb ? 'Select at most one Byzantine agent. All five agents repeat clockwise, clockwise, counterclockwise, each from its own launch round.' : 'Select at most one Byzantine agent. A1 explores alone; P1=(A2,A3) and P2=(A4,A5) activate in stages. All agents know n.';
}
$('algorithm').addEventListener('change', () => { updateAlgorithmForm(); markDirty(); });
$('launch-gap').addEventListener('input', markDirty);
$('fault-bound').addEventListener('input', () => { updateAlgorithmForm(); markDirty(); });
$('setup').addEventListener('submit', guarded(createRun));
$('nodes').addEventListener('input', () => { nodeOptions(); markDirty(); });
$('agent-count').addEventListener('input', () => { identityPicker(); markDirty(); });
$('black-hole').addEventListener('change', markDirty);
$('identity-picker').addEventListener('click', event => {
  const button = event.target.closest('[data-agent]'); if (!button) return;
  const id = Number(button.dataset.agent);
  if (draftByzantine.has(id)) draftByzantine.delete(id);
  else { const bound = $('algorithm').value === 'timed_scouts' ? Number($('fault-bound').value) : 1; if (draftByzantine.size < bound) draftByzantine.add(id); }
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
  stopAtPatrolCycle = session.state.patrol_cycles + 1;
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
    if (file.size > 10000000) throw new Error('Run files must be smaller than 10 MB.');
    const next = Session.import(JSON.parse(await file.text()));
    replaceSession(next); $('preset').value = 'custom';
  } catch (error) { showError(error); }
  event.target.value = '';
});

function lockSuite(locked) {
  const controls = [...document.querySelectorAll('button, input, select')].filter(el => !['verify-stop', 'verify-export', 'speed', 'show-truth'].includes(el.id));
  if (locked) {
    lockedControls ??= new Map();
    for (const el of controls) {
      if (!lockedControls.has(el)) lockedControls.set(el, el.disabled);
      el.disabled = true;
    }
    for (const el of lockedControls.keys()) if (!el.isConnected) lockedControls.delete(el);
    $('verify-stop').disabled = false;
  } else {
    for (const [el, disabled] of lockedControls ?? []) el.disabled = disabled;
    lockedControls = null; $('verify-stop').disabled = true;
  }
}
function suiteStatus() {
  if (!suite) return;
  const passed = suite.results.filter(r => r.passed).length;
  $('verify-progress').max = suite.total; $('verify-progress').value = passed;
  const complete = suite.verified && passed === suite.total;
  $('verify-status').textContent = `${complete ? 'PASS — all classes verified.' : `${passed} / ${suite.total} classes verified.`} ${suite.active ? `Autoplay: ${Math.min(suite.tourIndex + 1, suite.total)} / ${suite.total}.` : suite.tourIndex === suite.total ? 'Autoplay complete.' : 'Stopped; the tour is incomplete.'}`;
  const placements = placementCount(suite.f);
  $('verify-coverage').textContent = `n = ${suite.nodes}, f ≤ ${suite.f}: ${suite.nodes - 1} hole locations × ${formatCount(placements)} fault placements. ${suite.checks.toLocaleString()} transition checks so far; ${formatCount(suite.executions)} complete message histories covered so far. Placement counts use the proved scout-slot symmetry; each class checks every legal message branch and two patrol periods. Tour frames may combine rounds; exported runs retain every step.`;
  $('verify-results').innerHTML = suite.results.slice(-50).map((r, i) => `<div class="verify-row ${r.passed ? 'pass' : 'fail'}"><b>${r.passed ? '✓' : '✕'} v${r.black_hole} · ${r.faulty_scouts} faulty scouts</b><span>${r.rounds} rounds · ${r.honest_survivors} honest guards survive</span><small>${formatCount(placementWeight(suite.f, r.faulty_scouts))} placements · ${r.branches} checked transitions${r.error ? ` · ${esc(r.error)}` : ''}</small></div>`).join('');
  $('verify-export').disabled = !suite.results.length;
}
function stopSuite() {
  if (!suite) return;
  suite.active = false; suite.worker?.terminate(); clearTimeout(suiteTimer); suiteTimer = null;
  lockSuite(false); render(); suiteStatus();
}
function tourTick() {
  if (!suite?.active) return;
  try {
    const result = suite.results[suite.tourIndex];
    if (!result) {
      if (suite.verified) { stopSuite(); return; }
      suiteTimer = setTimeout(tourTick, 100); return;
    }
    if (!suite.tourStarted) {
      replaceSession(new Session(result.config));
      suite.tourStarted = true;
    }
    const batch = Math.min(2000, Math.max(1, Math.ceil(result.rounds / 45)));
    session.advanceTour(batch); render();
    if (session.state.demo_complete) { suite.tourIndex++; suite.tourStarted = false; }
    suiteStatus();
    suiteTimer = setTimeout(tourTick, Math.min(200, Number($('speed').value)));
  } catch (error) { stopSuite(); showError(error); }
}
$('verify-start').addEventListener('click', guarded(() => {
  createRun();
  if (session.config.algorithm !== 'timed_scouts') throw new Error('Select Timed scouts to verify the general protocol.');
  const { nodes, fault_bound: f } = session.config;
  const worker = new Worker(new URL('./verify-worker.js?v=3', import.meta.url), { type: 'module' });
  suite = { nodes, f, worker, active: true, verified: false, total: (nodes - 1) * (f + 1), results: [], checks: 0, executions: 0n, tourIndex: 0, tourStarted: false };
  lockSuite(true); suiteStatus();
  worker.onmessage = ({ data }) => {
    if (!suite.active) return;
    if (data.type === 'case') {
      suite.results.push(data.result); suite.checks += data.result.branches;
      if (data.result.passed) suite.executions += executionCount(data.result);
      suiteStatus();
      if (!data.result.passed) { stopSuite(); showError(data.result.error || 'Verification failed.'); }
    } else if (data.type === 'complete') {
      suite.verified = true; worker.terminate(); suiteStatus();
    } else if (data.type === 'error' || data.type === 'failed') {
      stopSuite(); showError(data.error || 'Verification failed.');
    }
  };
  worker.onerror = event => { stopSuite(); showError(event.message || 'Verifier worker failed to load.'); };
  worker.postMessage({ nodes, fault_bound: f });
  tourTick();
}));
$('verify-stop').addEventListener('click', stopSuite);
$('verify-export').addEventListener('click', guarded(() => {
  if (!suite) return;
  const data = { format: 'ring-bhs-verification', version: 1, algorithm: 'timed_scouts', nodes: suite.nodes, fault_bound: suite.f, complete: suite.verified, classes_expected: suite.total, proof: 'PROOF.md', reduction: 'all message branches modulo non-return records; scout-slot symmetry; guards never write', results: suite.results };
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a'); link.href = url; link.download = `ring-bhs-proof-n${suite.nodes}-f${suite.f}.json`; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}));

const launchOptions = new URLSearchParams(window.location.search);
for (const [parameter, id, min, max] of [['n', 'nodes', 3, 40], ['f', 'fault-bound', 1, 12]]) {
  const value = Number(launchOptions.get(parameter));
  if (Number.isInteger(value) && value >= min && value <= max) $(id).value = value;
}
nodeOptions(); updateAlgorithmForm(); identityPicker();
try {
  await init({ module_or_path: new URL('./wasm/ring_bhs_bg.wasm?v=3', import.meta.url) });
  $('engine-status').textContent = '● Rust / Wasm ready';
  $('build').disabled = false; $('verify-start').disabled = false;
  createRun();
  if (launchOptions.get('verify') === '1') $('verify-start').click();
} catch (error) {
  $('engine-status').textContent = 'Engine unavailable';
  showError(`The WebAssembly engine could not load. Serve this folder over HTTP (or use the GitHub Pages URL), then reload. ${String(error)}`);
}
