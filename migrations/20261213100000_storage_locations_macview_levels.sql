-- Speedy's Stockholding locations (13 Dec 2026), as MacView has them.
--
-- 1. Four places only: Drying Silos (the silos themselves), Drying Storage, Container Shelter,
--    Engo Depot. "Silo floor" (code 'silo') is retired: it is no longer offered anywhere bags are
--    placed (New delivery, Move bags, Procurement plan all list active areas only, and
--    _nis_move_bags refuses an inactive area). Bags already tagged there keep their tag;
--    get_intake_bag_overview still returns the area (retired: true) while it holds any bag, so
--    Stockholding shows them and they can be moved out. Nothing is deleted.
--    'shelter' -> Container Shelter, 'fuels_depot' -> Engo Depot (MacView's names).
-- 2. Ideal level per storage area (MacView locLevels[loc].ideal), beside the existing capacity.
--    set_nis_storage_area_levels saves both from the Stockholding cog.
--
-- Down: UPDATE nis_storage_areas SET is_active = true, label = 'Silo floor' WHERE code = 'silo';
--       UPDATE ... label 'Drying storage' / 'The shelter' / 'Fuels depot';
--       DROP FUNCTION set_nis_storage_area_levels(text, numeric, numeric, uuid);
--       re-run get_intake_bag_overview from 20261103090000; ALTER TABLE nis_storage_areas DROP COLUMN ideal_kg.

ALTER TABLE public.nis_storage_areas ADD COLUMN IF NOT EXISTS ideal_kg numeric(12,2) NULL;
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'nis_storage_areas_ideal_kg_check') THEN
        ALTER TABLE public.nis_storage_areas ADD CONSTRAINT nis_storage_areas_ideal_kg_check CHECK (ideal_kg IS NULL OR ideal_kg > 0);
    END IF;
END $$;
COMMENT ON COLUMN public.nis_storage_areas.ideal_kg IS
    'Ideal fill level (kg) for the area (MacView location levels). NULL = no ideal set.';

UPDATE public.nis_storage_areas SET label = 'Drying Storage',    updated_at = now() WHERE code = 'drying'      AND label <> 'Drying Storage';
UPDATE public.nis_storage_areas SET label = 'Container Shelter', updated_at = now() WHERE code = 'shelter'     AND label <> 'Container Shelter';
UPDATE public.nis_storage_areas SET label = 'Engo Depot',        updated_at = now() WHERE code = 'fuels_depot' AND label <> 'Engo Depot';
UPDATE public.nis_storage_areas SET is_active = false,           updated_at = now() WHERE code = 'silo'        AND is_active;

CREATE OR REPLACE FUNCTION public.set_nis_storage_area_levels(
    p_code text, p_ideal_kg numeric, p_capacity_kg numeric, p_actor_user_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
    IF p_ideal_kg IS NOT NULL AND p_ideal_kg <= 0 THEN
        RETURN jsonb_build_object('success', false, 'error', 'The ideal level must be more than 0, or blank.');
    END IF;
    IF p_capacity_kg IS NOT NULL AND p_capacity_kg <= 0 THEN
        RETURN jsonb_build_object('success', false, 'error', 'Capacity must be more than 0, or blank.');
    END IF;
    IF p_ideal_kg IS NOT NULL AND p_capacity_kg IS NOT NULL AND p_ideal_kg > p_capacity_kg THEN
        RETURN jsonb_build_object('success', false, 'error', 'The ideal level cannot be more than the capacity.');
    END IF;
    UPDATE public.nis_storage_areas
       SET ideal_kg = p_ideal_kg, capacity_kg = p_capacity_kg, updated_at = now(), updated_by = p_actor_user_id
     WHERE code = p_code;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'Unknown storage area.');
    END IF;
    RETURN jsonb_build_object('success', true);
END;
$$;
REVOKE ALL ON FUNCTION public.set_nis_storage_area_levels(text, numeric, numeric, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.set_nis_storage_area_levels(text, numeric, numeric, uuid) TO anon, authenticated, service_role;

-- Same body as 20261103090000, plus ideal_kg / retired, and a retired area while it still holds bags.
CREATE OR REPLACE FUNCTION public.get_intake_bag_overview(p_limit integer DEFAULT 300)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
    SELECT jsonb_build_object(
        'success', true,
        'bag_weighing', public._bag_weighing_setting(),
        'areas', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('code', a.code, 'label', a.label,
                                                'capacity_kg', a.capacity_kg, 'ideal_kg', a.ideal_kg,
                                                'retired', NOT a.is_active) ORDER BY a.display_order, a.code)
            FROM (SELECT * FROM public.nis_storage_areas sa
                  WHERE sa.is_active
                     OR EXISTS (SELECT 1 FROM public.nis_bag_locations l
                                JOIN public.kernel k ON k.id = l.kernel_id
                                WHERE l.area_code = sa.code AND k.is_active IS NOT FALSE
                                  AND k.status IN ('intake', 'receiving', 'production'))
                  ORDER BY display_order LIMIT 50) a), '[]'::jsonb),
        'batches', COALESCE((
            SELECT jsonb_agg(x.row ORDER BY x.received_date DESC NULLS LAST)
            FROM (
                SELECT k.received_date,
                       jsonb_build_object(
                           'kernel_id', k.id,
                           'batch_number', b.batch_id,
                           'grower_name', k.grower_name,
                           'status', k.status,
                           'received_date', k.received_date,
                           'wet_nis_received_kg', k.wet_nis_received_kg,
                           'actual_wet_nis_kg', k.actual_wet_nis_kg,
                           'bags', COALESCE((
                               SELECT jsonb_agg(jsonb_build_object(
                                          'no', w.bag_no,
                                          'kg', w.weight_kg,
                                          'est', COALESCE((e.bag ->> 'estimated')::boolean, false),
                                          'at', CASE WHEN e.bag ->> 'weighed_at' = 'silo' THEN 'silo' END,
                                          'est_kg', NULLIF(e.bag ->> 'estimate_kg', '')::numeric,
                                          'loc', CASE WHEN s.status = 'cracked' THEN 'cracked'
                                                      WHEN s.status IS NOT NULL THEN 'silo:' || s.silo_number
                                                      ELSE COALESCE(l.area_code, '') END)
                                      ORDER BY w.bag_no)
                               FROM public._nis_bag_weights(k.id) w
                               LEFT JOIN LATERAL (
                                   SELECT x.bag FROM jsonb_array_elements(k.intake_data #> '{delivery,bags}') x(bag)
                                   WHERE (x.bag ->> 'no') = w.bag_no::text LIMIT 1) e ON true
                               LEFT JOIN public.silo_allocations s
                                      ON s.kernel_id = k.id AND s.bag_no = w.bag_no AND s.status <> 'removed'
                               LEFT JOIN public.nis_bag_locations l
                                      ON l.kernel_id = k.id AND l.bag_no = w.bag_no), '[]'::jsonb)
                       ) AS row
                FROM public.kernel k
                JOIN public.batches b ON b.id = k.batch_id
                WHERE k.is_active IS NOT FALSE
                  AND k.status IN ('intake', 'receiving', 'production')
                ORDER BY k.received_date DESC NULLS LAST
                LIMIT LEAST(GREATEST(COALESCE(p_limit, 300), 1), 500)
            ) x), '[]'::jsonb),
        'movements', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                       'id', t.id, 'movement_type', t.movement_type, 'from_area', t.from_area, 'to_area', t.to_area,
                       'kg', t.kg, 'batch_number', t.batch_number, 'kernel_id', t.kernel_id,
                       'moved_at', t.moved_at, 'note', t.note, 'by_label', t.by_label) ORDER BY t.moved_at DESC)
            FROM (
                SELECT m.id, m.movement_type, m.from_area, m.to_area, m.kg, m.batch_number, m.kernel_id, m.moved_at, m.note,
                       public.stock_history_user_label(m.created_by) AS by_label
                FROM public.nis_storage_movements m
                ORDER BY m.moved_at DESC
                LIMIT 50
            ) t), '[]'::jsonb)
    );
$$;

GRANT EXECUTE ON FUNCTION public.get_intake_bag_overview(integer) TO anon, authenticated, service_role;
