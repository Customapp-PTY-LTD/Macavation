-- New delivery round 2 (Speedy, 11 Dec 2026).
--
-- 1. get_next_batch_number(supplier, year)  the suggested "Bn SS YY NN" now carries the NEXT JOB
--    NUMBER, as MacView does: one running count for the year across all suppliers, highest used + 1.
--    Before, it took the first unused 01-99, so a gap left by an old or oddly typed batch came back
--    (Speedy got "BN 24.26.03" when the next job was 91), and it could never go past 99.
--    A job counts as used when an active kernel batch carries it (any form: "Bn 55 26 83",
--    "BN 55.26.83", "Bn 55 26 13.4", "69.26.43", read as in get_receiving_extras: the group right
--    after the two-digit year) or the imported MacView ledger (data_nis_intake.job_number) has it
--    for that calendar year. Past 99 the job simply gets three digits ("Bn 24 26 100");
--    macBatchNo.format / toStored already accept that.
--
-- 2. Load reference (transport.load_ref on the delivery, saved by save_kernel_delivery as part of
--    p_transport, so that function is unchanged). One truck that collects from several growers
--    gets one load reference; every delivery on it carries the same text.
--      get_role_tasks(role, user)  transport rate tasks also return load_ref, so My Day can tick
--                                  the other deliveries on the same load and split the truck's
--                                  rate by kg (set_shared_load_rate, 20261129110000, unchanged).
--      get_recent_load_refs(days)  read-only: load references used on deliveries received in the
--                                  last N days (default 21, max 120), with the deliveries on each,
--                                  for the New delivery form's suggestions. No prices.
--
-- Checked before writing: live get_next_batch_number and get_role_tasks(text, uuid) are the same on
-- dev and prod (md5 of prosrc 1f94963d... and 2afe0e2c..., 11 Dec 2026); get_role_tasks below is
-- 20261105090000's text with one line added.

CREATE OR REPLACE FUNCTION public._batch_job_for_year(p_batch text, p_year2 int)
RETURNS int
LANGUAGE sql IMMUTABLE
SET search_path = public
AS $$
    -- The group right after the two-digit year (not the first group, which is the supplier number).
    SELECT (g.grp[i + 1])::int
    FROM (SELECT array_agg(m.g[1] ORDER BY m.n) AS grp
          FROM regexp_matches(COALESCE(p_batch, ''), '([0-9]+)', 'g') WITH ORDINALITY AS m(g, n)) g,
         generate_subscripts(g.grp, 1) i
    WHERE i >= 2 AND i < array_length(g.grp, 1)
      AND g.grp[i] = lpad(p_year2::text, 2, '0')
      AND length(g.grp[i + 1]) <= 4
    ORDER BY i
    LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.get_next_batch_number(
    p_supplier_id uuid DEFAULT NULL,
    p_year       int DEFAULT NULL
)
RETURNS varchar
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_supplier_no int;
    v_year4       int;
    v_year2       int;
    v_prefix      varchar;
    v_max         int;
    v_seq         int;
BEGIN
    v_year2 := COALESCE(p_year, EXTRACT(YEAR FROM CURRENT_DATE)::int) % 100;
    v_year4 := 2000 + v_year2;

    IF p_supplier_id IS NOT NULL THEN
        SELECT COALESCE(c.supplier_number, 0) INTO v_supplier_no
        FROM public.contacts c
        WHERE c.id = p_supplier_id;
    END IF;
    v_supplier_no := COALESCE(v_supplier_no, 0);

    v_prefix := 'Bn ' || lpad(v_supplier_no::text, 2, '0') || ' ' || lpad(v_year2::text, 2, '0') || ' ';

    SELECT GREATEST(
        (SELECT max(public._batch_job_for_year(b.batch_id, v_year2))
         FROM public.kernel k
         JOIN public.batches b ON b.id = k.batch_id
         WHERE k.is_active AND b.is_active AND b.batch_type = 'kernel'),
        (SELECT max(NULLIF(regexp_replace(d.job_number, '\D', '', 'g'), '')::numeric)::int
         FROM public.data_nis_intake d
         WHERE d.received_date >= make_date(v_year4, 1, 1)
           AND d.received_date <  make_date(v_year4 + 1, 1, 1)
           AND length(regexp_replace(COALESCE(d.job_number, ''), '\D', '', 'g')) BETWEEN 1 AND 4)
    ) INTO v_max;

    v_seq := COALESCE(v_max, 0) + 1;

    -- Never suggest a number that is already a batch (e.g. typed by hand ahead of the count).
    WHILE EXISTS (SELECT 1 FROM public.batches b
                  WHERE b.is_active AND b.batch_type = 'kernel'
                    AND b.batch_id = v_prefix || lpad(v_seq::text, 2, '0')) LOOP
        v_seq := v_seq + 1;
    END LOOP;

    RETURN v_prefix || lpad(v_seq::text, 2, '0');
END;
$$;

CREATE OR REPLACE FUNCTION public.get_role_tasks(p_role text, p_user_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
    WITH viewer AS (
        SELECT p_role = 'super_user'
            OR COALESCE((SELECT u.sees_all_tasks FROM public.users u
                         WHERE u.id = p_user_id AND u.is_active), false) AS sees_all
    )
    SELECT jsonb_build_object('success', true,
                              'sees_all', (SELECT sees_all FROM viewer),
                              'tasks', COALESCE(jsonb_agg(x ORDER BY x ->> 'created_at'), '[]'::jsonb))
    FROM (
        SELECT jsonb_build_object(
            'id', t.id,
            'role', CASE WHEN t.kind IS NULL THEN t.role
                         ELSE COALESCE(NULLIF(array_to_string(v.roles, ', '), ''), 'no role switched on') END,
            'kind', t.kind, 'title', t.title, 'description', t.description,
            'status', t.status, 'created_at', t.created_at, 'snoozed_until', t.snoozed_until,
            'is_snoozed', t.snoozed_until IS NOT NULL AND t.snoozed_until > now(),
            'action_url', t.action_url, 'action_label', t.action_label, 'context', t.context,
            'scheduled_time', t.scheduled_time,
            'subject_type', t.subject_type, 'subject_id', t.subject_id, 'dedupe_key', t.dedupe_key,
            'kernel_id', t.kernel_id,
            'batch_number', b.batch_id,
            'supplier', k.grower_name,
            'transporter', k.intake_data #>> '{delivery,transport,transporter_name}',
            'transport_type', k.intake_data #>> '{delivery,transport,transport_type_name}',
            'delivery_note', k.intake_data #>> '{delivery,transport,delivery_note_ref}',
            'load_ref', NULLIF(btrim(k.intake_data #>> '{delivery,transport,load_ref}'), ''),
            'rate_zar', k.intake_data #>> '{delivery,transport,rate_zar}',
            'pallets', CASE WHEN jsonb_typeof(k.intake_data #> '{delivery,bags}') = 'array'
                            THEN jsonb_array_length(k.intake_data #> '{delivery,bags}') END,
            'weighed_kg', k.actual_wet_nis_kg,
            'captured_at', COALESCE((k.intake_data #>> '{delivery,saved_at}')::timestamptz, k.created_at)
        ) AS x
        FROM public.workflow_tasks t
        CROSS JOIN LATERAL (SELECT CASE WHEN t.kind IS NULL THEN '{}'::text[]
                                        ELSE public._task_kind_roles(t.kind) END AS roles) v
        LEFT JOIN public.kernel k ON k.id = t.kernel_id
        LEFT JOIN public.batches b ON b.id = k.batch_id
        WHERE t.status NOT IN ('completed', 'dismissed')
          AND (t.kernel_id IS NULL OR k.is_active)
          AND (t.scheduled_date IS NULL OR t.scheduled_date <= public._sast_today())
          AND (
                (SELECT sees_all FROM viewer)
             OR ((t.snoozed_until IS NULL OR t.snoozed_until <= now())
                 AND CASE WHEN t.kind IS NULL THEN t.role = p_role ELSE p_role = ANY (v.roles) END)
          )
    ) s;
$function$;

CREATE OR REPLACE FUNCTION public.get_recent_load_refs(p_days int DEFAULT 21)
RETURNS jsonb
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
    WITH d AS (
        SELECT btrim(k.intake_data #>> '{delivery,transport,load_ref}') AS load_ref,
               b.batch_id AS batch, k.grower_name AS supplier, k.received_date,
               COALESCE(k.actual_wet_nis_kg, k.wet_nis_received_kg) AS kg,
               (k.intake_data #>> '{delivery,transport,rate_zar}') IS NOT NULL AS has_rate,
               k.intake_data #>> '{delivery,transport,transporter_name}' AS transporter
        FROM public.kernel k
        JOIN public.batches b ON b.id = k.batch_id
        WHERE k.is_active AND b.is_active
          AND NULLIF(btrim(k.intake_data #>> '{delivery,transport,load_ref}'), '') IS NOT NULL
          AND k.received_date >= public._sast_today() - LEAST(GREATEST(COALESCE(p_days, 21), 1), 120)
    ), g AS (
        SELECT upper(load_ref) AS key, min(load_ref) AS load_ref, max(received_date) AS last_date,
               jsonb_agg(jsonb_build_object('batch', batch, 'supplier', supplier, 'kg', kg,
                                            'received_date', received_date, 'has_rate', has_rate,
                                            'transporter', transporter)
                         ORDER BY received_date, batch) AS deliveries
        FROM d GROUP BY upper(load_ref)
    )
    SELECT jsonb_build_object('success', true,
           'loads', COALESCE((SELECT jsonb_agg(jsonb_build_object('load_ref', load_ref, 'last_date', last_date,
                                                                  'deliveries', deliveries)
                                               ORDER BY last_date DESC, load_ref)
                              FROM (SELECT * FROM g ORDER BY last_date DESC, load_ref LIMIT 60) x), '[]'::jsonb));
$$;

REVOKE EXECUTE ON FUNCTION public._batch_job_for_year(text, int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._batch_job_for_year(text, int) TO service_role;
GRANT EXECUTE ON FUNCTION public.get_next_batch_number(uuid, int) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_role_tasks(text, uuid) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_recent_load_refs(int) TO anon, authenticated, service_role;
