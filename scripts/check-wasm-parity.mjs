#!/usr/bin/env node
// Native/WASM parity: runs the native `ring-bhs` CLI and the packaged WASM module
// (assets/wasm/) on a deterministic fixture matrix and asserts identical results.
//
//   Divide: native `divide run` / `divide verify` vs DivideEngine / verify_divide.
//   Graph:  native `graph run` summary vs GraphEngine.run_steps(...).summary, fed the
//           exact config the native run recorded.
//
// Native binary: $RING_BHS, else $CARGO_TARGET_DIR/{release,debug}/ring-bhs, else target/.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initSync, GraphEngine, DivideEngine, verify_divide } from '../assets/wasm/ring_bhs.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const targetDir = process.env.CARGO_TARGET_DIR || join(root, 'target');
const bin = [process.env.RING_BHS, join(targetDir, 'release/ring-bhs'), join(targetDir, 'debug/ring-bhs')]
  .find((p) => p && existsSync(p));
if (!bin) {
  console.error('ring-bhs binary not found; run `cargo build -p bhs-cli` (or set RING_BHS)');
  process.exit(2);
}
initSync({ module: readFileSync(join(root, 'assets/wasm/ring_bhs_bg.wasm')) });
const tmp = mkdtempSync(join(tmpdir(), 'bhs-parity-'));
process.on('exit', () => rmSync(tmp, { recursive: true, force: true }));

function native(args) {
  const r = spawnSync(bin, args, { encoding: 'utf8' });
  assert.ok(r.stdout.trim(), `ring-bhs ${args.join(' ')} failed (exit ${r.status}): ${r.stderr}`);
  return { code: r.status, out: r.stdout.trim() ? JSON.parse(r.stdout) : null, stderr: r.stderr };
}

let checks = 0;
const ok = (name) => { checks++; console.log(`ok  ${name}`); };

// ---- Divide ---------------------------------------------------------------
const divideRuns = [
  ['round-robin', 8, 3, []],
  ['random', 11, 5, ['--seed', '7']],
  ['favor0', 9, 4, []],
  ['favor1', 10, 6, []],
  ['schedule', 8, 2, ['--schedule', '0,1,0,1,1,0,0,1']],
];
for (const [policy, nodes, hole, extra] of divideRuns) {
  const file = join(tmp, `divide-${policy}-${nodes}-${hole}.json`);
  const flags = policy === 'schedule' ? [] : ['--policy', policy];
  const n = native(['divide', 'run', '--nodes', nodes, '--hole', hole, ...flags, ...extra, '--out', file].map(String));
  const eng = DivideEngine.replay(readFileSync(file, 'utf8'));
  const snap = JSON.parse(eng.snapshot());
  assert.equal(snap.outcome, n.out.outcome, `divide ${policy} outcome`);
  assert.equal(snap.steps, n.out.steps, `divide ${policy} steps`);
  assert.deepEqual(snap.moves, n.out.moves, `divide ${policy} moves`);
  assert.equal(snap.total_moves, n.out.total_moves, `divide ${policy} total_moves`);
  assert.equal(snap.finished, n.out.complete, `divide ${policy} complete`);
  assert.equal(JSON.stringify(JSON.parse(eng.export())), JSON.stringify(JSON.parse(readFileSync(file, 'utf8'))), `divide ${policy} run-file round trip`);
  eng.free();
  ok(`divide run ${policy} n=${nodes} hole=${hole}: ${n.out.outcome}, ${n.out.steps} steps`);
}
for (const [nodes, hole] of [[5, 2], [8, 3], [10, 7]]) {
  const file = join(tmp, `verify-${nodes}-${hole}.json`);
  native(['divide', 'verify', '--nodes', nodes, '--hole', hole, '--out', file].map(String));
  const nat = JSON.parse(readFileSync(file, 'utf8')).results[0];
  const wasm = JSON.parse(verify_divide(nodes, hole));
  assert.deepEqual(wasm, nat, `divide verify n=${nodes} hole=${hole}`);
  ok(`divide verify n=${nodes} hole=${hole}: ${wasm.states} states`);
}

// ---- General graph --------------------------------------------------------
const G = (name, args) => ({ name, args });
const graphCases = [
  G('ring', ['--topology', 'ring', '--nodes', '8', '--agents', '3', '--hole', '3']),
  G('ring sync', ['--topology', 'ring', '--nodes', '9', '--timing', 'sync', '--hole', '4']),
  G('grid', ['--topology', 'grid:3x3', '--agents', '4', '--hole', '8']),
  G('tree', ['--topology', 'tree', '--nodes', '7', '--hole', '6']),
  G('complete random', ['--topology', 'complete', '--nodes', '5', '--policy', 'random', '--seed', '9', '--hole', '3']),
  G('hypercube', ['--topology', 'hypercube', '--dim', '3', '--hole', '7']),
  G('arbitrary', ['--topology', 'arbitrary', '--edges', '0-1,1-2,2-3,3-4,4-5,5-0,1-4,2-5', '--hole', '3']),
  G('byzantine weak', ['--topology', 'complete', '--nodes', '6', '--agents', '6', '--hole', '4', '--weak-byzantine', '1', '--fault-bound', '1']),
  G('byzantine strong', ['--topology', 'grid:3x3', '--agents', '8', '--hole', '8', '--strong-byzantine', '1', '--fault-bound', '1']),
  G('byzantine failed', ['--topology', 'ring', '--nodes', '8', '--agents', '5', '--hole', '4', '--weak-byzantine', '1', '--fault-bound', '1', '--comm', 'f2f']),
  G('crash incomplete', ['--topology', 'ring', '--nodes', '8', '--agents', '4', '--hole', '5', '--crash', '1@4']),
  G('gray hole', ['--topology', 'ring', '--nodes', '5', '--agents', '5', '--timing', 'sync', '--comm', 'tokens', '--hole', '4',
    '--hole-kind', 'gray', '--gray-period', '4', '--gray-active-phase', '1']),
  G('gray pattern', ['--topology', 'ring', '--nodes', '5', '--agents', '5', '--timing', 'sync', '--comm', 'tokens', '--hole', '4', '--hole-kind', 'gray', '--gray-pattern', '1,0,0,1']),
  G('black link', ['--topology', 'grid', '--rows', '2', '--cols', '3', '--black-links', '1-2']),
  G('f2f', ['--topology', 'ring', '--nodes', '8', '--comm', 'f2f', '--agents', '4', '--hole', '4']),
  G('temporal 1-interval', ['--topology', 'ring', '--nodes', '6', '--dynamics', '1-interval', '--hole', '3']),
  G('temporal seeded', ['--topology', 'complete', '--nodes', '6', '--dynamics', '1-interval-seeded:5', '--hole', '4']),
  G('temporal periodic', ['--topology', 'ring', '--nodes', '6', '--dynamics', 'periodic:3', '--hole', '3']),
  G('adversarial', ['--topology', 'ring', '--nodes', '8', '--policy', 'adversarial', '--hole', '4']),
];
const MAX_STEPS = 5000; // GraphEngine.run_steps caps at 5000
// Step-budget exhaustion is the one intended difference: native `run` marks the run
// `incomplete` ("reached max_steps"), while the interactive GraphEngine stays `running`
// so the viewer can keep stepping. Everything else must match exactly.
const budgetCase = ['--topology', 'ring', '--nodes', '8', '--agents', '3', '--hole', '3'];
{
  const BUDGET = 10;
  const file = join(tmp, 'graph-budget.json');
  const n = native(['graph', 'run', ...budgetCase, '--max-steps', String(BUDGET), '--out', file]);
  const eng = new GraphEngine(JSON.stringify(JSON.parse(readFileSync(file, 'utf8')).config));
  const snap = JSON.parse(eng.run_steps(BUDGET));
  assert.equal(n.out.outcome, 'incomplete');
  assert.equal(snap.summary.outcome, 'running');
  const strip = ({ outcome, note, ...rest }) => rest;
  assert.deepEqual(strip(snap.summary), strip(n.out), 'graph step budget: summaries differ beyond outcome/note');
  eng.free();
  ok(`graph step budget (${BUDGET}): native incomplete / wasm running, ${n.out.steps} steps, otherwise identical`);
}
for (const { name, args } of graphCases) {
  const file = join(tmp, `graph-${checks}.json`);
  const n = native(['graph', 'run', ...args, '--max-steps', String(MAX_STEPS), '--out', file]);
  const runFile = JSON.parse(readFileSync(file, 'utf8'));
  const eng = new GraphEngine(JSON.stringify(runFile.config));
  const snap = JSON.parse(eng.run_steps(MAX_STEPS));
  assert.deepEqual(snap.summary, n.out, `graph ${name}: wasm summary != native summary`);
  assert.equal(snap.outcome, n.out.outcome, `graph ${name}: outcome`);
  assert.equal(snap.summary.steps, n.out.steps, `graph ${name}: steps`);
  assert.deepEqual(JSON.parse(eng.export_run()).summary, runFile.summary, `graph ${name}: run-file summary`);
  eng.free();
  ok(`graph ${name}: ${n.out.outcome}, ${n.out.steps} steps, ${n.out.total_moves} moves`);
}

console.log(`wasm parity: ${checks} checks passed (native ${bin.replace(root + '/', '')})`);
