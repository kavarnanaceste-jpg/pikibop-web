// Hlasování pod články. Ukládají se jen součty hlasů a na jeden den otisk připojení proti hromadnému klikání.
/* Tabulky databáze D1 (propojení se jmenuje DB):
CREATE TABLE IF NOT EXISTS hlasy (clanek TEXT NOT NULL, volba TEXT NOT NULL, pocet INTEGER NOT NULL, PRIMARY KEY (clanek, volba));
CREATE TABLE IF NOT EXISTS otisky (otisk TEXT PRIMARY KEY, den TEXT NOT NULL, pocet INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sul (den TEXT PRIMARY KEY, hodnota TEXT NOT NULL);
*/
const ANKETY = {
  'ohnostroj-u-koni-chvaletice': ['staci', 'dal'],
  'petarda-prorazila-diru-do-domu': ['zaplatit', 'nehoda'],
  'chcete-vetsi-prsa': ['do-deseti', 'vic'],
};
const STROP = 20; // hlasů z jednoho připojení k jednomu článku za den (mobilní sítě sdílejí adresu)

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });

async function soucty(db, clanek) {
  const { results } = await db.prepare('SELECT volba, pocet FROM hlasy WHERE clanek = ?').bind(clanek).all();
  const out = Object.fromEntries(ANKETY[clanek].map((v) => [v, 0]));
  for (const r of results) if (r.volba in out) out[r.volba] = r.pocet;
  return out;
}

async function otisk(db, ip, clanek, den) {
  // Sůl je každý den nová a stará se maže, takže otisk nejde spojit s dalším dnem ani zpětně dopočítat.
  await db.batch([
    db.prepare('DELETE FROM sul WHERE den <> ?').bind(den),
    db.prepare('DELETE FROM otisky WHERE den <> ?').bind(den),
    db.prepare('INSERT OR IGNORE INTO sul (den, hodnota) VALUES (?, ?)').bind(den, crypto.randomUUID()),
  ]);
  const { hodnota } = await db.prepare('SELECT hodnota FROM sul WHERE den = ?').bind(den).first();
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${hodnota}|${clanek}|${ip}`));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function hlasovani(request, env, url) {
  if (request.method === 'GET') {
    const clanek = url.searchParams.get('clanek');
    if (!Object.hasOwn(ANKETY, clanek)) return json({ chyba: 'neznamy-clanek' }, 404);
    return json({ hlasy: await soucty(env.DB, clanek) });
  }
  if (request.method !== 'POST') return json({ chyba: 'metoda' }, 405);
  if (request.headers.get('origin') !== url.origin) return json({ chyba: 'puvod' }, 403);
  const text = await request.text();
  let data = null;
  try { data = text.length <= 300 ? JSON.parse(text) : null; } catch {}
  const clanek = String(data?.clanek), volba = String(data?.volba);
  if (!Object.hasOwn(ANKETY, clanek) || !ANKETY[clanek].includes(volba)) return json({ chyba: 'neplatny-hlas' }, 400);

  const den = new Date().toISOString().slice(0, 10);
  const o = await otisk(env.DB, request.headers.get('cf-connecting-ip') || '', clanek, den);
  const { pocet } = await env.DB.prepare(
    'INSERT INTO otisky (otisk, den, pocet) VALUES (?, ?, 1) ON CONFLICT (otisk) DO UPDATE SET pocet = pocet + 1 RETURNING pocet'
  ).bind(o, den).first();
  if (pocet > STROP) return json({ chyba: 'moc-hlasu' }, 429);
  await env.DB.prepare(
    'INSERT INTO hlasy (clanek, volba, pocet) VALUES (?, ?, 1) ON CONFLICT (clanek, volba) DO UPDATE SET pocet = pocet + 1'
  ).bind(clanek, volba).run();
  return json({ hlasy: await soucty(env.DB, clanek) });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== '/api/hlasy') return env.ASSETS.fetch(request);
    try { return await hlasovani(request, env, url); }
    catch (e) { console.error(e); return json({ chyba: 'server' }, 500); }
  },
};
