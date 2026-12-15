-- ============================================================================
-- Sending a grower statement no longer opens a "Raise the invoice" task (Henry, 15 Dec 2026)
-- ============================================================================
-- send_grower_statement used to call request_kernel_invoice, which opens a My Day task
-- ("Raise the invoice · batch") and WhatsApps the task holders. The statement already asks
-- the grower for their invoice, so that task asked staff to do the same thing twice.
-- Now: record the invoice request and move the batch to Invoice Requested, with no task and
-- no nudge. "Ask for invoice only" on Batch stages still uses request_kernel_invoice (unchanged).
-- Also closes any such task already opened for a batch whose statement was sent.

CREATE OR REPLACE FUNCTION public.send_grower_statement(p_kernel_id uuid, p_channels text[], p_user_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_st jsonb := public._kernel_stage(p_kernel_id);
    v_ch text[];
    v_r  jsonb;
BEGIN
    IF NOT public.portal_actor_sees_prices() OR NOT public.portal_actor_can('grower_statement.approve') THEN
        RETURN jsonb_build_object('success', false, 'error', 'Only Mike, Pete, Joslyn and admins can send grower statements.');
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.grower_statements WHERE kernel_id = p_kernel_id) THEN
        RETURN jsonb_build_object('success', false, 'error', 'Approve the statement first.');
    END IF;
    IF (v_st ->> 'stage_no')::int < 7 THEN
        RETURN jsonb_build_object('success', false, 'error',
            'Send it once the batch is transferred to stock (this batch is at ' || (v_st ->> 'stage') || ').');
    END IF;
    SELECT array_agg(DISTINCT x) INTO v_ch FROM unnest(COALESCE(p_channels, '{}')) x WHERE x IN ('email', 'whatsapp', 'other');
    IF v_ch IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'Say how it was sent (email, WhatsApp or other).');
    END IF;
    UPDATE public.grower_statements
       SET sent_at = COALESCE(sent_at, now()), sent_by = COALESCE(sent_by, p_user_id),
           sent_by_name = COALESCE(sent_by_name, public._gs_user_name(p_user_id)),
           sent_channels = ARRAY(SELECT DISTINCT unnest(COALESCE(sent_channels, '{}') || v_ch)), updated_at = now()
     WHERE kernel_id = p_kernel_id;
    -- The statement itself asks the grower for their invoice, so record the request and move the stage,
    -- but open no "Raise the invoice" task and send no WhatsApp nudge (that would ask staff to do it twice).
    IF (v_st ->> 'stage_no')::int = 7 THEN
        INSERT INTO public.kernel_invoice_requests (kernel_id, requested_at, requested_by, note)
        VALUES (p_kernel_id, now(), p_user_id, 'Statement sent to the grower; waiting for their invoice')
        ON CONFLICT (kernel_id) DO UPDATE SET requested_at = now(), requested_by = EXCLUDED.requested_by, note = EXCLUDED.note,
            invoiced_at = NULL, invoiced_by = NULL, invoice_ref = NULL, cancelled_at = NULL, cancelled_by = NULL, legacy = false;
        PERFORM public._close_tasks('invoice_request', 'invoice:' || p_kernel_id);
        PERFORM public._kernel_stage_sync(p_kernel_id, p_user_id, 'Statement sent to the grower; waiting for their invoice');
        v_r := jsonb_build_object('success', true);
    END IF;
    RETURN jsonb_build_object('success', true, 'invoice_requested', COALESCE((v_r ->> 'success')::boolean, false));
END;
$$;

-- Tasks already opened by a sent statement: close them.
SELECT public._close_tasks('invoice_request', 'invoice:' || g.kernel_id)
  FROM public.grower_statements g
 WHERE g.sent_at IS NOT NULL;
