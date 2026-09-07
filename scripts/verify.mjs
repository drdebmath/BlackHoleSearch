// Reproduce the browser worker's exact checks in Node using the deployed Wasm.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { initSync, verify_timed_case } from '../assets/wasm/ring_bhs.js?v=3';
import { placementCount, executionCount } from '../assets/coverage.js';
const nodes = Number(process.argv[2] || 10), f = Number(process.argv[3] || 1);
initSync({ module: await readFile(new URL('../assets/wasm/ring_bhs_bg.wasm', import.meta.url)) });
const results = [];
let executions = 0n;
for (let h = 1; h < nodes; h++) for (let b = 0; b <= f; b++) {
  const r = JSON.parse(verify_timed_case(nodes, f, h, b));
  if (!r.passed) throw new Error(JSON.stringify(r));
  results.push(r); executions += executionCount(r);
}
const report = { format: 'ring-bhs-verification', version: 1, algorithm: 'timed_scouts', nodes, fault_bound: f, complete: true, classes_expected: (nodes - 1) * (f + 1), placement_count: placementCount(f).toString(), execution_count: executions.toString(), proof: '../PROOF.md', reduction: 'all message branches modulo non-return records; scout-slot symmetry; guards never write', results };
await mkdir(new URL('../verification/', import.meta.url), { recursive: true });
await writeFile(new URL(`../verification/n${nodes}-f${f}.json`, import.meta.url), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ nodes, f, classes: results.length, placements_per_hole: report.placement_count, transition_checks: results.reduce((n, r) => n + r.branches, 0), execution_count: report.execution_count }));
