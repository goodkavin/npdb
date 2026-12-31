const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const bangkokDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Bangkok',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export function todayInBangkok(now = new Date()) {
  const parts = Object.fromEntries(bangkokDate.formatToParts(now).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function utcDay(day) {
  return Date.parse(`${day}T00:00:00Z`) / DAY_MS;
}

export function addDays(day, offset) {
  return new Date((utcDay(day) + offset) * DAY_MS).toISOString().slice(0, 10);
}

export function isActive(period, day) {
  const { kind, from: start } = period;
  if (kind === 'indefinite') return true;
  if (kind === 'unreadable') return false;
  if (kind === 'since') return start.length === 5 || start <= day;

  let end = period.to;
  const monthDay = day.slice(5);
  if (kind === 'dated') {
    if (monthDay === '02-29' && end === `${day.slice(0, 5)}02-28`) end = day;
    return start <= day && day <= end;
  }
  if (end === '02-28' && monthDay === '02-29') return true;
  if (start <= end) return start <= monthDay && monthDay <= end;
  return monthDay >= start || monthDay <= end;
}

export function stateOn(park, day) {
  let whole = false;
  let partial = false;
  let unreadable = false;
  for (const closure of park.closures) {
    const active = closure.periods.some((period) => isActive(period, day));
    if (closure.scope === 'park') {
      whole ||= active;
      unreadable ||= closure.periods.some((period) => period.kind === 'unreadable');
    } else {
      partial ||= active;
    }
  }
  if (unreadable || (!whole && park.notes.some((note) => note.scope === 'park'))) return 'conflict';
  if (whole) return 'closed';
  if (partial || park.notes.some((note) => note.scope === 'spot')) return 'partial';
  if (park.closures.some((closure) => closure.colour_mismatch)) return 'conflict';
  return 'none';
}

export function opensAt(round) {
  if (!round.time) return Date.parse(round.opens + 'T00:00:00+07:00') + DAY_MS;
  const time = round.time.split('–')[0];
  return Date.parse(`${round.opens}T${time}:00+07:00`);
}

function closesAt(round) {
  if (!round.closes) return Infinity;
  const end = round.time?.split('–')[1];
  return end ? Date.parse(round.closes + 'T' + end + ':00+07:00') :
    Date.parse(round.closes + 'T00:00:00+07:00') + DAY_MS;
}

export function roundFor(trail, day) {
  return trail.rounds.find(r => r.walk_from <= day && day <= r.walk_to);
}

export function statusFor(trail, day) {
  let match;
  for (const s of trail.status) {
    if (s.from <= day && day <= s.to) {
      if (s.state === 'closed') return s;
      match ??= s;
    }
  }
  return match;
}

export function trailState(trail, walkDay, now = new Date()) {
  const status = statusFor(trail, walkDay);
  if (status?.state === 'closed') return 'closed';
  const { season, days, dnp } = trail;
  if ((season.to && !isActive(season, walkDay)) ||
      (days && !days.includes(new Date(walkDay).getUTCDay())) ||
      dnp?.periods?.some(p => isActive(p, walkDay))) return 'shut';
  if (trail.free) return 'free';

  // Walk and booking intervals are absolute. Only the season repeats annually.
  const round = roundFor(trail, walkDay);
  if (round) {
    const instant = typeof now === 'string' ? Date.parse(now) : +now;
    if (instant < opensAt(round)) return 'soon';
    if (instant >= closesAt(round)) return 'over';
    if (round.time?.includes('–')) {
      const today = todayInBangkok(new Date(instant));
      if (instant < opensAt({ ...round, opens: today }) ||
          instant >= closesAt({ ...round, closes: today })) return 'soon';
    }
    return 'open';
  }
  return status?.state || 'unknown';
}

function firstWalk(trail, start, end, now) {
  for (let day = start; day <= end; day = addDays(day, 1)) {
    if (!['shut', 'closed'].includes(trailState(trail, day, now))) return day;
  }
}

function openingCutoff(round, start) {
  if (!round.time) return start;
  const end = round.time.split('–')[1];
  return end ? Date.parse(`${round.opens}T${end}:00+07:00`) : start + HOUR_MS;
}

export function upcoming(trails, now) {
  const next = [];
  const instant = +now;
  for (const trail of trails) {
    for (const round of trail.rounds) {
      const start = opensAt(round);
      if (!Number.isFinite(start) || !(openingCutoff(round, start) > instant)) continue;
      const day = firstWalk(trail, round.walk_from, round.walk_to, now);
      if (day) next.push({ trail, round, day: trail.unknownDays ? null : day });
    }
  }
  return next.sort((a, b) => opensAt(a.round) - opensAt(b.round));
}
