-- ============================================================================
-- Production > Reports, exactly like MacView's (Henry, 7 Dec 2026).
--
-- MacView's production page ends with a Reports step: paper production sheets, daily production
-- summaries and completed job cards (MacView sheetsPanel / dailyProdPanel / jobCardsPanel). Those
-- three collections have no Macavation table; the MacView import archived them in
-- legacy_macview_records (collection, doc_id, data). This function hands them over in MacView's own
-- shape so the page can draw the panels exactly as MacView does, plus what the sheets panel compares
-- against: packing rows (job-card packing) and each batch's received kg (receipts: code and net only).
--
-- The archive exists on prod, not on dev: there the function returns empty lists. Read-only,
-- SECURITY DEFINER, bounded (LIMIT per list), same roles as the Production page's batch read.
-- Idempotent.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.get_macview_production_reports()
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_out jsonb := jsonb_build_object('success', true, 'archive', false,
        'sheets', '[]'::jsonb, 'dailyprod', '[]'::jsonb, 'jobcards', '[]'::jsonb, 'packing', '[]'::jsonb, 'receipts', '[]'::jsonb);
BEGIN
    IF to_regclass('public.legacy_macview_records') IS NULL THEN
        RETURN v_out;
    END IF;
    EXECUTE $q$
        SELECT jsonb_build_object('success', true, 'archive', true,
            'sheets', COALESCE((SELECT jsonb_agg(x.d) FROM (
                SELECT l.data || jsonb_build_object('id', l.doc_id) AS d FROM public.legacy_macview_records l
                WHERE l.collection = 'sheets' ORDER BY l.doc_id LIMIT 2000) x), '[]'::jsonb),
            'dailyprod', COALESCE((SELECT jsonb_agg(x.d) FROM (
                SELECT l.data || jsonb_build_object('id', l.doc_id) AS d FROM public.legacy_macview_records l
                WHERE l.collection = 'dailyprod' ORDER BY l.doc_id DESC LIMIT 2000) x), '[]'::jsonb),
            'jobcards', COALESCE((SELECT jsonb_agg(x.d) FROM (
                SELECT l.data || jsonb_build_object('id', l.doc_id) AS d FROM public.legacy_macview_records l
                WHERE l.collection = 'jobcards' ORDER BY l.doc_id LIMIT 2000) x), '[]'::jsonb),
            'packing', COALESCE((SELECT jsonb_agg(x.d) FROM (
                SELECT (l.data - 'createdBy' - 'notes') || jsonb_build_object('id', l.doc_id) AS d FROM public.legacy_macview_records l
                WHERE l.collection = 'packing' ORDER BY l.doc_id LIMIT 5000) x), '[]'::jsonb),
            'receipts', COALESCE((SELECT jsonb_agg(x.d) FROM (
                SELECT jsonb_build_object('code', l.data->>'code', 'batch', l.data->>'batch', 'net', l.data->'net') AS d
                FROM public.legacy_macview_records l
                WHERE l.collection = 'receipts' ORDER BY l.doc_id LIMIT 5000) x), '[]'::jsonb))
    $q$ INTO v_out;
    RETURN v_out;
END;
$$;

-- The portal calls PostgREST with the anon key (the role check lives in role_permissions), as with
-- get_macview_dashboard_data (20261207120000).
GRANT EXECUTE ON FUNCTION public.get_macview_production_reports() TO anon, authenticated, service_role;

-- API layer: every role that can already read the Production page's batches.
INSERT INTO public.role_permissions (role_id, object_type, object_name, operation, allowed)
SELECT DISTINCT rp.role_id, 'function', 'get_macview_production_reports', 'EXECUTE', true
FROM public.role_permissions rp
WHERE rp.object_type = 'function' AND rp.object_name = 'get_kernel_batches'
  AND rp.operation = 'EXECUTE' AND rp.allowed
  AND NOT EXISTS (SELECT 1 FROM public.role_permissions x
                  WHERE x.role_id = rp.role_id AND x.object_type = 'function'
                    AND x.object_name = 'get_macview_production_reports' AND x.operation = 'EXECUTE');

NOTIFY pgrst, 'reload schema';
