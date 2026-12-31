import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Ajv from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { createMcp } from '../server/npdb-mcp.js';
import { createGpx } from '../server/npdb-gpx.js';
import { snapshot } from '../server/_npdb/data.js';
import { checkDate } from '../server/_npdb/dates.js';
import { runTool } from '../server/_npdb/tools.js';

const root = 'dist';
const url = 'https://example.org/npdb/mcp';
const headers = { accept: 'application/json, text/event-stream', 'content-type': 'application/json',
  'mcp-protocol-version': '2025-11-25', origin: 'https://another.example.org' };
const now = new Date('2026-12-31T12:00:00+07:00');
let instant = now;
const fetchMcp = createMcp(root, () => instant);

async function rpc(method, params = {}) {
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method, params });
  const response = await fetchMcp(new Request(url, { method: 'POST', headers, body }));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('access-control-allow-origin'), '*');
  const text = await response.text();
  const message = JSON.parse(text.split('\n').findLast(line => line.startsWith('data:'))?.slice(5) ?? text);
  assert.equal(message.error, undefined);
  return message.result;
}

async function call(name, args = {}) {
  const result = await rpc('tools/call', { name, arguments: args });
  assert.ok(!result.isError, result.content[0].text.slice(0, 200));
  assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
  return result.structuredContent;
}

test('CORS, HTTP methods and byte limit', async () => {
  const options = await fetchMcp(new Request(url, { method: 'OPTIONS' }));
  assert.equal(options.status, 204);
  assert.match(options.headers.get('access-control-allow-methods'), /POST/);
  assert.match(options.headers.get('access-control-allow-headers'), /MCP-Protocol-Version/i);
  assert.equal((await fetchMcp(new Request(url))).status, 405);
  const body = 'ก'.repeat(22000);
  assert.equal((await fetchMcp(new Request(url, { method: 'POST', headers, body }))).status, 413);
});

test('a browser GET redirects to the connect page', async () => {
  const response = await fetchMcp(new Request(url, { headers: { accept: 'text/html,application/xhtml+xml,*/*;q=0.8' } }));
  assert.equal(response.status, 303);
  assert.equal(response.headers.get('location'), 'https://outsidersthailand.com/npdb/connect');
  assert.equal(response.headers.get('vary'), 'Accept');
  assert.equal(response.headers.get('cache-control'), 'no-store');
});

test('other GETs and unsupported methods stay 405', async () => {
  for (const [method, accept] of [
    ['GET', 'text/event-stream'], ['GET', '*/*'], ['GET', headers.accept], ['GET', 'text/event-stream, text/html;q=0'],
    ['HEAD', 'text/html'], ['DELETE', 'text/html'],
  ]) {
    const response = await fetchMcp(new Request(url, { method, headers: { accept } }));
    assert.equal(response.status, 405, method + ' ' + accept);
    assert.equal(response.headers.get('allow'), 'POST, OPTIONS');
  }
});

test('JSON-RPC arrays are rejected before any tool runs', async () => {
  let called = false;
  const handler = createMcp(root, () => { called = true; return now; });
  const request = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'search_parks' } };
  for (const body of [' \n' + JSON.stringify([request, { ...request, id: 2 }]), '[]']) {
    const response = await handler(new Request(url, { method: 'POST', headers, body }));
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), {
      jsonrpc: '2.0', id: null, error: { code: -32600, message: 'JSON-RPC batches are not supported.' },
    });
  }
  assert.equal(called, false);
});

test('whole-park closure is also reported by GPX for a trail without a route', async () => {
  const clock = () => new Date('2027-08-01T05:00:00Z');
  const gpx = createGpx(root, clock);
  const data = snapshot(root);
  const args = { place: 'doi-luang-doi-nok', date: '2027-08-01' };
  const answer = runTool(data, 'check_date', args, clock());
  assert.equal(answer.answer, 'closed');
  const response = await gpx(new Request('https://example.org/api/npdb-gpx?id=' + args.place));
  assert.equal(response.status, 403);
  assert.equal((await response.json()).answer, answer.answer);
});

test('a whole-park portal note stops an open answer and a closure still wins', () => {
  const trail = structuredClone(snapshot(root).trails.find(t => t.id === 'kew-mae-pan'));
  const source = snapshot(root).parks.find(p => p.id === 'mae-charim').notes.find(n => n.scope === 'park').source;
  trail.notes = [{ scope: 'park', source, text: { th: 'ปิด', en: 'Portal closure note' } }];
  const answer = checkDate(trail, '2027-01-16', now);
  assert.equal(answer.answer, 'unknown');
  assert.match(answer.summary, /Portal closure note/);
  assert.ok(answer.sources.some(s => s.url === source.url));
  assert.equal(checkDate(trail, '2027-07-15', now).answer, 'closed');
});

test('a park closure blocks a verified route during the trail’s usual season', async () => {
  const data = snapshot(root);
  const trail = data.trails.find(t => t.id === 'kew-mae-pan');
  const parentClosure = data.parks.find(p => p.id === 'doi-luang').closures.find(c => c.scope === 'park');
  trail.closures.push({ ...parentClosure, matched: false, periods: [{ kind: 'dated', from: '2027-01-16', to: '2027-01-17' }] });
  try {
    const clock = () => new Date('2027-01-16T05:00:00Z');
    assert.equal(checkDate(trail, '2027-01-16', clock()).answer, 'closed');
    const response = await createGpx(root, clock)(new Request('https://example.org/api/npdb-gpx?id=kew-mae-pan'));
    assert.equal(response.status, 403);
    assert.equal((await response.json()).closures[0].scope, 'park');
  } finally {
    trail.closures.pop();
  }
});

test('conditional walk steps require an explicit open status and are quoted and sourced', () => {
  for (const [id, day, phrase] of [
    ['swallow-cave', '2027-03-20', 'เปิด มี.ค.–เม.ย. ตามระดับน้ำ'],
    ['khao-luang', '2027-03-20', 'มี 3 เส้นทาง ออกตามวันที่อุทยานกำหนด'],
  ]) {
    const trail = structuredClone(snapshot(root).trails.find(t => t.id === id));
    const step = trail.steps.find(s => s.rows.some(r => r.text.th === phrase));
    const source = step.source;
    const answer = checkDate(trail, day, now);
    assert.equal(answer.answer, 'unknown', id);
    assert.ok(answer.summary.includes('"' + phrase + '"'), answer.summary);
    assert.ok(answer.sources.some(s => s.url === source.url && s.checked === source.checked));
    const status = { from: day, to: day, state: 'over', source };
    trail.booking.status.unshift(status);
    assert.equal(checkDate(trail, day, now).answer, 'unknown');
    status.state = 'open';
    assert.equal(checkDate(trail, day, now).answer, 'open');
    status.state = 'closed';
    assert.equal(checkDate(trail, day, now).answer, 'closed');
  }
});

test('dated search results cite their own table and park notes compactly', () => {
  const data = snapshot(root);
  const args = { name: 'mae charim', date: '2027-01-16' };
  const { parks } = runTool(data, 'search_parks', args, now);
  const { sources } = runTool(data, 'check_date', { place: parks[0].id, date: args.date }, now);
  assert.equal(sources.length, 2);
  assert.deepEqual(parks[0].on_date.sources, sources.map(({ url, checked }) => ({ url, checked })));
});

test('read-only tools and planning prompt with optional arguments', async () => {
  const { tools } = await rpc('tools/list');
  assert.deepEqual(tools.map(t => t.name).sort(),
    ['check_date', 'get_park', 'get_trail', 'next_openings', 'search_parks', 'trip_brief']);
  assert.ok(!('stay' in tools.find(t => t.name === 'search_parks').inputSchema.properties));
  for (const { annotations, title, description } of tools) {
    assert.ok(title && description && annotations.readOnlyHint && annotations.idempotentHint);
    assert.equal(annotations.openWorldHint, false);
  }
  for (const args of [{}, { trail: 'ลานสน', date: '2027-01-16' }]) {
    const { messages } = await rpc('prompts/get', { name: 'plan_my_trip', arguments: args });
    assert.match(messages[0].content.text, /experience, group/);
  }
});

test('ambiguous names, misses and invalid dates', async () => {
  const ambiguous = await rpc('tools/call', { name: 'get_trail', arguments: { trail: 'doi luang' } });
  assert.ok(ambiguous.isError);
  assert.ok(ambiguous.structuredContent.candidates.length > 1);
  const date = '2027-01-16';
  const sameId = await rpc('tools/call', { name: 'check_date', arguments: { place: 'phu-kradueng', date } });
  assert.ok(sameId.isError);
  for (const { place, kind } of sameId.structuredContent.candidates) {
    assert.equal((await call('check_date', { place, date })).place.kind, kind);
  }
  const missing = await rpc('tools/call', { name: 'get_park', arguments: { park: 'Atlantis' } });
  assert.ok(missing.isError);
  assert.match(missing.content[0].text, /search_parks/);
  const invalid = await rpc('tools/call', { name: 'check_date', arguments: { place: 'lan-son', date: '2027-02-29' } });
  assert.ok(invalid.isError);
});

test('Bangkok date range and walk evidence', async () => {
  const check = (date, place = 'ลานสน') => call('check_date', { place, date });
  assert.match((await check('2026-12-30')).summary, /passed/);
  assert.equal((await check('2027-12-30', 'kew-mae-pan')).answer, 'open');
  assert.match((await check('2027-12-31')).summary, /364/);
  assert.equal((await check('2027-02-07', 'phu-soi-dao-2102')).answer, 'unknown');
  const open = await check('2027-01-16');
  assert.match(open.summary, /^Open.*10 Jan.*1 Feb.*DNP.*checked.*Call/);
  assert.equal((await check('2027-02-10')).answer, 'closed');
  assert.equal((await check('2027-01-06', 'doi-luang-chiang-dao')).answer, 'closed');
  const conflict = await check('2027-01-16', 'mae-charim');
  assert.equal(conflict.answer, 'unknown');
  assert.match(conflict.summary, /portal.*table/);
  assert.match((await check('2027-05-06', 'khun-nam-pua')).summary, /Thai and English dates disagree/);
  assert.equal((await check('2027-07-15', 'doi-inthanon')).answer, 'partly_closed');
});

test('booking windows and unmatched periods do not prove walking is open', async () => {
  const { openings } = await call('next_openings', { limit: 1 });
  assert.equal(openings.length, 1);
  assert.ok(Date.parse(openings[0].opens_at) > now);
  const trail = structuredClone(snapshot(root).trails.find(t => t.id === 'khao-chang-phueak'));
  const day = '2027-01-16';
  const before = checkDate(trail, day, now);
  assert.equal(before.answer, 'open');
  assert.equal(before.booking.state, 'soon');
  const after = new Date('2027-01-03T12:00:00+07:00');
  const during = checkDate(trail, day, after);
  assert.match(during.booking.summary, /places are unknown/i);
  trail.closures[0].matched = false;
  assert.equal(checkDate(trail, day, after).answer, 'unknown');
  trail.booking.status.unshift({ from: day, to: day, state: 'closed', source: trail.source });
  assert.equal(checkDate(trail, day, after).answer, 'closed');
});

test('brief starts with today, gives sources, costs, unknowns and guide advice', async () => {
  const brief = await call('trip_brief', { trail: 'Lan Son' });
  assert.equal(Object.keys(brief)[0], 'date_check');
  assert.match(brief.date_check.summary, /today in Bangkok/);
  assert.equal(brief.date_check.date, '2026-12-31');
  assert.ok(brief.not_known.find(f => f.id === 'guide').ask[0] === brief.call[0].number && brief.call[0].source);
  assert.ok(brief.walk.daylight.source);
  assert.ok(brief.costs.some(f => f.id === 'entry'));
  assert.ok(brief.check_yourself.advice.some(a => a.id === 'weather'));
  assert.ok(brief.sources.every(s => s.checked && s.url));
});

test('GPX checks the ID first and gates cached data at Bangkok midnight', async () => {
  const request = id => new Request('https://example.org/api/npdb-gpx?id=' + encodeURIComponent(id));
  assert.equal((await createGpx('/missing')(request('../bad'))).status, 404);
  const gpx = createGpx(root, () => instant);
  assert.equal((await gpx(request('missing'))).status, 404);
  assert.equal((await gpx(request('lan-son'))).status, 404);
  const trail = 'kew-mae-pan';
  try {
    for (const [stamp, closed] of [
      ['2027-05-31T16:59:59Z', false], ['2027-05-31T17:00:00Z', true],
      ['2027-10-31T16:59:59Z', true], ['2027-10-31T17:00:00Z', false],
    ]) {
      instant = new Date(stamp);
      const file = await gpx(request(trail));
      const result = await call('get_trail', { trail });
      assert.ok(Object.keys(result).indexOf('guide') < Object.keys(result).indexOf('route'));
      assert.equal(file.headers.get('cache-control'), 'no-store');
      if (closed) {
        assert.equal(file.status, 403);
        assert.equal((await file.json()).closures[0].periods[0].from, '06-01');
        assert.equal(result.route.gpx, null);
        assert.match(result.route.reason, /closed/);
      } else {
        assert.equal(file.status, 200);
        assert.match(file.headers.get('content-disposition'), /attachment.*kew-mae-pan.gpx/);
        assert.match(await file.text(), /<trkpt/);
        assert.ok(result.route.gpx.url);
      }
    }
  } finally { instant = now; }
});

test('schema rejects invented values, unsourced notes and extra fields', () => {
  const spec = JSON.parse(readFileSync(join(root, 'npdb/api/v1/openapi.json'), 'utf8'));
  const ajv = new Ajv({ strict: false });
  addFormats(ajv);
  ajv.addSchema(spec, 'npdb');
  const valid = ajv.getSchema('npdb#/components/schemas/Fact');
  const { facts } = snapshot(root).trails.find(t => t.id === 'lan-son');
  const unknown = facts.find(f => f.status === 'unknown');
  const known = facts.find(f => f.note);
  assert.ok(valid(unknown) && valid(known));
  assert.equal(valid({ ...unknown, value: known.value }), false);
  assert.equal(valid({ ...known, note_source: null }), false);
  assert.equal(valid({ ...known, extra: 'bad' }), false);
});

test('a trail the park has not announced is unknown, and a booked-out season is still a walking season', async () => {
  const data = structuredClone(snapshot(root));
  const ask = (place, date) => runTool(data, 'check_date', { place, date }, now);
  const trail = data.trails.find(t => t.id === 'mokoju');
  trail.booking.status = [{ state: 'over', from: '2026-11-01', to: '2027-01-31', source: trail.source }];
  const step = trail.steps.find(s => s.at.from);
  Object.assign(step.at, { from: '2026-11-01', to: '2027-01-31' });
  trail.steps = [step];
  step.rows = [{ text: { th: 'ยังไม่พบประกาศว่าเปิดเดินไหม', en: 'Trail opening notice not found yet' } }];
  const held = ask('mokoju', '2027-01-20');
  assert.equal(held.answer, 'unknown');
  assert.match(held.summary, /notice not found/);
  assert.equal(held.booking.state, 'over');
  step.rows = [];
  assert.equal(ask('mokoju', '2027-01-20').answer, 'open');
});

test('a search without filters stays short', async () => {
  const result = runTool(snapshot(root), 'search_parks', { date: '2027-01-16' }, now);
  assert.equal(result.total, 156);
  assert.ok(result.shown < result.total && result.note);
  assert.ok(JSON.stringify(result).length < 60_000, String(JSON.stringify(result).length));
});

test('a whole-park row closes Similan and its next season needs a walking notice', () => {
  const similan = snapshot(root).trails.find(t => t.id === 'similan');
  const at = new Date('2026-12-31T05:00:00Z');
  assert.equal(checkDate(similan, '2027-07-01', at).answer, 'closed');
  const nextSeason = checkDate(similan, '2027-10-20', at);
  assert.equal(nextSeason.answer, 'unknown');
  assert.match(nextSeason.summary, /No walking notice covers this date yet/);
  assert.equal(new Set(similan.closures.map(c => JSON.stringify(c.periods))).size, similan.closures.length);
});

test('missing walking weekdays cannot turn a booking window into an open day', async () => {
  const place = 'san-nok-wua';
  const day = await call('check_date', { place, date: '2027-01-05' });
  assert.equal(day.answer, 'unknown');
  assert.match(day.summary, /weekday/);
  const nextSeason = await call('check_date', { place, date: '2027-11-15' });
  assert.equal(nextSeason.answer, 'unknown');
  assert.match(nextSeason.summary, /No walking notice covers this date yet/);
  assert.equal((await call('check_date', { place, date: '2027-07-01' })).answer, 'closed');
});

test('booking-required trails need a dated walking notice', async () => {
  for (const [place, date] of [['mokoju', '2027-11-15'], ['khao-chang-phueak', '2027-11-01'],
    ['khun-nam-pua', '2027-04-30']]) {
    const result = await call('check_date', { place, date });
    assert.equal(result.answer, 'unknown', place);
    assert.match(result.summary, /No walking notice covers this date yet/i);
  }
  for (const [place, date, answer] of [['kew-mae-pan', '2027-11-15', 'open'],
    ['mokoju', '2027-07-01', 'closed'], ['khun-nam-pua', '2027-04-25', 'open'],
    ['phu-wae', '2027-01-02', 'open'], ['phu-wae', '2027-01-03', 'open'],
    ['phu-wae', '2027-01-04', 'closed']]) {
    assert.equal((await call('check_date', { place, date })).answer, answer, place + ' ' + date);
  }
});

test('Khun Nam Pua walks after 14 February have no booking announcement', async () => {
  for (const [date, state] of [['2027-02-14', 'open'], ['2027-04-25', 'unknown']]) {
    const result = await call('check_date', { place: 'khun-nam-pua', date });
    assert.equal(result.answer, 'open', date);
    assert.equal(result.booking.state, state, date);
  }
});

test('a Thai and English date disagreement affects only the dates and places in dispute', async () => {
  for (const [place, date, answer] of [
    ['namtok-sai-khao', '2027-10-01', 'unknown'],
    ['namtok-sai-khao', '2027-12-16', 'unknown'],
    ['op-khan', '2027-10-16', 'partly_closed'],
    ['khun-nam-pua', '2027-05-06', 'closed'],
  ]) {
    const result = await call('check_date', { place, date });
    assert.equal(result.answer, answer, place);
    assert.match(result.summary, /Thai and English dates disagree/);
  }
  assert.equal((await call('check_date', { place: 'namtok-sai-khao', date: '2027-10-15' })).answer, 'closed');
  const trail = structuredClone(snapshot(root).trails.find(t => t.id === 'kew-mae-pan'));
  trail.closures[0].english_periods = [{ kind: 'annual', from: '01-16', to: '01-17' }];
  assert.equal(checkDate(trail, '2027-01-16', now).answer, 'unknown');
  assert.equal(checkDate(trail, '2027-01-18', now).answer, 'open');
  assert.equal(checkDate(trail, '2027-07-01', now).answer, 'closed');
});

test('Similan shows parent spot notices without changing the island trail answer', async () => {
  const trail = await call('get_trail', { trail: 'similan' });
  const park = snapshot(root).parks.find(p => p.id === 'mu-ko-similan');
  assert.ok(park.notes.some(n => n.scope === 'spot'));
  assert.deepEqual(trail.notes, park.notes);
  const result = await call('check_date', { place: 'similan', date: '2027-01-15' });
  assert.equal(result.answer, 'open');
  for (const note of park.notes) {
    assert.ok(result.summary.includes(note.text.en));
    assert.ok(result.sources.some(s => s.url === note.source.url));
  }
});

test('Khao Luang phone booking follows daily Bangkok hours', () => {
  const place = snapshot(root).trails.find(t => t.id === 'khao-luang');
  for (const [stamp, state, summary] of [
    ['2027-01-01T02:00', 'soon', /opens on.*2027-01-01.*10:00/i],
    ['2027-01-03T02:00', 'soon', /opens again.*2027-01-03.*10:00/i],
    ['2027-01-03T10:00', 'open', /Booking is open/],
    ['2027-01-03T16:30', 'soon', /opens again.*2027-01-04.*10:00/i],
    ['2027-01-05T16:30', 'over', /Booking is over/],
  ]) {
    const { booking } = checkDate(place, '2027-02-14', new Date(stamp + ':00+07:00'));
    assert.equal(booking.state, state, stamp);
    assert.match(booking.summary, summary);
  }
});

test('open date answers cite the table, dated status or round, and walking weekdays', async () => {
  for (const [id, date] of [['doi-luang-chiang-dao', '2027-01-09'], ['khao-chang-phueak', '2027-01-16']]) {
    const trail = snapshot(root).trails.find(t => t.id === id);
    const result = await call('check_date', { place: id, date });
    assert.equal(result.answer, 'open');
    const evidence = trail.booking.status[0]?.source || result.booking.round.source;
    for (const source of [trail.closures[0]?.source, evidence, trail.days_source].filter(Boolean)) {
      assert.ok(result.sources.some(s => s.url === source.url && s.checked === source.checked), source.url);
    }
  }
});
