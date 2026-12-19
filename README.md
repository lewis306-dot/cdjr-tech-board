# CDJR Tech Board (Netlify)

TV scoreboard of technician flagged hours for Lewis CDJR service: the main shop (11 techs) ranked by week hours with a Monday–Saturday breakdown, the express crew (4 techs) with week and month to date, each tech's month to date against goal, and shop hours by day.

**Now:** Muse uploads the Lewis CDJR tech-hours workbook → the site saves it → TVs refresh themselves.
**Later:** a scheduled Tekion API sync posts the same JSON to the same endpoint, and the board doesn't change.

```
Muse ──POST xlsx/json──▶ /api/ingest ──▶ Netlify Blobs "cdjr-tech-board/latest"
                                                          │
TVs: /?key=… ◀── page checks /api/board every 5 min ◀─────┘
```

Same setup as `lfs-tech-board` and the sales board: its own repo, its own Netlify site, an upload token for Muse and a view key for the TVs.

## What's in here

| Path | What it does |
|---|---|
| `public/index.html` | The board. Loads `/api/board`, checks for new data every 5 minutes, and redraws when it changes. Goals, colour bands and closed days are in the `CONFIG` block at the top of the script. |
| `public/upload.html` | Browser upload page for Muse or a person: token, workbook or JSON, then the result. |
| `netlify/functions/ingest.mjs` | `POST /api/ingest`. Takes the workbook (raw bytes or multipart field `file`) or board JSON, then parses, checks and saves it. Keeps every upload under `history/`. |
| `netlify/functions/board.mjs` | `GET /api/board` returns the latest data. `GET /api/status` returns when the last upload came in, how old it is, and any parser warnings. |
| `netlify/lib/handlers.mjs` | The logic behind both endpoints, including which week the TVs show (recap until Monday 3 PM). |
| `netlify/lib/parse-workbook.mjs` | Reads the workbook's Dashboard or Daily entry sheet (whichever holds the latest week with hours): the week, the Main block with helper rows, and the Express detail block. Columns are found by header name. |
| `netlify/lib/clean.mjs` | Checks every upload and keeps only what the board shows. |
| `scripts/parse-local.mjs` | `npm run parse -- path/to/workbook.xlsx` shows what the site would read from a workbook, without uploading it. |

## Setup

### 1. Deploy to Netlify
This repo deploys to the Netlify project `cdjr-techboard` (team Lewis Automotive): Project configuration › Build & deploy › Link repository › GitHub › `lewis306-dot/cdjr-tech-board`, branch `main`. Pushes to `main` deploy automatically, and no build command is needed.

### 2. Netlify environment variables
Site configuration › Environment variables:

| Variable | Value |
|---|---|
| `INGEST_TOKEN` | A long random string. Muse sends it with every upload. |
| `BOARD_VIEW_KEY` | TV links need it, and the board and its data won't load without it. |

Redeploy after changing them.

### 3. Point the TVs at the board

```
https://cdjr-techboard.netlify.app/?key=BOARD_VIEW_KEY
```

## Who is on the board

- **Main shop:** every tech row between the main `Technician` header and the `EXPRESS` board-total row.
- **Helpers:** a row starting with `↳` (today `↳ DYLAN (helper)`) counts on the tech above it, so Frankie's row and rank include Dylan. The board shows "incl. Dylan" under Frankie.
- **Express crew:** the `EXPRESS DETAIL` block (Vinny, Robin, Mason, Trey). The `EXPRESS (board total)` row is never read, so express hours aren't counted twice.
- **Left off:** the `9999` unassigned code and Mikey (`EXCLUDE` in `netlify/lib/parse-workbook.mjs`). They aren't on the board and aren't in any total, so the board's shop totals are the sum of the techs shown, not the hour board's TOTALS row.

## What Muse sends

**From a browser:** open `https://cdjr-techboard.netlify.app/upload.html`, enter the upload token, choose the workbook (or paste JSON) and click Upload. The page shows the week, the sheet it read, the number of techs, the week's hours and any warnings.

**Straight to the endpoint:** use either option below. Both need the same token.

**A. The workbook (same file as today)**

```bash
curl -X POST "https://cdjr-techboard.netlify.app/api/ingest" \
  -H "Authorization: Bearer $INGEST_TOKEN" \
  -H "Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" \
  --data-binary @lewis-cdjr-tech-hours-dashboard.xlsx
```

The workbook needs a sheet whose name starts with `Dashboard` (week from a title line such as `Week of Mon Dec 7 – Sat Dec 12, 2026`) or `Daily entry` (week from the date beside `Week of (Mon):`). If it has both, the site uses the one with the latest week that has hours in it. In that sheet:
- The Main block: a header row starting with `Technician`, tech rows, helper rows starting with `↳`, ending at the `EXPRESS` or `TOTALS` row. Anything in brackets is dropped from names (`FRANKIE (incl. Dylan)` shows as FRANKIE).
- The Express block: an `EXPRESS DETAIL` title row, a `Technician` header row, the express techs, ending at its `TOTAL` row.
- Columns by header name, so they can move: `Mon` … `Sat`, `Wk-only adj.` (hours with no daily split; counts in the week, not in a day) and `MTD HOURS` (the `MTD prior` input column is ignored).

**B. JSON (more reliable if Muse can build it):** `Content-Type: application/json` with this shape:

```json
{
  "weekStart": "2026-12-14",
  "asOf": "2026-12-17T18:02:00-06:00",
  "main": [
    { "n": "FRANKIE", "d": [7.5, null, null, 21.3, 5, null], "mtd": 238.8,
      "with": [ { "n": "Dylan", "d": [null, null, null, null, 1.6, null] } ] },
    { "n": "TINO", "d": [20.4, 0.6, 1.1, 7, 13.8, null], "mtd": 176.7 }
  ],
  "express": [
    { "n": "VINNY", "d": [10.1, 3.2, null, 1.6, 3.5, 1.5], "mtd": 116.3 }
  ]
}
```

- `weekStart` is the Monday of the week. `d` is Monday–Saturday flagged hours (`null` = blank).
- `with` lists helpers whose hours count on that tech's row and rank.
- `adj` (optional, on any row) is week-only hours with no daily split.
- `mtd` is month-to-date flagged hours. `asOf` is optional; without it the upload time is used.
- Leave 9999 and Mikey out of the JSON.

**What comes back:** `200 {"ok":true,"weekStart":"2026-12-07","sheet":"Dashboard Dec 7-12","rows":15,"weekHours":334.55,"warnings":[…]}`. On failure: `401` bad token, `415` not an xlsx, `400`/`422` with the reason.

## Recap vs current week

The board switches weeks every **Monday at 3:00 PM Central** (`CUTOVER` in `netlify/lib/handlers.mjs`):

- **Before Monday 3:00 PM** it shows **last week's recap**: a yellow "Last week's recap" tag, "Tino finished last week on top with 42.9 hours", final week totals and month to date as of the week's end.
- **From Monday 3:00 PM** it shows the **current week** as it builds, through Saturday and Sunday.
- Every upload is also saved under `week/<Monday>`, so a Monday-morning upload of the new week doesn't replace the recap early.
- If 3:00 PM Monday arrives and the new week has no upload yet, the recap stays up and the footer says it's waiting for this week's first upload.
- The TVs check every 5 minutes, so the switch shows by 3:05 PM.
- `GET /api/board?key=…&week=2026-12-07` shows a given week, for checking. `/api/status` also reports which view and week the TVs are showing.

## Goals and colours

Set in the `CONFIG` block at the top of `public/index.html`:

- **Month-to-date goals:** 168 per main-shop tech, 252 for Frankie, 126 per express tech. The shop goal is the sum of the goals of the techs on the board (2,436 today).
- **Bar colours:** green = at or over goal, yellow = 90–99% of goal, red = under 90% (`near: 0.90`).
- **Daily cells:** brighter green = more hours that day. The top three ranks are highlighted green.
- **Closed days** (Christmas Eve, Christmas, New Year's Day) read "Closed" when they have no hours. Add a date to `closed` for any other holiday.

## Is it current?

- **On the TV:** the footer says `Updated Fri 3:10 PM · hours through Thu 12/17` with a green dot. It turns yellow (`Data delayed`) once the data is 26 hours old and red after 50 hours.
- **Monitoring:** `GET /api/status?key=<BOARD_VIEW_KEY>` returns `ok:false` when the data is more than 26 hours old.

## Phase 2: Tekion API

Add `netlify/functions/tekion-sync.mjs` as a scheduled function (`export const config = { schedule: "*/30 * * * *" }`). It pulls Tech Performance (Flagged Hours by Flag Date), credits Dylan to Frankie, leaves out 9999 and Mikey, builds the JSON above, and saves it with the same `clean()` + `setJSON('latest')` calls. The board and TV links stay the same, and Muse is switched off.
