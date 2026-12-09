-- Supplier map: farm outlines (2026-12-09).
-- The Suppliers map moves to a real map (Leaflet) where a supplier's farm can be outlined, like
-- FruitLive's field outline. The outline is a GeoJSON Polygon or MultiPolygon, kept on the contact.
--   contacts.farm_boundary                       GeoJSON geometry, optional
--   set_contact_boundary(id, geojson)            save or clear it (same roles as set_contact_location)
--   get_supplier_performance                     now also returns 'boundary' per supplier
-- Additive and idempotent. Undo: drop the function and the column, and re-run
-- 20261128090000_supplier_performance.sql to restore the old get_supplier_performance.

ALTER TABLE public.contacts ADD COLUMN IF NOT EXISTS farm_boundary jsonb;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'contacts_farm_boundary_check') THEN
        ALTER TABLE public.contacts ADD CONSTRAINT contacts_farm_boundary_check CHECK (
            farm_boundary IS NULL
            OR (jsonb_typeof(farm_boundary) = 'object'
                AND farm_boundary->>'type' IN ('Polygon', 'MultiPolygon')
                AND jsonb_typeof(farm_boundary->'coordinates') = 'array'
                AND octet_length(farm_boundary::text) <= 200000));
    END IF;
END $$;

CREATE OR REPLACE FUNCTION public.get_supplier_performance(p_from date, p_to date)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_deliveries jsonb;
    v_oil jsonb;
    v_dir jsonb;
BEGIN
    IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from > 4000 THEN
        RETURN jsonb_build_object('success', false, 'error', 'Choose a period of up to 10 years.');
    END IF;

    WITH sup AS (
        SELECT c.id, c.supplier_number, public._sup_norm(coalesce(nullif(c.trading_name, ''), c.company_name)) AS n1,
               public._sup_norm(c.company_name) AS n2
        FROM public.contacts c
        WHERE c.deleted_at IS NULL
          AND c.contact_type IN ('nis_supplier', 'supplier', 'both', 'oil_processor', 'oil_ingredient_supplier')
    ), live AS (
        SELECT k.id, public._batch_norm(b.batch_id) AS bn, b.batch_id AS batch, k.received_date AS d,
               k.supplier_id, k.grower_name,
               COALESCE(k.actual_wet_nis_kg, k.wet_nis_received_kg) AS kg,
               CASE WHEN (k.intake_data #>> '{ziplock_sample,moisture_result}') ~ '^\s*[0-9]+(\.[0-9]+)?\s*$'
                    THEN (k.intake_data #>> '{ziplock_sample,moisture_result}')::numeric END AS moist
        FROM public.kernel k
        JOIN public.batches b ON b.id = k.batch_id
        WHERE COALESCE(k.is_active, true) AND k.received_date BETWEEN p_from AND p_to
    ), ledger AS (
        SELECT d.id, public._batch_norm(d.batch_number) AS bn, d.batch_number AS batch, d.received_date AS d,
               d.supplier_id, d.supplier_number, d.supplier_name, d.nis_kg AS kg,
               COALESCE(d.moisture_pct, d.moisture_pct_system) AS moist,
               d.sample_skr_pct AS skr, d.sample_uskr_pct AS uskr
        FROM public.data_nis_intake d
        WHERE d.received_date BETWEEN p_from AND p_to
    ), rows_ AS (
        SELECT 'ledger'::text AS src, l.batch, l.d, l.kg, l.skr, l.uskr,
               COALESCE(l.moist, (SELECT lv.moist FROM live lv WHERE lv.bn = l.bn AND lv.moist IS NOT NULL LIMIT 1)) AS moist,
               COALESCE(l.supplier_id,
                        (SELECT s.id FROM sup s WHERE l.supplier_number IS NOT NULL AND s.supplier_number = l.supplier_number LIMIT 1),
                        (SELECT s.id FROM sup s WHERE public._sup_norm(l.supplier_name) IN (s.n1, s.n2) LIMIT 1)) AS sid,
               l.supplier_name AS raw_name
        FROM ledger l
        UNION ALL
        SELECT 'intake', lv.batch, lv.d, lv.kg, NULL, NULL, lv.moist,
               COALESCE(lv.supplier_id,
                        (SELECT s.id FROM sup s WHERE public._sup_norm(lv.grower_name) IN (s.n1, s.n2) LIMIT 1)),
               lv.grower_name
        FROM live lv
        WHERE lv.bn IS NULL OR NOT EXISTS (SELECT 1 FROM ledger l WHERE l.bn = lv.bn)
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'src', r.src, 'batch', r.batch, 'date', r.d, 'kg', r.kg, 'skr', r.skr, 'uskr', r.uskr,
               'moisture', r.moist, 'supplier_id', r.sid, 'name', NULLIF(btrim(r.raw_name), ''))
             ORDER BY r.d DESC, r.batch), '[]'::jsonb)
    INTO v_deliveries
    FROM rows_ r;

    WITH sup AS (
        SELECT c.id, public._sup_norm(coalesce(nullif(c.trading_name, ''), c.company_name)) AS n1, public._sup_norm(c.company_name) AS n2
        FROM public.contacts c
        WHERE c.deleted_at IS NULL
          AND c.contact_type IN ('nis_supplier', 'supplier', 'both', 'oil_processor', 'oil_ingredient_supplier')
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'date', o.received_date, 'name', NULLIF(btrim(o.supplier_name), ''), 'own', COALESCE(o.is_own_material, false),
               'supplier_id', (SELECT s.id FROM sup s WHERE public._sup_norm(o.supplier_name) IN (s.n1, s.n2) LIMIT 1),
               'kernel_kg', COALESCE(o.crude_kernel_kg, 0) + COALESCE(o.food_grade_kernel_kg, 0),
               'kernel_dust_kg', COALESCE(o.kernel_dust_kg, 0), 'cracker_dust_kg', COALESCE(o.cracker_dust_kg, 0))
             ORDER BY o.received_date DESC), '[]'::jsonb)
    INTO v_oil
    FROM public.oil_raw_receipts o
    WHERE o.voided_at IS NULL AND o.received_date BETWEEN p_from AND p_to;

    SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'id', c.id, 'type', c.contact_type, 'number', c.supplier_number,
               'name', coalesce(nullif(c.trading_name, ''), c.company_name), 'company_name', c.company_name,
               'status', c.status, 'contact', c.primary_contact_name,
               'phone', coalesce(nullif(c.primary_contact_mobile, ''), c.primary_contact_phone),
               'email', c.primary_contact_email,
               'area', c.physical_area, 'city', c.physical_city, 'province', c.physical_province, 'country', c.physical_country,
               'lat', c.latitude, 'lng', c.longitude, 'boundary', c.farm_boundary, 'notes', c.notes)
             ORDER BY c.supplier_number NULLS LAST, c.company_name), '[]'::jsonb)
    INTO v_dir
    FROM public.contacts c
    WHERE c.deleted_at IS NULL
      AND c.contact_type IN ('nis_supplier', 'supplier', 'both', 'oil_processor', 'oil_ingredient_supplier');

    RETURN jsonb_build_object('success', true, 'from', p_from, 'to', p_to,
                              'deliveries', v_deliveries, 'oil', v_oil, 'suppliers', v_dir);
END;
$$;


-- Save or clear a supplier's farm outline. NULL = clear.
CREATE OR REPLACE FUNCTION public.set_contact_boundary(p_contact_id uuid, p_boundary jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
    IF p_boundary IS NOT NULL AND NOT (
        jsonb_typeof(p_boundary) = 'object'
        AND p_boundary->>'type' IN ('Polygon', 'MultiPolygon')
        AND jsonb_typeof(p_boundary->'coordinates') = 'array'
        AND jsonb_array_length(p_boundary->'coordinates') > 0) THEN
        RETURN jsonb_build_object('success', false, 'error', 'That is not a farm outline.');
    END IF;
    IF p_boundary IS NOT NULL AND octet_length(p_boundary::text) > 200000 THEN
        RETURN jsonb_build_object('success', false, 'error', 'That outline has too many points. Draw it with fewer.');
    END IF;
    -- Keep only the geometry: type and coordinates.
    IF p_boundary IS NOT NULL THEN
        p_boundary := jsonb_build_object('type', p_boundary->>'type', 'coordinates', p_boundary->'coordinates');
    END IF;
    UPDATE public.contacts SET farm_boundary = p_boundary, updated_at = now()
    WHERE id = p_contact_id AND deleted_at IS NULL;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'Contact not found.');
    END IF;
    RETURN jsonb_build_object('success', true);
END;
$$;

GRANT EXECUTE ON FUNCTION public.get_supplier_performance(date, date) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_contact_boundary(uuid, jsonb) TO anon, authenticated, service_role;

INSERT INTO public.role_permissions (role_id, object_type, object_name, operation, allowed)
SELECT DISTINCT r.id, 'function', 'set_contact_boundary', 'EXECUTE', true
FROM public.roles r
WHERE r.role_name IN ('super_user', 'admin', 'Procurement Lead', 'Sales Exec')
  AND NOT EXISTS (SELECT 1 FROM public.role_permissions x
                  WHERE x.role_id = r.id AND x.object_type = 'function' AND x.object_name = 'set_contact_boundary' AND x.operation = 'EXECUTE');

UPDATE public.actions SET label = 'Set supplier and customer map pins and farm outlines',
    description = 'Add, move or clear the map pin of a supplier or customer, and draw a supplier''s farm outline'
WHERE key = 'suppliers.location.edit';

NOTIFY pgrst, 'reload schema';
