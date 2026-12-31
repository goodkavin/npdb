import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { addDays } from '../server/_npdb/calendar.js';

const read = name => JSON.parse(readFileSync(name + '.json', 'utf8'));
const spec = read('server/openapi');
const api = spec.servers[0].url;
const origin = new URL(api).origin;
const meta = { version: spec.info.version, licence: spec.info.description, corrections: spec.info.contact.url };
const directory = read('data/dnp/parks');
const table = read('data/dnp/closures');
const additions = read('data/parks');
const notices = read('data/notices');

function source(th, en, url, checked, published = null, kind = 'official') {
  return { label: { th, en }, url, checked, published, kind };
}
const phones = source('เบอร์โทรอุทยานฯ', 'DNP park phone directory', directory.sources.phones, directory.checked);
const names = source('รายชื่ออุทยานฯ', 'DNP park names', directory.sources.names, directory.checked);
const closures = source('ตารางกรมอุทยานฯ', 'DNP closure table', table.source, table.checked, table.as_of);
const parkPage = item => source('กรมอุทยานฯ', 'DNP park page', item.source, item.checked);

function summary({ id, name }, kind) {
  const path = '/npdb/' + (kind === 'parks' ? 'park/' : '') + id;
  return { id, name, url: { th: origin + path, en: origin + '/en' + path }, api: api + '/' + kind + '/' + id + '.json' };
}

function notice({ scope, from, source: url, checked }) {
  const ref = source('เว็บไซต์กรมอุทยานฯ', 'DNP national park portal', url, checked);
  const whole = scope === 'park';
  let th = whole ? 'อุทยานมีประกาศปิดทั้งหมด' : 'อุทยานมีประกาศปิดบางส่วน';
  let en = whole ? 'DNP lists the whole park as closed' : 'DNP lists part of this park as closed';
  if (from) {
    const [year, month, day] = from.split('-').map(Number);
    const thai = 'ม.ค. ก.พ. มี.ค. เม.ย. พ.ค. มิ.ย. ก.ค. ส.ค. ก.ย. ต.ค. พ.ย. ธ.ค.'.split(' ');
    const english = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
    th += 'ตั้งแต่ ' + day + ' ' + thai[month - 1] + ' ' + (year + 543);
    en += ' since ' + day + ' ' + english[month - 1] + ' ' + year;
  }
  if (!whole) {
    th += ' ดูรายละเอียดในประกาศ';
    en += '. Open the source to see where';
  }
  return { scope, text: { th, en: en + '.' }, source: ref };
}

function parkData(p) {
  const extra = additions[p.id] || {};
  const contacts = p.phones.map(phone => ({ ...phone, source: phones }));
  if (extra.phone) contacts.push({ number: extra.phone.number, label: null, source: parkPage(extra.phone) });
  return {
    ...meta, ...p, ...summary(p, 'parks'), source: names, location_source: phones, phones: contacts,
    facebook: extra.facebook?.url ?? null, facebook_source: extra.facebook ? parkPage(extra.facebook) : null,
    trails: [], closure_source: closures,
    closures: table.closures.filter(c => c.park_id === p.id)
      .map(({ park_id, ...row }) => ({ ...row, source: closures, matched: true })),
    notes: notices.filter(n => n.park_id === p.id).map(notice),
  };
}

function routeData(id, rows, facts) {
  const result = {
    status: 'none', reason: null, length_m: null, up_m: null, down_m: null, high_m: null,
    low_m: null, walk_min: null, published_length: null, label: null, credit: null, points: [], gpx: null,
  };
  if (!id) return result;
  const route = read('data/osm/' + id + '/route');
  for (const key of ['status', 'reason', 'length_m', 'up_m', 'down_m', 'high_m', 'low_m', 'walk_min']) {
    result[key] = route[key];
  }
  const { credit, ...label } = route.label;
  const { length_m, kind, source: src } = route.official;
  const ref = facts.find(f => f.source?.url === src.url)?.source ??
    source(src.label, src.label, src.url, label.date, null, kind);
  result.published_length = { length_m, source: ref };
  result.label = label;
  result.credit = credit;
  result.points = route.points.map(p => ({ name: { th: p.name, en: p.name_en }, height_m: p.ele }));
  if (route.status === 'verified') {
    result.gpx = { url: api + '/trails/' + id + '.gpx', licence: 'ODbL', not_during: rows.flatMap(c => c.periods) };
  }
  return result;
}

// A rule opens a month in advance. Explicit rounds replace overlapping months.
function rounds({ rounds, rule }) {
  if (!rule) return rounds;
  const result = [...rounds];
  for (let start = rule.from; start <= rule.to;) {
    const first = start.slice(0, 8) + '01';
    const end = addDays(addDays(first, 31).slice(0, 8) + '01', -1);
    const last = end < rule.to ? end : rule.to;
    const previous = addDays(first, -1);
    function bookingDay(day) {
      const value = previous.slice(0, 8) + String(day).padStart(2, '0');
      if (value > previous) throw new Error('Invalid booking date ' + value);
      return value;
    }
    if (!rounds.some(r => r.walk_from <= last && start <= r.walk_to)) {
      result.push({ walk_from: start, walk_to: last, opens: bookingDay(rule.open_day),
        closes: rule.close_day ? bookingDay(rule.close_day) : null, time: rule.time,
        source: rule.source, moved_from: null, rule: true });
    }
    start = addDays(end, 1);
  }
  return result;
}

function trailData(t, park) {
  const item = summary(t, 'trails');
  const refs = { ...t.sources, 'dnp:phones': phones, 'dnp:closures': closures };
  const cited = row => ({ ...row, source: refs[row.source] });
  const steps = t.steps.map(step => ({ ...cited(step), fees: step.fees.map(cited),
    rows: step.rows.map(row => cited({ source: step.source, ...row })) }));
  const facts = t.facts.map(f => ({ ...f, status: f.value ? 'known' : 'unknown',
    source: refs[f.source] ?? null, note: f.note ?? null, note_source: refs[f.note_source] ?? null }));
  const b = t.booking;
  const booking = {
    needed: b.needed, method: b.method, description: b.description, source: refs[b.source],
    sites: b.url ? [{ site: refs[b.url_source].label.en || new URL(b.url).hostname, url: b.url, source: refs[b.url_source] }] : [],
    rounds: rounds(b).map(cited).map(r => ({ ...r, may_move: !!r.rule || ['news', 'mirror'].includes(r.source.kind) }))
      .sort((a, b) => a.walk_from.localeCompare(b.walk_from)),
    status: b.status.map(cited),
  };
  const rows = park?.closures || [];
  const matched = t.closure ? rows.filter(r => r.name.th.includes(t.closure.match)) : [];
  if (t.closure && matched.length !== 1) throw new Error(t.id + ' needs one matching closure');
  const all = [...matched, ...rows.filter(r => r.scope === 'park' && !matched.includes(r)).map(r => ({ ...r, matched: false }))];
  park?.trails.push(item);
  return {
    ...meta, ...item, park: { id: t.park_id, name: park?.name ?? t.park_name, url: park?.url ?? null },
    province: t.province, season: cited(t.season), days: t.days?.allowed ?? null, days_source: refs[t.days?.source] ?? null,
    source: source('คู่มือ npdb', 'npdb trail guide', item.url.th, t.checked, null, 'npdb'),
    booking, steps, requirements_year: t.requirements_year, closures: all,
    notes: park?.notes || [], contacts: t.contacts.map(cited),
    facebook: t.facebook, official_url: t.official_url, facts, advice: t.advice, route: routeData(t.route, all, facts),
  };
}

const parks = directory.parks.map(parkData);
const trails = readdirSync('data/trails').sort().map(file => {
  const t = read('data/trails/' + file.slice(0, -5));
  return trailData(t, parks.find(p => p.id === t.park_id));
});
const openings = trails.flatMap(t => t.booking.rounds.map(r => ({ ...r, trail: summary(t, 'trails') })));
openings.sort((a, b) => a.opens.localeCompare(b.opens) || (a.time || '').localeCompare(b.time || ''));

const root = 'dist/npdb/api/v1/';
const write = (path, doc) => writeFileSync(root + path + '.json', JSON.stringify(doc, null, 2) + '\n');
rmSync(root, { force: true, recursive: true });
for (const [kind, items] of Object.entries({ parks, trails })) {
  mkdirSync(root + kind, { recursive: true });
  for (const item of items) write(kind + '/' + item.id, item);
  write(kind, { ...meta, ...(kind === 'parks' ? { source: names } : {}),
    [kind]: items.map(i => summary(i, kind)) });
}
write('openings', { ...meta, openings });
write('openapi', spec);
