// Turns the Lewis CDJR tech-hours dashboard workbook into the board's JSON.
// Used by the ingest function on Netlify and by scripts/parse-local.mjs for testing.
//
// It reads either sheet the workbook has, and uses the one holding the latest week with hours in it:
//  - "Dashboard …"   — the week from the title line "Week of Mon Dec 7 – Sat Dec 12, 2026"
//  - "Daily entry …" — the week from the date cell beside "Week of (Mon):"
// In each sheet:
//  - the MAIN SHOP block: the first "Technician" header row, down to the EXPRESS board-total row or TOTALS.
//    A row starting with "↳" (such as "↳ DYLAN (helper)") is a helper: its hours count on the row above it.
//  - the EXPRESS DETAIL block: the "Technician" header after the "EXPRESS DETAIL" title, down to its TOTAL row.
//  - columns by header name, so they can move: Mon … Sat, "Wk-only adj." and "MTD HOURS" (never "MTD prior").
// Names drop anything in brackets ("FRANKIE (incl. Dylan)" shows as FRANKIE).
// Rows named in EXCLUDE (the 9999 unassigned code, Mikey) are left off the board and out of every total.
import ExcelJS from 'exceljs';
import JSZip from 'jszip';

export const EXCLUDE = ['9999', 'MIKEY'];

// Charts and pictures aren't needed, and ExcelJS crashes on chart-only drawings, so drawings and charts
// are taken out of the file (and unhooked from the sheets) before loading.
async function withoutDrawings(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  for (const name of Object.keys(zip.files)) {
    if (/^xl\/(drawings|charts)\//.test(name)) {
      zip.remove(name);
    } else if (/^xl\/worksheets\/_rels\/[^/]+\.rels$/.test(name)) {
      const xml = await zip.file(name).async('string');
      zip.file(name, xml.replace(/<Relationship\b[^>]*\/relationships\/drawing"[^>]*\/>/g, ''));
    } else if (/^xl\/worksheets\/[^/]+\.xml$/.test(name)) {
      const xml = await zip.file(name).async('string');
      zip.file(name, xml.replace(/<drawing\b[^>]*\/>/g, ''));
    }
  }
  return zip.generateAsync({ type: 'nodebuffer' });
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

// ExcelJS cell values can be rich text, formulas, hyperlinks or dates; flatten to plain values.
function plain(v) {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v;
  if (typeof v === 'object') {
    if ('result' in v) return plain(v.result);
    if (Array.isArray(v.richText)) return v.richText.map(t => t.text).join('');
    if ('text' in v) return v.text;
    if ('error' in v) return null;
  }
  return v;
}
function rowsOf(ws) {
  const out = [];
  ws.eachRow({ includeEmpty: true }, (row, n) => {
    const vals = [];
    for (let c = 1; c <= ws.columnCount; c++) vals.push(plain(row.getCell(c).value));
    out[n - 1] = vals;
  });
  for (let i = 0; i < out.length; i++) if (!out[i]) out[i] = [];
  return out;
}
const num = v => (v === null || v === undefined || v === '' || v instanceof Date || isNaN(Number(v)) ? null : Number(v));
const text = v => (v === null || v === undefined ? '' : String(v));
const low = v => text(v).replace(/\s+/g, ' ').trim().toLowerCase();
const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const boardName = a => a.replace(/^[\s↳>\-–—]+/, '').replace(/\([^)]*\)/g, '').replace(/\s+/g, ' ').trim();
const excluded = n => EXCLUDE.includes(n.toUpperCase());

function readSheet(ws) {
  const warnings = [];
  const R = rowsOf(ws);
  const A = R.map(r => text(r[0]));

  // Week start: the "Week of Mon Dec 7 … 2026" title, or else a date cell near the top (the entry sheet's "Week of (Mon):")
  let weekStart = null;
  const title = R.slice(0, 6).map(r => r.map(v => (v instanceof Date ? '' : text(v))).join(' ')).join(' ');
  const wm = title.match(/week of\s+(?:mon\w*\.?\s+)?([a-z]{3})[a-z]*\.?\s+(\d{1,2})\b[\s\S]*?\b(20\d{2})\b/i);
  const mo = wm ? MONTHS.indexOf(wm[1].toLowerCase()) + 1 : 0;
  if (mo) weekStart = `${wm[3]}-${pad(mo)}-${pad(+wm[2])}`;
  else {
    const d = R.slice(0, 10).flat().find(v => v instanceof Date);
    if (d) weekStart = ymd(d);
  }
  if (!weekStart) throw new Error(`"${ws.name}": could not read the week (expected "Week of Mon Dec 7 … 2026" or a Monday date near the top).`);

  const headerRows = A.map((a, i) => (/^\s*technician/i.test(a) ? i : -1)).filter(i => i >= 0);
  const mainHead = headerRows[0];
  if (mainHead === undefined) throw new Error(`"${ws.name}": could not find the "Technician" header row.`);
  const xpTitle = A.findIndex((a, i) => i > mainHead && /^\s*express detail/i.test(a));
  const xpHead = xpTitle < 0 ? undefined : headerRows.find(i => i > xpTitle);

  const columns = h => {
    const H = R[h].map(low);
    return {
      day: DAY_KEYS.map(d => H.findIndex(x => x.startsWith(d))),
      adj: H.findIndex(x => x.startsWith('wk-only') || x.includes('adj')),
      mtd: (() => { const i = H.findIndex(x => x.startsWith('mtd') && x.includes('hours')); return i >= 0 ? i : H.findIndex(x => x.startsWith('mtd') && !x.includes('prior')); })(),
    };
  };
  const read = (r, C) => {
    const out = { d: C.day.map(c => (c >= 0 ? num(r[c]) : null)), mtd: C.mtd >= 0 ? num(r[C.mtd]) : null };
    const adj = C.adj >= 0 ? num(r[C.adj]) : null;
    if (adj) out.adj = adj;
    return out;
  };

  // Main ends at the EXPRESS board-total row, TOTALS, or the EXPRESS DETAIL title; Express at its TOTAL row.
  function block(from, stop, C, label) {
    const out = [];
    for (let i = from; i < R.length; i++) {
      const raw = A[i], a = raw.trim();
      if (stop.test(a)) break;
      if (!a || /^(check|less|reconciled|how to|notes?\b|\*)/i.test(a)) continue;
      const n = boardName(a);
      if (!n) continue;
      if (excluded(n)) continue;
      const v = read(R[i], C);
      if (/^\s*↳/.test(raw)) {
        const lead = out[out.length - 1];
        if (!lead) { warnings.push(`${label}: helper "${n}" has no tech above it and was left off.`); continue; }
        (lead.with ||= []).push({ n: n.charAt(0) + n.slice(1).toLowerCase(), ...v });
      } else {
        out.push({ n: n.toUpperCase(), ...v });
      }
    }
    return out;
  }

  const mainC = columns(mainHead);
  if (mainC.day.some(c => c < 0)) throw new Error(`"${ws.name}": the Main header row is missing one of the Mon–Sat columns.`);
  const main = block(mainHead + 1, /^(express\b|totals\b)/i, mainC, 'Main');
  let express = [];
  if (xpHead !== undefined) express = block(xpHead + 1, /total|^less\b|^reconciled/i, columns(xpHead), 'Express');
  else warnings.push('No EXPRESS DETAIL block found.');
  if (mainC.mtd < 0) warnings.push('No MTD HOURS column found, so month to date will be blank.');

  const hours = [...main, ...express].flatMap(t => [t, ...(t.with || [])]).reduce((a, p) => a + p.d.reduce((x, y) => x + (y || 0), 0), 0);
  return { weekStart, main, express, warnings, hours };
}

export async function parseWorkbook(buffer, { receivedAt = new Date().toISOString() } = {}) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await withoutDrawings(buffer));
  const sheets = wb.worksheets.filter(w => /^\s*(dashboard|daily entry)/i.test(w.name));
  if (!sheets.length) throw new Error('Could not find a "Dashboard" or "Daily entry" sheet.');

  const read = [], errors = [];
  for (const ws of sheets) {
    try { read.push({ name: ws.name, ...readSheet(ws) }); } catch (e) { errors.push(e.message); }
  }
  // Latest week that has hours in it; with none, the first sheet that read cleanly
  const withHours = read.filter(s => s.main.length && s.hours > 0).sort((a, b) => b.weekStart.localeCompare(a.weekStart));
  const pick = withHours[0] || read.find(s => s.main.length);
  if (!pick) throw new Error(errors.join(' ') || 'No technicians found in the Main block.');

  return { weekStart: pick.weekStart, mtdLabel: null, main: pick.main, express: pick.express, source: 'workbook', sheet: pick.name, receivedAt, asOf: null, warnings: pick.warnings };
}
