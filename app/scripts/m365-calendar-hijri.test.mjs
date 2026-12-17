// M365-12 / M365-13. Run inside app/: node --test scripts/m365-calendar-hijri.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';

import { agendaCalendarEvent, agendaEventLink } from '../src/lib/agendaCalendar.ts';
import { formatHijri, formatHijriDays, riyadhDayOf, toHijri } from '../src/lib/hijri.ts';

const hijri = (iso) => {
  const d = toHijri(iso);
  return d ? [d.year, d.month, d.day] : null;
};

test('M365-13 known Umm al-Qura pairs, month and year boundaries', () => {
  const pairs = [
    ['2023-07-18', [1444, 12, 30]],
    ['2023-07-19', [1445, 1, 1]],
    ['2024-03-10', [1445, 8, 29]],
    ['2024-03-11', [1445, 9, 1]],
    ['2024-04-09', [1445, 9, 30]],
    ['2024-04-10', [1445, 10, 1]],
    ['2024-07-07', [1446, 1, 1]],
    ['2025-03-01', [1446, 9, 1]],
    ['2025-03-30', [1446, 10, 1]],
    ['2025-06-26', [1447, 1, 1]],
    ['2026-02-18', [1447, 9, 1]],
    ['2026-03-20', [1447, 10, 1]],
    ['2026-06-16', [1448, 1, 1]],
    ['2026-12-17', [1448, 7, 8]],
    ['2027-02-08', [1448, 9, 1]],
  ];
  for (const [iso, expected] of pairs) assert.deepEqual(hijri(iso), expected, iso);
});

test('M365-13 the table agrees with ICU islamic-umalqura on every day of 1440–1500', () => {
  const icu = new Intl.DateTimeFormat('en-u-ca-islamic-umalqura-nu-latn', { year: 'numeric', month: 'numeric', day: 'numeric', timeZone: 'UTC' });
  let checked = 0;
  for (let ms = Date.UTC(2018, 8, 11, 12); ; ms += 86_400_000) {
    const parts = Object.fromEntries(icu.formatToParts(new Date(ms)).map((p) => [p.type, parseInt(p.value, 10)]));
    const year = parts.year ?? parts.relatedYear;
    const iso = new Date(ms).toISOString().slice(0, 10);
    if (year > 1500) {
      assert.equal(toHijri(iso), null, 'past the table');
      break;
    }
    const got = toHijri(iso);
    assert.ok(got && got.year === year && got.month === parts.month && got.day === parts.day, `${iso}: ${JSON.stringify(got)} vs ${year}/${parts.month}/${parts.day}`);
    checked += 1;
  }
  assert.ok(checked > 21_000);
});

test('M365-13 wording: Arabic and English, one day and several, never a hyphen between numbers', () => {
  assert.equal(formatHijri('2026-12-17', 'ar'), '8 رجب 1448 هـ');
  assert.equal(formatHijri('2026-12-17', 'en'), '8 Rajab 1448 AH');
  assert.equal(formatHijri('2018-09-10', 'ar'), '');
  assert.equal(formatHijri('not a date', 'ar'), '');
  assert.equal(formatHijriDays(['2026-12-17', '2026-12-18', '2026-12-19'], '2026-12-17', 'ar'), 'من 8 إلى 10 رجب 1448 هـ');
  assert.equal(formatHijriDays(['2026-12-17', '2026-12-18'], '2026-12-17', 'en'), '8 to 9 Rajab 1448 AH');
  // One Gregorian month, two Hijri months: 8 February 2027 is 1 Ramadan.
  assert.equal(formatHijriDays(['2027-02-07', '2027-02-08'], '2027-02-07', 'ar'), 'من 30 شعبان 1448 هـ إلى 1 رمضان 1448 هـ');
  assert.equal(formatHijriDays(['2026-12-17', '2026-12-19', '2026-12-21'], '2026-12-17', 'ar'), '8، 10 و12 رجب 1448 هـ');
  assert.equal(formatHijriDays(['2026-12-17', '2027-01-20'], '2026-12-17', 'en'), '8 Rajab 1448 AH, 12 Shaʻban 1448 AH');
  assert.equal(formatHijriDays(undefined, '2026-12-17', 'ar'), '8 رجب 1448 هـ');
});

test('M365-13 an exact time reads as its Riyadh day', () => {
  assert.equal(riyadhDayOf('2026-12-17'), '2026-12-17');
  assert.equal(riyadhDayOf('2026-12-17T22:30:00Z'), '2026-12-18');
  assert.equal(riyadhDayOf('soon'), '');
});

const event = { title: 'لقاء', date: '2026-12-20', time: '19:00', endTime: '21:00' };
const now = Date.parse('2026-12-17T09:00:00+03:00');

test('M365-12 one day: Riyadh wall clock, place and notes carried', () => {
  assert.deepEqual(agendaCalendarEvent(event, { location: 'المقر', notes: 'n', now }), {
    title: 'لقاء',
    location: 'المقر',
    notes: 'n',
    start: '2026-12-20T16:00:00.000Z',
    end: '2026-12-20T18:00:00.000Z',
  });
});

test('M365-12 no end, or an end before the start, means two hours', () => {
  for (const endTime of ['', '18:00']) assert.equal(agendaCalendarEvent({ ...event, endTime }, { now }).end, '2026-12-20T18:00:00.000Z');
});

test('M365-12 consecutive days are one entry; hand-picked days take the next one ahead', () => {
  const run = agendaCalendarEvent({ ...event, dates: ['2026-12-20', '2026-12-21', '2026-12-22'] }, { now });
  assert.equal(run.start, '2026-12-20T16:00:00.000Z');
  assert.equal(run.end, '2026-12-22T18:00:00.000Z');
  const picked = agendaCalendarEvent({ ...event, dates: ['2026-12-10', '2026-12-20', '2026-12-30'] }, { now });
  assert.equal(picked.start, '2026-12-20T16:00:00.000Z');
  assert.equal(picked.end, '2026-12-20T18:00:00.000Z');
});

test('M365-12 no time of day is an all-day entry, and the link opens the event', () => {
  const day = agendaCalendarEvent({ ...event, time: '', endTime: '' }, { now });
  assert.deepEqual([day.allDay, day.start, day.end], [true, '2026-12-20T12:00:00', '2026-12-20T12:00:00']);
  assert.equal(agendaEventLink('abc-1', true), 'https://api.vibesholdingsa.com/go/agenda/abc-1');
  assert.equal(agendaEventLink('abc-1', false), 'https://api-test.vibesholdingsa.com/go/agenda/abc-1');
});
