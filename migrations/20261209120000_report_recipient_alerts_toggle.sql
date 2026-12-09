-- WhatsApp alert on/off per person (Report distribution screen, "Alerts" switch).
--
-- Why: Mark was getting WhatsApp alert pushes he could not act on. The push already honours
-- report_recipients.alert_severity_floor ('none' = never pushed; see
-- 20260910100000_alert_whatsapp_push.sql alert_push_recipients), but nothing in the portal could set
-- it. This adds the read and the write so an operator can switch alerts off (or back on) per person.
--
-- Turning alerts back on restores the floor the person had before they were switched off
-- (alert_floor_before_off), defaulting to 'critical'. Daily/weekly/monthly reports are untouched.
-- Idempotent: ADD COLUMN IF NOT EXISTS, CREATE OR REPLACE.

ALTER TABLE public.report_recipients
    ADD COLUMN IF NOT EXISTS alert_floor_before_off text NULL;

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
            'recipient_id',  rr.id,
            'display_name',  rr.display_name,
            'phone',         rr.phone,
            'source',        rr.source,
            'is_staff',      rr.is_staff,
            'is_active',     rr.is_active,
            'alerts_on',     COALESCE(rr.alert_severity_floor, 'critical') <> 'none',
            'daily',         public.report_subscription_json(rr.id, 'daily'),
            'weekly',        public.report_subscription_json(rr.id, 'weekly'),
            'monthly',       public.report_subscription_json(rr.id, 'monthly')
        ) AS r
        FROM public.report_recipients rr
        WHERE p_include_inactive OR rr.is_active
    ) sub;

    RETURN jsonb_build_object('recipients', v_rows, 'error', NULL);
END;
$fn$;

CREATE OR REPLACE FUNCTION public.set_report_recipient_alerts(
    p_recipient_id  uuid,
    p_alerts_on     boolean,
    p_actor_user_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $fn$
BEGIN
    IF p_recipient_id IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'error', 'p_recipient_id is required.');
    END IF;

    IF COALESCE(p_alerts_on, false) THEN
        UPDATE public.report_recipients
        SET alert_severity_floor   = CASE WHEN COALESCE(alert_severity_floor, 'none') = 'none'
                                          THEN COALESCE(NULLIF(alert_floor_before_off, 'none'), 'critical')
                                          ELSE alert_severity_floor END,
            alert_floor_before_off = NULL,
            updated_at = now(),
            updated_by = p_actor_user_id
        WHERE id = p_recipient_id;
    ELSE
        UPDATE public.report_recipients
        SET alert_floor_before_off = CASE WHEN COALESCE(alert_severity_floor, 'none') <> 'none'
                                          THEN alert_severity_floor
                                          ELSE alert_floor_before_off END,
            alert_severity_floor   = 'none',
            updated_at = now(),
            updated_by = p_actor_user_id
        WHERE id = p_recipient_id;
    END IF;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'error', 'Recipient not found.');
    END IF;

    RETURN jsonb_build_object('ok', true, 'error', NULL);
END;
$fn$;

-- Same grants as its sibling set_report_recipient_staff (20260825090000:396).
GRANT EXECUTE ON FUNCTION public.set_report_recipient_alerts(uuid, boolean, uuid) TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
