import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import Ajv from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { handle } from '../server/serve.mjs';

const root = 'dist/npdb/api/v1/';
const spec = JSON.parse(readFileSync(root + 'openapi.json'));
const ajv = new Ajv({ strict: false, allErrors: true });
addFormats(ajv);
ajv.addSchema(spec, 'npdb');
function validate(path, status, value) {
  const schema = spec.paths['/' + path].get.responses[status].content['application/json'].schema;
  const valid = schema.$ref ? ajv.getSchema('npdb' + schema.$ref) : ajv.compile(schema);
  assert.ok(valid(value), path + ' ' + ajv.errorsText(valid.errors));
}
const get = path => handle(new Request('http://localhost/npdb/api/v1/' + path));

test('every document is served with CORS and matches its OpenAPI response', async () => {
  const expected = new Set(['openapi.json', 'openings.json', 'parks.json', 'trails.json']);
  for (const kind of ['parks', 'trails']) {
    const index = await (await get(kind + '.json')).json();
    for (const item of index[kind]) expected.add(kind + '/' + item.id + '.json');
  }
  for (const file of readdirSync(root, { recursive: true }).filter(f => f.includes('.'))) {
    assert.ok(expected.delete(file), file);
    const response = await get(file);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('access-control-allow-origin'), '*');
    const value = await response.json();
    validate(file.replace(/\/[^/]+\.json$/, '/{id}.json'), 200, value);
    if (value.version) assert.equal(value.corrections, 'https://github.com/goodkavin/npdb/issues');
    for (const key of ['stays', 'past', 'availability']) assert.ok(!(key in (value.booking ?? value)));
  }
  assert.equal(expected.size, 0);
  assert.equal((await get('trails/invalid.json')).status, 404);
});

test('closure response and unknown facts', async () => {
  const trail = await (await get('trails/lan-son.json')).json();
  assert.ok(trail.contacts.some(p => p.number === '055-436-793' && p.source.checked));
  const fact = trail.facts.find(f => f.id === 'guide');
  assert.equal(fact.value, null);
  fact.value = trail.name;
  assert.throws(() => validate('trails/{id}.json', 200, trail));
  const park = await (await get('parks/khao-phra-wihan.json')).json();
  assert.match(park.notes[0].text.en, /since 28 May 2025/);
  assert.match(park.notes[0].text.th, /28 พ.ค. 2568/);
});

test('the closed GPX response matches its published schema', async () => {
  const { createGpx } = await import('../server/npdb-gpx.js');
  const fetchGpx = createGpx('dist', () => new Date('2027-07-12T00:00:00Z'));
  const result = await fetchGpx(new Request('http://localhost/npdb/api/v1/trails/kew-mae-pan.gpx'));
  assert.equal(result.status, 403);
  validate('trails/{id}.gpx', 403, await result.json());
});

test('notice dates include March and leave a missing year unknown', async () => {
  for (const [park, date] of [['lam-khlong-ngu', '1 Mar 2026'], ['mu-ko-lanta', '31 Mar 2025'], ['doi-suthep-pui', null]]) {
    const data = await (await get('parks/' + park + '.json')).json();
    const { text, source } = data.notes[0];
    assert.ok(source.checked && source.url.endsWith('24757'));
    if (date) assert.ok(text.en.includes('since ' + date));
    else assert.doesNotMatch(text.en, /since/);
  }
});

test('Khun Nam Pua separates the form rounds from the walking notice', async () => {
  const { booking, season } = await (await get('trails/khun-nam-pua.json')).json();
  const input = JSON.parse(readFileSync('data/trails/khun-nam-pua.json'));
  assert.equal(booking.rounds[0].walk_to, '2027-02-14');
  assert.deepEqual(input.booking.status, [{ state: 'unknown', from: '2027-02-15', to: '2027-04-25', source: 'm' }]);
  assert.deepEqual(booking.status[0].source, booking.rounds[0].source);
  assert.deepEqual([season.from, season.to], ['10-01', '04-30']);
});

test('Phu Wae publishes weekend walking days and removes the unknown weekdays fact', async () => {
  const trail = await (await get('trails/phu-wae.json')).json();
  assert.deepEqual(trail.days, [6, 0]);
  assert.deepEqual(trail.days_source, trail.booking.rounds[0].source);
  assert.ok(!trail.facts.some(f => f.id === 'weekdays'));
});

test('Lan Son weather advice directs readers to the forecast', async () => {
  const trail = await (await get('trails/lan-son.json')).json();
  assert.deepEqual(trail.advice.find(a => a.id === 'weather').value, {
    th: 'ดูพยากรณ์ของอุตรดิตถ์', en: 'Read the Uttaradit forecast',
  });
});

test('both schemas describe days as weekdays visitors may be on the trail', () => {
  const input = JSON.parse(readFileSync('schema/trail.json'));
  for (const days of [input.properties.days, spec.components.schemas.Trail.properties.days]) {
    assert.match(days.description ?? '', /may be on the trail/i);
  }
});

test('the parks index credits DNP and the API licence links to the terms and project', async () => {
  const parks = await (await get('parks.json')).json();
  const trail = await (await get('trails/lan-son.json')).json();
  for (const { licence } of [parks, trail]) {
    for (const text of ['https://creativecommons.org/licenses/by/4.0/', 'https://github.com/goodkavin/npdb',
      'Department of National Parks', 'OpenStreetMap']) assert.ok(licence.includes(text), text);
  }
  assert.equal(parks.source.label.en, 'DNP park names');
  validate('parks.json', 200, parks);
});
