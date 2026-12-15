-- ============================================================================
-- Reports tab: send MacView's Director's report on WhatsApp (Henry, 15 Dec 2026)
--
-- The WhatsApp side (send-report-whatsapp, delivery receipts, the "View report" button, short
-- links, the Monday / 1st-of-month broadcast) all work from a PUBLISHED report_instances row.
-- So sending from the Reports tab first records what was approved as such a row, on its own
-- two templates, then the existing send dialog and edge function do the rest unchanged.
--
--   publish_macview_report(p_key, p_user_id)
--     p_key is the Reports tab key 'directors_<from>_<to>'. Only the Director's report, and only a
--     whole ISO week (Mon-Sun) or a whole calendar month: the WhatsApp templates are weekly and
--     monthly. Every comment on that report must be approved (macview_report_notes.notes.ok).
--     Same approved comments again -> the same row (a re-send). Changed comments -> the old row
--     is superseded and a new version published.
--
-- The two templates are is_active = false on purpose: ensure_report_drafts takes the first
-- ACTIVE template per period type, so these never get nightly drafts and the old-style drafts
-- carry on as before. Nothing reads is_active on the send / link path.
--
-- Idempotent.
-- ============================================================================

INSERT INTO public.report_templates (code, name, period_type, is_active)
SELECT v.code, v.name, v.period_type, false
FROM (VALUES ('macview_directors_weekly',  'Director''s report (weekly)',  'weekly'),
             ('macview_directors_monthly', 'Director''s report (monthly)', 'monthly')) v(code, name, period_type)
WHERE NOT EXISTS (SELECT 1 FROM public.report_templates t WHERE t.code = v.code);

ALTER TABLE public.report_instances ADD COLUMN IF NOT EXISTS macview_report_key text NULL;

COMMENT ON COLUMN public.report_instances.macview_report_key IS
    'Set when the row records a Reports-tab (MacView) report sent on WhatsApp: the macview_report_notes key it was approved under.';

CREATE OR REPLACE FUNCTION public.publish_macview_report(p_key text, p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_m       text[];
    v_from    date;
    v_to      date;
    v_type    text;
    v_tpl     uuid;
    v_notes   jsonb;
    v_need    text[];
    v_missing text[];
    v_sha     text;
    v_summary text;
    v_old     record;
    v_id      uuid;
BEGIN
    IF p_user_id IS NULL OR NOT public.has_action(p_user_id, 'reports.report.send') THEN
        RETURN jsonb_build_object('success', false, 'error', 'You do not have permission to send reports.');
    END IF;

    v_m := regexp_match(COALESCE(p_key, ''), '^directors_(\d{4}-\d{2}-\d{2})_(\d{4}-\d{2}-\d{2})$');
    IF v_m IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'Only the Director''s report can be sent on WhatsApp.');
    END IF;
    BEGIN
        v_from := v_m[1]::date;
        v_to   := v_m[2]::date;
    EXCEPTION WHEN others THEN
        RETURN jsonb_build_object('success', false, 'error', 'That report period is not a real date range.');
    END;

    IF EXTRACT(ISODOW FROM v_from) = 1 AND v_to = v_from + 6 THEN
        v_type := 'weekly';
        v_need := ARRAY['kernelHl', 'kernelRisk', 'oilHl', 'oilRisk'];
    ELSIF EXTRACT(DAY FROM v_from) = 1 AND v_to = (v_from + INTERVAL '1 month - 1 day')::date THEN
        v_type := 'monthly';
        v_need := ARRAY['monthly', 'monthlyRisk', 'monthlyAct'];
    ELSE
        RETURN jsonb_build_object('success', false, 'error', 'Only a whole week or a whole month can be sent on WhatsApp.');
    END IF;

    SELECT n.notes INTO v_notes FROM public.macview_report_notes n WHERE n.report_key = p_key;
    SELECT array_agg(k) INTO v_missing
    FROM unnest(v_need) k
    WHERE COALESCE(v_notes -> 'ok' -> k ->> 'at', '') = '';
    IF v_missing IS NOT NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'Approve every comment on the report before sending it.');
    END IF;

    SELECT t.id INTO v_tpl FROM public.report_templates t
    WHERE t.code = CASE v_type WHEN 'weekly' THEN 'macview_directors_weekly' ELSE 'macview_directors_monthly' END;
    IF v_tpl IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'The report template is missing.');
    END IF;

    -- What was approved: the approved comment texts (the drafted text when it was approved as drafted
    -- is not stored, so the approval record itself stands in for it).
    v_sha := encode(sha256(convert_to(p_key || '|' ||
             (SELECT string_agg(k || '=' || COALESCE(v_notes ->> k, '') || '@' || (v_notes -> 'ok' -> k ->> 'at'), '|' ORDER BY k)
              FROM unnest(v_need) k), 'UTF8')), 'hex');

    v_summary := NULLIF(trim(CASE v_type
        WHEN 'weekly' THEN concat_ws(' ', v_notes ->> 'kernelHl', v_notes ->> 'oilHl')
        ELSE v_notes ->> 'monthly' END), '');
    v_summary := left(v_summary, 2000);

    SELECT ri.id, ri.status, ri.version, ri.content_sha256 INTO v_old
    FROM public.report_instances ri
    WHERE ri.template_id = v_tpl AND ri.period_start = v_from AND ri.status <> 'superseded'
    ORDER BY ri.version DESC
    LIMIT 1
    FOR UPDATE;

    IF v_old.id IS NOT NULL AND v_old.status = 'published' AND v_old.content_sha256 = v_sha THEN
        RETURN jsonb_build_object('success', true, 'report_instance_id', v_old.id, 'reused', true,
                                  'period_label', public.report_period_label(v_type, v_from));
    END IF;

    IF v_old.id IS NOT NULL THEN
        UPDATE public.report_instances
           SET status = 'superseded', supersede_reason = 'Comments changed on the Reports tab'
         WHERE id = v_old.id;
    END IF;

    INSERT INTO public.report_instances
        (template_id, period_type, period_start, period_end, fy, fy_month_index, version, supersedes_id,
         status, executive_summary, generated_by, published_by, published_at, content_sha256, macview_report_key)
    VALUES
        (v_tpl, v_type, v_from, v_to, public.report_fy_of_date(v_from),
         CASE WHEN v_type = 'monthly' THEN public.report_fy_month_index(v_from) END,
         COALESCE(v_old.version, 0) + 1, v_old.id,
         'published', v_summary, p_user_id, p_user_id, now(), v_sha, p_key)
    RETURNING id INTO v_id;

    RETURN jsonb_build_object('success', true, 'report_instance_id', v_id, 'reused', false,
                              'period_label', public.report_period_label(v_type, v_from));
END;
$$;

GRANT EXECUTE ON FUNCTION public.publish_macview_report(text, uuid) TO anon, authenticated, service_role;

-- same roles as saving the report comments
INSERT INTO public.role_permissions (role_id, object_type, object_name, operation, allowed)
SELECT DISTINCT rp.role_id, 'function', 'publish_macview_report', 'EXECUTE', true
FROM public.role_permissions rp
WHERE rp.object_type = 'function' AND rp.object_name = 'save_macview_report_notes' AND rp.operation = 'EXECUTE' AND rp.allowed
  AND NOT EXISTS (SELECT 1 FROM public.role_permissions x
                   WHERE x.role_id = rp.role_id AND x.object_type = 'function'
                     AND x.object_name = 'publish_macview_report' AND x.operation = 'EXECUTE');

NOTIFY pgrst, 'reload schema';
