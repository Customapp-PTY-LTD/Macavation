-- 20261208150000_db_gatekeeper.sql
--
-- Why: since the Lambda proxy was retired (2026-07-07) the browser calls PostgREST with the public anon
-- key, and nothing on the server checks who is calling. Anyone who copies the key from the page can run
-- most public functions (including writes) without signing in. Plan: docs/plans/2026-12-close-open-functions.md.
--
-- What: one PostgREST "pre-request" function, public.mac_check_request(), that runs before EVERY API
-- request made with the anon/authenticated key and checks, like the old Lambda did:
--   1. login-page functions (auth_login_email, auth_logout, confirm_password_reset) pass with no session;
--   2. everything else needs a valid session: the x-mac-session header holds the token that
--      auth_login_email / auth-google already store (as a SHA-256 hash) in public.assistant_sessions;
--   3. the session's user must be active, and their role must have function:<name>:EXECUTE in
--      role_permissions, except the four groups the Lambda let any signed-in user call.
-- Trusted callers skip it: service_role (edge functions using the service key) and anything without an
-- HTTP request (pg_cron, migrations) - PostgREST does not run the pre-request for those.
--
-- When the session is valid the gatekeeper sets app.user_id (transaction-local), which
-- audit.current_actor() already prefers over the spoofable X-User-Id header, so the audit trail and
-- created_by/updated_by record the real user.
--
-- MODES (public.gatekeeper_settings.mode):
--   'off'     - do nothing
--   'log'     - (this migration's default) let everything through; write each request it WOULD refuse to the
--               Postgres log as "MAC_GATEKEEPER would_refuse ..." (RAISE LOG, because GET / STABLE RPCs run
--               in read-only transactions, so a table insert would break them)
--   'enforce' - refuse: 401 for no/invalid session, 403 for no permission
-- Switch with: UPDATE public.gatekeeper_settings SET mode = 'enforce';  (takes effect on the next request)
--
-- Undo everything in seconds:
--   ALTER ROLE authenticator RESET pgrst.db_pre_request; NOTIFY pgrst, 'reload config';
-- Down (documented, not run): the above, then
--   DROP FUNCTION public.mac_check_request(); DROP TABLE public.gatekeeper_settings;
--   DROP TABLE public.gatekeeper_open_functions;

BEGIN;

-- 1. settings: one row, the mode ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.gatekeeper_settings (
    id         boolean PRIMARY KEY DEFAULT true CHECK (id),
    mode       text NOT NULL DEFAULT 'log' CHECK (mode IN ('off', 'log', 'enforce')),
    updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.gatekeeper_settings (id, mode) VALUES (true, 'log') ON CONFLICT (id) DO NOTHING;
ALTER TABLE public.gatekeeper_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.gatekeeper_settings FROM PUBLIC, anon, authenticated;
COMMENT ON TABLE public.gatekeeper_settings IS
    'Mode of the API gatekeeper public.mac_check_request(): off | log | enforce. See migrations/20261208150000_db_gatekeeper.sql.';

-- 2. functions that need no session, or no role_permissions row ----------------------------
--    needs_session = false : callable before sign-in (login page)
--    needs_session = true  : any signed-in, active user may call it (the Lambda's "relaxed" lists)
CREATE TABLE IF NOT EXISTS public.gatekeeper_open_functions (
    proname       text PRIMARY KEY,
    needs_session boolean NOT NULL,
    reason        text NOT NULL
);
ALTER TABLE public.gatekeeper_open_functions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.gatekeeper_open_functions FROM PUBLIC, anon, authenticated;

INSERT INTO public.gatekeeper_open_functions (proname, needs_session, reason) VALUES
    ('auth_login_email',        false, 'sign-in page'),
    ('auth_logout',             false, 'sign-out (token may already be expired)'),
    ('confirm_password_reset',  false, 'reset-password page'),
    -- Lambda: Document Management (any signed-in user)
    ('get_documents', true, 'Lambda relaxed: documents'),
    ('get_document_by_id', true, 'Lambda relaxed: documents'),
    ('create_document_simple', true, 'Lambda relaxed: documents'),
    ('update_document_simple', true, 'Lambda relaxed: documents'),
    ('delete_document_hard', true, 'Lambda relaxed: documents'),
    ('get_document_categories', true, 'Lambda relaxed: documents'),
    ('create_document_category_simple', true, 'Lambda relaxed: documents'),
    ('delete_document_category_simple', true, 'Lambda relaxed: documents'),
    ('get_or_create_document_category', true, 'Lambda relaxed: documents'),
    ('delete_document_folder_recursive', true, 'Lambda relaxed: documents'),
    -- Lambda: notifications inbox
    ('get_unread_notification_count', true, 'Lambda relaxed: notifications'),
    ('get_my_notifications', true, 'Lambda relaxed: notifications'),
    ('mark_notification_read', true, 'Lambda relaxed: notifications'),
    ('mark_all_notifications_read', true, 'Lambda relaxed: notifications'),
    ('create_notification', true, 'Lambda relaxed: notifications'),
    -- Lambda: kernel job card / stock return
    ('approve_kernel_job_card', true, 'Lambda relaxed: kernel job card'),
    ('upsert_kernel_job_card', true, 'Lambda relaxed: kernel job card'),
    ('return_kernel_from_stock_to_production', true, 'Lambda relaxed: kernel job card'),
    ('get_kernel_jobcard_approval_map', true, 'Lambda relaxed: kernel job card'),
    ('complete_kernel_batch', true, 'Lambda relaxed: kernel job card'),
    ('get_kernel_transfer_sheet', true, 'Lambda relaxed: kernel job card'),
    ('transfer_kernel_batch_to_stock', true, 'Lambda relaxed: kernel job card'),
    ('get_kernel_transfer_differences', true, 'Lambda relaxed: kernel job card'),
    ('adjust_kernel_stock_on_hand', true, 'Lambda relaxed: kernel job card'),
    ('update_kernel_stock_batch_info', true, 'Lambda relaxed: kernel job card'),
    -- Lambda: grower intake procurement calendar
    ('get_kernel_intake_procurements', true, 'Lambda relaxed: grower intake procurement'),
    ('upsert_kernel_intake_procurement', true, 'Lambda relaxed: grower intake procurement'),
    ('convert_kernel_intake_procurement', true, 'Lambda relaxed: grower intake procurement'),
    ('delete_kernel_intake_procurement', true, 'Lambda relaxed: grower intake procurement'),
    ('revert_kernel_dispatch_order', true, 'Lambda relaxed: kernel dispatch unlock')
ON CONFLICT (proname) DO NOTHING;

-- 3. the gatekeeper ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mac_check_request()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'extensions'
AS $function$
DECLARE
    v_mode      text;
    v_role      text;
    v_path      text := coalesce(current_setting('request.path', true), '');
    v_method    text := coalesce(current_setting('request.method', true), '');
    v_fn        text;
    v_token     text;
    v_user      uuid;
    v_role_id   uuid;
    v_role_name text;
    v_active    boolean;
    v_open      record;
    v_reason    text;
    v_status    int;
BEGIN
    SELECT mode INTO v_mode FROM public.gatekeeper_settings WHERE id;
    IF v_mode IS NULL OR v_mode = 'off' THEN
        RETURN;
    END IF;

    -- Only the public keys are checked; service_role and other trusted callers pass.
    BEGIN
        v_role := nullif(current_setting('request.jwt.claims', true), '')::json ->> 'role';
    EXCEPTION WHEN others THEN
        v_role := NULL;
    END;
    IF v_role IS DISTINCT FROM 'anon' AND v_role IS DISTINCT FROM 'authenticated' THEN
        RETURN;
    END IF;

    -- CORS preflight carries no headers worth checking.
    IF v_method = 'OPTIONS' THEN
        RETURN;
    END IF;

    IF v_path LIKE '/rpc/%' THEN
        v_fn := lower(substr(v_path, 6));
    END IF;

    IF v_fn IS NOT NULL THEN
        SELECT * INTO v_open FROM public.gatekeeper_open_functions WHERE proname = v_fn;
        IF FOUND AND NOT v_open.needs_session THEN
            RETURN;
        END IF;
    END IF;

    -- Session
    BEGIN
        v_token := nullif(btrim(nullif(current_setting('request.headers', true), '')::json ->> 'x-mac-session'), '');
    EXCEPTION WHEN others THEN
        v_token := NULL;
    END;

    IF v_token IS NULL THEN
        v_reason := 'no session'; v_status := 401;
    ELSE
        SELECT s.user_id INTO v_user
        FROM public.assistant_sessions s
        WHERE s.token_hash = encode(sha256(convert_to(v_token, 'UTF8')), 'hex')
          AND s.revoked_at IS NULL
          AND s.expires_at > now();

        IF v_user IS NULL THEN
            v_reason := 'invalid or expired session'; v_status := 401;
        ELSE
            SELECT u.role_id, r.role_name, u.is_active
              INTO v_role_id, v_role_name, v_active
            FROM public.users u
            LEFT JOIN public.roles r ON r.id = u.role_id
            WHERE u.id = v_user;

            IF v_active IS DISTINCT FROM true THEN
                v_reason := 'inactive user'; v_status := 401;
            ELSE
                -- The session is real: make it the audit actor (beats the X-User-Id header).
                PERFORM set_config('app.user_id', v_user::text, true);

                IF v_fn IS NULL THEN
                    -- Not an RPC (direct table/OpenAPI request). Tables are closed by grants anyway.
                    RETURN;
                END IF;
                IF v_open.proname IS NOT NULL THEN
                    RETURN;  -- any signed-in user
                END IF;
                IF EXISTS (
                    SELECT 1 FROM public.role_permissions rp
                    WHERE rp.role_id = v_role_id
                      AND rp.allowed
                      AND lower(rp.object_type) = 'function'
                      AND lower(rp.object_name) = v_fn
                      AND upper(rp.operation) = 'EXECUTE'
                ) THEN
                    RETURN;
                END IF;
                v_reason := 'no permission'; v_status := 403;
            END IF;
        END IF;
    END IF;

    -- Would refuse.
    RAISE LOG 'MAC_GATEKEEPER would_refuse mode=% status=% reason="%" fn=% path=% user=% role="%"',
        v_mode, v_status, v_reason, coalesce(v_fn, '-'), v_path, coalesce(v_user::text, '-'), coalesce(v_role_name, '-');

    IF v_mode = 'enforce' THEN
        RAISE EXCEPTION USING
            ERRCODE = CASE WHEN v_status = 403 THEN 'PT403' ELSE 'PT401' END,
            MESSAGE = CASE WHEN v_status = 403
                           THEN 'You do not have permission to do this.'
                           ELSE 'Please sign in again.' END,
            DETAIL  = v_reason;
    END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.mac_check_request() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mac_check_request() TO anon, authenticated;
COMMENT ON FUNCTION public.mac_check_request() IS
    'PostgREST db-pre-request gatekeeper: session + role_permissions check. Mode in public.gatekeeper_settings.';

-- 4. register it with PostgREST ---------------------------------------------------------------
ALTER ROLE authenticator SET pgrst.db_pre_request = 'public.mac_check_request';

COMMIT;

NOTIFY pgrst, 'reload config';
