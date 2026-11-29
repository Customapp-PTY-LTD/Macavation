-- Budgets (Mike's MacView PLAN.budgets, round 4, 28 Nov 2026).
--
-- DECISION: a budget IS a monthly target. There is one set of numbers: report_period_targets with
-- period_type 'monthly'. The Budgets screen is a financial-year view of those same rows with the
-- actuals beside them; the Targets screen keeps editing the same rows. So a budget typed on either
-- screen shows on both, and on the weekly/monthly reports that already compare against targets.
-- Nothing here creates a second, competing table of numbers.
--
-- What this adds:
--   1. A 'budget' report section that no report template references (same trick as the
--      'performance' section, 20260904100000): its metrics can hold targets but never print.
--   2. Budget-only metrics: kernel and oil sales kg, price per kg budgets, and five cost lines
--      (raw material, labour, energy, packaging, overheads). Costs have NO actuals yet: we don't
--      record what Macavation pays for nuts or other costs (see the margins question sheet).
--      These carry source_kind 'manual' so the report resolver never invents a figure for them;
--      the Budgets function works out the sales kg and price actuals itself (_budget_actual).
--   3. get_budget_year(fy): every budget line x month with budget, actual, the budget to date for
--      the current part-month (Mike's rule: a whole month counts in full, other days at
--      month / 4 per 7 days, i.e. month / 28 a day) and year-to-date. Rand lines are blanked for
--      roles without "See costs and prices".
--   4. set_budget_month(metric, month, value): needs reports.target.edit, and for rand lines the
--      price switch too. Writes the same report_period_targets row the Targets screen writes.
--   5. Price gate on the Targets screen itself (get_report_targets_grid -> __all + gate) so the
--      rand targets and the new cost budgets don't leak there to roles without the switch, and
--      upsert_report_period_target refuses rand metrics for those roles.
--   6. 'budgets' feature (Finance group) + role grants.
--
-- Needs 20261128170000 (portal_actor_sees_prices, portal_actor_has_action from 150000).

-- ----------------------------------------------------------------------------
-- 1-2. Section and budget-only metrics.
-- ----------------------------------------------------------------------------
INSERT INTO public.report_sections (section_key, label, description, render_kind, period_types)
VALUES ('budget', 'Budget',
        'Budget-only lines (sales kg, price per kg, costs). Targets only - no template includes '
        'this section, so it never appears on a generated report.',
        'metric_table', ARRAY['monthly'])
ON CONFLICT (section_key) DO UPDATE SET label = EXCLUDED.label, description = EXCLUDED.description, updated_at = now();

INSERT INTO public.report_metrics
    (metric_key, label, admin_label, section_key, division, unit, aggregation, source_kind,
     source_args, period_types, has_target, display_order)
VALUES
    ('kernel_sales_kg',          'Kernel sold (kg)',          'Kernel sold (kg)',            'budget', 'kernel',  'kg',  'sum_over_period',  'manual', '{}'::jsonb, ARRAY['monthly'], true, 10),
    ('oil_sales_kg',             'Oil-plant products sold (kg)', 'Oil-plant products sold (kg)', 'budget', 'oil', 'kg',  'sum_over_period',  'manual', '{}'::jsonb, ARRAY['monthly'], true, 20),
    ('kernel_price_per_kg_zar',  'Kernel price per kg',       'Kernel price per kg (R)',     'budget', 'finance', 'zar', 'as_at_period_end', 'manual', '{}'::jsonb, ARRAY['monthly'], true, 30),
    ('oil_price_per_kg_zar',     'Oil-plant price per kg',    'Oil-plant price per kg (R)',  'budget', 'finance', 'zar', 'as_at_period_end', 'manual', '{}'::jsonb, ARRAY['monthly'], true, 40),
    ('cost_raw_material_zar',    'Raw material cost',         'Raw material cost (budget)',  'budget', 'finance', 'zar', 'sum_over_period',  'manual', '{}'::jsonb, ARRAY['monthly'], true, 50),
    ('cost_labour_zar',          'Labour cost',               'Labour cost (budget)',        'budget', 'finance', 'zar', 'sum_over_period',  'manual', '{}'::jsonb, ARRAY['monthly'], true, 60),
    ('cost_energy_zar',          'Energy cost',               'Energy cost (budget)',        'budget', 'finance', 'zar', 'sum_over_period',  'manual', '{}'::jsonb, ARRAY['monthly'], true, 70),
    ('cost_packaging_zar',       'Packaging cost',            'Packaging cost (budget)',     'budget', 'finance', 'zar', 'sum_over_period',  'manual', '{}'::jsonb, ARRAY['monthly'], true, 80),
    ('cost_overheads_zar',       'Overheads',                 'Overheads (budget)',          'budget', 'finance', 'zar', 'sum_over_period',  'manual', '{}'::jsonb, ARRAY['monthly'], true, 90)
ON CONFLICT (metric_key) DO UPDATE SET
    label = EXCLUDED.label, admin_label = EXCLUDED.admin_label, section_key = EXCLUDED.section_key,
    division = EXCLUDED.division, unit = EXCLUDED.unit, aggregation = EXCLUDED.aggregation,
    period_types = EXCLUDED.period_types, has_target = true, is_active = true, updated_at = now();

-- ----------------------------------------------------------------------------
-- Mike's period-scaling rule (MacView mScale): whole calendar months inside [a, b] count in full;
-- every other day counts month / 4 / 7.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.budget_scale_month(p_month_budget numeric, p_from date, p_to date)
RETURNS numeric
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
    x  date := p_from;
    ms date;
    me date;
    t  numeric := 0;
BEGIN
    IF p_month_budget IS NULL OR p_from IS NULL OR p_to IS NULL OR p_to < p_from THEN
        RETURN NULL;
    END IF;
    WHILE x <= p_to LOOP
        ms := date_trunc('month', x)::date;
        me := (ms + INTERVAL '1 month' - INTERVAL '1 day')::date;
        IF x = ms AND me <= p_to THEN
            t := t + p_month_budget;
            x := me + 1;
        ELSE
            t := t + p_month_budget / 28.0;
            x := x + 1;
        END IF;
    END LOOP;
    RETURN round(t, 2);
END;
$$;

-- ----------------------------------------------------------------------------
-- Actual for one budget line over [from, to]. Existing metrics use the report resolver (the same
-- figure the weekly/monthly reports print); the budget-only lines are worked out here.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._budget_actual(p_key text, p_from date, p_to date)
RETURNS numeric
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v numeric;
    k numeric;
BEGIN
    CASE p_key
        WHEN 'kernel_sales_kg' THEN
            SELECT SUM(s.quantity_kg) INTO v FROM public.data_kernel_sales_lines s
            WHERE s.sale_date BETWEEN p_from AND p_to;
        WHEN 'oil_sales_kg' THEN
            -- Both channels; a local row carrying export_register_id is the register's own line.
            SELECT NULLIF(COALESCE((SELECT SUM(e.weight_kg) FROM public.data_oil_export_register e
                                     WHERE e.export_date BETWEEN p_from AND p_to), 0)
                        + COALESCE((SELECT SUM(s.quantity_kg) FROM public.data_oil_sales_lines s
                                     WHERE s.sale_date BETWEEN p_from AND p_to AND s.export_register_id IS NULL), 0), 0)
              INTO v;
        WHEN 'kernel_price_per_kg_zar' THEN
            k := public._budget_actual('kernel_sales_kg', p_from, p_to);
            v := public.resolve_report_metric_value('kernel_sales_excl_vat_zar', p_from, p_to);
            v := CASE WHEN COALESCE(k, 0) > 0 AND v IS NOT NULL THEN round(v / k, 2) END;
        WHEN 'oil_price_per_kg_zar' THEN
            k := public._budget_actual('oil_sales_kg', p_from, p_to);
            v := public.resolve_report_metric_value('oil_sales_excl_vat_zar', p_from, p_to);
            v := CASE WHEN COALESCE(k, 0) > 0 AND v IS NOT NULL THEN round(v / k, 2) END;
        WHEN 'cost_raw_material_zar', 'cost_labour_zar', 'cost_energy_zar', 'cost_packaging_zar', 'cost_overheads_zar' THEN
            v := NULL;   -- not captured anywhere yet (margins question sheet for Mike, 27 Nov 2026)
        ELSE
            v := public.resolve_report_metric_value(p_key, p_from, p_to);
    END CASE;
    RETURN v;
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. The Budgets screen: one financial year, every line x month.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_budget_year(p_fy integer)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_today   date := (now() AT TIME ZONE 'Africa/Johannesburg')::date;
    v_prices  boolean := public.portal_actor_sees_prices();
    v_lines   jsonb := '[]'::jsonb;
    v_months  jsonb;
    v_m       date;
    v_end     date;
    v_to      date;
    v_bud     numeric;
    v_bud_td  numeric;
    v_act     numeric;
    v_ytd_b   numeric;
    v_ytd_a   numeric;
    v_ytd_n   integer;
    v_money   boolean;
    v_price   boolean;
    r         record;
BEGIN
    IF p_fy IS NULL OR p_fy < 2000 OR p_fy > 2100 THEN
        RETURN jsonb_build_object('success', false, 'error', 'A financial year is required.');
    END IF;

    FOR r IN
        SELECT l.ord, l.grp, l.key, l.lower_is_better, m.unit, COALESCE(m.admin_label, m.label) AS label
        FROM (VALUES
            (1,  'Intake',      'nis_procured_kg',            false),
            (2,  'Production',  'kernel_nis_cracking_kg',     false),
            (3,  'Production',  'kernel_sk_packing_kg',       false),
            (4,  'Oil plant',   'oil_food_grade_produced_kg', false),
            (5,  'Oil plant',   'oil_cosmetic_produced_kg',   false),
            (6,  'Oil plant',   'oil_protein_produced_kg',    false),
            (7,  'Sales',       'kernel_sales_kg',            false),
            (8,  'Sales',       'kernel_sales_excl_vat_zar',  false),
            (9,  'Sales',       'kernel_price_per_kg_zar',    false),
            (10, 'Sales',       'oil_sales_kg',               false),
            (11, 'Sales',       'oil_sales_excl_vat_zar',     false),
            (12, 'Sales',       'oil_price_per_kg_zar',       false),
            (13, 'Costs',       'cost_raw_material_zar',      true),
            (14, 'Costs',       'cost_labour_zar',            true),
            (15, 'Costs',       'cost_energy_zar',            true),
            (16, 'Costs',       'cost_packaging_zar',         true),
            (17, 'Costs',       'cost_overheads_zar',         true)
        ) AS l(ord, grp, key, lower_is_better)
        JOIN public.report_metrics m ON m.metric_key = l.key AND m.is_active
        ORDER BY l.ord
    LOOP
        v_money := r.unit = 'zar';
        v_price := r.key LIKE '%price_per_kg%';
        v_months := '[]'::jsonb;
        v_ytd_b := NULL; v_ytd_a := NULL; v_ytd_n := 0;

        FOR i IN 0..11 LOOP
            v_m   := (MAKE_DATE(p_fy - 1, 4, 1) + make_interval(months => i))::date;
            v_end := (v_m + INTERVAL '1 month' - INTERVAL '1 day')::date;
            v_bud := public._report_target_exact(r.key, 'monthly', v_m);
            v_act := NULL; v_bud_td := NULL;

            IF v_m <= v_today THEN
                v_to  := LEAST(v_end, v_today);
                v_act := public._budget_actual(r.key, v_m, v_to);
                -- A price is a rate, not a total: the part-month budget is the month's price itself.
                v_bud_td := CASE WHEN v_price THEN v_bud ELSE public.budget_scale_month(v_bud, v_m, v_to) END;
                IF v_price THEN
                    IF v_bud IS NOT NULL THEN v_ytd_b := COALESCE(v_ytd_b, 0) + v_bud; v_ytd_n := v_ytd_n + 1; END IF;
                ELSE
                    IF v_bud_td IS NOT NULL THEN v_ytd_b := COALESCE(v_ytd_b, 0) + v_bud_td; END IF;
                    IF v_act IS NOT NULL THEN v_ytd_a := COALESCE(v_ytd_a, 0) + v_act; END IF;
                END IF;
            END IF;

            v_months := v_months || jsonb_build_object(
                'month', v_m,
                'part', v_m <= v_today AND v_end > v_today,
                'future', v_m > v_today,
                'budget', CASE WHEN v_money AND NOT v_prices THEN NULL ELSE v_bud END,
                'budget_to_date', CASE WHEN v_money AND NOT v_prices THEN NULL ELSE v_bud_td END,
                'actual', CASE WHEN v_money AND NOT v_prices THEN NULL ELSE v_act END);
        END LOOP;

        IF v_price THEN
            -- Year to date: average of the monthly price budgets so far; actual = YTD rand / YTD kg.
            v_ytd_b := CASE WHEN v_ytd_n > 0 THEN round(v_ytd_b / v_ytd_n, 2) END;
            v_ytd_a := public._budget_actual(r.key, MAKE_DATE(p_fy - 1, 4, 1), LEAST(MAKE_DATE(p_fy, 3, 31), v_today));
        END IF;

        v_lines := v_lines || jsonb_build_object(
            'key', r.key, 'label', r.label, 'group', r.grp, 'unit', r.unit,
            'money', v_money, 'price', v_price, 'lower_is_better', r.lower_is_better,
            'hidden', v_money AND NOT v_prices,
            'has_actual', r.key NOT LIKE 'cost\_%',
            'months', v_months,
            'ytd_budget', CASE WHEN v_money AND NOT v_prices THEN NULL ELSE v_ytd_b END,
            'ytd_actual', CASE WHEN v_money AND NOT v_prices OR MAKE_DATE(p_fy - 1, 4, 1) > v_today THEN NULL ELSE v_ytd_a END);
    END LOOP;

    RETURN jsonb_build_object(
        'success', true, 'fy', p_fy, 'today', v_today,
        'sees_prices', v_prices,
        'can_edit', public.portal_actor_has_action('reports.target.edit'),
        'lines', v_lines);
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. Save one month's budget (the same row the Targets screen saves). NULL value = no change.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_budget_month(p_metric_key text, p_month date, p_value numeric)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_unit  text;
    v_start date := date_trunc('month', p_month)::date;
BEGIN
    IF NOT public.portal_actor_has_action('reports.target.edit') THEN
        RETURN jsonb_build_object('success', false, 'error', 'You do not have permission to change budgets.');
    END IF;
    SELECT unit INTO v_unit FROM public.report_metrics WHERE metric_key = p_metric_key AND is_active AND has_target;
    IF v_unit IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'Unknown budget line.');
    END IF;
    IF v_unit = 'zar' AND NOT public.portal_actor_sees_prices() THEN
        RETURN jsonb_build_object('success', false, 'error', 'Rand budgets need the "See costs and prices" setting.');
    END IF;
    IF p_month IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'A month is required.');
    END IF;
    IF p_value IS NULL OR p_value < 0 THEN
        RETURN jsonb_build_object('success', false, 'error', 'A budget must be zero or more.');
    END IF;

    INSERT INTO public.report_period_targets (metric_key, period_type, period_start, target_value, set_by)
    VALUES (p_metric_key, 'monthly', v_start, p_value, (SELECT a.actor FROM audit.current_actor() a LIMIT 1))
    ON CONFLICT (metric_key, period_type, period_start) DO UPDATE
        SET target_value = EXCLUDED.target_value, set_by = EXCLUDED.set_by;

    RETURN jsonb_build_object('success', true);
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. Price gate on the Targets screen (rand rows) and on its save.
-- ----------------------------------------------------------------------------
DO $$
BEGIN
    IF to_regprocedure('public.get_report_targets_grid__all(text, integer)') IS NULL THEN
        ALTER FUNCTION public.get_report_targets_grid(text, integer) RENAME TO get_report_targets_grid__all;
    END IF;
    REVOKE EXECUTE ON FUNCTION public.get_report_targets_grid__all(text, integer) FROM PUBLIC, anon, authenticated;
END $$;

CREATE OR REPLACE FUNCTION public.get_report_targets_grid(p_period_type text, p_fy integer)
RETURNS TABLE (
    metric_key text, admin_label text, report_label text, section_key text, section_label text,
    unit text, division text, display_order integer, period_start date, period_index integer,
    period_label text, target_value numeric, notes text, prior_period_start date,
    prior_value numeric, prior_source text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    -- Rand lines are left out for roles without "See costs and prices" (round 4, budgets).
    SELECT g.*
    FROM public.get_report_targets_grid__all(p_period_type, p_fy) g
    WHERE g.unit <> 'zar' OR public.portal_actor_sees_prices();
$$;

CREATE OR REPLACE FUNCTION public.upsert_report_period_target(
    p_metric_key text, p_period_type text, p_period_date date, p_target_value numeric,
    p_notes text DEFAULT NULL::text, p_actor_user_id uuid DEFAULT NULL::uuid)
RETURNS TABLE(success integer, error text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
    v_start date;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.report_metrics WHERE metric_key = p_metric_key AND is_active) THEN
        RETURN QUERY SELECT 0, 'Unknown or inactive metric.';
        RETURN;
    END IF;
    -- Round 4: rand targets/budgets follow the "See costs and prices" switch.
    IF EXISTS (SELECT 1 FROM public.report_metrics WHERE metric_key = p_metric_key AND unit = 'zar')
       AND NOT public.portal_actor_sees_prices() THEN
        RETURN QUERY SELECT 0, 'Rand targets need the "See costs and prices" setting.';
        RETURN;
    END IF;
    IF COALESCE(p_period_type, '') NOT IN ('weekly', 'monthly') THEN
        RETURN QUERY SELECT 0, 'Period type must be weekly or monthly.';
        RETURN;
    END IF;
    IF p_target_value IS NULL OR p_target_value < 0 THEN
        RETURN QUERY SELECT 0, 'Target must be zero or greater.';
        RETURN;
    END IF;

    v_start := public.report_normalise_period_start(p_period_type, p_period_date);
    IF v_start IS NULL THEN
        RETURN QUERY SELECT 0, 'A valid period date is required.';
        RETURN;
    END IF;

    INSERT INTO public.report_period_targets
        (metric_key, period_type, period_start, target_value, notes, set_by)
    VALUES (p_metric_key, p_period_type, v_start, p_target_value, p_notes, p_actor_user_id)
    ON CONFLICT (metric_key, period_type, period_start) DO UPDATE
        SET target_value = EXCLUDED.target_value,
            notes        = EXCLUDED.notes,
            set_by       = EXCLUDED.set_by;

    RETURN QUERY SELECT 1, NULL::text;
END;
$function$;

-- ----------------------------------------------------------------------------
-- 6. Screen and grants. Who opens Budgets: everyone who has Targets, plus every role with
-- "See costs and prices". Rand lines show only with the switch; editing needs reports.target.edit.
-- ----------------------------------------------------------------------------
INSERT INTO public.features (key, name, description, is_active)
VALUES ('budgets', 'Budgets', 'Monthly budget against actual for the financial year (April to March), with variance by month and year to date.', true)
ON CONFLICT (key) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description, is_active = true;

INSERT INTO public.role_features (role_id, feature_id, value)
SELECT DISTINCT r.id, f.id, 'true'
FROM public.roles r CROSS JOIN public.features f
WHERE f.key = 'budgets'
  AND (r.role_name IN ('super_user', 'admin')
       OR r.id IN (SELECT rf.role_id FROM public.role_features rf JOIN public.features f2 ON f2.id = rf.feature_id
                   WHERE f2.key IN ('report-targets-grid', 'see-costs-prices') AND rf.value = 'true'))
ON CONFLICT (role_id, feature_id) DO UPDATE SET value = 'true';

REVOKE ALL ON FUNCTION public._budget_actual(text, date, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.budget_scale_month(numeric, date, date) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_budget_year(integer) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_budget_month(text, date, numeric) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_report_targets_grid(text, integer) TO anon, authenticated, service_role;

INSERT INTO public.role_permissions (role_id, object_type, object_name, operation, allowed)
SELECT DISTINCT rf.role_id, 'function', fn, 'EXECUTE', true
FROM public.role_features rf JOIN public.features f ON f.id = rf.feature_id
CROSS JOIN unnest(ARRAY['get_budget_year', 'set_budget_month']) AS fn
WHERE f.key = 'budgets' AND rf.value = 'true'
  AND NOT EXISTS (SELECT 1 FROM public.role_permissions x
                  WHERE x.role_id = rf.role_id AND x.object_type = 'function' AND x.object_name = fn AND x.operation = 'EXECUTE');

NOTIFY pgrst, 'reload schema';
