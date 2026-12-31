import { readFileSync, readdirSync } from 'node:fs';
import { addDays, isActive } from '../server/_npdb/calendar.js';
import Ajv from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';

const read = file => JSON.parse(readFileSync(file, 'utf8'));
const ajv = new Ajv({ allErrors: true, strictRequired: false });
addFormats(ajv);
const schemas = new Map();
const expected = new Set(['LICENSE', 'osm/LICENSE', 'dnp/LICENSE']);
function requireThat(ok, message) {
  if (!ok) throw new Error(message);
}

function load(file, schema) {
  expected.add(file);
  const path = 'data/' + file;
  const data = read(path);
  if (!schemas.has(schema)) schemas.set(schema, ajv.compile(read('schema/' + schema + '.json')));
  const validate = schemas.get(schema);
  if (!validate(data)) {
    const errors = validate.errors.map(e => {
      const index = e.instancePath.match(/^\/facts\/(\d+)/)?.[1];
      const id = data?.facts?.[index]?.id;
      return path + e.instancePath + (id ? ' (' + id + ')' : '') + ' ' + e.message;
    });
    throw new Error(errors.join('\n'));
  }
  return data;
}

function unique(items, file) {
  const ids = new Set();
  for (const item of items) {
    requireThat(!ids.has(item.id), file + ' duplicate id ' + item.id);
    ids.add(item.id);
  }
}

function checkTrail(t, file, park, closures) {
  const check = (ok, message) => requireThat(ok, file + ' ' + message);
  const used = new Set();
  function source(key, field) {
    check(Object.hasOwn(t.sources, key), field + ' unknown source ' + key);
    used.add(key);
  }
  const match = t.closure && closures.filter(c => c.park_id === t.park_id && c.name.th.includes(t.closure.match));
  if (t.closure) check(t.closure.park_id === t.park_id && match.length === 1, 'expected one closure match');
  function citation(key, field) {
    if (key === 'dnp:closures') check(match, field + ' missing closure source');
    else source(key, field);
  }
  citation(t.season.source, 'season');
  for (const day of [t.season.from, t.season.to]) {
    if (day) check(new Date('2000-' + day).toISOString().slice(5, 10) === day, 'invalid season date ' + day);
  }
  if (t.season.source === 'dnp:closures') {
    const periods = match[0].periods;
    check(t.season.to && periods.length && periods.every(p => p.kind === 'annual'), 'expected annual closure source');
    for (let day = '2000-01-01'; day < '2001-01-01'; day = addDays(day, 1)) {
      check(isActive(t.season, day) !== periods.some(p => isActive(p, day)), 'season differs from closure source');
    }
  }
  if (t.days) {
    source(t.days.source, 'days');
    check(t.steps.some(s => s.source === t.days.source || s.rows.some(r => r.source === t.days.source)),
      'days source must refer to a step or row');
  }
  const b = t.booking;
  source(b.source, 'booking');
  if (b.url) {
    source(b.url_source, 'booking URL');
    check(t.sources[b.url_source].url === b.url, 'booking URL differs from source');
  }
  for (const r of b.rounds) {
    source(r.source, 'round');
    check(r.opens <= r.walk_from && r.walk_from <= r.walk_to && (!r.closes || r.opens <= r.closes), 'invalid round');
  }
  for (const r of [...b.status, ...(b.rule ? [b.rule] : [])]) {
    source(r.source, 'booking');
    check(r.from <= r.to, 'invalid interval');
  }
  for (const step of t.steps) {
    source(step.source, step.title.th);
    if (step.at.from) check(step.at.from <= step.at.to, 'invalid step interval');
    for (const row of step.rows) source(row.source ?? step.source, row.text.th);
    for (const fee of step.fees) source(fee.source, fee.name.th);
  }
  unique([...t.facts, ...t.advice], file);
  for (const id of ['guide', 'water_climb', 'papers', 'quota']) {
    check(t.facts.some(f => f.id === id), 'missing fact ' + id);
  }
  for (const fact of t.facts) {
    if (fact.value) citation(fact.source, fact.id);
    if (fact.note) citation(fact.note_source, fact.id + ' note');
  }
  for (const p of t.contacts) {
    if (p.source === 'dnp:phones') check(park?.phones.some(q => q.number === p.number), 'unknown phone source ' + p.number);
    else source(p.source, p.number);
  }
  for (const key of Object.keys(t.sources)) check(used.has(key), 'unused source ' + key);
  if (t.route) {
    check(t.route === t.id, 'route id differs');
    for (const name of ['config', 'osm', 'dem', 'route']) {
      const data = load('osm/' + t.route + '/' + name + '.json', name);
      if (data.id) check(data.id === t.id, name + ' id differs');
      if (data.status === 'verified') expected.add('osm/' + t.route + '/' + t.route + '.gpx');
    }
  }
}

const { parks } = load('dnp/parks.json', 'dnp-parks');
unique(parks, 'data/dnp/parks.json');
requireThat(parks.length === 156, 'Expected 156 parks');
const byId = new Map(parks.map(p => [p.id, p]));
function park(id, file) {
  requireThat(byId.has(id), file + ' unknown park ' + id);
  return byId.get(id);
}
const { closures } = load('dnp/closures.json', 'closures');
for (const row of closures) {
  for (const p of [...row.periods, ...(row.english_periods ?? [])]) {
    if (p.kind === 'dated') requireThat(p.from <= p.to, 'data/dnp/closures.json reversed period for ' + row.park_id);
  }
}
for (const row of closures) park(row.park_id, 'data/dnp/closures.json');
const { corrections } = load('dnp/corrections.json', 'corrections');
const raw = new Map(corrections.map(r => [r.park_id, r.raw]));
requireThat(raw.size === corrections.length, 'Duplicate office correction');
for (const row of corrections) {
  const file = 'data/dnp/corrections.json';
  const original = raw.get(row.from_row);
  requireThat(original?.lat === row.location.lat && original?.long === row.location.long,
    file + ' wrong source row for ' + row.park_id);
  if (row.from_row !== row.park_id) requireThat(row.after_km < 0.5, file + ' check distance for ' + row.park_id);
  const point = park(row.park_id, file).location;
  requireThat(point.lat === row.location.lat && point.long === row.location.long, file + ' location ' + row.park_id);
}
function dnpSource(value, field) {
  const url = new URL(value);
  requireThat(url.protocol === 'https:' && ['portal.dnp.go.th', 'catalog.dnp.go.th'].includes(url.hostname),
    field + ' source must use HTTPS on portal.dnp.go.th or catalog.dnp.go.th');
}
for (const n of load('notices.json', 'notices')) {
  park(n.park_id, 'data/notices.json');
  dnpSource(n.source, 'data/notices.json ' + n.park_id);
}
for (const [id, additions] of Object.entries(load('parks.json', 'parks'))) {
  park(id, 'data/parks.json');
  if (additions.phone) dnpSource(additions.phone.source, 'data/parks.json ' + id + ' phone');
  for (const name of additions.closure_names || []) {
    requireThat(closures.some(c => c.park_id === id && c.name.th === name.th && c.name.en === name.en),
      'data/parks.json ' + id + ' reviewed name differs from data/dnp/closures.json');
  }
}
const trails = readdirSync('data/trails').filter(name => name.endsWith('.json'));
requireThat(trails.length >= 16, 'Missing trail files');
for (const name of trails) {
  const t = load('trails/' + name, 'trail');
  const file = 'data/trails/' + name;
  requireThat(name === t.id + '.json', file + ' does not match id');
  checkTrail(t, file, t.park_id && park(t.park_id, file), closures);
}
for (const entry of readdirSync('data', { recursive: true, withFileTypes: true })) {
  if (entry.isDirectory()) continue;
  const path = (entry.parentPath + '/' + entry.name).slice(5);
  requireThat(expected.delete(path), 'Unexpected data file ' + path);
}
requireThat(!expected.size, 'Missing data files ' + [...expected].join(', '));
console.log(parks.length + ' parks, ' + closures.length + ' closure rows, ' + trails.length + ' trails');
