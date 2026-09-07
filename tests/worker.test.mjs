import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';

// Exercise the actual worker module and streaming Wasm loader in a Node
// worker. The small adapter supplies browser message globals and file fetch;
// this is a module integration test, not browser/visual QA.
function worker() {
  const module = new URL('../assets/verify-worker.js', import.meta.url).href;
  const source = `
    import { parentPort } from 'node:worker_threads';
    import { readFile } from 'node:fs/promises';
    globalThis.self = { postMessage: data => parentPort.postMessage(data) };
    globalThis.fetch = async url => new Response(await readFile(url), { headers: { 'Content-Type': 'application/wasm' } });
    await import(${JSON.stringify(module)});
    parentPort.on('message', data => self.onmessage({ data }));
  `;
  return new Worker(new URL(`data:text/javascript,${encodeURIComponent(source)}`));
}
test('verifier worker reports every class, then completion, using streamed Wasm', async () => {
  const w = worker();
  try {
    const results = await new Promise((resolve, reject) => {
      const results = [];
      w.on('error', reject);
      w.on('message', message => {
        if (message.type === 'case') results.push(message.result);
        else if (message.type === 'complete') resolve(results);
        else reject(new Error(JSON.stringify(message)));
      });
      w.postMessage({ nodes: 5, fault_bound: 2 });
    });
    assert.equal(results.length, 12);
    assert.ok(results.every(r => r.passed));
    assert.equal(new Set(results.map(r => `${r.black_hole}:${r.faulty_scouts}`)).size, 12);
  } finally { await w.terminate(); }
});
