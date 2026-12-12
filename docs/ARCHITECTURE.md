# Macavation: architecture

What the portal is, how it is put together, and where to look when something breaks. Read this first, then
the root `CLAUDE.md` (sharp edges in the portal code) and `docs/database/DEV_TO_PROD_CHECKLIST.md` (how a
release goes out).

Checked against the code on `dev` and the live production database on 2026-12-08. The diagrams are Mermaid:
GitHub draws them, and they read fine as text.

## 1. What the portal is

Macavation processes macadamias. The portal (**macavation.customapp.org**) is the factory's system of
record for the whole chain:

- **Nut in shell (NIS) intake:** procurement calendar of grower deliveries, receiving, lab samples, NIS
  storage areas and bag locations.
- **Kernel production:** each delivery becomes a kernel batch that moves through cracking, washing,
  sorting & sizing, packing, job card and QA, then into stock and out on dispatch orders.
- **Oil and protein:** kernel by-products (crude/food-grade kernel, dusts) are pressed into oil and
  protein; oil stock lots, oil dispatch, oil raw-material receipts.
- **Shell:** shell waste tracked as a sellable stock product.
- **Sales and reporting:** kernel and oil sales lines, the export register, daily production figures,
  and weekly/monthly Sales & Production reports that are published as PDFs and sent on WhatsApp.
- **Around that:** dashboards, "My Day" task lists, alerts, internal chat, CRM/contacts, documents,
  costs and margins, and an AI portal assistant.

In December 2026 the client's previous system, **MacView**, was imported into the portal, and the Home
dashboard, Production steps and menu were changed to match MacView exactly (section 6).

Who signs in (live production, December 2026): 19 users. 9 `super_user`, 1 `admin`, 2 Shareholders, and
one each of Procurement Lead, Sales Exec, Factory Manager, Quality Assurance, Palladium Manager and
Production Manager.

## 2. The whole system in one picture

```mermaid
flowchart LR
    subgraph Browser["Staff browser"]
        W["WebPortal (jQuery SPA)<br/>no build step"]
    end

    subgraph Amplify["AWS Amplify d18pzj0vk19ewp (appRoot: WebPortal)"]
        PROD["prod -> macavation.customapp.org<br/>(+ .co.za)"]
        DEMO["demo -> demo-macavation.customapp.org"]
        DEV["dev -> dev-macavation.customapp.co.za<br/>(+ .org)"]
    end

    subgraph SupaP["Supabase PRODUCTION sofanhfpxifgdtooefzq"]
        PDB[("Postgres<br/>public + audit schemas")]
        PEF["Edge Functions<br/>auth-google, WhatsApp, reports,<br/>portal-assistant, ..."]
        PCRON["pg_cron (13 jobs)"]
    end

    subgraph SupaD["Supabase DEV nmdmddugxclpqrwylyfa"]
        DDB[("Postgres")]
    end

    CR["Control Room meta-proxy<br/>(CustomApp WhatsApp gateway)"]
    AN["Anthropic API"]
    RS["Resend (email)"]
    S3["AWS API Gateway /fileupload<br/>(S3 uploads)"]

    G["GitHub Customapp-PTY-LTD/Macavation<br/>branches dev / demo / prod"] -- "push builds" --> Amplify
    Amplify --> W
    W -- "PostgREST RPC + anon key<br/>(prod hosts only)" --> PDB
    W -. "every other host:<br/>dev, demo, localhost" .-> DDB
    W --> PEF
    W --> S3
    PCRON --> PEF
    PEF --> CR
    PEF --> AN
    PEF --> RS
```

What the picture makes clear:

- **There is no app server of ours.** The browser runs the app and calls Supabase directly. Server-side
  logic lives in Postgres functions and Supabase Edge Functions (`supabase/functions/`).
- **The AWS Lambda proxy was retired on 2026-07-07** (`docs/database/DIRECT_SUPABASE_ONLY.md`). Its old
  source is kept at `WebPortal/index_supabase.js` for reference only, and the `lambdaProxyUrl` values in
  `supabase/projects.json`, `WebPortal/js/macavation-supabase.js` and `appRouteConfig.json` are dormant.
  Nothing calls them.
- **Only the production hosts reach the production database.** `WebPortal/js/macavation-supabase.js` and
  `appRouter.getEnvironment()` send only `macavation.customapp.org` / `macavation.customapp.co.za` to
  production. **dev, demo and localhost all use the dev database**, so testing on dev or demo is safe.
  `npm run routing:verify` enforces this, and the config refuses the old blocked project refs.
- **Amplify serves the whole `WebPortal/` folder.** There is no `amplify.yml` in the repo; build settings
  live in the Amplify console. Anything you put in `WebPortal/` is public, including
  `index_supabase.js` (it holds no secrets; it reads them from environment variables).
- **One thing still uses AWS:** file uploads go to an API Gateway endpoint (`uploadFile` in
  `WebPortal/js/common.js`, S3 behind it).

## 3. Sign-in and what happens on a request

```mermaid
sequenceDiagram
    autonumber
    participant U as Browser
    participant DB as Supabase PostgREST + Postgres
    participant EF as Edge Function auth-google

    alt email + password
        U->>DB: rpc auth_login_email(email, password) with anon key
        DB-->>U: token + user (bcrypt checked in the database)
    else Google
        U->>EF: id_token
        EF->>DB: look up public.users
        EF-->>U: token + user
    end
    Note over U: token is stored as a client-side session marker only

    U->>DB: POST /rest/v1/rpc/get_kernel_batches<br/>Authorization: anon key, X-User-Id: user id
    DB->>DB: function runs (SECURITY DEFINER)<br/>triggers stamp created_by/updated_by and audit.audit_log from X-User-Id
    DB-->>U: JSON
```

- **Sign-in does not use Supabase Auth.** Users live in `public.users`; `auth_login_email` checks the
  bcrypt hash in the database, and Google sign-in goes through the `auth-google` Edge Function.
- **Every data call uses the public anon key.** `dataFunctions.callSupabaseRpc` in
  `WebPortal/js/data-functions.js` calls `/rest/v1/rpc/<function>` with the anon key and an `X-User-Id`
  header. The session token is not checked by the server.
- **So the server does not know who is calling.** As of 2026-12-08, 668 of the 839 public functions can
  be executed by the `anon` role, and only 10 of them read `role_permissions`. `X-User-Id` is set by the
  browser and can be spoofed. Tables themselves are closed (anon has no table privileges; everything goes
  through functions). See `docs/RBAC_GUIDE.md` and section 3a.
- **The gatekeeper (being rolled out, December 2026).** `public.mac_check_request()` is a PostgREST
  pre-request function that runs before every anon-key request. It checks the `x-mac-session` header
  (the login token, matched against `assistant_sessions`), then the user's `role_permissions`
  (`function:<name>:EXECUTE`), like the old Lambda did. Functions any signed-in user may call, and the
  three login-page functions, are listed in `gatekeeper_open_functions`. A verified session also becomes
  the audit actor (`app.user_id`), so the trail no longer trusts `X-User-Id`. The mode is set in
  `gatekeeper_settings`:
  - `log` writes `MAC_GATEKEEPER would_refuse ...` to the Postgres log;
  - `enforce` refuses with 401 or 403;
  - `off` does nothing.

  Status 2026-12-08: dev = `log`; production = not installed. Undo in seconds:
  `ALTER ROLE authenticator RESET pgrst.db_pre_request; NOTIFY pgrst, 'reload config';`.
  Migrations `20261208150000_db_gatekeeper.sql` and `20261208160000_gatekeeper_unassigned_functions.sql`.
  **A new function needs `role_permissions` rows (or a `gatekeeper_open_functions` row), or it will be
  refused once enforced.**

### 3a. Permissions: three layers, one of them enforced on the server

| Layer | Tables | What it controls | Enforced where |
|---|---|---|---|
| Menu / modules | `features`, `role_features` | which modules a role sees | browser (`menu-filter.js`, `role-menu-config.js`) |
| Buttons / actions | `actions`, `role_actions` | which buttons show; default deny, `super_user` and `admin` always allowed | browser (`action-access.js`) |
| Functions | `role_permissions` (~3,750 rows) | was the Lambda's EXECUTE check | only inside the ~10 functions that read it |

Hiding a button does not stop the operation: the function behind it is still callable. A real fix is
per-user server-side authorization (for example Supabase Auth JWTs); see `docs/database/DIRECT_SUPABASE_ONLY.md`.

## 4. The front end

```mermaid
flowchart TB
    subgraph Shell["WebPortal/index.html (one page)"]
        R["js/appRouter.js<br/>loads modules listed in js/appRouteConfig.json (90 routes)"]
        DF["js/data-functions.js<br/>every RPC call"]
        AA["js/action-access.js, menu-filter.js<br/>role-based UI hiding"]
    end
    subgraph Modules["WebPortal/modules/ - one folder per feature (html + js + css)"]
        M1["dashboard (dashboard_unified.html), my-day,<br/>management-dashboard"]
        M2["grower-intake, supplier-intake, nis-storage,<br/>kernel-production, kernel-dispatch, silo-allocation"]
        M3["oil-production, oil-raw-materials, oil-dispatch,<br/>stock-management, shell"]
        M4["sales-hub, sales-data, sales-reports, report-targets,<br/>budgets, costs-margins, procurement-plan"]
        M5["crm, crm-whatsapp, messaging-compose, assistant, mascot,<br/>users, roles, role-permissions, role-features, admin"]
    end
    R --> Modules
    Modules --> DF
    Modules --> AA
```

- **Plain JavaScript and jQuery, no build step.** What is in `WebPortal/` is what the browser gets.
- **No screen is deep-linkable.** The router never reads the URL; every nav link is `href="#"`.
- **The Home dashboard is a copy of MacView's** (since 2026-12-07). `modules/dashboard/js/dashboard.js`
  draws it into `dashboard_unified.html` from one read, `get_macview_dashboard_data`. The only piece of
  the old dashboard kept is the raw material runway forecast (`runway_forecast.js`, Procurement tab).
  The figures are meant to match MacView exactly; change the function, not the screen, if they drift.
- **`data-action-perm` is swept once, over static markup only** (see root `CLAUDE.md`): for rows drawn
  later, call `hasAction()` at render time.
- **Design system:** colours only from `WebPortal/css/design-tokens.css`; `npm run ui:verify` enforces
  it (`docs/design/DESIGN_SYSTEM.md`).
- **No offline mode.** The old PWA was retired; `js/index.js` unregisters any service worker it finds.
  The PWA docs under `docs/guides/` are history.
- **In-app help:** `WebPortal/help/`.

## 5. Background jobs and outside services

| What | Where | Notes |
|---|---|---|
| Scheduled jobs | `pg_cron` in the production database (13 jobs) | daily/weekly/monthly WhatsApp reports, task checks, alert pushes every 5 minutes, production-daily reseed |
| WhatsApp out | Edge Functions -> Control Room `meta-proxy` | `supabase/functions/_shared/wa-send.ts`; HMAC-signed |
| WhatsApp in | `whatsapp-inbound` Edge Function | commands logged in `whatsapp_command_log`; writes need a YES/NO confirm |
| Report short links | `r` Edge Function (no JWT, by design) | turns a code into a short-lived signed PDF URL |
| AI | `portal-assistant`, `read-import-file`, POD reader | Anthropic API (models set in each function) |
| Email | `send-password-reset`, digests | Resend |
| File uploads | browser -> AWS API Gateway | `uploadFile` in `js/common.js` |

Edge Functions are deployed per project with the Supabase CLI (`supabase functions deploy <name>
--project-ref <ref>`); their secrets are set in Supabase, not in the repo.

## 6. The data

```mermaid
erDiagram
    batches ||--o| kernel : "batch_id"
    contacts ||--o{ kernel : "supplier_id"
    kernel_intake_procurement }o--|| contacts : "supplier"
    kernel_intake_procurement }o--o| batches : "becomes"
    kernel ||--o{ silo_allocations : ""
    kernel ||--o{ workflow_tasks : ""
    contacts ||--o{ kernel_dispatch_orders : "buyer"
    kernel_dispatch_orders ||--o{ data_kernel_sales_lines : ""
    oil_stock_lots }o--o| contacts : "counterparty"
    shell_stock_lot ||--o{ shell_stock_movement : ""
    report_instances ||--o{ report_instance_lines : ""
    report_instances ||--o{ report_instance_metric_values : ""
    roles ||--o{ users : ""
    roles ||--o{ role_permissions : ""
    roles ||--o{ role_actions : ""
    roles ||--o{ role_features : ""

    kernel {
        text status
        jsonb intake_data
        jsonb cracking_data
        jsonb washing_data
        jsonb sorting_data
        jsonb packing_data
        jsonb job_card_data
        jsonb qa_data
        jsonb dispatch_data
    }
    oil {
        text status
        jsonb intake_data
        jsonb production_data
        jsonb stock_data
        jsonb dispatch_data
    }
    data_production_daily {
        date production_date
        numeric cracked_kg_system "seeded from capture"
        numeric cracked_kg "corrected by a person"
    }
    legacy_macview_records {
        text collection
        jsonb data "MacView export, lossless"
    }
```

- **A batch is one row per stage set, with each stage as JSON.** `batches` is the header; `kernel` (one
  row per kernel batch) and `oil` hold each production stage as a JSONB column. Most kernel screens read
  and write those columns through `get_kernel_batches` / `upsert_kernel_*` functions.
- **The `data_*` tables are the Sales Exec's working record** (daily production, kernel and oil sales,
  oil export register, NIS intake). The weekly and monthly reports read from them. Columns ending
  `_system` hold what the system computed; the plain column holds the corrected figure.
- **Reports are frozen once published.** `report_instances` plus its sections, lines and metric values;
  corrections create a new version (`supersede_report_instance`).
- **Everything is audited.** 149 tables carry `aaa_stamp_actor` (fills `created_by`/`updated_by`) and
  `zzz_audit_row` triggers writing to `audit.audit_log`; stock changes also go to `stock_soh_history`.
  `npm run audit:verify` checks coverage.
- **MacView:** `legacy_macview_records` holds the full MacView export (service role only; it contains
  bank details). The dashboard reads oil pressing, packing and kernel stock counts from it. Each import
  run is in `macview_import_runs` and can be undone with `undo_macview_import_run('<run id>')`. The
  import scripts and the `20261207000001_macview_import_infra.sql` migration were **not in git** as of
  2026-12-08 (only on one developer's machine).
- **Many tables are empty leftovers** from earlier designs (`production_batches`, `quality_tests`,
  `sample_submissions`, `stock_items`, `supplier_intake_batches`, the `test_*` tables, and others). Full
  list with row counts: `docs/reference/database-schema.md`.
- **The live database is the source of truth.** Every change is a file in `migrations/`; check a
  function's current body with `pg_get_functiondef` before changing it.

## 7. Getting a change to production

```mermaid
flowchart LR
    F["feature branch<br/>from origin/dev"] -- PR --> DEV["dev<br/>dev-macavation (dev DB)<br/>auto-deploys"]
    DEV -- "ff merge" --> DEMO["demo<br/>demo-macavation (dev DB)"]
    DEMO -- "ff merge" --> PROD["prod<br/>macavation.customapp.org (PRODUCTION DB)"]
    MIG["migrations/VERSION_name.sql"] -- "npm run db:apply" --> DDB[("dev DB")]
    MIG -- "CONFIRM_PROD=YES npm run db:apply-prod<br/>(refuses if not applied to dev first)" --> PDB[("prod DB")]
```

- Follow `docs/database/DEV_TO_PROD_CHECKLIST.md` every time. The CLI stays linked to the dev database;
  production is only touched through `db:apply-prod`.
- Branch from `origin/dev`, never local `dev` or `main`. Local `main` is stale and still has an older,
  pre-`WebPortal/` layout at the repo root. See `.claude/rules/git-hygiene.md`.
- **A database change goes live before the code that needs it** on each environment.
- **Agent Fleet** merges straight into `dev`; `npm run test:fleet` is the gate
  (`.claude/rules/fleet-test-gate.md`). It is a set of 39 script checks over the code (not a browser
  test run); it passed on 2026-12-08.
- The Supabase project guard (`.github/workflows/supabase-project-guard.yml`) runs on every PR.

## 8. Where to look

| I need to... | Look at |
|---|---|
| Know the portal's sharp edges | root `CLAUDE.md` |
| Release code or a migration | `docs/database/DEV_TO_PROD_CHECKLIST.md` |
| Know which database a host uses | `supabase/projects.json`, `WebPortal/js/macavation-supabase.js` (generated by `npm run supabase:sync-portal`) |
| Add a database function | `migrations/` + `docs/RBAC_NEW_FUNCTION_CHECKLIST.md` + `BluePrint/supabase-database-rules.md` |
| Know which tables and functions exist | `docs/reference/database-schema.md` |
| Change how permissions work | `docs/RBAC_GUIDE.md`, `docs/phase2/role-permissions-workshop.pdf` |
| Work on WhatsApp reports or alerts | `supabase/functions/`, `docs/whatsapp/` |
| Understand the MacView import | `macview_import_runs` / `macview_import_changes` tables (the scripts are not in git yet) |
| Understand the audit trail | `docs/database/MIGRATION_AUDIT_OWNERSHIP.md` |
| Know what is planned | `docs/phase2/PHASE2_IMPLEMENTATION_PLAN.md` (status table only) |
| Follow the UI standard | `docs/design/DESIGN_SYSTEM.md`, `npm run ui:verify` |
| Run the checks | `npm run test:fleet` (run from a path without spaces; the scripts misread `%20`) |
