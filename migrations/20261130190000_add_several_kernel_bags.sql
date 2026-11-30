-- =============================================================================
-- Add several bags in one go (Mike via Henry, 30 Nov 2026).
--
-- Add a bag (20261112150000) adds ONE bag per press. Mike had a truck with 25
-- more bags than were booked in and could not add them one at a time.
--
--   add_kernel_bags  adds p_count bags (1-200) of the same weight, description,
--                    reason and note, each through add_kernel_bag, so numbering,
--                    the bag_changes log and wet NIS weighed stay exactly as for
--                    one bag. With p_area_code the new bags are then placed in
--                    that storage area through _nis_move_bags (an 'in' movement
--                    for their kg, as Grower Intake's move bar writes).
--                    All or nothing: any refusal rolls the whole call back.
--
-- SECURITY DEFINER + granted to anon like every portal RPC; the actor is passed in.
-- Down: DROP FUNCTION add_kernel_bags(uuid, integer, numeric, text, text, text, text, uuid);
-- =============================================================================

CREATE OR REPLACE FUNCTION public.add_kernel_bags(
    p_kernel_id     uuid,
    p_count         integer,
    p_weight_kg     numeric,
    p_description   text DEFAULT NULL,
    p_reason        text DEFAULT NULL,
    p_note          text DEFAULT NULL,
    p_area_code     text DEFAULT NULL,
    p_actor_user_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
    v_area  text := NULLIF(trim(COALESCE(p_area_code, '')), '');
    v_res   jsonb;
    v_mv    jsonb;
    v_nos   integer[] := '{}';
    i       integer;
BEGIN
    IF p_count IS NULL OR p_count < 1 OR p_count > 200 THEN
        RETURN jsonb_build_object('success', false, 'error', 'Type how many bags to add (1 to 200).');
    END IF;
    IF v_area IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.nis_storage_areas WHERE code = v_area AND is_active) THEN
        RETURN jsonb_build_object('success', false, 'error', 'Choose a storage area that is in use.');
    END IF;

    FOR i IN 1..p_count LOOP
        v_res := public.add_kernel_bag(p_kernel_id, p_weight_kg, p_description, p_reason, p_note, p_actor_user_id);
        IF NOT COALESCE((v_res ->> 'success')::boolean, false) THEN
            IF i = 1 THEN
                RETURN v_res;   -- nothing written yet; pass the plain message through
            END IF;
            RAISE EXCEPTION '%', COALESCE(v_res ->> 'error', 'Could not add the bags.');
        END IF;
        v_nos := v_nos || (v_res ->> 'bag_no')::integer;
    END LOOP;

    IF v_area IS NOT NULL THEN
        v_mv := public._nis_move_bags(p_kernel_id, v_nos, v_area, p_actor_user_id, 'Bags added', NULL);
        IF NOT COALESCE((v_mv ->> 'success')::boolean, false) THEN
            RAISE EXCEPTION '%', COALESCE(v_mv ->> 'error', 'Could not place the bags.');
        END IF;
    END IF;

    RETURN jsonb_build_object('success', true, 'kernel_id', p_kernel_id,
                              'bag_nos', to_jsonb(v_nos), 'added', cardinality(v_nos),
                              'first_bag_no', v_nos[1], 'last_bag_no', v_nos[cardinality(v_nos)],
                              'area_code', v_area,
                              'weighed_total_kg', v_res -> 'weighed_total_kg',
                              'bag_count', v_res -> 'bag_count');
END;
$$;

GRANT EXECUTE ON FUNCTION public.add_kernel_bags(uuid, integer, numeric, text, text, text, text, uuid) TO anon, authenticated, service_role;

-- Same roles that may call add_kernel_bag today. NOT EXISTS: no unique key.
INSERT INTO public.role_permissions (role_id, object_type, object_name, operation, allowed)
SELECT DISTINCT rp.role_id, 'function', 'add_kernel_bags', 'EXECUTE', true
FROM public.role_permissions rp
WHERE rp.object_type = 'function' AND rp.object_name = 'add_kernel_bag'
  AND rp.operation = 'EXECUTE' AND rp.allowed
  AND NOT EXISTS (
      SELECT 1 FROM public.role_permissions x
      WHERE x.role_id = rp.role_id AND x.object_type = 'function'
        AND x.object_name = 'add_kernel_bags' AND x.operation = 'EXECUTE');

NOTIFY pgrst, 'reload schema';
