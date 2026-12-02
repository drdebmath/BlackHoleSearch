/* BlackHoleSearch declarative settings schema for assets/kit/settings-kit.js.
 * Covers all Mobility Matters assumption axes:
 *   Setup:  topology (Topology & Placement), start (Team & Protocol)
 *   Model:  memory (Communication & Node Memory), faults (Faults & Hazards)
 *   Timing: scheduler (Timing & Dynamics) */

export const ALGORITHMS = [
  {
    id: 'timed_scouts',
    label: 'Timed scouts · known n · every f > 0',
    short: 'Timed scouts',
    family: 'ring',
    brief: 'Uses 2f + 2 agents (f + 1 scouts, f + 1 guards). Scouts walk d edges clockwise and back on non-overlapping slots; guards infer the hole locally from missing home receipts.',
    proofLink: 'PROOF.md',
  },
  {
    id: 'one_two_two',
    label: '1,2,2 · solo + two cautious pairs',
    short: '1,2,2',
    family: 'ring',
    brief: 'A1 explores clockwise alone for an n-round epoch; cautious pairs P1=(A2,A3) and P2=(A4,A5) activate in stages and certify the hole from two independent interrupted trails.',
  },
  {
    id: 'two_forward_one_back',
    label: 'Two forward, one back · all agents',
    short: 'Two forward, one back',
    family: 'ring',
    brief: 'Every agent repeats port sequence 0, 0, 1 from its launch round. Two expired backward-return obligations from distinct IDs certify the next clockwise neighbor.',
  },
  {
    id: 'graph_bhs',
    label: 'General-graph BHS · S#32–S#36',
    short: 'General-graph BHS',
    family: 'graph',
    brief: 'Port-labelled cautious exploration over arbitrary topologies (ring, tree, grid, complete, hypercube) with sync/async timing, whiteboard/F2F/token communication, gray holes, black links, crash/Byzantine faults, and temporal edges.',
  },
];

export const isRingAlgo = (algo) => algo !== 'graph_bhs';

export function nodeCountOf(values) {
  if (isRingAlgo(values.algorithm)) return Math.max(3, Math.min(40, Number(values.nodes) || 10));
  switch (values.topology) {
    case 'grid': return Math.max(4, (Number(values.grid_rows) || 3) * (Number(values.grid_cols) || 3));
    case 'hypercube': return 1 << Math.max(2, Math.min(4, Number(values.hypercube_dim) || 3));
    default: return Math.max(3, Math.min(40, Number(values.nodes) || 8));
  }
}

export function parseEdges(text, n) {
  const out = [];
  const seen = new Set();
  for (const part of String(text || '').split(/[\n,;]+/)) {
    const m = part.trim().match(/^(\d+)\s*[-:\s]\s*(\d+)$/);
    if (!m) continue;
    const u = Number(m[1]), v = Number(m[2]);
    if (u === v || u < 0 || v < 0 || u >= n || v >= n) continue;
    const a = Math.min(u, v), b = Math.max(u, v);
    const k = `${a}:${b}`;
    if (!seen.has(k)) { seen.add(k); out.push([a, b]); }
  }
  return out;
}

export function parseIntList(text, max) {
  const out = [];
  const seen = new Set();
  for (const part of String(text || '').split(/[\s,;]+/)) {
    if (!part) continue;
    const v = Number(part);
    if (Number.isInteger(v) && v >= 0 && v < max && !seen.has(v)) {
      seen.add(v);
      out.push(v);
    }
  }
  return out.sort((a, b) => a - b);
}

export const TABS = [
  ['setup', 'Setup'],
  ['model', 'Model'],
  ['timing', 'Timing'],
];

export const GROUPS = [
  {
    id: 'topology',
    label: 'Topology & placement',
    tab: 'setup',
    open: true,
    describe: (v) => {
      const n = nodeCountOf(v);
      const topo = isRingAlgo(v.algorithm) ? 'oriented ring' : v.topology;
      const place = isRingAlgo(v.algorithm) ? 'rooted at v0' : v.placement;
      return `${n} nodes (${topo}), ${place}. Hole hidden from honest agents.`;
    },
  },
  {
    id: 'start',
    label: 'Team & protocol',
    tab: 'setup',
    open: true,
  },
  {
    id: 'memory',
    label: 'Communication & node memory',
    tab: 'model',
    open: true,
  },
  {
    id: 'faults',
    label: 'Faults & hazards',
    tab: 'model',
    open: true,
    slot: { id: 'fault_slots', className: 'fault-slots' },
  },
  {
    id: 'scheduler',
    label: 'Timing & dynamics',
    tab: 'timing',
    open: true,
  },
];

export const SETTINGS = [
  // ---- Topology & Placement ----
  {
    key: 'topology',
    group: 'topology',
    label: 'Topology',
    kind: 'select',
    value: 'ring',
    options: [
      ['ring', 'Ring'],
      ['tree', 'Tree'],
      ['grid', 'Grid'],
      ['complete', 'Complete (K_n)'],
      ['hypercube', 'Hypercube (Q_d)'],
      ['arbitrary', 'Arbitrary custom edges'],
    ],
    hint: 'Underlying port-labelled graph topology.',
  },
  {
    key: 'nodes',
    group: 'topology',
    label: 'Nodes (n)',
    kind: 'range',
    min: 3,
    max: 40,
    step: 1,
    value: 10,
    showIf: (v) => isRingAlgo(v.algorithm) || !['grid', 'hypercube'].includes(v.topology),
    hint: 'Number of vertices in the graph (known to agents).',
  },
  {
    key: 'tree_branching',
    group: 'topology',
    label: 'Tree branching',
    kind: 'range',
    min: 2,
    max: 5,
    step: 1,
    value: 2,
    parent: 'topology',
    showIf: (v) => !isRingAlgo(v.algorithm) && v.topology === 'tree',
    hint: 'Maximum children per internal node in the tree.',
  },
  {
    key: 'grid_rows',
    group: 'topology',
    label: 'Grid rows',
    kind: 'range',
    min: 2,
    max: 6,
    step: 1,
    value: 3,
    parent: 'topology',
    showIf: (v) => !isRingAlgo(v.algorithm) && v.topology === 'grid',
    hint: 'Row count of the 2D grid.',
  },
  {
    key: 'grid_cols',
    group: 'topology',
    label: 'Grid columns',
    kind: 'range',
    min: 2,
    max: 6,
    step: 1,
    value: 3,
    parent: 'topology',
    showIf: (v) => !isRingAlgo(v.algorithm) && v.topology === 'grid',
    hint: 'Column count of the 2D grid.',
  },
  {
    key: 'hypercube_dim',
    group: 'topology',
    label: 'Hypercube dimension (d)',
    kind: 'range',
    min: 2,
    max: 4,
    step: 1,
    value: 3,
    parent: 'topology',
    showIf: (v) => !isRingAlgo(v.algorithm) && v.topology === 'hypercube',
    hint: 'Produces 2^d vertices connected along single-bit flips.',
  },
  {
    key: 'custom_edges',
    group: 'topology',
    label: 'Custom edges',
    kind: 'text',
    value: '0-1, 1-2, 2-3, 3-4, 4-5, 5-0, 1-4, 2-5',
    parent: 'topology',
    showIf: (v) => !isRingAlgo(v.algorithm) && v.topology === 'arbitrary',
    dialog: {
      id: 'edges_editor',
      title: 'Custom graph edges',
      label: 'Undirected edges',
      help: 'List undirected edges as <code>u-v</code> separated by commas or newlines (vertices 0 to n−1).',
    },
    status: (v) => {
      const n = nodeCountOf(v);
      const edges = parseEdges(v.custom_edges, n);
      return {
        text: `${edges.length} valid edge${edges.length === 1 ? '' : 's'} on ${n} nodes`,
        error: edges.length < n - 1,
      };
    },
  },
  {
    key: 'placement',
    group: 'topology',
    label: 'Initial placement',
    kind: 'select',
    value: 'rooted',
    options: [
      ['rooted', 'Rooted (co-located at v0)'],
      ['dispersed', 'Dispersed (scattered safe nodes)'],
    ],
    hint: 'Where agents start at step 0.',
  },
  {
    key: 'black_hole',
    group: 'topology',
    label: 'Primary hole (observer)',
    kind: 'select',
    value: '5',
    options: (v) => {
      const n = nodeCountOf(v);
      const opts = [];
      if (!isRingAlgo(v.algorithm)) opts.push(['none', 'None (black link only)']);
      for (let i = 1; i < n; i++) opts.push([String(i), `v${i}`]);
      return opts;
    },
    hint: 'Observer-only ground truth: honest agents never read this coordinate.',
  },
  {
    key: 'extra_holes',
    group: 'topology',
    label: 'Additional holes',
    kind: 'line',
    value: '',
    placeholder: 'e.g. 2, 6',
    more: true,
    showIf: (v) => !isRingAlgo(v.algorithm),
    hint: 'Comma-separated extra black/gray hole node IDs (for multiple-hole graphs).',
  },
  {
    key: 'black_links',
    group: 'topology',
    label: 'Black links (u-v)',
    kind: 'line',
    value: '',
    placeholder: 'e.g. 1-4',
    more: true,
    showIf: (v) => !isRingAlgo(v.algorithm),
    hint: 'Hazardous edges that destroy traversing agents without trace.',
  },

  // ---- Team & Protocol ----
  {
    key: 'fault_bound',
    group: 'start',
    label: 'Fault bound (f)',
    kind: 'range',
    min: 1,
    max: 12,
    step: 1,
    value: 1,
    showIf: (v) => v.algorithm === 'timed_scouts',
    hint: 'Maximum number of Byzantine agents tolerated (team = 2f + 2).',
  },
  {
    key: 'agents',
    group: 'start',
    label: 'Team size',
    kind: 'range',
    min: 2,
    max: 26,
    step: 1,
    value: 4,
    hint: 'Total number of agents in the search team.',
    note: (v) => {
      if (v.algorithm === 'timed_scouts') return `2f + 2 = ${2 * Number(v.fault_bound) + 2}: f+1 scouts, f+1 guards.`;
      if (v.algorithm === 'one_two_two') return 'Fixed 5 agents: A1 solo, P1=(A2,A3), P2=(A4,A5).';
      if (v.algorithm === 'two_forward_one_back') return 'Fixed 5 agents, staggered by launch gap.';
      return 'Honest + optional faulty agents exploring the graph.';
    },
  },
  {
    key: 'launch_gap',
    group: 'start',
    label: 'Launch gap (rounds)',
    kind: 'range',
    min: 0,
    max: 12,
    step: 1,
    value: 1,
    showIf: (v) => v.algorithm === 'two_forward_one_back',
    hint: '0 starts everyone together; 3 separates full F,F,B movement cycles.',
  },

  // ---- Communication & Node Memory ----
  {
    key: 'comm',
    group: 'memory',
    label: 'Communication',
    kind: 'select',
    value: 'whiteboard',
    options: [
      ['whiteboard', 'Whiteboard (per-node memory)'],
      ['f2f', 'Face-to-face (zero node memory)'],
      ['tokens', 'Movable tokens / pebbles'],
    ],
    hint: 'How agents exchange exploration state and port marks.',
  },
  {
    key: 'tokens_per_agent',
    group: 'memory',
    label: 'Tokens per agent',
    kind: 'range',
    min: 1,
    max: 6,
    step: 1,
    value: 2,
    parent: 'comm',
    showIf: (v) => !isRingAlgo(v.algorithm) && v.comm === 'tokens',
    hint: 'Conserved pebbles carried initially by each agent.',
  },
  {
    key: 'agent_ids_fixed',
    group: 'memory',
    label: 'Agent identities',
    kind: 'fixed',
    value: 'distinct',
    text: 'Distinct IDs (A1…Ak)',
    local: true,
    hint: 'Fixed: each agent carries a distinct ID; strong Byzantine agents may forge IDs.',
  },

  // ---- Faults & Hazards ----
  {
    key: 'hole_kind',
    group: 'faults',
    label: 'Hazard kind',
    kind: 'select',
    value: 'black',
    options: [
      ['black', 'Black hole (always active)'],
      ['gray', 'Gray hole (intermittent)'],
    ],
    hint: 'Gray holes absorb periodically and require synchronous timing without crash faults.',
  },
  {
    key: 'gray_period',
    group: 'faults',
    label: 'Gray period',
    kind: 'range',
    min: 2,
    max: 8,
    step: 1,
    value: 2,
    parent: 'hole_kind',
    showIf: (v) => !isRingAlgo(v.algorithm) && v.hole_kind === 'gray',
    hint: 'Steps per gray-hole activity cycle.',
  },
  {
    key: 'gray_active',
    group: 'faults',
    label: 'Active steps / cycle',
    kind: 'range',
    min: 1,
    max: 4,
    step: 1,
    value: 1,
    parent: 'hole_kind',
    showIf: (v) => !isRingAlgo(v.algorithm) && v.hole_kind === 'gray',
    hint: 'Number of absorbing steps at the start of each period.',
  },
  {
    key: 'fault_kind',
    group: 'faults',
    label: 'Agent fault model',
    kind: 'select',
    value: 'weak_byzantine',
    options: [
      ['none', 'Fault-free (honest team)'],
      ['crash', 'Crash faults (halt permanently)'],
      ['weak_byzantine', 'Weak Byzantine (message lies)'],
      ['strong_byzantine', 'Strong Byzantine (lies + forged IDs)'],
    ],
    hint: 'Fault capability of the agents picked below.',
  },
  {
    key: 'crash_step',
    group: 'faults',
    label: 'Crash at step',
    kind: 'range',
    min: 1,
    max: 20,
    step: 1,
    value: 2,
    parent: 'fault_kind',
    showIf: (v) => !isRingAlgo(v.algorithm) && v.fault_kind === 'crash',
    hint: 'Step at which selected crash-faulty agents halt in place.',
  },
  {
    key: 'control_mode',
    group: 'faults',
    label: 'Adversary control',
    kind: 'select',
    value: 'automatic',
    local: true,
    options: [
      ['automatic', 'Apply action schedule'],
      ['interactive', 'Pause at each writing opportunity'],
    ],
    showIf: (v) => isRingAlgo(v.algorithm),
    hint: 'Interactive pauses play whenever a Byzantine agent has a writing opportunity.',
  },
  {
    key: 'preset',
    group: 'faults',
    label: 'Default Byzantine policy',
    kind: 'select',
    value: 'silence',
    local: true,
    options: [
      ['silence', 'Always omit writes'],
      ['false0', 'False port 0 warnings'],
      ['false1', 'False port 1 warnings'],
      ['alternate', 'Alternate port 0 / port 1'],
      ['custom', 'Per-agent defaults'],
    ],
    showIf: (v) => isRingAlgo(v.algorithm),
    hint: 'Default message action for Byzantine agents unless overridden on an event.',
  },

  // ---- Timing & Dynamics ----
  {
    key: 'timing',
    group: 'scheduler',
    label: 'Timing model',
    kind: 'select',
    value: 'sync',
    options: [
      ['sync', 'Synchronous rounds'],
      ['async', 'Asynchronous atomic steps'],
    ],
    hint: 'Synchronous advances all agents per round; asynchronous activates one agent per step.',
  },
  {
    key: 'async_policy',
    group: 'scheduler',
    label: 'Async scheduler',
    kind: 'select',
    value: 'round_robin',
    parent: 'timing',
    options: [
      ['round_robin', 'Round-robin'],
      ['random', 'Random interleaving'],
      ['adversarial', 'Adversarial (delay progress)'],
    ],
    showIf: (v) => !isRingAlgo(v.algorithm) && v.timing === 'async',
    hint: 'Policy choosing which enabled agent acts next.',
  },
  {
    key: 'seed',
    group: 'scheduler',
    label: 'Scheduler seed',
    kind: 'number',
    min: 1,
    max: 999999,
    step: 1,
    value: 7,
    dice: 'Random seed',
    parent: 'async_policy',
    showIf: (v) => !isRingAlgo(v.algorithm) && v.timing === 'async' && v.async_policy === 'random',
    hint: 'Deterministic seed for random asynchronous schedules.',
  },
  {
    key: 'dynamics',
    group: 'scheduler',
    label: 'Edge dynamics',
    kind: 'select',
    value: 'static',
    options: [
      ['static', 'Static graph'],
      ['one_interval', '1-interval · rotating single edge'],
      ['one_interval_seeded', '1-interval · seeded multi-edge removal'],
      ['periodic', 'Periodic edge schedule'],
    ],
    hint: 'Whether edges can temporarily disappear while maintaining connectivity.',
  },
  {
    key: 'dynamics_period',
    group: 'scheduler',
    label: 'Temporal period (K)',
    kind: 'range',
    min: 2,
    max: 8,
    step: 1,
    value: 3,
    parent: 'dynamics',
    showIf: (v) => !isRingAlgo(v.algorithm) && v.dynamics === 'periodic',
    hint: 'Edge e is absent when (round + e) mod K = 0.',
  },
  {
    key: 'dynamics_seed',
    group: 'scheduler',
    label: 'Edge schedule seed',
    kind: 'number',
    min: 0,
    max: 999999,
    step: 1,
    value: 7,
    dice: 'Random seed',
    parent: 'dynamics',
    showIf: (v) => !isRingAlgo(v.algorithm) && v.dynamics === 'one_interval_seeded',
    hint: 'Selects the spanning tree retained on alternating rounds.',
  },
];

export const BHS_SCHEMA = { TABS, GROUPS, SETTINGS };

export const LINK_ALIASES = {
  n: 'nodes',
  f: 'fault_bound',
  hole: 'black_hole',
  gap: 'launch_gap',
  topo: 'topology',
};

export const EXPLAIN_INFO = {
  explained: new Set(['topology', 'black_hole', 'comm', 'hole_kind', 'fault_kind', 'timing', 'dynamics', 'fault_bound']),
  explain(key) {
    const map = {
      topology: {
        title: 'Graph topology',
        paras: ['Ring algorithms run on an oriented synchronous ring. Switch the algorithm to General-graph BHS to explore trees, grids, complete graphs, hypercubes, and custom graphs.'],
      },
      black_hole: {
        title: 'Primary hole (observer truth)',
        paras: ['Honest agents never see this value. It is used solely by the engine to destroy arriving agents and by the observer-only overlay toggle (B).'],
      },
      comm: {
        title: 'Communication & node memory',
        paras: ['Whiteboards store attributed records on every node. Face-to-face uses zero node memory and exchanges facts only on co-location; tokens use conserved movable pebbles.'],
      },
      hole_kind: {
        title: 'Black vs gray hole',
        paras: ['A black hole absorbs every arriving agent. A gray hole is intermittent and only absorbs during its active phase, requiring cautious re-probing.'],
      },
      fault_kind: {
        title: 'Agent fault model',
        paras: ['Weak Byzantine agents follow movements but may lie or omit writes. Strong Byzantine agents may also forge identities and deviate; crash agents halt permanently.'],
      },
      timing: {
        title: 'Synchronous vs asynchronous',
        paras: ['In synchronous rounds every live agent acts together. In asynchronous mode one agent acts per atomic step, and delayed agents look identical to lost ones.'],
      },
      dynamics: {
        title: 'Temporal edge dynamics',
        paras: ['In 1-interval connected or periodic temporal graphs, absent edges appear dotted and delay traversals until they reappear.'],
      },
      fault_bound: {
        title: 'Byzantine fault bound f',
        paras: ['Timed scouts guarantees black-hole identification for every positive f using 2f + 2 agents (f + 1 scouts and f + 1 guards).'],
      },
    };
    return map[key] ?? null;
  },
};

export const EXAMPLES = [
  {
    id: 'timed-f1',
    title: 'Timed scouts · f = 1',
    note: '10-node ring, 4 agents, 1 Byzantine scout',
    algorithm: 'timed_scouts',
    settings: { nodes: 10, fault_bound: 1, black_hole: '5' },
    byzantine: [0],
  },
  {
    id: 'one-two-two',
    title: '1,2,2 · solo + two pairs',
    note: '10-node ring, 5 agents, A1 Byzantine',
    algorithm: 'one_two_two',
    settings: { nodes: 10, black_hole: '5' },
    byzantine: [0],
  },
  {
    id: 'ffb-gap3',
    title: 'Two forward, one back (gap 3)',
    note: '10-node ring, staggered cycles, survives to certify',
    algorithm: 'two_forward_one_back',
    settings: { nodes: 10, black_hole: '5', launch_gap: 3 },
    byzantine: [],
  },
  {
    id: 'grid-gray',
    title: 'Grid 3×3 · gray hole + tokens',
    note: 'Synchronous cautious walk with pebbles and an intermittent gray hole',
    algorithm: 'graph_bhs',
    settings: {
      topology: 'grid', grid_rows: 3, grid_cols: 3, placement: 'rooted',
      black_hole: '8', extra_holes: '', black_links: '', agents: 4,
      comm: 'tokens', tokens_per_agent: 2, hole_kind: 'gray', gray_period: 2, gray_active: 1,
      fault_kind: 'none', timing: 'sync', async_policy: 'round_robin', dynamics: 'static',
    },
    byzantine: [],
  },
  {
    id: 'hypercube-f2f',
    title: 'Hypercube Q₃ · F2F (zero memory)',
    note: '8-node 3-cube, dispersed start, face-to-face co-location only',
    algorithm: 'graph_bhs',
    settings: {
      topology: 'hypercube', hypercube_dim: 3, placement: 'dispersed',
      black_hole: '7', extra_holes: '', black_links: '', agents: 4,
      comm: 'f2f', hole_kind: 'black', fault_kind: 'none', timing: 'sync', dynamics: 'static',
    },
    byzantine: [],
  },
  {
    id: 'tree-leaf',
    title: 'Binary tree · leaf hole',
    note: '7-node tree, rooted at v0, whiteboard cautious walk',
    algorithm: 'graph_bhs',
    settings: {
      topology: 'tree', nodes: 7, tree_branching: 2, placement: 'rooted',
      black_hole: '6', extra_holes: '', black_links: '', agents: 3,
      comm: 'whiteboard', hole_kind: 'black', fault_kind: 'none', timing: 'async', async_policy: 'round_robin', dynamics: 'static',
    },
    byzantine: [],
  },
  {
    id: 'black-link-grid',
    title: 'Grid 2×3 · black link',
    note: 'No hole vertex — edge (v1, v4) destroys traversing agents',
    algorithm: 'graph_bhs',
    settings: {
      topology: 'grid', grid_rows: 2, grid_cols: 3, placement: 'rooted',
      black_hole: 'none', extra_holes: '', black_links: '1-4', agents: 4,
      comm: 'whiteboard', hole_kind: 'black', fault_kind: 'none', timing: 'sync', dynamics: 'static',
    },
    byzantine: [],
  },
  {
    id: 'temporal-ring',
    title: 'Temporal ring · 1-interval + crash',
    note: 'Dynamic edges with presence strip + crash fault at step 2',
    algorithm: 'graph_bhs',
    settings: {
      topology: 'ring', nodes: 8, placement: 'dispersed',
      black_hole: '4', extra_holes: '', black_links: '', agents: 4,
      comm: 'whiteboard', hole_kind: 'black', fault_kind: 'crash', crash_step: 2,
      timing: 'sync', dynamics: 'one_interval',
    },
    byzantine: [3],
  },
  {
    id: 'strong-byz-multi',
    title: 'Complete K₆ · 2 holes + strong Byzantine',
    note: 'Multiple black holes with forged-ID strong Byzantine agent',
    algorithm: 'graph_bhs',
    settings: {
      topology: 'complete', nodes: 6, placement: 'rooted',
      black_hole: '3', extra_holes: '5', black_links: '', agents: 6,
      comm: 'whiteboard', hole_kind: 'black', fault_kind: 'strong_byzantine',
      timing: 'sync', dynamics: 'static',
    },
    byzantine: [0],
  },
];

export function locksForAlgorithm(algorithm, values) {
  if (algorithm === 'timed_scouts') {
    const f = Math.max(1, Math.min(12, Number(values.fault_bound) || 1));
    return {
      topology: { value: 'ring', reason: 'Timed scouts is defined on an oriented ring.' },
      placement: { value: 'rooted', reason: 'All agents start co-located at home v0.' },
      agents: { value: 2 * f + 2, reason: 'Fixed to 2f + 2 (f + 1 scouts, f + 1 guards).' },
      comm: { value: 'whiteboard', reason: 'Uses attributed home/node whiteboards.' },
      hole_kind: { value: 'black', reason: 'Assumes one always-active black hole.' },
      fault_kind: { value: 'weak_byzantine', reason: 'Message-only Byzantine fault model.' },
      timing: { value: 'sync', reason: 'Relies on synchronous round deadlines.' },
      dynamics: { value: 'static', reason: 'Assumes a static ring.' },
    };
  }
  if (algorithm === 'one_two_two' || algorithm === 'two_forward_one_back') {
    return {
      topology: { value: 'ring', reason: 'Defined on an oriented ring.' },
      placement: { value: 'rooted', reason: 'All agents start at home v0.' },
      agents: { value: 5, reason: 'Fixed 5-agent team (f = 1).' },
      comm: { value: 'whiteboard', reason: 'Uses attributed node whiteboards.' },
      hole_kind: { value: 'black', reason: 'Assumes one always-active black hole.' },
      fault_kind: { value: 'weak_byzantine', reason: 'Message-only Byzantine fault model.' },
      timing: { value: 'sync', reason: 'Runs in synchronous rounds.' },
      dynamics: { value: 'static', reason: 'Assumes a static ring.' },
    };
  }
  if (!isRingAlgo(algorithm) && values.hole_kind === 'gray') {
    return { timing: { value: 'sync', reason: 'Gray-hole probes require a synchronous return deadline.' } };
  }
  return {};
}

export function buildRingConfig(values, byzantine) {
  const algo = values.algorithm;
  const nodes = Math.max(3, Math.min(40, Number(values.nodes) || 10));
  const bhRaw = Number(values.black_hole);
  const black_hole = Number.isInteger(bhRaw) && bhRaw >= 1 && bhRaw < nodes ? bhRaw : Math.min(5, nodes - 1);
  const fault_bound = algo === 'timed_scouts' ? Math.max(1, Math.min(12, Number(values.fault_bound) || 1)) : 1;
  const agents = algo === 'timed_scouts' ? 2 * fault_bound + 2 : 5;
  const launch_gap = Math.max(0, Math.min(12, Number(values.launch_gap) || 1));
  const cleanByz = [...byzantine].filter((id) => id >= 0 && id < agents).slice(0, fault_bound).sort((a, b) => a - b);
  return { nodes, black_hole, agents, algorithm: algo, fault_bound, launch_gap, byzantine: cleanByz };
}

export function buildGraphConfig(values, faultAgents) {
  const n = nodeCountOf(values);
  let topology;
  switch (values.topology) {
    case 'tree':
      topology = { kind: 'tree', nodes: n, branching: Math.max(2, Number(values.tree_branching) || 2) };
      break;
    case 'grid':
      topology = { kind: 'grid', rows: Math.max(2, Number(values.grid_rows) || 3), cols: Math.max(2, Number(values.grid_cols) || 3) };
      break;
    case 'complete':
      topology = { kind: 'complete', nodes: n };
      break;
    case 'hypercube':
      topology = { kind: 'hypercube', dim: Math.max(2, Math.min(4, Number(values.hypercube_dim) || 3)) };
      break;
    case 'arbitrary': {
      let edges = parseEdges(values.custom_edges, n);
      if (edges.length < n - 1) edges = Array.from({ length: n }, (_, i) => [i, (i + 1) % n]);
      topology = { kind: 'arbitrary', nodes: n, edges };
      break;
    }
    default:
      topology = { kind: 'ring', nodes: n };
      break;
  }

  const holesSet = new Set();
  if (values.black_hole !== 'none') {
    const bh = Number(values.black_hole);
    if (Number.isInteger(bh) && bh >= 1 && bh < n) holesSet.add(bh);
  }
  for (const h of parseIntList(values.extra_holes, n)) {
    if (h !== 0 || values.placement === 'dispersed') holesSet.add(h);
  }
  const black_links = parseEdges(values.black_links, n);
  if (holesSet.size === 0 && black_links.length === 0) holesSet.add(Math.min(Math.max(1, Math.floor(n / 2)), n - 1));
  const holes = [...holesSet].sort((a, b) => a - b);

  const placement = values.placement === 'dispersed' ? { kind: 'dispersed' } : { kind: 'rooted', home: 0 };
  const agents = Math.max(2, Math.min(26, Number(values.agents) || 4));
  const timing = values.hole_kind === 'gray' || values.timing === 'sync' ? 'sync' : 'async';
  const policy = values.async_policy === 'random'
    ? { kind: 'random', seed: Math.max(1, Number(values.seed) || 7) }
    : values.async_policy === 'adversarial'
      ? { kind: 'adversarial' }
      : { kind: 'round_robin' };
  const comm = ['whiteboard', 'f2f', 'tokens'].includes(values.comm) ? values.comm : 'whiteboard';
  const hole_kind = values.hole_kind === 'gray'
    ? { kind: 'gray', period: Math.max(2, Number(values.gray_period) || 2), active_phase: Math.max(1, Number(values.gray_active) || 1), pattern: null }
    : { kind: 'black' };
  const dynamics = values.dynamics === 'one_interval'
    ? { kind: 'one_interval' }
    : values.dynamics === 'one_interval_seeded'
      ? { kind: 'one_interval_seeded', seed: Math.max(0, Number(values.dynamics_seed) || 0) }
    : values.dynamics === 'periodic'
      ? { kind: 'periodic', period: Math.max(2, Number(values.dynamics_period) || 3) }
      : { kind: 'static' };

  const cleanFaults = [...faultAgents].filter((id) => id >= 0 && id < agents).sort((a, b) => a - b);
  const crash = values.fault_kind === 'crash' && values.hole_kind !== 'gray'
    ? cleanFaults.map((agent) => ({ agent, at_step: Math.max(1, Number(values.crash_step) || 2) }))
    : [];
  const weak_byzantine = values.fault_kind === 'weak_byzantine' ? cleanFaults : [];
  const strong_byzantine = values.fault_kind === 'strong_byzantine' ? cleanFaults : [];

  return {
    topology,
    agents,
    timing,
    policy,
    placement,
    comm,
    tokens_per_agent: Math.max(1, Number(values.tokens_per_agent) || 2),
    hole_kind,
    holes,
    black_links,
    crash,
    weak_byzantine,
    strong_byzantine,
    dynamics,
  };
}
