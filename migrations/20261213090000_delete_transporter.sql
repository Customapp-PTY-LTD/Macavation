-- Delete a transporter (Mike, 11 Dec 2026: "Need a way to delete a transporter").
--
-- delete_transporter(p_id, p_user_id) removes a transporter for good when nothing still points at it by id:
--   - transport_rates.transporter_id         (NOT NULL, no ON DELETE): a rate sheet line blocks the delete
--   - kernel_intake_procurement.transporter_id (no ON DELETE): a planned truck blocks the delete
--   - oil_delivery_transport.transporter_id  (ON DELETE SET NULL, keeps transporter_name): does not block
-- Kernel deliveries keep the transporter as text (intake_data.delivery.transport.transporter_name), so their
-- history keeps the name either way; the answer says how many there are.
-- When something blocks it, nothing is deleted and the answer carries in_use: true and the counts, so the
-- page can offer "Set to Inactive" instead (status 'inactive' already hides it from every pick list).
--
-- Permissions follow save_transporter: EXECUTE for the roles that may save transporters. The page only shows
-- the button to transport_rates.edit.
--
-- Undo: DROP FUNCTION public.delete_transporter(uuid, uuid); and delete its role_permissions rows.

CREATE OR REPLACE FUNCTION public.delete_transporter(p_id uuid, p_user_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_name       text;
    v_rates      integer;
    v_planned    integer;
    v_deliveries integer;
BEGIN
    IF p_id IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'Pick a transporter.');
    END IF;
    SELECT name INTO v_name FROM public.transporters WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'Transporter not found. It may already be deleted.');
    END IF;

    SELECT count(*) INTO v_rates FROM public.transport_rates WHERE transporter_id = p_id;
    SELECT count(*) INTO v_planned FROM public.kernel_intake_procurement WHERE transporter_id = p_id;
    SELECT count(*) INTO v_deliveries FROM public.kernel
     WHERE lower(btrim(intake_data #>> '{delivery,transport,transporter_name}')) = lower(btrim(v_name));

    IF v_rates > 0 OR v_planned > 0 THEN
        RETURN jsonb_build_object('success', false, 'in_use', true, 'name', v_name,
            'rates', v_rates, 'planned', v_planned, 'deliveries', v_deliveries,
            'error', v_name || ' is still used on ' ||
                concat_ws(' and ',
                    CASE WHEN v_rates > 0 THEN v_rates || ' rate sheet line' || CASE WHEN v_rates = 1 THEN '' ELSE 's' END END,
                    CASE WHEN v_planned > 0 THEN v_planned || ' planned truck' || CASE WHEN v_planned = 1 THEN '' ELSE 's' END END) ||
                ', so it cannot be deleted. Set it to Inactive to hide it from the lists.');
    END IF;

    DELETE FROM public.transporters WHERE id = p_id;
    RETURN jsonb_build_object('success', true, 'name', v_name, 'deliveries', v_deliveries);
END;
$$;

COMMENT ON FUNCTION public.delete_transporter(uuid, uuid) IS
    'Deletes a transporter that no rate line or planned truck uses; otherwise returns in_use with counts (set it Inactive instead). Deliveries keep the name as text.';

GRANT EXECUTE ON FUNCTION public.delete_transporter(uuid, uuid) TO anon, authenticated, service_role;

INSERT INTO public.role_permissions (role_id, object_type, object_name, operation, allowed)
SELECT DISTINCT rp.role_id, 'function', 'delete_transporter', 'EXECUTE', true
FROM public.role_permissions rp
WHERE rp.object_type = 'function' AND rp.object_name = 'save_transporter' AND rp.operation = 'EXECUTE' AND rp.allowed
  AND NOT EXISTS (SELECT 1 FROM public.role_permissions x
                   WHERE x.role_id = rp.role_id AND x.object_type = 'function' AND x.object_name = 'delete_transporter'
                     AND x.operation = 'EXECUTE');

NOTIFY pgrst, 'reload schema';
