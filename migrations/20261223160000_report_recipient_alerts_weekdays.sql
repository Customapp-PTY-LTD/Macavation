-- WhatsApp alerts on weekdays only, per person (Report distribution screen, "Weekdays" switch).
--
-- Why: Mike asked (9 Dec 2026) that Mark's alerts only come Monday to Friday. Built as a per-person
-- switch next to the existing "Alerts" switch (20261209120000). OFF for everyone: this migration
-- changes nobody's alerts until someone ticks the switch.
--
-- How it works: alert_push_recipients (20260910100000) is the one place that decides who is pushed
-- for an alert. It now skips a weekdays-only person on Saturday and Sunday, South African time. No
-- push row is written for a skipped person, so if the alert is still open on Monday the normal
-- 5-minute poll sends it to them then (same as the daily-cap rule already behaves). Alerts that were
-- resolved over the weekend are never sent.
--
-- Reports (daily/weekly/monthly) are untouched.
-- Idempotent: ADD COLUMN IF NOT EXISTS, CREATE OR REPLACE.

ALTER TABLE public.report_recipients
    ADD COLUMN IF NOT EXISTS alerts_weekdays_only boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.report_recipients.alerts_weekdays_only IS
    'true = WhatsApp alert pushes only Monday-Friday (Africa/Johannesburg); weekend alerts still open on Monday are sent then.';

-- ============================================================================
-- Who gets pushed for one alert: same as 20260910100000, plus the weekday rule.
-- ============================================================================
CREATE OR REPLACE FUNCTION public.alert_push_recipients(p_alert_id uuid)
RETURNS TABLE (
    recipient_id uuid,
    phone        text,
    display_name text
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $fn$
    SELECT rr.id, public.report_normalize_wa_phone(rr.phone), rr.display_name
    FROM public.dashboard_alerts da
    CROSS JOIN public.report_recipients rr
    WHERE da.id = p_alert_id
      AND da.status = 'active'
      AND rr.is_active
      AND rr.opted_out_at IS NULL
      AND (
           (rr.alert_severity_floor = 'critical' AND da.severity = 'critical')
        OR (rr.alert_severity_floor = 'critical_and_warning' AND da.severity IN ('critical', 'warning'))
      )
      -- Weekdays only: skip Sat (6) / Sun (7) in SA time. Not recorded as sent, so Monday's poll
      -- picks the alert up if it is still open.
      AND (
           NOT rr.alerts_weekdays_only
        OR extract(isodow FROM (now() AT TIME ZONE 'Africa/Johannesburg')) < 6
      )
      -- Dedupe (contract 4): never pushed for THIS alert before.
      AND NOT EXISTS (
          SELECT 1 FROM public.dashboard_alert_wa_pushes p
          WHERE p.alert_id = da.id AND p.recipient_id = rr.id
      )
      -- Daily cap (contract 5): at most 5 pushes to this recipient in the last rolling 24h.
      AND (
          SELECT count(*) FROM public.dashboard_alert_wa_pushes p2
          WHERE p2.recipient_id = rr.id AND p2.sent_at > now() - interval '24 hours'
      ) < 5
    ORDER BY rr.display_name;
$fn$;

REVOKE ALL ON FUNCTION public.alert_push_recipients(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.alert_push_recipients(uuid) TO service_role;

-- ============================================================================
-- Report distribution list: adds alerts_weekdays_only (otherwise as 20261209120000).
-- ============================================================================
CREATE OR REPLACE FUNCTION public.list_report_distribution(
    p_include_inactive boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $fn$
DECLARE
    v_rows jsonb;
BEGIN
    SELECT COALESCE(jsonb_agg(r ORDER BY r->>'display_name'), '[]'::jsonb)
    INTO v_rows
    FROM (
        SELECT jsonb_build_object(
            'recipient_id',         rr.id,
            'display_name',         rr.display_name,
            'phone',                rr.phone,
            'source',               rr.source,
            'is_staff',             rr.is_staff,
            'is_active',            rr.is_active,
            'alerts_on',            COALESCE(rr.alert_severity_floor, 'critical') <> 'none',
            'alerts_weekdays_only', rr.alerts_weekdays_only,
            'daily',                public.report_subscription_json(rr.id, 'daily'),
            'weekly',               public.report_subscription_json(rr.id, 'weekly'),
            'monthly',              public.report_subscription_json(rr.id, 'monthly')
        ) AS r
        FROM public.report_recipients rr
        WHERE p_include_inactive OR rr.is_active
    ) sub;

    RETURN jsonb_build_object('recipients', v_rows, 'error', NULL);
END;
$fn$;

-- ============================================================================
-- Set the switch for one person.
-- ============================================================================
CREATE OR REPLACE FUNCTION public.set_report_recipient_alerts_weekdays(
    p_recipient_id  uuid,
    p_weekdays_only boolean,
    p_actor_user_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $fn$
BEGIN
    IF p_recipient_id IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'error', 'p_recipient_id is required.');
    END IF;

    UPDATE public.report_recipients
    SET alerts_weekdays_only = COALESCE(p_weekdays_only, false),
        updated_at = now(),
        updated_by = p_actor_user_id
    WHERE id = p_recipient_id;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Recipient not found.');
    END IF;

    RETURN jsonb_build_object('ok', true, 'error', NULL);
END;
$fn$;

-- Same grants as set_report_recipient_alerts (20261209120000).
GRANT EXECUTE ON FUNCTION public.set_report_recipient_alerts_weekdays(uuid, boolean, uuid) TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
