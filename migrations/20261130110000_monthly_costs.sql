-- ============================================================================
-- Monthly costs (MacView round 5, phase 2 of 4, 30 Nov 2026).
--
-- Henry (30 Nov 2026): labour, electricity, packaging, transport, maintenance, overheads and the
-- like are typed into a spreadsheet-style grid for now; an ERP integration may follow. So the
-- storage is one row per cost category, month and plant, with a `source` column ('manual',
-- 'import', later 'erp') and who entered it and when. A future integration writes the same rows
-- (source 'erp') and every screen keeps working unchanged.
--
-- Nut collection transport is NOT entered here: it already comes from each delivery's transport cost
-- (20261118090000, the rate sheet 20261127090000 and shared truck loads 20261129110000).
--
-- What this adds:
--   monthly_costs                      the table
--   get_monthly_costs(fy)              the grid: active categories x their plants x 12 months
--   save_monthly_costs(cells, source)  save one cell, a pasted block or an uploaded file in one call
--   _budget_actual                     cost lines now have actuals: the month's costs for the categories
--                                      sharing that Budgets line (raw material follows in phase 3)
--   get_budget_year                    cost lines come from cost_categories (so a new category is a new
--                                      Budgets line); their actuals need "See costs and margins"
--   screen  feature 'monthly-costs' (Finance group) for super_user and admin
--
-- Idempotent. Needs 20261130090000 (cost_categories, portal_actor_sees_margins) and 20261128190000.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.monthly_costs (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    category_id  uuid NOT NULL REFERENCES public.cost_categories(id) ON DELETE RESTRICT,
    plant        text NOT NULL CHECK (plant IN ('kernel', 'oil', 'shared')),
    month        date NOT NULL CHECK (month = date_trunc('month', month)::date),
    amount_zar   numeric(14,2) NOT NULL,
    source       text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'import', 'erp')),
    source_ref   text,
    notes        text,
    entered_by   uuid,
    entered_at   timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT monthly_costs_one_cell UNIQUE (category_id, plant, month)
);
CREATE INDEX IF NOT EXISTS idx_monthly_costs_month ON public.monthly_costs (month);

ALTER TABLE public.monthly_costs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.monthly_costs FROM anon, authenticated;

-- ----------------------------------------------------------------------------
-- The grid.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_monthly_costs(p_fy integer)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_start date;
BEGIN
    IF NOT public.portal_actor_sees_margins() THEN
        RETURN jsonb_build_object('success', false, 'error', 'Monthly costs need the "See costs and margins" setting.');
    END IF;
    IF p_fy IS NULL OR p_fy < 2000 OR p_fy > 2100 THEN
        RETURN jsonb_build_object('success', false, 'error', 'A financial year is required.');
    END IF;
    v_start := make_date(p_fy - 1, 4, 1);

    RETURN jsonb_build_object(
        'success', true, 'fy', p_fy, 'today', public._sast_today(),
        'months', (SELECT jsonb_agg((v_start + make_interval(months => i))::date ORDER BY i) FROM generate_series(0, 11) i),
        'rows', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                       'category_id', c.id, 'category_key', c.key, 'label', c.label, 'plant', p.plant,
                       'basis', CASE p.plant WHEN 'kernel' THEN c.kernel_basis WHEN 'oil' THEN c.oil_basis ELSE c.shared_basis END,
                       'cells', (SELECT COALESCE(jsonb_object_agg(to_char(m.month, 'YYYY-MM-DD'), jsonb_build_object(
                                        'amount', m.amount_zar, 'source', m.source, 'notes', m.notes,
                                        'entered_at', m.entered_at,
                                        'entered_by', COALESCE(NULLIF(btrim(concat_ws(' ', u.first_name, u.last_name)), ''), u.email))), '{}'::jsonb)
                                 FROM public.monthly_costs m
                                 LEFT JOIN public.users u ON u.id = m.entered_by
                                 WHERE m.category_id = c.id AND m.plant = p.plant
                                   AND m.month BETWEEN v_start AND (v_start + interval '11 months')::date))
                   ORDER BY c.display_order, c.label, p.o)
            FROM public.cost_categories c
            CROSS JOIN LATERAL (SELECT x AS plant, array_position(ARRAY['kernel', 'oil', 'shared'], x) AS o
                                FROM unnest(c.plants) x) p
            WHERE c.is_active), '[]'::jsonb),
        -- Costs typed against a category or plant no longer in use still count; list them so they are not lost.
        'orphans', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('label', c.label, 'plant', m.plant, 'month', m.month, 'amount', m.amount_zar))
            FROM public.monthly_costs m JOIN public.cost_categories c ON c.id = m.category_id
            WHERE m.month BETWEEN v_start AND (v_start + interval '11 months')::date
              AND (NOT c.is_active OR NOT (m.plant = ANY (c.plants)))), '[]'::jsonb));
END;
$$;

-- ----------------------------------------------------------------------------
-- Save cells: [{category_id, plant, month, amount}] - amount null or '' clears the cell.
-- p_source: 'manual' (typed or pasted) or 'import' (uploaded file). 'erp' is for a future integration
-- calling with the service role.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.save_monthly_costs(p_cells jsonb, p_source text DEFAULT 'manual', p_source_ref text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    e        jsonb;
    v_cat    record;
    v_plant  text;
    v_month  date;
    v_amt    numeric;
    v_saved  int := 0;
    v_clear  int := 0;
    v_errors jsonb := '[]'::jsonb;
    v_actor  uuid := public._costs_actor();
BEGIN
    IF NOT public.portal_actor_sees_margins() THEN
        RETURN jsonb_build_object('success', false, 'error', 'You do not have permission to enter costs.');
    END IF;
    IF COALESCE(p_source, '') NOT IN ('manual', 'import', 'erp') THEN
        RETURN jsonb_build_object('success', false, 'error', 'Unknown source.');
    END IF;
    IF p_source = 'erp' AND v_actor IS NOT NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'ERP rows are written by the integration only.');
    END IF;
    IF jsonb_typeof(p_cells) <> 'array' OR jsonb_array_length(p_cells) = 0 THEN
        RETURN jsonb_build_object('success', false, 'error', 'Nothing to save.');
    END IF;
    IF jsonb_array_length(p_cells) > 2000 THEN
        RETURN jsonb_build_object('success', false, 'error', 'Too many cells in one save (2,000 at most).');
    END IF;

    FOR e IN SELECT x FROM jsonb_array_elements(p_cells) x LOOP
        SELECT id, label, plants INTO v_cat FROM public.cost_categories WHERE id = NULLIF(e ->> 'category_id', '')::uuid;
        v_plant := e ->> 'plant';
        BEGIN
            v_month := date_trunc('month', (e ->> 'month')::date)::date;
        EXCEPTION WHEN OTHERS THEN
            v_month := NULL;
        END;
        IF v_cat.id IS NULL OR v_month IS NULL OR NOT (v_plant = ANY (v_cat.plants)) THEN
            v_errors := v_errors || jsonb_build_object('cell', e, 'error', 'Unknown category, plant or month.');
            CONTINUE;
        END IF;
        IF e -> 'amount' IS NULL OR jsonb_typeof(e -> 'amount') = 'null' OR btrim(e ->> 'amount') = '' THEN
            DELETE FROM public.monthly_costs WHERE category_id = v_cat.id AND plant = v_plant AND month = v_month;
            IF FOUND THEN v_clear := v_clear + 1; END IF;
            CONTINUE;
        END IF;
        BEGIN
            v_amt := round((e ->> 'amount')::numeric, 2);
        EXCEPTION WHEN OTHERS THEN
            v_errors := v_errors || jsonb_build_object('cell', e, 'error', v_cat.label || ': "' || (e ->> 'amount') || '" is not an amount.');
            CONTINUE;
        END;
        IF abs(v_amt) >= 1e12 THEN
            v_errors := v_errors || jsonb_build_object('cell', e, 'error', v_cat.label || ': amount too large.');
            CONTINUE;
        END IF;
        INSERT INTO public.monthly_costs (category_id, plant, month, amount_zar, source, source_ref, notes, entered_by, entered_at)
        VALUES (v_cat.id, v_plant, v_month, v_amt, p_source, public._blank_null(p_source_ref), public._blank_null(e ->> 'notes'), v_actor, now())
        ON CONFLICT (category_id, plant, month) DO UPDATE
            SET amount_zar = EXCLUDED.amount_zar, source = EXCLUDED.source, source_ref = EXCLUDED.source_ref,
                notes = COALESCE(EXCLUDED.notes, monthly_costs.notes), entered_by = EXCLUDED.entered_by, entered_at = now();
        v_saved := v_saved + 1;
    END LOOP;

    RETURN jsonb_build_object('success', jsonb_array_length(v_errors) = 0 OR v_saved + v_clear > 0,
                              'saved', v_saved, 'cleared', v_clear, 'errors', v_errors,
                              'error', CASE WHEN jsonb_array_length(v_errors) > 0 AND v_saved + v_clear = 0 THEN v_errors -> 0 ->> 'error' END);
END;
$$;

-- ----------------------------------------------------------------------------
-- Budgets: cost lines get their actuals from Monthly costs. (Raw material = nut cost, phase 3.)
-- A month's costs count in full once the month starts inside the range (costs are monthly totals).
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
    CASE
        WHEN p_key = 'kernel_sales_kg' THEN
            SELECT SUM(s.quantity_kg) INTO v FROM public.data_kernel_sales_lines s
            WHERE s.sale_date BETWEEN p_from AND p_to;
        WHEN p_key = 'oil_sales_kg' THEN
            SELECT NULLIF(COALESCE((SELECT SUM(e.weight_kg) FROM public.data_oil_export_register e
                                     WHERE e.export_date BETWEEN p_from AND p_to), 0)
                        + COALESCE((SELECT SUM(s.quantity_kg) FROM public.data_oil_sales_lines s
                                     WHERE s.sale_date BETWEEN p_from AND p_to AND s.export_register_id IS NULL), 0), 0)
              INTO v;
        WHEN p_key = 'kernel_price_per_kg_zar' THEN
            k := public._budget_actual('kernel_sales_kg', p_from, p_to);
            v := public.resolve_report_metric_value('kernel_sales_excl_vat_zar', p_from, p_to);
            v := CASE WHEN COALESCE(k, 0) > 0 AND v IS NOT NULL THEN round(v / k, 2) END;
        WHEN p_key = 'oil_price_per_kg_zar' THEN
            k := public._budget_actual('oil_sales_kg', p_from, p_to);
            v := public.resolve_report_metric_value('oil_sales_excl_vat_zar', p_from, p_to);
            v := CASE WHEN COALESCE(k, 0) > 0 AND v IS NOT NULL THEN round(v / k, 2) END;
        WHEN p_key = 'cost_raw_material_zar' THEN
            v := NULL;   -- nut cost, from the costing engine (phase 3)
        WHEN p_key LIKE 'cost\_%' THEN
            SELECT SUM(m.amount_zar) INTO v
            FROM public.monthly_costs m
            JOIN public.cost_categories c ON c.id = m.category_id
            WHERE c.budget_metric_key = p_key
              AND m.month BETWEEN date_trunc('month', p_from)::date AND p_to;
        ELSE
            v := public.resolve_report_metric_value(p_key, p_from, p_to);
    END CASE;
    RETURN v;
END;
$$;

-- get_budget_year: as 20261128190000, except the cost lines come from cost_categories (plus raw
-- material) and their actuals show only with "See costs and margins". Rand lines still need
-- "See costs and prices" (portal_actor_sees_prices).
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
    v_margins boolean := public.portal_actor_sees_margins();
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
    v_cost    boolean;
    v_hasact  boolean;
    r         record;
BEGIN
    IF p_fy IS NULL OR p_fy < 2000 OR p_fy > 2100 THEN
        RETURN jsonb_build_object('success', false, 'error', 'A financial year is required.');
    END IF;

    FOR r IN
        SELECT l.ord, l.grp, l.key, l.lower_is_better, m.unit, COALESCE(l.label, m.admin_label, m.label) AS label
        FROM (
            SELECT * FROM (VALUES
                (1,  'Intake',      'nis_procured_kg',            false, NULL::text),
                (2,  'Production',  'kernel_nis_cracking_kg',     false, NULL),
                (3,  'Production',  'kernel_sk_packing_kg',       false, NULL),
                (4,  'Oil plant',   'oil_food_grade_produced_kg', false, NULL),
                (5,  'Oil plant',   'oil_cosmetic_produced_kg',   false, NULL),
                (6,  'Oil plant',   'oil_protein_produced_kg',    false, NULL),
                (7,  'Sales',       'kernel_sales_kg',            false, NULL),
                (8,  'Sales',       'kernel_sales_excl_vat_zar',  false, NULL),
                (9,  'Sales',       'kernel_price_per_kg_zar',    false, NULL),
                (10, 'Sales',       'oil_sales_kg',               false, NULL),
                (11, 'Sales',       'oil_sales_excl_vat_zar',     false, NULL),
                (12, 'Sales',       'oil_price_per_kg_zar',       false, NULL),
                (13, 'Costs',       'cost_raw_material_zar',      true,  'Raw material (nut cost)')
            ) AS f(ord, grp, key, lower_is_better, label)
            UNION ALL
            -- One line per Budgets metric shared by the active cost categories (Costs settings).
            SELECT 100 + min(c.display_order), 'Costs', c.budget_metric_key, true, string_agg(c.label, ' + ' ORDER BY c.display_order)
            FROM public.cost_categories c
            WHERE c.is_active AND c.budget_metric_key IS NOT NULL
            GROUP BY c.budget_metric_key
        ) AS l(ord, grp, key, lower_is_better, label)
        JOIN public.report_metrics m ON m.metric_key = l.key AND m.is_active
        ORDER BY l.ord
    LOOP
        v_money := r.unit = 'zar';
        v_price := r.key LIKE '%price_per_kg%';
        v_cost  := r.key LIKE 'cost\_%';
        v_hasact := NOT v_cost OR v_margins;
        v_months := '[]'::jsonb;
        v_ytd_b := NULL; v_ytd_a := NULL; v_ytd_n := 0;

        FOR i IN 0..11 LOOP
            v_m   := (MAKE_DATE(p_fy - 1, 4, 1) + make_interval(months => i))::date;
            v_end := (v_m + INTERVAL '1 month' - INTERVAL '1 day')::date;
            v_bud := public._report_target_exact(r.key, 'monthly', v_m);
            v_act := NULL; v_bud_td := NULL;

            IF v_m <= v_today THEN
                v_to  := LEAST(v_end, v_today);
                v_act := CASE WHEN v_hasact THEN public._budget_actual(r.key, v_m, v_to) END;
                -- A price is a rate; a month's costs are entered as a whole month, so compare in full.
                v_bud_td := CASE WHEN v_price OR v_cost THEN v_bud ELSE public.budget_scale_month(v_bud, v_m, v_to) END;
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
            v_ytd_b := CASE WHEN v_ytd_n > 0 THEN round(v_ytd_b / v_ytd_n, 2) END;
            v_ytd_a := public._budget_actual(r.key, MAKE_DATE(p_fy - 1, 4, 1), LEAST(MAKE_DATE(p_fy, 3, 31), v_today));
        END IF;

        v_lines := v_lines || jsonb_build_object(
            'key', r.key, 'label', r.label, 'group', r.grp, 'unit', r.unit,
            'money', v_money, 'price', v_price, 'lower_is_better', r.lower_is_better,
            'hidden', v_money AND NOT v_prices,
            'has_actual', v_hasact AND r.key <> 'cost_raw_material_zar',
            'months', v_months,
            'ytd_budget', CASE WHEN v_money AND NOT v_prices THEN NULL ELSE v_ytd_b END,
            'ytd_actual', CASE WHEN v_money AND NOT v_prices OR MAKE_DATE(p_fy - 1, 4, 1) > v_today THEN NULL ELSE v_ytd_a END);
    END LOOP;

    RETURN jsonb_build_object(
        'success', true, 'fy', p_fy, 'today', v_today,
        'sees_prices', v_prices, 'sees_margins', v_margins,
        'can_edit', public.portal_actor_has_action('reports.target.edit'),
        'lines', v_lines);
END;
$$;

-- ----------------------------------------------------------------------------
-- Screen + grants.
-- ----------------------------------------------------------------------------
INSERT INTO public.features (key, name, description, is_active)
VALUES ('monthly-costs', 'Monthly costs',
        'Labour, electricity, packaging, maintenance, overheads and other costs per month, typed like a spreadsheet, pasted from Excel or uploaded.', true)
ON CONFLICT (key) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description, is_active = true;

INSERT INTO public.role_features (role_id, feature_id, value)
SELECT r.id, f.id, 'true'
FROM public.roles r CROSS JOIN public.features f
WHERE f.key = 'monthly-costs' AND r.role_name IN ('super_user', 'admin')
ON CONFLICT (role_id, feature_id) DO UPDATE SET value = 'true';

REVOKE ALL ON FUNCTION public._budget_actual(text, date, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_monthly_costs(integer) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_monthly_costs(jsonb, text, text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_budget_year(integer) TO anon, authenticated, service_role;

INSERT INTO public.role_permissions (role_id, object_type, object_name, operation, allowed)
SELECT DISTINCT rf.role_id, 'function', fn, 'EXECUTE', true
FROM public.role_features rf JOIN public.features f ON f.id = rf.feature_id
CROSS JOIN unnest(ARRAY['get_monthly_costs', 'save_monthly_costs']) AS fn
WHERE f.key IN ('monthly-costs', 'see-costs-margins') AND rf.value = 'true'
  AND NOT EXISTS (SELECT 1 FROM public.role_permissions x
                  WHERE x.role_id = rf.role_id AND x.object_type = 'function' AND x.object_name = fn AND x.operation = 'EXECUTE');

NOTIFY pgrst, 'reload schema';
