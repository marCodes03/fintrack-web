import { toLocalDate } from './local-date';

describe('toLocalDate', () => {
  it('formats the local calendar day, not the UTC day', () => {
    // Local midnight-plus-a-bit: toISOString() would give the previous day in time zones ahead of UTC.
    expect(toLocalDate(new Date(2026, 11, 1, 0, 30))).toBe('2026-12-01');
    expect(toLocalDate(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05');
  });
  it('pads month and day', () => {
    expect(toLocalDate(new Date(2026, 2, 9, 12))).toBe('2026-03-09');
  });
});
