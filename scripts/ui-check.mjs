// End-to-end UI check of BlackHoleSearch (index.html, divide.html, docs.html) in headless Chrome:
//   node scripts/ui-check.mjs [screenshot-dir]
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openBrowser } from './lib/browser.mjs';

const OUT = process.argv[2] ?? join(tmpdir(), 'bhs-ui');
const { base, send, js, sleep, shot, key, click, until, check, finish, consoleErrors } = await openBrowser(OUT);

await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });

await send('Page.navigate', { url: `${base}/` });
check('main page loads to window.bhs', await until('!!window.bhs', 15000));
await js('window.bhs.ready');
await sleep(200);
check('initial state is ready', (await js('window.bhs.state')) === 'ready');
await shot('1-light-desktop');

// Toolbar stepping, timeline & step-back
await click('#step_event');
await sleep(100);
check('step_event advances round to 1', (await js('window.bhs.stats.round')) === 1);
await key('ArrowRight', 'ArrowRight', 39);
await sleep(100);
check('ArrowRight advances round to 2', (await js('window.bhs.stats.round')) === 2);
await key('ArrowLeft', 'ArrowLeft', 37);
await sleep(100);
check('ArrowLeft rewinds timeline to round 1', (await js('window.bhs.stats.round')) === 1);

// Settings change shows Reset to apply badge, Reset clears it
await js('window.bhs.settings.set("nodes", 12)');
await sleep(100);
check('changing a setting shows Reset to apply badge', (await js('!document.getElementById("dirty").hidden')));
await key('r', 'KeyR', 82);
await sleep(150);
check('R resets run and clears dirty badge', (await js('document.getElementById("dirty").hidden && window.bhs.session.config.nodes === 12')));

// Inspector: click node and agent, verify 6 fixed groups & observer spoiler tag
await js('document.querySelector(\'[data-node="5"]\').dispatchEvent(new MouseEvent("click", { bubbles: true }))');
await sleep(100);
const nodeInsp = await js(`(() => {
  const el = document.getElementById("inspector");
  const groups = [...el.querySelectorAll(".insp-group")].map(g => g.dataset.group);
  return { open: !el.hidden, groups, title: el.querySelector("[data-field=title]")?.textContent, hasObs: !!el.querySelector(".observer-tag") };
})()`);
check('clicking node opens inspector with all 6 fixed groups & observer tag',
  nodeInsp.open && nodeInsp.title === 'Node v5' && nodeInsp.groups.length === 6 && nodeInsp.hasObs, JSON.stringify(nodeInsp));

await js('document.querySelector(\'[data-agent="0"]\').dispatchEvent(new MouseEvent("click", { bubbles: true }))');
await sleep(100);
const agentInsp = await js(`(() => {
  const el = document.getElementById("inspector");
  return { open: !el.hidden, title: el.querySelector("[data-field=title]")?.textContent, hasWhy: (el.querySelector("[data-field=why]")?.textContent?.length || 0) > 10 };
})()`);
check('clicking agent updates inspector with identity, state and why',
  agentInsp.open && agentInsp.title === 'Agent A1' && agentInsp.hasWhy, JSON.stringify(agentInsp));

// Observer overlay toggle (B) hides hole marker
await key('b', 'KeyB', 66);
await sleep(100);
check('B toggles observer hole overlay off', (await js('window.bhs.renderer.options.showHole === false && !document.querySelector(".bhs-node.hole")')));
await key('b', 'KeyB', 66);
await sleep(100);
check('B toggles observer hole overlay back on', (await js('window.bhs.renderer.options.showHole === true && !!document.querySelector(".bhs-node.hole")')));

// 4-beat per-turn mode caption
await js('(() => { const s = document.getElementById("playback"); s.value = "turn:0.25"; s.dispatchEvent(new Event("change")); })()');
await click('#play');
await sleep(300);
const beatCap = await js('({ shown: !document.getElementById("turn_caption").hidden, pills: document.querySelectorAll("#turn_caption .beat-pill").length })');
check('per-turn speed shows 4-beat caption', beatCap.shown && beatCap.pills === 4, JSON.stringify(beatCap));
await click('#play');

// Log drawer (L), Shortcuts (?), Clean view (H), Theme (T)
await key('l', 'KeyL', 76);
await sleep(100);
check('L opens execution trace drawer', (await js('!document.getElementById("log_drawer").hidden')));
await key('l', 'KeyL', 76);
await sleep(100);

await key('?', 'Slash', 191, true);
await sleep(100);
check('? opens keyboard shortcuts overlay', (await js('!document.getElementById("shortcuts").hidden && document.querySelectorAll("#shortcuts kbd").length >= 10')));
await key('Escape', 'Escape', 27);
await sleep(100);

await key('h', 'KeyH', 72);
check('H enables clean view', (await js('document.body.classList.contains("clean")')));
await key('h', 'KeyH', 72);
check('H restores panels', (await js('!document.body.classList.contains("clean")')));

await key('t', 'KeyT', 84);
await key('t', 'KeyT', 84);
await sleep(150);
check('T cycles to dark theme', (await js('document.documentElement.dataset.theme === "dark"')));
await shot('2-dark-desktop');

// B8 General-graph BHS topologies & visual marks
const graphExamples = ['grid-gray', 'hypercube-f2f', 'black-link-grid', 'temporal-ring', 'strong-byz-multi'];
for (const exId of graphExamples) {
  await js(`window.bhs.applyExample(window.bhs.examples.find(e => e.id === ${JSON.stringify(exId)}))`);
  await click('#step_time');
  await click('#step_time');
  await sleep(100);
  const info = await js(`({
    topo: window.bhs.stats.topology,
    nodes: document.querySelectorAll(".bhs-node").length,
    edges: document.querySelectorAll(".bhs-edge, .bhs-edge-bl-core").length,
    agents: document.querySelectorAll(".bhs-agent").length,
    presenceShown: !document.getElementById("presence_strip").hidden,
    blShown: document.querySelectorAll(".bhs-edge-bl-core").length > 0,
    pebbleShown: document.querySelectorAll(".node-pebble-ring, .bhs-port-token").length > 0
  })`);
  check(`general-graph example ${exId} renders cleanly`, info.nodes >= 6 && info.edges >= 5 && info.agents >= 2, JSON.stringify(info));
  if (exId === 'temporal-ring') check('temporal ring shows presence strip', info.presenceShown);
  if (exId === 'black-link-grid') check('black link draws observer casing', info.blShown);
}
await shot('3-general-graph-dark');

// PNG export works
const pngOk = await js('window.bhs.exportPng().then(u => u.startsWith("data:image/png;base64,") && u.length > 1000)');
check('PNG export produces valid data URL', Boolean(pngOk));

// Divide viewer check
await send('Page.navigate', { url: `${base}/divide.html` });
check('divide.html loads to window.bhs_divide', await until('!!window.bhs_divide', 15000));
await js('window.bhs_divide.ready');
await click('#step_a1');
await sleep(100);
check('divide.html steps A1 cleanly', (await js('window.bhs_divide.state.steps')) === 1);
await shot('4-divide');

// Docs flowchart page check
await send('Page.navigate', { url: `${base}/docs.html` });
check('docs.html loads to window.docs', await until('!!window.docs', 10000));
await sleep(200);
const docsInfo = await js(`(() => {
  const charts = Object.keys(window.docs.DATA.charts);
  let steps = 0, codeSteps = 0;
  for (const id of charts) {
    window.docs.showChart(id);
    for (const s of window.docs.DATA.charts[id].order) {
      window.docs.showDetail(s);
      steps++;
      if (!document.getElementById("d_code").hidden && document.querySelectorAll("#d_src .line").length > 2) codeSteps++;
    }
  }
  return { count: charts.length, steps, codeSteps };
})()`);
check('docs.html renders all 7 charts with real Rust source code', docsInfo.count === 7 && docsInfo.codeSteps >= 20, JSON.stringify(docsInfo));
await shot('5-docs');

check('no console errors across all pages', consoleErrors.length === 0, consoleErrors.join(' | '));
await finish();
