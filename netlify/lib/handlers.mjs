// The two endpoints' logic, kept apart from Netlify so it can be tested with a stand-in store.
import { parseWorkbook } from './parse-workbook.mjs';
import { clean } from './clean.mjs';
import { same, json } from './auth.mjs';

const MAX_BYTES = 10 * 1024 * 1024;
export const STORE_NAME = 'cdjr-tech-board';
export const STALE_MINUTES = 26 * 60; // /api/status reports ok:false once the data is older than this

// Which week the TVs show: last week's recap until Monday at 3:00 PM shop time, then the current week.
export const CUTOVER = { timeZone: 'America/Chicago', weekday: 1, hour: 15, minute: 0 };
const LOOK_BACK_WEEKS = 4; // with no upload for the week wanted, show the newest earlier week within this range

const addDays = (ymd, n) => { const [y, m, d] = ymd.split('-').map(Number); const t = new Date(Date.UTC(y, m - 1, d + n)); return t.toISOString().slice(0, 10); };
// Monday of the shop's current week, and the week the board should show at time `now`
export function weekPlan(now = new Date(), c = CUTOVER) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: c.timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23' })
    .formatToParts(now).map(x => [x.type, x.value]));
  const dow = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday);
  const today = `${p.year}-${p.month}-${p.day}`;
  const currentWeek = addDays(today, -((dow + 6) % 7));
  const beforeCutover = dow === c.weekday && (+p.hour * 60 + +p.minute) < (c.hour * 60 + c.minute);
  return { currentWeek, targetWeek: beforeCutover ? addDays(currentWeek, -7) : currentWeek, beforeCutover };
}

// POST /api/ingest
export async function ingest(req, store, envToken) {
    if (req.method !== 'POST') return json({ ok: false, error: 'Use POST.' }, 405);
  // Token model (fixed Dec 26, 2026 after repeated 401s): the LIVE token is
  // stored in Blobs under 'ingest-token' and read fresh on every request, so
  // changing it never needs a redeploy. The INGEST_TOKEN env var is the MASTER
  // token: a deployed function only sees the env value from its last deploy,
  // so the env var alone went stale whenever the token was edited in Netlify
  // settings — that desync was the 401 loop. The master is always accepted as
  // a fallback and can rotate the live token without a redeploy by sending it
  // as the Bearer token plus the header x-set-ingest-token: <new value>. On a
  // 401 the response reports sentLength/expectedLength (lengths only).
        const sent = ((req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '') || req.headers.get('x-ingest-token') || '').trim();
        const master = envToken ? String(envToken).trim() : '';
        let live = '';
        try {
          const t = await store.get('ingest-token'); if (t) live = String(t).trim(); } catch (_) {}
    const expected = live || master;
        if (!expected && !master) return json({ ok: false, error: 'INGEST_TOKEN is not set on the site.' }, 500);

        const setTo = (req.headers.get('x-set-ingest-token') || '').trim();
        if (setTo) {
          if (!master || !same(sent, master)) return json({ ok: false, error: 'Unauthorized.', sentLength: sent.length, expectedLength: master.length }, 401);
          await store.set('ingest-token', setTo);
          return json({ ok: true, tokenUpdated: true, tokenLength: setTo.length });
        }

        if (!same(sent, expected) && !(master && same(sent, master))) {
          return json({ ok: false, error: 'Unauthorized.', sentLength: sent.length, expectedLength: expected.length }, 401);
        }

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
    await store.setJSON(`week/${data.weekStart}`, data);   // one copy per week, so a new week's upload doesn't replace last week's recap
    await store.setJSON(`history/${receivedAt}`, data);
    const all = [...data.main, ...data.express].flatMap(t => [t, ...(t.with || [])]);
    const weekHours = Math.round(all.reduce((a, p) => a + p.d.reduce((x, y) => x + (y || 0), 0) + (p.adj || 0), 0) * 100) / 100;
    return json({ ok: true, receivedAt, weekStart: data.weekStart, sheet: data.sheet, rows: data.main.length + data.express.length, weekHours, warnings: data.warnings });
  } catch (e) {
    return json({ ok: false, error: e.message }, e.status || 422);
  }
}

// GET /api/board and GET /api/status. If BOARD_VIEW_KEY is set, both need ?key=<BOARD_VIEW_KEY>.
// /api/board returns the week the TVs should show, with view:"recap" (a finished earlier week) or "live" (this week).
// ?week=YYYY-MM-DD shows a given week instead (for checking).
export async function board(req, store, viewKey, now = new Date()) {
  const url = new URL(req.url);
  if (viewKey && !same(url.searchParams.get('key'), viewKey)) return json({ error: 'Unauthorized.' }, 401);
  const latest = await store.get('latest', { type: 'json' });
  if (url.pathname.endsWith('/status')) {
    if (!latest) return json({ ok: false, message: 'No upload yet.' }, 404);
    const ageMinutes = Math.round((Date.now() - new Date(latest.asOf || latest.receivedAt).getTime()) / 60000);
    const plan = weekPlan(now);
    return json({ ok: ageMinutes <= STALE_MINUTES, receivedAt: latest.receivedAt, asOf: latest.asOf, weekStart: latest.weekStart, ageMinutes, source: latest.source, warnings: latest.warnings,
      showing: plan.beforeCutover ? 'recap' : 'live', showingWeek: plan.targetWeek });
  }

  const plan = weekPlan(now);
  const asked = url.searchParams.get('week');
  const target = /^\d{4}-\d{2}-\d{2}$/.test(asked || '') ? asked : plan.targetWeek;
  let data = null;
  for (let k = 0; k <= LOOK_BACK_WEEKS && !data; k++) data = await store.get(`week/${addDays(target, -7 * k)}`, { type: 'json' });
  // Uploads saved before week copies existed are only under "latest"
  if (!data && latest && latest.weekStart <= target) data = latest;
  if (!data) return json({ error: 'No upload yet.' }, 404);

  const view = data.weekStart < plan.currentWeek ? 'recap' : 'live';
  return json({ ...data, view, currentWeek: plan.currentWeek, cutover: CUTOVER,
    waiting: !asked && view === 'recap' && !plan.beforeCutover });   // after the switch, but this week has no upload yet
}
