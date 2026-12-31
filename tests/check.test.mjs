import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';

test('the input check names the file, fact and missing source', async t => {
  const cwd = mkdtempSync('.check-');
  t.after(() => rmSync(cwd, { recursive: true }));
  for (const dir of ['schema','data']) cpSync(dir, cwd + '/' + dir, { recursive: true });
  const file = cwd + '/data/trails/lan-son.json';
  const data = JSON.parse(readFileSync(file));
  const fact = data.facts.find(f => f.id === 'entry');
  delete fact.source;
  writeFileSync(file, JSON.stringify(data));
  await assert.rejects(promisify(execFile)(process.execPath, [resolve('scripts/check.mjs')], { cwd }), error => {
    assert.equal(error.code, 1);
    assert.match(error.stderr, /data\/trails\/lan-son\.json.*entry.*source/);
    return true;
  });
});

test('tree checks include untracked files and permit the booking link', async t => {
  const cwd = mkdtempSync('.tree-');
  t.after(() => rmSync(cwd, { recursive: true }));
  const run = promisify(execFile);
  await run('git', ['init', '--quiet'], { cwd });
  const check = () => run(process.execPath, [resolve('scripts/check-tree.mjs')], { cwd });
  const link = 'https://npes.dnp.go.th/e-booking/parks';
  writeFileSync(cwd + '/links.md', '[Book](' + link + ')\n' + link);
  await check();
  const examples = {
    'photo.png': 'image', 'file.csv': 'row', 'book.xlsx': 'file', 'text.woff': 'font',
    'raw.bin': Buffer.from([0]), 'oversize.txt': 'a'.repeat(1_000_001),
    'mail.txt': ['test', 'example.org'].join('@'), 'key.txt': ['-----BEGIN', 'PRIVATE KEY-----'].join(' '),
    'token.txt': 'ghp_' + 'a'.repeat(36), 'link.txt': link + '/extra',
  };
  for (const [file, body] of Object.entries(examples)) writeFileSync(cwd + '/' + file, body);
  await assert.rejects(check(), error => {
    assert.equal(error.code, 1);
    for (const file of Object.keys(examples)) assert.ok(error.stderr.includes(file + ' rejected'), error.stderr);
    return true;
  });
});

test('park phones and notices require an official DNP HTTPS source', async t => {
  const cwd = mkdtempSync('.check-');
  t.after(() => rmSync(cwd, { recursive: true }));
  for (const dir of ['schema', 'data']) cpSync(dir, cwd + '/' + dir, { recursive: true });
  const run = () => promisify(execFile)(process.execPath, [resolve('scripts/check.mjs')], { cwd });
  const file = cwd + '/data/parks.json';
  const parks = JSON.parse(readFileSync(file));
  const phone = parks['khelang-banphot'].phone;
  for (const host of ['example.org', 'portal.dnp.go.th.example.org', ['portal.dnp.go.th', 'example.org'].join('@')]) {
    phone.source = 'https://' + host + '/phone';
    writeFileSync(file, JSON.stringify(parks));
    await assert.rejects(run(), { stderr: /data\/parks\.json.*khelang-banphot.*phone.*source/ });
  }
  phone.source = 'https://catalog.dnp.go.th/phone';
  writeFileSync(file, JSON.stringify(parks));
  await run();

  const path = cwd + '/data/notices.json';
  const notices = JSON.parse(readFileSync(path));
  notices[0].source = 'https://example.org/notice';
  writeFileSync(path, JSON.stringify(notices));
  await assert.rejects(run(), { stderr: /data\/notices\.json.*source/ });
});
