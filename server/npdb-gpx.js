import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { todayInBangkok } from './_npdb/calendar.js';
import { snapshot } from './_npdb/data.js';
import { checkDate } from './_npdb/dates.js';

const headers = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' };

export function createGpx(root = 'dist', clock = () => new Date()) {
  const files = new Map();
  return async function fetch(request) {
    if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405, headers });
    const url = new URL(request.url);
    const id = url.pathname.match(/^\/npdb\/api\/v1\/trails\/([^/]+)\.gpx$/)?.[1] ?? url.searchParams.get('id');
    const missing = () => new Response(null, { status: 404, headers });
    if (!id || !/^[a-z0-9-]+$/.test(id)) return missing();
    const trail = snapshot(root).trails.find(t => t.id === id);
    if (!trail) return missing();
    const now = clock();
    const check = checkDate(trail, todayInBangkok(now), now);
    if (check.answer === 'closed') {
      return Response.json({ answer: check.answer, date: check.date, reason: check.summary, closures: check.closures },
        { status: 403, headers });
    }
    if (trail.route.status !== 'verified' || !trail.route.gpx) return missing();
    const filename = id + '.gpx';
    if (!files.has(id)) files.set(id, readFileSync(join('data/osm', id, filename)));
    return new Response(request.method === 'HEAD' ? null : files.get(id), { headers: {
      ...headers, 'Content-Type': 'application/gpx+xml', 'Content-Disposition': 'attachment; filename="' + filename + '"',
    } });
  };
}

export default { fetch: createGpx() };
