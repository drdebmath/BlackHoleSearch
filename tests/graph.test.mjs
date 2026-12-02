import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { initSync, GraphEngine } from '../assets/wasm/ring_bhs.js';

initSync({ module: await readFile(new URL('../assets/wasm/ring_bhs_bg.wasm', import.meta.url)) });

test('GraphEngine exposes all 6 topologies with finite normalized layouts and solves', () => {
  const cases = [
    { topology: { kind: 'ring', nodes: 8 }, agents: 3, holes: [4] },
    { topology: { kind: 'tree', nodes: 7, branching: 2 }, agents: 3, holes: [6] },
    { topology: { kind: 'grid', rows: 3, cols: 3 }, agents: 3, holes: [8] },
    { topology: { kind: 'complete', nodes: 5 }, agents: 3, holes: [3] },
    { topology: { kind: 'hypercube', dim: 3 }, agents: 3, holes: [7] },
    { topology: { kind: 'arbitrary', nodes: 6, edges: [[0,1],[1,2],[2,3],[3,4],[4,5],[5,0],[1,4],[2,5]] }, agents: 3, holes: [3] },
  ];
  for (const cfg of cases) {
    const eng = new GraphEngine(JSON.stringify(cfg));
    const s0 = JSON.parse(eng.snapshot());
    assert.equal(s0.layout.length, s0.nodes);
    for (const [x, y] of s0.layout) {
      assert.ok(Number.isFinite(x) && Number.isFinite(y));
      assert.ok(Math.abs(x) <= 1.05 && Math.abs(y) <= 1.05);
    }
    const sEnd = JSON.parse(eng.run_steps(400));
    assert.equal(sEnd.outcome, 'solved', `${cfg.topology.kind}: ${sEnd.outcome} (${sEnd.note})`);
    assert.deepEqual(sEnd.summary.discovered_holes, cfg.holes);
    eng.free();
  }
});

test('GraphEngine supports gray holes, black links, F2F, tokens, faults, and temporal dynamics', () => {
  const gray = new GraphEngine(JSON.stringify({
    topology: { kind: 'ring', nodes: 6 },
    agents: 4,
    timing: 'async',
    comm: 'tokens',
    tokens_per_agent: 2,
    hole_kind: { kind: 'gray', period: 2, active_phase: 1, pattern: null },
    holes: [3],
  }));
  const gEnd = JSON.parse(gray.run_steps(2500));
  assert.equal(gEnd.outcome, 'solved');
  assert.ok(gEnd.metrics.token_placements > 0);
  gray.free();

  const bl = new GraphEngine(JSON.stringify({
    topology: { kind: 'grid', rows: 2, cols: 3 },
    agents: 4,
    timing: 'sync',
    comm: 'whiteboard',
    holes: [],
    black_links: [[1, 4]],
  }));
  const bEnd = JSON.parse(bl.run_steps(400));
  assert.equal(bEnd.outcome, 'solved');
  assert.deepEqual(bEnd.summary.discovered_black_links, [[1, 4]]);
  bl.free();

  const f2f = new GraphEngine(JSON.stringify({
    topology: { kind: 'ring', nodes: 6 },
    agents: 3,
    timing: 'sync',
    comm: 'f2f',
    holes: [3],
  }));
  const fEnd = JSON.parse(f2f.run_steps(400));
  assert.equal(fEnd.outcome, 'solved');
  assert.ok(fEnd.metrics.f2f_exchanges > 0);
  f2f.free();

  const temporal = new GraphEngine(JSON.stringify({
    topology: { kind: 'ring', nodes: 6 },
    agents: 4,
    timing: 'sync',
    placement: { kind: 'dispersed' },
    holes: [3],
    dynamics: { kind: 'one_interval' },
    crash: [{ agent: 3, at_step: 2 }],
  }));
  const t0 = JSON.parse(temporal.snapshot());
  assert.ok(t0.edges.every(e => Array.isArray(e.presence) && e.presence.length === 24));
  const tEnd = JSON.parse(temporal.run_steps(400));
  assert.equal(tEnd.outcome, 'solved');
  temporal.free();
});
