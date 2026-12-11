-- ============================================================================
-- New delivery, round 3 (Speedy, 11 Dec 2026)
--
-- 1. Load cost. The whole truck's cost is typed on New delivery. One delivery: it is that
--    delivery's transport rate. Several deliveries with the same load reference: the cost is split
--    between them by kg (set_shared_load_rate, unchanged), so a R 22,000 collection gives every
--    delivery its rand share and the same R/kg. A later delivery on the same load re-splits it.
--      set_delivery_load_cost(kernel, total)     needs "See costs and prices" (portal_actor_sees_prices)
--      get_recent_load_refs                      + load_cost_zar per load (only for those who see prices)
--
-- 2. Quality on receipt. PV and FFA typed at New delivery go into the delivery's ziplock sample
--    (peroxide_result / ffa_result, the same place the lab types them), or "Not tested yet" is noted.
--      set_kernel_receipt_quality(kernel, pv, ffa, not_tested)
--    No PV, no silo: allocate_bags_to_silo refuses a batch with no PV (its own sample, or MacView's
--    imported ledger data_nis_intake for the older jobs).
--      _batch_key(text)          '7.26.92' for both 'Bn 07 26 92' and 'BN 7.26.92'
--      _kernel_receipt_pv(id)    the PV the silo check uses
--      get_silo_allocation_batches  + pv, pv_missing, so the Silos screen can say so up front
--
-- 3. Transport invoice. Invoice reference and the invoice file on a delivery, usually added days
--    later. New delivery marks transport.invoice_due; until an invoice reference is in, a My Day
--    task "Attach transport invoice" waits for the roles with the switch
--    task-transport-invoice (on for Palladium Manager, as the transport rate task).
--      set_delivery_invoice(kernel, ref, documents, whole_load)
--
-- 4. Fix bags in one go (a batch booked onto the wrong job number).
--      remove_kernel_bags(kernel, bag_nos[], reason, note)   all or nothing
--      move_kernel_bags_to_batch(from, bag_nos[], to, note)   off one batch onto another, keeping
--                                                              weight, estimate flag and storage area
--      _kernel_bag_reason_label  + 'moved'
-- ============================================================================

-- ---------------------------------------------------------------- helpers ----

CREATE OR REPLACE FUNCTION public._batch_key(p text)
RETURNS text
LANGUAGE sql IMMUTABLE
AS $$
    SELECT NULLIF(string_agg(m.g[1]::bigint::text, '.' ORDER BY m.n), '')
    FROM regexp_matches(COALESCE(p, ''), '([0-9]+)', 'g') WITH ORDINALITY AS m(g, n);
$$;

CREATE OR REPLACE FUNCTION public._kernel_receipt_pv(p_kernel_id uuid)
RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
    SELECT COALESCE(
        public._safe_num(k.intake_data #>> '{ziplock_sample,peroxide_result}'),
        (SELECT COALESCE(d.pv, d.pv_system)
         FROM public.data_nis_intake d
         WHERE public._batch_key(d.batch_number) = public._batch_key(b.batch_id)
           AND COALESCE(d.pv, d.pv_system) IS NOT NULL
         ORDER BY d.received_date DESC NULLS LAST
         LIMIT 1))
    FROM public.kernel k
    JOIN public.batches b ON b.id = k.batch_id
    WHERE k.id = p_kernel_id;
$$;

REVOKE EXECUTE ON FUNCTION public._kernel_receipt_pv(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._kernel_receipt_pv(uuid) TO service_role;

-- ------------------------------------------------------- 1. load cost ----

CREATE OR REPLACE FUNCTION public.set_delivery_load_cost(p_kernel_id uuid, p_total_zar numeric, p_actor_user_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_ref   text;
    v_date  date;
    v_ids   uuid[];
    v_res   jsonb;
    v_kg    numeric;
BEGIN
    IF NOT public.portal_actor_sees_prices() THEN
        RETURN jsonb_build_object('success', false, 'error', 'Only people who can see costs can enter the load cost.');
    END IF;
    IF p_total_zar IS NULL OR p_total_zar < 0 OR p_total_zar > 10000000 THEN
        RETURN jsonb_build_object('success', false, 'error', 'Type the cost of the whole load in rand (0 or more).');
    END IF;

    SELECT NULLIF(btrim(k.intake_data #>> '{delivery,transport,load_ref}'), ''), k.received_date
      INTO v_ref, v_date
    FROM public.kernel k
    WHERE k.id = p_kernel_id AND k.is_active AND (k.intake_data #> '{delivery,transport}') IS NOT NULL;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'Delivery not found.');
    END IF;

    -- Same load = same load reference, received within 60 days of this one.
    IF v_ref IS NOT NULL THEN
        SELECT array_agg(k.id ORDER BY k.id) INTO v_ids
        FROM public.kernel k
        WHERE k.is_active AND (k.intake_data #> '{delivery,transport}') IS NOT NULL
          AND upper(btrim(k.intake_data #>> '{delivery,transport,load_ref}')) = upper(v_ref)
          AND (v_date IS NULL OR k.received_date IS NULL OR abs(k.received_date - v_date) <= 60);
    END IF;
    v_ids := COALESCE(v_ids, ARRAY[p_kernel_id]);

    IF cardinality(v_ids) > 1 THEN
        v_res := public.set_shared_load_rate(v_ids, p_total_zar, NULL, NULL);
    ELSE
        v_res := public.set_transport_rate(p_kernel_id, p_total_zar);
    END IF;
    IF NOT COALESCE((v_res ->> 'success')::boolean, false) THEN
        RETURN v_res;
    END IF;

    UPDATE public.kernel k
       SET intake_data = jsonb_set(k.intake_data, '{delivery,transport}',
               (k.intake_data #> '{delivery,transport}')
               || jsonb_build_object('load_cost_zar', round(p_total_zar, 2), 'load_cost_set_at', now()), true),
           updated_at = now()
     WHERE k.id = ANY (v_ids);

    SELECT sum(k.actual_wet_nis_kg) INTO v_kg FROM public.kernel k WHERE k.id = ANY (v_ids);

    RETURN jsonb_build_object('success', true, 'deliveries', cardinality(v_ids), 'total_zar', round(p_total_zar, 2),
        'total_kg', v_kg, 'per_kg', CASE WHEN v_kg > 0 THEN round(p_total_zar / v_kg, 4) END,
        'shares', (SELECT jsonb_agg(jsonb_build_object('batch', b.batch_id, 'kg', k.actual_wet_nis_kg,
                                                      'rate_zar', (k.intake_data #>> '{delivery,transport,rate_zar}')::numeric)
                                    ORDER BY b.batch_id)
                   FROM public.kernel k JOIN public.batches b ON b.id = k.batch_id WHERE k.id = ANY (v_ids)));
EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('success', false, 'error', SQLERRM);
END;
$$;

GRANT EXECUTE ON FUNCTION public.set_delivery_load_cost(uuid, numeric, uuid) TO anon, authenticated, service_role;

-- Recent loads, as before, plus the load's cost for those who may see it.
CREATE OR REPLACE FUNCTION public.get_recent_load_refs(p_days integer DEFAULT 21)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
    WITH d AS (
        SELECT btrim(k.intake_data #>> '{delivery,transport,load_ref}') AS load_ref,
               b.batch_id AS batch, k.grower_name AS supplier, k.received_date,
               COALESCE(k.actual_wet_nis_kg, k.wet_nis_received_kg) AS kg,
               (k.intake_data #>> '{delivery,transport,rate_zar}') IS NOT NULL AS has_rate,
               k.intake_data #>> '{delivery,transport,transporter_name}' AS transporter,
               public._safe_num(k.intake_data #>> '{delivery,transport,load_cost_zar}') AS load_cost,
               k.intake_data #>> '{delivery,transport,load_cost_set_at}' AS cost_at
        FROM public.kernel k
        JOIN public.batches b ON b.id = k.batch_id
        WHERE k.is_active AND b.is_active
          AND NULLIF(btrim(k.intake_data #>> '{delivery,transport,load_ref}'), '') IS NOT NULL
          AND k.received_date >= public._sast_today() - LEAST(GREATEST(COALESCE(p_days, 21), 1), 120)
    ), g AS (
        SELECT upper(load_ref) AS key, min(load_ref) AS load_ref, max(received_date) AS last_date,
               (array_agg(load_cost ORDER BY cost_at DESC NULLS LAST) FILTER (WHERE load_cost IS NOT NULL))[1] AS load_cost,
               jsonb_agg(jsonb_build_object('batch', batch, 'supplier', supplier, 'kg', kg,
                                            'received_date', received_date, 'has_rate', has_rate,
                                            'transporter', transporter)
                         ORDER BY received_date, batch) AS deliveries
        FROM d GROUP BY upper(load_ref)
    ), p AS (SELECT public.portal_actor_sees_prices() AS ok)
    SELECT jsonb_build_object('success', true,
           'loads', COALESCE((SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object('load_ref', load_ref, 'last_date', last_date,
                                                                  'load_cost_zar', CASE WHEN (SELECT ok FROM p) THEN load_cost END,
                                                                  'deliveries', deliveries))
                                               ORDER BY last_date DESC, load_ref)
                              FROM (SELECT * FROM g ORDER BY last_date DESC, load_ref LIMIT 60) x), '[]'::jsonb));
$$;

GRANT EXECUTE ON FUNCTION public.get_recent_load_refs(int) TO anon, authenticated, service_role;

-- ------------------------------------------------- 2. quality on receipt ----

CREATE OR REPLACE FUNCTION public.set_kernel_receipt_quality(p_kernel_id uuid, p_pv numeric, p_ffa numeric,
                                                             p_not_tested boolean DEFAULT false, p_actor_user_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_by   text;
    v_z    jsonb;
    v_rq   jsonb;
BEGIN
    IF NOT COALESCE(p_not_tested, false) THEN
        IF p_pv IS NULL THEN
            RETURN jsonb_build_object('success', false, 'error', 'Type the PV, or tick "Not tested yet".');
        END IF;
        IF p_pv < 0 OR p_pv > 100 OR (p_ffa IS NOT NULL AND (p_ffa < 0 OR p_ffa > 100)) THEN
            RETURN jsonb_build_object('success', false, 'error', 'PV and FFA must be between 0 and 100.');
        END IF;
    END IF;

    SELECT NULLIF(trim(COALESCE(u.first_name, '') || ' ' || COALESCE(u.last_name, '')), '')
      INTO v_by FROM public.users u WHERE u.id = p_actor_user_id;

    SELECT COALESCE(k.intake_data -> 'ziplock_sample', '{}'::jsonb) INTO v_z
    FROM public.kernel k WHERE k.id = p_kernel_id AND k.is_active
    FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'Delivery not found.');
    END IF;

    v_rq := jsonb_build_object('not_tested', COALESCE(p_not_tested, false), 'at', now(), 'by', p_actor_user_id, 'by_name', v_by);
    IF NOT COALESCE(p_not_tested, false) THEN
        v_rq := v_rq || jsonb_build_object('pv', p_pv, 'ffa', p_ffa);
        -- Into the ziplock sample (what the lab check and the Receiving PV / FFA columns read). The
        -- sample's other results and completed_at are left as they are.
        v_z := v_z || jsonb_build_object('peroxide_required', true, 'peroxide_result', p_pv, 'receipt_entered_at', now());
        IF p_ffa IS NOT NULL THEN
            v_z := v_z || jsonb_build_object('ffa_required', true, 'ffa_result', p_ffa);
        END IF;
    END IF;

    UPDATE public.kernel k
       SET intake_data = jsonb_set(
               CASE WHEN COALESCE(p_not_tested, false) THEN COALESCE(k.intake_data, '{}'::jsonb)
                    ELSE jsonb_set(COALESCE(k.intake_data, '{}'::jsonb), '{ziplock_sample}', v_z, true) END,
               '{receipt_quality}', v_rq, true),
           updated_at = now()
     WHERE k.id = p_kernel_id;

    RETURN jsonb_build_object('success', true, 'kernel_id', p_kernel_id, 'not_tested', COALESCE(p_not_tested, false),
                              'pv', p_pv, 'ffa', p_ffa);
EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('success', false, 'error', SQLERRM);
END;
$$;

GRANT EXECUTE ON FUNCTION public.set_kernel_receipt_quality(uuid, numeric, numeric, boolean, uuid) TO anon, authenticated, service_role;

-- No PV, no silo. Same function as 20261008 with the PV check added after the bag checks.
CREATE OR REPLACE FUNCTION public.allocate_bags_to_silo(p_kernel_id uuid, p_bag_nos integer[], p_silo_number integer, p_removed_pre_sizer_kg numeric)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $function$
DECLARE
    v_cap      numeric;
    v_add      numeric;
    v_found    integer;
    v_taken    integer;
    v_other    text;
    v_group    uuid := gen_random_uuid();
    v_left     numeric := p_removed_pre_sizer_kg;
    v_share    numeric;
    v_i        integer := 0;
    v_n        integer;
    r          record;
BEGIN
    IF p_bag_nos IS NULL OR cardinality(p_bag_nos) = 0 THEN
        RETURN jsonb_build_object('success', false, 'error', 'Tick at least one bag.');
    END IF;
    IF p_removed_pre_sizer_kg IS NULL OR p_removed_pre_sizer_kg < 0 THEN
        RETURN jsonb_build_object('success', false, 'error', 'Enter the kg removed at the pre-sizer. Use 0 if none.');
    END IF;

    SELECT capacity_kg INTO v_cap FROM public.silos WHERE silo_number = p_silo_number AND is_active FOR UPDATE;
    IF v_cap IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'Silo not found');
    END IF;

    SELECT count(*), COALESCE(sum((bag ->> 'weight_kg')::numeric), 0)
    INTO v_found, v_add
    FROM public.kernel k, jsonb_array_elements(k.intake_data #> '{delivery,bags}') bag
    WHERE k.id = p_kernel_id AND k.is_active AND (bag ->> 'no')::int = ANY (p_bag_nos);

    IF v_found <> cardinality(p_bag_nos) THEN
        RETURN jsonb_build_object('success', false, 'error', 'One or more bags were not found on this delivery.');
    END IF;

    -- Speedy, 11 Dec 2026: a batch cannot go into a silo before its PV test.
    IF public._kernel_receipt_pv(p_kernel_id) IS NULL THEN
        SELECT b.batch_id INTO v_other FROM public.kernel k JOIN public.batches b ON b.id = k.batch_id WHERE k.id = p_kernel_id;
        RETURN jsonb_build_object('success', false, 'pv_missing', true, 'error',
            format('PV not tested yet on batch %s. Enter its PV (Find a batch > Samples) before it goes into a silo.', COALESCE(v_other, '')));
    END IF;

    IF p_removed_pre_sizer_kg > v_add THEN
        RETURN jsonb_build_object('success', false, 'error',
            format('The pre-sizer removed (%s kg) cannot be more than the selected bags weigh (%s kg).',
                   to_char(p_removed_pre_sizer_kg, 'FM999,999,990.00'), to_char(v_add, 'FM999,999,990.00')));
    END IF;

    SELECT count(*) INTO v_taken FROM public.silo_allocations
    WHERE kernel_id = p_kernel_id AND bag_no = ANY (p_bag_nos) AND status <> 'removed';
    IF v_taken > 0 THEN
        RETURN jsonb_build_object('success', false, 'error', 'One or more of those bags is already in a silo.');
    END IF;

    -- A silo holds one batch at a time.
    SELECT b.batch_id INTO v_other
    FROM public.silo_allocations a
    JOIN public.kernel k ON k.id = a.kernel_id
    JOIN public.batches b ON b.id = k.batch_id
    WHERE a.silo_number = p_silo_number AND a.status = 'in_silo' AND a.kernel_id <> p_kernel_id
    LIMIT 1;
    IF v_other IS NOT NULL THEN
        RETURN jsonb_build_object('success', false, 'error',
            format('Silo %s holds batch %s. A silo can only hold one batch at a time.', p_silo_number, v_other));
    END IF;

    -- No capacity refusal: a silo may go over 100% (see header).

    -- Spread the pre-sizer kg over the bags in proportion to weight (2 dp; the last bag takes the remainder).
    v_n := cardinality(p_bag_nos);
    FOR r IN
        SELECT (bag ->> 'no')::int AS no, (bag ->> 'weight_kg')::numeric AS w
        FROM public.kernel k, jsonb_array_elements(k.intake_data #> '{delivery,bags}') bag
        WHERE k.id = p_kernel_id AND (bag ->> 'no')::int = ANY (p_bag_nos)
        ORDER BY (bag ->> 'no')::int
    LOOP
        v_i := v_i + 1;
        IF v_i = v_n THEN
            v_share := v_left;
        ELSIF v_add > 0 THEN
            v_share := LEAST(round(p_removed_pre_sizer_kg * r.w / v_add, 2), r.w, v_left);
        ELSE
            v_share := 0;
        END IF;
        v_left := v_left - v_share;
        INSERT INTO public.silo_allocations (kernel_id, bag_no, silo_number, weight_kg, remaining_kg, presizer_kg, allocation_group)
        VALUES (p_kernel_id, r.no, p_silo_number, r.w, r.w - v_share, v_share, v_group);
    END LOOP;

    PERFORM public._silo_sync_presizer(p_kernel_id);

    RETURN jsonb_build_object('success', true, 'allocated', cardinality(p_bag_nos), 'kg', v_add,
        'removed_kg', p_removed_pre_sizer_kg, 'into_silo_kg', v_add - p_removed_pre_sizer_kg);
EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('success', false, 'error', SQLERRM);
END;
$function$;

-- Silos screen: + pv / pv_missing per batch.
CREATE OR REPLACE FUNCTION public.get_silo_allocation_batches()
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $function$
    SELECT jsonb_build_object('success', true, 'batches', COALESCE(jsonb_agg(t.x ORDER BY t.x ->> 'received_date' DESC, t.x ->> 'batch_number'), '[]'::jsonb))
    FROM (
        SELECT jsonb_build_object(
            'kernel_id',      k.id,
            'batch_number',   b.batch_id,
            'grower_name',    k.grower_name,
            'received_date',  k.received_date,
            'waiting_count',  z.waiting,
            'in_silo_count',  z.in_silo,
            'pv',             pv.v,
            'pv_missing',     pv.v IS NULL,
            'bags',           z.bags
        ) AS x
        FROM public.kernel k
        JOIN public.batches b ON b.id = k.batch_id
        CROSS JOIN LATERAL (
            SELECT COALESCE(jsonb_agg(jsonb_build_object(
                       'no',          (bag ->> 'no')::int,
                       'description', bag ->> 'description',
                       'weight_kg',   (bag ->> 'weight_kg')::numeric,
                       'estimated',   COALESCE((bag ->> 'estimated')::boolean, false),
                       'silo_number', a.silo_number,
                       'status',      a.status) ORDER BY (bag ->> 'no')::int), '[]'::jsonb) AS bags,
                   count(*) FILTER (WHERE a.id IS NULL)          AS waiting,
                   count(*) FILTER (WHERE a.status = 'in_silo')  AS in_silo
            FROM jsonb_array_elements(CASE WHEN jsonb_typeof(k.intake_data #> '{delivery,bags}') = 'array'
                                           THEN k.intake_data #> '{delivery,bags}' ELSE '[]'::jsonb END) bag
            LEFT JOIN public.silo_allocations a
                   ON a.kernel_id = k.id AND a.bag_no = (bag ->> 'no')::int AND a.status <> 'removed'
        ) z
        CROSS JOIN LATERAL (SELECT public._kernel_receipt_pv(k.id) AS v) pv
        WHERE k.is_active
          AND k.status = 'production'
          AND jsonb_typeof(k.intake_data #> '{delivery,bags}') = 'array'
          AND jsonb_array_length(k.intake_data #> '{delivery,bags}') > 0
          AND (z.waiting > 0 OR z.in_silo > 0)
    ) t;
$function$;

-- --------------------------------------------------- 3. transport invoice ----

INSERT INTO public.features (key, name, description, is_active)
VALUES ('task-transport-invoice', 'Tasks: attach transport invoices',
        'Gets an "Attach transport invoice" task in My Day for each new delivery until its transporter''s invoice is attached.', true)
ON CONFLICT (key) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description, is_active = true;

INSERT INTO public.role_features (role_id, feature_id, value)
SELECT r.id, f.id, 'true'
FROM public.roles r CROSS JOIN public.features f
WHERE r.role_name = 'Palladium Manager' AND f.key = 'task-transport-invoice'
ON CONFLICT (role_id, feature_id) DO UPDATE SET value = 'true';

CREATE OR REPLACE FUNCTION public._ensure_transport_invoice_task(p_kernel_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_batch text;
BEGIN
    SELECT b.batch_id INTO v_batch
    FROM public.kernel k JOIN public.batches b ON b.id = k.batch_id
    WHERE k.id = p_kernel_id;

    INSERT INTO public.workflow_tasks (role, kind, kernel_id, title, description, status)
    SELECT 'task-transport-invoice', 'transport_invoice', p_kernel_id,
           'Attach transport invoice · ' || COALESCE(v_batch, 'delivery'),
           'When the transporter''s invoice comes in, add its reference and the invoice file.',
           'pending'
    WHERE NOT EXISTS (
        SELECT 1 FROM public.workflow_tasks
        WHERE kind = 'transport_invoice' AND kernel_id = p_kernel_id AND status NOT IN ('completed', 'dismissed'));
END;
$$;

REVOKE EXECUTE ON FUNCTION public._ensure_transport_invoice_task(uuid) FROM PUBLIC, anon, authenticated;

-- The transport rate trigger also keeps the invoice task: open while a new delivery (invoice_due,
-- set by New delivery) has no invoice reference and we pay the transport; closed otherwise.
CREATE OR REPLACE FUNCTION public._kernel_transport_rate_task()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $function$
BEGIN
    IF NEW.is_active AND (NEW.intake_data #> '{delivery,transport}') IS NOT NULL THEN
        IF (NEW.intake_data #>> '{delivery,transport,rate_zar}') IS NULL
           AND COALESCE(NEW.intake_data #>> '{delivery,transport,paid_by}', '') <> 'supplier' THEN
            PERFORM public._ensure_transport_rate_task(NEW.id);
        ELSE
            PERFORM public._complete_transport_rate_task(NEW.id);
        END IF;

        IF COALESCE(NEW.intake_data #>> '{delivery,transport,invoice_due}', '') = 'true'
           AND NULLIF(btrim(COALESCE(NEW.intake_data #>> '{delivery,transport,invoice_ref}', '')), '') IS NULL
           AND COALESCE(NEW.intake_data #>> '{delivery,transport,paid_by}', '') <> 'supplier' THEN
            PERFORM public._ensure_transport_invoice_task(NEW.id);
        ELSE
            UPDATE public.workflow_tasks
               SET status = 'completed', completed_at = now(), updated_at = now()
             WHERE kind = 'transport_invoice' AND kernel_id = NEW.id AND status NOT IN ('completed', 'dismissed');
        END IF;
    END IF;
    RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.set_delivery_invoice(p_kernel_id uuid, p_invoice_ref text, p_documents jsonb DEFAULT '[]'::jsonb,
                                                       p_whole_load boolean DEFAULT true, p_actor_user_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_ref   text := NULLIF(left(btrim(regexp_replace(COALESCE(p_invoice_ref, ''), '\s+', ' ', 'g')), 80), '');
    v_docs  jsonb := COALESCE(p_documents, '[]'::jsonb);
    v_load  text;
    v_date  date;
    v_ids   uuid[];
    v_by    text;
BEGIN
    IF v_ref IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'Type the invoice reference (the number on the transporter''s invoice).');
    END IF;
    IF jsonb_typeof(v_docs) <> 'array' OR EXISTS (
        SELECT 1 FROM jsonb_array_elements(v_docs) d
        WHERE jsonb_typeof(d) <> 'object' OR NULLIF(btrim(COALESCE(d ->> 'file_id', '')), '') IS NULL) THEN
        RETURN jsonb_build_object('success', false, 'error', 'The invoice file did not upload properly. Attach it again.');
    END IF;

    SELECT NULLIF(btrim(k.intake_data #>> '{delivery,transport,load_ref}'), ''), k.received_date INTO v_load, v_date
    FROM public.kernel k
    WHERE k.id = p_kernel_id AND k.is_active AND (k.intake_data #> '{delivery,transport}') IS NOT NULL;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'Delivery not found.');
    END IF;

    IF COALESCE(p_whole_load, true) AND v_load IS NOT NULL THEN
        SELECT array_agg(k.id) INTO v_ids
        FROM public.kernel k
        WHERE k.is_active AND (k.intake_data #> '{delivery,transport}') IS NOT NULL
          AND upper(btrim(k.intake_data #>> '{delivery,transport,load_ref}')) = upper(v_load)
          AND (v_date IS NULL OR k.received_date IS NULL OR abs(k.received_date - v_date) <= 60);
    END IF;
    v_ids := COALESCE(v_ids, ARRAY[p_kernel_id]);

    SELECT NULLIF(trim(COALESCE(u.first_name, '') || ' ' || COALESCE(u.last_name, '')), '')
      INTO v_by FROM public.users u WHERE u.id = p_actor_user_id;

    UPDATE public.kernel k
       SET intake_data = jsonb_set(k.intake_data, '{delivery,transport}',
               (k.intake_data #> '{delivery,transport}')
               || jsonb_build_object(
                      'invoice_ref', v_ref,
                      'invoice_documents',
                      (SELECT COALESCE(jsonb_agg(d ORDER BY o), '[]'::jsonb) FROM (
                           SELECT DISTINCT ON (d ->> 'file_id') d, o
                           FROM jsonb_array_elements(
                                    CASE WHEN jsonb_typeof(k.intake_data #> '{delivery,transport,invoice_documents}') = 'array'
                                         THEN k.intake_data #> '{delivery,transport,invoice_documents}' ELSE '[]'::jsonb END
                                    || v_docs) WITH ORDINALITY AS t(d, o)
                           ORDER BY d ->> 'file_id', o) x),
                      'invoice_set_at', now(), 'invoice_set_by', p_actor_user_id, 'invoice_set_by_name', v_by), true),
           updated_at = now()
     WHERE k.id = ANY (v_ids);

    RETURN jsonb_build_object('success', true, 'invoice_ref', v_ref, 'deliveries', cardinality(v_ids),
        'batches', (SELECT jsonb_agg(b.batch_id ORDER BY b.batch_id) FROM public.kernel k JOIN public.batches b ON b.id = k.batch_id WHERE k.id = ANY (v_ids)));
EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('success', false, 'error', SQLERRM);
END;
$$;

GRANT EXECUTE ON FUNCTION public.set_delivery_invoice(uuid, text, jsonb, boolean, uuid) TO anon, authenticated, service_role;

-- -------------------------------------------------------------- 4. bags ----

CREATE OR REPLACE FUNCTION public._kernel_bag_reason_label(p_reason text)
RETURNS text
LANGUAGE sql IMMUTABLE
AS $function$
    SELECT CASE p_reason
        WHEN 'spilled'  THEN 'Spilled'
        WHEN 'wet'      THEN 'Wet'
        WHEN 'damaged'  THEN 'Damaged'
        WHEN 'mistake'  THEN 'Booked by mistake'
        WHEN 'found'    THEN 'Found extra'
        WHEN 'missed'   THEN 'Missed at book-in'
        WHEN 'moved'    THEN 'Moved to another batch'
        WHEN 'other'    THEN 'Other'
    END;
$function$;

-- Several bags off one batch with one reason. All or nothing: one refusal undoes the rest.
CREATE OR REPLACE FUNCTION public.remove_kernel_bags(p_kernel_id uuid, p_bag_nos integer[], p_reason text,
                                                     p_note text DEFAULT NULL, p_actor_user_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_nos  integer[];
    v_no   integer;
    v_res  jsonb;
    v_kg   numeric := 0;
BEGIN
    SELECT array_agg(DISTINCT x ORDER BY x) INTO v_nos FROM unnest(p_bag_nos) x WHERE x IS NOT NULL;
    IF v_nos IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'Tick the bags to remove.');
    END IF;
    IF cardinality(v_nos) > 500 THEN
        RETURN jsonb_build_object('success', false, 'error', 'Remove up to 500 bags at a time.');
    END IF;
    IF lower(trim(COALESCE(p_reason, ''))) = 'moved' THEN
        RETURN jsonb_build_object('success', false, 'error', 'Use Move to another batch for that.');
    END IF;

    FOREACH v_no IN ARRAY v_nos LOOP
        v_res := public.remove_kernel_bag(p_kernel_id, v_no, p_reason, p_note, p_actor_user_id);
        IF NOT COALESCE((v_res ->> 'success')::boolean, false) THEN
            RAISE EXCEPTION '%', COALESCE(v_res ->> 'error', 'Could not remove bag ' || v_no || '.');
        END IF;
        v_kg := v_kg + COALESCE((v_res ->> 'removed_kg')::numeric, 0);
    END LOOP;

    RETURN jsonb_build_object('success', true, 'kernel_id', p_kernel_id, 'removed', cardinality(v_nos),
                              'removed_kg', v_kg, 'weighed_total_kg', v_res -> 'weighed_total_kg',
                              'bag_count', v_res -> 'bag_count');
EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('success', false, 'error', SQLERRM);
END;
$$;

GRANT EXECUTE ON FUNCTION public.remove_kernel_bags(uuid, integer[], text, text, uuid) TO anon, authenticated, service_role;

-- Bags booked onto the wrong batch: off one, onto the other, each with a bag change saying where it
-- went / came from. Weight, description, the estimate flag and the storage area go with the bag; it
-- gets the next bag number on the batch it joins.
CREATE OR REPLACE FUNCTION public.move_kernel_bags_to_batch(p_from_kernel_id uuid, p_bag_nos integer[], p_to_kernel_id uuid,
                                                            p_note text DEFAULT NULL, p_actor_user_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_nos      integer[];
    v_no       integer;
    v_note     text := NULLIF(left(trim(COALESCE(p_note, '')), 300), '');
    v_from     record;
    v_to       record;
    v_bag      jsonb;
    v_area     text;
    v_res      jsonb;
    v_new_no   integer;
    v_by       text;
    v_map      jsonb := '[]'::jsonb;
    v_kg       numeric := 0;
BEGIN
    SELECT array_agg(DISTINCT x ORDER BY x) INTO v_nos FROM unnest(p_bag_nos) x WHERE x IS NOT NULL;
    IF v_nos IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'Tick the bags to move.');
    END IF;
    IF p_to_kernel_id IS NULL OR p_to_kernel_id = p_from_kernel_id THEN
        RETURN jsonb_build_object('success', false, 'error', 'Choose the batch the bags belong on.');
    END IF;

    SELECT k.id, k.status, b.batch_id AS batch INTO v_from
    FROM public.kernel k JOIN public.batches b ON b.id = k.batch_id
    WHERE k.id = p_from_kernel_id AND k.is_active IS NOT FALSE;
    SELECT k.id, k.status, b.batch_id AS batch, k.intake_data INTO v_to
    FROM public.kernel k JOIN public.batches b ON b.id = k.batch_id
    WHERE k.id = p_to_kernel_id AND k.is_active IS NOT FALSE
    FOR UPDATE OF k;
    IF v_from.id IS NULL OR v_to.id IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'That batch was not found.');
    END IF;
    IF v_to.status NOT IN ('intake', 'receiving', 'production') THEN
        RETURN jsonb_build_object('success', false, 'error', v_to.batch || ' is past production, so bags cannot be added to it.');
    END IF;
    IF jsonb_typeof(v_to.intake_data -> 'delivery') IS DISTINCT FROM 'object' THEN
        RETURN jsonb_build_object('success', false, 'error', v_to.batch || ' has no delivery to add bags to.');
    END IF;

    SELECT NULLIF(trim(COALESCE(u.first_name, '') || ' ' || COALESCE(u.last_name, '')), '')
      INTO v_by FROM public.users u WHERE u.id = p_actor_user_id;

    FOREACH v_no IN ARRAY v_nos LOOP
        SELECT b INTO v_bag
        FROM public.kernel k, jsonb_array_elements(k.intake_data #> '{delivery,bags}') b
        WHERE k.id = p_from_kernel_id AND (b ->> 'no') = v_no::text LIMIT 1;
        IF v_bag IS NULL THEN
            RAISE EXCEPTION 'Bag % is not on % any more. Refresh the page.', v_no, v_from.batch;
        END IF;
        SELECT l.area_code INTO v_area FROM public.nis_bag_locations l WHERE l.kernel_id = p_from_kernel_id AND l.bag_no = v_no;

        -- Off the first batch (refuses a bag in a silo, cracked, or the batch's last bag).
        v_res := public.remove_kernel_bag(p_from_kernel_id, v_no, 'moved',
                    'To ' || v_to.batch || COALESCE(' · ' || v_note, ''), p_actor_user_id);
        IF NOT COALESCE((v_res ->> 'success')::boolean, false) THEN
            RAISE EXCEPTION '%', COALESCE(v_res ->> 'error', 'Could not move bag ' || v_no || '.');
        END IF;

        -- Onto the other, with the next bag number there.
        SELECT GREATEST(COALESCE((k.intake_data #>> '{delivery,next_bag_no}')::int, 1),
                        COALESCE((SELECT max((b ->> 'no')::int) FROM jsonb_array_elements(
                                      CASE WHEN jsonb_typeof(k.intake_data #> '{delivery,bags}') = 'array'
                                           THEN k.intake_data #> '{delivery,bags}' ELSE '[]'::jsonb END) b
                                  WHERE (b ->> 'no') ~ '^[0-9]{1,6}$'), 0) + 1)
          INTO v_new_no
        FROM public.kernel k WHERE k.id = p_to_kernel_id;

        UPDATE public.kernel k
           SET intake_data = jsonb_set(jsonb_set(jsonb_set(k.intake_data,
                   '{delivery,bags}',
                   (CASE WHEN jsonb_typeof(k.intake_data #> '{delivery,bags}') = 'array'
                         THEN k.intake_data #> '{delivery,bags}' ELSE '[]'::jsonb END)
                   || jsonb_build_array((v_bag - 'no') || jsonb_build_object(
                          'no', v_new_no, 'added_reason', 'moved', 'added_on', now(),
                          'moved_from', jsonb_build_object('batch', v_from.batch, 'kernel_id', p_from_kernel_id, 'no', v_no))), true),
                   '{delivery,next_bag_no}', to_jsonb(v_new_no + 1), true),
                   '{bag_changes}',
                   (CASE WHEN jsonb_typeof(k.intake_data -> 'bag_changes') = 'array'
                         THEN k.intake_data -> 'bag_changes' ELSE '[]'::jsonb END)
                   || jsonb_build_array(jsonb_build_object(
                          'action', 'added', 'no', v_new_no, 'weight_kg', v_bag -> 'weight_kg',
                          'description', v_bag -> 'description', 'reason', 'moved',
                          'reason_label', 'Moved from another batch',
                          'note', 'From ' || v_from.batch || ' bag ' || v_no || COALESCE(' · ' || v_note, ''),
                          'at', now(), 'by', p_actor_user_id, 'by_name', v_by)),
                   true),
               updated_at = now()
         WHERE k.id = p_to_kernel_id;

        IF v_area IS NOT NULL THEN
            v_res := public._nis_move_bags(p_to_kernel_id, ARRAY[v_new_no], v_area, p_actor_user_id,
                                           left('Moved from ' || v_from.batch || ' bag ' || v_no, 300), NULL);
            IF NOT COALESCE((v_res ->> 'success')::boolean, false) THEN
                RAISE EXCEPTION '%', COALESCE(v_res ->> 'error', 'Could not place bag ' || v_new_no || '.');
            END IF;
        END IF;

        v_kg := v_kg + COALESCE(NULLIF(v_bag ->> 'weight_kg', '')::numeric, 0);
        v_map := v_map || jsonb_build_array(jsonb_build_object('from_no', v_no, 'to_no', v_new_no));
    END LOOP;

    UPDATE public.kernel k
       SET actual_wet_nis_kg = (SELECT COALESCE(sum(NULLIF(b ->> 'weight_kg', '')::numeric), 0)
                                FROM jsonb_array_elements(k.intake_data #> '{delivery,bags}') b)
     WHERE k.id = p_to_kernel_id;

    RETURN jsonb_build_object('success', true, 'moved', cardinality(v_nos), 'moved_kg', v_kg,
                              'from_batch', v_from.batch, 'to_batch', v_to.batch, 'bags', v_map,
                              'from_total_kg', (SELECT actual_wet_nis_kg FROM public.kernel WHERE id = p_from_kernel_id),
                              'to_total_kg', (SELECT actual_wet_nis_kg FROM public.kernel WHERE id = p_to_kernel_id));
EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('success', false, 'error', SQLERRM);
END;
$$;

GRANT EXECUTE ON FUNCTION public.move_kernel_bags_to_batch(uuid, integer[], uuid, text, uuid) TO anon, authenticated, service_role;

-- For the Fix bags pop-up: the batch's bags (where each is, and whether it is locked in a silo or
-- cracked) and the batches its bags could move to (still at intake, receiving or production, with a
-- delivery, received within 120 days of this one).
CREATE OR REPLACE FUNCTION public.get_kernel_bags_for_fix(p_kernel_id uuid)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
    WITH k AS (
        SELECT k.id, k.status, k.grower_name, k.received_date, k.actual_wet_nis_kg, b.batch_id AS batch,
               CASE WHEN jsonb_typeof(k.intake_data #> '{delivery,bags}') = 'array'
                    THEN k.intake_data #> '{delivery,bags}' ELSE '[]'::jsonb END AS bags
        FROM public.kernel k JOIN public.batches b ON b.id = k.batch_id
        WHERE k.id = p_kernel_id AND k.is_active
    )
    SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM k) THEN jsonb_build_object('success', false, 'error', 'That batch was not found.')
    ELSE jsonb_build_object('success', true,
        'kernel_id', (SELECT id FROM k), 'batch', (SELECT batch FROM k), 'status', (SELECT status FROM k),
        'supplier', (SELECT grower_name FROM k), 'weighed_kg', (SELECT actual_wet_nis_kg FROM k),
        'bags', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                     'no', (bag ->> 'no')::int, 'description', bag ->> 'description',
                     'weight_kg', NULLIF(bag ->> 'weight_kg', '')::numeric,
                     'estimated', COALESCE((bag ->> 'estimated')::boolean, false),
                     'area_code', l.area_code, 'area_label', a.label,
                     'silo_status', sa.status, 'silo_number', sa.silo_number)
                     ORDER BY (bag ->> 'no')::int), '[]'::jsonb)
                 FROM k CROSS JOIN LATERAL jsonb_array_elements(k.bags) bag
                 LEFT JOIN public.nis_bag_locations l ON l.kernel_id = k.id AND l.bag_no = (bag ->> 'no')::int
                 LEFT JOIN public.nis_storage_areas a ON a.code = l.area_code
                 LEFT JOIN LATERAL (SELECT s.status, s.silo_number FROM public.silo_allocations s
                                    WHERE s.kernel_id = k.id AND s.bag_no = (bag ->> 'no')::int AND s.status <> 'removed'
                                    LIMIT 1) sa ON true
                 WHERE (bag ->> 'no') ~ '^[0-9]{1,6}$'),
        'targets', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                        'kernel_id', t.id, 'batch', tb.batch_id, 'supplier', t.grower_name,
                        'received_date', t.received_date, 'status', t.status,
                        'bags', jsonb_array_length(COALESCE(t.intake_data #> '{delivery,bags}', '[]'::jsonb)))
                        ORDER BY t.received_date DESC NULLS LAST, tb.batch_id DESC), '[]'::jsonb)
                    FROM k CROSS JOIN public.kernel t JOIN public.batches tb ON tb.id = t.batch_id
                    WHERE t.is_active AND t.id <> k.id
                      AND t.status IN ('intake', 'receiving', 'production')
                      AND jsonb_typeof(t.intake_data -> 'delivery') = 'object'
                      AND jsonb_typeof(t.intake_data #> '{delivery,bags}') = 'array'
                      AND (k.received_date IS NULL OR t.received_date IS NULL OR abs(t.received_date - k.received_date) <= 120)))
    END;
$$;

GRANT EXECUTE ON FUNCTION public.get_kernel_bags_for_fix(uuid) TO anon, authenticated, service_role;
