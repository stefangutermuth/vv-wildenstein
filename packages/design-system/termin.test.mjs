process.env.TZ = 'Europe/Berlin';
import test from 'node:test';
import assert from 'node:assert/strict';
import { gueltigesEnde, terminEnde } from './termin.mjs';

const ms = (s) => new Date(s).valueOf();
const ende = (start, end, allDay = false) => {
  const startDate = new Date(start);
  return terminEnde({ startDate, endsAt: gueltigesEnde(startDate, end), allDay });
};

test('normales Ende gilt auf die Minute', () => {
  assert.equal(ende('2027-02-13T19:00', '2027-02-13T23:00'), ms('2027-02-13T23:00'));
});
test('Ende vor dem Beginn zählt nicht: sichtbar bis Tagesende', () => {
  assert.equal(gueltigesEnde(new Date('2027-02-13T19:00'), '2027-02-13T15:06'), undefined);
  assert.equal(ende('2027-02-13T19:00', '2027-02-13T15:06'), ms('2027-02-13T23:59:59.999'));
});
test('fehlendes oder ungültiges Ende: sichtbar bis Tagesende', () => {
  for (const e of [null, '', 'Quatsch']) assert.equal(ende('2027-02-13T19:00', e), ms('2027-02-13T23:59:59.999'));
});
test('ganztägig gilt bis zum Ende des letzten Tages', () => {
  assert.equal(ende('2026-12-01T00:00', '2026-12-24T00:00', true), ms('2026-12-24T23:59:59.999'));
  assert.equal(ende('2026-12-24T00:00', null, true), ms('2026-12-24T23:59:59.999'));
});
test('mehrtägig über den Jahreswechsel', () => {
  assert.equal(ende('2026-12-31T20:00', '2027-01-01T02:00'), ms('2027-01-01T02:00'));
});
