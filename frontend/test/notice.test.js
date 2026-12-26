// Wo die Hinweise über der Karte stehen: breit genug zum Lesen, ohne Legende und Änderungsliste (noticeSpot in ui/notice.js).
// Dass dabei auch im Browser nichts verdeckt wird, prüft e2e/notice.spec.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { noticeSpot } from '../src/ui/notice.js';

// Die Breite, die für die Hinweise bleibt.
const roomOf = (stage, spot) => stage - spot.left - spot.right;

test('Hinweise stehen mittig über der Karte, höchstens 640 px breit', () => {
  assert.deepEqual(noticeSpot({ stage: 1400, legend: 171, natural: 2000 }), { left: 380, right: 380, below: false });
  assert.deepEqual(noticeSpot({ stage: 1400, natural: 2000 }), { left: 380, right: 380, below: false });
});

test('Hinweise nutzen auf schmalen Karten die ganze Breite neben der Legende – nicht nur die halbe Karte', () => {
  // Mittig läge der Bereich unter der Legende: Er rückt daneben und bleibt so breit, wie es geht.
  assert.deepEqual(noticeSpot({ stage: 900, legend: 171, natural: 2000 }), { left: 183, right: 77, below: false }); // 640 px
  assert.deepEqual(noticeSpot({ stage: 600, legend: 171, natural: 2000 }), { left: 183, right: 12, below: false }); // 405 px
  assert.deepEqual(noticeSpot({ stage: 600, natural: 2000 }), { left: 12, right: 12, below: false });
});

test('Bleibt neben der Legende zu wenig, bekommt ein langer Hinweis die ganze Breite, und die Legende rückt darunter', () => {
  assert.deepEqual(noticeSpot({ stage: 400, legend: 171, natural: 2000 }), { left: 12, right: 12, below: true });
  // Ein kurzer passt trotzdem daneben: Dann bewegt sich nichts.
  assert.deepEqual(noticeSpot({ stage: 400, legend: 171, natural: 190 }), { left: 183, right: 12, below: false });
  // Ist die Legende eingeklappt, reicht der Platz neben ihrem Kopf.
  assert.deepEqual(noticeSpot({ stage: 400, legend: 84, natural: 2000 }), { left: 96, right: 12, below: false });
});

test('Neben der offenen Änderungsliste bleiben Hinweise sichtbar; nimmt sie die ganze Karte ein, stehen sie unter ihr', () => {
  assert.deepEqual(noticeSpot({ stage: 1400, legend: 171, panel: 380, natural: 2000 }), { left: 368, right: 392, below: false });
  assert.deepEqual(noticeSpot({ stage: 1000, legend: 171, panel: 380, natural: 2000 }), { left: 183, right: 392, below: false });
  assert.deepEqual(noticeSpot({ stage: 900, legend: 171, panel: 380, natural: 2000 }), { left: 183, right: 392, below: false }); // 325 px
  assert.deepEqual(noticeSpot({ stage: 800, legend: 171, panel: 380, natural: 2000 }), { left: 12, right: 392, below: true }); // daneben wären es 225
  assert.deepEqual(noticeSpot({ stage: 400, legend: 171, panel: 380, natural: 2000 }), { left: 12, right: 12, below: true });
});

test('Auf jeder Breite von 300 bis 2000 px: in der Karte, neben oder über der Legende, nie schmaler als 280 px und nie breiter als 640', () => {
  for (let stage = 304; stage <= 2000; stage += 1) {
    for (const legend of [0, 84, 171, 230]) {
      const spot = noticeSpot({ stage, legend, natural: 2000 });
      const where = `${stage} px, Legende bis ${legend}: ${JSON.stringify(spot)}`;
      assert.ok(spot.left >= 12 && spot.right >= 12, where);
      assert.ok(spot.below || spot.left >= legend + 12, where);
      assert.ok(roomOf(stage, spot) >= 280 && roomOf(stage, spot) <= 640, where);
    }
  }
});
