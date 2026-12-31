import {
  addDays, isActive, opensAt, roundFor, stateOn, statusFor, todayInBangkok, trailState,
} from './calendar.js';
import { calendar } from './data.js';

const bookingLabels = {
  soon: 'Booking has not opened yet.', open: 'Booking is open. Places are unknown.',
  over: 'Booking is over.', free: 'No booking needed.',
  unknown: 'Booking status is unknown.',
};

const answerText = { open: 'Open.', partly_closed: 'Partly closed.', closed: 'Closed.', unknown: 'Unknown.' };
const english = value => value.en || value.th;
export const uniqueSources = refs => [...new Map(refs.filter(Boolean).map(s => [s.url + s.checked, s])).values()];

function bookingOn(info, day, now) {
  const round = roundFor(info, day);
  let state = trailState(info, day, now);
  if (state === 'closed' || state === 'shut') {
    // A closed walking day does not tell us whether a booking window has ended.
    info = { ...info, days: null, season: {}, dnp: null, status: info.status.filter(s => s.state !== 'closed') };
    state = trailState(info, day, now);
  }
  const source = round?.source || statusFor(info, day)?.source || info.source;
  let summary = bookingLabels[state];
  if (state === 'soon' && round?.time?.includes('–')) {
    const instant = new Date(now);
    const today = todayInBangkok(instant);
    const first = instant < opensAt(round);
    const next = first ? round.opens :
      instant < opensAt({ ...round, opens: today }) ? today : addDays(today, 1);
    summary = (first ? 'Booking opens on ' : 'Booking opens again on ') +
      next + ' at ' + round.time.split('–')[0] + ' Bangkok time.';
  }
  return { state, summary, round: round || null, source };
}

const unclear = c => c.periods.some(p => p.kind === 'unreadable');
const disputed = c => c.mismatch || c.colour_mismatch || unclear(c);
const datesDisagree = (c, day) => c.english_periods &&
  c.english_periods.some(p => isActive(p, day)) !== c.periods.some(p => isActive(p, day));

function tableWarning(rows, day) {
  if (rows.some(c => datesDisagree(c, day))) {
    return ' The Thai and English dates disagree for this day.';
  }
  if (rows.some(c => c.colour_mismatch)) return ' The DNP calendar colours disagree with its dates.';
  if (rows.some(unclear)) return ' Some DNP dates are unreadable.';
  return '';
}

function parkDay(park, day, closures) {
  const state = stateOn(park, day);
  const table = park.closure_source;
  const conflicts = [...park.notes, ...park.closures.filter(disputed)];
  let answer = { none: 'open', partial: 'partly_closed', conflict: 'unknown', closed: 'closed' }[state];
  let reason = closures.length ? closures.map(c => english(c.name)).join(', ') + '.' : '';
  const disagreements = park.closures.filter(c => datesDisagree(c, day));
  if (disagreements.length) {
    if (closures.some(c => c.scope === 'park')) answer = 'closed';
    else if (disagreements.some(c => c.scope === 'park')) answer = 'unknown';
    else if (answer === 'open') {
      answer = 'partly_closed';
      reason = disagreements.map(c => english(c.name)).join(', ') + '.';
    }
  }
  if (answer === 'open') reason = 'no closure listed in the DNP table of ' + table.published + '.';
  if (state === 'conflict' && park.notes.some(n => n.scope === 'park')) {
    reason = 'The DNP portal and closure table disagree.';
  }
  for (const note of park.notes) reason += ' ' + english(note.text).replace(/\.$/, '') + '.';
  reason += tableWarning(park.closures, day);
  return { answer, reason, conflicts, refs: [table, ...park.notes.map(n => n.source)] };
}

// Steps with their own dates carry what we found, or did not find, for that window.
const noticesOn = (trail, day) => trail.steps.filter(s => s.at.from <= day && day <= s.at.to)
  .flatMap(s => s.rows.map(row => ({ text: row.text, source: row.source ?? s.source })));
const NOT_ANNOUNCED = 'ยังไม่พบประกาศว่าเปิดเดิน';
const CONDITIONAL_WALK = /ตามระดับน้ำ|ออกตามวันที่อุทยานกำหนด/;

function conditionalWalk(trail) {
  return trail.steps.filter(s => s.at === 'walk').flatMap(s => s.rows
    .filter(row => CONDITIONAL_WALK.test(row.text.th))
    .map(row => ({ text: row.text, source: row.source ?? s.source })));
}

function trailDay(trail, info, day, now, closures) {
  const status = statusFor(info, day);
  const round = roundFor(info, day);
  // Unknown means the notice names the walking days, but booking is not announced.
  const datedStatus = ['open', 'over', 'unknown'].includes(status?.state);
  const missingNotice = !info.free && !round && !datedStatus;
  const notices = noticesOn(trail, day);
  const unannounced = notices.some(n => n.text.th.includes(NOT_ANNOUNCED));
  const conditions = conditionalWalk(trail);
  const parkNotes = (trail.notes || []).filter(n => n.scope === 'park');
  const state = trailState(info, day, now);
  const table = trail.closures.find(c => c.matched && c.periods.length && !unclear(c));
  const conflicts = trail.facts.filter(f => f.id === 'closed' && f.note);
  const refs = [];
  let answer;
  let reason = '';
  if (state === 'closed' || state === 'shut') {
    answer = 'closed';
    if (state === 'closed') {
      reason = 'Closed from ' + status.from + ' to ' + status.to + '.';
      refs.push(status.source);
    } else if (closures.length) {
      reason = closures.map(c => english(c.name) + ' is closed.').join(' ');
      refs.push(...closures.map(c => c.source));
    } else {
      reason = 'Outside the walking season or allowed weekdays.';
      refs.push(trail.season.source, trail.days_source);
    }
  } else if (parkNotes.length) {
    answer = 'unknown';
    reason = 'The DNP portal has a whole-park notice.';
  } else if (trail.closures.some(c => datesDisagree(c, day))) {
    answer = 'unknown';
  } else if (info.unknownDays && status?.state !== 'open') {
    answer = 'unknown';
    reason = 'Walking weekdays are unknown. Call the park to confirm this date.';
    refs.push(table?.source, trail.season.source);
  } else if (missingNotice) {
    answer = 'unknown';
    refs.push(table?.source, trail.source);
  } else if (!unannounced && (conditions.length ? status?.state === 'open' :
    table || datedStatus)) {
    answer = 'open';
    reason = info.free ? 'No closure listed for this trail.' : 'The walking notice covers this date.';
    refs.push(table?.source ?? trail.closures[0]?.source, status?.source, round?.source,
      trail.days_source, trail.season.source);
  } else {
    answer = 'unknown';
    if (conditions.length) {
      reason = 'This trail needs a walking notice that confirms the date.';
      refs.push(...conditions.map(n => n.source));
    } else {
      reason = 'No dated source confirms walking on this date.';
      refs.push(status?.source, trail.source);
    }
  }
  if (answer === 'unknown' && missingNotice) reason += ' No walking notice covers this date yet.';
  for (const f of conflicts) {
    reason += ' ' + english(f.note) + '.';
    if (f.value) reason += ' The table lists ' + english(f.value) + '.';
    refs.push(f.source, f.note_source);
  }
  if (notices.length) reason += ' Notes for this date: ' + notices.map(n => english(n.text).replace(/\.$/, '')).join('. ') + '.';
  refs.push(...notices.map(n => n.source));
  for (const n of trail.notes || []) {
    reason += ' ' + english(n.text).replace(/\.$/, '') + '.';
    refs.push(n.source);
  }
  for (const n of conditions) {
    reason += ' "' + n.text.th + '"' + (n.text.en ? ' (' + n.text.en.replace(/\.$/, '') + ')' : '') + '.';
    refs.push(n.source);
  }
  conflicts.push(...parkNotes);
  reason += tableWarning(trail.closures, day);
  conflicts.push(...trail.closures.filter(disputed));
  refs.push(...conflicts.map(c => c.source));
  return { answer, reason, conflicts, refs };
}

export function checkDate(place, date, now) {
  const today = todayInBangkok(now);
  const info = place.booking && calendar(place);
  const closures = place.closures.filter(c => c.periods.some(p => isActive(p, date)));
  const limited = date < today || date > addDays(today, 364);
  const booking = info && !limited ? bookingOn(info, date, now) :
    { state: 'unknown', summary: info ? bookingLabels.unknown : 'Check booking with the park.' };
  const { answer, reason, conflicts, refs } = limited ? {
    answer: 'unknown', reason: date < today ? 'This date has passed in Bangkok.' : 'This date is over 364 days ahead.',
    conflicts: [], refs: [place.closure_source || place.source],
  } : info ? trailDay(place, info, date, now, closures) : parkDay(place, date, closures);
  const sources = uniqueSources([...refs, booking.source, booking.round?.source]);
  const primary = sources[0];
  const cite = english(primary.label) + (primary.published && !reason.includes(primary.published) ? ' of ' + primary.published : '') +
    ', checked ' + primary.checked + '.';
  const warning = ['open', 'partly_closed'].includes(answer) ?
    ' Call the park before leaving. Sudden closures are missing from the table.' : '';
  const summary = [answerText[answer], reason.trim(), cite, booking.summary].join(' ') + warning;
  return { place: { id: place.id, name: place.name, kind: info ? 'trail' : 'park' }, date, answer, summary,
    closures, conflicts, booking, sources, call: place.contacts || place.phones };
}

export function routeOn(trail, check) {
  if (!trail.route.gpx || check.answer !== 'closed') return trail.route;
  return { ...trail.route, gpx: null, reason: 'No GPX while the trail is closed on ' + check.date + '.' };
}
