import { GameError } from '../engine.js';
import {
  PREZZO_CATEGORIES, PREZZO_SCORING, buildPrezzoRounds, distancePoints, logDistance, roundPrice,
} from '../games/prezzo.js';
import { streaks } from './service.js';
import { dayNumber, nextRomeMidnight, romeDay } from './time.js';

export const COSTLE_TOTAL = 7;
export const COSTLE_MAX_SCORE = COSTLE_TOTAL * (PREZZO_SCORING.maxDistancePoints + PREZZO_SCORING.exactBonus);
const LEADERBOARD_SIZE = 50;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS costle_days (
    day text PRIMARY KEY,
    cards jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS costle_attempts (
    player_id uuid NOT NULL REFERENCES daily_players(id) ON DELETE CASCADE,
    day text NOT NULL REFERENCES costle_days(day),
    answers jsonb NOT NULL DEFAULT '[]'::jsonb,
    score integer NOT NULL DEFAULT 0,
    started_at timestamptz NOT NULL DEFAULT now(),
    completed_at timestamptz,
    PRIMARY KEY (player_id, day)
  )`,
  `CREATE INDEX IF NOT EXISTS costle_attempts_day_score ON costle_attempts (day, score DESC) WHERE completed_at IS NOT NULL`,
];

export function costleCardPoints(distance, span, exact) {
  return distancePoints(distance, span) + (exact ? PREZZO_SCORING.exactBonus : 0);
}

export function costleResultEmoji({ exact, base }) {
  if (exact) return '🎯';
  if (base >= 80) return '🟩';
  if (base >= 40) return '🟨';
  if (base > 0) return '🟧';
  return '🟥';
}

function publicCard(card, index) {
  return {
    index,
    category: card.category,
    title: card.title,
    subtitle: card.subtitle,
    unit: card.unit,
    range: card.range,
  };
}

function revealOf(card) {
  return {
    price: card.price,
    unit: card.unit,
    category: card.category,
    title: card.title,
    subtitle: card.subtitle,
    note: card.note,
    source: card.source,
    range: card.range,
  };
}

export function createCostleDailyService({ db, deck, auth, now = Date.now, rng = Math.random }) {
  async function init() {
    for (const sql of SCHEMA) await db.query(sql);
  }

  async function pickCards() {
    const { rows } = await db.query('SELECT cards FROM costle_days');
    const used = new Set(rows.flatMap((row) => row.cards.map((card) => card.id)));
    const rounds = buildPrezzoRounds(deck, {
      maxRounds: COSTLE_TOTAL,
      categories: PREZZO_CATEGORIES.map((category) => category.id),
    }, used, rng);
    if (rounds.length < COSTLE_TOTAL) throw new GameError('Mazzo Costle non disponibile', 'deck');
    return rounds.map(({ card, span, range }) => ({
      id: card.id,
      category: card.category,
      title: card.title,
      subtitle: card.subtitle || null,
      price: card.price,
      unit: card.unit,
      note: card.note || null,
      source: card.source || null,
      span,
      range,
    }));
  }

  async function cardsFor(day) {
    const found = await db.query('SELECT cards FROM costle_days WHERE day = $1', [day]);
    if (found.rows[0]) return found.rows[0].cards;
    const cards = await pickCards();
    await db.query('INSERT INTO costle_days (day, cards) VALUES ($1, $2) ON CONFLICT (day) DO NOTHING', [day, JSON.stringify(cards)]);
    const { rows } = await db.query('SELECT cards FROM costle_days WHERE day = $1', [day]);
    return rows[0].cards;
  }

  async function attemptOf(playerId, day) {
    const { rows } = await db.query(
      'SELECT answers, score, completed_at FROM costle_attempts WHERE player_id = $1 AND day = $2',
      [playerId, day],
    );
    return rows[0] || null;
  }

  function info(day) {
    return {
      day,
      number: dayNumber(day),
      total: COSTLE_TOTAL,
      maxScore: COSTLE_MAX_SCORE,
      nextAt: nextRomeMidnight(now()),
    };
  }

  async function today(token) {
    const day = romeDay(now());
    const out = { ...info(day), me: null };
    if (!token) return out;
    const player = await auth(token);
    const attempt = await attemptOf(player.id, day);
    out.me = {
      name: player.name,
      status: !attempt ? 'new' : attempt.completed_at ? 'done' : 'playing',
      answered: attempt ? attempt.answers.length : 0,
      score: attempt ? attempt.score : 0,
    };
    return out;
  }

  async function start(token) {
    const player = await auth(token);
    const day = romeDay(now());
    const cards = await cardsFor(day);
    await db.query(
      'INSERT INTO costle_attempts (player_id, day) VALUES ($1, $2) ON CONFLICT (player_id, day) DO NOTHING',
      [player.id, day],
    );
    const attempt = await attemptOf(player.id, day);
    const index = attempt.answers.length;
    return {
      ...info(day),
      index,
      score: attempt.score,
      done: !!attempt.completed_at,
      card: index < cards.length ? publicCard(cards[index], index) : null,
    };
  }

  async function answer(token, index, rawPrice) {
    const player = await auth(token);
    const day = romeDay(now());
    const cards = await cardsFor(day);
    const i = Number(index);
    const card = cards[i];
    if (!Number.isInteger(i) || !card) throw new GameError('Carta non valida', 'index');
    const value = Number(rawPrice);
    if (!Number.isFinite(value) || value <= 0 || value < card.range.min * (1 - 1e-6) || value > card.range.max * (1 + 1e-6)) {
      throw new GameError('Prezzo non valido', 'choice');
    }
    const guess = Math.min(card.range.max, Math.max(card.range.min, roundPrice(value)));
    const distance = logDistance(guess, card.price);
    const exact = distance <= Math.log(PREZZO_SCORING.exactRatio);
    const base = distancePoints(distance, card.span);
    const points = costleCardPoints(distance, card.span, exact);
    const entry = {
      guess,
      distance: Math.round(distance * 10000) / 10000,
      offPct: Math.round((guess / card.price - 1) * 100),
      exact,
      base,
      points,
    };
    const last = i === cards.length - 1;
    const { rows } = await db.query(
      `UPDATE costle_attempts
         SET answers = answers || $3::jsonb,
             score = score + $4,
             completed_at = CASE WHEN $5 THEN now() ELSE completed_at END
       WHERE player_id = $1 AND day = $2 AND completed_at IS NULL AND jsonb_array_length(answers) = $6
       RETURNING score`,
      [player.id, day, JSON.stringify([entry]), points, last, i],
    );
    if (!rows[0]) {
      const attempt = await attemptOf(player.id, day);
      if (!attempt) throw new GameError('Sfida non iniziata', 'state');
      if (attempt.completed_at) throw new GameError('Hai già completato la sfida di oggi', 'done');
      throw new GameError('Questa carta è già stata giocata', 'dup');
    }
    return {
      result: { ...entry, ...revealOf(card) },
      score: rows[0].score,
      done: last,
      next: last ? null : publicCard(cards[i + 1], i + 1),
    };
  }

  async function review(token, rawDay) {
    const player = await auth(token);
    const day = rawDay || romeDay(now());
    const attempt = await attemptOf(player.id, day);
    if (!attempt?.completed_at) throw new GameError('Completa prima la sfida', 'state');
    const cards = await cardsFor(day);
    return {
      ...info(day),
      score: attempt.score,
      cards: cards.map((card, index) => ({ ...revealOf(card), index, span: card.span, answer: attempt.answers[index] || null })),
    };
  }

  async function leaderboard(scope, token) {
    const player = token ? await auth(token).catch(() => null) : null;
    const day = romeDay(now());
    const ranked = scope === 'all'
      ? `SELECT p.id, p.name, SUM(a.score)::int AS score, COUNT(*)::int AS days,
                RANK() OVER (ORDER BY SUM(a.score) DESC)::int AS rank
           FROM costle_attempts a JOIN daily_players p ON p.id = a.player_id
          WHERE a.completed_at IS NOT NULL GROUP BY p.id, p.name`
      : scope === 'record'
        ? `SELECT p.id, p.name, MAX(a.score)::int AS score, COUNT(*)::int AS days,
                  RANK() OVER (ORDER BY MAX(a.score) DESC)::int AS rank
             FROM costle_attempts a JOIN daily_players p ON p.id = a.player_id
            WHERE a.completed_at IS NOT NULL GROUP BY p.id, p.name`
        : `SELECT p.id, p.name, a.score, 1 AS days,
                  RANK() OVER (ORDER BY a.score DESC)::int AS rank
             FROM costle_attempts a JOIN daily_players p ON p.id = a.player_id
            WHERE a.completed_at IS NOT NULL AND a.day = $1`;
    const params = ['all', 'record'].includes(scope) ? [] : [day];
    const n = params.length;
    const { rows } = await db.query(`WITH ranked AS (${ranked}) SELECT * FROM ranked ORDER BY rank, name LIMIT ${LEADERBOARD_SIZE}`, params);
    const count = await db.query(`WITH ranked AS (${ranked}) SELECT COUNT(*)::int AS players FROM ranked`, params);
    let me = null;
    if (player) {
      const mine = await db.query(`WITH ranked AS (${ranked}) SELECT rank, score, days FROM ranked WHERE id = $${n + 1}`, [...params, player.id]);
      if (mine.rows[0]) me = mine.rows[0];
    }
    return {
      scope: ['all', 'record'].includes(scope) ? scope : 'today',
      ...info(day),
      players: count.rows[0].players,
      rows: rows.map((row) => ({ rank: row.rank, name: row.name, score: row.score, days: row.days, me: player?.id === row.id })),
      me,
    };
  }

  async function stats(token) {
    const player = await auth(token);
    const day = romeDay(now());
    const { rows } = await db.query(
      `SELECT day, score FROM costle_attempts
       WHERE player_id = $1 AND completed_at IS NOT NULL ORDER BY day DESC`,
      [player.id],
    );
    const series = streaks(rows.map((row) => row.day), day);
    const scores = rows.map((row) => row.score);
    return {
      name: player.name,
      daysPlayed: rows.length,
      currentStreak: series.current,
      bestStreak: series.best,
      bestScore: scores.length ? Math.max(...scores) : 0,
      average: scores.length ? Math.round(scores.reduce((sum, score) => sum + score, 0) / scores.length) : 0,
      total: scores.reduce((sum, score) => sum + score, 0),
      maxScore: COSTLE_MAX_SCORE,
      history: rows.slice(0, 30).map((row) => ({ day: row.day, number: dayNumber(row.day), score: row.score })),
    };
  }

  return { init, today, start, answer, review, leaderboard, stats };
}
