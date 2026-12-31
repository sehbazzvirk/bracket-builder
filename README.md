# Bracket Builder

Run a tournament between any items with your friends: a group stage, then playoffs, with live standings and forecasts. There are no logins. Whoever creates a tournament gets a private admin link, and everyone else uses the player link.

## What it does

- Imports a catalogue of items from Excel (.xlsx) or CSV. The file is read in the browser and never uploaded.
- 1 to 16 groups of 2 to 12 items. Each group can have its own size.
- Two group modes: **matchups** (round robin with points) or **ranking** (enter the final order).
- Tie-breakers in any order: head-to-head, most wins, strength of wins, starting order, coin flip. Players settle whatever is left.
- Playoffs with 2 to 64 places, custom first-round matches, byes and an optional third-place match.
- Forecasts from any point to the end, scored as results arrive. They can be public, revealed at the end, or private.
- Optional password, admin-only results, locking, and a history of who changed what.

## Put it online for free (Cloudflare)

1. In the Cloudflare dashboard open **Workers & Pages**, choose **Create**, then import this GitHub repository.
2. Keep the project name `bracket-builder` and the deploy command `npx wrangler deploy`. Leave the build command empty.
3. Deploy. The first deploy creates the D1 database, and the first visit creates its tables.

Every push to `main` deploys again. The data is not touched.

## Run it on your computer

Needs Node 22.13 or newer. There is nothing to install.

```
npm start    # http://localhost:8787, data in ./data/local.db
npm test
```

## Where things are

| Path | What it holds |
| --- | --- |
| `public/engine.js` | All tournament rules. Used by both the server and the browser. |
| `public/app.js` | Tournament page |
| `public/setup.js`, `public/sheet.js` | Setup form and Excel import |
| `public/render.js` | Draws groups and brackets |
| `src/worker.js` | API, access checks and link previews |
| `src/schema.js` | Database tables |

## Good to know

- Losing the admin link means losing admin access. It cannot be recovered, because only a hash of it is stored.
- Changing the setup after results exist clears results and forecasts, after a confirmation.
- Free plan limits at the time of writing: 100,000 requests and 100,000 database row writes a day, and 500 MB per database. An open bracket checks for updates every 8 seconds, and every 30 seconds when nothing is happening.
- Cloudflare's free plan keeps 7 days of point-in-time database recovery. For a longer backup run `npx wrangler d1 export bracket-builder --remote --output backup.sql`.
- Fonts: Bitter and Fira Sans, under the SIL Open Font License (see `licenses/`).
