import { opensAt, todayInBangkok, upcoming } from './calendar.js';
import { calendar } from './data.js';
import { checkDate, routeOn, uniqueSources } from './dates.js';

const normalize = s => s.normalize('NFC').trim().toLowerCase()
  .replace(/^อุทยานแห่งชาติ\s*|\s+national park$/g, '').replace(/[\s,-]+/g, ' ');
const names = item => [item.id, item.name.th, item.name.en].filter(Boolean).map(normalize);
const matches = (item, query) => names(item).some(n => n.includes(normalize(query)));
const kind = item => item.booking ? 'trail' : 'park';
const candidate = item => ({ kind: kind(item), id: item.id, name: item.name, place: kind(item) + ':' + item.id });

export class LookupError extends Error {
  constructor(message, candidates = []) {
    super(message);
    this.candidates = candidates.map(candidate);
  }
}

function lookup(items, query) {
  // Park and trail IDs can coincide. Accept the qualified value returned with each candidate.
  const qualified = /^(park|trail):(.+)$/i.exec(query);
  if (qualified) {
    items = items.filter(item => kind(item) === qualified[1].toLowerCase());
    query = qualified[2];
  }
  const exact = items.filter(item => names(item).includes(normalize(query)));
  const found = exact.length ? exact : items.filter(item => matches(item, query));
  if (!found.length) throw new LookupError('No match. Use search_parks to find a park and its trails.');
  if (found.length > 1) throw new LookupError('Several places match. Choose a candidate and use its place value.', found);
  return found[0];
}

// Keep the answer short.
const SEARCH_LIMIT = 30;

function search(parks, { name, region, date }, now) {
  const found = parks.filter(p => (!name || matches(p, name) || p.trails.some(t => matches(t, name))) &&
    (!region || region === p.region));
  const shown = found.slice(0, SEARCH_LIMIT);
  return { total: found.length, shown: shown.length,
    note: found.length > shown.length ? 'Narrow the search by name or region to see the rest.' : null,
    sources: uniqueSources(shown.map(p => p.closure_source)), parks: shown.map(p => {
    const result = { id: p.id, name: p.name, region: p.region,
      trails: p.trails.map(({ id, name }) => ({ id, name })) };
    if (date) {
      const { answer, summary, sources } = checkDate(p, date, now);
      result.on_date = { date, answer, summary, sources: sources.map(({ url, checked }) => ({ url, checked })) };
    }
    return result;
  }) };
}

function openings(trails, limit, now) {
  const next = upcoming(trails.map(t => ({ ...calendar(t), id: t.id, name: t.name })), now);
  return { openings: next.slice(0, limit).map(({ trail, round, day }) => ({
    trail: { id: trail.id, name: trail.name }, ...round,
    opens_at: new Date(opensAt(round)).toISOString(), first_walk: day,
  })) };
}

function care(advice) {
  const tips = new Map([
    ['pack', { th: 'แบกของเองเท่าที่ไหว', en: 'Carry your own pack.' }],
    ['trash', { th: 'เก็บขยะทั้งหมดกลับบ้าน', en: 'Take all trash home.' }],
    ['local', { th: 'ซื้อของจากร้านใกล้อุทยาน', en: 'Buy from people near the park.' }],
    ['call', { th: 'โทรถามอุทยานก่อนออกเดินทาง', en: 'Call the park before leaving.' }],
  ]);
  for (const a of advice) {
    if (a.section !== 'care') continue;
    tips.set(a.id, { th: a.label.th + ' ' + a.value.th, en: a.label.en + '. ' + a.value.en });
  }
  return [...tips.values()];
}

function brief(trail, date, now) {
  const check = checkDate(trail, date || todayInBangkok(now), now);
  if (!date) check.summary += ' Using today in Bangkok.';
  const route = routeOn(trail, check);
  const known = trail.facts.filter(f => f.status === 'known');
  const costs = known.filter(f => ['entry', 'tent', 'porter_cost'].includes(f.id));
  for (const step of trail.steps) {
    for (const row of step.rows) {
      if ([row.text, row.note].some(v => v?.th.includes('บาท'))) costs.push(row);
    }
    if (step.fees.length) costs.push({ fees: step.fees, note: step.fees_note, source: step.source });
  }
  const sources = uniqueSources([...check.sources, ...known.flatMap(f => [f.source, f.note_source]),
    ...trail.steps.flatMap(s => [s.source, ...s.rows.map(r => r.source), ...s.fees.map(f => f.source)]),
    trail.booking.source, route.published_length?.source, ...trail.contacts.map(p => p.source),
    ...trail.booking.sites.map(s => s.source)]);
  return {
    date_check: check,
    needs: known.filter(f => !costs.includes(f) && !['closed', 'walk', 'sunset'].includes(f.id)),
    not_known: trail.facts.filter(f => f.status === 'unknown').map(({ id, label }) => ({ id, label, ask: check.call.map(p => p.number) })),
    route,
    walk: { up_m: route.up_m, down_m: route.down_m, high_m: route.high_m, low_m: route.low_m,
      walk_min: route.walk_min, estimate: known.find(f => f.id === 'walk') || null,
      daylight: known.find(f => f.id === 'sunset') || null },
    costs, booking: { ...check.booking, needed: trail.booking.needed, method: trail.booking.method, method_source: trail.booking.source,
      sites: trail.booking.sites, steps: trail.steps },
    check_yourself: { official_url: trail.official_url, facebook: trail.facebook,
      advice: trail.advice.filter(a => a.section !== 'care') },
    care: care(trail.advice),
    call: check.call, sources,
  };
}

export function runTool({ parks, trails }, name, args, now) {
  switch (name) {
    case 'search_parks': return search(parks, args, now);
    case 'get_park': {
      const park = lookup(parks, args.park);
      return { today: checkDate(park, todayInBangkok(now), now), ...park };
    }
    case 'check_date': return checkDate(lookup([...parks, ...trails], args.place), args.date, now);
    case 'get_trail': {
      const trail = lookup(trails, args.trail);
      const today = checkDate(trail, todayInBangkok(now), now);
      return { today, guide: trail.facts.find(f => f.id === 'guide'), ...trail, route: routeOn(trail, today) };
    }
    case 'next_openings': return openings(args.trail ? [lookup(trails, args.trail)] : trails, args.limit ?? 10, now);
    case 'trip_brief': return brief(lookup(trails, args.trail), args.date, now);
    default: throw new Error('Unknown tool');
  }
}
