'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { costleDaily, daily, getDailyIdentity, getNickname, setDailyIdentity, setNickname } from '@/lib/gameClient';
import PricePicker from '@/components/prezzo/PricePicker';
import PriceReveal from '@/components/prezzo/PriceReveal';
import DailyDashboard from '@/components/anno/DailyDashboard';
import { formatPrice, middlePrice } from '@/lib/prezzo';
import '../prezzo.css';

const CATEGORY = {
  spesa: { label: 'Spesa e bar', emoji: '☕' },
  tecnologia: { label: 'Tecnologia', emoji: '📱' },
  vita: { label: 'Vita quotidiana', emoji: '🧾' },
  moda: { label: 'Moda e scarpe', emoji: '👟' },
  motori: { label: 'Auto e motori', emoji: '🚗' },
  casa: { label: 'Casa e arredamento', emoji: '🛋️' },
  svago: { label: 'Tempo libero e viaggi', emoji: '🎡' },
  calcio: { label: 'Calciomercato', emoji: '⚽' },
  affari: { label: 'Affari miliardari', emoji: '💼' },
  cinema: { label: 'Cinema', emoji: '🎬' },
  aste: { label: 'Aste da record', emoji: '🔨' },
};

function emojiOf({ exact, base }) {
  if (exact) return '🎯';
  if (base >= 80) return '🟩';
  if (base >= 40) return '🟨';
  if (base > 0) return '🟧';
  return '🟥';
}

function countdown(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${h}h ${String(m).padStart(2, '0')}m ${String(s % 60).padStart(2, '0')}s`;
}

function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

const panel = { border: '1px solid rgba(17,24,39,0.12)', borderRadius: 14, padding: 'clamp(12px, 3vw, 20px)', background: 'rgba(16,185,129,0.04)' };

export default function CostleDailyPage() {
  const now = useNow();
  const [identity, setIdentity] = useState(null);
  const [info, setInfo] = useState(null);
  const [view, setView] = useState('loading');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);
  const [card, setCard] = useState(null);
  const [draft, setDraft] = useState(null);
  const [result, setResult] = useState(null);
  const [pending, setPending] = useState(null);
  const [score, setScore] = useState(0);
  const [sending, setSending] = useState(false);
  const [review, setReview] = useState(null);
  const [shareMsg, setShareMsg] = useState('');
  const [nameInput, setNameInput] = useState('');
  const [registering, setRegistering] = useState(false);

  const loadToday = useCallback(async () => {
    try {
      const data = await costleDaily.today();
      setInfo(data);
      setView('home');
      setError('');
    } catch (err) {
      if (err.status === 401) {
        setDailyIdentity(null);
        setIdentity(null);
        setNotice('Il tuo nickname non è più valido su questo dispositivo, scegline uno.');
        return loadToday();
      }
      setError(err.message);
      setView('error');
    }
    return null;
  }, []);

  useEffect(() => {
    setIdentity(getDailyIdentity());
    setNameInput(getNickname());
    loadToday();
  }, [loadToday]);

  async function register(event) {
    event?.preventDefault();
    const name = nameInput.trim();
    if (!name) return;
    setRegistering(true);
    setError('');
    try {
      const res = await daily.register(name);
      const id = { token: res.token, name: res.name, playerId: res.playerId };
      setDailyIdentity(id);
      setNickname(res.name);
      setIdentity(id);
      setNotice('');
      await loadToday();
      setRefreshKey((key) => key + 1);
    } catch (err) {
      setError(err.message);
    } finally {
      setRegistering(false);
    }
  }

  function showCard(next) {
    setCard(next);
    setResult(null);
    setPending(null);
    setDraft({ index: next.index, price: middlePrice(next.range) });
  }

  async function play() {
    setError('');
    try {
      const res = await costleDaily.start();
      setScore(res.score);
      if (res.done || !res.card) { await openSummary(); return; }
      showCard(res.card);
      setView('play');
    } catch (err) {
      setError(err.message);
    }
  }

  async function openSummary() {
    try {
      const data = await costleDaily.review();
      setReview(data);
      setView('summary');
      setRefreshKey((key) => key + 1);
    } catch (err) {
      setError(err.message);
    }
  }

  async function confirm() {
    if (!card || sending) return;
    setSending(true);
    setError('');
    try {
      const res = await costleDaily.answer(card.index, draft.price);
      setScore(res.score);
      setResult(res.result);
      setPending({ done: res.done, next: res.next });
      try { navigator.vibrate?.(15); } catch { /* non supportato */ }
    } catch (err) {
      if (err.code === 'state' || err.code === 'index') {
        setNotice('È iniziata una nuova sfida!');
        await loadToday();
      } else if (err.code === 'dup' || err.code === 'done') {
        await play();
      } else {
        setError(err.message);
      }
    } finally {
      setSending(false);
    }
  }

  async function advance() {
    if (pending?.next) { showCard(pending.next); return; }
    await openSummary();
  }

  async function share() {
    const text = [
      `💶 Costle #${review.number}`,
      `${review.score}/${review.maxScore} punti`,
      review.cards.map((c) => (c.answer ? emojiOf(c.answer) : '⬜')).join(''),
      `${window.location.origin}/prezzo/giorno`,
    ].join('\n');
    try {
      if (navigator.share) { await navigator.share({ text }); return; }
      await navigator.clipboard.writeText(text);
      setShareMsg('Copiato! Incollalo dove vuoi');
    } catch {
      try { await navigator.clipboard.writeText(text); setShareMsg('Copiato! Incollalo dove vuoi'); } catch { setShareMsg(text); }
    }
    setTimeout(() => setShareMsg(''), 3000);
  }

  const nextAtLeft = info ? info.nextAt - now : 0;
  const reloadedFor = useRef(null);
  useEffect(() => {
    if (!info || nextAtLeft > 0 || reloadedFor.current === info.nextAt) return;
    if (view !== 'home' && view !== 'summary') return;
    reloadedFor.current = info.nextAt;
    const timer = setTimeout(loadToday, 1500);
    return () => clearTimeout(timer);
  }, [info, nextAtLeft, view, loadToday]);

  const me = info?.me;

  return (
    <main style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 'clamp(10px, 3vw, 20px)' }}>
      <div className="panel" style={{ width: 'min(760px, 98vw)', padding: 'clamp(14px, 3vw, 24px)', display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 16 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
          {view === 'play' ? (
            <button className="btn-3d" style={{ background: '#374151' }} onClick={loadToday}>Pausa</button>
          ) : (
            <Link href="/prezzo" className="btn-3d" style={{ textDecoration: 'none' }}>Indietro</Link>
          )}
          <h1 style={{ margin: 0, color: '#111827', fontSize: '1.15rem', textAlign: 'center' }}>
            💶 Costle{info ? ` #${info.number}` : ''}
          </h1>
          <span />
        </div>

        {notice && <p style={{ margin: 0, padding: '8px 12px', borderRadius: 10, background: 'rgba(234,179,8,0.2)', color: '#92400e', fontSize: 12 }}>{notice}</p>}
        {view === 'loading' && <p style={{ textAlign: 'center', color: '#6b7280' }}>Caricamento...</p>}
        {view === 'error' && (
          <div style={{ ...panel, textAlign: 'center', display: 'grid', gap: 12 }}>
            <p style={{ margin: 0, color: '#dc2626' }}>{error || 'Qualcosa non va'}</p>
            <button className="btn-3d" style={{ justifySelf: 'center' }} onClick={() => { setView('loading'); loadToday(); }}>Riprova</button>
          </div>
        )}

        {view === 'home' && info && (
          <>
            <div style={{ ...panel, textAlign: 'center', display: 'grid', gap: 14 }}>
              <p style={{ margin: 0, color: '#4b5563', fontSize: 12, lineHeight: 1.6 }}>
                {info.total} carte uguali per tutti, una sfida al giorno. Indovina i prezzi, scala la classifica e torna domani.
              </p>
              {!identity ? (
                <form onSubmit={register} style={{ display: 'grid', gap: 10, textAlign: 'left' }}>
                  <label style={{ fontWeight: 600, color: '#111827', fontSize: 13 }}>Scegli il tuo nickname per la classifica</label>
                  <input className="input-modern" maxLength={20} value={nameInput} onChange={(event) => setNameInput(event.target.value)} placeholder="Nickname" />
                  <p style={{ margin: 0, fontSize: 10, color: '#6b7280', lineHeight: 1.5 }}>
                    Il nickname è lo stesso di Yeardle e resta tuo su questo dispositivo. Conta solo il primo tentativo di ogni giorno.
                  </p>
                  <button className="btn-3d" type="submit" disabled={registering || !nameInput.trim()}>{registering ? 'Un attimo...' : 'Inizia'}</button>
                </form>
              ) : me?.status === 'done' ? (
                <div style={{ display: 'grid', gap: 10 }}>
                  <p style={{ margin: 0, color: '#111827' }}>Sfida di oggi completata, {me.name}!</p>
                  <div className="anno-year-big" style={{ fontSize: 44 }}>{me.score}</div>
                  <p style={{ margin: 0, fontSize: 11, color: '#6b7280' }}>punti su {info.maxScore}</p>
                  <button className="btn-3d" style={{ justifySelf: 'center' }} onClick={openSummary}>Riepilogo e condividi</button>
                </div>
              ) : (
                <div style={{ display: 'grid', gap: 10 }}>
                  <p style={{ margin: 0, color: '#111827', fontSize: 13 }}>Ciao {me?.name || identity.name}!</p>
                  <button className="btn-3d" style={{ justifySelf: 'center', minWidth: 240, fontSize: '1.05rem', padding: '14px 24px', background: 'linear-gradient(180deg, #10b981, #059669)', boxShadow: '0 8px 0 #065f46, 0 12px 22px rgba(5,150,105,0.35)' }} onClick={play}>
                    {me?.status === 'playing' ? `Continua (carta ${me.answered + 1}/${info.total})` : 'Gioca la sfida di oggi'}
                  </button>
                </div>
              )}
              <p style={{ margin: 0, fontSize: 11, color: '#6b7280' }}>Nuova sfida tra {countdown(nextAtLeft)}</p>
              {error && <p style={{ margin: 0, color: '#dc2626', fontSize: 12 }}>{error}</p>}
            </div>

            <div style={{ ...panel, display: 'grid', gap: 12 }}>
              <div>
                <h2 style={{ margin: '0 0 4px', fontSize: 14, color: '#111827' }}>Gioca con gli amici</h2>
                <p style={{ margin: 0, fontSize: 11, color: '#6b7280' }}>Lo stesso gioco, in una stanza online e senza limite giornaliero.</p>
              </div>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                <Link href="/prezzo/host" className="btn-3d" style={{ textDecoration: 'none', flex: 1, textAlign: 'center' }}>Crea stanza</Link>
                <Link href="/prezzo/join" className="btn-3d" style={{ textDecoration: 'none', flex: 1, textAlign: 'center', background: '#fff', color: '#111827' }}>Entra con codice</Link>
              </div>
            </div>

            <div style={panel}>
              <h2 style={{ margin: '0 0 12px', fontSize: 14, color: '#111827' }}>🏆 Classifica</h2>
              <DailyDashboard client={costleDaily} hasIdentity={!!identity} refreshKey={refreshKey} />
            </div>
          </>
        )}

        {view === 'play' && card && (
          <div style={{ ...panel, display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 14 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: '#6b7280' }}>
              <span>Carta {card.index + 1}/{info?.total || 7}</span>
              <span style={{ color: '#047857', fontWeight: 700 }}>{score} pt</span>
            </div>
            <div className="anno-card prezzo-card" key={card.index}>
              <span className="anno-chip">{CATEGORY[card.category]?.emoji} {CATEGORY[card.category]?.label}</span>
              <h2>{card.title}</h2>
              {card.subtitle && <p>{card.subtitle}</p>}
              <span className="prezzo-unit">{card.unit === 'USD' ? 'In dollari USA' : 'In euro'}</span>
            </div>

            {!result && draft?.index === card.index && (
              <>
                <PricePicker range={card.range} unit={card.unit} value={draft.price} disabled={sending} onChange={(price) => setDraft({ index: card.index, price })} />
                <button className="btn-3d" onClick={confirm} disabled={sending} style={{ fontSize: '1.05rem', padding: '14px 0', background: 'linear-gradient(180deg, #10b981, #059669)', boxShadow: '0 8px 0 #065f46, 0 12px 22px rgba(5,150,105,0.35)' }}>
                  {sending ? 'Invio...' : `Conferma ${formatPrice(draft.price, card.unit)}`}
                </button>
              </>
            )}

            {result && (
              <>
                <PriceReveal
                  key={card.index}
                  reveal={{
                    ...result,
                    results: [{ playerId: 'me', guess: result.guess, exact: result.exact, offPct: result.offPct, winner: result.base >= 80, points: result.points }],
                    winnerIds: result.base >= 80 ? ['me'] : [],
                  }}
                  players={[{ id: 'me', name: identity?.name || 'Tu' }]}
                  playerId="me"
                />
                <button className="btn-3d" onClick={advance} style={{ fontSize: '1rem', padding: '12px 0' }}>
                  {pending?.next ? 'Prossima carta →' : 'Vedi il risultato'}
                </button>
              </>
            )}
            {error && <p style={{ margin: 0, color: '#dc2626', fontSize: 12, textAlign: 'center' }}>{error}</p>}
          </div>
        )}

        {view === 'summary' && review && (
          <>
            <div style={{ ...panel, textAlign: 'center', display: 'grid', gap: 12 }}>
              <p style={{ margin: 0, color: '#6b7280', fontSize: 12 }}>Sfida #{review.number}</p>
              <div className="anno-year-big reveal-pop">{review.score}</div>
              <p style={{ margin: 0, color: '#6b7280', fontSize: 11 }}>punti su {review.maxScore}</p>
              <div style={{ fontSize: 26, letterSpacing: 2 }} aria-label="Risultato carta per carta">
                {review.cards.map((c) => (c.answer ? emojiOf(c.answer) : '⬜')).join('')}
              </div>
              <button className="btn-3d" style={{ justifySelf: 'center' }} onClick={share}>📤 Condividi punteggio</button>
              {shareMsg && <p style={{ margin: 0, fontSize: 11, color: '#065f46', whiteSpace: 'pre-line' }}>{shareMsg}</p>}
              <p style={{ margin: 0, fontSize: 11, color: '#6b7280' }}>Nuova sfida tra {countdown(nextAtLeft)}</p>
            </div>

            <div style={panel}>
              <h2 style={{ margin: '0 0 12px', fontSize: 14, color: '#111827' }}>Le carte di oggi</h2>
              <ol style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 6 }}>
                {review.cards.map((c) => (
                  <li key={c.index} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 10px', borderRadius: 10, background: 'rgba(17,24,39,0.04)', fontSize: 11, color: '#111827' }}>
                    <span style={{ fontSize: 16 }}>{c.answer ? emojiOf(c.answer) : '⬜'}</span>
                    <span style={{ flex: 1, minWidth: 0 }}>
                      <span style={{ display: 'block', fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.title}</span>
                      <span style={{ color: '#6b7280', fontSize: 10 }}>
                        Era {formatPrice(c.price, c.unit, { exact: true })}{c.answer ? ` · tu ${formatPrice(c.answer.guess, c.unit)}` : ''}
                      </span>
                    </span>
                    <span style={{ fontWeight: 800, color: '#047857' }}>+{c.answer?.points ?? 0}</span>
                  </li>
                ))}
              </ol>
            </div>

            <div style={panel}>
              <h2 style={{ margin: '0 0 12px', fontSize: 14, color: '#111827' }}>🏆 Classifica</h2>
              <DailyDashboard client={costleDaily} hasIdentity={!!identity} refreshKey={refreshKey} />
              <button className="btn-3d" style={{ marginTop: 14, background: '#374151' }} onClick={() => { setView('home'); loadToday(); }}>Torna all&apos;inizio</button>
            </div>
          </>
        )}
      </div>
    </main>
  );
}
