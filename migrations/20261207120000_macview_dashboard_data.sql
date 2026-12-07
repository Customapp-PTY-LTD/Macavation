-- ============================================================================
-- MacView dashboard on Macavation (Henry, 7 Dec 2026).
--
-- The Home dashboard is replaced by a copy of MacView's dashboard (tabs: Overview, Procurement,
-- Kernel production, Quality, Kernel stock & sales, Oil). The page does the sums the way MacView
-- does them, so this function only hands over the rows, already shaped like MacView's own data:
--
--   receipts      data_nis_intake                 nuts in shell received, sample SKR / USKR / moisture
--   dailyprod     data_production_daily           kg cracked and kg packed per day
--   fyhist        report_manual_period_baselines  last financial year by month (nis, cracked, sk)
--   targets       report_period_targets           monthly targets
--   kernel_sales  data_kernel_sales_lines         value is NULL unless the caller may see prices
--   oil_sales     data_oil_sales_lines            value is NULL unless the caller may see prices
--   oil_raws      oil_raw_receipts                oil raws bought (own plant material left out)
--   oilprod       legacy_macview_records          oil pressing days (MacView only; no Macavation table)
--   packing       legacy_macview_records          packed cartons by style (MacView only)
--   kstock        legacy_macview_records          kernel stock count lines (MacView only)
--   oil_fg_anchor legacy_macview_records          finished oil stock count from the forecast plan
--
-- The archive parts are read only when legacy_macview_records exists (it does on prod, not on dev).
-- Read-only, SECURITY DEFINER, same roles as the dashboard's other reads. Idempotent.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.get_macview_dashboard_data(p_since date DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_today  date := (now() AT TIME ZONE 'Africa/Johannesburg')::date;
    v_since  date;
    v_prices boolean := public.portal_actor_sees_prices();
    v_out    jsonb;
    v_arch   jsonb := jsonb_build_object('oilprod', '[]'::jsonb, 'packing', '[]'::jsonb, 'kstock', '[]'::jsonb, 'oil_fg_anchor', NULL);
BEGIN
    -- default: the start of the financial year before last (Apr-Mar), enough for "vs last year"
    v_since := COALESCE(p_since,
        make_date(CASE WHEN extract(month FROM v_today) >= 4 THEN extract(year FROM v_today)::int ELSE extract(year FROM v_today)::int - 1 END - 1, 4, 1));

    SELECT jsonb_build_object(
        'success', true,
        'today', v_today,
        'since', v_since,
        'sees_prices', v_prices,
        'receipts', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                'date', n.received_date, 'grower', n.supplier_name, 'code', n.batch_number,
                'net', n.nis_kg, 'skr', n.sample_skr_pct, 'uskr', n.sample_uskr_pct,
                'moisture', COALESCE(n.moisture_pct, n.moisture_pct_system)) ORDER BY n.received_date)
            FROM public.data_nis_intake n WHERE n.received_date >= v_since), '[]'::jsonb),
        'dailyprod', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                'date', d.production_date,
                'cracked', COALESCE(d.cracked_kg, d.cracked_kg_system),
                'packed', COALESCE(d.sk_packed_kg, d.sk_packed_kg_system)) ORDER BY d.production_date)
            FROM public.data_production_daily d WHERE d.production_date >= v_since), '[]'::jsonb),
        'fyhist', COALESCE((SELECT jsonb_agg(x ORDER BY x->>'month') FROM (
                SELECT jsonb_build_object('month', to_char(b.period_start, 'YYYY-MM'),
                    'nis', max(b.achieved_value) FILTER (WHERE b.metric_key = 'nis_procured_kg'),
                    'cracked', max(b.achieved_value) FILTER (WHERE b.metric_key = 'kernel_nis_cracking_kg'),
                    'sk', max(b.achieved_value) FILTER (WHERE b.metric_key = 'kernel_sk_packing_kg')) AS x
                FROM public.report_manual_period_baselines b
                WHERE b.period_type = 'monthly' AND b.period_start >= v_since - interval '1 year'
                GROUP BY b.period_start) h), '[]'::jsonb),
        'targets', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                'metric', t.metric_key, 'month', to_char(t.period_start, 'YYYY-MM'), 'value', t.target_value)
                ORDER BY t.metric_key, t.period_start)
            FROM public.report_period_targets t
            WHERE t.period_type = 'monthly' AND t.period_start >= v_since
              AND (v_prices OR t.metric_key NOT LIKE '%zar')), '[]'::jsonb),
        'kernel_sales', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                'date', s.sale_date, 'customer', s.customer_name, 'code', s.item_code, 'style', s.style_code,
                'description', s.description, 'kg', s.quantity_kg, 'cartons', s.cartons,
                'value', CASE WHEN v_prices THEN s.vat_excl_zar END) ORDER BY s.sale_date)
            FROM public.data_kernel_sales_lines s WHERE s.sale_date >= v_since), '[]'::jsonb),
        'oil_sales', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                'date', s.sale_date, 'customer', s.customer_name, 'code', s.item_code, 'product_line', s.product_line,
                'description', s.description, 'kg', s.quantity_kg,
                'value', CASE WHEN v_prices THEN s.vat_excl_zar END) ORDER BY s.sale_date)
            FROM public.data_oil_sales_lines s WHERE s.sale_date >= v_since), '[]'::jsonb),
        'oil_raws', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                'date', r.received_date, 'supplier', r.supplier_name,
                'cracker', COALESCE(r.cracker_dust_kg, 0), 'kdust', COALESCE(r.kernel_dust_kg, 0),
                'fgk', COALESCE(r.food_grade_kernel_kg, 0), 'crude', COALESCE(r.crude_kernel_kg, 0)) ORDER BY r.received_date)
            FROM public.oil_raw_receipts r
            WHERE r.voided_at IS NULL AND NOT COALESCE(r.is_own_material, false) AND r.received_date >= v_since), '[]'::jsonb)
    ) INTO v_out;

    IF to_regclass('public.legacy_macview_records') IS NOT NULL THEN
        EXECUTE $q$
            SELECT jsonb_build_object(
                'oilprod', COALESCE((SELECT jsonb_agg(l.data ORDER BY l.data->>'date') FROM public.legacy_macview_records l
                                     WHERE l.collection = 'oilprod' AND l.data->>'date' >= $1::text), '[]'::jsonb),
                'packing', COALESCE((SELECT jsonb_agg(l.data ORDER BY l.data->>'date') FROM public.legacy_macview_records l
                                     WHERE l.collection = 'packing' AND l.data->>'date' >= $1::text), '[]'::jsonb),
                'kstock',  COALESCE((SELECT jsonb_agg(l.data - 'createdBy' - 'notes') FROM public.legacy_macview_records l
                                     WHERE l.collection = 'kstock'), '[]'::jsonb),
                'oil_fg_anchor', (SELECT l.data->'fgAnchor' FROM public.legacy_macview_records l
                                  WHERE l.collection = 'forecast' AND l.doc_id = 'plan' LIMIT 1))
        $q$ INTO v_arch USING v_since;
    END IF;

    RETURN v_out || v_arch;
END;
$$;

-- The portal calls PostgREST with the anon key (the role check lives in role_permissions), so anon
-- must be able to execute it, as with every other dashboard read. Revoking anon broke the page (7 Dec 2026).
GRANT EXECUTE ON FUNCTION public.get_macview_dashboard_data(date) TO anon, authenticated, service_role;

-- API layer: every role that can already read the dashboard's kernel stats.
INSERT INTO public.role_permissions (role_id, object_type, object_name, operation, allowed)
SELECT DISTINCT rp.role_id, 'function', 'get_macview_dashboard_data', 'EXECUTE', true
FROM public.role_permissions rp
WHERE rp.object_type = 'function' AND rp.object_name = 'get_dashboard_kernel_stats'
  AND rp.operation = 'EXECUTE' AND rp.allowed
  AND NOT EXISTS (SELECT 1 FROM public.role_permissions x
                  WHERE x.role_id = rp.role_id AND x.object_type = 'function'
                    AND x.object_name = 'get_macview_dashboard_data' AND x.operation = 'EXECUTE');

NOTIFY pgrst, 'reload schema';
