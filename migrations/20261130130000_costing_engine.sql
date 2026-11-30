-- ============================================================================
-- Costing engine (MacView round 5, phase 3 of 4, 30 Nov 2026).
--
-- Turns nut prices (20261130090000) and monthly costs (20261130110000) into cost per kg, margins
-- per product, batch and customer, and a monthly P&L. The method (Henry, 30 Nov 2026):
--
--   Nut-in-shell + collection transport  -> the batch it was paid for. A batch's cost is recognised
--                                          as it is cracked: cost x kg cracked this month /
--                                          GREATEST(kg received, kg cracked so far). The rest is
--                                          still NIS in stock and not in any month yet.
--   Monthly costs, by each category's split rule for that plant (Costs settings):
--       kg_cracked   -> kernel plant, batches by kg NIS cracked this month
--       kg_packed    -> kernel plant, batches by kg kernel packed this month
--       kg_oil_raws  -> oil plant
--       sales_value  -> both plants by the month's sales value (kernel + shell vs oil-plant
--                       products); no sales that month = by kg out (kernel packed vs oil made)
--   By-products (the standard by-product method):
--       kernel plant: sound kernel (all styles) is the main product. Shell is credited at its
--                     actual sales value (shell_sales), and material sent to the oil plant (oil
--                     kernel, cracker dust - kg from the daily production page) at the transfer
--                     price (Costs settings). Credits come off the kernel cost.
--       oil plant:    pays the transfer value, plus its own costs. Crude and food grade oil are the
--                     main products and share the cost by kg made (oil_stock_lots). Protein powder,
--                     oil cake and other oil-plant sales are by-products credited at sales value.
--   Every rand in comes out somewhere: total in (nut + transport + monthly costs) = kernel net cost
--   + oil net cost + shell credit + oil by-product credits, to the cent. _cost_allocate_selftest()
--   proves it on fixed numbers; _cost_month(m) -> 'check_zar' proves it every month on real data.
--
-- KNOWN LIMITS (said on the screens, not hidden):
--   * kg packed comes from kernel.packing_data, which is only written when the job card is approved.
--   * Bought-in oil raws cannot be told apart from our own (portal oil deliveries are all marked
--     own=false), and none has a price, so the oil plant's raw cost is the transfer value only.
--   * Kernel dust is not recorded at the kernel plant, so its transfer price is not used yet.
--   * Sales are not linked to the batch or month they were packed in, so a sale is costed at the
--     RUNNING AVERAGE cost per kg (all net cost / all kg made since 3 months before the financial
--     year). A month-by-month cost per kg swings wildly when nuts are cracked one month and packed
--     the next (seen on dev data, 30 Nov 2026), so it is shown for information only.
--
-- What this adds:
--   _cost_style_product, _cost_sales_lines, _cost_batches_month, _cost_allocate (pure),
--   _cost_month(m), _cost_allocate_selftest(), get_costs_margins(fy), get_batch_margins(fy),
--   _budget_actual: 'cost_raw_material_zar' = nut + collection transport recognised in the month.
--
-- Idempotent. Needs 20261130090000, 20261130110000, 20261128150000 (shell_sales).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Products.
--   kernel_sound / kernel_butter / kernel_other  (style groups = kernel_style_registry.category)
--   shell                                         by-product of the kernel plant
--   crude_oil / food_grade_oil                    main products of the oil plant
--   oil_unclassified                              oil-plant sales with no product given (older export
--                                                 rows): counted as sales, costed at the oil cost per kg
--   protein / cake / oil_other (filter fines)     by-products of the oil plant
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._cost_style_product(p_style text)
RETURNS text
LANGUAGE sql IMMUTABLE
AS $$
    SELECT CASE
        WHEN p_style IN ('7/8', 'BHO', 'BLO', 'Butter High Oil', 'Butter Low Oil') THEN 'kernel_butter'
        WHEN upper(COALESCE(p_style, '')) IN ('FINES', 'STYLE FINES') THEN 'kernel_other'
        ELSE 'kernel_sound' END;
$$;

-- Every sales line in a range, as a costing product. Same ledgers as _customer_sales_lines.
CREATE OR REPLACE FUNCTION public._cost_sales_lines(p_from date, p_to date)
RETURNS TABLE (d date, customer_id uuid, customer_name text, product text, kg numeric, value numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
    SELECT s.sale_date, s.customer_id, NULLIF(btrim(s.customer_name), ''),
           CASE r.category WHEN 'sound_kernel' THEN 'kernel_sound' WHEN 'butter' THEN 'kernel_butter' ELSE 'kernel_other' END,
           s.quantity_kg, s.vat_excl_zar
    FROM public.data_kernel_sales_lines s
    LEFT JOIN public.kernel_style_registry r ON r.style_code = s.style_code
    WHERE s.sale_date BETWEEN p_from AND p_to
    UNION ALL
    SELECT o.sale_date, o.customer_id, NULLIF(btrim(o.customer_name), ''),
           CASE o.product_line WHEN 'crude_cosmetic' THEN 'crude_oil' WHEN 'extra_virgin' THEN 'food_grade_oil'
                               WHEN 'protein' THEN 'protein' WHEN 'cake' THEN 'cake' WHEN 'filter_fines' THEN 'oil_other'
                               ELSE 'oil_unclassified' END,
           o.quantity_kg, o.vat_excl_zar
    FROM public.data_oil_sales_lines o
    WHERE o.sale_date BETWEEN p_from AND p_to AND o.export_register_id IS NULL
    UNION ALL
    SELECT x.export_date, x.customer_id, NULLIF(btrim(x.customer_name), ''),
           -- Older export rows have no product class (and often no kg): oil sales, product not given.
           CASE x.product_class WHEN 'crude' THEN 'crude_oil' WHEN 'evmo' THEN 'food_grade_oil' WHEN 'protein' THEN 'protein' ELSE 'oil_unclassified' END,
           x.weight_kg, x.rand_value
    FROM public.data_oil_export_register x
    WHERE x.export_date BETWEEN p_from AND p_to
    UNION ALL
    SELECT h.sale_date, h.customer_id, NULLIF(btrim(h.customer_name), ''), 'shell', h.kg, round(h.bags * h.price_per_bag, 2)
    FROM public.shell_sales h
    WHERE h.sale_date BETWEEN p_from AND p_to AND h.voided_at IS NULL;
$$;

-- ----------------------------------------------------------------------------
-- Batches cracked or packed in [from, to], with the nut + transport cost recognised in it.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._cost_batches_month(p_from date, p_to date)
RETURNS TABLE (kernel_id uuid, batch text, supplier text, cracked_kg numeric, packed jsonb, packed_kg numeric,
               nut_cost_zar numeric, transport_zar numeric, nut_source text, nut_final boolean, nut_missing boolean,
               received_kg numeric, cracked_total_kg numeric, recognised_zar numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
    WITH crd AS (
        SELECT k.id AS kid, public.kernel_day_date(e) AS d, public.kernel_day_kg(e) AS kg
        FROM public.kernel k
        CROSS JOIN LATERAL jsonb_array_elements(
            CASE WHEN jsonb_typeof(k.cracking_data) = 'array' THEN k.cracking_data ELSE '[]'::jsonb END) e
        WHERE k.is_active
    ), cr AS (
        SELECT kid, SUM(kg) FILTER (WHERE d BETWEEN p_from AND p_to) AS kg_m, SUM(kg) AS kg_all
        FROM crd GROUP BY kid
    ), pkd AS (
        SELECT k.id AS kid, public._cost_style_product(ys.key) AS product,
               CASE WHEN jsonb_typeof(ys.value) = 'number' THEN ys.value::text::numeric END AS kg
        FROM public.kernel k
        CROSS JOIN LATERAL jsonb_array_elements(
            CASE WHEN jsonb_typeof(k.packing_data) = 'array' THEN k.packing_data ELSE '[]'::jsonb END) e
        CROSS JOIN LATERAL jsonb_each(COALESCE(public.kernel_packing_yield_by_style(jsonb_build_array(e)), '{}'::jsonb)) ys
        WHERE k.is_active AND public.kernel_day_date(e) BETWEEN p_from AND p_to
    ), pk AS (
        SELECT kid, jsonb_object_agg(product, kg) AS packed, SUM(kg) AS kg
        FROM (SELECT kid, product, SUM(kg) AS kg FROM pkd WHERE kg IS NOT NULL GROUP BY 1, 2 HAVING SUM(kg) <> 0) x
        GROUP BY kid
    ), ids AS (
        SELECT kid FROM cr WHERE COALESCE(kg_m, 0) <> 0
        UNION
        SELECT kid FROM pk
    )
    SELECT k.id, b.batch_id::text, k.grower_name::text, COALESCE(cr.kg_m, 0), COALESCE(pk.packed, '{}'::jsonb), COALESCE(pk.kg, 0),
           np.nut_cost_zar, tr.zar, np.source, np.is_final, np.price_per_kg IS NULL, np.kg, COALESCE(cr.kg_all, 0),
           CASE WHEN GREATEST(COALESCE(np.kg, 0), COALESCE(cr.kg_all, 0)) > 0
                THEN (COALESCE(np.nut_cost_zar, 0) + COALESCE(tr.zar, 0)) * COALESCE(cr.kg_m, 0)
                     / GREATEST(COALESCE(np.kg, 0), COALESCE(cr.kg_all, 0))
                ELSE 0 END
    FROM ids
    JOIN public.kernel k ON k.id = ids.kid
    JOIN public.batches b ON b.id = k.batch_id
    LEFT JOIN cr ON cr.kid = k.id
    LEFT JOIN pk ON pk.kid = k.id
    CROSS JOIN LATERAL public._nut_price_for_delivery(k.id) np
    CROSS JOIN LATERAL (
        SELECT CASE WHEN (k.intake_data #>> '{delivery,transport,rate_zar}') ~ '^\s*[0-9]+(\.[0-9]+)?\s*$'
                    THEN NULLIF((k.intake_data #>> '{delivery,transport,rate_zar}')::numeric, 0) END AS zar) tr
    LIMIT 2000;
$$;

-- ----------------------------------------------------------------------------
-- The arithmetic, on its own (no tables), so it can be tested with fixed numbers.
-- Input: { batches:[{kernel_id,batch,cracked_kg,packed_kg,packed{product:kg},recognised_zar,
--                    nut_missing,nut_final}],
--          costs:[{amount,basis}], sales:{product:{kg,value}}, transfers:[{material,kg,value,priced}],
--          oil_out:{crude_oil:kg, food_grade_oil:kg} }
-- ----------------------------------------------------------------------------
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

    v_kin  := v_nut + v_kc + v_kp + v_kshared;
    v_knet := v_kin - v_shell - v_trans;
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
        v_btot := v_bn + v_bc + v_bp + v_bs - v_bcr;
        v_alloc := v_alloc + v_btot;
        v_rows := v_rows || jsonb_build_object(
            'kernel_id', b -> 'kernel_id', 'batch', b -> 'batch',
            'cracked_kg', COALESCE((b ->> 'cracked_kg')::numeric, 0), 'packed_kg', COALESCE((b ->> 'packed_kg')::numeric, 0),
            'packed', COALESCE(b -> 'packed', '{}'::jsonb),
            'nut_zar', v_bn, 'plant_zar', v_bc + v_bp, 'shared_zar', v_bs, 'credit_zar', v_bcr, 'total_zar', v_btot,
            'nut_missing', COALESCE((b ->> 'nut_missing')::boolean, false), 'nut_final', COALESCE((b ->> 'nut_final')::boolean, false));
    END LOOP;
    IF abs(v_knet - v_alloc) >= 0.005 THEN v_flags := v_flags || 'kernel_costs_not_on_batches'::text; END IF;

    v_in  := v_nut + v_plant;
    v_out := v_knet + v_onet + v_shell + v_obyp;

    RETURN jsonb_build_object(
        'nut_zar', v_nut, 'plant_zar', v_plant, 'total_in_zar', v_in, 'total_out_zar', v_out,
        'check_zar', round(v_in - v_out, 2),
        'kernel', jsonb_build_object('cracked_kg', v_cr, 'packed_kg', v_pk, 'nut_zar', v_nut,
                                     'by_kg_cracked_zar', v_kc, 'by_kg_packed_zar', v_kp, 'shared_zar', v_kshared,
                                     'in_zar', v_kin, 'shell_credit_zar', v_shell, 'transfer_credit_zar', v_trans,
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

-- ----------------------------------------------------------------------------
-- One calendar month: gather the inputs from the tables, allocate, and add the P&L and products.
-- ----------------------------------------------------------------------------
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
BEGIN
    SELECT COALESCE(jsonb_object_agg(x.product, jsonb_build_object('kg', x.kg, 'value', x.value)), '{}'::jsonb)
      INTO v_sales
      FROM (SELECT l.product, SUM(l.kg) AS kg, SUM(l.value) AS value FROM public._cost_sales_lines(v_from, v_to) l GROUP BY l.product) x;

    v_in := jsonb_build_object(
        'batches', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                        'kernel_id', b.kernel_id, 'batch', b.batch, 'cracked_kg', b.cracked_kg, 'packed_kg', b.packed_kg,
                        'packed', b.packed, 'recognised_zar', b.recognised_zar, 'nut_missing', b.nut_missing, 'nut_final', b.nut_final))
                     FROM public._cost_batches_month(v_from, v_to) b), '[]'::jsonb),
        'costs', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                        'category', c.label, 'plant', m.plant, 'amount', m.amount_zar,
                        'basis', CASE m.plant WHEN 'kernel' THEN c.kernel_basis WHEN 'oil' THEN c.oil_basis ELSE c.shared_basis END))
                     FROM public.monthly_costs m JOIN public.cost_categories c ON c.id = m.category_id
                     WHERE m.month = v_from), '[]'::jsonb),
        'sales', v_sales,
        'transfers', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('material', t.material, 'kg', t.kg, 'value', t.value, 'priced', t.unpriced_kg = 0))
            FROM (
                SELECT x.material, SUM(x.kg) AS kg, SUM(x.kg * COALESCE(tp.price_per_kg, 0)) AS value,
                       SUM(CASE WHEN tp.price_per_kg IS NULL THEN x.kg ELSE 0 END) AS unpriced_kg
                FROM (
                    SELECT d.production_date AS day, 'oil_kernel'::text AS material, COALESCE(d.oil_kernel_kg, 0) AS kg
                    FROM public.data_production_daily d WHERE d.production_date BETWEEN v_from AND v_to
                    UNION ALL
                    SELECT d.production_date, 'cracker_dust', COALESCE(d.cracker_dust_kg, 0)
                    FROM public.data_production_daily d WHERE d.production_date BETWEEN v_from AND v_to
                ) x
                LEFT JOIN LATERAL (
                    SELECT tp.price_per_kg FROM public.transfer_prices tp
                    WHERE tp.is_active AND tp.material = x.material
                      AND public._transport_rate_status(tp.valid_from, tp.valid_to, x.day) = 'current'
                    ORDER BY tp.valid_from DESC LIMIT 1) tp ON true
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
            'shell_credit_zar', (v_out #>> '{kernel,shell_credit_zar}')::numeric,
            'oil_byproduct_credit_zar', (v_out #>> '{oil,byproduct_credit_zar}')::numeric,
            'credits_zar', v_cred,
            'margin_zar', v_marg,
            'margin_pct', CASE WHEN v_main > 0 THEN round(v_marg / v_main * 100, 1) END));
END;
$$;

-- ----------------------------------------------------------------------------
-- Fixed-number proof of the arithmetic (run: SELECT public._cost_allocate_selftest();).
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

    RETURN jsonb_build_object('ok', v_ok, 'checks', v_checks);
END;
$$;

-- ----------------------------------------------------------------------------
-- Budgets: raw material actual = nut + collection transport recognised (cracked) in the month(s).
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
    m date;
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
            m := date_trunc('month', p_from)::date;
            WHILE m <= p_to LOOP
                v := COALESCE(v, 0) + COALESCE((public._cost_month(m) ->> 'nut_zar')::numeric, 0);
                m := (m + interval '1 month')::date;
            END LOOP;
            v := NULLIF(round(v, 2), 0);
        WHEN p_key LIKE 'cost\_%' THEN
            SELECT SUM(mc.amount_zar) INTO v
            FROM public.monthly_costs mc
            JOIN public.cost_categories c ON c.id = mc.category_id
            WHERE c.budget_metric_key = p_key
              AND mc.month BETWEEN date_trunc('month', p_from)::date AND p_to;
        ELSE
            v := public.resolve_report_metric_value(p_key, p_from, p_to);
    END CASE;
    RETURN v;
END;
$$;

-- ----------------------------------------------------------------------------
-- The Costs & margins screen: monthly P&L with budget, product margins, customer margins, alerts.
--
-- Two views of a month, both shown:
--   * Production basis (the P&L Mike asked for): the month's sales, the nut cost of what was cracked
--     that month, the month's plant costs and by-product credits. Honest, but it jumps when nuts are
--     cracked one month and packed or sold another.
--   * Sold basis (product and customer margins, and the alerts): kg sold x the RUNNING AVERAGE cost
--     per kg = all kernel (or oil) net cost / all kg kernel packed (or oil made) since the pool start
--     (3 months before the financial year, so April has a cost to use). Cracking, packing and
--     selling in different months then even out.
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
        v_on := v_on + COALESCE((v_c #>> '{oil,net_zar}')::numeric, 0);
        v_ok := v_ok + COALESCE((v_c #>> '{oil,crude_kg}')::numeric, 0) + COALESCE((v_c #>> '{oil,food_grade_kg}')::numeric, 0);
        v_kcpk := CASE WHEN v_kk > 0 THEN v_kn / v_kk END;
        v_ocpk := CASE WHEN v_ok > 0 THEN v_on / v_ok END;
        v_cpk := v_cpk || jsonb_build_object(to_char(v_m, 'YYYY-MM'), jsonb_build_object('kernel', v_kcpk, 'oil', v_ocpk));

        IF v_m >= v_start THEN
            v_prods := '[]'::jsonb;
            v_ssales := 0; v_smarg := 0; v_scomplete := true;
            FOR p IN SELECT x FROM jsonb_array_elements(v_c -> 'products') x LOOP
                v_cost := CASE
                    WHEN (p ->> 'byproduct')::boolean THEN (p ->> 'sales_zar')::numeric
                    WHEN p ->> 'product' LIKE 'kernel\_%' THEN (p ->> 'sold_kg')::numeric * v_kcpk
                    ELSE (p ->> 'sold_kg')::numeric * v_ocpk END;
                v_pct := CASE WHEN COALESCE((p ->> 'sales_zar')::numeric, 0) > 0 AND v_cost IS NOT NULL
                              THEN round(((p ->> 'sales_zar')::numeric - v_cost) / (p ->> 'sales_zar')::numeric * 100, 1) END;
                IF NOT (p ->> 'byproduct')::boolean AND COALESCE((p ->> 'sales_zar')::numeric, 0) <> 0 THEN
                    v_ssales := v_ssales + (p ->> 'sales_zar')::numeric;
                    IF v_cost IS NULL THEN v_scomplete := false; ELSE v_smarg := v_smarg + (p ->> 'sales_zar')::numeric - v_cost; END IF;
                END IF;
                v_prods := v_prods || (p || jsonb_build_object(
                    'cost_per_kg_used', CASE WHEN p ->> 'product' LIKE 'kernel\_%' THEN v_kcpk WHEN NOT (p ->> 'byproduct')::boolean THEN v_ocpk END,
                    'cost_of_sales_zar', round(v_cost, 2),
                    'margin_zar', round((p ->> 'sales_zar')::numeric - v_cost, 2),
                    'margin_pct', v_pct));
                IF v_pct IS NOT NULL AND v_floor ? (p ->> 'product') AND v_pct < (v_floor ->> (p ->> 'product'))::numeric THEN
                    v_alerts := v_alerts || jsonb_build_object('month', v_m, 'product', p ->> 'product', 'margin_pct', v_pct,
                                                               'floor_pct', (v_floor ->> (p ->> 'product'))::numeric);
                END IF;
            END LOOP;
            v_pct := CASE WHEN v_ssales > 0 AND v_scomplete THEN round(v_smarg / v_ssales * 100, 1) END;
            IF v_pct IS NOT NULL AND v_floor ? 'total' AND v_pct < (v_floor ->> 'total')::numeric THEN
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
                'sold', jsonb_build_object('sales_zar', v_ssales, 'margin_zar', CASE WHEN v_scomplete THEN round(v_smarg, 2) END, 'margin_pct', v_pct),
                'kernel_cost_per_kg_used', v_kcpk, 'oil_cost_per_kg_used', v_ocpk,
                -- What the running cost per kg rests on (packing is only saved when a job card is approved).
                'pool', jsonb_build_object('cracked_kg', v_kc, 'packed_kg', v_kk, 'oil_kg', v_ok));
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
                   'uncosted_kg', SUM(CASE WHEN lc.cost IS NULL THEN l.kg ELSE 0 END)) AS x
        FROM public._cost_sales_lines(v_start, v_end) l
        LEFT JOIN public.contacts c ON c.id = l.customer_id
        CROSS JOIN LATERAL (
            SELECT CASE
                WHEN l.product IN ('shell', 'protein', 'cake', 'oil_other') THEN l.value
                WHEN l.product LIKE 'kernel\_%' THEN l.kg * (v_cpk #>> ARRAY[to_char(l.d, 'YYYY-MM'), 'kernel'])::numeric
                ELSE l.kg * (v_cpk #>> ARRAY[to_char(l.d, 'YYYY-MM'), 'oil'])::numeric END AS cost) lc
        GROUP BY l.customer_id, CASE WHEN l.customer_id IS NULL THEN lower(COALESCE(l.customer_name, '')) END
        LIMIT 500
    ) q;

    RETURN jsonb_build_object(
        'success', true, 'fy', p_fy, 'today', v_today, 'sees_prices', v_prices, 'pool_start', v_pool,
        'floors', v_floor, 'months', v_months, 'alerts', v_alerts, 'customers', v_cust,
        'has_nut_prices', EXISTS (SELECT 1 FROM public.nut_prices WHERE is_active) OR EXISTS (SELECT 1 FROM public.delivery_nut_prices),
        'has_costs', EXISTS (SELECT 1 FROM public.monthly_costs WHERE month BETWEEN v_start AND v_end));
END;
$$;

-- ----------------------------------------------------------------------------
-- Batch margins: every batch cracked or packed this financial year, followed across ALL its months
-- (up to 12 months back), so a batch cracked in March and packed in May carries its nut cost.
-- Cost = nut + transport recognised as cracked + plant costs + shared costs - by-product credits.
-- Value = kg packed per style group x that month's average selling price for the group (or the
-- year's). Always an estimate; flagged when the nut price is missing or not final, a month's costs
-- are missing, or the batch has no cracking record (so no nut cost was recognised).
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_batch_margins(p_fy integer)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_today date := public._sast_today();
    v_start date;
    v_end   date;
    v_m     date;
    v_c     jsonb;
    b       jsonb;
    pr      text;
    v_acc   jsonb := '{}'::jsonb;
    v_cur   jsonb;
    v_price numeric;
    v_val   numeric;
    v_yr    jsonb;
    v_rows  jsonb := '[]'::jsonb;
    k       text;
BEGIN
    IF NOT public.portal_actor_sees_margins() THEN
        RETURN jsonb_build_object('success', false, 'error', 'Costs and margins need the "See costs and margins" setting.');
    END IF;
    IF p_fy IS NULL OR p_fy < 2000 OR p_fy > 2100 THEN
        RETURN jsonb_build_object('success', false, 'error', 'A financial year is required.');
    END IF;
    v_start := make_date(p_fy - 1, 4, 1);
    v_end   := LEAST(make_date(p_fy, 3, 31), v_today);

    SELECT COALESCE(jsonb_object_agg(x.product, x.ppk), '{}'::jsonb) INTO v_yr
    FROM (SELECT l.product, SUM(l.value) / NULLIF(SUM(l.kg), 0) AS ppk
          FROM public._cost_sales_lines(v_start, v_end) l WHERE l.product LIKE 'kernel\_%' GROUP BY l.product) x;

    v_m := (v_start - interval '12 months')::date;
    WHILE v_m <= v_end LOOP
        v_c := public._cost_month(v_m);
        FOR b IN SELECT x FROM jsonb_array_elements(v_c -> 'batches') x LOOP
            k := b ->> 'kernel_id';
            v_cur := COALESCE(v_acc -> k, jsonb_build_object('kernel_id', k, 'batch', b ->> 'batch', 'cracked_kg', 0, 'packed_kg', 0,
                         'nut_zar', 0, 'plant_zar', 0, 'shared_zar', 0, 'credit_zar', 0, 'total_zar', 0, 'value_zar', 0,
                         'unpriced_kg', 0, 'estimated', false, 'nut_missing', false, 'nut_final', true, 'months_missing_costs', 0,
                         'in_year', false, 'months', '[]'::jsonb));
            v_val := 0;
            FOREACH pr IN ARRAY ARRAY['kernel_sound', 'kernel_butter', 'kernel_other'] LOOP
                IF COALESCE((b #>> ARRAY['packed', pr])::numeric, 0) <> 0 THEN
                    v_price := (SELECT (x ->> 'sales_zar')::numeric / NULLIF((x ->> 'sold_kg')::numeric, 0)
                                FROM jsonb_array_elements(v_c -> 'products') x WHERE x ->> 'product' = pr);
                    v_price := COALESCE(v_price, (v_yr ->> pr)::numeric);
                    IF v_price IS NULL THEN
                        v_cur := jsonb_set(v_cur, '{unpriced_kg}', to_jsonb((v_cur ->> 'unpriced_kg')::numeric + (b #>> ARRAY['packed', pr])::numeric));
                    ELSE
                        v_val := v_val + (b #>> ARRAY['packed', pr])::numeric * v_price;
                    END IF;
                END IF;
            END LOOP;
            v_cur := v_cur || jsonb_build_object(
                'cracked_kg', (v_cur ->> 'cracked_kg')::numeric + (b ->> 'cracked_kg')::numeric,
                'packed_kg',  (v_cur ->> 'packed_kg')::numeric + (b ->> 'packed_kg')::numeric,
                'nut_zar',    (v_cur ->> 'nut_zar')::numeric + (b ->> 'nut_zar')::numeric,
                'plant_zar',  (v_cur ->> 'plant_zar')::numeric + (b ->> 'plant_zar')::numeric,
                'shared_zar', (v_cur ->> 'shared_zar')::numeric + (b ->> 'shared_zar')::numeric,
                'credit_zar', (v_cur ->> 'credit_zar')::numeric + (b ->> 'credit_zar')::numeric,
                'total_zar',  (v_cur ->> 'total_zar')::numeric + (b ->> 'total_zar')::numeric,
                'value_zar',  (v_cur ->> 'value_zar')::numeric + v_val,
                'nut_missing', (v_cur ->> 'nut_missing')::boolean OR ((b ->> 'nut_missing')::boolean AND (b ->> 'cracked_kg')::numeric <> 0),
                'nut_final',  (v_cur ->> 'nut_final')::boolean AND ((b ->> 'nut_final')::boolean OR (b ->> 'cracked_kg')::numeric = 0),
                'months_missing_costs', (v_cur ->> 'months_missing_costs')::int
                                        + CASE WHEN (v_c -> 'flags') ? 'no_costs_entered' THEN 1 ELSE 0 END,
                'in_year',    (v_cur ->> 'in_year')::boolean OR v_m >= v_start,
                'months',     (v_cur -> 'months') || to_jsonb(to_char(v_m, 'YYYY-MM')));
            v_acc := v_acc || jsonb_build_object(k, v_cur);
        END LOOP;
        v_m := (v_m + interval '1 month')::date;
    END LOOP;

    SELECT COALESCE(jsonb_agg(
               x || jsonb_build_object(
                   'supplier', kk.grower_name,
                   'no_cracking_record', (x ->> 'cracked_kg')::numeric = 0,
                   'estimated', (x ->> 'nut_missing')::boolean OR NOT (x ->> 'nut_final')::boolean
                                OR (x ->> 'months_missing_costs')::int > 0 OR (x ->> 'cracked_kg')::numeric = 0,
                   'cost_per_kg_packed', CASE WHEN (x ->> 'packed_kg')::numeric > 0 THEN round((x ->> 'total_zar')::numeric / (x ->> 'packed_kg')::numeric, 2) END,
                   'margin_zar', CASE WHEN (x ->> 'packed_kg')::numeric > 0 AND (x ->> 'cracked_kg')::numeric > 0
                                      THEN round((x ->> 'value_zar')::numeric - (x ->> 'total_zar')::numeric, 2) END,
                   'margin_pct', CASE WHEN (x ->> 'value_zar')::numeric > 0 AND (x ->> 'cracked_kg')::numeric > 0
                                      THEN round(((x ->> 'value_zar')::numeric - (x ->> 'total_zar')::numeric) / (x ->> 'value_zar')::numeric * 100, 1) END)
               ORDER BY x ->> 'batch' DESC), '[]'::jsonb)
      INTO v_rows
      FROM jsonb_each(v_acc) e(key, x)
      LEFT JOIN public.kernel kk ON kk.id = (e.key)::uuid
     WHERE (x ->> 'in_year')::boolean;

    RETURN jsonb_build_object('success', true, 'fy', p_fy, 'today', v_today,
                              'floors', COALESCE((SELECT jsonb_object_agg(product, min_margin_pct) FROM public.margin_floors), '{}'::jsonb),
                              'batches', v_rows);
END;
$$;

REVOKE ALL ON FUNCTION public._cost_sales_lines(date, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._cost_batches_month(date, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._cost_month(date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._budget_actual(text, date, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_costs_margins(integer) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_batch_margins(integer) TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
