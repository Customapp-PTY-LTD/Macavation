-- ============================================================================
-- Draft grower prices + 10 t alert on all oil material (Henry, 21 Dec 2026)
-- ============================================================================
-- Mike has not yet sent the season sliding scale or the SAMAC levy rate. Henry (21 Dec): put made-up
-- numbers on the live system so the grower pay flow can be used, change them later, but they must not
-- touch real figures. So:
--   grower_price_scales.is_draft, grower_deductions.is_draft (default false)
--   _grower_pay_for_delivery   + scale_draft, is_draft (scale or any applied deduction is draft)
--   _nut_price_for_delivery    a DRAFT scale is skipped: the batch falls through to the next price
--                              source, so Margins never use made-up prices
--   _grower_statement_build    + draft; approve_grower_statement refuses a draft (so it can't be sent)
--   get_costs_settings, save_grower_price_scale, save_grower_deduction  read / write is_draft
-- Oil plant alert (Henry, 21 Dec: "everything for oil"): the 10 t alert now counts oil kernel AND
-- cracker dust waiting (_oil_waiting.total_waiting_kg). Butter is not counted: it sits in packed stock
-- and is normally sold; it reaches the oil plant only when someone sends it.
--
-- Bodies copied from 20261213120000, 20261213140000, 20261213160000, 20261215101000 with only the
-- changes above. Grants unchanged (CREATE OR REPLACE keeps them).
-- Down: re-run those four migrations' versions of these functions; DROP COLUMN is_draft on both tables.
-- Idempotent.
-- ============================================================================

ALTER TABLE public.grower_price_scales ADD COLUMN IF NOT EXISTS is_draft boolean NOT NULL DEFAULT false;
ALTER TABLE public.grower_deductions   ADD COLUMN IF NOT EXISTS is_draft boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public._grower_pay_for_delivery(p_kernel_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    k        record;
    v_sound  text[];
    v_yield  jsonb;
    v_kg     numeric;
    v_sk     numeric;
    v_skr    numeric;
    v_basis  text := 'none';
    v_sample numeric;
    sc       record;
    v_bfrom  numeric;
    v_bprice numeric;
    v_fx     numeric;
    v_gross  numeric;
    v_ded    jsonb := '[]'::jsonb;
    v_dedz   numeric := 0;
    v_ddraft boolean := false;
    v_amt    numeric;
    d        record;
BEGIN
    SELECT kk.id, kk.supplier_id, b.batch_id AS batch, kk.job_card_data, kk.packing_data,
           COALESCE(kk.jobcard_approved, false) AS approved, kk.production_finished_at,
           COALESCE(kk.actual_wet_nis_kg, kk.wet_nis_received_kg) AS kg,
           COALESCE(kk.received_date, (kk.created_at AT TIME ZONE 'Africa/Johannesburg')::date) AS day
      INTO k
      FROM public.kernel kk LEFT JOIN public.batches b ON b.id = kk.batch_id
     WHERE kk.id = p_kernel_id;
    IF NOT FOUND THEN RETURN NULL; END IF;
    v_kg := k.kg;

    SELECT array_agg(style_code) INTO v_sound FROM public.kernel_style_registry WHERE category = 'sound_kernel';

    SELECT s.sample_skr_pct INTO v_sample
      FROM public.data_nis_intake s
     WHERE k.batch IS NOT NULL AND public._batch_key(s.batch_number) = public._batch_key(k.batch) AND s.sample_skr_pct IS NOT NULL
     ORDER BY s.received_date DESC NULLS LAST LIMIT 1;

    IF k.approved AND public.kernel_job_card_has_stock_quantities(k.job_card_data) THEN
        v_yield := public.kernel_yield_kg_from_job_card(k.job_card_data);
        v_basis := 'job_card';
    ELSIF k.production_finished_at IS NOT NULL AND jsonb_typeof(k.packing_data) = 'array' AND jsonb_array_length(k.packing_data) > 0 THEN
        v_yield := public.kernel_packing_yield_by_style(k.packing_data);
        v_basis := 'packed';
    END IF;
    IF v_yield IS NOT NULL THEN
        SELECT SUM(CASE WHEN jsonb_typeof(y.value) = 'number' THEN y.value::text::numeric ELSE 0 END) INTO v_sk
          FROM jsonb_each(v_yield) y WHERE y.key = ANY (v_sound);
        IF COALESCE(v_sk, 0) <= 0 THEN v_yield := NULL; v_basis := 'none'; v_sk := NULL; END IF;
    END IF;
    IF v_yield IS NULL AND v_sample IS NOT NULL AND v_kg > 0 THEN
        v_sk := round(v_kg * v_sample / 100, 2);
        v_basis := 'sample';
    END IF;
    v_skr := CASE WHEN v_sk IS NOT NULL AND v_kg > 0 THEN round(v_sk / v_kg * 100, 2) END;

    SELECT g.* INTO sc FROM public.grower_price_scales g
     WHERE g.is_active AND public._transport_rate_status(g.valid_from, g.valid_to, k.day) = 'current'
     ORDER BY g.valid_from DESC LIMIT 1;

    IF sc.id IS NOT NULL AND v_skr IS NOT NULL THEN
        SELECT x.from_pct, x.price_per_kg INTO v_bfrom, v_bprice FROM public._grower_band(sc.bands, v_skr) x;
    END IF;
    v_fx := CASE WHEN sc.currency = 'USD' THEN sc.fx_rate ELSE 1 END;
    IF v_bprice IS NOT NULL AND v_fx IS NOT NULL THEN
        v_gross := round(v_sk * v_bprice * v_fx, 2);
        FOR d IN SELECT g.* FROM public.grower_deductions g
                  WHERE g.is_active AND public._transport_rate_status(g.valid_from, g.valid_to, k.day) = 'current'
                  ORDER BY g.label
        LOOP
            v_amt := round(CASE d.basis WHEN 'pct_of_amount' THEN v_gross * d.rate / 100
                                        WHEN 'per_kg_sound'  THEN v_sk * d.rate
                                        ELSE COALESCE(v_kg, 0) * d.rate END, 2);
            v_dedz := v_dedz + v_amt;
            v_ddraft := v_ddraft OR d.is_draft;
            v_ded := v_ded || jsonb_build_object('label', d.label, 'basis', d.basis, 'rate', d.rate, 'amount_zar', v_amt, 'is_draft', d.is_draft);
        END LOOP;
    END IF;

    RETURN jsonb_build_object(
        'kernel_id', k.id, 'batch', k.batch, 'delivery_date', k.day,
        'wet_kg', v_kg, 'sound_kg', v_sk, 'skr_pct', v_skr, 'sample_skr_pct', v_sample, 'basis', v_basis,
        'is_final', v_basis = 'job_card',
        'scale_id', sc.id, 'scale_name', sc.name, 'currency', sc.currency, 'fx_rate', CASE WHEN sc.currency = 'USD' THEN sc.fx_rate END,
        'scale_draft', COALESCE(sc.is_draft, false), 'is_draft', COALESCE(sc.is_draft, false) OR v_ddraft,
        'band_from_pct', v_bfrom, 'price_per_kg_sound', v_bprice,
        'gross_zar', v_gross, 'deductions', v_ded, 'deductions_zar', CASE WHEN v_gross IS NOT NULL THEN v_dedz END,
        'payout_excl_vat_zar', CASE WHEN v_gross IS NOT NULL THEN v_gross - v_dedz END,
        'missing', CASE WHEN sc.id IS NULL THEN 'no_scale' WHEN v_skr IS NULL THEN 'no_yield' WHEN v_gross IS NULL THEN 'no_price' END);
END;
$$;

CREATE OR REPLACE FUNCTION public._nut_price_for_delivery(p_kernel_id uuid)
RETURNS TABLE (price_per_kg numeric, source text, is_final boolean, price_id uuid, kg numeric, nut_cost_zar numeric, delivery_date date)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    k       record;
    s       jsonb;
    v_day   date;
    v_price numeric;
    v_id    uuid;
    v_final boolean;
    g       jsonb;
BEGIN
    SELECT kk.id, kk.supplier_id, COALESCE(kk.actual_wet_nis_kg, kk.wet_nis_received_kg) AS kg,
           COALESCE(kk.received_date, (kk.created_at AT TIME ZONE 'Africa/Johannesburg')::date) AS day
      INTO k
      FROM public.kernel kk WHERE kk.id = p_kernel_id;
    IF NOT FOUND THEN RETURN; END IF;
    v_day := k.day;

    FOR s IN SELECT e FROM jsonb_array_elements(
                 COALESCE((SELECT value FROM public.costing_settings WHERE key = 'nut_price_sources'), '[]'::jsonb)) AS t(e)
    LOOP
        CONTINUE WHEN COALESCE((s ->> 'on')::boolean, true) IS NOT TRUE;
        v_price := NULL; v_id := NULL; v_final := false;
        IF s ->> 'source' = 'delivery' THEN
            SELECT d.price_per_kg, d.is_final INTO v_price, v_final FROM public.delivery_nut_prices d WHERE d.kernel_id = k.id;
        ELSIF s ->> 'source' = 'sliding_scale' THEN
            g := public._grower_pay_for_delivery(k.id);
            -- A draft scale (made-up prices) never reaches the cost: fall through to the next source.
            IF (g ->> 'gross_zar') IS NOT NULL AND NOT COALESCE((g ->> 'scale_draft')::boolean, false) THEN
                RETURN QUERY SELECT CASE WHEN k.kg > 0 THEN round((g ->> 'gross_zar')::numeric / k.kg, 4) END,
                                    'sliding_scale'::text, COALESCE((g ->> 'is_final')::boolean, false),
                                    (g ->> 'scale_id')::uuid, k.kg, (g ->> 'gross_zar')::numeric, v_day;
                RETURN;
            END IF;
        ELSIF s ->> 'source' IN ('contract', 'supplier_list', 'season_default') THEN
            -- Current on the delivery day; latest valid_from wins (as _transport_sheet_rate).
            SELECT n.price_per_kg, n.id INTO v_price, v_id
              FROM public.nut_prices n
             WHERE n.is_active AND n.kind = s ->> 'source'
               AND (n.kind = 'season_default' OR n.supplier_id = k.supplier_id)
               AND public._transport_rate_status(n.valid_from, n.valid_to, v_day) = 'current'
             ORDER BY n.valid_from DESC
             LIMIT 1;
        END IF;
        IF v_price IS NOT NULL THEN
            RETURN QUERY SELECT v_price, s ->> 'source', COALESCE(v_final, false), v_id, k.kg,
                                CASE WHEN k.kg IS NOT NULL THEN round(v_price * k.kg, 2) END, v_day;
            RETURN;
        END IF;
    END LOOP;
    RETURN QUERY SELECT NULL::numeric, 'none'::text, false, NULL::uuid, k.kg, NULL::numeric, v_day;
END;
$$;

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
        'draft', COALESCE((g ->> 'is_draft')::boolean, false),
        'basis', g ->> 'basis', 'is_final', COALESCE((g ->> 'is_final')::boolean, false),
        'missing', CASE WHEN NOT (k.approved AND public.kernel_job_card_has_stock_quantities(k.job_card_data)) THEN 'job_card'
                        ELSE g ->> 'missing' END,
        'worked_out_at', now());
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
    ELSIF COALESCE((v_snap ->> 'draft')::boolean, false) THEN
        RETURN jsonb_build_object('success', false, 'error', 'This statement uses DRAFT grower prices or a DRAFT levy. Put in the real numbers and untick Draft in Costs settings > Grower pay, then approve.');
    ELSIF v_snap ->> 'missing' IS NOT NULL OR (v_snap ->> 'total_zar') IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'The amount cannot be worked out yet (no sound kernel or no price).');
    END IF;
    INSERT INTO public.grower_statements (kernel_id, snapshot, approved_at, approved_by, approved_by_name)
    VALUES (p_kernel_id, v_snap, now(), p_user_id, public._gs_user_name(p_user_id));
    RETURN jsonb_build_object('success', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.get_costs_settings()
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_today date := public._sast_today();
BEGIN
    IF NOT public.portal_actor_sees_margins() THEN
        RETURN jsonb_build_object('success', false, 'error', 'Costs and margins need the "See costs and margins" setting.');
    END IF;
    RETURN jsonb_build_object(
        'success', true, 'today', v_today,
        'sources', COALESCE((SELECT value FROM public.costing_settings WHERE key = 'nut_price_sources'), '[]'::jsonb),
        'nut_prices', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                       'id', n.id, 'kind', n.kind, 'supplier_id', n.supplier_id,
                       'supplier_name', COALESCE(NULLIF(c.trading_name, ''), c.company_name),
                       'price_per_kg', n.price_per_kg, 'valid_from', n.valid_from, 'valid_to', n.valid_to, 'notes', n.notes,
                       'status', public._transport_rate_status(n.valid_from, n.valid_to, v_today))
                   ORDER BY n.kind, COALESCE(NULLIF(c.trading_name, ''), c.company_name) NULLS FIRST, n.valid_from DESC)
            FROM (SELECT * FROM public.nut_prices WHERE is_active ORDER BY valid_from DESC LIMIT 2000) n
            LEFT JOIN public.contacts c ON c.id = n.supplier_id), '[]'::jsonb),
        'suppliers', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name) ORDER BY x.name)
            FROM (SELECT c.id, COALESCE(NULLIF(c.trading_name, ''), c.company_name) AS name
                  FROM public.contacts c
                  WHERE c.deleted_at IS NULL AND c.contact_type IN ('nis_supplier', 'supplier', 'both')
                  ORDER BY 2 LIMIT 1000) x), '[]'::jsonb),
        'categories', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                       'id', g.id, 'key', g.key, 'label', g.label, 'plants', to_jsonb(g.plants),
                       'kernel_basis', g.kernel_basis, 'oil_basis', g.oil_basis, 'shared_basis', g.shared_basis,
                       'budget_metric_key', g.budget_metric_key, 'display_order', g.display_order, 'is_active', g.is_active)
                   ORDER BY g.is_active DESC, g.display_order, g.label)
            FROM public.cost_categories g), '[]'::jsonb),
        'transfer_prices', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                       'id', t.id, 'material', t.material, 'price_per_kg', t.price_per_kg,
                       'valid_from', t.valid_from, 'valid_to', t.valid_to, 'notes', t.notes,
                       'status', public._transport_rate_status(t.valid_from, t.valid_to, v_today))
                   ORDER BY t.material, t.valid_from DESC)
            FROM public.transfer_prices t WHERE t.is_active), '[]'::jsonb),
        'margin_floors', COALESCE((SELECT jsonb_object_agg(m.product, m.min_margin_pct) FROM public.margin_floors m), '{}'::jsonb),
        'grower_scales', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                       'id', g.id, 'name', g.name, 'currency', g.currency, 'fx_rate', g.fx_rate,
                       'valid_from', g.valid_from, 'valid_to', g.valid_to, 'bands', g.bands, 'notes', g.notes, 'is_draft', g.is_draft,
                       'status', public._transport_rate_status(g.valid_from, g.valid_to, v_today))
                   ORDER BY g.valid_from DESC)
            FROM public.grower_price_scales g WHERE g.is_active), '[]'::jsonb),
        'grower_deductions', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                       'id', d.id, 'label', d.label, 'basis', d.basis, 'rate', d.rate,
                       'valid_from', d.valid_from, 'valid_to', d.valid_to, 'notes', d.notes, 'is_draft', d.is_draft,
                       'status', public._transport_rate_status(d.valid_from, d.valid_to, v_today))
                   ORDER BY d.label, d.valid_from DESC)
            FROM public.grower_deductions d WHERE d.is_active), '[]'::jsonb),
        'kernel_cost_split', COALESCE((SELECT value #>> '{}' FROM public.costing_settings WHERE key = 'kernel_cost_split'), 'sales_value'),
        'sound_styles', COALESCE((SELECT jsonb_agg(style_code ORDER BY style_code) FROM public.kernel_style_registry WHERE category = 'sound_kernel'), '[]'::jsonb));
END;
$$;

CREATE OR REPLACE FUNCTION public.save_grower_price_scale(p_id uuid, p_data jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_name  text := public._blank_null(p_data ->> 'name');
    v_cur   text := COALESCE(NULLIF(p_data ->> 'currency', ''), 'ZAR');
    v_fx    numeric;
    v_from  date;
    v_to    date;
    v_bands jsonb;
    v_n     int;
    v_id    uuid;
    v_draft boolean := COALESCE((p_data ->> 'is_draft')::boolean, false);
BEGIN
    IF NOT public.portal_actor_sees_margins() THEN
        RETURN jsonb_build_object('success', false, 'error', 'You do not have permission to change costs.');
    END IF;
    IF NOT public.portal_actor_can('costs.edit') THEN
        RETURN jsonb_build_object('success', false, 'error', 'Only Procurement and admins can change costs.');
    END IF;
    IF p_data IS NULL OR jsonb_typeof(p_data) <> 'object' THEN
        RETURN jsonb_build_object('success', false, 'error', 'Nothing to save.');
    END IF;
    IF v_name IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'Give the scale a name, e.g. 2027 season.');
    END IF;
    IF v_cur NOT IN ('ZAR', 'USD') THEN
        RETURN jsonb_build_object('success', false, 'error', 'Choose rand or US dollar.');
    END IF;
    BEGIN
        v_fx   := NULLIF(p_data ->> 'fx_rate', '')::numeric;
        v_from := COALESCE(NULLIF(p_data ->> 'valid_from', '')::date, public._sast_today());
        v_to   := NULLIF(p_data ->> 'valid_to', '')::date;
    EXCEPTION WHEN OTHERS THEN
        RETURN jsonb_build_object('success', false, 'error', 'Check the dates and the exchange rate.');
    END;
    IF v_cur = 'USD' AND (v_fx IS NULL OR v_fx <= 0) THEN
        RETURN jsonb_build_object('success', false, 'error', 'A US dollar scale needs the exchange rate (rand per US dollar).');
    END IF;
    IF v_to IS NOT NULL AND v_to < v_from THEN
        RETURN jsonb_build_object('success', false, 'error', 'Valid to cannot be before valid from.');
    END IF;
    IF jsonb_typeof(p_data -> 'bands') <> 'array' OR jsonb_array_length(p_data -> 'bands') = 0 THEN
        RETURN jsonb_build_object('success', false, 'error', 'Add at least one band.');
    END IF;
    IF jsonb_array_length(p_data -> 'bands') > 100 THEN
        RETURN jsonb_build_object('success', false, 'error', 'A scale can have up to 100 bands.');
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_data -> 'bands') b
               WHERE NOT ((b ->> 'from_pct') ~ '^\s*[0-9]+(\.[0-9]+)?\s*$' AND (b ->> 'price_per_kg') ~ '^\s*[0-9]+(\.[0-9]+)?\s*$')
                  OR (b ->> 'from_pct')::numeric > 100) THEN
        RETURN jsonb_build_object('success', false, 'error', 'Every band needs an SKR % from 0 to 100 and a price of zero or more.');
    END IF;
    SELECT jsonb_agg(jsonb_build_object('from_pct', round(f, 2), 'price_per_kg', round(p, 4)) ORDER BY f),
           count(*) - count(DISTINCT round(f, 2))
      INTO v_bands, v_n
      FROM (SELECT (b ->> 'from_pct')::numeric AS f, (b ->> 'price_per_kg')::numeric AS p FROM jsonb_array_elements(p_data -> 'bands') b) x;
    IF v_n > 0 THEN
        RETURN jsonb_build_object('success', false, 'error', 'Two bands start at the same SKR %.');
    END IF;
    IF (v_bands -> 0 ->> 'from_pct')::numeric <> 0 THEN
        RETURN jsonb_build_object('success', false, 'error', 'The first band must start at 0 % so every batch gets a price.');
    END IF;
    IF EXISTS (SELECT 1 FROM public.grower_price_scales WHERE is_active AND valid_from = v_from AND id IS DISTINCT FROM p_id) THEN
        RETURN jsonb_build_object('success', false, 'error', 'There is already a scale starting on that day. Change that one instead.');
    END IF;
    IF p_id IS NULL THEN
        INSERT INTO public.grower_price_scales (name, currency, fx_rate, valid_from, valid_to, bands, notes, is_draft, created_by, updated_by)
        VALUES (v_name, v_cur, CASE WHEN v_cur = 'USD' THEN round(v_fx, 4) END, v_from, v_to, v_bands,
                public._blank_null(p_data ->> 'notes'), v_draft, public._costs_actor(), public._costs_actor())
        RETURNING id INTO v_id;
    ELSE
        UPDATE public.grower_price_scales
           SET name = v_name, currency = v_cur, fx_rate = CASE WHEN v_cur = 'USD' THEN round(v_fx, 4) END,
               valid_from = v_from, valid_to = v_to, bands = v_bands, notes = public._blank_null(p_data ->> 'notes'), is_draft = v_draft,
               updated_by = public._costs_actor(), updated_at = now()
         WHERE id = p_id AND is_active
        RETURNING id INTO v_id;
        IF v_id IS NULL THEN
            RETURN jsonb_build_object('success', false, 'error', 'That scale was not found.');
        END IF;
    END IF;
    RETURN jsonb_build_object('success', true, 'id', v_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.save_grower_deduction(p_id uuid, p_data jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_label text := public._blank_null(p_data ->> 'label');
    v_basis text := p_data ->> 'basis';
    v_rate  numeric;
    v_from  date;
    v_to    date;
    v_id    uuid;
    v_draft boolean := COALESCE((p_data ->> 'is_draft')::boolean, false);
BEGIN
    IF NOT public.portal_actor_sees_margins() THEN
        RETURN jsonb_build_object('success', false, 'error', 'You do not have permission to change costs.');
    END IF;
    IF NOT public.portal_actor_can('costs.edit') THEN
        RETURN jsonb_build_object('success', false, 'error', 'Only Procurement and admins can change costs.');
    END IF;
    IF v_label IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'Name the deduction, e.g. SAMAC levy.');
    END IF;
    IF COALESCE(v_basis, '') NOT IN ('pct_of_amount', 'per_kg_sound', 'per_kg_nis') THEN
        RETURN jsonb_build_object('success', false, 'error', 'Choose how it is worked out.');
    END IF;
    BEGIN
        v_rate := NULLIF(p_data ->> 'rate', '')::numeric;
        v_from := COALESCE(NULLIF(p_data ->> 'valid_from', '')::date, public._sast_today());
        v_to   := NULLIF(p_data ->> 'valid_to', '')::date;
    EXCEPTION WHEN OTHERS THEN
        RETURN jsonb_build_object('success', false, 'error', 'Check the rate and the dates.');
    END;
    IF v_rate IS NULL OR v_rate < 0 OR (v_basis = 'pct_of_amount' AND v_rate > 100) THEN
        RETURN jsonb_build_object('success', false, 'error', 'The rate must be zero or more (a % at most 100).');
    END IF;
    IF v_to IS NOT NULL AND v_to < v_from THEN
        RETURN jsonb_build_object('success', false, 'error', 'Valid to cannot be before valid from.');
    END IF;
    IF p_id IS NULL THEN
        INSERT INTO public.grower_deductions (label, basis, rate, valid_from, valid_to, notes, is_draft, created_by, updated_by)
        VALUES (v_label, v_basis, round(v_rate, 4), v_from, v_to, public._blank_null(p_data ->> 'notes'), v_draft, public._costs_actor(), public._costs_actor())
        RETURNING id INTO v_id;
    ELSE
        UPDATE public.grower_deductions
           SET label = v_label, basis = v_basis, rate = round(v_rate, 4), valid_from = v_from, valid_to = v_to,
               notes = public._blank_null(p_data ->> 'notes'), is_draft = v_draft, updated_by = public._costs_actor(), updated_at = now()
         WHERE id = p_id AND is_active
        RETURNING id INTO v_id;
        IF v_id IS NULL THEN
            RETURN jsonb_build_object('success', false, 'error', 'That deduction was not found.');
        END IF;
    END IF;
    RETURN jsonb_build_object('success', true, 'id', v_id);
END;
$$;

CREATE OR REPLACE FUNCTION public._oil_waiting()
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_c     jsonb := COALESCE((SELECT value FROM public.costing_settings WHERE key = 'oil_waiting_count'), '{}'::jsonb);
    v_d     date  := COALESCE(NULLIF(v_c ->> 'date', '')::date, '2000-01-01'::date);
    v_jc    numeric;
    v_jc_n  int;
    v_s_ok  numeric;
    v_s_cd  numeric;
    v_ok    numeric;
    v_cd    numeric;
BEGIN
    -- Oil kernel on job cards of batches packed after the count day.
    SELECT COALESCE(SUM(public._ot_num(k.job_card_data, 'waste_oil_kernel_kg')), 0),
           count(*) FILTER (WHERE public._ot_num(k.job_card_data, 'waste_oil_kernel_kg') > 0)
      INTO v_jc, v_jc_n
    FROM public.kernel k
    WHERE k.is_active AND jsonb_typeof(k.job_card_data) = 'object'
      AND (k.job_card_data ->> 'packing_completion_date') ~ '^\d{4}-\d{2}-\d{2}'
      AND left(k.job_card_data ->> 'packing_completion_date', 10)::date > v_d;

    -- Sent after the count day (butter comes out of packed stock, not this pile).
    SELECT COALESCE(SUM(kg_out) FILTER (WHERE material = 'oil_kernel'), 0),
           COALESCE(SUM(kg_out) FILTER (WHERE material = 'cracker_dust'), 0)
      INTO v_s_ok, v_s_cd
    FROM public.kernel_oil_transfers
    WHERE cancelled_at IS NULL
      AND CASE WHEN (v_c ->> 'at') IS NOT NULL THEN sent_at >= (v_c ->> 'at')::timestamptz   -- sent after the count was typed
               ELSE sent_on > v_d END;

    v_ok := COALESCE(public._ot_num(v_c, 'oil_kernel_kg'), 0) + v_jc - v_s_ok;
    v_cd := COALESCE(public._ot_num(v_c, 'cracker_dust_kg'), 0) - v_s_cd;
    RETURN jsonb_build_object(
        'total_waiting_kg', GREATEST(v_ok, 0) + GREATEST(v_cd, 0),
        'count_date', v_d, 'count_by', v_c ->> 'by_name', 'count_at', v_c ->> 'at',
        'oil_kernel', jsonb_build_object('count_kg', COALESCE(public._ot_num(v_c, 'oil_kernel_kg'), 0),
                                         'job_cards_kg', v_jc, 'job_cards', v_jc_n, 'sent_kg', v_s_ok,
                                         'waiting_kg', GREATEST(v_ok, 0), 'below_zero', v_ok < 0),
        'cracker_dust', jsonb_build_object('count_kg', COALESCE(public._ot_num(v_c, 'cracker_dust_kg'), 0),
                                           'sent_kg', v_s_cd, 'waiting_kg', GREATEST(v_cd, 0), 'below_zero', v_cd < 0));
END;
$$;

CREATE OR REPLACE FUNCTION public._oil_transfer_alert_check(p_nudge boolean DEFAULT true)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions
AS $$
DECLARE
    v_set   jsonb := COALESCE((SELECT value FROM public.costing_settings WHERE key = 'oil_transfer_alert'), '{}'::jsonb);
    v_on    boolean := COALESCE((v_set ->> 'on')::boolean, false);
    v_thr   numeric := COALESCE(public._ot_num(v_set, 'threshold_kg'), 10000);
    v_w     numeric := (public._oil_waiting() ->> 'total_waiting_kg')::numeric;
    v_open  boolean;
    v_task  uuid;
    v_key   text;
    v_base  text;
    v_u     record;
    v_n     int := 0;
BEGIN
    IF NOT v_on OR v_w < v_thr THEN
        PERFORM public._close_tasks('oil_transfer_due', 'oil-transfer-due');
        RETURN jsonb_build_object('alert', false, 'waiting_kg', v_w, 'threshold_kg', v_thr, 'on', v_on);
    END IF;

    v_open := EXISTS (SELECT 1 FROM public.workflow_tasks WHERE kind = 'oil_transfer_due' AND dedupe_key = 'oil-transfer-due'
                      AND status NOT IN ('completed', 'dismissed'));
    v_task := public._open_task('oil_transfer_due', 'oil-transfer-due',
        'Send a load to the oil plant · ' || public._fmt_tonnes(v_w) || ' t waiting',
        public._fmt_num2(v_w) || ' kg of oil kernel and cracker dust is waiting at the kernel plant (alert at ' || public._fmt_num2(v_thr)
        || ' kg). Record the load on Oil raw materials > From kernel plant.', NULL, NULL);

    IF p_nudge AND NOT v_open THEN
        BEGIN
            SELECT decrypted_secret INTO v_key  FROM vault.decrypted_secrets WHERE name = 'wa_cron_service_role_key';
            SELECT decrypted_secret INTO v_base FROM vault.decrypted_secrets WHERE name = 'wa_cron_functions_base_url';
            IF COALESCE(v_key, '') <> '' AND COALESCE(v_base, '') LIKE 'https://%' THEN
                FOR v_u IN
                    SELECT x.user_id FROM public.open_task_reminder_recipients() x
                    WHERE x.user_id IN (SELECT (j #>> '{}')::uuid FROM jsonb_array_elements(COALESCE(v_set -> 'user_ids', '[]'::jsonb)) j)
                LOOP
                    PERFORM net.http_post(
                        url     := rtrim(v_base, '/') || '/send-task-reminder-whatsapp',
                        headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key),
                        body    := jsonb_build_object('user_id', v_u.user_id));
                    v_n := v_n + 1;
                END LOOP;
            END IF;
        EXCEPTION WHEN OTHERS THEN
            RAISE WARNING '_oil_transfer_alert_check WhatsApp failed: %', SQLERRM;
        END;
    END IF;
    RETURN jsonb_build_object('alert', true, 'waiting_kg', v_w, 'threshold_kg', v_thr, 'on', v_on,
                              'task_id', v_task, 'new', NOT v_open, 'whatsapp', v_n);
END;
$$;
