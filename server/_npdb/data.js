import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const snapshots = new Map();

export function snapshot(root) {
  if (!snapshots.has(root)) {
    const read = name => JSON.parse(readFileSync(join(root, 'npdb/api/v1', name + '.json'), 'utf8'));
    const list = kind => read(kind)[kind].map(({ id }) => read(kind + '/' + id));
    snapshots.set(root, { parks: list('parks'), trails: list('trails') });
  }
  return snapshots.get(root);
}

export function calendar(trail) {
  const { season, days, booking, closures } = trail;
  return {
    unknownDays: !days && trail.facts.some(f => f.id === 'weekdays' && f.value === null),
    season, days, source: booking.source, free: !booking.needed, rounds: booking.rounds, status: booking.status,
    dnp: { periods: closures.flatMap(c => c.periods) },
  };
}
