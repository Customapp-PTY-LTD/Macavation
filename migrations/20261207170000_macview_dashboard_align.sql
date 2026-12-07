-- ============================================================================
-- Dashboard figures aligned with MacView (Henry, 7 Dec 2026).
--
-- The Home dashboard (migration 20261207120000) did not show the same numbers as MacView. This
-- version of get_macview_dashboard_data hands the page the extra rows MacView's own sums use:
--
--   cracking      legacy_macview_records  MacView's cracking log. MacView counts a day's cracked kg
--                                         from the log, and from the daily summary only on days the
--                                         log does not cover.
--   oil_sales     + data_oil_export_register  export invoices. MacView counts them as oil sales;
--                                         the import put them in the export register. Older
--                                         backfilled oil lines that are the same export (same kg,
--                                         within 10 days) are left out so they are not counted twice.
--   fyhist_rec    legacy_macview_records  last year's sample SKR by month (recNis, recSkr).
--   mv_settings   legacy_macview_records  MacView's budgets (NIS to buy a month, weekly cracking,
--                                         monthly packing, oil per month, oil working days), which
--                                         MacView uses as the dashboard's targets.
--   calendar      legacy_macview_records  shutdowns and extra working days (oil target by working day).
--
-- Everything else is unchanged. Read-only, SECURITY DEFINER. Idempotent.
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
    v_arch   jsonb := jsonb_build_object('oilprod', '[]'::jsonb, 'packing', '[]'::jsonb, 'kstock', '[]'::jsonb, 'oil_fg_anchor', NULL,
                                         'cracking', '[]'::jsonb, 'fyhist_rec', '[]'::jsonb, 'mv_settings', NULL, 'calendar', '[]'::jsonb);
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
        'oil_sales', COALESCE((SELECT jsonb_agg(o ORDER BY o->>'date') FROM (
                SELECT jsonb_build_object(
                    'date', s.sale_date, 'customer', s.customer_name, 'code', s.item_code, 'product_line', s.product_line,
                    'description', s.description, 'kg', s.quantity_kg,
                    'value', CASE WHEN v_prices THEN s.vat_excl_zar END) AS o
                FROM public.data_oil_sales_lines s
                WHERE s.sale_date >= v_since
                  -- the same export already in the register (older backfill): count it once, from the register
                  AND NOT (s.item_code IN ('ZRCOM1', 'ZRFOM1') AND EXISTS (
                        SELECT 1 FROM public.data_oil_export_register x
                        WHERE x.weight_kg = s.quantity_kg AND abs(x.export_date - s.sale_date) <= 10))
                UNION ALL
                SELECT jsonb_build_object(
                    'date', x.export_date, 'customer', x.customer_name,
                    'code', CASE x.product_class WHEN 'crude' THEN 'ZRCOM1' WHEN 'evmo' THEN 'ZRFOM1' END,
                    'product_line', 'export', 'description', 'Export', 'kg', x.weight_kg,
                    'value', CASE WHEN v_prices THEN x.rand_value END)
                FROM public.data_oil_export_register x
                WHERE x.export_date >= v_since) u), '[]'::jsonb),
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
                'packing', COALESCE((SELECT jsonb_agg(l.data - 'createdBy' ORDER BY l.data->>'date') FROM public.legacy_macview_records l
                                     WHERE l.collection = 'packing' AND l.data->>'date' >= $1::text), '[]'::jsonb),
                'kstock',  COALESCE((SELECT jsonb_agg(l.data - 'createdBy' - 'notes') FROM public.legacy_macview_records l
                                     WHERE l.collection = 'kstock'), '[]'::jsonb),
                'oil_fg_anchor', (SELECT l.data->'fgAnchor' FROM public.legacy_macview_records l
                                  WHERE l.collection = 'forecast' AND l.doc_id = 'plan' LIMIT 1),
                'cracking', COALESCE((SELECT jsonb_agg(jsonb_build_object('start', l.data->'start', 'end', l.data->'end',
                                     'crackedKg', l.data->'crackedKg') ORDER BY COALESCE(l.data->>'end', l.data->>'start'))
                                     FROM public.legacy_macview_records l
                                     WHERE l.collection = 'cracking' AND COALESCE(l.data->>'end', l.data->>'start') >= $1::text), '[]'::jsonb),
                'fyhist_rec', COALESCE((SELECT jsonb_agg(jsonb_build_object('month', l.data->'month', 'recNis', l.data->'recNis',
                                     'recSkr', l.data->'recSkr')) FROM public.legacy_macview_records l
                                     WHERE l.collection = 'fyhist'), '[]'::jsonb),
                'mv_settings', (SELECT jsonb_strip_nulls(jsonb_build_object(
                                     'nisBuyMonth', l.data->'nisBuyMonth', 'wkBudget', l.data->'wkBudget',
                                     'crackTarget', l.data->'crackTarget', 'packMonth', l.data->'packMonth',
                                     'oilMonth', l.data->'oilMonth', 'oilUse', l.data->'oilUse',
                                     'cartonKg', l.data->'cartonKg', 'calCats', l.data->'calCats'))
                                FROM public.legacy_macview_records l WHERE l.collection = 'config' AND l.doc_id = 'settings' LIMIT 1),
                'calendar', COALESCE((SELECT jsonb_agg(jsonb_build_object('date', l.data->'date', 'endDate', l.data->'endDate',
                                     'kind', l.data->'kind', 'scope', l.data->'scope', 'repeat', l.data->'repeat',
                                     'until', l.data->'until', 'skip', l.data->'skip'))
                                     FROM public.legacy_macview_records l WHERE l.collection = 'calendar'), '[]'::jsonb))
        $q$ INTO v_arch USING v_since;
    END IF;

    RETURN v_out || v_arch;
END;
$$;

GRANT EXECUTE ON FUNCTION public.get_macview_dashboard_data(date) TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
