-- Silo "ideal" level and weeks of NIS cover (Mike's MacView round 4, item C4, 29 Nov 2026).
--
-- 1. silos.ideal_kg: the level a drying silo should be filled to before it is ready to crack
--    (MacView DRY().ideal / locLvl). Blank = no ideal, so no "ready" status for that silo.
--    get_silo_overview and get_kernel_pipeline_config now return it; set_silo_ideal saves it
--    (same callers as upsert_silo_capacity: Kernel Pipeline Settings > Silo capacity).
-- 2. get_nis_cover(): NIS on hand (the same pool the runway chart uses, get_nis_runway_forecast
--    meta.pool_kg) divided by the cracking rate, counted in WORKING days from the company calendar
--    (company_working_days, 20261127130000: weekends, public holidays and shutdowns count 0, half
--    days 0.5), as MacView's nisCover does. Rate: Kernel Pipeline Settings daily cracking target;
--    if none, this month's cracking budget (Targets / Budgets) / this month's working days;
--    if neither, no cover is shown (never a made-up rate).
--
-- Needs 20261127130000 (company calendar) and 20261128190000.

ALTER TABLE public.silos ADD COLUMN IF NOT EXISTS ideal_kg numeric(12,2) NULL;
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'silos_ideal_kg_check') THEN
        ALTER TABLE public.silos ADD CONSTRAINT silos_ideal_kg_check CHECK (ideal_kg IS NULL OR ideal_kg > 0);
    END IF;
END $$;
COMMENT ON COLUMN public.silos.ideal_kg IS
    'Fill level (kg) at which the silo is "ready" to crack (MacView round 4). NULL = no ideal set.';

CREATE OR REPLACE FUNCTION public.set_silo_ideal(p_silo_number integer, p_ideal_kg numeric)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF p_ideal_kg IS NOT NULL AND p_ideal_kg <= 0 THEN
        RETURN jsonb_build_object('success', false, 'error', 'The ideal level must be more than 0, or blank.');
    END IF;
    UPDATE public.silos SET ideal_kg = p_ideal_kg WHERE silo_number = p_silo_number;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'Silo not found. Save its capacity first.');
    END IF;
    RETURN jsonb_build_object('success', true);
END;
$$;

-- Same body as before plus 'ideal_kg'.
CREATE OR REPLACE FUNCTION public.get_silo_overview()
RETURNS jsonb
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
    SELECT jsonb_build_object('success', true, 'silos', COALESCE(jsonb_agg(x ORDER BY (x ->> 'silo_number')::int), '[]'::jsonb))
    FROM (
        SELECT jsonb_build_object(
            'silo_number', s.silo_number,
            'capacity_kg', s.capacity_kg,
            'ideal_kg',    s.ideal_kg,
            'is_active',   s.is_active,
            'filled_kg',   COALESCE((SELECT sum(a.remaining_kg) FROM public.silo_allocations a
                                     WHERE a.silo_number = s.silo_number AND a.status = 'in_silo'), 0),
            'contents',    COALESCE((
                SELECT jsonb_agg(jsonb_build_object('kernel_id', g.kernel_id, 'batch_number', g.batch_number,
                                                    'grower_name', g.grower_name,
                                                    'kg', g.kg, 'bags', g.bags) ORDER BY g.first_at)
                FROM (
                    SELECT a.kernel_id, b.batch_id AS batch_number, k.grower_name, sum(a.remaining_kg) AS kg,
                           jsonb_agg(a.bag_no ORDER BY a.bag_no) AS bags, min(a.allocated_at) AS first_at
                    FROM public.silo_allocations a
                    JOIN public.kernel k ON k.id = a.kernel_id
                    JOIN public.batches b ON b.id = k.batch_id
                    WHERE a.silo_number = s.silo_number AND a.status = 'in_silo'
                    GROUP BY a.kernel_id, b.batch_id, k.grower_name
                ) g), '[]'::jsonb),
            'open_run',    (SELECT jsonb_build_object('id', r.id, 'opened_at', r.opened_at)
                            FROM public.silo_runs r WHERE r.silo_number = s.silo_number AND r.closed_at IS NULL)
        ) AS x
        FROM public.silos s
        WHERE s.is_active
    ) t;
$function$;

CREATE OR REPLACE FUNCTION public.get_silo_ideals()
RETURNS jsonb
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public
AS $$
    SELECT jsonb_build_object('success', true, 'silos', COALESCE(jsonb_agg(jsonb_build_object(
        'silo_number', s.silo_number, 'ideal_kg', s.ideal_kg) ORDER BY s.silo_number), '[]'::jsonb))
    FROM public.silos s;
$$;

CREATE OR REPLACE FUNCTION public.get_nis_cover()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_today  date := (now() AT TIME ZONE 'Africa/Johannesburg')::date;
    v_pool   numeric;
    v_rate   numeric;
    v_basis  text;
    v_ms     date;
    v_wd     numeric;
    v_budget numeric;
    v_need   numeric;
    v_until  date;
BEGIN
    BEGIN
        v_pool := (to_jsonb(public.get_nis_runway_forecast(1, NULL, NULL, 1, false)) #>> '{meta,pool_kg}')::numeric;
    EXCEPTION WHEN OTHERS THEN
        v_pool := NULL;
    END;

    SELECT NULLIF(s.value #>> '{}', '')::numeric INTO v_rate
    FROM public.kernel_pipeline_settings s WHERE s.key = 'daily_cracking_target_kg';
    IF COALESCE(v_rate, 0) > 0 THEN
        v_basis := 'daily cracking target';
    ELSE
        v_ms := date_trunc('month', v_today)::date;
        v_budget := public._report_target_exact('kernel_nis_cracking_kg', 'monthly', v_ms);
        v_wd := public.company_working_days(v_ms, (v_ms + INTERVAL '1 month' - INTERVAL '1 day')::date);
        IF COALESCE(v_budget, 0) > 0 AND COALESCE(v_wd, 0) > 0 THEN
            v_rate := round(v_budget / v_wd, 2);
            v_basis := 'this month''s cracking budget ÷ working days';
        ELSE
            v_rate := NULL;
        END IF;
    END IF;

    IF COALESCE(v_pool, 0) > 0 AND COALESCE(v_rate, 0) > 0 THEN
        v_need := v_pool / v_rate;   -- working days of cracking
        WITH d AS (
            SELECT g::date AS day, public.company_working_days(g::date, g::date) AS w
            FROM generate_series(v_today + 1, v_today + 1095, INTERVAL '1 day') g
        ), c AS (SELECT day, sum(w) OVER (ORDER BY day) AS cum FROM d)
        SELECT min(day) INTO v_until FROM c WHERE cum >= v_need;
    END IF;

    RETURN jsonb_build_object(
        'success', true, 'today', v_today, 'nis_kg', v_pool, 'kg_per_working_day', v_rate, 'basis', v_basis,
        'working_days', CASE WHEN v_need IS NOT NULL THEN round(v_need, 1) END,
        'until', v_until,
        'weeks', CASE WHEN v_until IS NOT NULL THEN round((v_until - v_today) / 7.0, 1) END);
END;
$$;

-- get_kernel_pipeline_config is NOT redefined (its body is long and other branches extend it);
-- the settings screen reads ideals from get_silo_ideals instead.

GRANT EXECUTE ON FUNCTION public.set_silo_ideal(integer, numeric) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_silo_ideals() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_nis_cover() TO anon, authenticated, service_role;

INSERT INTO public.role_permissions (role_id, object_type, object_name, operation, allowed)
SELECT DISTINCT rp.role_id, 'function', m.fn, 'EXECUTE', true
FROM public.role_permissions rp
JOIN (VALUES ('upsert_silo_capacity', 'set_silo_ideal'),
             ('get_silo_overview',    'get_silo_ideals'),
             ('get_silo_overview',    'get_nis_cover')) AS m(src, fn) ON rp.object_name = m.src
WHERE rp.object_type = 'function' AND rp.operation = 'EXECUTE' AND rp.allowed
  AND NOT EXISTS (SELECT 1 FROM public.role_permissions x
                  WHERE x.role_id = rp.role_id AND x.object_type = 'function' AND x.object_name = m.fn AND x.operation = 'EXECUTE');

NOTIFY pgrst, 'reload schema';
