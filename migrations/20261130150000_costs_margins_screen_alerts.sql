-- ============================================================================
-- Costs & margins screen and margin alerts (MacView round 5, phase 4 of 4, 30 Nov 2026).
--
-- What this adds:
--   screen  feature 'costs-margins' (Finance group) for super_user and admin. It reads
--           get_costs_margins / get_batch_margins (20261130130000).
--   alerts  Henry: when a month or a batch falls below its margin floor (Costs settings > Margin
--           alerts), it shows in round 2's "Needs attention" list. get_needs_attention is renamed to
--           get_needs_attention__base (unchanged, no longer callable from the browser) and a function
--           with the same name returns its answer plus the margin items - only for a caller with
--           "See costs and margins", so a production role never sees a margin.
--           Month items: the last 3 months, per product and for the whole business (sold basis).
--           Batch items: batches worked in the last 2 months whose estimated margin is below the
--           sound kernel floor, skipped when the batch has no cracking record or its packed kg look
--           incomplete (under 15% of kg cracked - packing is saved only on job card approval).
--   NOTE    "Needs attention" itself shows only for roles with the action 'dashboard.needs_attention'.
--           Shareholder does not have it; if Shareholder gets the margins switch, the alerts still
--           show at the top of Costs & margins.
--
-- ANYONE CHANGING get_needs_attention LATER: change get_needs_attention__base.
-- Idempotent. Needs 20261127170000, 20261130130000.
-- ============================================================================

DO $$
BEGIN
    IF to_regprocedure('public.get_needs_attention__base()') IS NULL THEN
        ALTER FUNCTION public.get_needs_attention() RENAME TO get_needs_attention__base;
    END IF;
    REVOKE EXECUTE ON FUNCTION public.get_needs_attention__base() FROM PUBLIC, anon, authenticated;
END $$;

CREATE OR REPLACE FUNCTION public._margin_attention_items()
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_today date := public._sast_today();
    v_fy    int;
    v_fys   int[];
    v_items jsonb := '[]'::jsonb;
    v_r     jsonb;
    a       jsonb;
    b       jsonb;
    v_floor numeric;
    v_names jsonb := '{"kernel_sound":"Sound kernel","kernel_butter":"Butter styles","kernel_other":"Other kernel",
                       "crude_oil":"Crude oil","food_grade_oil":"Food grade oil","total":"Whole business"}'::jsonb;
BEGIN
    IF NOT public.portal_actor_sees_margins() OR NOT EXISTS (SELECT 1 FROM public.margin_floors) THEN
        RETURN '[]'::jsonb;
    END IF;
    v_fy  := extract(year FROM v_today)::int + CASE WHEN extract(month FROM v_today) >= 4 THEN 1 ELSE 0 END;
    v_fys := ARRAY[v_fy];
    IF extract(month FROM v_today) BETWEEN 4 AND 6 THEN v_fys := ARRAY[v_fy - 1, v_fy]; END IF;

    FOREACH v_fy IN ARRAY v_fys LOOP
        v_r := public.get_costs_margins(v_fy);
        FOR a IN SELECT x FROM jsonb_array_elements(COALESCE(v_r -> 'alerts', '[]'::jsonb)) x
                 WHERE (x ->> 'month')::date >= (date_trunc('month', v_today) - interval '3 months')::date LOOP
            v_items := v_items || jsonb_build_object(
                'severity', CASE WHEN (a ->> 'margin_pct')::numeric < 0 THEN 'bad' ELSE 'warn' END,
                'kind', 'margin_below_floor', 'kernel_id', NULL, 'batch_number', NULL, 'section', NULL,
                'route', 'costs-margins',
                'text', COALESCE(v_names ->> (a ->> 'product'), a ->> 'product') || ' margin in '
                        || to_char((a ->> 'month')::date, 'FMMonth YYYY') || ' was '
                        || to_char((a ->> 'margin_pct')::numeric, 'FM990D0') || '%, below the '
                        || to_char((a ->> 'floor_pct')::numeric, 'FM990D0') || '% floor (estimated until that month''s costs and nut prices are in).');
        END LOOP;
    END LOOP;

    v_floor := (SELECT min_margin_pct FROM public.margin_floors WHERE product = 'kernel_sound');
    IF v_floor IS NOT NULL THEN
        v_r := public.get_batch_margins(v_fys[array_upper(v_fys, 1)]);
        FOR b IN SELECT x FROM jsonb_array_elements(COALESCE(v_r -> 'batches', '[]'::jsonb)) x
                 WHERE (x ->> 'margin_pct') IS NOT NULL
                   AND (x ->> 'margin_pct')::numeric < v_floor
                   AND NOT COALESCE((x ->> 'no_cracking_record')::boolean, false)
                   AND (x ->> 'packed_kg')::numeric >= 0.15 * (x ->> 'cracked_kg')::numeric
                   AND ((x -> 'months') ? to_char(v_today, 'YYYY-MM')
                        OR (x -> 'months') ? to_char(v_today - interval '1 month', 'YYYY-MM'))
                 LIMIT 20 LOOP
            v_items := v_items || jsonb_build_object(
                'severity', CASE WHEN (b ->> 'margin_pct')::numeric < 0 THEN 'bad' ELSE 'warn' END,
                'kind', 'batch_margin_below_floor', 'kernel_id', b ->> 'kernel_id', 'batch_number', b ->> 'batch',
                'section', NULL, 'route', 'costs-margins',
                'text', 'Batch ' || (b ->> 'batch') || ' estimated margin is ' || to_char((b ->> 'margin_pct')::numeric, 'FM990D0')
                        || '%, below the ' || to_char(v_floor, 'FM990D0') || '% floor for sound kernel.');
        END LOOP;
    END IF;
    RETURN v_items;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_needs_attention()
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_base  jsonb := public.get_needs_attention__base();
    v_extra jsonb;
BEGIN
    IF v_base IS NULL OR COALESCE((v_base ->> 'success')::boolean, false) IS NOT TRUE THEN
        RETURN v_base;
    END IF;
    BEGIN
        v_extra := public._margin_attention_items();
    EXCEPTION WHEN OTHERS THEN
        v_extra := '[]'::jsonb;   -- a costing problem must never take the factory's list down
    END;
    IF jsonb_array_length(COALESCE(v_extra, '[]'::jsonb)) = 0 THEN
        RETURN v_base;
    END IF;
    RETURN v_base || jsonb_build_object('items', (
        SELECT jsonb_agg(e ORDER BY CASE e ->> 'severity' WHEN 'bad' THEN 0 WHEN 'warn' THEN 1 ELSE 2 END, e ->> 'batch_number')
        FROM jsonb_array_elements(COALESCE(v_base -> 'items', '[]'::jsonb) || v_extra) e));
END;
$$;

INSERT INTO public.features (key, name, description, is_active)
VALUES ('costs-margins', 'Costs & margins',
        'Monthly P&L with budget, margin per product, batch and customer, cost per kg, and margin alerts.', true)
ON CONFLICT (key) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description, is_active = true;

INSERT INTO public.role_features (role_id, feature_id, value)
SELECT r.id, f.id, 'true'
FROM public.roles r CROSS JOIN public.features f
WHERE f.key = 'costs-margins' AND r.role_name IN ('super_user', 'admin')
ON CONFLICT (role_id, feature_id) DO UPDATE SET value = 'true';

REVOKE ALL ON FUNCTION public._margin_attention_items() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_needs_attention() TO anon, authenticated, service_role;

INSERT INTO public.role_permissions (role_id, object_type, object_name, operation, allowed)
SELECT DISTINCT rf.role_id, 'function', fn, 'EXECUTE', true
FROM public.role_features rf JOIN public.features f ON f.id = rf.feature_id
CROSS JOIN unnest(ARRAY['get_costs_margins', 'get_batch_margins']) AS fn
WHERE f.key IN ('costs-margins', 'see-costs-margins') AND rf.value = 'true'
  AND NOT EXISTS (SELECT 1 FROM public.role_permissions x
                  WHERE x.role_id = rf.role_id AND x.object_type = 'function' AND x.object_name = fn AND x.operation = 'EXECUTE');

NOTIFY pgrst, 'reload schema';
