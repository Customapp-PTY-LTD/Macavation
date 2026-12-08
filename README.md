# Macavation portal

The factory system for Macavation's macadamia processing: nut-in-shell intake, kernel production,
oil and protein, shell, stock, dispatch, sales and the weekly/monthly Sales & Production reports.

- **Start here:** [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) explains what the portal is and how it fits
  together, with diagrams.
- **Before editing the portal:** [CLAUDE.md](CLAUDE.md) lists its sharp edges.
- **Releasing:** [docs/database/DEV_TO_PROD_CHECKLIST.md](docs/database/DEV_TO_PROD_CHECKLIST.md).
- **Database:** [docs/reference/database-schema.md](docs/reference/database-schema.md) (snapshot of production).

| Folder | What it is |
|---|---|
| `WebPortal/` | The app (jQuery, no build step). Amplify serves this folder as the site root |
| `migrations/` | Every database change, applied to dev first, then production |
| `supabase/` | Edge Functions, project refs (`projects.json`), CLI config |
| `scripts/` | Migration runners and the `npm run *:verify` checks |
| `Playwright Tests/` | Browser tests (need a running site) |
| `docs/` | Reference material; see `docs/README.md` |
| `BluePrint/` | Coding and database conventions |

Sites: production https://macavation.customapp.org, demo https://demo-macavation.customapp.org,
dev https://dev-macavation.customapp.co.za. Only production uses the production database.

Checks: `npm run test:fleet` (run it from a path without spaces).
