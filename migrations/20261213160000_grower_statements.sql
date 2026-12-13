-- ============================================================================
-- Grower statements: batch report, approval, "results ready", invoice received, pay date (step 3, 13 Dec 2026).
--
-- WHY. Mike (11 Dec 2026): when a batch is completed (external labs passed, transferred to finished goods)
-- the grower gets a batch report: receiving date, batch, moisture, WNIS delivered, TKR, SKR / USK %, price
-- per kg, kg and excl-VAT amount per style, SAMAC levy, VAT, total. Today it is emailed as a PDF; the grower
-- is also told the results are ready and replies with an invoice; we tick "invoice received" or attach it,
-- and pay 30 days from the invoice. Only the final amount is shared, after completion.
-- Henry (13 Dec 2026): Mike, Pete or Joslyn approves a statement before it goes.
--
-- How it fits the batch stages that already exist (20261127210000):
--   stage 6 Cleared for Transfer   the statement can be previewed and approved (job card approved, labs passed)
--   stage 7 Request Invoice        "Send to grower": records how it was sent and asks for the invoice
--                                  (request_kernel_invoice, unchanged: My Day task + WhatsApp nudge)
--   stage 8 Invoice Requested      "Invoice received": ref, invoice date, the file -> pay due = date + 30 days
--                                  (mark_kernel_invoiced, unchanged) -> stage 9 Completed
--   then                           "Paid" (date) closes it.
-- Approving freezes the figures (snapshot), so a later change to the scale, levy or job card does not
-- change what the grower was sent. Re-opening an approved statement (before it is sent) is allowed.
--
-- Figures (UNCONFIRMED definitions, asked Mike 13 Dec): from the approved job card.
--   sound kernel kg = registry 'sound_kernel' styles (7/8 is butter, not counted) - _grower_pay_for_delivery
--   TKR % = all kernel (sound + butter + oil kernel) / WNIS;  USK % = TKR - SKR
--   moisture = the intake ziplock moisture result
--   VAT = vat_rate (setting, 15 %) on the subtotal when the grower is VAT registered (has a VAT number on
--   Contacts unless changed on the statement).
--
-- Adds: costing_settings vat_rate, grower_pay_days; action grower_statement.approve (super_user, admin,
-- Procurement Lead, Sales Exec, Palladium Manager); grower_statements; _grower_statement_build;
-- get_grower_statement, approve_grower_statement, reopen_grower_statement, send_grower_statement,
-- record_grower_invoice, mark_grower_paid, list_grower_statements.
-- Looking needs "see costs and prices" (portal_actor_sees_prices); changing needs grower_statement.approve.
--
-- Idempotent. Needs 20261127210000, 20261213120000, 20261202130000 (portal_actor_can).
-- ============================================================================

INSERT INTO public.costing_settings (key, value) VALUES ('vat_rate', '15'::jsonb), ('grower_pay_days', '30'::jsonb)
ON CONFLICT (key) DO NOTHING;

INSERT INTO public.actions (key, module, label, description) VALUES
    ('grower_statement.approve', 'Kernel', 'Approve and send grower statements',
     'Approve a batch''s grower statement, send it, record the grower''s invoice and payment.')
ON CONFLICT (key) DO NOTHING;
INSERT INTO public.role_actions (role_id, action_id, value)
SELECT r.id, a.id, 'true'
FROM public.roles r CROSS JOIN public.actions a
WHERE a.key = 'grower_statement.approve'
  AND r.role_name IN ('super_user', 'admin', 'Procurement Lead', 'Sales Exec', 'Palladium Manager')
ON CONFLICT (role_id, action_id) DO UPDATE SET value = 'true';

CREATE TABLE IF NOT EXISTS public.grower_statements (
    kernel_id            uuid PRIMARY KEY REFERENCES public.kernel(id),
    snapshot             jsonb NOT NULL,
    approved_at          timestamptz NOT NULL DEFAULT now(),
    approved_by          uuid,
    approved_by_name     text,
    sent_at              timestamptz,
    sent_by              uuid,
    sent_by_name         text,
    sent_channels        text[],
    invoice_ref          text,
    invoice_date         date,
    invoice_documents    jsonb NOT NULL DEFAULT '[]'::jsonb,
    invoice_received_at  timestamptz,
    invoice_received_by  uuid,
    pay_due              date,
    paid_on              date,
    paid_by              uuid,
    updated_at           timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.grower_statements ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.grower_statements FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public._gs_user_name(p_user_id uuid)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
    SELECT COALESCE(NULLIF(btrim(COALESCE(u.first_name, '') || ' ' || COALESCE(u.last_name, '')), ''), u.email)
    FROM public.users u WHERE u.id = p_user_id;
$$;

-- ----------------------------------------------------------------------------
-- The statement, worked out now. p_vat: NULL = from the VAT number on Contacts.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._grower_statement_build(p_kernel_id uuid, p_vat boolean DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    k        record;
    c        record;
    g        jsonb;
    v_yield  jsonb;
    v_sound  text[];
    v_styles jsonb := '[]'::jsonb;
    v_all    numeric := 0;
    v_oil    numeric;
    v_price  numeric;
    v_fx     numeric;
    v_vat    boolean;
    v_rate   numeric := COALESCE((SELECT (value #>> '{}')::numeric FROM public.costing_settings WHERE key = 'vat_rate'), 15);
    v_sub    numeric;
    v_vatz   numeric;
    v_moist  numeric;
    r        record;
BEGIN
    SELECT kk.id, kk.supplier_id, b.batch_id AS batch, kk.grower_name, kk.job_card_data, kk.intake_data,
           COALESCE(kk.jobcard_approved, false) AS approved,
           COALESCE(kk.actual_wet_nis_kg, kk.wet_nis_received_kg) AS kg,
           COALESCE(kk.received_date, (kk.created_at AT TIME ZONE 'Africa/Johannesburg')::date) AS day
      INTO k
      FROM public.kernel kk LEFT JOIN public.batches b ON b.id = kk.batch_id
     WHERE kk.id = p_kernel_id;
    IF NOT FOUND THEN RETURN NULL; END IF;

    SELECT ct.id, COALESCE(NULLIF(ct.trading_name, ''), ct.company_name) AS name, ct.company_name, ct.supplier_number,
           NULLIF(btrim(ct.vat_number), '') AS vat_number,
           NULLIF(btrim(COALESCE(ct.primary_contact_email, ct.secondary_contact_email, '')), '') AS email,
           NULLIF(btrim(COALESCE(NULLIF(ct.primary_contact_mobile, ''), NULLIF(ct.primary_contact_phone, ''), NULLIF(ct.secondary_contact_mobile, ''), '')), '') AS phone,
           NULLIF(btrim(ct.primary_contact_name), '') AS contact
      INTO c FROM public.contacts ct WHERE ct.id = k.supplier_id;

    g := public._grower_pay_for_delivery(p_kernel_id);
    v_price := (g ->> 'price_per_kg_sound')::numeric;
    v_fx := CASE WHEN g ->> 'currency' = 'USD' THEN (g ->> 'fx_rate')::numeric ELSE 1 END;

    v_moist := CASE WHEN (k.intake_data #>> '{ziplock_sample,moisture_result}') ~ '^\s*[0-9]+(\.[0-9]+)?\s*$'
                    THEN (k.intake_data #>> '{ziplock_sample,moisture_result}')::numeric END;

    IF k.approved AND public.kernel_job_card_has_stock_quantities(k.job_card_data) THEN
        v_yield := public.kernel_yield_kg_from_job_card(k.job_card_data);
        SELECT array_agg(style_code) INTO v_sound FROM public.kernel_style_registry WHERE category = 'sound_kernel';
        FOR r IN SELECT y.key AS style, (y.value #>> '{}')::numeric AS kg
                   FROM jsonb_each(v_yield) y
                  WHERE jsonb_typeof(y.value) = 'number' AND (y.value #>> '{}')::numeric > 0
                  ORDER BY array_position(ARRAY['SP', '0', '1', '1S', '4L', '4S', '5', '5M', '6', '7/8', 'Butter High Oil', 'Butter Low Oil'], y.key) NULLS LAST, y.key
        LOOP
            v_all := v_all + r.kg;
            IF r.style = ANY (v_sound) THEN
                v_styles := v_styles || jsonb_build_object('style', r.style, 'kg', r.kg,
                    'amount_zar', CASE WHEN v_price IS NOT NULL AND v_fx IS NOT NULL THEN round(r.kg * v_price * v_fx, 2) END);
            END IF;
        END LOOP;
        v_oil := CASE WHEN (k.job_card_data ->> 'waste_oil_kernel_kg') ~ '^\s*[0-9]+(\.[0-9]+)?\s*$'
                      THEN (k.job_card_data ->> 'waste_oil_kernel_kg')::numeric ELSE 0 END;
        v_all := v_all + v_oil;
    END IF;

    v_vat := COALESCE(p_vat, c.vat_number IS NOT NULL);
    v_sub := (g ->> 'payout_excl_vat_zar')::numeric;
    v_vatz := CASE WHEN v_sub IS NOT NULL AND v_vat THEN round(v_sub * v_rate / 100, 2) WHEN v_sub IS NOT NULL THEN 0 END;

    RETURN jsonb_build_object(
        'kernel_id', k.id, 'batch', k.batch, 'received_date', k.day,
        'supplier', jsonb_build_object('id', c.id, 'name', COALESCE(c.name, k.grower_name), 'registered_name', c.company_name,
                                       'number', c.supplier_number, 'vat_number', c.vat_number, 'email', c.email, 'phone', c.phone,
                                       'contact', c.contact),
        'moisture_pct', v_moist,
        'wnis_kg', k.kg,
        'sound_kg', (g ->> 'sound_kg')::numeric,
        'skr_pct', (g ->> 'skr_pct')::numeric,
        'tkr_pct', CASE WHEN v_all > 0 AND k.kg > 0 THEN round(v_all / k.kg * 100, 2) END,
        'usk_pct', CASE WHEN v_all > 0 AND k.kg > 0 AND (g ->> 'skr_pct') IS NOT NULL THEN round(v_all / k.kg * 100 - (g ->> 'skr_pct')::numeric, 2) END,
        'styles', v_styles,
        'scale_name', g ->> 'scale_name', 'currency', g ->> 'currency', 'fx_rate', (g ->> 'fx_rate')::numeric,
        'band_from_pct', (g ->> 'band_from_pct')::numeric, 'price_per_kg', v_price,
        'amount_excl_vat_zar', (g ->> 'gross_zar')::numeric,
        'deductions', COALESCE(g -> 'deductions', '[]'::jsonb),
        'deductions_zar', (g ->> 'deductions_zar')::numeric,
        'subtotal_zar', v_sub,
        'vat_registered', v_vat, 'vat_rate', v_rate, 'vat_zar', v_vatz,
        'total_zar', CASE WHEN v_sub IS NOT NULL THEN v_sub + v_vatz END,
        'basis', g ->> 'basis', 'is_final', COALESCE((g ->> 'is_final')::boolean, false),
        'missing', CASE WHEN NOT (k.approved AND public.kernel_job_card_has_stock_quantities(k.job_card_data)) THEN 'job_card'
                        ELSE g ->> 'missing' END,
        'worked_out_at', now());
END;
$$;

-- ----------------------------------------------------------------------------
-- Read one: the frozen snapshot once approved, else worked out now; plus where it stands.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_grower_statement(p_kernel_id uuid, p_vat boolean DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    s    record;
    v_st jsonb;
    v_ir record;
BEGIN
    IF NOT public.portal_actor_sees_prices() THEN
        RETURN jsonb_build_object('success', false, 'error', 'Grower statements need the "See costs and prices" setting.');
    END IF;
    v_st := public._kernel_stage(p_kernel_id);
    IF v_st IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'Batch not found.'); END IF;
    SELECT * INTO s FROM public.grower_statements WHERE kernel_id = p_kernel_id;
    SELECT * INTO v_ir FROM public.kernel_invoice_requests WHERE kernel_id = p_kernel_id AND cancelled_at IS NULL;
    RETURN jsonb_build_object(
        'success', true,
        'statement', CASE WHEN s.kernel_id IS NOT NULL THEN s.snapshot ELSE public._grower_statement_build(p_kernel_id, p_vat) END,
        'stage', v_st,
        'approved', s.kernel_id IS NOT NULL,
        'approved_at', s.approved_at, 'approved_by_name', s.approved_by_name,
        'sent_at', s.sent_at, 'sent_by_name', s.sent_by_name, 'sent_channels', to_jsonb(s.sent_channels),
        'invoice_ref', COALESCE(s.invoice_ref, v_ir.invoice_ref), 'invoice_date', s.invoice_date,
        'invoice_documents', COALESCE(s.invoice_documents, '[]'::jsonb), 'invoice_received_at', COALESCE(s.invoice_received_at, v_ir.invoiced_at),
        'pay_due', s.pay_due, 'paid_on', s.paid_on,
        'pay_days', COALESCE((SELECT (value #>> '{}')::int FROM public.costing_settings WHERE key = 'grower_pay_days'), 30),
        'can_approve', public.portal_actor_can('grower_statement.approve'));
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_grower_statement(p_kernel_id uuid, p_vat boolean DEFAULT NULL, p_user_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_st   jsonb := public._kernel_stage(p_kernel_id);
    v_snap jsonb;
BEGIN
    IF NOT public.portal_actor_sees_prices() OR NOT public.portal_actor_can('grower_statement.approve') THEN
        RETURN jsonb_build_object('success', false, 'error', 'Only Mike, Pete, Joslyn and admins can approve grower statements.');
    END IF;
    IF v_st IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'Batch not found.'); END IF;
    IF (v_st ->> 'stage_no')::int < 6 THEN
        RETURN jsonb_build_object('success', false, 'error',
            'The statement can be approved once the lab has cleared the batch (this batch is at ' || (v_st ->> 'stage') || ').');
    END IF;
    IF EXISTS (SELECT 1 FROM public.grower_statements WHERE kernel_id = p_kernel_id) THEN
        RETURN jsonb_build_object('success', false, 'error', 'This statement is already approved.');
    END IF;
    v_snap := public._grower_statement_build(p_kernel_id, p_vat);
    IF v_snap ->> 'missing' = 'job_card' THEN
        RETURN jsonb_build_object('success', false, 'error', 'Approve the job card first: the statement uses its figures.');
    ELSIF v_snap ->> 'missing' = 'no_scale' THEN
        RETURN jsonb_build_object('success', false, 'error', 'There is no grower sliding scale for this delivery date. Add it in Costs settings > Grower pay.');
    ELSIF v_snap ->> 'missing' IS NOT NULL OR (v_snap ->> 'total_zar') IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'The amount cannot be worked out yet (no sound kernel or no price).');
    END IF;
    INSERT INTO public.grower_statements (kernel_id, snapshot, approved_at, approved_by, approved_by_name)
    VALUES (p_kernel_id, v_snap, now(), p_user_id, public._gs_user_name(p_user_id));
    RETURN jsonb_build_object('success', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.reopen_grower_statement(p_kernel_id uuid, p_user_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
    IF NOT public.portal_actor_sees_prices() OR NOT public.portal_actor_can('grower_statement.approve') THEN
        RETURN jsonb_build_object('success', false, 'error', 'Only Mike, Pete, Joslyn and admins can change grower statements.');
    END IF;
    IF EXISTS (SELECT 1 FROM public.grower_statements WHERE kernel_id = p_kernel_id AND sent_at IS NOT NULL) THEN
        RETURN jsonb_build_object('success', false, 'error', 'It has already been sent to the grower, so it stays as sent.');
    END IF;
    DELETE FROM public.grower_statements WHERE kernel_id = p_kernel_id;
    RETURN jsonb_build_object('success', FOUND);
END;
$$;

-- Sent (by email / WhatsApp from the person's own phone or mail): record it and ask for the invoice.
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
    IF (v_st ->> 'stage_no')::int = 7 THEN
        v_r := public.request_kernel_invoice(p_kernel_id, 'Statement sent to the grower; waiting for their invoice', p_user_id);
    END IF;
    RETURN jsonb_build_object('success', true, 'invoice_requested', COALESCE((v_r ->> 'success')::boolean, false));
END;
$$;

-- The grower's invoice came back. Pay due = invoice date + grower_pay_days. Moves the batch to Completed.
CREATE OR REPLACE FUNCTION public.record_grower_invoice(p_kernel_id uuid, p_invoice_ref text, p_invoice_date date,
                                                        p_documents jsonb DEFAULT '[]'::jsonb, p_user_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_st   jsonb := public._kernel_stage(p_kernel_id);
    v_ref  text := NULLIF(left(btrim(regexp_replace(COALESCE(p_invoice_ref, ''), '\s+', ' ', 'g')), 80), '');
    v_docs jsonb := COALESCE(p_documents, '[]'::jsonb);
    v_days int := COALESCE((SELECT (value #>> '{}')::int FROM public.costing_settings WHERE key = 'grower_pay_days'), 30);
    v_r    jsonb;
BEGIN
    IF NOT public.portal_actor_sees_prices() OR NOT public.portal_actor_can('grower_statement.approve') THEN
        RETURN jsonb_build_object('success', false, 'error', 'Only Mike, Pete, Joslyn and admins can record grower invoices.');
    END IF;
    IF v_ref IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'Type the invoice number from the grower''s invoice.');
    END IF;
    IF p_invoice_date IS NULL OR p_invoice_date > public._sast_today() + 1 OR p_invoice_date < public._sast_today() - 400 THEN
        RETURN jsonb_build_object('success', false, 'error', 'Give the date on the invoice.');
    END IF;
    IF jsonb_typeof(v_docs) <> 'array' OR EXISTS (
        SELECT 1 FROM jsonb_array_elements(v_docs) d
        WHERE jsonb_typeof(d) <> 'object' OR NULLIF(btrim(COALESCE(d ->> 'file_id', '')), '') IS NULL
           OR (d ->> 'file_link' IS NOT NULL AND d ->> 'file_link' !~ '^https://')) THEN
        RETURN jsonb_build_object('success', false, 'error', 'The invoice file did not upload properly. Attach it again.');
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.grower_statements WHERE kernel_id = p_kernel_id AND sent_at IS NOT NULL) THEN
        RETURN jsonb_build_object('success', false, 'error', 'Send the statement to the grower first.');
    END IF;
    UPDATE public.grower_statements
       SET invoice_ref = v_ref, invoice_date = p_invoice_date,
           invoice_documents = (SELECT COALESCE(jsonb_agg(d), '[]'::jsonb) FROM (
                                   SELECT DISTINCT ON (d ->> 'file_id') d FROM jsonb_array_elements(invoice_documents || v_docs) d ORDER BY d ->> 'file_id') x),
           invoice_received_at = now(), invoice_received_by = p_user_id,
           pay_due = p_invoice_date + v_days, updated_at = now()
     WHERE kernel_id = p_kernel_id;
    IF (v_st ->> 'stage_no')::int = 8 THEN
        v_r := public.mark_kernel_invoiced(p_kernel_id, v_ref, p_user_id);
    END IF;
    RETURN jsonb_build_object('success', true, 'pay_due', p_invoice_date + v_days);
END;
$$;

CREATE OR REPLACE FUNCTION public.mark_grower_paid(p_kernel_id uuid, p_paid_on date, p_user_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
    IF NOT public.portal_actor_sees_prices() OR NOT public.portal_actor_can('grower_statement.approve') THEN
        RETURN jsonb_build_object('success', false, 'error', 'Only Mike, Pete, Joslyn and admins can mark growers paid.');
    END IF;
    IF p_paid_on IS NOT NULL AND (p_paid_on > public._sast_today() + 1 OR p_paid_on < public._sast_today() - 400) THEN
        RETURN jsonb_build_object('success', false, 'error', 'Give the date it was paid.');
    END IF;
    UPDATE public.grower_statements SET paid_on = p_paid_on, paid_by = CASE WHEN p_paid_on IS NULL THEN NULL ELSE p_user_id END, updated_at = now()
     WHERE kernel_id = p_kernel_id AND invoice_received_at IS NOT NULL;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'Record the grower''s invoice first.');
    END IF;
    RETURN jsonb_build_object('success', true);
END;
$$;

-- ----------------------------------------------------------------------------
-- The list (Kernel reports, supplier page): every batch from stage 6 on, newest first.
-- status: to_approve | to_send | awaiting_invoice | to_pay | paid
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.list_grower_statements(p_supplier_id uuid DEFAULT NULL, p_limit integer DEFAULT 200)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
BEGIN
    IF NOT public.portal_actor_sees_prices() THEN
        RETURN jsonb_build_object('success', false, 'error', 'Grower statements need the "See costs and prices" setting.');
    END IF;
    RETURN jsonb_build_object('success', true, 'today', public._sast_today(), 'rows', COALESCE((
        SELECT jsonb_agg(x ORDER BY (x ->> 'received_date') DESC NULLS LAST, x ->> 'batch' DESC)
        FROM (
            SELECT jsonb_build_object(
                'kernel_id', k.id, 'batch', b.batch_id, 'supplier_id', k.supplier_id,
                'supplier', COALESCE(NULLIF(ct.trading_name, ''), ct.company_name, k.grower_name),
                'received_date', COALESCE(k.received_date, (k.created_at AT TIME ZONE 'Africa/Johannesburg')::date),
                'stage_no', (st ->> 'stage_no')::int, 'stage', st ->> 'stage',
                'wnis_kg', COALESCE(s.snapshot ->> 'wnis_kg', NULL)::numeric,
                'skr_pct', (s.snapshot ->> 'skr_pct')::numeric,
                'total_zar', (s.snapshot ->> 'total_zar')::numeric,
                'approved', s.kernel_id IS NOT NULL, 'sent_at', s.sent_at, 'invoice_ref', s.invoice_ref,
                'invoice_date', s.invoice_date, 'pay_due', s.pay_due, 'paid_on', s.paid_on,
                'status', CASE WHEN s.kernel_id IS NULL THEN 'to_approve'
                               WHEN s.sent_at IS NULL THEN 'to_send'
                               WHEN s.invoice_received_at IS NULL THEN 'awaiting_invoice'
                               WHEN s.paid_on IS NULL THEN 'to_pay' ELSE 'paid' END) AS x
            FROM public.kernel k
            JOIN public.batches b ON b.id = k.batch_id
            LEFT JOIN public.contacts ct ON ct.id = k.supplier_id
            LEFT JOIN public.grower_statements s ON s.kernel_id = k.id
            CROSS JOIN LATERAL (SELECT public._kernel_stage(k.id) AS st) z
            WHERE COALESCE(k.is_active, true)
              AND (p_supplier_id IS NULL OR k.supplier_id = p_supplier_id)
              AND k.status::text IN ('qa', 'complete', 'completed')
              AND NOT COALESCE((SELECT ir.legacy FROM public.kernel_invoice_requests ir WHERE ir.kernel_id = k.id), false)
            ORDER BY COALESCE(k.received_date, (k.created_at AT TIME ZONE 'Africa/Johannesburg')::date) DESC
            LIMIT LEAST(GREATEST(COALESCE(p_limit, 200), 1), 500)) q
        WHERE (x ->> 'stage_no')::int >= 6 OR (x ->> 'approved')::boolean), '[]'::jsonb));
END;
$$;

REVOKE ALL ON FUNCTION public._grower_statement_build(uuid, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._gs_user_name(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_grower_statement(uuid, boolean) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.approve_grower_statement(uuid, boolean, uuid) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reopen_grower_statement(uuid, uuid) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.send_grower_statement(uuid, text[], uuid) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_grower_invoice(uuid, text, date, jsonb, uuid) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mark_grower_paid(uuid, date, uuid) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.list_grower_statements(uuid, integer) TO anon, authenticated, service_role;

INSERT INTO public.role_permissions (role_id, object_type, object_name, operation, allowed)
SELECT DISTINCT r.id, 'function', fn, 'EXECUTE', true
FROM public.roles r
CROSS JOIN unnest(ARRAY['get_grower_statement', 'approve_grower_statement', 'reopen_grower_statement', 'send_grower_statement',
                        'record_grower_invoice', 'mark_grower_paid', 'list_grower_statements']) AS fn
WHERE r.role_name IN ('super_user', 'admin', 'Procurement Lead', 'Sales Exec', 'Palladium Manager', 'Shareholder')
  AND NOT EXISTS (SELECT 1 FROM public.role_permissions x
                  WHERE x.role_id = r.id AND x.object_type = 'function' AND x.object_name = fn AND x.operation = 'EXECUTE');

NOTIFY pgrst, 'reload schema';
