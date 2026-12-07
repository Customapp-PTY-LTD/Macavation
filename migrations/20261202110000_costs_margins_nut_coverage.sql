-- ============================================================================
-- Costs & margins: say "not known yet" instead of impossible margins (fix 3, 2 Dec 2026).
--
-- With almost no nut prices or monthly costs entered, Costs & margins showed confident figures such as
-- a 99.8% margin (Oct 2026: R4,750 of nut cost, all of it collection transport, against 4,713 kg cracked
-- with no nut price), 100.1% "margin on what was sold" and an oil cost per kg of R -0.17 (by-product
-- credits with no oil-plant costs). The same numbers could raise or hide low-margin alerts.
--
-- get_costs_margins (body from 20261130130000; DEV matched it apart from stripped comments) now also returns:
--   per month   nut_coverage_pct        % of the month's kg cracked that has a nut price (null: nothing cracked)
--               pool_nut_coverage_pct   the same over the running pool (pool start to that month)
--               margin_known            coverage (month, else pool) >= nut_coverage_min_pct
--               kernel_cost_known / oil_cost_known   running cost per kg is trusted: pool coverage >= min
--                                       AND the cost per kg is above zero
--               sold.known              every main product sold that month has a trusted cost
--               products[].cost_known   per product
--               pool.priced_cracked_kg
--   customers[] cost_known              every main-product line has a trusted cost
--   top level   nut_coverage_min_pct (90), pool_nut_coverage_pct
--   alerts      raised only when the cost is known (product: cost_known, total: sold.known).
-- Every existing field keeps its value; the gates (portal_actor_sees_margins, portal_actor_sees_prices)
-- are exactly as they were. The costing engine (_cost_allocate, _cost_month) is not changed.
--
-- _margin_attention_items (body from 20261130150000, identical on DEV): batch alerts skip batches with no
-- nut price, the same way they already skip batches with no cracking record.
--
-- Idempotent. Needs 20261130130000, 20261130150000.
-- ============================================================================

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
        v_ocpk := CASE WHEN v_ok > 0 THEN v_on / v_ok END;
        -- A running cost per kg is trusted only when enough of the kg cracked has a nut price and it is above zero
        -- (by-product credits with no costs entered push it to zero or below).
        v_kknown := COALESCE(v_covp >= v_covmin, false) AND COALESCE(v_kcpk > 0, false);
        v_oknown := COALESCE(v_covp >= v_covmin, false) AND COALESCE(v_ocpk > 0, false);
        v_cpk := v_cpk || jsonb_build_object(to_char(v_m, 'YYYY-MM'), jsonb_build_object('kernel', v_kcpk, 'oil', v_ocpk,
                                                                                       'kernel_known', v_kknown, 'oil_known', v_oknown));

        IF v_m >= v_start THEN
            v_prods := '[]'::jsonb;
            v_ssales := 0; v_smarg := 0; v_scomplete := true; v_sknown := true;
            FOR p IN SELECT x FROM jsonb_array_elements(v_c -> 'products') x LOOP
                v_cost := CASE
                    WHEN (p ->> 'byproduct')::boolean THEN (p ->> 'sales_zar')::numeric
                    WHEN p ->> 'product' LIKE 'kernel\_%' THEN (p ->> 'sold_kg')::numeric * v_kcpk
                    ELSE (p ->> 'sold_kg')::numeric * v_ocpk END;
                v_pct := CASE WHEN COALESCE((p ->> 'sales_zar')::numeric, 0) > 0 AND v_cost IS NOT NULL
                              THEN round(((p ->> 'sales_zar')::numeric - v_cost) / (p ->> 'sales_zar')::numeric * 100, 1) END;
                v_pknown := CASE WHEN (p ->> 'byproduct')::boolean THEN true
                                 WHEN p ->> 'product' LIKE 'kernel\_%' THEN v_kknown ELSE v_oknown END;
                IF NOT (p ->> 'byproduct')::boolean AND COALESCE((p ->> 'sales_zar')::numeric, 0) <> 0 THEN
                    v_sknown := v_sknown AND v_pknown;
                    v_ssales := v_ssales + (p ->> 'sales_zar')::numeric;
                    IF v_cost IS NULL THEN v_scomplete := false; ELSE v_smarg := v_smarg + (p ->> 'sales_zar')::numeric - v_cost; END IF;
                END IF;
                v_prods := v_prods || (p || jsonb_build_object(
                    'cost_per_kg_used', CASE WHEN p ->> 'product' LIKE 'kernel\_%' THEN v_kcpk WHEN NOT (p ->> 'byproduct')::boolean THEN v_ocpk END,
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
                WHEN l.product LIKE 'kernel\_%' THEN l.kg * (v_cpk #>> ARRAY[to_char(l.d, 'YYYY-MM'), 'kernel'])::numeric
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
        'nut_coverage_min_pct', v_covmin, 'pool_nut_coverage_pct', v_covp);
END;
$$;

CREATE OR REPLACE FUNCTION public._margin_attention_items()
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_today date := public._sast_today();
    v_fy    int;
    v_fys   int[];
    v_items jsonb := '[]'::jsonb;
    v_r     jsonb;
    a       jsonb;
    b       jsonb;
    v_floor numeric;
    v_names jsonb := '{"kernel_sound":"Sound kernel","kernel_butter":"Butter styles","kernel_other":"Other kernel",
                       "crude_oil":"Crude oil","food_grade_oil":"Food grade oil","total":"Whole business"}'::jsonb;
BEGIN
    IF NOT public.portal_actor_sees_margins() OR NOT EXISTS (SELECT 1 FROM public.margin_floors) THEN
        RETURN '[]'::jsonb;
    END IF;
    v_fy  := extract(year FROM v_today)::int + CASE WHEN extract(month FROM v_today) >= 4 THEN 1 ELSE 0 END;
    v_fys := ARRAY[v_fy];
    IF extract(month FROM v_today) BETWEEN 4 AND 6 THEN v_fys := ARRAY[v_fy - 1, v_fy]; END IF;

    FOREACH v_fy IN ARRAY v_fys LOOP
        v_r := public.get_costs_margins(v_fy);
        FOR a IN SELECT x FROM jsonb_array_elements(COALESCE(v_r -> 'alerts', '[]'::jsonb)) x
                 WHERE (x ->> 'month')::date >= (date_trunc('month', v_today) - interval '3 months')::date LOOP
            v_items := v_items || jsonb_build_object(
                'severity', CASE WHEN (a ->> 'margin_pct')::numeric < 0 THEN 'bad' ELSE 'warn' END,
                'kind', 'margin_below_floor', 'kernel_id', NULL, 'batch_number', NULL, 'section', NULL,
                'route', 'costs-margins',
                'text', COALESCE(v_names ->> (a ->> 'product'), a ->> 'product') || ' margin in '
                        || to_char((a ->> 'month')::date, 'FMMonth YYYY') || ' was '
                        || to_char((a ->> 'margin_pct')::numeric, 'FM990D0') || '%, below the '
                        || to_char((a ->> 'floor_pct')::numeric, 'FM990D0') || '% floor (estimated until that month''s costs and nut prices are in).');
        END LOOP;
    END LOOP;

    v_floor := (SELECT min_margin_pct FROM public.margin_floors WHERE product = 'kernel_sound');
    IF v_floor IS NOT NULL THEN
        v_r := public.get_batch_margins(v_fys[array_upper(v_fys, 1)]);
        FOR b IN SELECT x FROM jsonb_array_elements(COALESCE(v_r -> 'batches', '[]'::jsonb)) x
                 WHERE (x ->> 'margin_pct') IS NOT NULL
                   AND (x ->> 'margin_pct')::numeric < v_floor
                   AND NOT COALESCE((x ->> 'no_cracking_record')::boolean, false)
                   AND NOT COALESCE((x ->> 'nut_missing')::boolean, false)   -- no alert from a batch with no nut price
                   AND (x ->> 'packed_kg')::numeric >= 0.15 * (x ->> 'cracked_kg')::numeric
                   AND ((x -> 'months') ? to_char(v_today, 'YYYY-MM')
                        OR (x -> 'months') ? to_char(v_today - interval '1 month', 'YYYY-MM'))
                 LIMIT 20 LOOP
            v_items := v_items || jsonb_build_object(
                'severity', CASE WHEN (b ->> 'margin_pct')::numeric < 0 THEN 'bad' ELSE 'warn' END,
                'kind', 'batch_margin_below_floor', 'kernel_id', b ->> 'kernel_id', 'batch_number', b ->> 'batch',
                'section', NULL, 'route', 'costs-margins',
                'text', 'Batch ' || (b ->> 'batch') || ' estimated margin is ' || to_char((b ->> 'margin_pct')::numeric, 'FM990D0')
                        || '%, below the ' || to_char(v_floor, 'FM990D0') || '% floor for sound kernel.');
        END LOOP;
    END IF;
    RETURN v_items;
END;
$$;

REVOKE ALL ON FUNCTION public._margin_attention_items() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_costs_margins(integer) TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
