# Plan: make the database check who is calling (close the open functions)

Status: **proposed, not started** (2026-12-08). Owner: Henry.

## The problem in one paragraph

Since the Lambda proxy was retired (2026-07-07), the browser calls the database directly with the public
anon key, which is in every page. The login token is never checked by the server, and `X-User-Id` is just
a header the browser sets. So on production (`sofanhfpxifgdtooefzq`), **636 functions can be called by
anyone who copies the key, without signing in**. 188 of them write data (create/update/delete/save/set/
upsert). Only about 10 check `role_permissions`. Tables are closed (anon has no table grants), so the
functions are the open door.

## The fix: one gatekeeper in front of every request

FruitLive fixed the same problem in November (`supabase/migrations/20261126090000_signed_sessions.sql` in
the FruitLive repo). Copy that idea and add one gatekeeper, instead of editing 636 functions.

```mermaid
sequenceDiagram
    participant U as Browser
    participant G as Gatekeeper (db-pre-request function)
    participant F as The function asked for

    U->>G: POST /rpc/get_kernel_batches<br/>anon key + x-mac-session token
    G->>G: 1. Is this a login function? Let it through.<br/>2. Is the session token valid and not expired?<br/>3. Does the user's role have function:get_kernel_batches:EXECUTE?
    alt all yes
        G->>F: run it (user id comes from the session, not a header)
        F-->>U: data
    else any no
        G-->>U: 401 / 403, nothing runs
    end
```

### Step 1. Real sessions (copy FruitLive)
- New table `user_sessions` (token hash, user id, expiry, revoked). RLS on, no grants to anon.
- `auth_login_email` and the `auth-google` edge function create a session and return a random token (only
  its SHA-256 hash is stored). `auth_logout` revokes it.
- The browser sends the token as an `x-mac-session` header. Almost every call goes through one place,
  `dataFunctions.callSupabaseRpc` in `WebPortal/js/data-functions.js`. Find the few direct `fetch` calls too.
- Everyone signs in once more after release (19 active users).

### Step 2. The gatekeeper
- One function, `public.mac_check_request()`, registered with
  `ALTER ROLE authenticator SET pgrst.db_pre_request = 'public.mac_check_request'; NOTIFY pgrst, 'reload config';`.
  PostgREST runs it before every API request.
- For requests made with the anon key it:
  1. lets an allow-list through with no session (`auth_login_email`, password reset, and anything the
     sign-in page needs before login);
  2. otherwise requires a valid session;
  3. checks `role_permissions` for `function:<name>:EXECUTE` for the session user's role. This is the check
     the old Lambda did, and the rows still exist (about 3,750 rows, 9 roles).
- Trusted callers skip it: `service_role` (edge functions) and anything with no HTTP request (pg_cron).
- Audit triggers and `created_by` / `updated_by` take the user from the session, not from `X-User-Id`.

### Step 3. Fill the permission gaps first
- 122 of the 636 open functions have **no** `role_permissions` row at all, so the gatekeeper would refuse
  them for everyone. Before switching on, list which of them the app calls, and add rows (or put them on the
  allow-list if they are genuinely public).
- Run the gatekeeper in **log-only mode** first: it records what it *would* refuse (in a small table) but
  lets everything through. Run it on dev, then on production for a few working days, and fix every refusal
  that is a real screen before switching to enforce.

### Step 4. Edge functions
- 7 edge functions, plus the shared helper `_shared/wa-send.ts`, use the anon key: `auth-google`, `r`,
  `send-daily-production-report`, `send-period-report`, `send-report-whatsapp`, `send-whatsapp-message`,
  `whatsapp-enrol-staff`. Check each one; switch those that call the database to the service-role key (they run on the server),
  or make them forward the user's session.

### Step 5. Tidy up (after it is stable)
- Revoke anon EXECUTE on functions nothing calls.
- Clear the legacy `users.password` column (one row has it filled in).
- Rate-limit `auth_login_email` (failed-attempt counter).

## Risks and how to undo

| Risk | Guard |
|---|---|
| A real button gets refused (missing permission row) | log-only mode first; fix rows before enforcing |
| Everyone is signed out once | announce it; it is one extra sign-in |
| Something outside the browser used the anon key | log-only mode shows it; switch it to service_role |
| Gatekeeper bug blocks the whole app | undo in seconds: `ALTER ROLE authenticator RESET pgrst.db_pre_request; NOTIFY pgrst, 'reload config';` |

## Rough size

About 2-3 days of work on dev (sessions, gatekeeper, permission gaps, edge functions, tests), then a few
days of log-only on production before switching to enforce. Dev (`nmdmddugxclpqrwylyfa`) first, as always.

## How to check it worked

With only the anon key and no session: every function except the allow-list returns 401. With a session
for a `viewer`-type role: a write function returns 403. With a normal user's session: the app works.
