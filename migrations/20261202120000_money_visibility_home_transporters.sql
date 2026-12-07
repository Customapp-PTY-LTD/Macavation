-- ============================================================================
-- Rand values on Home and Transporters follow the "See costs and prices" switch (2 Dec 2026).
--
-- WHY. 20261128170000 hid rand values from roles without the switch (Production Manager, Factory
-- Manager, Quality Assurance), but two answers were left open:
--   * get_executive_kpis() (the Home tile "Total Sales (ZAR excl VAT)") answered every role.
--   * get_transport_sheet() (rate per load and per km on the Transporters page) was left alone on
--     purpose, because the delivery screens that capture a transport rate load it too.
--
-- WHAT.
--   get_executive_kpis()   total_sales is null unless portal_actor_sees_prices().
--   get_transport_sheet()  renamed to get_transport_sheet__all (not callable from the browser); a gate with
--                          the SAME name answers the full sheet to a role that sees prices OR holds the
--                          action transport_rates.edit (the roles that keep and enter the rate sheet),
--                          and the same sheet with rate_zar and per_km null (plus "prices_hidden": true)
--                          to everyone else. Routes, transporters and documents are unchanged.
--   Why the sheet is not simply nulled for everyone without prices: transport_rates.edit holders (on DEV:
--   Factory Manager, Procurement Lead, Palladium Manager, Sales Exec, admin, super_user) edit rates on the
--   page, and a form that loads a null rate and saves it back would wipe the rate. set_transport_rate_from_route
--   checks a typed cost against the real sheet rate on the server, so a role that gets nulls still cannot
--   bypass the "different from the rate sheet" reason rule.
--
-- ANYONE CHANGING get_transport_sheet LATER: change get_transport_sheet__all, not get_transport_sheet.
-- Idempotent. Needs 20261128170000 (_strip_money, portal_actor_sees_prices) and 20261128150000 (portal_actor_has_action).
-- ============================================================================

-- ---------------------------------------------------------------- Home tile
-- Body from 20260914090000_dashboard_reads_data_production_daily.sql (same as DEV on 2 Dec 2026),
-- with total_sales left null for a role without prices.
CREATE OR REPLACE FUNCTION public.get_executive_kpis()
RETURNS TABLE (
    total_production_kg numeric,
    active_batches bigint,
    total_sales numeric,
    quality_pass_rate numeric
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_active_batches bigint;
    v_total_production numeric := 0;
    v_total_sales numeric := 0;
    v_quality_pass_rate numeric := 0;
BEGIN
    SELECT count(*)::bigint INTO v_active_batches
    FROM public.kernel k
    WHERE k.is_active = true
      AND (k.status IS NULL OR k.status IN ('intake', 'receiving', 'production'));

    SELECT COALESCE(SUM(d.sk_packed_kg), 0) INTO v_total_production
    FROM public.data_production_daily d;

    -- Rand value: only for a role with "See costs and prices" (portal_actor_sees_prices).
    IF public.portal_actor_sees_prices() THEN
        SELECT COALESCE(SUM(s.vat_excl_zar), 0) INTO v_total_sales
        FROM public.data_kernel_sales_lines s;

        v_total_sales := v_total_sales
            + COALESCE((SELECT SUM(e.rand_value) FROM public.data_oil_export_register e), 0)
            + COALESCE((SELECT SUM(s.vat_excl_zar) FROM public.data_oil_sales_lines s
                         WHERE s.export_register_id IS NULL), 0);
    ELSE
        v_total_sales := NULL;
    END IF;

    RETURN QUERY SELECT v_total_production, v_active_batches, v_total_sales, v_quality_pass_rate;
END;
$$;

-- ---------------------------------------------------------------- Transporters sheet
DO $$
BEGIN
    IF to_regprocedure('public.get_transport_sheet__all()') IS NULL THEN
        ALTER FUNCTION public.get_transport_sheet() RENAME TO get_transport_sheet__all;
    END IF;
    REVOKE EXECUTE ON FUNCTION public.get_transport_sheet__all() FROM PUBLIC, anon, authenticated;
END $$;

CREATE OR REPLACE FUNCTION public.get_transport_sheet()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT CASE
        WHEN public.portal_actor_sees_prices() OR public.portal_actor_has_action('transport_rates.edit') THEN x
        ELSE jsonb_set(x, '{rates}', COALESCE((
                SELECT jsonb_agg(e || '{"rate_zar": null, "per_km": null}'::jsonb ORDER BY i)
                FROM jsonb_array_elements(x -> 'rates') WITH ORDINALITY AS t(e, i)), '[]'::jsonb))
             || '{"prices_hidden": true}'::jsonb
    END
    FROM (SELECT public.get_transport_sheet__all() AS x) q;
$$;

GRANT EXECUTE ON FUNCTION public.get_executive_kpis() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_transport_sheet() TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
