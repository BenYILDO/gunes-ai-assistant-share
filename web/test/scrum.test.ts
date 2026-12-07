import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTimes, shouldLeaveScrum } from '../src/lib/scrum.ts';

const at = (h: number, m = 0, day = 16) => new Date(2026, 10, day, h, m);

test('saat listesi ayrıştırılır, geçersizler atılır', () => {
  assert.deepEqual(parseTimes('16:00, 9:00; 13:30 25:00 abc'), ['09:00', '13:30', '16:00']);
});

test('kapalı: hiç; her açılış: hep', () => {
  assert.equal(shouldLeaveScrum('off', '', null, at(9)), false);
  assert.equal(shouldLeaveScrum('every', '', at(8).getTime(), at(9)), true);
});

test('günde bir: aynı gün ikinci kez bırakmaz, ertesi gün bırakır', () => {
  assert.equal(shouldLeaveScrum('first', '', null, at(9)), true);
  assert.equal(shouldLeaveScrum('first', '', at(9).getTime(), at(14)), false);
  assert.equal(shouldLeaveScrum('first', '', at(9, 0, 15).getTime(), at(9)), true);
});

test('belli saatler: her dilimde en çok bir kez', () => {
  const t = '09:00, 13:00, 16:00';
  assert.equal(shouldLeaveScrum('times', t, null, at(8, 30)), false, 'ilk saat gelmedi');
  assert.equal(shouldLeaveScrum('times', t, null, at(9, 5)), true);
  assert.equal(shouldLeaveScrum('times', t, at(9, 5).getTime(), at(11)), false);
  assert.equal(shouldLeaveScrum('times', t, at(9, 5).getTime(), at(13, 1)), true);
  assert.equal(shouldLeaveScrum('times', t, at(13, 1).getTime(), at(15, 59)), false);
  assert.equal(shouldLeaveScrum('times', t, at(13, 1).getTime(), at(16, 0)), true);
});
