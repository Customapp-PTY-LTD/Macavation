-- Receiving table: the figures MacView showed per delivery that ours left blank, and Skin marks on
-- the 5 kg sample (Speedy, 11 Dec 2026).
--
-- 1. get_receiving_extras(kernel ids)  one call for the rows on screen, keyed by kernel id:
--      job          MacView's job number. The imported ledger (data_nis_intake.job_number) when the
--                   batch is there, otherwise read from the batch number: the group right after the
--                   two-digit year ("BN 55.26.83" is job 83, "Bn 55 26 13.4" job 13, the older
--                   "BN 44.2.25.09" job 9 and split "55.1.25.51.3" job 51); failing that, the last group.
--      pv, ffa, moisture  the delivery's own ziplock sample first (what the lab types in here), then
--                   the imported ledger. Before this, PV / FFA came only from get_kernel_intake_lab,
--                   which the screen asked for rows still at intake, so every older row showed a dash.
--      *_band       ok / warn / bad from sample_spec_thresholds (the same limits as the lab check),
--                   for the green / amber / red cells.
--      weight       act (every bag weighed, or a weighed total with no bag list), part (some bags
--                   weighed: weighed / bags) or est (declared or estimated only): MacView's tag.
--      truck_per_kg the delivery's transport rate / its kg (a shared truck's share is already on each
--                   delivery, so this is the whole truck / whole load). Only for roles with
--                   "See costs and prices"; otherwise null and prices_hidden is true.
--    Read-only, at most 1000 ids.
--
-- 2. save_kernel_intake_sample gets p_unsound_skin_marks_g, saved as five_kg_sample.unsound.skin_marks_g.
--    The old 23-argument version is dropped so PostgREST has one function to call. The body is the
--    live one (dev hash 89ba785f3c143ce9b0dee0025a2c4ec6) with that one key added.
--
-- Idempotent.

CREATE OR REPLACE FUNCTION public.get_receiving_extras(p_kernel_ids uuid[])
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_prices boolean := public.portal_actor_sees_prices();
    v_rows   jsonb;
BEGIN
    IF p_kernel_ids IS NULL OR COALESCE(array_length(p_kernel_ids, 1), 0) = 0 THEN
        RETURN jsonb_build_object('success', true, 'rows', '{}'::jsonb, 'prices_hidden', NOT v_prices);
    END IF;
    IF array_length(p_kernel_ids, 1) > 1000 THEN
        RETURN jsonb_build_object('success', false, 'error', 'Ask for at most 1000 deliveries at a time.');
    END IF;

    WITH k AS (
        SELECT k.id, b.batch_id AS batch, public._batch_norm(b.batch_id) AS bn,
               k.actual_wet_nis_kg, k.wet_nis_received_kg,
               COALESCE(k.actual_wet_nis_kg, k.wet_nis_received_kg) AS kg,
               COALESCE(k.intake_data -> 'ziplock_sample', '{}'::jsonb) AS z,
               CASE WHEN jsonb_typeof(k.intake_data #> '{delivery,bags}') = 'array'
                    THEN k.intake_data #> '{delivery,bags}' ELSE '[]'::jsonb END AS bags,
               k.intake_data #> '{delivery,transport}' AS tr
        FROM public.kernel k
        JOIN public.batches b ON b.id = k.batch_id
        WHERE k.id = ANY (p_kernel_ids)
        LIMIT 1000
    ), x AS (
        SELECT k.*,
               l.job_number AS l_job,
               COALESCE(l.pv, l.pv_system) AS l_pv,
               COALESCE(l.ffa_pct, l.ffa_pct_system) AS l_ffa,
               COALESCE(l.moisture_pct, l.moisture_pct_system) AS l_moist,
               public._safe_num(k.z ->> 'peroxide_result') AS z_pv,
               public._safe_num(k.z ->> 'ffa_result') AS z_ffa,
               public._safe_num(k.z ->> 'moisture_result') AS z_moist,
               (SELECT array_agg(m.g[1] ORDER BY m.n) FROM regexp_matches(COALESCE(k.batch, ''), '([0-9]+)', 'g') WITH ORDINALITY AS m(g, n)) AS grp,
               jsonb_array_length(k.bags) AS n_bags,
               (SELECT count(*) FROM jsonb_array_elements(k.bags) e
                WHERE jsonb_typeof(e) = 'object' AND COALESCE(e ->> 'estimated', 'true') = 'false') AS n_weighed,
               public._safe_num(k.tr ->> 'rate_zar') AS rate
        FROM k
        LEFT JOIN LATERAL (
            SELECT d.job_number, d.pv, d.pv_system, d.ffa_pct, d.ffa_pct_system, d.moisture_pct, d.moisture_pct_system
            FROM public.data_nis_intake d
            WHERE k.bn IS NOT NULL AND public._batch_norm(d.batch_number) = k.bn
            ORDER BY d.received_date DESC NULLS LAST
            LIMIT 1
        ) l ON true
    ), v AS (
        SELECT x.id,
               COALESCE(NULLIF(btrim(x.l_job), ''),
                        (COALESCE((SELECT x.grp[i + 1] FROM generate_subscripts(x.grp, 1) i
                                   WHERE i >= 2 AND i < array_length(x.grp, 1) AND x.grp[i] ~ '^[23][0-9]$'
                                   ORDER BY i LIMIT 1),
                                  x.grp[array_length(x.grp, 1)]))::bigint::text) AS job,
               COALESCE(x.z_pv, x.l_pv) AS pv,
               COALESCE(x.z_ffa, x.l_ffa) AS ffa,
               COALESCE(x.z_moist, x.l_moist) AS moist,
               CASE WHEN x.n_bags > 0 AND x.n_weighed >= x.n_bags THEN 'act'
                    WHEN x.n_bags > 0 AND x.n_weighed > 0 THEN 'part'
                    WHEN x.n_bags = 0 AND x.actual_wet_nis_kg IS NOT NULL THEN 'act'
                    WHEN x.kg IS NOT NULL THEN 'est' END AS weight,
               x.n_bags, x.n_weighed,
               CASE WHEN v_prices AND x.rate IS NOT NULL AND x.rate > 0 AND x.kg > 0
                    THEN round(x.rate / x.kg, 4) END AS truck_per_kg,
               CASE WHEN jsonb_typeof(x.tr -> 'shared_load') = 'object'
                    THEN jsonb_array_length(COALESCE(x.tr #> '{shared_load,deliveries}', '[]'::jsonb)) END AS shared_n
        FROM x
    )
    SELECT COALESCE(jsonb_object_agg(v.id::text, jsonb_strip_nulls(jsonb_build_object(
               'job', v.job,
               'pv', v.pv, 'pv_band', public._spec_band('pv', v.pv),
               'ffa', v.ffa, 'ffa_band', public._spec_band('ffa', v.ffa),
               'moisture', v.moist, 'moisture_band', public._spec_band('moisture', v.moist),
               'weight', v.weight, 'bags', NULLIF(v.n_bags, 0), 'weighed', CASE WHEN v.n_bags > 0 THEN v.n_weighed END,
               'truck_per_kg', v.truck_per_kg, 'shared_n', v.shared_n))), '{}'::jsonb)
    INTO v_rows
    FROM v;

    RETURN jsonb_build_object(
        'success', true,
        'rows', v_rows,
        'prices_hidden', NOT v_prices,
        'limits', (SELECT COALESCE(jsonb_object_agg(s.test_key, jsonb_build_object(
                       'direction', s.direction, 'green', s.green_limit, 'yellow', s.yellow_limit)), '{}'::jsonb)
                   FROM public.sample_spec_thresholds s WHERE s.test_key IN ('moisture', 'pv', 'ffa')));
END;
$$;

GRANT EXECUTE ON FUNCTION public.get_receiving_extras(uuid[]) TO anon, authenticated, service_role;


-- 2. Skin marks on the 5 kg sample's unsound kernel breakdown.
DROP FUNCTION IF EXISTS public.save_kernel_intake_sample(
    uuid, character varying, boolean, numeric, boolean, numeric, boolean, numeric, numeric,
    numeric, numeric, numeric, numeric, numeric,
    numeric, numeric, numeric, numeric, numeric, numeric, numeric, numeric, numeric);

CREATE OR REPLACE FUNCTION public.save_kernel_intake_sample(
    p_kernel_id                   uuid,
    p_sample_type                 character varying,
    p_moisture_required           boolean DEFAULT NULL,
    p_moisture_result             numeric DEFAULT NULL,
    p_peroxide_required           boolean DEFAULT NULL,
    p_peroxide_result             numeric DEFAULT NULL,
    p_ffa_required                boolean DEFAULT NULL,
    p_ffa_result                  numeric DEFAULT NULL,
    p_wet_nut_in_shell_kg         numeric DEFAULT NULL,
    p_crack_out_sound_kernel_g    numeric DEFAULT NULL,
    p_crack_out_unsound_kernel_g  numeric DEFAULT NULL,
    p_crack_out_shell_g           numeric DEFAULT NULL,
    p_float_floating_g            numeric DEFAULT NULL,
    p_float_sinking_g             numeric DEFAULT NULL,
    p_unsound_germination_g       numeric DEFAULT NULL,
    p_unsound_late_stinkbug_g     numeric DEFAULT NULL,
    p_unsound_early_stinkbug_g    numeric DEFAULT NULL,
    p_unsound_dark_centre_g       numeric DEFAULT NULL,
    p_unsound_mould_g             numeric DEFAULT NULL,
    p_unsound_rotten_g            numeric DEFAULT NULL,
    p_unsound_immature_split_g    numeric DEFAULT NULL,
    p_unsound_shrivelled_g        numeric DEFAULT NULL,
    p_unsound_nut_borer_g         numeric DEFAULT NULL,
    p_unsound_skin_marks_g        numeric DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_sample_jsonb jsonb;
    v_path         text[];
BEGIN
    IF p_sample_type = 'ziplock' THEN
        v_path         := ARRAY['ziplock_sample'];
        v_sample_jsonb := jsonb_build_object(
            'moisture_required',   p_moisture_required,
            'moisture_result',     p_moisture_result,
            'peroxide_required',   p_peroxide_required,
            'peroxide_result',     p_peroxide_result,
            'ffa_required',        p_ffa_required,
            'ffa_result',          p_ffa_result,
            'wet_nut_in_shell_kg', p_wet_nut_in_shell_kg,
            'completed_at',        NOW()
        );

    ELSIF p_sample_type = '5kg' THEN
        v_path         := ARRAY['five_kg_sample'];
        v_sample_jsonb := jsonb_build_object(
            'crack_out', jsonb_build_object(
                'sound_kernel_g',   p_crack_out_sound_kernel_g,
                'unsound_kernel_g', p_crack_out_unsound_kernel_g,
                'shell_g',          p_crack_out_shell_g
            ),
            'float_test', jsonb_build_object(
                'floating_g', p_float_floating_g,
                'sinking_g',  p_float_sinking_g
            ),
            'unsound', jsonb_build_object(
                'germination_g',    p_unsound_germination_g,
                'late_stinkbug_g',  p_unsound_late_stinkbug_g,
                'early_stinkbug_g', p_unsound_early_stinkbug_g,
                'dark_centre_g',    p_unsound_dark_centre_g,
                'mould_g',          p_unsound_mould_g,
                'rotten_g',         p_unsound_rotten_g,
                'immature_split_g', p_unsound_immature_split_g,
                'shrivelled_g',     p_unsound_shrivelled_g,
                'nut_borer_g',      p_unsound_nut_borer_g,
                'skin_marks_g',     p_unsound_skin_marks_g
            ),
            'completed_at', NOW()
        );

    ELSE
        RETURN jsonb_build_object('success', false, 'error', 'Unknown sample_type: ' || COALESCE(p_sample_type, 'null'));
    END IF;

    UPDATE public.kernel
    SET intake_data = jsonb_set(
                          COALESCE(intake_data, '{}'::jsonb),
                          v_path,
                          v_sample_jsonb,
                          true   -- create key if missing
                      ),
        updated_at  = NOW()
    WHERE id = p_kernel_id
      AND is_active = true;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'Kernel record not found or inactive');
    END IF;

    RETURN jsonb_build_object('success', true, 'kernel_id', p_kernel_id, 'sample_type', p_sample_type);

EXCEPTION
    WHEN OTHERS THEN
        RETURN jsonb_build_object('success', false, 'error', SQLERRM);
END;
$$;

GRANT EXECUTE ON FUNCTION public.save_kernel_intake_sample(
    uuid, character varying, boolean, numeric, boolean, numeric, boolean, numeric, numeric,
    numeric, numeric, numeric, numeric, numeric,
    numeric, numeric, numeric, numeric, numeric, numeric, numeric, numeric, numeric, numeric)
    TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
