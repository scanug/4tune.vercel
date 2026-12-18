import { GameError } from '../engine.js';
import { bearer } from './http.js';

const STATUS = { auth: 401, dup: 409, done: 409 };

export function createCostleDailyRoutes(getService) {
  return async function handle(req, url, body) {
    if (!url.pathname.startsWith('/prezzo/daily/')) return null;
    const service = getService();
    if (!service) return { status: 503, payload: { error: 'Costle Daily non è disponibile in questo momento' } };
    const token = bearer(req);
    const route = `${req.method} ${url.pathname}`;
    try {
      switch (route) {
        case 'GET /prezzo/daily/today':
          return { status: 200, payload: await service.today(token) };
        case 'POST /prezzo/daily/start':
          return { status: 200, payload: await service.start(token) };
        case 'POST /prezzo/daily/answer':
          return { status: 200, payload: await service.answer(token, body?.index, body?.price) };
        case 'GET /prezzo/daily/review':
          return { status: 200, payload: await service.review(token) };
        case 'GET /prezzo/daily/leaderboard':
          return { status: 200, payload: await service.leaderboard(url.searchParams.get('scope'), token) };
        case 'GET /prezzo/daily/stats':
          return { status: 200, payload: await service.stats(token) };
        default:
          return { status: 404, payload: { error: 'Non trovato' } };
      }
    } catch (err) {
      if (err instanceof GameError) {
        return { status: STATUS[err.code] || 400, payload: { error: err.message, code: err.code } };
      }
      console.error('[costle-daily]', err);
      return { status: 500, payload: { error: 'Errore del server' } };
    }
  };
}
