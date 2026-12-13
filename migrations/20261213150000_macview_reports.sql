-- ============================================================================
-- Reports, exactly like MacView's (Henry, 13 Dec 2026).
--
-- MacView's Reports page (Insight > Reports) draws a branded A4 report, live, for a report type
-- (Director's, Intake, Stock, Production, Sales, Quality) and a period (day, week, month, quarter,
-- financial year, custom). Comments are drafted from the figures and must be approved before the PDF
-- can be downloaded. Henry asked for the same page in Macavation.
--
-- 1. get_macview_report_data(p_since): everything the report reads, in MacView's own shapes.
--    It starts from get_macview_dashboard_data (so the report and the Home dashboard agree), then adds:
--      receipts      data_nis_intake with PV/FFA/job/supplier number, plus bags, truck cost, route and
--                    load from the MacView archive (legacy receipts) or, for newer deliveries, from
--                    kernel.intake_data.delivery.
--      kernel_sales  + invoice number and R/kg (prices only for those who may see them).
--      oil_sales     + invoice number.
--      silo_cracking closed silo runs after the last MacView cracking log entry (cracked kg = kg loaded
--                    less kg left), so cracking after the import still counts.
--      mv_config     MacView's settings document (budgets, spec limits, drying silo levels, locations),
--                    without its contact list.
--      routes, expected  MacView's transport routes and expected deliveries (archive).
--      stock_now     get_intake_bag_overview: every bag still in a store or drying silo.
--      oil_now       get_oil_raw_materials: oil raws on hand today by material.
--    Read-only, SECURITY DEFINER, bounded by p_since (default: start of last financial year).
--
-- 2. macview_report_notes: the comments on a report (one row per report type + period), with who
--    approved each one. get_macview_report_notes / save_macview_report_notes read and write it.
--
-- Undo: DROP FUNCTION public.get_macview_report_data(date); DROP FUNCTION public.get_macview_report_notes(text);
--       DROP FUNCTION public.save_macview_report_notes(text, jsonb, uuid); DROP TABLE public.macview_report_notes;
--       and delete the role_permissions rows named below.
-- Idempotent.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.macview_report_notes (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    report_key  text NOT NULL UNIQUE CHECK (report_key ~ '^[a-z]+_\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}$'),
    notes       jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    created_by  uuid,
    updated_by  uuid
);
ALTER TABLE public.macview_report_notes ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE public.macview_report_notes IS
    'Comments on a MacView-style report (report type + period): drafted text people changed, and who approved each comment. Read and written only through get/save_macview_report_notes.';

CREATE OR REPLACE FUNCTION public.get_macview_report_notes(p_key text)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
    SELECT jsonb_build_object('success', true, 'notes',
        COALESCE((SELECT n.notes FROM public.macview_report_notes n WHERE n.report_key = p_key LIMIT 1), '{}'::jsonb));
$$;

CREATE OR REPLACE FUNCTION public.save_macview_report_notes(p_key text, p_notes jsonb, p_user_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
    IF p_key IS NULL OR p_key !~ '^[a-z]+_\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}$' THEN
        RETURN jsonb_build_object('success', false, 'error', 'Unknown report.');
    END IF;
    IF p_notes IS NULL OR jsonb_typeof(p_notes) <> 'object' OR length(p_notes::text) > 60000 THEN
        RETURN jsonb_build_object('success', false, 'error', 'The comments could not be saved (too long or not valid).');
    END IF;
    INSERT INTO public.macview_report_notes (report_key, notes, created_by, updated_by)
    VALUES (p_key, p_notes, p_user_id, p_user_id)
    ON CONFLICT (report_key) DO UPDATE SET notes = EXCLUDED.notes, updated_at = now(), updated_by = p_user_id;
    RETURN jsonb_build_object('success', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.get_macview_report_data(p_since date DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_dash   jsonb := public.get_macview_dashboard_data(p_since);
    v_since  date := COALESCE((v_dash ->> 'since')::date, p_since, current_date - 800);
    v_prices boolean := COALESCE((v_dash ->> 'sees_prices')::boolean, false);
    v_arch_x jsonb;
    v_arch   boolean := to_regclass('public.legacy_macview_records') IS NOT NULL;
    v_last   text;
    v_extra  jsonb := '{}'::jsonb;
BEGIN
    -- receipts: Macavation's intake list (as the dashboard), with the fields the report needs
    -- the archive is only on prod, so its table is named in dynamic SQL (as the dashboard does)
    EXECUTE format($q$ SELECT jsonb_build_object('receipts', COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
                'date', n.received_date, 'code', n.batch_number, 'grower', n.supplier_name,
                'supplierNo', n.supplier_number, 'jobNo', n.job_number, 'net', n.nis_kg,
                'moisture', COALESCE(n.moisture_pct, n.moisture_pct_system, kd.moisture),
                'pv', COALESCE(n.pv, n.pv_system, kd.pv), 'ffa', COALESCE(n.ffa_pct, n.ffa_pct_system, kd.ffa),
                'skr', n.sample_skr_pct, 'uskr', n.sample_uskr_pct,
                'bags', COALESCE(lr.bags, kd.bags),
                'truckRate', COALESCE(lr.truck_rate, kd.truck_rate),
                'routeCode', lr.route_code, 'loadId', lr.load_id) ORDER BY n.received_date, n.job_number)
        FROM public.data_nis_intake n
        LEFT JOIN LATERAL (
            SELECT NULLIF(k.intake_data #>> '{delivery,transport,rate_zar}', '')::numeric AS truck_rate,
                   CASE WHEN jsonb_typeof(k.intake_data #> '{delivery,bags}') = 'array'
                        THEN jsonb_array_length(k.intake_data #> '{delivery,bags}') END AS bags,
                   -- lab results typed in Macavation (receipt or lab) sit on the delivery's ziplock sample
                   public._safe_num(k.intake_data #>> '{ziplock_sample,moisture_result}') AS moisture,
                   public._safe_num(k.intake_data #>> '{ziplock_sample,peroxide_result}') AS pv,
                   public._safe_num(k.intake_data #>> '{ziplock_sample,ffa_result}') AS ffa
            FROM public.kernel k JOIN public.batches b ON b.id = k.batch_id
            WHERE b.batch_id = n.batch_number AND k.is_active IS NOT FALSE
            LIMIT 1) kd ON true
        LEFT JOIN LATERAL (
            SELECT CASE WHEN jsonb_typeof(l.data -> 'bags') = 'number' THEN (l.data ->> 'bags')::numeric END AS bags,
                   CASE WHEN jsonb_typeof(l.data -> 'truckRate') = 'number' THEN (l.data ->> 'truckRate')::numeric END AS truck_rate,
                   l.data ->> 'routeCode' AS route_code, l.data ->> 'loadId' AS load_id
            FROM %s l
            WHERE l.collection = 'receipts' AND l.data ->> 'code' = n.batch_number
            LIMIT 1) lr ON true
        WHERE n.received_date >= $1), '[]'::jsonb)) $q$,
        CASE WHEN v_arch THEN 'public.legacy_macview_records' ELSE '(SELECT NULL::text AS collection, NULL::jsonb AS data WHERE false)' END)
    INTO v_arch_x USING v_since;
    v_extra := v_extra || v_arch_x;

    v_extra := v_extra || jsonb_build_object('kernel_sales', COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
                'date', s.sale_date, 'customer', s.customer_name, 'code', s.item_code, 'style', s.style_code,
                'description', s.description, 'kg', s.quantity_kg, 'cartons', s.cartons, 'invoice', s.invoice_number,
                'value', CASE WHEN v_prices THEN s.vat_excl_zar END,
                'price', CASE WHEN v_prices THEN s.price_per_kg END) ORDER BY s.sale_date)
        FROM public.data_kernel_sales_lines s WHERE s.sale_date >= v_since), '[]'::jsonb));

    v_extra := v_extra || jsonb_build_object('oil_sales', COALESCE((
        SELECT jsonb_agg(o ORDER BY o ->> 'date') FROM (
            SELECT jsonb_build_object(
                'date', s.sale_date, 'customer', s.customer_name, 'code', s.item_code, 'product_line', s.product_line,
                'description', s.description, 'kg', s.quantity_kg, 'invoice', s.invoice_number,
                'value', CASE WHEN v_prices THEN s.vat_excl_zar END) AS o
            FROM public.data_oil_sales_lines s
            WHERE s.sale_date >= v_since
              AND NOT (s.item_code IN ('ZRCOM1', 'ZRFOM1') AND EXISTS (
                    SELECT 1 FROM public.data_oil_export_register x
                    WHERE x.weight_kg = s.quantity_kg AND abs(x.export_date - s.sale_date) <= 10))
            UNION ALL
            SELECT jsonb_build_object(
                'date', x.export_date, 'customer', x.customer_name,
                'code', CASE x.product_class WHEN 'crude' THEN 'ZRCOM1' WHEN 'evmo' THEN 'ZRFOM1' END,
                'product_line', 'export', 'description', 'Export', 'kg', x.weight_kg, 'invoice', NULL,
                'value', CASE WHEN v_prices THEN x.rand_value END)
            FROM public.data_oil_export_register x
            WHERE x.export_date >= v_since) u), '[]'::jsonb));

    IF v_arch THEN
        EXECUTE $q$
            SELECT max(COALESCE(l.data ->> 'end', l.data ->> 'start')) FROM public.legacy_macview_records l WHERE l.collection = 'cracking'
        $q$ INTO v_last;
        EXECUTE $q$
            SELECT jsonb_build_object(
                'mv_config', (SELECT l.data - 'contacts' - 'notify' - 'team' FROM public.legacy_macview_records l
                              WHERE l.collection = 'config' AND l.doc_id = 'settings' LIMIT 1),
                'routes', COALESCE((SELECT jsonb_agg(jsonb_build_object('code', l.data -> 'code', 'origin', l.data -> 'origin'))
                                    FROM (SELECT * FROM public.legacy_macview_records WHERE collection = 'routes' LIMIT 500) l), '[]'::jsonb),
                'expected', COALESCE((SELECT jsonb_agg(jsonb_build_object('kind', l.data -> 'kind', 'kg', COALESCE(l.data -> 'kg', l.data -> 'estKg'),
                                      'receivedCode', l.data -> 'receivedCode', 'date', l.data -> 'date'))
                                      FROM (SELECT * FROM public.legacy_macview_records WHERE collection = 'expected' LIMIT 500) l), '[]'::jsonb))
        $q$ INTO v_arch_x;
        v_extra := v_extra || COALESCE(v_arch_x, '{}'::jsonb);
    END IF;

    v_extra := v_extra || jsonb_build_object('silo_cracking', COALESCE((
        SELECT jsonb_agg(jsonb_build_object('start', to_char(r.opened_at AT TIME ZONE 'Africa/Johannesburg', 'YYYY-MM-DD"T"HH24:MI'),
                                            'end', to_char(r.closed_at AT TIME ZONE 'Africa/Johannesburg', 'YYYY-MM-DD"T"HH24:MI'),
                                            'crackedKg', GREATEST(0, COALESCE(r.volume_kg, 0) - COALESCE(r.left_kg, 0)))
                         ORDER BY r.closed_at)
        FROM public.silo_runs r
        WHERE r.closed_at IS NOT NULL
          AND (r.closed_at AT TIME ZONE 'Africa/Johannesburg')::date >= v_since
          AND (v_last IS NULL OR to_char(r.closed_at AT TIME ZONE 'Africa/Johannesburg', 'YYYY-MM-DD"T"HH24:MI') > v_last)), '[]'::jsonb));

    v_extra := v_extra || jsonb_build_object('stock_now', public.get_intake_bag_overview(500));
    BEGIN
        v_extra := v_extra || jsonb_build_object('oil_now', public.get_oil_raw_materials(NULL));
    EXCEPTION WHEN OTHERS THEN
        v_extra := v_extra || jsonb_build_object('oil_now', NULL);
    END;

    RETURN v_dash || v_extra;
END;
$$;

COMMENT ON FUNCTION public.get_macview_report_data(date) IS
    'Everything the MacView-style Reports page reads, in MacView shapes: the dashboard data plus receipts with lab/bags/truck, sales with invoices, silo-run cracking, MacView settings, routes, expected, stock now and oil raws now. Read-only.';

GRANT EXECUTE ON FUNCTION public.get_macview_report_data(date) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_macview_report_notes(text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_macview_report_notes(text, jsonb, uuid) TO anon, authenticated, service_role;

-- same roles as the dashboard read / the report edit
INSERT INTO public.role_permissions (role_id, object_type, object_name, operation, allowed)
SELECT DISTINCT rp.role_id, 'function', f.name, 'EXECUTE', true
FROM public.role_permissions rp
CROSS JOIN (VALUES ('get_macview_report_data'), ('get_macview_report_notes'), ('save_macview_report_notes')) f(name)
WHERE rp.object_type = 'function' AND rp.object_name = 'get_macview_dashboard_data' AND rp.operation = 'EXECUTE' AND rp.allowed
  AND NOT EXISTS (SELECT 1 FROM public.role_permissions x
                   WHERE x.role_id = rp.role_id AND x.object_type = 'function' AND x.object_name = f.name AND x.operation = 'EXECUTE');

NOTIFY pgrst, 'reload schema';
