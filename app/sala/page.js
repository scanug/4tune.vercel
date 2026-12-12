'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import Room3D from '@/components/sala/Room3D';
import ProfilePanel from '@/components/sala/ProfilePanel';
import PixelIcon from '@/components/PixelIcon';
import { MuteButton } from '@/components/MusicController';
import { GAMES } from '@/lib/games';
import { readStats, statRows } from '@/lib/stats';
import { PROFILE_EVENT } from '@/lib/profile';
import { TIERS, TROPHY_EVENT, cupColors, formatUnlockedAt, progressOf, readUnlocked, trophiesFor } from '@/lib/trophies';

export default function SalaPage() {
  const router = useRouter();
  const [status, setStatus] = useState('loading'); // 'loading' | 'ready' | 'error'
  const [index, setIndex] = useState(0);
  const [stats, setStats] = useState({});
  const [unlocked, setUnlocked] = useState({});
  const [picked, setPicked] = useState(null); // trofeo di cui mostrare i dettagli
  const [profileOpen, setProfileOpen] = useState(false);
  const [linkCode, setLinkCode] = useState(''); // dal QR: /sala?collega=CODICE

  useEffect(() => {
    const refresh = () => { setStats(readStats()); setUnlocked(readUnlocked()); };
    refresh();
    window.addEventListener(TROPHY_EVENT, refresh);
    window.addEventListener(PROFILE_EVENT, refresh);
    return () => {
      window.removeEventListener(TROPHY_EVENT, refresh);
      window.removeEventListener(PROFILE_EVENT, refresh);
    };
  }, []);

  useEffect(() => {
    const code = new URLSearchParams(window.location.search).get('collega');
    if (!code) return;
    setLinkCode(code);
    setProfileOpen(true);
    window.history.replaceState(null, '', '/sala');
  }, []);

  const closeProfile = useCallback(() => { setProfileOpen(false); setLinkCode(''); }, []);

  useEffect(() => { setPicked(null); }, [index]);

  const go = useCallback((delta) => setIndex((i) => (i + delta + GAMES.length) % GAMES.length), []);

  useEffect(() => {
    if (profileOpen) return undefined; // i tasti li gestisce il pannello
    const onKey = (e) => {
      if (e.key === 'Escape') router.push('/');
      else if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); go(1); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [router, go, profileOpen]);

  const game = GAMES[index];
  const statIds = game.statIds || [game.id];
  const rows = statIds.flatMap((id, index) => statRows(id, stats[id]).map(([label, value]) => [index === 0 ? label : `${label} · online`, value]));
  const trophies = trophiesFor(statIds);
  const got = trophies.filter((t) => unlocked[t.id]).length;
  // Senza scelta si mostra il prossimo trofeo da prendere
  const shown = trophies.find((t) => t.id === picked) || trophies.find((t) => !unlocked[t.id]) || trophies[trophies.length - 1];

  return (
    <main className="sala">
      <Room3D index={index} unlocked={unlocked} onSelect={setIndex} onReady={() => setStatus('ready')} onError={() => setStatus('error')} />

      {status === 'loading' && <div className="sala-loading" role="status">CARICAMENTO<span className="blink">_</span></div>}
      {status === 'error' && (
        <div className="sala-loading" role="alert" style={{ padding: 24, textAlign: 'center', lineHeight: 1.8 }}>
          Questo browser non riesce a mostrare il 3D.
        </div>
      )}

      <header className="sala-hud">
        <Link href="/" className="btn-3d" style={{ textDecoration: 'none' }}>← Esci</Link>
        <div className="sala-hud-right">
          <button type="button" className="btn-3d" onClick={() => setProfileOpen(true)}>Profilo</button>
          <MuteButton />
        </div>
      </header>

      <section className="sala-card" aria-label={`Statistiche di ${game.title}`} aria-live="polite" style={{ '--accent': game.accent }}>
        <div className="sala-card-head">
          <button type="button" className="sala-arrow" onClick={() => go(-1)} aria-label="Cabinato precedente">◀</button>
          <div className="sala-card-title">
            <PixelIcon name={game.icon} size={32} />
            <h2>{game.title}</h2>
          </div>
          <button type="button" className="sala-arrow" onClick={() => go(1)} aria-label="Cabinato successivo">▶</button>
        </div>
        <dl>
          {rows.map(([label, value]) => (
            <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
          ))}
        </dl>
        <div className="sala-trophies">
          <div className="sala-trophies-head">
            <span>Trofei</span>
            <span>{got}/{trophies.length}</span>
          </div>
          <div className="sala-cups">
            {trophies.map((t) => {
              const on = !!unlocked[t.id];
              return (
                <button
                  key={t.id}
                  type="button"
                  className={`sala-cup${shown?.id === t.id ? ' picked' : ''}`}
                  onClick={() => setPicked(t.id)}
                  aria-label={`${t.title}, ${TIERS[t.tier].label}, ${on ? 'sbloccato' : 'da sbloccare'}`}
                >
                  <PixelIcon name="trophy" size={22} colors={cupColors(t.tier, on)} />
                </button>
              );
            })}
          </div>
          {shown && (() => {
            const at = unlocked[shown.id];
            const [value, target] = progressOf(shown, stats[shown.game]);
            return (
              <div className="sala-trophy-info">
                <div className="sala-trophy-name" style={{ color: at ? TIERS[shown.tier].color : undefined }}>
                  {shown.title} <span>· {TIERS[shown.tier].label}</span>
                </div>
                <div>Obiettivo: {shown.goal}</div>
                {at
                  ? <div className="sala-trophy-when">Sbloccato il {formatUnlockedAt(at)}</div>
                  : (
                    <div className="sala-trophy-progress">
                      <span className="bar" aria-hidden="true"><span style={{ width: `${(value / target) * 100}%` }} /></span>
                      {value.toLocaleString('it-IT')}/{target.toLocaleString('it-IT')}
                    </div>
                  )}
              </div>
            );
          })()}
        </div>
        <div className="sala-card-foot">
          <span className="sala-dots" aria-hidden="true">
            {GAMES.map((g, i) => <span key={g.id} className={i === index ? 'on' : ''} />)}
          </span>
          <Link href={game.href} className="btn-3d" style={{ textDecoration: 'none', background: game.accent, color: '#120b2e' }}>Gioca ▶</Link>
        </div>
      </section>

      {profileOpen && <ProfilePanel initialCode={linkCode} onClose={closeProfile} />}

      <p className="sala-help">◀ ▶ per cambiare cabinato · trascina per girare · Esc per uscire</p>
    </main>
  );
}
