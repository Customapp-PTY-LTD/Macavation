-- ============================================================================
-- Kernel cost shared between products by relative sales value (costing fix 2, 13 Dec 2026).
--
-- WHY. Costs & margins gave every kernel product (sound kernel, butter, fines) the SAME running cost per kg.
-- Butter sells for far less than sound kernel, so butter showed a loss and sound kernel an inflated margin,
-- although both come out of the same nut. The standard joint-cost method (relative sales value) shares the
-- cost in proportion to what each product sells for. Henry approved 10-13 Dec 2026; Mike was asked which
-- prices to use (13 Dec, open) so the split is a setting and the old way stays one click away.
--
-- How (get_costs_margins, body from 20261202110000; DEV and PROD matched it):
--   running pool per kernel product: kg made (packed), sales value, kg sold - same pool and months as the
--   one running kernel cost per kg already used.
--   price per kg = the product's own average selling price over the pool (what customers actually paid).
--   _cost_split_by_value: cost per kg of product p = pool kernel net cost x price_p / SUM(kg made x price).
--   Every rand of kernel cost is shared out (check_zar 0); at the pool level every kernel product shows
--   the same margin %, which is the point of the method. A product with no sales yet takes the average
--   price of the priced ones (flag price_missing:<product>); with no prices at all it is the same per kg.
--   setting costing_settings 'kernel_cost_split': 'sales_value' (default) | 'per_kg' (the old way).
--
-- Unchanged: _cost_allocate and _cost_month (check_zar per month), batch margins, oil, by-products,
-- the "not known yet" gates. _cost_allocate_selftest (body from 20261130130000) gains cases 3 and 4.
--
-- Adds: _cost_split_by_value(net, items), save_kernel_cost_split(mode); get_costs_settings (body from
-- 20261213120000) + kernel_cost_split. get_costs_margins also returns per month kernel_cost_by_product,
-- kernel_split_price, kernel_split_flags, and kernel_split at the top level.
--
-- Idempotent. Needs 20261130130000, 20261202110000, 20261213120000.
-- ============================================================================

INSERT INTO public.costing_settings (key, value) VALUES ('kernel_cost_split', '"sales_value"'::jsonb)
ON CONFLICT (key) DO NOTHING;

-- ----------------------------------------------------------------------------
-- Pure: share p_net between products by kg made x price per kg.
-- p_items: { product: { made_kg, price } }   price may be missing.
-- Returns { cost_per_kg:{p}, price_used:{p}, share:{p}, flags:[], check_zar }.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._cost_split_by_value(p_net numeric, p_items jsonb)
RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE
AS $$
DECLARE
    e       record;
    v_avg   numeric;
    v_den   numeric := 0;
    v_alloc numeric := 0;
    v_price numeric;
    v_made  numeric;
    v_flags text[] := '{}';
    v_cpk   jsonb := '{}'::jsonb;
    v_pu    jsonb := '{}'::jsonb;
    v_sh    jsonb := '{}'::jsonb;
    v_none  boolean;
BEGIN
    IF p_net IS NULL OR p_items IS NULL OR jsonb_typeof(p_items) <> 'object' THEN
        RETURN jsonb_build_object('cost_per_kg', '{}'::jsonb, 'price_used', '{}'::jsonb, 'share', '{}'::jsonb, 'flags', '[]'::jsonb, 'check_zar', NULL);
    END IF;
    SELECT SUM(GREATEST(COALESCE((value ->> 'made_kg')::numeric, 0), 0) * (value ->> 'price')::numeric)
           / NULLIF(SUM(GREATEST(COALESCE((value ->> 'made_kg')::numeric, 0), 0)) FILTER (WHERE (value ->> 'price')::numeric > 0), 0)
      INTO v_avg
      FROM jsonb_each(p_items) WHERE (value ->> 'price')::numeric > 0;
    IF v_avg IS NULL THEN
        -- No price for anything that was made: fall back to any price given, else the same per kg.
        SELECT AVG((value ->> 'price')::numeric) INTO v_avg FROM jsonb_each(p_items) WHERE (value ->> 'price')::numeric > 0;
    END IF;
    v_none := v_avg IS NULL;
    IF v_none THEN v_flags := v_flags || 'no_prices'::text; END IF;

    FOR e IN SELECT key, value FROM jsonb_each(p_items) ORDER BY key LOOP
        v_price := NULLIF((e.value ->> 'price')::numeric, 0);
        IF v_price IS NULL AND NOT v_none THEN v_flags := v_flags || ('price_missing:' || e.key); END IF;
        v_price := COALESCE(v_price, v_avg, 1);
        v_pu := v_pu || jsonb_build_object(e.key, v_price);
        v_den := v_den + GREATEST(COALESCE((e.value ->> 'made_kg')::numeric, 0), 0) * v_price;
    END LOOP;
    IF v_den <= 0 THEN
        RETURN jsonb_build_object('cost_per_kg', '{}'::jsonb, 'price_used', v_pu, 'share', '{}'::jsonb,
                                  'flags', to_jsonb(v_flags || 'nothing_made'::text), 'check_zar', NULL);
    END IF;
    FOR e IN SELECT key, value FROM jsonb_each(p_items) ORDER BY key LOOP
        v_price := (v_pu ->> e.key)::numeric;
        v_made  := GREATEST(COALESCE((e.value ->> 'made_kg')::numeric, 0), 0);
        v_cpk := v_cpk || jsonb_build_object(e.key, p_net * v_price / v_den);
        v_sh  := v_sh  || jsonb_build_object(e.key, v_made * v_price / v_den);
        v_alloc := v_alloc + p_net * v_price / v_den * v_made;
    END LOOP;
    RETURN jsonb_build_object('cost_per_kg', v_cpk, 'price_used', v_pu, 'share', v_sh, 'flags', to_jsonb(v_flags),
                              'check_zar', round(p_net - v_alloc, 2));
END;
$$;

-- ----------------------------------------------------------------------------
-- The setting. Same gates as every costs save.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.save_kernel_cost_split(p_mode text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
    IF NOT public.portal_actor_sees_margins() THEN
        RETURN jsonb_build_object('success', false, 'error', 'You do not have permission to change costs.');
    END IF;
    IF NOT public.portal_actor_can('costs.edit') THEN
        RETURN jsonb_build_object('success', false, 'error', 'Only Procurement and admins can change costs.');
    END IF;
    IF COALESCE(p_mode, '') NOT IN ('sales_value', 'per_kg') THEN
        RETURN jsonb_build_object('success', false, 'error', 'Choose by sales value or the same per kg.');
    END IF;
    INSERT INTO public.costing_settings (key, value, updated_by, updated_at)
    VALUES ('kernel_cost_split', to_jsonb(p_mode), public._costs_actor(), now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now();
    RETURN jsonb_build_object('success', true);
END;
$$;

-- ----------------------------------------------------------------------------
-- Margins: body from 20261202110000 with the per-product kernel cost.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_costs_margins(p_fy integer)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_today  date := public._sast_today();
    v_start  date;
    v_pool   date;
    v_end    date;
    v_m      date;
    v_c      jsonb;
    v_months jsonb := '[]'::jsonb;
    v_cpk    jsonb := '{}'::jsonb;     -- 'YYYY-MM' -> {kernel, oil} running cost per kg used for sales that month
    v_kn numeric := 0; v_kk numeric := 0; v_on numeric := 0; v_ok numeric := 0; v_kc numeric := 0;
    v_kcpk   numeric;
    v_ocpk   numeric;
    v_prods  jsonb;
    p        jsonb;
    v_cost   numeric;
    v_floor  jsonb := COALESCE((SELECT jsonb_object_agg(product, min_margin_pct) FROM public.margin_floors), '{}'::jsonb);
    v_alerts jsonb := '[]'::jsonb;
    v_prices boolean := public.portal_actor_sees_prices();
    v_bud    jsonb;
    v_cust   jsonb;
    v_pct    numeric;
    v_ssales numeric;
    v_smarg  numeric;
    v_scomplete boolean;
    -- Nut cost coverage (2 Dec 2026): how much of the kg cracked has a nut price behind it.
    v_covmin numeric := 90;            -- below this share of kg cracked priced, a margin is "not known yet"
    v_kcp    numeric := 0;             -- pool kg cracked that has a nut price
    v_mcr    numeric;                  -- this month's kg cracked
    v_mcp    numeric;                  -- this month's kg cracked that has a nut price
    v_covm   numeric;                  -- this month's coverage %
    v_covp   numeric;                  -- running pool coverage %
    v_kknown boolean;                  -- the kernel running cost per kg can be trusted
    v_oknown boolean;                  -- the oil running cost per kg can be trusted
    v_pknown boolean;                  -- this product's cost can be trusted
    v_sknown boolean;                  -- every main product sold this month has a trusted cost
    -- Kernel cost split between products (13 Dec 2026, costing fix 2).
    v_split  text := COALESCE((SELECT value #>> '{}' FROM public.costing_settings WHERE key = 'kernel_cost_split'), 'sales_value');
    v_pm     jsonb := '{}'::jsonb;     -- running pool: kernel product -> {made_kg, sales_zar, sold_kg}
    v_sp     jsonb;                    -- _cost_split_by_value result
    v_kby    jsonb;                    -- kernel product -> running cost per kg
    v_kp     numeric;                  -- this product's kernel cost per kg
BEGIN
    IF NOT public.portal_actor_sees_margins() THEN
        RETURN jsonb_build_object('success', false, 'error', 'Costs and margins need the "See costs and margins" setting.');
    END IF;
    IF p_fy IS NULL OR p_fy < 2000 OR p_fy > 2100 THEN
        RETURN jsonb_build_object('success', false, 'error', 'A financial year is required.');
    END IF;
    v_start := make_date(p_fy - 1, 4, 1);
    v_pool  := (v_start - interval '3 months')::date;
    v_end   := LEAST(make_date(p_fy, 3, 31), v_today);

    v_m := v_pool;
    WHILE v_m <= v_end LOOP
        v_c := public._cost_month(v_m);
        v_kn := v_kn + COALESCE((v_c #>> '{kernel,net_zar}')::numeric, 0);
        v_kk := v_kk + COALESCE((v_c #>> '{kernel,packed_kg}')::numeric, 0);
        v_kc := v_kc + COALESCE((v_c #>> '{kernel,cracked_kg}')::numeric, 0);
        v_mcr := COALESCE((v_c #>> '{kernel,cracked_kg}')::numeric, 0);
        v_mcp := COALESCE((SELECT SUM(COALESCE((b ->> 'cracked_kg')::numeric, 0)) FROM jsonb_array_elements(v_c -> 'batches') b
                           WHERE NOT COALESCE((b ->> 'nut_missing')::boolean, false)), 0);
        v_kcp := v_kcp + v_mcp;
        v_covm := CASE WHEN v_mcr > 0 THEN round(GREATEST(LEAST(v_mcp / v_mcr, 1), 0) * 100, 1) END;
        v_covp := CASE WHEN v_kc > 0 THEN round(GREATEST(LEAST(v_kcp / v_kc, 1), 0) * 100, 1) END;
        v_on := v_on + COALESCE((v_c #>> '{oil,net_zar}')::numeric, 0);
        v_ok := v_ok + COALESCE((v_c #>> '{oil,crude_kg}')::numeric, 0) + COALESCE((v_c #>> '{oil,food_grade_kg}')::numeric, 0);
        v_kcpk := CASE WHEN v_kk > 0 THEN v_kn / v_kk END;
        -- Running pool per kernel product, then the kernel cost shared by relative sales value: each product's
        -- cost per kg is proportional to its selling price per kg over the pool (_cost_split_by_value). With the
        -- setting 'per_kg' (or nothing to split), every kernel product keeps the one running cost per kg.
        SELECT v_pm || COALESCE(jsonb_object_agg(x ->> 'product', jsonb_build_object(
                   'made_kg',   COALESCE((v_pm #>> ARRAY[x ->> 'product', 'made_kg'])::numeric, 0)   + COALESCE((x ->> 'made_kg')::numeric, 0),
                   'sales_zar', COALESCE((v_pm #>> ARRAY[x ->> 'product', 'sales_zar'])::numeric, 0) + COALESCE((x ->> 'sales_zar')::numeric, 0),
                   'sold_kg',   COALESCE((v_pm #>> ARRAY[x ->> 'product', 'sold_kg'])::numeric, 0)   + COALESCE((x ->> 'sold_kg')::numeric, 0))), '{}'::jsonb)
          INTO v_pm
          FROM jsonb_array_elements(v_c -> 'products') x WHERE x ->> 'product' LIKE 'kernel\_%';
        v_sp := NULL; v_kby := '{}'::jsonb;
        IF v_split = 'sales_value' THEN
            v_sp := public._cost_split_by_value(v_kn, (
                SELECT jsonb_object_agg(e.key, jsonb_build_object('made_kg', (e.value ->> 'made_kg')::numeric,
                           'price', CASE WHEN (e.value ->> 'sold_kg')::numeric > 0 AND (e.value ->> 'sales_zar')::numeric > 0
                                         THEN (e.value ->> 'sales_zar')::numeric / (e.value ->> 'sold_kg')::numeric END))
                FROM jsonb_each(v_pm) e));
            v_kby := COALESCE(v_sp -> 'cost_per_kg', '{}'::jsonb);
        END IF;
        v_ocpk := CASE WHEN v_ok > 0 THEN v_on / v_ok END;
        -- A running cost per kg is trusted only when enough of the kg cracked has a nut price and it is above zero
        -- (by-product credits with no costs entered push it to zero or below).
        v_kknown := COALESCE(v_covp >= v_covmin, false) AND COALESCE(v_kcpk > 0, false);
        v_oknown := COALESCE(v_covp >= v_covmin, false) AND COALESCE(v_ocpk > 0, false);
        v_cpk := v_cpk || jsonb_build_object(to_char(v_m, 'YYYY-MM'), jsonb_build_object('kernel', v_kcpk, 'oil', v_ocpk, 'kernel_by', v_kby,
                                                                                       'kernel_known', v_kknown, 'oil_known', v_oknown));

        IF v_m >= v_start THEN
            v_prods := '[]'::jsonb;
            v_ssales := 0; v_smarg := 0; v_scomplete := true; v_sknown := true;
            FOR p IN SELECT x FROM jsonb_array_elements(v_c -> 'products') x LOOP
                v_kp := COALESCE((v_kby ->> (p ->> 'product'))::numeric, v_kcpk);
                v_cost := CASE
                    WHEN (p ->> 'byproduct')::boolean THEN (p ->> 'sales_zar')::numeric
                    WHEN p ->> 'product' LIKE 'kernel\_%' THEN (p ->> 'sold_kg')::numeric * v_kp
                    ELSE (p ->> 'sold_kg')::numeric * v_ocpk END;
                v_pct := CASE WHEN COALESCE((p ->> 'sales_zar')::numeric, 0) > 0 AND v_cost IS NOT NULL
                              THEN round(((p ->> 'sales_zar')::numeric - v_cost) / (p ->> 'sales_zar')::numeric * 100, 1) END;
                v_pknown := CASE WHEN (p ->> 'byproduct')::boolean THEN true
                                 WHEN p ->> 'product' LIKE 'kernel\_%' THEN v_kknown AND COALESCE(v_kp > 0, false) ELSE v_oknown END;
                IF NOT (p ->> 'byproduct')::boolean AND COALESCE((p ->> 'sales_zar')::numeric, 0) <> 0 THEN
                    v_sknown := v_sknown AND v_pknown;
                    v_ssales := v_ssales + (p ->> 'sales_zar')::numeric;
                    IF v_cost IS NULL THEN v_scomplete := false; ELSE v_smarg := v_smarg + (p ->> 'sales_zar')::numeric - v_cost; END IF;
                END IF;
                v_prods := v_prods || (p || jsonb_build_object(
                    'cost_per_kg_used', CASE WHEN p ->> 'product' LIKE 'kernel\_%' THEN v_kp WHEN NOT (p ->> 'byproduct')::boolean THEN v_ocpk END,
                    'cost_of_sales_zar', round(v_cost, 2),
                    'margin_zar', round((p ->> 'sales_zar')::numeric - v_cost, 2),
                    'margin_pct', v_pct,
                    'cost_known', v_pknown));
                -- No low-margin alert from a cost that is not known yet.
                IF v_pknown AND v_pct IS NOT NULL AND v_floor ? (p ->> 'product') AND v_pct < (v_floor ->> (p ->> 'product'))::numeric THEN
                    v_alerts := v_alerts || jsonb_build_object('month', v_m, 'product', p ->> 'product', 'margin_pct', v_pct,
                                                               'floor_pct', (v_floor ->> (p ->> 'product'))::numeric);
                END IF;
            END LOOP;
            v_pct := CASE WHEN v_ssales > 0 AND v_scomplete THEN round(v_smarg / v_ssales * 100, 1) END;
            IF v_sknown AND v_pct IS NOT NULL AND v_floor ? 'total' AND v_pct < (v_floor ->> 'total')::numeric THEN
                v_alerts := v_alerts || jsonb_build_object('month', v_m, 'product', 'total', 'margin_pct', v_pct, 'floor_pct', (v_floor ->> 'total')::numeric);
            END IF;

            v_bud := CASE WHEN v_prices THEN jsonb_build_object(
                'sales_zar', NULLIF(COALESCE(public._report_target_exact('kernel_sales_excl_vat_zar', 'monthly', v_m), 0)
                                  + COALESCE(public._report_target_exact('oil_sales_excl_vat_zar', 'monthly', v_m), 0), 0),
                'nut_zar', public._report_target_exact('cost_raw_material_zar', 'monthly', v_m),
                'plant_zar', (SELECT NULLIF(SUM(COALESCE(public._report_target_exact(x.k, 'monthly', v_m), 0)), 0)
                              FROM (SELECT DISTINCT budget_metric_key AS k FROM public.cost_categories
                                    WHERE is_active AND budget_metric_key IS NOT NULL) x)) END;

            v_months := v_months || jsonb_build_object(
                'month', v_m, 'part', (v_m + interval '1 month - 1 day')::date > v_today,
                'estimated', (v_c ->> 'estimated')::boolean, 'flags', v_c -> 'flags', 'check_zar', v_c -> 'check_zar',
                'pnl', v_c -> 'pnl', 'budget', v_bud, 'kernel', v_c -> 'kernel', 'oil', v_c -> 'oil',
                'products', v_prods, 'costs', v_c -> 'costs', 'transfers', v_c -> 'transfers',
                'sold', jsonb_build_object('sales_zar', v_ssales, 'margin_zar', CASE WHEN v_scomplete THEN round(v_smarg, 2) END, 'margin_pct', v_pct,
                                           'known', v_sknown),
                -- Production-basis margin: known when enough of the month's kg cracked (or, in a month with no
                -- cracking, of the running pool) has a nut price.
                'nut_coverage_pct', v_covm, 'pool_nut_coverage_pct', v_covp,
                'margin_known', COALESCE(COALESCE(v_covm, v_covp) >= v_covmin, false),
                'kernel_cost_known', v_kknown, 'oil_cost_known', v_oknown,
                'kernel_cost_per_kg_used', v_kcpk, 'oil_cost_per_kg_used', v_ocpk,
                'kernel_cost_by_product', v_kby, 'kernel_split_price', v_sp -> 'price_used',
                'kernel_split_flags', COALESCE(v_sp -> 'flags', '[]'::jsonb),
                -- What the running cost per kg rests on (packing is only saved when a job card is approved).
                'pool', jsonb_build_object('cracked_kg', v_kc, 'packed_kg', v_kk, 'oil_kg', v_ok, 'priced_cracked_kg', v_kcp));
        END IF;
        v_m := (v_m + interval '1 month')::date;
    END LOOP;

    -- Customers, year to date: sales value minus kg x the running cost per kg in the sale month.
    SELECT COALESCE(jsonb_agg(x ORDER BY (x ->> 'sales_zar')::numeric DESC NULLS LAST), '[]'::jsonb) INTO v_cust
    FROM (
        SELECT jsonb_build_object(
                   'customer', COALESCE(MAX(COALESCE(NULLIF(c.trading_name, ''), c.company_name)), MAX(l.customer_name), 'Not named'),
                   'customer_id', l.customer_id,
                   'products', jsonb_agg(DISTINCT l.product),
                   'kg', SUM(l.kg), 'sales_zar', SUM(l.value),
                   'cost_zar', round(SUM(lc.cost), 2),
                   'margin_zar', CASE WHEN bool_and(lc.cost IS NOT NULL) THEN round(SUM(l.value) - SUM(lc.cost), 2) END,
                   'margin_pct', CASE WHEN SUM(l.value) > 0 AND bool_and(lc.cost IS NOT NULL)
                                      THEN round((SUM(l.value) - SUM(lc.cost)) / SUM(l.value) * 100, 1) END,
                   'uncosted_kg', SUM(CASE WHEN lc.cost IS NULL THEN l.kg ELSE 0 END),
                   'cost_known', bool_and(lc.known)) AS x
        FROM public._cost_sales_lines(v_start, v_end) l
        LEFT JOIN public.contacts c ON c.id = l.customer_id
        CROSS JOIN LATERAL (
            SELECT CASE
                WHEN l.product IN ('shell', 'protein', 'cake', 'oil_other') THEN l.value
                WHEN l.product LIKE 'kernel\_%' THEN l.kg * COALESCE((v_cpk #>> ARRAY[to_char(l.d, 'YYYY-MM'), 'kernel_by', l.product])::numeric,
                                                                  (v_cpk #>> ARRAY[to_char(l.d, 'YYYY-MM'), 'kernel'])::numeric)
                ELSE l.kg * (v_cpk #>> ARRAY[to_char(l.d, 'YYYY-MM'), 'oil'])::numeric END AS cost,
                   CASE
                WHEN l.product IN ('shell', 'protein', 'cake', 'oil_other') THEN true
                WHEN l.product LIKE 'kernel\_%' THEN COALESCE((v_cpk #>> ARRAY[to_char(l.d, 'YYYY-MM'), 'kernel_known'])::boolean, false)
                ELSE COALESCE((v_cpk #>> ARRAY[to_char(l.d, 'YYYY-MM'), 'oil_known'])::boolean, false) END AS known) lc
        GROUP BY l.customer_id, CASE WHEN l.customer_id IS NULL THEN lower(COALESCE(l.customer_name, '')) END
        LIMIT 500
    ) q;

    RETURN jsonb_build_object(
        'success', true, 'fy', p_fy, 'today', v_today, 'sees_prices', v_prices, 'pool_start', v_pool,
        'floors', v_floor, 'months', v_months, 'alerts', v_alerts, 'customers', v_cust,
        'has_nut_prices', EXISTS (SELECT 1 FROM public.nut_prices WHERE is_active) OR EXISTS (SELECT 1 FROM public.delivery_nut_prices),
        'has_costs', EXISTS (SELECT 1 FROM public.monthly_costs WHERE month BETWEEN v_start AND v_end),
        'nut_coverage_min_pct', v_covmin, 'pool_nut_coverage_pct', v_covp, 'kernel_split', v_split);
END;
$$;

-- ----------------------------------------------------------------------------
-- Selftest: body from 20261130130000 plus cases 3 and 4 (the split).
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._cost_allocate_selftest()
RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE
AS $$
DECLARE
    r  jsonb;
    r2 jsonb;
    v_checks jsonb := '[]'::jsonb;
    v_ok boolean := true;
    c record;
BEGIN
    -- Case 1: two batches, all four split rules, shell + oil by-products, two transfers.
    --   nut + transport 150,000; monthly costs 39,000; total in 189,000.
    --   Overheads 10,000 by sales value: kernel side 170,000 of 191,000 -> 8,900.52 kernel, 1,099.48 oil.
    --   Kernel net = 150,000 + 20,000 + 4,000 + 8,900.52 - 4,000 shell - 10,000 transfers = 168,900.52
    --   Oil net    = 10,000 transfers + 5,000 + 1,099.48 - 1,000 protein = 15,099.48
    --   Out = 168,900.52 + 15,099.48 + 4,000 + 1,000 = 189,000.00
    r := public._cost_allocate('{
      "batches":[
        {"kernel_id":"b1","batch":"B1","cracked_kg":6000,"packed_kg":1500,"packed":{"kernel_sound":1200,"kernel_butter":300},"recognised_zar":90000,"nut_final":true},
        {"kernel_id":"b2","batch":"B2","cracked_kg":4000,"packed_kg":500,"packed":{"kernel_sound":500},"recognised_zar":60000,"nut_final":true}],
      "costs":[{"amount":20000,"basis":"kg_cracked"},{"amount":5000,"basis":"kg_oil_raws"},{"amount":4000,"basis":"kg_packed"},{"amount":10000,"basis":"sales_value"}],
      "sales":{"kernel_sound":{"kg":1000,"value":150000},"kernel_butter":{"kg":200,"value":16000},"shell":{"kg":3000,"value":4000},
               "crude_oil":{"kg":500,"value":20000},"protein":{"kg":100,"value":1000}},
      "transfers":[{"material":"oil_kernel","kg":800,"value":8000,"priced":true},{"material":"cracker_dust","kg":1000,"value":2000,"priced":true}],
      "oil_out":{"crude_oil":400,"food_grade_oil":100}}'::jsonb);

    FOR c IN SELECT * FROM (VALUES
        ('case 1: total in',                 round((r ->> 'total_in_zar')::numeric, 2),                189000.00),
        ('case 1: total in = total out',     (r ->> 'check_zar')::numeric,                             0.00),
        ('case 1: kernel net',               round((r #>> '{kernel,net_zar}')::numeric, 2),            168900.52),
        ('case 1: oil net',                  round((r #>> '{oil,net_zar}')::numeric, 2),               15099.48),
        ('case 1: kernel cost per kg',       round((r #>> '{kernel,cost_per_kg}')::numeric, 4),        84.4503),
        ('case 1: oil cost per kg',          round((r #>> '{oil,cost_per_kg}')::numeric, 4),           30.1990),
        ('case 1: batch B1',                 round((r #>> '{batches,0,total_zar}')::numeric, 2),       101940.31),
        ('case 1: batch B2',                 round((r #>> '{batches,1,total_zar}')::numeric, 2),       66960.21),
        ('case 1: nothing left off batches', round((r #>> '{kernel,not_on_batches_zar}')::numeric, 2), 0.00),
        ('case 1: final (no flags)',         CASE WHEN (r ->> 'estimated')::boolean THEN 1 ELSE 0 END::numeric, 0)
    ) AS t(name, got, want) LOOP
        v_ok := v_ok AND c.got IS NOT DISTINCT FROM c.want;
        v_checks := v_checks || jsonb_build_object('check', c.name, 'got', c.got, 'want', c.want, 'ok', c.got IS NOT DISTINCT FROM c.want);
    END LOOP;

    -- Case 2: no sales, packaging by kg packed but nothing packed, an unpriced transfer, an estimated
    -- and a missing nut price. Shared costs split by kg out; packaging cannot reach a batch.
    --   in = 30,000 + 12,000 = 42,000. Overheads 6,000: kernel packed 0, oil 1,000 kg -> all to oil.
    r2 := public._cost_allocate('{
      "batches":[{"kernel_id":"b3","batch":"B3","cracked_kg":5000,"packed_kg":0,"recognised_zar":30000,"nut_final":false},
                 {"kernel_id":"b4","batch":"B4","cracked_kg":1000,"packed_kg":0,"recognised_zar":0,"nut_missing":true}],
      "costs":[{"amount":3000,"basis":"kg_cracked"},{"amount":3000,"basis":"kg_packed"},{"amount":6000,"basis":"sales_value"}],
      "sales":{},
      "transfers":[{"material":"oil_kernel","kg":500,"value":0,"priced":false}],
      "oil_out":{"crude_oil":1000}}'::jsonb);

    FOR c IN SELECT * FROM (VALUES
        ('case 2: total in',                  round((r2 ->> 'total_in_zar')::numeric, 2),                42000.00),
        ('case 2: total in = total out',      (r2 ->> 'check_zar')::numeric,                             0.00),
        ('case 2: kernel net',                round((r2 #>> '{kernel,net_zar}')::numeric, 2),            36000.00),
        ('case 2: oil net',                   round((r2 #>> '{oil,net_zar}')::numeric, 2),               6000.00),
        ('case 2: packaging left off batches',round((r2 #>> '{kernel,not_on_batches_zar}')::numeric, 2), 3000.00),
        ('case 2: batch B3 (5/6 of 3,000)',   round((r2 #>> '{batches,0,total_zar}')::numeric, 2),       32500.00),
        ('case 2: estimated',                 CASE WHEN (r2 ->> 'estimated')::boolean THEN 1 ELSE 0 END::numeric, 1),
        ('case 2: flags', (SELECT count(*) FROM jsonb_array_elements_text(r2 -> 'flags') f
                           WHERE f IN ('shared_split_by_output', 'transfer_unpriced:oil_kernel', 'nut_price_missing:1',
                                       'nut_price_estimated:1', 'no_kernel_packed', 'kernel_costs_not_on_batches'))::numeric, 6)
    ) AS t(name, got, want) LOOP
        v_ok := v_ok AND c.got IS NOT DISTINCT FROM c.want;
        v_checks := v_checks || jsonb_build_object('check', c.name, 'got', c.got, 'want', c.want, 'ok', c.got IS NOT DISTINCT FROM c.want);
    END LOOP;

    -- Case 3 (13 Dec 2026): kernel cost 100,000 shared by relative sales value. Sound 1,000 kg at R200,
    -- butter 500 kg at R80, fines 100 kg with no price (takes the average priced R160). Weights:
    -- 200,000 + 40,000 + 16,000 = 256,000 -> R0.390625 of cost per rand of value.
    r := public._cost_split_by_value(100000, '{"kernel_sound":{"made_kg":1000,"price":200},"kernel_butter":{"made_kg":500,"price":80},"kernel_other":{"made_kg":100}}'::jsonb);
    -- Case 4: no prices at all -> the same cost per kg for everything (9,000 over 300 kg).
    r2 := public._cost_split_by_value(9000, '{"a":{"made_kg":100},"b":{"made_kg":200}}'::jsonb);
    FOR c IN SELECT * FROM (VALUES
        ('case 3: sound cost per kg',        round((r #>> '{cost_per_kg,kernel_sound}')::numeric, 4),  78.1250),
        ('case 3: butter cost per kg',       round((r #>> '{cost_per_kg,kernel_butter}')::numeric, 4), 31.2500),
        ('case 3: fines at average price',   round((r #>> '{cost_per_kg,kernel_other}')::numeric, 4),  62.5000),
        ('case 3: all cost shared out',      (r ->> 'check_zar')::numeric,                             0.00),
        ('case 3: flagged missing price',    (SELECT count(*) FROM jsonb_array_elements_text(r -> 'flags') f WHERE f = 'price_missing:kernel_other')::numeric, 1),
        ('case 4: same per kg, no prices',   round((r2 #>> '{cost_per_kg,b}')::numeric, 4),            30.0000),
        ('case 4: all cost shared out',      (r2 ->> 'check_zar')::numeric,                            0.00)
    ) AS t(name, got, want) LOOP
        v_ok := v_ok AND c.got IS NOT DISTINCT FROM c.want;
        v_checks := v_checks || jsonb_build_object('check', c.name, 'got', c.got, 'want', c.want, 'ok', c.got IS NOT DISTINCT FROM c.want);
    END LOOP;

    RETURN jsonb_build_object('ok', v_ok, 'checks', v_checks);
END;
$$;

-- ----------------------------------------------------------------------------
-- Settings read: body from 20261213120000 plus kernel_cost_split.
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
        'kernel_cost_split', COALESCE((SELECT value #>> '{}' FROM public.costing_settings WHERE key = 'kernel_cost_split'), 'sales_value'),
        'sound_styles', COALESCE((SELECT jsonb_agg(style_code ORDER BY style_code) FROM public.kernel_style_registry WHERE category = 'sound_kernel'), '[]'::jsonb));
END;
$$;

REVOKE ALL ON FUNCTION public._cost_split_by_value(numeric, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_kernel_cost_split(text) TO anon, authenticated, service_role;
INSERT INTO public.role_permissions (role_id, object_type, object_name, operation, allowed)
SELECT DISTINCT rp.role_id, 'function', 'save_kernel_cost_split', 'EXECUTE', true
FROM public.role_permissions rp
WHERE rp.object_type = 'function' AND rp.object_name = 'get_costs_settings' AND rp.allowed
  AND NOT EXISTS (SELECT 1 FROM public.role_permissions x
                  WHERE x.role_id = rp.role_id AND x.object_type = 'function' AND x.object_name = 'save_kernel_cost_split' AND x.operation = 'EXECUTE');

NOTIFY pgrst, 'reload schema';
