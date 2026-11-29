-- Shared truck load: one truck brings several grower deliveries, its cost is split by kg
-- (Mike's MacView loadGroup / transportOf, round 4 item C2, 29 Nov 2026).
--
-- HOW. Each delivery still carries its OWN rate_zar (intake_data.delivery.transport.rate_zar), so
-- every report that already adds up transport (_report_transport_trips, get_transport_performance,
-- cost per ton, the monthly report) keeps working unchanged and counts the truck exactly once:
-- the shares add up to the whole-truck rate. The split is recorded on each delivery as
-- transport.shared_load = { load_id, total_zar, total_kg, kg, deliveries: [{kernel_id, batch, kg}] }.
--
--   set_shared_load_rate(ids, total, route, reason)  whole-truck rate split by actual_wet_nis_kg;
--       the last delivery takes the rounding so the shares add up exactly. Each share is saved with
--       set_transport_rate, which also closes that delivery's My Day rate task. A route + sheet rate
--       check works as for one delivery (the sheet rate is per load, i.e. the whole truck).
--   clear_shared_load(load_id)  takes the deliveries off the load and clears their rates, so they
--       show as "no cost entered" until a rate is typed again.
--
-- Needs 20261127090000 (rate sheet).

CREATE OR REPLACE FUNCTION public.set_shared_load_rate(
    p_kernel_ids uuid[], p_total_zar numeric, p_route_id uuid DEFAULT NULL, p_override_reason text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_ids     uuid[];
    v_n       integer;
    v_total_kg numeric;
    v_load    uuid := gen_random_uuid();
    v_members jsonb;
    v_left    numeric;
    v_share   numeric;
    v_i       integer := 0;
    v_tr      jsonb;
    v_reason  text := public._blank_null(p_override_reason);
    v_first   public.kernel%ROWTYPE;
    ro        public.transport_routes%ROWTYPE;
    v_on      date;
    v_tid     uuid;
    v_sid     uuid;
    v_srate   numeric;
    v_sexp    boolean;
    v_other   text;
    r         record;
    v_res     jsonb;
BEGIN
    SELECT array_agg(DISTINCT x) INTO v_ids FROM unnest(p_kernel_ids) x WHERE x IS NOT NULL;
    v_n := COALESCE(array_length(v_ids, 1), 0);
    IF v_n < 2 THEN
        RETURN jsonb_build_object('success', false, 'error', 'Pick at least two deliveries that came on the same truck.');
    END IF;
    IF v_n > 12 THEN
        RETURN jsonb_build_object('success', false, 'error', 'A shared load can hold up to 12 deliveries.');
    END IF;
    IF p_total_zar IS NULL OR p_total_zar < 0 THEN
        RETURN jsonb_build_object('success', false, 'error', 'Enter the rate for the whole truck (0 or more).');
    END IF;
    IF (SELECT count(*) FROM public.kernel k
        WHERE k.id = ANY (v_ids) AND k.is_active AND (k.intake_data #> '{delivery,transport}') IS NOT NULL) <> v_n THEN
        RETURN jsonb_build_object('success', false, 'error', 'One of the deliveries was not found.');
    END IF;
    IF EXISTS (SELECT 1 FROM public.kernel k WHERE k.id = ANY (v_ids) AND COALESCE(k.actual_wet_nis_kg, 0) <= 0) THEN
        RETURN jsonb_build_object('success', false, 'error', 'Every delivery on the load needs its weighed kg before the cost can be split.');
    END IF;

    -- A delivery already on a different load must come off it first, or that load's split goes stale.
    SELECT string_agg(DISTINCT COALESCE(b.batch_id, k.id::text), ', ') INTO v_other
    FROM public.kernel k
    LEFT JOIN public.batches b ON b.id = k.batch_id
    WHERE k.id = ANY (v_ids)
      AND (k.intake_data #>> '{delivery,transport,shared_load,load_id}') IS NOT NULL
      AND EXISTS (SELECT 1 FROM jsonb_array_elements(k.intake_data #> '{delivery,transport,shared_load,deliveries}') m
                  WHERE NOT ((m ->> 'kernel_id')::uuid = ANY (v_ids)));
    IF v_other IS NOT NULL THEN
        RETURN jsonb_build_object('success', false, 'error',
            v_other || ' is already on a shared load with other deliveries. Take it off that load first (Find a batch > Delivery).');
    END IF;

    SELECT sum(k.actual_wet_nis_kg) INTO v_total_kg FROM public.kernel k WHERE k.id = ANY (v_ids);

    -- Rate sheet check on the whole truck, using the first delivery's transporter and date.
    IF p_route_id IS NOT NULL THEN
        SELECT * INTO ro FROM public.transport_routes WHERE id = p_route_id;
        IF NOT FOUND THEN
            RETURN jsonb_build_object('success', false, 'error', 'Route not found.');
        END IF;
        SELECT * INTO v_first FROM public.kernel WHERE id = p_kernel_ids[1];
        v_on := COALESCE(((v_first.intake_data #>> '{delivery,saved_at}')::timestamptz AT TIME ZONE 'Africa/Johannesburg')::date,
                         (v_first.created_at AT TIME ZONE 'Africa/Johannesburg')::date);
        v_tid := NULLIF(v_first.intake_data #>> '{delivery,transport,transporter_id}', '')::uuid;
        IF v_tid IS NOT NULL THEN
            SELECT x.rate_id, x.rate_zar, x.expired INTO v_sid, v_srate, v_sexp
            FROM public._transport_sheet_rate(v_tid, p_route_id, v_on) x;
        END IF;
        IF v_sid IS NOT NULL AND abs(round(p_total_zar, 2) - v_srate) > 0.5 AND v_reason IS NULL THEN
            RETURN jsonb_build_object('success', false, 'needs_reason', true, 'sheet_rate_zar', v_srate,
                'error', 'This is not the rate on the rate sheet (R ' || to_char(v_srate, 'FM999G999G990D00') || '). Say why it is different.');
        END IF;
    END IF;

    SELECT jsonb_agg(jsonb_build_object('kernel_id', k.id, 'batch', b.batch_id, 'kg', k.actual_wet_nis_kg) ORDER BY k.actual_wet_nis_kg DESC, k.id)
      INTO v_members
    FROM public.kernel k
    LEFT JOIN public.batches b ON b.id = k.batch_id
    WHERE k.id = ANY (v_ids);

    v_left := round(p_total_zar, 2);
    FOR r IN SELECT k.id, k.actual_wet_nis_kg AS kg, k.intake_data #> '{delivery,transport}' AS tr
             FROM public.kernel k WHERE k.id = ANY (v_ids)
             ORDER BY k.actual_wet_nis_kg DESC, k.id
    LOOP
        v_i := v_i + 1;
        v_share := CASE WHEN v_i = v_n THEN v_left ELSE round(p_total_zar * r.kg / v_total_kg, 2) END;
        v_left := v_left - v_share;

        v_tr := r.tr - 'route_id' - 'route_code' - 'sheet_rate_id' - 'sheet_rate_zar' - 'sheet_rate_expired' - 'rate_override_reason' - 'shared_load';
        IF p_route_id IS NOT NULL THEN
            v_tr := v_tr || jsonb_build_object('route_id', ro.id, 'route_code', ro.code);
            IF v_sid IS NOT NULL THEN
                v_tr := v_tr || jsonb_build_object('sheet_rate_id', v_sid, 'sheet_rate_zar', v_srate, 'sheet_rate_expired', v_sexp);
            END IF;
            IF v_reason IS NOT NULL AND (v_sid IS NULL OR abs(round(p_total_zar, 2) - v_srate) > 0.5) THEN
                v_tr := v_tr || jsonb_build_object('rate_override_reason', v_reason);
            END IF;
        END IF;
        v_tr := v_tr || jsonb_build_object('shared_load', jsonb_build_object(
            'load_id', v_load, 'total_zar', round(p_total_zar, 2), 'total_kg', v_total_kg, 'kg', r.kg,
            'share_zar', v_share, 'deliveries', v_members, 'set_at', now()));

        UPDATE public.kernel
        SET intake_data = jsonb_set(intake_data, '{delivery,transport}', v_tr, true), updated_at = now()
        WHERE id = r.id;

        v_res := public.set_transport_rate(r.id, v_share);
        IF v_res ->> 'success' = 'false' THEN
            RAISE EXCEPTION '%', v_res ->> 'error';
        END IF;
    END LOOP;

    RETURN jsonb_build_object('success', true, 'load_id', v_load, 'total_zar', round(p_total_zar, 2),
                              'total_kg', v_total_kg, 'deliveries', v_n);
END;
$$;

CREATE OR REPLACE FUNCTION public.clear_shared_load(p_load_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_n integer;
BEGIN
    UPDATE public.kernel k
    SET intake_data = jsonb_set(k.intake_data, '{delivery,transport}',
                                (k.intake_data #> '{delivery,transport}') - 'shared_load' - 'rate_zar' - 'rate_entered_at', true),
        updated_at = now()
    WHERE k.is_active
      AND (k.intake_data #>> '{delivery,transport,shared_load,load_id}') = p_load_id::text;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n = 0 THEN
        RETURN jsonb_build_object('success', false, 'error', 'Shared load not found.');
    END IF;
    RETURN jsonb_build_object('success', true, 'deliveries', v_n);
END;
$$;

GRANT EXECUTE ON FUNCTION public.set_shared_load_rate(uuid[], numeric, uuid, text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.clear_shared_load(uuid) TO anon, authenticated, service_role;

-- No role_permissions rows: set_transport_rate / set_transport_rate_from_route carry none either
-- (checked on dev 29 Nov 2026), so this follows the same layer as the single-delivery rate.

NOTIFY pgrst, 'reload schema';
