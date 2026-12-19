// The two endpoints' logic, kept apart from Netlify so it can be tested with a stand-in store.
import { parseWorkbook } from './parse-workbook.mjs';
import { clean } from './clean.mjs';
import { same, json } from './auth.mjs';

const MAX_BYTES = 10 * 1024 * 1024;
export const STORE_NAME = 'cdjr-tech-board';
export const STALE_MINUTES = 26 * 60; // /api/status reports ok:false once the data is older than this

// POST /api/ingest
export async function ingest(req, store, token) {
  if (req.method !== 'POST') return json({ ok: false, error: 'Use POST.' }, 405);
  const sent = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '') || req.headers.get('x-ingest-token');
  if (!token) return json({ ok: false, error: 'INGEST_TOKEN is not set on the site.' }, 500);
  if (!same(sent, token)) return json({ ok: false, error: 'Unauthorized.' }, 401);

  const receivedAt = new Date().toISOString();
  const type = (req.headers.get('content-type') || '').toLowerCase();
  try {
    let feed;
    if (type.includes('application/json')) {
      const body = await req.text();
      if (body.length > MAX_BYTES) return json({ ok: false, error: 'Body too large.' }, 413);
      feed = { ...JSON.parse(body), receivedAt, source: 'json' };
    } else {
      let buf;
      if (type.includes('multipart/form-data')) {
        const form = await req.formData();
        const file = form.get('file') || [...form.values()].find(v => typeof v === 'object');
        if (!file) return json({ ok: false, error: 'No file in the form (use field name "file").' }, 400);
        buf = Buffer.from(await file.arrayBuffer());
      } else {
        buf = Buffer.from(await req.arrayBuffer());
      }
      if (!buf.length) return json({ ok: false, error: 'Empty body.' }, 400);
      if (buf.length > MAX_BYTES) return json({ ok: false, error: 'File too large.' }, 413);
      if (buf[0] !== 0x50 || buf[1] !== 0x4b) return json({ ok: false, error: 'Not an .xlsx file. Send the workbook or JSON.' }, 415);
      feed = await parseWorkbook(buf, { receivedAt });
    }
    const data = clean(feed);
    await store.setJSON('latest', data);
    await store.setJSON(`history/${receivedAt}`, data);
    const all = [...data.main, ...data.express].flatMap(t => [t, ...(t.with || [])]);
    const weekHours = Math.round(all.reduce((a, p) => a + p.d.reduce((x, y) => x + (y || 0), 0) + (p.adj || 0), 0) * 100) / 100;
    return json({ ok: true, receivedAt, weekStart: data.weekStart, sheet: data.sheet, rows: data.main.length + data.express.length, weekHours, warnings: data.warnings });
  } catch (e) {
    return json({ ok: false, error: e.message }, e.status || 422);
  }
}

// GET /api/board and GET /api/status. If BOARD_VIEW_KEY is set, both need ?key=<BOARD_VIEW_KEY>.
export async function board(req, store, viewKey) {
  const url = new URL(req.url);
  if (viewKey && !same(url.searchParams.get('key'), viewKey)) return json({ error: 'Unauthorized.' }, 401);
  const latest = await store.get('latest', { type: 'json' });
  if (url.pathname.endsWith('/status')) {
    if (!latest) return json({ ok: false, message: 'No upload yet.' }, 404);
    const ageMinutes = Math.round((Date.now() - new Date(latest.asOf || latest.receivedAt).getTime()) / 60000);
    return json({ ok: ageMinutes <= STALE_MINUTES, receivedAt: latest.receivedAt, asOf: latest.asOf, weekStart: latest.weekStart, ageMinutes, source: latest.source, warnings: latest.warnings });
  }
  if (!latest) return json({ error: 'No upload yet.' }, 404);
  return json(latest);
}
