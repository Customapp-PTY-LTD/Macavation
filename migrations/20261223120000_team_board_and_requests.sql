-- =============================================================================
-- Team board, View as a person, "Something missing?" requests, tidy-up (23 Dec 2026)
--
-- Follows 20261223100000_views_per_person.sql.
--  1. Task keys come off roles nobody real uses (Procurement Lead, Palladium Manager) and off
--     admin / super_user (super_user sees every task anyway). My Day task tags then name only
--     the people who do the work.
--  2. Throwaway test accounts (guerrillamail / yopmail / mailinator, never used) are switched off
--     and lose their role. Both sign-in paths refuse is_active = false (auth_login_email,
--     supabase/functions/auth-google/index.ts). Nothing is deleted.
--  3. Feature keys: team-board (the Team screen) and view-as (View as a person), for Owner.
--     super_user and admin get team-board too; they already have View as in code.
--  4. feedback_requests + submit / list / resolve functions: the "Something missing?" button.
--     A request notifies the super_user role (CustomApp) and shows on the Team board.
--  5. get_team_board(p_user_id): one row per person with open tasks, oldest, done this week,
--     last time they were in the system and last time they saved work.
--
-- Safe to run twice.
-- =============================================================================
BEGIN;

-- 1. Task keys off unused roles ---------------------------------------------------
DELETE FROM public.role_features rf
USING public.roles r, public.features f
WHERE rf.role_id = r.id AND rf.feature_id = f.id
  AND r.role_name IN ('Procurement Lead', 'Palladium Manager', 'admin', 'super_user')
  AND f.key LIKE 'task-%';

-- 2. Throwaway test accounts off ----------------------------------------------------
UPDATE public.users
SET is_active = false, role_id = NULL, role = NULL
WHERE email ~* '@(guerrillamail\.com|yopmail\.com|mailinator\.com)$'
  AND (is_active OR role_id IS NOT NULL);

-- 3. Feature keys -------------------------------------------------------------------
INSERT INTO public.features (key, name, description, is_active) VALUES
    ('team-board', 'Team', 'Team board: each person''s open tasks, how long they have waited, and when they were last in the system. Also lists "Something missing?" requests.', true),
    ('view-as', 'View as someone else', 'Can preview the portal exactly as another person sees it. Nothing can be saved during a preview.', true)
ON CONFLICT (key) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description, is_active = true;

INSERT INTO public.role_features (role_id, feature_id, value)
SELECT r.id, f.id, 'true'
FROM public.roles r JOIN public.features f ON f.key = 'team-board'
WHERE r.role_name IN ('Owner', 'super_user', 'admin')
ON CONFLICT (role_id, feature_id) DO UPDATE SET value = 'true';

INSERT INTO public.role_features (role_id, feature_id, value)
SELECT r.id, f.id, 'true'
FROM public.roles r JOIN public.features f ON f.key = 'view-as'
WHERE r.role_name = 'Owner'
ON CONFLICT (role_id, feature_id) DO UPDATE SET value = 'true';

-- 4. Requests table -----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.feedback_requests (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     uuid REFERENCES public.users(id) ON DELETE SET NULL,
    user_name   text,
    role_name   text,
    route       text,
    page_title  text,
    message     text NOT NULL CHECK (length(btrim(message)) BETWEEN 1 AND 2000),
    status      text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
    created_at  timestamptz NOT NULL DEFAULT now(),
    done_at     timestamptz,
    done_by     uuid REFERENCES public.users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_feedback_requests_status_created ON public.feedback_requests (status, created_at DESC);
ALTER TABLE public.feedback_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.feedback_requests FROM anon, authenticated;

-- Who may see the Team board: super_user / admin, or a role holding team-board.
CREATE OR REPLACE FUNCTION public._tb_can_view(p_user_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.users u JOIN public.roles r ON r.id = u.role_id
        WHERE u.id = p_user_id AND u.is_active
          AND (r.role_name IN ('super_user', 'admin')
               OR EXISTS (SELECT 1 FROM public.role_features rf JOIN public.features f ON f.id = rf.feature_id
                          WHERE rf.role_id = r.id AND f.key = 'team-board' AND rf.value = 'true'))
    );
$$;

CREATE OR REPLACE FUNCTION public._tb_user_name(p_user_id uuid)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
    SELECT COALESCE(NULLIF(btrim(concat_ws(' ', u.first_name, u.last_name)), ''), split_part(u.email, '@', 1))
    FROM public.users u WHERE u.id = p_user_id;
$$;

CREATE OR REPLACE FUNCTION public.submit_feedback_request(p_user_id uuid, p_message text, p_route text DEFAULT NULL, p_page_title text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_msg  text := btrim(COALESCE(p_message, ''));
    v_name text;
    v_role text;
    v_id   uuid;
    v_su   uuid;
BEGIN
    IF v_msg = '' THEN
        RETURN jsonb_build_object('success', false, 'error', 'Write what is missing first.');
    END IF;
    IF length(v_msg) > 2000 THEN
        RETURN jsonb_build_object('success', false, 'error', 'Keep it under 2,000 characters.');
    END IF;
    SELECT public._tb_user_name(u.id), r.role_name INTO v_name, v_role
    FROM public.users u LEFT JOIN public.roles r ON r.id = u.role_id
    WHERE u.id = p_user_id AND u.is_active;
    IF v_name IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'Sign in again, then try once more.');
    END IF;

    INSERT INTO public.feedback_requests (user_id, user_name, role_name, route, page_title, message)
    VALUES (p_user_id, v_name, v_role, left(p_route, 100), left(p_page_title, 200), v_msg)
    RETURNING id INTO v_id;

    SELECT id INTO v_su FROM public.roles WHERE role_name = 'super_user';
    IF v_su IS NOT NULL THEN
        PERFORM public.create_notification(
            'Something missing: ' || v_name,
            left(v_msg, 300) || COALESCE(' (on ' || NULLIF(p_page_title, '') || ')', ''),
            'info', 'info', 'team-board', NULL, v_su, p_user_id);
    END IF;

    RETURN jsonb_build_object('success', true, 'id', v_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.resolve_feedback_request(p_user_id uuid, p_id uuid, p_done boolean DEFAULT true)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
    IF NOT public._tb_can_view(p_user_id) THEN
        RETURN jsonb_build_object('success', false, 'error', 'Only the owner can close requests.');
    END IF;
    UPDATE public.feedback_requests
    SET status = CASE WHEN p_done THEN 'done' ELSE 'open' END,
        done_at = CASE WHEN p_done THEN now() END,
        done_by = CASE WHEN p_done THEN p_user_id END
    WHERE id = p_id;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'That request no longer exists.');
    END IF;
    RETURN jsonb_build_object('success', true);
END;
$$;

-- 5. Team board ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_team_board(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_people   jsonb;
    v_requests jsonb;
BEGIN
    IF NOT public._tb_can_view(p_user_id) THEN
        RETURN jsonb_build_object('success', false, 'error', 'The Team board is for the owner.');
    END IF;

    WITH open_tasks AS (
        SELECT t.id, t.kind, t.title, t.role, t.created_at,
               CASE WHEN t.kind IS NULL THEN ARRAY[t.role::text] ELSE public._task_kind_roles(t.kind) END AS roles
        FROM public.workflow_tasks t
        LEFT JOIN public.kernel k ON k.id = t.kernel_id
        WHERE t.status NOT IN ('completed', 'dismissed')
          AND (t.kernel_id IS NULL OR k.is_active)
          AND (t.scheduled_date IS NULL OR t.scheduled_date <= public._sast_today())
          AND (t.snoozed_until IS NULL OR t.snoozed_until <= now())
    ),
    people AS (
        SELECT u.id, public._tb_user_name(u.id) AS name, u.email, r.id AS role_id, r.role_name
        FROM public.users u JOIN public.roles r ON r.id = u.role_id
        WHERE u.is_active AND r.role_name NOT IN ('super_user', 'admin', 'Owner')
    )
    SELECT COALESCE(jsonb_agg(x ORDER BY (x ->> 'open')::int DESC, x ->> 'name'), '[]'::jsonb) INTO v_people
    FROM (
        SELECT jsonb_build_object(
            'id', p.id, 'name', p.name, 'email', p.email, 'role_id', p.role_id, 'role_name', p.role_name,
            'open', (SELECT count(*) FROM open_tasks o WHERE p.role_name = ANY (o.roles)),
            'overdue', (SELECT count(*) FROM open_tasks o WHERE p.role_name = ANY (o.roles) AND o.created_at < now() - interval '2 days'),
            'oldest_at', (SELECT min(o.created_at) FROM open_tasks o WHERE p.role_name = ANY (o.roles)),
            'done_7d', (SELECT count(*) FROM public.workflow_tasks d WHERE d.completed_by = p.id AND d.status = 'completed' AND d.completed_at > now() - interval '7 days'),
            'last_seen', (SELECT max(a.occurred_at) FROM audit.audit_log a WHERE a.actor_id = p.id),
            'last_saved', (SELECT max(a.occurred_at) FROM audit.audit_log a WHERE a.actor_id = p.id
                             AND a.table_name NOT IN ('stock_accuracy_snapshot', 'notification_reads', 'chat_message_reads', 'notifications', 'dashboard_alerts')),
            'tasks', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', o.id, 'kind', o.kind, 'title', o.title, 'created_at', o.created_at) ORDER BY o.created_at)
                               FROM (SELECT * FROM open_tasks o2 WHERE p.role_name = ANY (o2.roles) ORDER BY o2.created_at LIMIT 30) o), '[]'::jsonb)
        ) AS x
        FROM people p
    ) s;

    SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'id', f.id, 'user_name', f.user_name, 'role_name', f.role_name, 'page_title', f.page_title,
               'message', f.message, 'status', f.status, 'created_at', f.created_at, 'done_at', f.done_at)
             ORDER BY (f.status = 'done'), f.created_at DESC), '[]'::jsonb) INTO v_requests
    FROM (SELECT * FROM public.feedback_requests
          WHERE status = 'open' OR done_at > now() - interval '30 days'
          ORDER BY created_at DESC LIMIT 100) f;

    RETURN jsonb_build_object('success', true, 'people', v_people, 'requests', v_requests, 'as_of', now());
END;
$$;

REVOKE ALL ON FUNCTION public._tb_can_view(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._tb_user_name(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_team_board(uuid) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.submit_feedback_request(uuid, text, text, text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.resolve_feedback_request(uuid, uuid, boolean) TO anon, authenticated, service_role;

COMMIT;
