# Customapp-PTY-LTD/Macavation

**New here? Read `docs/ARCHITECTURE.md` first** (what the portal is, diagrams, which host uses which
database, where things live). Live schema snapshot: `docs/reference/database-schema.md`. Release steps:
`docs/database/DEV_TO_PROD_CHECKLIST.md`.

## Architecture map — read before editing the portal

Recorded 2026-07-28 after each of these cost real discovery time. A plan that named the wrong
dashboard file would have merged and auto-deployed a change that renders nowhere.

**The app is `WebPortal/`.** Amplify app `d18pzj0vk19ewp` builds with `appRoot: WebPortal`, so the
deployed site root IS `WebPortal/index.html`. `dev` **auto-deploys on merge** to
`https://dev-macavation.customapp.co.za` (canonical; `dev-macavation.customapp.org` serves the same
branch — same app, both live).

The duplicate, non-deployed top-level tree (`modules/`, `css/`, `js/`) that once sat beside
`WebPortal/` was removed 2026-07-28. `WebPortal/` is now the only application tree.

**Dashboard markup.** Since 2026-12-07 the Home dashboard is a copy of MacView's:
`WebPortal/modules/dashboard/html/dashboard_unified.html` (~108 lines) is a shell that
`modules/dashboard/js/dashboard.js` fills from one RPC, `get_macview_dashboard_data`. The older
three-dashboard markup (`default` / `pallandium-integrator` / `executive` blocks and
`data-dashboard-widget` customisation) described here before is gone. Only the raw material runway
forecast survived, moved into the Procurement tab (`js/runway_forecast.js`).

**`data-action-perm` is swept once, over static markup only.** The router runs `actionAccess.apply`
a single time shortly after module load, over `#content-area`. Markup injected later is never
swept, so the attribute is **inert** on dynamically rendered rows. For dynamic content, call
`hasAction()` inline at render time — that is what the existing dashboard code does.

**Permissions are two layers that must move together.** `actions`/`role_actions` gate the *buttons*
(default-**deny** in `WebPortal/js/action-access.js`; `super_user` and `admin` are always allowed in
code). `role_permissions` was what the *API* would execute while the Lambda proxy checked it; since the
Lambda was retired (2026-07-07) the browser calls PostgREST with the anon key, and only ~10 functions read
`role_permissions` (2026-12-08: anon can execute 668 of 839 public functions). See `docs/ARCHITECTURE.md` 3a. They are badly out of step as of
2026-07-28: 6 of 8 roles hold 2 of 25 action keys but 186+ API grants each, so hidden buttons do not
prevent the operation. See `docs/phase2/role-permissions-workshop.pdf`. Note the pattern in
`docs/RBAC_GUIDE.md` grants a new function to **every** role — that is how this drifted.

**No screen is deep-linkable.** The router never reads the URL — no hash route, no query route, every
nav link is `href="#"`. Links can only land on the app root. This is why the fleet's `preview_path`
is deliberately unset.

**`npm ci` fails here** — there is no `package-lock.json` and zero dependencies. Use `npm run <script>`
directly. `ui:verify` scans `WebPortal/` only (paths it prints are relative to that) and skips
`help/`. Its 65 pre-existing violations were cleared 2026-08-04 and it is now **part of
`npm run test:fleet`**, so a new violation blocks a fleet merge. The assistant/mascot palette it used
to flag now lives as `--mac-assistant-*`/`--mac-mascot-*` tokens in `WebPortal/css/design-tokens.css`
— that file is the only place a raw hex is allowed. Note `BANNED_HEX` in
`scripts/verify-ui-standard.mjs` is declared but never read; the real rule is simply "no hex outside
`design-tokens.css`".

**`docs/phase2/PHASE2_IMPLEMENTATION_PLAN.md` is stale below its status table.** The table at the top
is accurate; the per-epic "Remaining work" tables describe the pre-2026-07-06 state and list work
that is already built. Do not cost or schedule from them.

## Agent Fleet

To run, submit, or hand off a plan to the dev agents, follow the rule in
`.claude/rules/agent-fleet-submit.md` - it covers the plan-size check, the push-to-dev-agent flow,
and an eleven-item safety checklist that predicts most of what gets your plan blocked.
Size plans against **~60 minutes of agent work**: the engine is capped at `timeout-minutes: 60`, past
which nothing merges. (The rule's own "If it flags" bullet still says 330 - that is the whole-job
ceiling, not the budget to size against.)

## Git hygiene (multi-actor)

Fleet runs, Cursor, and Claude Code sessions all land commits on this repo. Before ANY git
operation here, follow `.claude/rules/git-hygiene.md` - fetch-first branching, one actor per
worktree, no direct commits on the base branch, and the stuck-local-dev rescue.

## Fleet test gate

How this repo's tests gate a fleet merge - and where the gate is set (a PR to the
`agent-fleet` repo's `config/repos.json`, not here) - is in `.claude/rules/fleet-test-gate.md`. Follow it when
asked to gate tests, turn the gate on/off, or explain why a change merged untested.

## Database and code conventions

Before drafting or reviewing any plan that touches the database (new tables, functions,
RLS, migrations), read `BluePrint/supabase-database-rules.md` in full - and check
`BluePrint/` generally for this repo's other conventions before writing JS/UI code.

## AWS Lambda runtimes

Before creating, updating, or deploying any AWS Lambda function in this repo, follow
`.claude/rules/lambda-runtime.md` - Node.js Lambdas use `nodejs24.x` or newer, never an older runtime.
