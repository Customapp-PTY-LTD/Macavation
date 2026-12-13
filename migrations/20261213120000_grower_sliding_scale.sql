-- ============================================================================
-- Grower pay: sliding scale on sound kernel (costing fix 1, 13 Dec 2026).
--
-- WHY. Until now a delivery's nut cost was price x WET kg nut-in-shell. That is not how Macavation
-- pays. Mike (11 Dec 2026): growers are paid per kg of SOUND kernel, at a price per kg set by the
-- batch's sound kernel recovery (SKR) on a sliding scale that changes every season. All sound kernel
-- is confectionery grade; no bonuses or penalties. Payment = amount excl VAT - SAMAC levy = subtotal,
-- + VAT = total. The batch result sets the pay, not the intake lab figures.
--
-- Henry's decisions (13 Dec 2026):
--   * The scale is editable per season: SKR bands, each with a price per kg of sound kernel. A batch
--     gets the price of the band its SKR falls in (no blending between bands). The first band starts
--     at 0 % so every SKR has a price.
--   * A scale is in rand or US$. A US$ scale carries the exchange rate (rand per US$) to use; it can
--     be changed until the batch is settled (per-batch rate comes with the batch report, step 3).
--   * Deductions (SAMAC levy and any other) are changeable rates with valid from/to: a % of the
--     amount, R per kg sound kernel, or R per kg nut-in-shell. They come off the GROWER'S payout.
--     They are not a cost saving for us (the levy is paid on to SAMAC), so the nut COST stays the
--     gross amount excl VAT.
--   * Which yield pays: the job card (what the batch actually produced) once it is approved. Before
--     that the cost is an ESTIMATE: from the packed kg once production is finished, else from the
--     intake sample SKR (data_nis_intake, the MacView ledger). The lab sample is shown for reference.
--
-- SOUND KERNEL = the styles kernel_style_registry marks 'sound_kernel' (SP, 0, 1, 1S, 4L, 4S, 5, 5M, 6).
-- 7/8 is 'butter' there, so it is NOT counted. UNCONFIRMED: asked Mike 13 Dec whether 7/8 counts.
-- SKR % = sound kernel kg / wet nut-in-shell kg (COALESCE(actual_wet_nis_kg, wet_nis_received_kg)),
-- the same kg every report uses for a delivery. Moisture basis not applied: UNCONFIRMED with Mike.
--
-- What this adds:
--   grower_price_scales       season scale: name, currency, fx rate, valid from/to, bands
--   grower_deductions         SAMAC levy etc.: basis, rate, valid from/to
--   _grower_pay_for_delivery  the batch's sound kg, SKR, band, price, gross, deductions, payout
--   _nut_price_for_delivery   new source 'sliding_scale' (2nd, after the price typed on a delivery)
--   save_nut_price_sources    five sources
--   get_costs_settings        + grower_scales, grower_deductions
--   save/remove_grower_price_scale, save/remove_grower_deduction, get_grower_pay_preview
--
-- The costing arithmetic (_cost_allocate) is unchanged: it still receives a nut cost per batch, so
-- _cost_allocate_selftest() and every month's check_zar balance are untouched.
--
-- Idempotent. Needs 20261130090000, 20261202130000 (portal_actor_can), 20261211170000 (_batch_key).
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.grower_price_scales (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name        text NOT NULL CHECK (length(btrim(name)) > 0),
    currency    text NOT NULL DEFAULT 'ZAR' CHECK (currency IN ('ZAR', 'USD')),
    fx_rate     numeric(12,4) CHECK (fx_rate IS NULL OR fx_rate > 0),
    valid_from  date NOT NULL,
    valid_to    date,
    bands       jsonb NOT NULL CHECK (jsonb_typeof(bands) = 'array' AND jsonb_array_length(bands) > 0),
    notes       text,
    is_active   boolean NOT NULL DEFAULT true,
    created_by  uuid,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_by  uuid,
    updated_at  timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT grower_price_scales_dates_check CHECK (valid_to IS NULL OR valid_to >= valid_from),
    CONSTRAINT grower_price_scales_fx_check CHECK (currency = 'ZAR' OR fx_rate IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_grower_price_scales_unique_start ON public.grower_price_scales (valid_from) WHERE is_active;

CREATE TABLE IF NOT EXISTS public.grower_deductions (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    label       text NOT NULL CHECK (length(btrim(label)) > 0),
    basis       text NOT NULL CHECK (basis IN ('pct_of_amount', 'per_kg_sound', 'per_kg_nis')),
    rate        numeric(12,4) NOT NULL CHECK (rate >= 0),
    valid_from  date NOT NULL,
    valid_to    date,
    notes       text,
    is_active   boolean NOT NULL DEFAULT true,
    created_by  uuid,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_by  uuid,
    updated_at  timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT grower_deductions_dates_check CHECK (valid_to IS NULL OR valid_to >= valid_from)
);

ALTER TABLE public.grower_price_scales ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.grower_deductions   ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.grower_price_scales, public.grower_deductions FROM anon, authenticated;

-- The new source goes second (after a price typed on one delivery), switched on.
UPDATE public.costing_settings
   SET value = (SELECT jsonb_agg(e ORDER BY o) FROM (
                    SELECT e, CASE WHEN e ->> 'source' = 'delivery' THEN 0 ELSE o + 1 END AS o
                    FROM jsonb_array_elements(value) WITH ORDINALITY AS t(e, o)
                    UNION ALL SELECT '{"source":"sliding_scale","on":true}'::jsonb, 1) x),
       updated_at = now()
 WHERE key = 'nut_price_sources'
   AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(value) e WHERE e ->> 'source' = 'sliding_scale');

-- ----------------------------------------------------------------------------
-- The price of one band list at one SKR: the band with the highest "from" at or below the SKR.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._grower_band(p_bands jsonb, p_skr numeric)
RETURNS TABLE (from_pct numeric, price_per_kg numeric)
LANGUAGE sql IMMUTABLE
AS $$
    SELECT (b ->> 'from_pct')::numeric, (b ->> 'price_per_kg')::numeric
    FROM jsonb_array_elements(COALESCE(p_bands, '[]'::jsonb)) b
    WHERE p_skr IS NOT NULL AND (b ->> 'from_pct')::numeric <= p_skr
    ORDER BY (b ->> 'from_pct')::numeric DESC
    LIMIT 1;
$$;

-- ----------------------------------------------------------------------------
-- What one delivery (kernel row) earns the grower on the sliding scale.
-- basis: job_card (final) | packed (estimate, production finished) | sample (estimate) | none
-- ----------------------------------------------------------------------------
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
            v_ded := v_ded || jsonb_build_object('label', d.label, 'basis', d.basis, 'rate', d.rate, 'amount_zar', v_amt);
        END LOOP;
    END IF;

    RETURN jsonb_build_object(
        'kernel_id', k.id, 'batch', k.batch, 'delivery_date', k.day,
        'wet_kg', v_kg, 'sound_kg', v_sk, 'skr_pct', v_skr, 'sample_skr_pct', v_sample, 'basis', v_basis,
        'is_final', v_basis = 'job_card',
        'scale_id', sc.id, 'scale_name', sc.name, 'currency', sc.currency, 'fx_rate', CASE WHEN sc.currency = 'USD' THEN sc.fx_rate END,
        'band_from_pct', v_bfrom, 'price_per_kg_sound', v_bprice,
        'gross_zar', v_gross, 'deductions', v_ded, 'deductions_zar', CASE WHEN v_gross IS NOT NULL THEN v_dedz END,
        'payout_excl_vat_zar', CASE WHEN v_gross IS NOT NULL THEN v_gross - v_dedz END,
        'missing', CASE WHEN sc.id IS NULL THEN 'no_scale' WHEN v_skr IS NULL THEN 'no_yield' WHEN v_gross IS NULL THEN 'no_price' END);
END;
$$;

-- ----------------------------------------------------------------------------
-- Nut price of one delivery: body from 20261130090000, plus the 'sliding_scale' source.
-- The scale's cost is the gross amount; price_per_kg stays "per kg wet NIS" (gross / wet kg) so every
-- existing reader keeps working.
-- ----------------------------------------------------------------------------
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
            IF (g ->> 'gross_zar') IS NOT NULL THEN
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

-- ----------------------------------------------------------------------------
-- Sources: body from 20261202130000, five sources.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.save_nut_price_sources(p_sources jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_keys text[];
BEGIN
    IF NOT public.portal_actor_sees_margins() THEN
        RETURN jsonb_build_object('success', false, 'error', 'You do not have permission to change costs.');
    END IF;
    IF NOT public.portal_actor_can('costs.edit') THEN
        RETURN jsonb_build_object('success', false, 'error', 'Only Procurement and admins can change costs.');
    END IF;
    IF jsonb_typeof(p_sources) <> 'array' THEN
        RETURN jsonb_build_object('success', false, 'error', 'The price sources must be a list.');
    END IF;
    SELECT array_agg(e ->> 'source' ORDER BY e ->> 'source') INTO v_keys FROM jsonb_array_elements(p_sources) e;
    IF v_keys IS DISTINCT FROM ARRAY['contract', 'delivery', 'season_default', 'sliding_scale', 'supplier_list'] THEN
        RETURN jsonb_build_object('success', false, 'error', 'All five price sources must be listed once.');
    END IF;
    INSERT INTO public.costing_settings (key, value, updated_by, updated_at)
    VALUES ('nut_price_sources',
            (SELECT jsonb_agg(jsonb_build_object('source', e ->> 'source', 'on', COALESCE((e ->> 'on')::boolean, true)) ORDER BY o)
             FROM jsonb_array_elements(p_sources) WITH ORDINALITY AS t(e, o)),
            public._costs_actor(), now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now();
    RETURN jsonb_build_object('success', true);
END;
$$;

-- ----------------------------------------------------------------------------
-- Settings read: body from 20261130090000, plus grower scales and deductions.
-- ----------------------------------------------------------------------------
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
                       'valid_from', g.valid_from, 'valid_to', g.valid_to, 'bands', g.bands, 'notes', g.notes,
                       'status', public._transport_rate_status(g.valid_from, g.valid_to, v_today))
                   ORDER BY g.valid_from DESC)
            FROM public.grower_price_scales g WHERE g.is_active), '[]'::jsonb),
        'grower_deductions', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                       'id', d.id, 'label', d.label, 'basis', d.basis, 'rate', d.rate,
                       'valid_from', d.valid_from, 'valid_to', d.valid_to, 'notes', d.notes,
                       'status', public._transport_rate_status(d.valid_from, d.valid_to, v_today))
                   ORDER BY d.label, d.valid_from DESC)
            FROM public.grower_deductions d WHERE d.is_active), '[]'::jsonb),
        'sound_styles', COALESCE((SELECT jsonb_agg(style_code ORDER BY style_code) FROM public.kernel_style_registry WHERE category = 'sound_kernel'), '[]'::jsonb));
END;
$$;

-- ----------------------------------------------------------------------------
-- Saves. Same two gates as every costs save: see margins + costs.edit.
-- p_data: { name, currency, fx_rate, valid_from, valid_to, notes, bands:[{from_pct, price_per_kg}] }
-- ----------------------------------------------------------------------------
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
        INSERT INTO public.grower_price_scales (name, currency, fx_rate, valid_from, valid_to, bands, notes, created_by, updated_by)
        VALUES (v_name, v_cur, CASE WHEN v_cur = 'USD' THEN round(v_fx, 4) END, v_from, v_to, v_bands,
                public._blank_null(p_data ->> 'notes'), public._costs_actor(), public._costs_actor())
        RETURNING id INTO v_id;
    ELSE
        UPDATE public.grower_price_scales
           SET name = v_name, currency = v_cur, fx_rate = CASE WHEN v_cur = 'USD' THEN round(v_fx, 4) END,
               valid_from = v_from, valid_to = v_to, bands = v_bands, notes = public._blank_null(p_data ->> 'notes'),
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

CREATE OR REPLACE FUNCTION public.remove_grower_price_scale(p_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
    IF NOT public.portal_actor_sees_margins() OR NOT public.portal_actor_can('costs.edit') THEN
        RETURN jsonb_build_object('success', false, 'error', 'Only Procurement and admins can change costs.');
    END IF;
    UPDATE public.grower_price_scales SET is_active = false, updated_by = public._costs_actor(), updated_at = now() WHERE id = p_id AND is_active;
    RETURN jsonb_build_object('success', FOUND);
END;
$$;

-- p_data: { label, basis, rate, valid_from, valid_to, notes }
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
        INSERT INTO public.grower_deductions (label, basis, rate, valid_from, valid_to, notes, created_by, updated_by)
        VALUES (v_label, v_basis, round(v_rate, 4), v_from, v_to, public._blank_null(p_data ->> 'notes'), public._costs_actor(), public._costs_actor())
        RETURNING id INTO v_id;
    ELSE
        UPDATE public.grower_deductions
           SET label = v_label, basis = v_basis, rate = round(v_rate, 4), valid_from = v_from, valid_to = v_to,
               notes = public._blank_null(p_data ->> 'notes'), updated_by = public._costs_actor(), updated_at = now()
         WHERE id = p_id AND is_active
        RETURNING id INTO v_id;
        IF v_id IS NULL THEN
            RETURN jsonb_build_object('success', false, 'error', 'That deduction was not found.');
        END IF;
    END IF;
    RETURN jsonb_build_object('success', true, 'id', v_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.remove_grower_deduction(p_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
    IF NOT public.portal_actor_sees_margins() OR NOT public.portal_actor_can('costs.edit') THEN
        RETURN jsonb_build_object('success', false, 'error', 'Only Procurement and admins can change costs.');
    END IF;
    UPDATE public.grower_deductions SET is_active = false, updated_by = public._costs_actor(), updated_at = now() WHERE id = p_id AND is_active;
    RETURN jsonb_build_object('success', FOUND);
END;
$$;

-- ----------------------------------------------------------------------------
-- The last batches on the scale, so the scale can be checked against real deliveries.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_grower_pay_preview(p_limit integer DEFAULT 25)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
BEGIN
    IF NOT public.portal_actor_sees_margins() THEN
        RETURN jsonb_build_object('success', false, 'error', 'Costs and margins need the "See costs and margins" setting.');
    END IF;
    RETURN jsonb_build_object('success', true, 'rows', COALESCE((
        SELECT jsonb_agg(public._grower_pay_for_delivery(x.id) || jsonb_build_object('supplier', x.grower_name) ORDER BY x.day DESC, x.id)
        FROM (SELECT k.id, k.grower_name,
                     COALESCE(k.received_date, (k.created_at AT TIME ZONE 'Africa/Johannesburg')::date) AS day
              FROM public.kernel k
              WHERE COALESCE(k.is_active, true)
              ORDER BY 3 DESC, k.id
              LIMIT LEAST(GREATEST(COALESCE(p_limit, 25), 1), 100)) x), '[]'::jsonb));
END;
$$;

-- ----------------------------------------------------------------------------
-- Grants: as the other costs functions (20261130090000).
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public._grower_pay_for_delivery(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._grower_band(jsonb, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_grower_price_scale(uuid, jsonb) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.remove_grower_price_scale(uuid) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_grower_deduction(uuid, jsonb) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.remove_grower_deduction(uuid) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_grower_pay_preview(integer) TO anon, authenticated, service_role;

INSERT INTO public.role_permissions (role_id, object_type, object_name, operation, allowed)
SELECT DISTINCT rp.role_id, 'function', fn, 'EXECUTE', true
FROM public.role_permissions rp
CROSS JOIN unnest(ARRAY['save_grower_price_scale', 'remove_grower_price_scale', 'save_grower_deduction',
                        'remove_grower_deduction', 'get_grower_pay_preview']) AS fn
WHERE rp.object_type = 'function' AND rp.object_name = 'get_costs_settings' AND rp.allowed
  AND NOT EXISTS (SELECT 1 FROM public.role_permissions x
                  WHERE x.role_id = rp.role_id AND x.object_type = 'function' AND x.object_name = fn AND x.operation = 'EXECUTE');

NOTIFY pgrst, 'reload schema';
