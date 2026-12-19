// Usage: node scripts/parse-local.mjs <workbook.xlsx> [out.json]
// Shows what the site would read from a workbook, without uploading it.
import { readFile, writeFile } from 'node:fs/promises';
import { parseWorkbook } from '../netlify/lib/parse-workbook.mjs';
import { clean } from '../netlify/lib/clean.mjs';

const [, , inFile, outFile] = process.argv;
const data = clean(await parseWorkbook(await readFile(inFile)));
if (outFile) await writeFile(outFile, JSON.stringify(data, null, 1));
const all = [...data.main, ...data.express].flatMap(t => [t, ...(t.with || [])]);
const total = f => Math.round(all.reduce((a, p) => a + f(p), 0) * 100) / 100;
console.log(JSON.stringify({
  weekStart: data.weekStart, sheet: data.sheet,
  main: data.main.map(t => t.n + (t.with ? ' + ' + t.with.map(h => h.n).join(' + ') : '')),
  express: data.express.map(t => t.n),
  weekHours: total(p => p.d.reduce((x, y) => x + (y || 0), 0) + (p.adj || 0)), mtd: total(p => p.mtd || 0),
  warnings: data.warnings,
}, null, 1));
