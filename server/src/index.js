// Server di gioco 4Tune: HTTP per Deezer, mazzi dell'Anno e di Costle,
// giochi quotidiani e health check; Socket.IO per le stanze (GTS sul namespace
// "/", Indovina l'Anno su "/anno", Costle su "/prezzo"). Le stanze
// vivono in memoria finché dura la partita (un redeploy le azzera); giochi
// quotidiani, profilo e catalogo di Completa la barra salvano su Postgres.
//
// Variabili d'ambiente:
//   PORT            porta di ascolto (Render e Railway la impostano da soli)
//   CLIENT_ORIGIN   origin ammessi, separati da virgola (es. https://4tune.vercel.app,http://localhost:3000)
//                   se assente accetta qualsiasi origin (comodo in sviluppo)
//   DATABASE_URL    Postgres per i giochi quotidiani, i profili e il catalogo di Completa la barra
//                   (Neon). Se assente, in sviluppo si usa un database in memoria.
//   ADMIN_TOKEN     codice per la gestione del catalogo di Completa la barra (assente = gestione spenta)
//   MUSIXMATCH_API_KEY  facoltativa: ricerca testi nella gestione di Completa la barra

import http from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';

import { RoomManager } from './rooms.js';
import { attachSockets } from './socket.js';
import { fetchPlaylist, getPresets, playlistSummary, searchPlaylists } from './deezer.js';
import { GameError } from './engine.js';
import { categorySummary, createAnnoGame, loadDeck } from './games/anno.js';
import { categorySummary as prezzoCategorySummary, createPrezzoGame, loadDeck as loadPrezzoDeck } from './games/prezzo.js';
import { connectDailyDb } from './daily/db.js';
import { createDailyService } from './daily/service.js';
import { createDailyRoutes } from './daily/http.js';
import { createCostleDailyService } from './daily/costle.js';
import { createCostleDailyRoutes } from './daily/costleHttp.js';
import { createAbissoService, loadAbissoPrompts } from './abisso/service.js';
import { createAbissoRoutes } from './abisso/http.js';
import { createProfileService } from './profile/service.js';
import { createProfileRoutes } from './profile/http.js';
import { BarraRoomManager, barraEvents } from './barra/rooms.js';
import { createCatalog } from './barra/catalog.js';
import { createProviders } from './barra/providers.js';
import { createMusixmatch } from './barra/musixmatch.js';
import { createBarraRoutes } from './barra/http.js';

const annoDeck = loadDeck(fileURLToPath(new URL('../data/anno/cards.json', import.meta.url)));
const prezzoDeck = loadPrezzoDeck(fileURLToPath(new URL('../data/prezzo/cards.json', import.meta.url)));
const abissoPrompts = loadAbissoPrompts(fileURLToPath(new URL('../data/abisso/prompts.json', import.meta.url)));
const barraSeed = JSON.parse(readFileSync(fileURLToPath(new URL('../data/barra/top500.json', import.meta.url)), 'utf8'));

const port = Number(process.env.PORT || 4000);
const allowedOrigins = (process.env.CLIENT_ORIGIN || '')
  .split(',').map((s) => s.trim()).filter(Boolean);

function corsOrigin(req) {
  const origin = req.headers.origin;
  if (allowedOrigins.length === 0) return '*';
  return origin && allowedOrigins.includes(origin) ? origin : allowedOrigins[0];
}

function sendJson(req, res, status, payload, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': corsOrigin(req),
    'Vary': 'Origin',
    ...extraHeaders,
  });
  res.end(JSON.stringify(payload));
}

const MAX_BODY = 16 * 1024;

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) { reject(new GameError('Richiesta troppo grande', 'body')); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(new GameError('JSON non valido', 'body')); }
    });
    req.on('error', reject);
  });
}

// Yeardle e Costle Daily partono appena il database risponde; se non risponde
// (Neon in avvio, rete) si riprova ogni 30 secondi e intanto le loro rotte danno 503.
// Il profilo condiviso e Abisso usano lo stesso database e la stessa identità.
let dailyService = null;
let costleDailyService = null;
let profileService = null;
let abissoService = null;
const dailyRoutes = createDailyRoutes(() => dailyService);
const costleDailyRoutes = createCostleDailyRoutes(() => costleDailyService);
const profileRoutes = createProfileRoutes(() => profileService);
const abissoRoutes = createAbissoRoutes(() => abissoService);

// Catalogo di Completa la barra: stesso database, disponibile quando risponde.
let barraCatalog = null;
const barraProviders = createProviders();
const barraRoutes = createBarraRoutes({
  getCatalog: () => barraCatalog,
  providers: barraProviders,
  musixmatch: createMusixmatch(),
});

async function startDaily() {
  try {
    const conn = await connectDailyDb();
    if (!conn) { console.warn('[daily] nessun database configurato: giochi quotidiani disattivati'); return; }
    const service = createDailyService({ db: conn.db, deck: annoDeck });
    await service.init();
    const costle = createCostleDailyService({ db: conn.db, deck: prezzoDeck, auth: service.auth });
    await costle.init();
    const abisso = createAbissoService({ db: conn.db, prompts: abissoPrompts, auth: service.auth });
    await abisso.init();
    const profiles = createProfileService({ db: conn.db, auth: service.auth });
    await profiles.init();
    const catalog = createCatalog({ db: conn.db });
    await catalog.init();
    await catalog.seed(barraSeed);
    dailyService = service;
    costleDailyService = costle;
    profileService = profiles;
    abissoService = abisso;
    barraCatalog = catalog;
    console.log(`[daily] pronto (${conn.kind})`);
  } catch (err) {
    console.error('[daily] database non raggiungibile, riprovo tra 30s:', err.message);
    setTimeout(startDaily, 30_000);
  }
}

async function handleHttp(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': corsOrigin(req),
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Max-Age': '86400',
      'Vary': 'Origin',
    });
    return res.end();
  }

  if (url.pathname.startsWith('/daily/') || url.pathname.startsWith('/prezzo/daily/') || url.pathname.startsWith('/profile/')) {
    try {
      const body = req.method === 'POST' ? await readJsonBody(req) : null;
      const routes = url.pathname.startsWith('/daily/')
        ? dailyRoutes
        : url.pathname.startsWith('/prezzo/daily/') ? costleDailyRoutes : profileRoutes;
      const { status, payload } = await routes(req, url, body);
      return sendJson(req, res, status, payload, { 'Cache-Control': 'no-store' });
    } catch (err) {
      return sendJson(req, res, 400, { error: err instanceof GameError ? err.message : 'Richiesta non valida' });
    }
  }

  if (url.pathname.startsWith('/barra/') || url.pathname.startsWith('/abisso/')) {
    try {
      const body = req.method === 'POST' ? await readJsonBody(req) : null;
      const routes = url.pathname.startsWith('/barra/') ? barraRoutes : abissoRoutes;
      const { status, payload } = await routes(req, url, body);
      return sendJson(req, res, status, payload, { 'Cache-Control': 'no-store' });
    } catch (err) {
      return sendJson(req, res, 400, { error: err instanceof GameError ? err.message : 'Richiesta non valida' });
    }
  }

  if (req.method !== 'GET') return sendJson(req, res, 405, { error: 'Metodo non consentito' });

  try {
    if (url.pathname === '/health') {
      return sendJson(req, res, 200, {
        ok: true,
        rooms: manager.rooms.size + annoManager.rooms.size + prezzoManager.rooms.size + barraManager.rooms.size,
        annoCards: annoDeck.length,
        prezzoCards: prezzoDeck.length,
        abissoPrompts: abissoPrompts.length,
        daily: !!dailyService,
        costleDaily: !!costleDailyService,
        abisso: !!abissoService,
        barra: !!barraCatalog,
        uptime: process.uptime(),
      });
    }
    if (url.pathname === '/anno/categories') {
      return sendJson(req, res, 200, { data: categorySummary(annoDeck) }, { 'Cache-Control': 'public, max-age=300' });
    }
    if (url.pathname === '/prezzo/categories') {
      return sendJson(req, res, 200, { data: prezzoCategorySummary(prezzoDeck) }, { 'Cache-Control': 'public, max-age=300' });
    }
    if (url.pathname === '/deezer/presets') {
      return sendJson(req, res, 200, { data: await getPresets() }, { 'Cache-Control': 'public, max-age=300' });
    }
    if (url.pathname === '/deezer/search') {
      const data = await searchPlaylists(url.searchParams.get('q'));
      return sendJson(req, res, 200, { data }, { 'Cache-Control': 'public, max-age=60' });
    }
    if (url.pathname === '/deezer/playlist') {
      const playlist = await fetchPlaylist(url.searchParams.get('id'));
      return sendJson(req, res, 200, playlistSummary(playlist), { 'Cache-Control': 'public, max-age=60' });
    }
    return sendJson(req, res, 404, { error: 'Non trovato' });
  } catch (err) {
    if (err instanceof GameError) return sendJson(req, res, 400, { error: err.message });
    console.error('[http]', err);
    return sendJson(req, res, 500, { error: 'Errore del server' });
  }
}

const manager = new RoomManager({
  onRoomRemoved: (room) => console.log(`[gts] chiusa ${room.code}`),
});
const annoManager = new RoomManager({
  game: createAnnoGame(annoDeck),
  onRoomRemoved: (room) => console.log(`[anno] chiusa ${room.code}`),
});
const prezzoManager = new RoomManager({
  game: createPrezzoGame(prezzoDeck),
  onRoomRemoved: (room) => console.log(`[prezzo] chiusa ${room.code}`),
});

const barraManager = new BarraRoomManager({
  getCatalog: () => barraCatalog,
  providers: barraProviders,
  onRoomRemoved: (room) => console.log(`[barra] chiusa ${room.code}`),
});

const server = http.createServer(handleHttp);
const io = new Server(server, {
  cors: {
    origin: allowedOrigins.length ? allowedOrigins : true,
    methods: ['GET', 'POST'],
  },
});
attachSockets(io, manager, {
  loadRoomInput: async (payload) => ({ playlist: await fetchPlaylist(payload.playlistId) }),
});
attachSockets(io.of('/anno'), annoManager);
attachSockets(io.of('/prezzo'), prezzoManager);
attachSockets(io.of('/barra'), barraManager, { extraEvents: barraEvents });

server.listen(port, () => {
  console.log(`4Tune server in ascolto su :${port}` + (allowedOrigins.length ? ` (origin: ${allowedOrigins.join(', ')})` : ' (origin: tutti)'));
  console.log(`[anno] mazzo: ${annoDeck.length} carte`);
  console.log(`[prezzo] mazzo: ${prezzoDeck.length} carte`);
  startDaily();
});

process.on('SIGTERM', () => {
  io.close();
  server.close(() => process.exit(0));
});
