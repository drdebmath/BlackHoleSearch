// Link state, ?embed mode, scroll-into-view autoplay, wheel passthrough, and mm:* postMessage API check:
//   node scripts/embed-check.mjs [screenshot-dir]
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openBrowser } from './lib/browser.mjs';

const OUT = process.argv[2] ?? join(tmpdir(), 'bhs-embed');
const { base, send, js, sleep, shot, until, check, finish, consoleErrors } = await openBrowser(OUT);
await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });

async function navigate(url) {
  await send('Page.navigate', { url: 'about:blank' });
  await sleep(40);
  await send('Page.navigate', { url });
}

// 1. Link restores algorithm, settings, speed; theme in link does not overwrite stored theme
await navigate(`${base}/`);
await until('!!window.bhs', 15000);
await js('localStorage.setItem("bhs-theme", "light"); true');

await navigate(`${base}/?algorithm=graph_bhs&topo=grid&grid_rows=2&grid_cols=3&hole=5&speed=20&theme=dark`);
await until('!!window.bhs', 15000);
await js('window.bhs.ready');
await sleep(200);
const linkState = await js(`({
  algo: document.getElementById("algorithm").value,
  topo: window.bhs.stats.topology,
  nodes: window.bhs.session.state.nodes,
  speed: document.getElementById("playback").value,
  appliedTheme: document.documentElement.dataset.theme,
  storedTheme: localStorage.getItem("bhs-theme"),
  state: window.bhs.state
})`);
check('link restores algorithm, topology, grid dimensions, speed and stays ready',
  linkState.algo === 'graph_bhs' && linkState.topo === 'grid' && linkState.nodes === 6 && linkState.speed === '20' && linkState.state === 'ready',
  JSON.stringify(linkState));
check('link theme applies without overwriting stored reader theme',
  linkState.appliedTheme === 'dark' && linkState.storedTheme === 'light', JSON.stringify(linkState));

// 2. Legacy link ?verify=1&n=5&f=1 still works
await navigate(`${base}/?verify=1&n=5&f=1`);
await until('!!window.bhs', 15000);
await js('window.bhs.ready');
await sleep(300);
const legacyVerify = await js('({ algo: document.getElementById("algorithm").value, n: window.bhs.session.config.nodes, f: window.bhs.session.config.fault_bound, panelOpen: !document.getElementById("verify_panel").hidden })');
check('legacy ?verify=1&n=5&f=1 opens verifier and restores n, f',
  legacyVerify.algo === 'timed_scouts' && legacyVerify.n === 5 && legacyVerify.f === 1 && legacyVerify.panelOpen, JSON.stringify(legacyVerify));

// 3. Embed iframe: chosen buttons only, whenFirstSeen autoplay on scroll, mm:* postMessage API
const ARTICLE = `<!doctype html><html><head><meta charset="utf-8"><style>
body { margin: 0; font: 16px system-ui; } .spacer { height: 1400px; }
iframe { display: block; width: 640px; height: 420px; border: 1px solid #ccc; margin: 24px auto; }
</style></head><body>
<div class="spacer">Article text above</div>
<iframe id="demo" src="${base}/?embed&controls=play,reset,step&algorithm=one_two_two&n=8&hole=4&autoplay=1"></iframe>
<div class="spacer">Article text below</div>
</body></html>`;

await navigate(`${base}/__blank`);
await until('document.readyState === "complete"', 10000);
await js(`document.open(); document.write(${JSON.stringify(ARTICLE)}); document.close(); true`);
await until('!!document.getElementById("demo").contentWindow.bhs', 15000);
await js('document.getElementById("demo").contentWindow.bhs.ready');
await sleep(250);

const embedPre = await js(`(() => {
  const w = document.getElementById("demo").contentWindow;
  const d = w.document;
  const vis = (id) => getComputedStyle(d.getElementById(id)).display !== "none";
  return {
    embedClass: d.body.classList.contains("embed"),
    play: vis("play"), reset: vis("reset"), step: vis("step_event"), speed: vis("playback"),
    settings: vis("settings"), hud: vis("hud"), openLink: !!d.getElementById("embed_open"),
    stateBeforeScroll: w.bhs.state
  };
})()`);
check('embed shows only chosen buttons (play, reset, step) and hides speed/settings/hud',
  embedPre.embedClass && embedPre.play && embedPre.reset && embedPre.step && !embedPre.speed && !embedPre.settings && !embedPre.hud && embedPre.openLink,
  JSON.stringify(embedPre));
check('embed waits off-screen before autoplaying', embedPre.stateBeforeScroll === 'ready', JSON.stringify(embedPre));

// Scroll into view -> starts playing via whenFirstSeen
await js('document.getElementById("demo").scrollIntoView({ block: "center" }); true');
await sleep(500);
const started = await js('document.getElementById("demo").contentWindow.bhs.state');
check('embed starts playing when scrolled into view', started === 'running' || started === 'ended', started);
await shot('embed-article');

// Test mm:* postMessage API (pause, step, reset, set, state)
const rpc = await js(`new Promise((resolve) => {
  const frame = document.getElementById("demo").contentWindow;
  const seen = {};
  const call = (id, method, params = {}) => new Promise((res) => {
    const h = (e) => { if (e.data?.type === "mm:result" && e.data.id === id) { window.removeEventListener("message", h); res(e.data); } };
    window.addEventListener("message", h);
    frame.postMessage({ type: "mm:call", id, method, params }, "*");
  });
  (async () => {
    seen.pause = await call("1", "pause");
    seen.reset = await call("2", "reset");
    seen.step = await call("3", "step", { unit: "event", count: 2 });
    seen.state = await call("4", "state");
    seen.set = await call("5", "set", { algorithm: "graph_bhs", settings: { topology: "tree", nodes: 7, black_hole: "6" } });
    seen.play = await call("6", "play");
    seen.pause2 = await call("7", "pause");
    resolve(seen);
  })();
})`);
check('mm:call pause/reset/step/state/set/play all succeed',
  rpc.pause.ok && rpc.reset.ok && rpc.step.ok && rpc.state.result.round === 2 && rpc.set.ok && rpc.set.result.algorithm === 'graph_bhs' && rpc.play.ok && rpc.pause2.ok,
  JSON.stringify(rpc));

check('no console errors', consoleErrors.length === 0, consoleErrors.join(' | '));
await finish();
