import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { Duplex } from 'node:stream';
import { test } from 'node:test';
import { serve } from '../server/serve.mjs';

// Feed HTTP bytes through Node's parser without opening a listening socket.
async function request(method, path, fields = {}, body = '') {
  const chunks = [];
  const stream = new Duplex({
    read() {},
    write(chunk, encoding, done) { chunks.push(chunk); done(); },
  });
  const server = createServer(serve);
  const received = once(server, 'request');
  server.emit('connection', stream);
  const headers = { Host: 'localhost', Connection: 'close', 'Content-Length': Buffer.byteLength(body), ...fields };
  const lines = Object.entries(headers).map(([k, v]) => k + ': ' + v);
  stream.push([method + ' ' + path + ' HTTP/1.1', ...lines, '', body].join('\r\n'));
  const [, response] = await received;
  if (!response.writableFinished) await once(response, 'finish');
  stream.destroy();
  return Buffer.concat(chunks).toString('utf8');
}

test('the HTTP adapter serves JSON, GPX and MCP', async () => {
  const file = await request('GET', '/npdb/api/v1/trails/lan-son.json');
  assert.match(file, /^HTTP\/1.1 200/);
  assert.match(file, /access-control-allow-origin: \*/i);
  assert.match(file, /"id": "lan-son"/);
  const gpx = await request('GET', '/npdb/api/v1/trails/kew-mae-pan.gpx');
  assert.match(gpx, /^HTTP\/1.1 (200|403)/);
  if (gpx.startsWith('HTTP/1.1 403')) assert.doesNotMatch(gpx, /<trkpt/);
  else assert.match(gpx, /<trkpt/);
  const redirect = await request('GET', '/npdb/mcp', { Accept: 'text/html' });
  assert.match(redirect, /^HTTP\/1.1 303/);
  const tools = await request('POST', '/npdb/mcp', {
    'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
    'MCP-Protocol-Version': '2025-11-25',
  }, JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }));
  assert.match(tools, /^HTTP\/1.1 200/);
  assert.match(tools, /"check_date"/);
});
