import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import mcp from './npdb-mcp.js';
import gpx from './npdb-gpx.js';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS' };

export async function handle(request) {
  const { pathname } = new URL(request.url);
  if (pathname === '/npdb/mcp') return mcp.fetch(request);
  if (!pathname.startsWith('/npdb/api/v1/')) return new Response(null, { status: 404 });
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (!['GET', 'HEAD'].includes(request.method)) {
    return new Response(null, { status: 405, headers: { ...cors, Allow: cors['Access-Control-Allow-Methods'] } });
  }
  if (/^\/npdb\/api\/v1\/trails\/[a-z0-9-]+\.gpx$/.test(pathname)) return gpx.fetch(request);
  if (/^\/npdb\/api\/v1\/(?:(?:parks|trails)(?:\/[a-z0-9-]+)?|openings|openapi)\.json$/.test(pathname)) {
    try {
      const bytes = await readFile('dist' + pathname);
      return new Response(request.method === 'HEAD' ? null : bytes, {
        headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8' },
      });
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return new Response(null, { status: 404, headers: cors });
}

export async function serve(req, res) {
  try {
    const { method, headers } = req;
    const body = ['GET', 'HEAD'].includes(method) ? undefined : Readable.toWeb(req);
    const request = new Request('http://localhost' + req.url, { method, headers, body, duplex: 'half' });
    const reply = await handle(request);
    res.writeHead(reply.status, Object.fromEntries(reply.headers));
    if (reply.body) Readable.fromWeb(reply.body).pipe(res);
    else res.end();
  } catch (error) {
    console.error(error);
    res.writeHead(500).end();
  }
}

if (import.meta.main) {
  const port = Number(process.env.PORT || 3000);
  const server = createServer(serve);
  server.listen(port, '127.0.0.1', () => console.log('http://127.0.0.1:' + server.address().port + '/npdb/api/v1/parks.json'));
}
