import init, { verify_timed_case } from './wasm/ring_bhs.js?v=3';

// Work off the UI thread. No random tests: Rust explores every allowed action
// at each writing opportunity and checks the exact return-record quotient.
self.onmessage = async ({ data: { nodes, fault_bound } }) => {
  try {
    await init({ module_or_path: new URL('./wasm/ring_bhs_bg.wasm?v=3', import.meta.url) });
    for (let hole = 1; hole < nodes; hole++) {
      for (let faulty = 0; faulty <= fault_bound; faulty++) {
        const result = JSON.parse(verify_timed_case(nodes, fault_bound, hole, faulty));
        self.postMessage({ type: 'case', result });
        if (!result.passed) { self.postMessage({ type: 'failed' }); return; }
      }
    }
    self.postMessage({ type: 'complete' });
  } catch (error) { self.postMessage({ type: 'error', error: String(error) }); }
};
