-- ============================================================================
-- Normal capacity: fixed costs on a normal year's tonnage (Henry, 21 Dec 2026)
-- ============================================================================
-- IAS 2 para 13: fixed production overhead goes on the product at NORMAL capacity, not actual. In a
-- small year the unused share is a cost of the period, not loaded onto each kg of kernel.
-- Henry (21 Dec): normal = 9,000 t wet NIS cracked a year (2026 intake ~9,150 t); "just build it".
--
--   cost_categories.is_fixed   fixed (same whatever the tonnage) or variable. Start: Labour,
--                              Maintenance, Overheads fixed; Electricity, Packaging, Transport variable.
--   costing_settings 'normal_capacity' {on, tonnes_per_year}  (start on, 9000)
--   Rate per kg cracked = fixed kernel-plant costs of the 12 months to the month (fewer months:
--     scaled up to a year) / normal kg. Shared fixed costs count at this month's kernel share.
--   Each month: absorbed = rate x kg cracked; unused capacity = actual fixed (kernel side) - absorbed.
--     Unused capacity is taken out of the kernel cost (so cost per kg and batch costs are at normal
--     volume) and shown as its own line. Negative = busier than normal (cost per kg carried more).
--   Batches: plant_zar includes their share of the adjustment (capacity_zar), by kg cracked.
--   Every rand still comes out: check_zar counts unused capacity as an output. The P&L margin is
--   unchanged (it already uses all plant costs); only cost per kg / batch / product costs move.
--
-- Bodies copied from 20261130130000 (_cost_allocate), 20261216090000 (_cost_month),
-- 20261202130000 (save_cost_category), 20261221100000 (get_costs_settings) with only these changes.
-- Adds save_normal_capacity(on, tonnes). Down: setting 'normal_capacity' {on:false} restores the old
-- numbers exactly; or re-run those versions and DROP COLUMN is_fixed. Idempotent.
-- ============================================================================

ALTER TABLE public.cost_categories ADD COLUMN IF NOT EXISTS is_fixed boolean NOT NULL DEFAULT false;
UPDATE public.cost_categories SET is_fixed = true
 WHERE key IN ('labour', 'maintenance', 'overheads') AND NOT is_fixed
   AND NOT EXISTS (SELECT 1 FROM public.costing_settings WHERE key = 'normal_capacity');

INSERT INTO public.costing_settings (key, value) VALUES ('normal_capacity', '{"on": true, "tonnes_per_year": 9000}'::jsonb)
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION public._cost_allocate(p jsonb)
RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE
AS $$
DECLARE
    b jsonb; c jsonb; t jsonb;
    s        jsonb := COALESCE(p -> 'sales', '{}'::jsonb);
    v_cr     numeric := 0;  v_pk numeric := 0;  v_nut numeric := 0;
    v_kc     numeric := 0;  v_kp numeric := 0;  v_oc numeric := 0;  v_sv numeric := 0;  v_plant numeric := 0;
    v_ks     numeric;       v_os numeric;       v_kshare numeric;   v_kshared numeric;  v_oshared numeric;
    v_shell  numeric;       v_trans numeric := 0; v_obyp numeric;
    v_kin    numeric;       v_knet numeric;     v_oin numeric;      v_onet numeric;
    v_crude  numeric;       v_food numeric;     v_oilkg numeric;
    v_kcpk   numeric;       v_ocpk numeric;
    v_crs    numeric;       v_pks numeric;      v_cs numeric;
    v_bn numeric; v_bc numeric; v_bp numeric; v_bs numeric; v_bcr numeric; v_btot numeric;
    v_alloc  numeric := 0;
    v_rows   jsonb := '[]'::jsonb;
    v_flags  text[] := '{}';
    v_missing int := 0; v_est int := 0;
    v_amt    numeric;
    v_in numeric; v_out numeric;
    -- Normal capacity (21 Dec 2026)
    v_nrm    jsonb := p -> 'normal';
    v_fk     numeric := 0;  v_fs numeric := 0;  v_fix numeric := 0;
    v_rate   numeric;       v_abs numeric := 0; v_unused numeric := 0; v_bcap numeric;
BEGIN
    FOR b IN SELECT x FROM jsonb_array_elements(COALESCE(p -> 'batches', '[]'::jsonb)) x LOOP
        v_cr  := v_cr  + COALESCE((b ->> 'cracked_kg')::numeric, 0);
        v_pk  := v_pk  + COALESCE((b ->> 'packed_kg')::numeric, 0);
        v_nut := v_nut + COALESCE((b ->> 'recognised_zar')::numeric, 0);
        IF COALESCE((b ->> 'cracked_kg')::numeric, 0) <> 0 THEN
            IF COALESCE((b ->> 'nut_missing')::boolean, false) THEN v_missing := v_missing + 1;
            ELSIF NOT COALESCE((b ->> 'nut_final')::boolean, false) THEN v_est := v_est + 1; END IF;
        END IF;
    END LOOP;

    FOR c IN SELECT x FROM jsonb_array_elements(COALESCE(p -> 'costs', '[]'::jsonb)) x LOOP
        v_amt := COALESCE((c ->> 'amount')::numeric, 0);
        v_plant := v_plant + v_amt;
        IF COALESCE((c ->> 'fixed')::boolean, false) THEN
            IF c ->> 'basis' IN ('kg_cracked', 'kg_packed') THEN v_fk := v_fk + v_amt;
            ELSIF c ->> 'basis' NOT IN ('kg_oil_raws') THEN v_fs := v_fs + v_amt; END IF;
        END IF;
        CASE c ->> 'basis'
            WHEN 'kg_cracked'  THEN v_kc := v_kc + v_amt;
            WHEN 'kg_packed'   THEN v_kp := v_kp + v_amt;
            WHEN 'kg_oil_raws' THEN v_oc := v_oc + v_amt;
            ELSE v_sv := v_sv + v_amt;
        END CASE;
    END LOOP;

    v_crude := COALESCE((p #>> '{oil_out,crude_oil}')::numeric, 0);
    v_food  := COALESCE((p #>> '{oil_out,food_grade_oil}')::numeric, 0);
    v_oilkg := v_crude + v_food;

    -- Shared (sales value) costs: kernel side = kernel + shell sales, oil side = everything the oil plant sells.
    v_ks := COALESCE((s #>> '{kernel_sound,value}')::numeric, 0) + COALESCE((s #>> '{kernel_butter,value}')::numeric, 0)
          + COALESCE((s #>> '{kernel_other,value}')::numeric, 0) + COALESCE((s #>> '{shell,value}')::numeric, 0);
    v_os := COALESCE((s #>> '{crude_oil,value}')::numeric, 0) + COALESCE((s #>> '{food_grade_oil,value}')::numeric, 0)
          + COALESCE((s #>> '{protein,value}')::numeric, 0) + COALESCE((s #>> '{cake,value}')::numeric, 0)
          + COALESCE((s #>> '{oil_other,value}')::numeric, 0) + COALESCE((s #>> '{oil_unclassified,value}')::numeric, 0);
    IF v_ks + v_os > 0 THEN
        v_kshare := v_ks / (v_ks + v_os);
    ELSE
        IF v_sv <> 0 THEN v_flags := v_flags || 'shared_split_by_output'::text; END IF;
        v_kshare := CASE WHEN v_pk + v_oilkg > 0 THEN v_pk / (v_pk + v_oilkg) ELSE 1 END;
    END IF;
    v_kshared := v_sv * v_kshare;
    v_oshared := v_sv - v_kshared;

    v_shell := COALESCE((s #>> '{shell,value}')::numeric, 0);
    v_obyp  := COALESCE((s #>> '{protein,value}')::numeric, 0) + COALESCE((s #>> '{cake,value}')::numeric, 0)
             + COALESCE((s #>> '{oil_other,value}')::numeric, 0);
    FOR t IN SELECT x FROM jsonb_array_elements(COALESCE(p -> 'transfers', '[]'::jsonb)) x LOOP
        v_trans := v_trans + COALESCE((t ->> 'value')::numeric, 0);
        IF COALESCE((t ->> 'kg')::numeric, 0) > 0 AND NOT COALESCE((t ->> 'priced')::boolean, false) THEN
            v_flags := v_flags || ('transfer_unpriced:' || (t ->> 'material'));
        END IF;
    END LOOP;

    -- Normal capacity: fixed kernel-plant costs reach the kernel at a rate per kg cracked set by a
    -- normal year (last 12 months of fixed costs / normal kg). What the kg cracked do not carry is
    -- 'unused capacity', a cost of the period, not of the kernel (negative = busier than normal).
    v_fix := v_fk + v_fs * v_kshare;
    IF COALESCE((v_nrm ->> 'kg')::numeric, 0) > 0 AND COALESCE((v_nrm ->> 'months')::numeric, 0) > 0 THEN
        v_rate := (COALESCE((v_nrm ->> 'fixed_kernel_12m')::numeric, 0) + COALESCE((v_nrm ->> 'fixed_shared_12m')::numeric, 0) * v_kshare)
                  * 12 / (v_nrm ->> 'months')::numeric / (v_nrm ->> 'kg')::numeric;
        v_abs := v_rate * v_cr;
        v_unused := v_fix - v_abs;
    END IF;

    v_kin  := v_nut + v_kc + v_kp + v_kshared;
    v_knet := v_kin - v_shell - v_trans - v_unused;
    v_oin  := v_trans + v_oc + v_oshared;
    v_onet := v_oin - v_obyp;
    v_kcpk := CASE WHEN v_pk > 0 THEN v_knet / v_pk END;
    v_ocpk := CASE WHEN v_oilkg > 0 THEN v_onet / v_oilkg END;

    IF v_missing > 0 THEN v_flags := v_flags || ('nut_price_missing:' || v_missing); END IF;
    IF v_est > 0 THEN v_flags := v_flags || ('nut_price_estimated:' || v_est); END IF;
    IF jsonb_array_length(COALESCE(p -> 'costs', '[]'::jsonb)) = 0 THEN v_flags := v_flags || 'no_costs_entered'::text; END IF;
    IF v_pk = 0 AND v_kin <> 0 THEN v_flags := v_flags || 'no_kernel_packed'::text; END IF;
    IF v_oilkg = 0 AND v_oin <> 0 THEN v_flags := v_flags || 'no_oil_made'::text; END IF;

    -- Batches: their own nut cost, plant costs on their own driver, shared costs and credits by kg
    -- cracked (by kg packed when nothing was cracked this month).
    FOR b IN SELECT x FROM jsonb_array_elements(COALESCE(p -> 'batches', '[]'::jsonb)) x LOOP
        v_crs := CASE WHEN v_cr > 0 THEN COALESCE((b ->> 'cracked_kg')::numeric, 0) / v_cr END;
        v_pks := CASE WHEN v_pk > 0 THEN COALESCE((b ->> 'packed_kg')::numeric, 0) / v_pk END;
        v_cs  := COALESCE(v_crs, v_pks, 0);
        v_bn  := COALESCE((b ->> 'recognised_zar')::numeric, 0);
        v_bc  := v_kc * COALESCE(v_crs, 0);
        v_bp  := v_kp * COALESCE(v_pks, 0);
        v_bs  := v_kshared * v_cs;
        v_bcr := (v_shell + v_trans) * v_cs;
        v_bcap := -v_unused * v_cs;
        v_btot := v_bn + v_bc + v_bp + v_bcap + v_bs - v_bcr;
        v_alloc := v_alloc + v_btot;
        v_rows := v_rows || jsonb_build_object(
            'kernel_id', b -> 'kernel_id', 'batch', b -> 'batch',
            'cracked_kg', COALESCE((b ->> 'cracked_kg')::numeric, 0), 'packed_kg', COALESCE((b ->> 'packed_kg')::numeric, 0),
            'packed', COALESCE(b -> 'packed', '{}'::jsonb),
            'nut_zar', v_bn, 'plant_zar', v_bc + v_bp + v_bcap, 'capacity_zar', v_bcap, 'shared_zar', v_bs, 'credit_zar', v_bcr, 'total_zar', v_btot,
            'nut_missing', COALESCE((b ->> 'nut_missing')::boolean, false), 'nut_final', COALESCE((b ->> 'nut_final')::boolean, false));
    END LOOP;
    IF abs(v_knet - v_alloc) >= 0.005 THEN v_flags := v_flags || 'kernel_costs_not_on_batches'::text; END IF;

    v_in  := v_nut + v_plant;
    v_out := v_knet + v_onet + v_shell + v_obyp + v_unused;

    RETURN jsonb_build_object(
        'nut_zar', v_nut, 'plant_zar', v_plant, 'total_in_zar', v_in, 'total_out_zar', v_out,
        'check_zar', round(v_in - v_out, 2),
        'kernel', jsonb_build_object('cracked_kg', v_cr, 'packed_kg', v_pk, 'nut_zar', v_nut,
                                     'by_kg_cracked_zar', v_kc, 'by_kg_packed_zar', v_kp, 'shared_zar', v_kshared,
                                     'in_zar', v_kin, 'shell_credit_zar', v_shell, 'transfer_credit_zar', v_trans,
                                     'fixed_zar', v_fix, 'fixed_rate_per_kg', v_rate, 'absorbed_zar', v_abs,
                                     'unused_capacity_zar', v_unused, 'normal_kg', (v_nrm ->> 'kg')::numeric,
                                     'net_zar', v_knet, 'cost_per_kg', v_kcpk,
                                     'on_batches_zar', v_alloc, 'not_on_batches_zar', v_knet - v_alloc),
        'oil', jsonb_build_object('transfer_in_zar', v_trans, 'own_costs_zar', v_oc, 'shared_zar', v_oshared,
                                  'in_zar', v_oin, 'byproduct_credit_zar', v_obyp, 'net_zar', v_onet,
                                  'crude_kg', v_crude, 'food_grade_kg', v_food, 'cost_per_kg', v_ocpk),
        'shared_kernel_share', v_kshare,
        'batches', v_rows,
        'flags', to_jsonb(v_flags),
        'estimated', cardinality(v_flags) > 0);
END;
$$;

CREATE OR REPLACE FUNCTION public._cost_month(p_month date)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_from  date := date_trunc('month', p_month)::date;
    v_to    date := (date_trunc('month', p_month) + interval '1 month - 1 day')::date;
    v_in    jsonb;
    v_out   jsonb;
    v_sales jsonb;
    v_prod  jsonb := '[]'::jsonb;
    v_main  numeric;
    v_cred  numeric;
    v_marg  numeric;
    v_kcpk  numeric;
    v_ocpk  numeric;
    pr      text;
    v_kg    numeric;
    v_val   numeric;
    v_made  numeric;
    v_cpk   numeric;
    v_nset  jsonb := COALESCE((SELECT value FROM public.costing_settings WHERE key = 'normal_capacity'), '{}'::jsonb);
    v_norm  jsonb;
BEGIN
    SELECT COALESCE(jsonb_object_agg(x.product, jsonb_build_object('kg', x.kg, 'value', x.value)), '{}'::jsonb)
      INTO v_sales
      FROM (SELECT l.product, SUM(l.kg) AS kg, SUM(l.value) AS value FROM public._cost_sales_lines(v_from, v_to) l GROUP BY l.product) x;

    -- Normal capacity (21 Dec 2026): fixed costs of the 12 months to this one, by where they go.
    IF COALESCE((v_nset ->> 'on')::boolean, false) AND public._ot_num(v_nset, 'tonnes_per_year') > 0 THEN
        SELECT jsonb_build_object(
                   'kg', public._ot_num(v_nset, 'tonnes_per_year') * 1000,
                   'fixed_kernel_12m', COALESCE(SUM(m.amount_zar) FILTER (WHERE c.is_fixed AND x.basis IN ('kg_cracked', 'kg_packed')), 0),
                   'fixed_shared_12m', COALESCE(SUM(m.amount_zar) FILTER (WHERE c.is_fixed AND x.basis NOT IN ('kg_cracked', 'kg_packed', 'kg_oil_raws')), 0),
                   'months', count(DISTINCT m.month))
          INTO v_norm
          FROM public.monthly_costs m JOIN public.cost_categories c ON c.id = m.category_id
          CROSS JOIN LATERAL (SELECT CASE m.plant WHEN 'kernel' THEN c.kernel_basis WHEN 'oil' THEN c.oil_basis ELSE c.shared_basis END AS basis) x
         WHERE m.month BETWEEN (v_from - interval '11 months')::date AND v_from;
    END IF;

    v_in := jsonb_build_object(
        'batches', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                        'kernel_id', b.kernel_id, 'batch', b.batch, 'cracked_kg', b.cracked_kg, 'packed_kg', b.packed_kg,
                        'packed', b.packed, 'recognised_zar', b.recognised_zar, 'nut_missing', b.nut_missing, 'nut_final', b.nut_final))
                     FROM public._cost_batches_month(v_from, v_to) b), '[]'::jsonb),
        'costs', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                        'category', c.label, 'plant', m.plant, 'amount', m.amount_zar,
                        'basis', CASE m.plant WHEN 'kernel' THEN c.kernel_basis WHEN 'oil' THEN c.oil_basis ELSE c.shared_basis END,
                        'fixed', c.is_fixed))
                     FROM public.monthly_costs m JOIN public.cost_categories c ON c.id = m.category_id
                     WHERE m.month = v_from), '[]'::jsonb),
        'sales', v_sales,
        'normal', v_norm,
        'transfers', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('material', t.material, 'kg', t.kg, 'value', t.value, 'priced', t.unpriced_kg = 0))
            FROM (
                SELECT x.material, SUM(x.kg) AS kg, SUM(x.kg * COALESCE(tp.price_per_kg, 0)) AS value,
                       SUM(CASE WHEN tp.price_per_kg IS NULL THEN x.kg ELSE 0 END) AS unpriced_kg
                FROM (
                    -- Oil kernel and cracker dust: the daily production page before the loads start
                    -- (20261216090000, costing_settings 'transfer_kg_source'), the loads sent from then on.
                    SELECT d.production_date AS day, 'oil_kernel'::text AS material, COALESCE(d.oil_kernel_kg, 0) AS kg
                    FROM public.data_production_daily d WHERE d.production_date BETWEEN v_from AND v_to
                      AND d.production_date < public._transfer_loads_from()
                    UNION ALL
                    SELECT d.production_date, 'cracker_dust', COALESCE(d.cracker_dust_kg, 0)
                    FROM public.data_production_daily d WHERE d.production_date BETWEEN v_from AND v_to
                      AND d.production_date < public._transfer_loads_from()
                    UNION ALL
                    -- Loads sent to the oil plant (20261215101000): butter always (at the butter-to-oil price),
                    -- oil kernel and cracker dust from the loads start date. kg = weighed out at the kernel plant.
                    SELECT t.sent_on, t.material, t.kg_out
                    FROM public.kernel_oil_transfers t
                    WHERE t.cancelled_at IS NULL AND t.sent_on BETWEEN v_from AND v_to
                      AND (t.material = 'butter' OR t.sent_on >= public._transfer_loads_from())
                ) x
                LEFT JOIN LATERAL (
                    SELECT public._butter_to_oil_price(x.day) AS price_per_kg WHERE x.material = 'butter'
                    UNION ALL
                    (SELECT tp.price_per_kg FROM public.transfer_prices tp
                    WHERE x.material <> 'butter' AND tp.is_active AND tp.material = x.material
                      AND public._transport_rate_status(tp.valid_from, tp.valid_to, x.day) = 'current'
                    ORDER BY tp.valid_from DESC LIMIT 1)) tp ON true
                WHERE x.kg > 0
                GROUP BY x.material) t), '[]'::jsonb),
        'oil_out', jsonb_build_object(
            'crude_oil', (SELECT COALESCE(SUM(l.kilograms), 0) FROM public.oil_stock_lots l
                          WHERE l.counterparty_type IS NULL AND l.grade = 'Cosmetic' AND l.manufacture_date BETWEEN v_from AND v_to),
            'food_grade_oil', (SELECT COALESCE(SUM(l.kilograms), 0) FROM public.oil_stock_lots l
                               WHERE l.counterparty_type IS NULL AND l.grade = 'Food grade' AND l.manufacture_date BETWEEN v_from AND v_to)));

    v_out := public._cost_allocate(v_in);
    v_kcpk := (v_out #>> '{kernel,cost_per_kg}')::numeric;
    v_ocpk := (v_out #>> '{oil,cost_per_kg}')::numeric;

    FOREACH pr IN ARRAY ARRAY['kernel_sound', 'kernel_butter', 'kernel_other', 'shell', 'crude_oil', 'food_grade_oil', 'oil_unclassified', 'protein', 'cake', 'oil_other'] LOOP
        v_kg  := (v_sales #>> ARRAY[pr, 'kg'])::numeric;
        v_val := (v_sales #>> ARRAY[pr, 'value'])::numeric;
        v_made := CASE
            WHEN pr LIKE 'kernel\_%' THEN (SELECT SUM(COALESCE((b #>> ARRAY['packed', pr])::numeric, 0)) FROM jsonb_array_elements(v_out -> 'batches') b)
            WHEN pr = 'crude_oil' THEN (v_out #>> '{oil,crude_kg}')::numeric
            WHEN pr = 'food_grade_oil' THEN (v_out #>> '{oil,food_grade_kg}')::numeric
        END;
        v_cpk := CASE WHEN pr LIKE 'kernel\_%' THEN v_kcpk WHEN pr IN ('crude_oil', 'food_grade_oil', 'oil_unclassified') THEN v_ocpk END;
        v_prod := v_prod || jsonb_build_object(
            'product', pr, 'byproduct', pr IN ('shell', 'protein', 'cake', 'oil_other'),
            'made_kg', v_made, 'sold_kg', v_kg, 'sales_zar', v_val, 'cost_per_kg', v_cpk);
    END LOOP;

    v_main := COALESCE((v_sales #>> '{kernel_sound,value}')::numeric, 0) + COALESCE((v_sales #>> '{kernel_butter,value}')::numeric, 0)
            + COALESCE((v_sales #>> '{kernel_other,value}')::numeric, 0) + COALESCE((v_sales #>> '{crude_oil,value}')::numeric, 0)
            + COALESCE((v_sales #>> '{food_grade_oil,value}')::numeric, 0) + COALESCE((v_sales #>> '{oil_unclassified,value}')::numeric, 0);
    v_cred := (v_out #>> '{kernel,shell_credit_zar}')::numeric + (v_out #>> '{oil,byproduct_credit_zar}')::numeric;
    v_marg := v_main - (v_out ->> 'nut_zar')::numeric - (v_out ->> 'plant_zar')::numeric + v_cred;

    RETURN v_out || jsonb_build_object(
        'month', v_from,
        'products', v_prod,
        'costs', v_in -> 'costs',
        'transfers', v_in -> 'transfers',
        'pnl', jsonb_build_object(
            'sales_zar', v_main,
            'nut_zar', (v_out ->> 'nut_zar')::numeric,
            'plant_zar', (v_out ->> 'plant_zar')::numeric,
            'unused_capacity_zar', (v_out #>> '{kernel,unused_capacity_zar}')::numeric,
            'shell_credit_zar', (v_out #>> '{kernel,shell_credit_zar}')::numeric,
            'oil_byproduct_credit_zar', (v_out #>> '{oil,byproduct_credit_zar}')::numeric,
            'credits_zar', v_cred,
            'margin_zar', v_marg,
            'margin_pct', CASE WHEN v_main > 0 THEN round(v_marg / v_main * 100, 1) END));
END;
$$;

CREATE OR REPLACE FUNCTION public.save_cost_category(p_id uuid, p_data jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_label  text := btrim(COALESCE(p_data ->> 'label', ''));
    v_key    text;
    v_plants text[];
    v_bases  text[] := ARRAY['kg_cracked', 'kg_packed', 'kg_oil_raws', 'sales_value'];
    v_kb     text := COALESCE(p_data ->> 'kernel_basis', 'kg_cracked');
    v_ob     text := COALESCE(p_data ->> 'oil_basis', 'kg_oil_raws');
    v_sb     text := COALESCE(p_data ->> 'shared_basis', 'sales_value');
    v_metric text;
    v_id     uuid;
BEGIN
    IF NOT public.portal_actor_sees_margins() THEN
        RETURN jsonb_build_object('success', false, 'error', 'You do not have permission to change costs.');
    END IF;
    IF NOT public.portal_actor_can('costs.edit') THEN
        RETURN jsonb_build_object('success', false, 'error', 'Only Procurement and admins can change costs.');
    END IF;
    IF v_label = '' THEN
        RETURN jsonb_build_object('success', false, 'error', 'Give the category a name.');
    END IF;
    SELECT array_agg(DISTINCT x) INTO v_plants
      FROM jsonb_array_elements_text(COALESCE(p_data -> 'plants', '[]'::jsonb)) x
     WHERE x IN ('kernel', 'oil', 'shared');
    IF v_plants IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'Tick at least one plant: kernel plant, oil plant or shared.');
    END IF;
    IF NOT (v_kb = ANY (v_bases) AND v_ob = ANY (v_bases) AND v_sb = ANY (v_bases)) THEN
        RETURN jsonb_build_object('success', false, 'error', 'Unknown split rule.');
    END IF;

    IF p_id IS NULL THEN
        v_key := left(regexp_replace(lower(v_label), '[^a-z0-9]+', '_', 'g'), 30);
        v_key := btrim(v_key, '_');
        IF v_key !~ '^[a-z]' THEN v_key := 'c_' || v_key; END IF;
        WHILE EXISTS (SELECT 1 FROM public.cost_categories WHERE key = v_key) LOOP
            v_key := v_key || '_2';
        END LOOP;
        v_metric := 'cost_' || v_key || '_zar';
        INSERT INTO public.report_metrics
            (metric_key, label, admin_label, section_key, division, unit, aggregation, source_kind,
             source_args, period_types, has_target, display_order)
        VALUES (v_metric, v_label, v_label || ' (budget)', 'budget', 'finance', 'zar', 'sum_over_period', 'manual',
                '{}'::jsonb, ARRAY['monthly'], true, 95)
        ON CONFLICT (metric_key) DO NOTHING;
        INSERT INTO public.cost_categories (key, label, plants, kernel_basis, oil_basis, shared_basis, budget_metric_key, is_fixed, display_order, updated_by)
        VALUES (v_key, v_label, v_plants, v_kb, v_ob, v_sb, v_metric, COALESCE((p_data ->> 'is_fixed')::boolean, false),
                COALESCE((p_data ->> 'display_order')::int, (SELECT COALESCE(max(display_order), 0) + 10 FROM public.cost_categories)),
                public._costs_actor())
        RETURNING id INTO v_id;
    ELSE
        UPDATE public.cost_categories
           SET label = v_label, plants = v_plants, kernel_basis = v_kb, oil_basis = v_ob, shared_basis = v_sb,
               display_order = COALESCE((p_data ->> 'display_order')::int, display_order),
               is_active = COALESCE((p_data ->> 'is_active')::boolean, is_active),
               is_fixed = COALESCE((p_data ->> 'is_fixed')::boolean, is_fixed),
               updated_by = public._costs_actor(), updated_at = now()
         WHERE id = p_id
        RETURNING id, budget_metric_key INTO v_id, v_metric;
        IF v_id IS NULL THEN
            RETURN jsonb_build_object('success', false, 'error', 'That category was not found.');
        END IF;
        UPDATE public.report_metrics SET label = v_label, admin_label = v_label || ' (budget)', updated_at = now()
         WHERE metric_key = v_metric AND metric_key NOT IN
               ('cost_labour_zar', 'cost_energy_zar', 'cost_packaging_zar', 'cost_overheads_zar', 'cost_raw_material_zar');
    END IF;
    RETURN jsonb_build_object('success', true, 'id', v_id);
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
                       'budget_metric_key', g.budget_metric_key, 'display_order', g.display_order, 'is_active', g.is_active, 'is_fixed', g.is_fixed)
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
        'normal_capacity', COALESCE((SELECT value FROM public.costing_settings WHERE key = 'normal_capacity'), '{"on": false}'::jsonb)
                           || jsonb_build_object('now', (SELECT jsonb_build_object(
                                  'fixed_rate_per_kg', x #> '{kernel,fixed_rate_per_kg}', 'month', x -> 'month')
                              FROM (SELECT public._cost_month(v_today) AS x) q)),
        'kernel_cost_split', COALESCE((SELECT value #>> '{}' FROM public.costing_settings WHERE key = 'kernel_cost_split'), 'sales_value'),
        'sound_styles', COALESCE((SELECT jsonb_agg(style_code ORDER BY style_code) FROM public.kernel_style_registry WHERE category = 'sound_kernel'), '[]'::jsonb));
END;
$$;

CREATE OR REPLACE FUNCTION public.save_normal_capacity(p_on boolean, p_tonnes numeric)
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
    IF COALESCE(p_on, false) AND (p_tonnes IS NULL OR p_tonnes <= 0 OR p_tonnes > 1000000) THEN
        RETURN jsonb_build_object('success', false, 'error', 'Type the tonnes of nut-in-shell cracked in a normal year.');
    END IF;
    INSERT INTO public.costing_settings (key, value, updated_by, updated_at)
    VALUES ('normal_capacity', jsonb_build_object('on', COALESCE(p_on, false),
                'tonnes_per_year', COALESCE(round(p_tonnes, 1), public._ot_num((SELECT value FROM public.costing_settings WHERE key = 'normal_capacity'), 'tonnes_per_year'))),
            public._costs_actor(), now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now();
    RETURN jsonb_build_object('success', true);
END;
$$;

GRANT EXECUTE ON FUNCTION public.save_normal_capacity(boolean, numeric) TO anon, authenticated, service_role;
INSERT INTO public.role_permissions (role_id, object_type, object_name, operation, allowed)
SELECT DISTINCT rp.role_id, 'function', 'save_normal_capacity', 'EXECUTE', true
FROM public.role_permissions rp
WHERE rp.object_type = 'function' AND rp.object_name = 'get_costs_settings' AND rp.allowed
  AND NOT EXISTS (SELECT 1 FROM public.role_permissions x
                  WHERE x.role_id = rp.role_id AND x.object_type = 'function' AND x.object_name = 'save_normal_capacity' AND x.operation = 'EXECUTE');

NOTIFY pgrst, 'reload schema';
