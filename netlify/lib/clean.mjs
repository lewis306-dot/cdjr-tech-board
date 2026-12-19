// Applied to every upload before it is stored: checks the shape and keeps only what the board shows.
// Board JSON: { weekStart:"YYYY-MM-DD" (a Monday), asOf?, mtdLabel?, main:[row], express:[row] }
// row: { n:"FRANKIE", d:[Mon..Sat hours or null], adj?:number, mtd?:number, with?:[{ n:"Dylan", d:[...], adj?, mtd? }] }
// adj = week-only hours with no daily split (counts in the week total and rank, not in any day)
const DAYS = 6, MAX_ROWS = 60, MAX_HELPERS = 6;

const name = v => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 24);
const hrs = v => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Math.round(Number(v) * 100) / 100);
const person = p => {
  const out = { n: name(p?.n), d: Array.from({ length: DAYS }, (_, i) => hrs(p?.d?.[i])), mtd: hrs(p?.mtd) };
  const adj = hrs(p?.adj);
  if (adj) out.adj = adj;
  return out;
};

export function clean(feed) {
  const errs = [];
  if (!feed || typeof feed !== 'object') errs.push('Body is not a JSON object.');
  else {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(feed.weekStart || '');
    if (!m) errs.push('"weekStart" must be the Monday of the week, as YYYY-MM-DD.');
    else if (new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).getUTCDay() !== 1) errs.push(`"weekStart" ${feed.weekStart} is not a Monday.`);
    if (!Array.isArray(feed.main) || !feed.main.length) errs.push('"main" must be a non-empty array.');
    if (feed.express !== undefined && !Array.isArray(feed.express)) errs.push('"express" must be an array.');
  }
  if (errs.length) { const e = new Error(errs.join(' ')); e.status = 400; throw e; }

  const warnings = (Array.isArray(feed.warnings) ? feed.warnings : []).map(String).slice(0, 30);
  const rows = (list, label) => list.slice(0, MAX_ROWS).map((t, i) => {
    const row = person(t);
    if (!row.n) warnings.push(`${label} row ${i + 1} has no name and was left off.`);
    if (Array.isArray(t?.with) && t.with.length) row.with = t.with.slice(0, MAX_HELPERS).map(person).filter(h => h.n);
    return row;
  }).filter(r => r.n);

  return {
    schema: 1,
    source: feed.source || 'json',
    asOf: typeof feed.asOf === 'string' && !isNaN(Date.parse(feed.asOf)) ? feed.asOf : null,
    receivedAt: feed.receivedAt,
    sheet: feed.sheet ? String(feed.sheet).slice(0, 40) : undefined,
    weekStart: feed.weekStart,
    mtdLabel: feed.mtdLabel ? String(feed.mtdLabel).slice(0, 40) : null,
    main: rows(feed.main, 'Main'),
    express: rows(feed.express || [], 'Express'),
    warnings,
  };
}
