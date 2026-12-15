-- ============================================================================
-- Report links keep working once a message is delivered / read (15 Dec 2026)
--
-- Delivery receipts (wa-delivery-receipts) move report_deliveries.status from 'sent' to 'delivered'
-- and 'read'. Two readers still looked for status = 'sent' only:
--   get_latest_published_report_for_phone  -> "View report" / "Latest report" on WhatsApp answered
--                                            "no published report" as soon as the message was read
--   period_report_already_sent             -> the Monday / 1st-of-month broadcast would send a report
--                                            again once the first send had been read
-- Both now count 'sent', 'delivered' and 'read'. Bodies are the live definitions (identical on dev
-- and prod) with only that condition changed. Idempotent.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.get_latest_published_report_for_phone(p_phone text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_key  text := public.chat_normalize_phone(p_phone);
    v_row  record;
    v_code record;
BEGIN
    IF v_key IS NULL THEN
        RETURN jsonb_build_object('found', false);
    END IF;

    SELECT ri.id, ri.period_type, ri.period_start, ri.published_at
    INTO v_row
    FROM public.report_deliveries d
    JOIN public.report_instances ri ON ri.id = d.report_instance_id
    WHERE d.status IN ('sent', 'delivered', 'read')
      AND public.chat_normalize_phone(d.phone) = v_key
      AND ri.status = 'published'
    ORDER BY ri.published_at DESC NULLS LAST
    LIMIT 1;

    IF v_row IS NULL THEN
        RETURN jsonb_build_object('found', false);
    END IF;

    SELECT * INTO v_code FROM public.mint_report_link_code(v_row.id, 7, NULL);

    IF v_code.success <> 1 THEN
        RETURN jsonb_build_object('found', false, 'error', v_code.error);
    END IF;

    RETURN jsonb_build_object(
        'found',        true,
        'period_label', public.report_period_label(v_row.period_type, v_row.period_start),
        'published_at', v_row.published_at,
        'link_code',    v_code.code,
        'expires_at',   v_code.expires_at
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.period_report_already_sent(p_report_instance_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
    SELECT EXISTS (
        SELECT 1 FROM public.report_deliveries d
        WHERE d.report_instance_id = p_report_instance_id
          AND d.status IN ('sent', 'delivered', 'read')
          AND d.message_kind = 'template'
    );
$function$;

NOTIFY pgrst, 'reload schema';
