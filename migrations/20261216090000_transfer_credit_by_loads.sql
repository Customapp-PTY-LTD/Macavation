-- ============================================================================
-- Oil kernel / cracker dust credit by the loads actually sent (Henry, 16 Dec 2026)
-- ============================================================================
-- The kernel plant is credited (and the oil plant charged) for oil kernel and cracker dust at the
-- transfer price. The kg came from the daily production page, which has shown 0 since November 2026,
-- so the credit was about R 0. From the loads start date (costing_settings 'transfer_kg_source'
-- {loads_from}, set to 15 Dec 2026 when the transfer screen went live) the kg are the loads sent to the
-- oil plant (kernel_oil_transfers.kg_out, not undone). Days before it keep the daily production kg, so
-- earlier months do not change. Butter sent is unchanged (always from the loads).
-- Only _cost_month changes (copy of 20261215101000, one marked block); _cost_allocate untouched.
-- Down: re-run _cost_month from 20261215101000; DROP FUNCTION _transfer_loads_from; delete the setting.
-- ============================================================================

INSERT INTO public.costing_settings (key, value) VALUES
    ('transfer_kg_source', '{"loads_from": "2026-12-15"}'::jsonb)
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION public._transfer_loads_from()
RETURNS date
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
    SELECT COALESCE((SELECT NULLIF(value ->> 'loads_from', '')::date FROM public.costing_settings WHERE key = 'transfer_kg_source'),
                    '2026-12-15'::date);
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
            'shell_credit_zar', (v_out #>> '{kernel,shell_credit_zar}')::numeric,
            'oil_byproduct_credit_zar', (v_out #>> '{oil,byproduct_credit_zar}')::numeric,
            'credits_zar', v_cred,
            'margin_zar', v_marg,
            'margin_pct', CASE WHEN v_main > 0 THEN round(v_marg / v_main * 100, 1) END));
END;
$$;

REVOKE ALL ON FUNCTION public._transfer_loads_from() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._cost_month(date) FROM PUBLIC, anon, authenticated;
