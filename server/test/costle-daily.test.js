import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { PREZZO_CATEGORIES } from '../src/games/prezzo.js';
import { createDailyService } from '../src/daily/service.js';
import {
  COSTLE_MAX_SCORE, COSTLE_TOTAL, costleCardPoints, costleResultEmoji, createCostleDailyService,
} from '../src/daily/costle.js';

const TEST_DECK = PREZZO_CATEGORIES.flatMap(({ id }, categoryIndex) => (
  [1, 2].map((n) => ({
    id: `${id}-${n}`,
    category: id,
    title: `Carta ${id} ${n}`,
    subtitle: null,
    price: (categoryIndex + 1) * 10 * n,
    unit: 'EUR',
    note: 'Prezzo di prova',
    source: 'Fonte di prova',
  }))
));

async function setup(start = '2026-10-04T10:00:00Z') {
  const db = new PGlite();
  const clock = { t: Date.parse(start) };
  const daily = createDailyService({ db, deck: [], now: () => clock.t });
  await daily.init();
  const service = createCostleDailyService({ db, deck: TEST_DECK, auth: daily.auth, now: () => clock.t, rng: () => 0.42 });
  await service.init();
  await service.init();
  return { db, clock, daily, service };
}

async function playAll(service, token, pickPrice = (card) => card.range.min) {
  let { card } = await service.start(token);
  let last;
  while (card) {
    last = await service.answer(token, card.index, pickPrice(card));
    card = last.next;
  }
  return last;
}

test('punteggio e simboli: bonus entro il 2%, nessun bonus vincitore nel daily', () => {
  assert.equal(COSTLE_TOTAL, 7);
  assert.equal(COSTLE_MAX_SCORE, 1050);
  assert.equal(costleCardPoints(0, 20, true), 150);
  assert.equal(costleCardPoints(0, 20, false), 100);
  assert.equal(costleResultEmoji({ exact: true, base: 100 }), '🎯');
  assert.equal(costleResultEmoji({ exact: false, base: 90 }), '🟩');
  assert.equal(costleResultEmoji({ exact: false, base: 50 }), '🟨');
  assert.equal(costleResultEmoji({ exact: false, base: 10 }), '🟧');
  assert.equal(costleResultEmoji({ exact: false, base: 0 }), '🟥');
});

test('sette carte uguali per tutti, categorie uniche e prezzo nascosto prima della risposta', async () => {
  const { daily, service } = await setup();
  const a = await daily.register('Anna');
  const b = await daily.register('Bruno');
  const sa = await service.start(a.token);
  const sb = await service.start(b.token);
  assert.equal(sa.total, 7);
  assert.equal(sa.maxScore, 1050);
  assert.deepEqual(sa.card, sb.card);
  assert.ok(!('price' in sa.card) && !('note' in sa.card) && !('source' in sa.card));

  const first = await service.answer(a.token, 0, sa.card.range.min);
  assert.equal(first.result.price > 0, true);
  assert.equal(first.result.note, 'Prezzo di prova');
  await assert.rejects(service.review(a.token), /Completa prima/);

  await playAll(service, a.token);
  const review = await service.review(a.token);
  assert.equal(review.cards.length, 7);
  assert.equal(new Set(review.cards.map((card) => card.category)).size, 7);
});

test('ordine obbligatorio, prezzi nell’intervallo, doppio invio e ripresa', async () => {
  const { daily, service } = await setup();
  const player = await daily.register('Carla');
  const other = await daily.register('Altro');
  const otherStart = await service.start(other.token);
  await assert.rejects(service.answer(player.token, 0, otherStart.card.range.min), /non iniziata/);
  const { card } = await service.start(player.token);
  await assert.rejects(service.answer(player.token, 1, card.range.min), /già stata giocata/);
  await assert.rejects(service.answer(player.token, 0, card.range.max + 1), /Prezzo non valido/);
  await assert.rejects(service.answer(player.token, 0, 'boh'), /Prezzo non valido/);

  const both = await Promise.allSettled([
    service.answer(player.token, 0, card.range.min),
    service.answer(player.token, 0, card.range.min),
  ]);
  assert.equal(both.filter((result) => result.status === 'fulfilled').length, 1);
  const resumed = await service.start(player.token);
  assert.equal(resumed.index, 1);
});

test('fine sfida: riepilogo, una sola classifica e statistiche', async () => {
  const { daily, service } = await setup();
  const spy = await daily.register('Spia');
  const perfect = await daily.register('Perfetto');
  await assert.rejects(service.review(perfect.token), /Completa prima/);
  await playAll(service, spy.token);
  const cards = (await service.review(spy.token)).cards;
  const last = await playAll(service, perfect.token, (card) => cards[card.index].price);
  assert.equal(last.done, true);
  assert.equal(last.score, COSTLE_MAX_SCORE);
  await assert.rejects(service.answer(perfect.token, 6, cards[6].price), /già completato/);

  const review = await service.review(perfect.token);
  assert.ok(review.cards.every((card) => card.answer.exact && card.answer.points === 150));
  const today = await service.today(perfect.token);
  assert.equal(today.me.status, 'done');
  assert.equal(today.me.score, COSTLE_MAX_SCORE);
  const board = await service.leaderboard('today', perfect.token);
  assert.equal(board.players, 2);
  assert.equal(board.rows[0].name, 'Perfetto');
  assert.equal(board.rows[0].score, COSTLE_MAX_SCORE);
  const stats = await service.stats(perfect.token);
  assert.equal(stats.daysPlayed, 1);
  assert.equal(stats.bestScore, COSTLE_MAX_SCORE);
  assert.equal(stats.total, COSTLE_MAX_SCORE);
});

test('giorni diversi: sette carte nuove finché il mazzo ne contiene e classifica generale separata', async () => {
  const { clock, daily, service } = await setup();
  const player = await daily.register('Esploratore');
  const seen = new Set();
  for (let day = 0; day < 2; day++) {
    await playAll(service, player.token);
    const review = await service.review(player.token);
    assert.equal(review.cards.length, 7);
    assert.equal(new Set(review.cards.map((card) => card.category)).size, 7);
    for (const card of review.cards) {
      assert.ok(!seen.has(card.title), `carta ripetuta: ${card.title}`);
      seen.add(card.title);
    }
    clock.t += 86_400_000;
  }
  assert.equal(seen.size, 14);
  const all = await service.leaderboard('all', player.token);
  assert.equal(all.rows[0].days, 2);
  const stats = await service.stats(player.token);
  assert.equal(stats.daysPlayed, 2);
  assert.equal(stats.currentStreak, 2);
  assert.equal(stats.bestStreak, 2);
  const record = await service.leaderboard('record', player.token);
  assert.equal(record.scope, 'record');
  assert.equal(record.rows[0].days, 2);
  assert.equal(record.rows[0].score, stats.bestScore);
  assert.ok(record.rows[0].score < all.rows[0].score);
});
