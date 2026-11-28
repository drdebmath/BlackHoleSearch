import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, access } from 'node:fs/promises';

test('root and legacy entry points resolve their local scripts and styles', async () => {
  for (const page of ['../index.html', '../divide.html', '../legacy/index.html']) {
    const url = new URL(page, import.meta.url);
    const html = await readFile(url, 'utf8');
    for (const match of html.matchAll(/(?:src|href)="([^"#]+)"/g)) {
      if (/^(https?:|\.\/|legacy\/)/.test(match[1])) continue;
      await access(new URL(match[1], url));
    }
  }
});

test('all application DOM IDs exist and are unique', async () => {
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  const app = await readFile(new URL('../assets/app.js', import.meta.url), 'utf8');
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
  assert.equal(new Set(ids).size, ids.length);
  for (const match of app.matchAll(/\$\('([^']+)'\)/g)) assert.ok(ids.includes(match[1]), `Missing ${match[1]}`);
});

test('divide viewer DOM IDs exist and are unique', async () => {
  const html = await readFile(new URL('../divide.html', import.meta.url), 'utf8');
  const app = await readFile(new URL('../assets/divide.js', import.meta.url), 'utf8');
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
  assert.equal(new Set(ids).size, ids.length);
  for (const match of app.matchAll(/\$\('([^']+)'\)/g)) assert.ok(ids.includes(match[1]), `Missing ${match[1]}`);
});
