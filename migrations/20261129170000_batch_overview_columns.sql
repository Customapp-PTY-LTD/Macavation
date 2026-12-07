-- Batch overview laid out like Mike's MacView (Henry, 29 Nov 2026): the stage list gains the
-- columns MacView shows - where the batch is held, its sample analysis, and whether its weight is
-- weighed or still an estimate.
--
-- get_batch_stages keeps its signature and every field it returned before (20261127210000); each
-- batch row adds:
--   storage        text[]  'Silo 3' for bags in a silo, the storage-area label for tagged bags
--                          (nis_bag_locations), empty when nothing is placed
--   five_kg_sample jsonb   the saved 5 kg sample, so the screen works SKR out with the same maths as
--                          Receiving (js/five-kg-sample.js) instead of a second copy in SQL
--   estimated      boolean true when any delivery bag still carries an estimated weight
-- Read-only. Needs 20261127210000 and 20261031090000.

CREATE OR REPLACE FUNCTION public.get_batch_stages(p_include_completed boolean DEFAULT false)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_rows  jsonb := '[]'::jsonb;
    r       record;
    v_st    jsonb;
    v_kg    numeric;
    v_cnt   int[] := ARRAY[0,0,0,0,0,0,0,0,0];
    v_sum   numeric[] := ARRAY[0,0,0,0,0,0,0,0,0];
    v_no    int;
    v_names text[] := public._batch_stage_names();
    v_hints text[] := ARRAY['Received and stored', 'Drying in a silo', 'Being cracked', 'In production',
                            'Waiting for lab results', 'Lab passed: ready to count into stock',
                            'In stock: ask for the invoice', 'Invoice asked for', 'Done'];
    v_since timestamptz;
BEGIN
    FOR r IN
        SELECT k.id, b.batch_id AS batch_number, k.grower_name, k.received_date, k.created_at,
               COALESCE(k.actual_wet_nis_kg, k.wet_nis_received_kg) AS nis_kg, k.intake_data
        FROM public.kernel k JOIN public.batches b ON b.id = k.batch_id
        WHERE k.is_active AND b.is_active
    LOOP
        v_st := public._kernel_stage(r.id);
        v_no := (v_st ->> 'stage_no')::int;
        v_kg := COALESCE(r.nis_kg, 0);
        v_cnt[v_no] := v_cnt[v_no] + 1;
        v_sum[v_no] := v_sum[v_no] + v_kg;
        IF v_no < 9 OR p_include_completed THEN
            SELECT l.at INTO v_since FROM public.kernel_stage_log l WHERE l.kernel_id = r.id ORDER BY l.at DESC, l.id DESC LIMIT 1;
            v_rows := v_rows || (v_st || jsonb_build_object(
                'kernel_id', r.id, 'batch_number', r.batch_number, 'grower_name', r.grower_name,
                'received_date', COALESCE(r.received_date, (r.created_at AT TIME ZONE 'Africa/Johannesburg')::date),
                'nis_kg', r.nis_kg, 'since', v_since,
                'invoice', (SELECT jsonb_build_object('requested_at', i.requested_at, 'note', i.note,
                                'invoiced_at', i.invoiced_at, 'invoice_ref', i.invoice_ref, 'legacy', i.legacy)
                            FROM public.kernel_invoice_requests i WHERE i.kernel_id = r.id AND i.cancelled_at IS NULL),
                'storage', COALESCE((
                    SELECT jsonb_agg(q.lbl ORDER BY q.ord, q.lbl)
                    FROM (SELECT DISTINCT 0 AS ord, 'Silo ' || a.silo_number AS lbl
                            FROM public.silo_allocations a WHERE a.kernel_id = r.id AND a.status = 'in_silo'
                          UNION
                          SELECT DISTINCT 1, COALESCE(sa.label, l.area_code)
                            FROM public.nis_bag_locations l
                            LEFT JOIN public.nis_storage_areas sa ON sa.code = l.area_code
                           WHERE l.kernel_id = r.id) q), '[]'::jsonb),
                'five_kg_sample', r.intake_data -> 'five_kg_sample',
                'estimated', COALESCE((
                    SELECT bool_or(COALESCE((e ->> 'estimated')::boolean, false))
                    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(r.intake_data #> '{delivery,bags}') = 'array'
                                                   THEN r.intake_data #> '{delivery,bags}' ELSE '[]'::jsonb END) e), false)));
        END IF;
    END LOOP;

    RETURN jsonb_build_object('success', true,
        'stages', (SELECT jsonb_agg(jsonb_build_object('no', i, 'name', v_names[i], 'hint', v_hints[i],
                                                       'count', v_cnt[i], 'kg', v_sum[i]) ORDER BY i)
                   FROM generate_series(1, 9) i),
        'batches', COALESCE((SELECT jsonb_agg(e ORDER BY (e ->> 'stage_no')::int, e ->> 'received_date', e ->> 'batch_number')
                             FROM jsonb_array_elements(v_rows) e), '[]'::jsonb));
END;
$$;

NOTIFY pgrst, 'reload schema';
