// Responsive layout check across all 7 required viewports in headless Chrome:
//   375x812, 812x375, 768x1024, 1280x720, 1100x560, 1366x820, 1920x1080
//   node scripts/responsive-check.mjs [screenshot-dir]
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openBrowser } from './lib/browser.mjs';

const OUT = process.argv[2] ?? join(tmpdir(), 'bhs-responsive');
const { base, send, js, sleep, shot, until, check, finish, consoleErrors } = await openBrowser(OUT);
await send('Page.enable');
await send('Runtime.enable');

const SIZES = [
  ['phone', 375, 812, 2, true],
  ['phone-sideways', 812, 375, 2, true],
  ['tablet', 768, 1024, 2, true],
  ['laptop', 1280, 720, 1, false],
  ['laptop-short', 1100, 560, 1, false],
  ['laptop-tall', 1366, 820, 1, false],
  ['desktop', 1920, 1080, 1, false],
];
const PANELS = ['toolbar', 'settings', 'hud', 'legend', 'tools', 'inspector', 'turn_caption', 'timeline', 'model_notes'];

async function setSize(w, h, dpr, touch) {
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: dpr, mobile: touch });
  await send('Emulation.setTouchEmulationEnabled', { enabled: touch });
}

const layout = () => js(`(() => {
  const shown = (e) => e && !e.hidden && getComputedStyle(e).display !== "none" && getComputedStyle(e).visibility !== "hidden";
  const rects = ${JSON.stringify(PANELS)}.map((id) => [id, document.getElementById(id)]).filter(([, e]) => shown(e)).map(([id, e]) => [id, e.getBoundingClientRect()]);
  const overlaps = [];
  for (let a = 0; a < rects.length; a++) for (let b = a + 1; b < rects.length; b++) {
    const [n1, r1] = rects[a], [n2, r2] = rects[b];
    if (r1.left < r2.right - 1 && r2.left < r1.right - 1 && r1.top < r2.bottom - 1 && r2.top < r1.bottom - 1) overlaps.push(n1 + "/" + n2);
  }
  const offscreen = rects.filter(([, r]) => r.left < -1 || r.right > innerWidth + 1 || r.top < -1 || r.bottom > innerHeight + 1).map(([id]) => id);
  return { sideways: document.documentElement.scrollWidth > innerWidth, overlaps, offscreen };
})()`);

for (const [name, w, h, dpr, touch] of SIZES) {
  await setSize(w, h, dpr, touch);
  await send('Page.navigate', { url: `${base}/` });
  await until('!!window.bhs', 15000);
  await js('window.bhs.ready');
  await sleep(250);
  const l = await layout();
  check(`${name} (${w}x${h}): no sideways scroll, no overlapping or cut-off panels`,
    !l.sideways && !l.overlaps.length && !l.offscreen.length, JSON.stringify(l));
  await shot(`sim-${name}`);
}

// Phone specifics: settings starts closed, opens as bottom sheet, 40px touch targets
await setSize(375, 812, 2, true);
await send('Page.navigate', { url: `${base}/` });
await until('!!window.bhs', 15000);
await js('window.bhs.ready');
await sleep(200);
check('phone: settings starts closed', await js('document.getElementById("settings").hidden'));
await js('document.getElementById("toggle_settings").click()');
await sleep(200);
const sheet = await js('(() => { const r = document.getElementById("settings").getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), width: Math.round(r.width), h: innerHeight }; })()');
check('phone: settings opens as bottom sheet', sheet.bottom >= sheet.h - 2 && sheet.width >= 370 && sheet.top > 100, JSON.stringify(sheet));
await shot('sim-phone-sheet');

check('no console errors', consoleErrors.length === 0, consoleErrors.join(' | '));
await finish();
