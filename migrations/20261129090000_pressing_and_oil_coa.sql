-- Pressing summary and certificates of analysis per oil lot (Mike's MacView round 4, items C5 + C7).
--
-- 1. get_oil_pressing(from, to): the Oil Production page's "Pressing" card. Per day: food grade,
--    cosmetic (crude) oil and protein kg from finished production lots (oil_stock_lots with no
--    counterparty - the same rule the report resolver uses for the oil targets, source_kind
--    'oil_stock_lot_grade_kg'), oil cake produced (oil_cake_movements), and raws received
--    (oil intake: oil kernel + kernel dust in full, cracker dust at half, as MacView's prIn does).
--    Targets are the monthly targets/budgets for the same metrics, scaled to the period with
--    Mike's rule (budget_scale_month, 20261128190000).
--    Yield is oil kg out / weighted raws RECEIVED in the period: we do not record the raws that
--    went into the press each day, so this is an approximation and the screen says so.
-- 2. Certificates of analysis per oil lot: oil_stock_lots.coa_files (the { name, file_link }
--    shape every module stores, shown with FilePreview), get_oil_lot_coa / set_oil_lot_coa.
--    get_oil_stock_lots is left alone (changing its return type would need a DROP).
--
-- Needs 20261128190000.

-- ----------------------------------------------------------------------------
-- 1. Pressing
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_oil_pressing(p_from date, p_to date)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_days    jsonb;
    v_targets jsonb := '{}'::jsonb;
    v_key     text;
    v_m       date;
    v_t       numeric;
    v_sum     numeric;
BEGIN
    IF p_from IS NULL OR p_to IS NULL OR p_to < p_from THEN
        RETURN jsonb_build_object('success', false, 'error', 'A valid date range is required.');
    END IF;
    IF p_to - p_from > 400 THEN
        RETURN jsonb_build_object('success', false, 'error', 'Date range is limited to 400 days.');
    END IF;

    WITH d AS (SELECT g::date AS day FROM generate_series(p_from, p_to, INTERVAL '1 day') g),
    lots AS (
        SELECT l.manufacture_date AS day,
               SUM(CASE WHEN l.grade = 'Food grade' THEN l.kilograms END)     AS food_kg,
               SUM(CASE WHEN l.grade = 'Cosmetic' THEN l.kilograms END)       AS cosmetic_kg,
               SUM(CASE WHEN l.grade = 'Protein powder' THEN l.kilograms END) AS protein_kg
        FROM public.oil_stock_lots l
        WHERE l.counterparty_type IS NULL
          AND l.manufacture_date BETWEEN p_from AND p_to
        GROUP BY 1
    ),
    cake AS (
        SELECT c.movement_date AS day, SUM(c.kg) AS cake_kg
        FROM public.oil_cake_movements c
        WHERE c.voided_at IS NULL AND c.kind = 'produced' AND c.movement_date BETWEEN p_from AND p_to
        GROUP BY 1
    ),
    raws AS (
        SELECT (o.intake_data ->> 'date_received')::date AS day,
               SUM(CASE o.intake_data ->> 'product_type'
                       WHEN 'cracker_dust' THEN 0.5 ELSE 1 END
                   * COALESCE(NULLIF(o.intake_data ->> 'quantity_kg', '')::numeric, 0)) AS raws_kg
        FROM public.oil o
        WHERE o.is_active
          AND o.intake_data ->> 'product_type' IN ('oil_kernel', 'kernel_dust', 'cracker_dust')
          AND (o.intake_data ->> 'date_received') ~ '^\d{4}-\d{2}-\d{2}$'
          AND (o.intake_data ->> 'date_received')::date BETWEEN p_from AND p_to
        GROUP BY 1
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'date', d.day,
               'food_kg', COALESCE(lots.food_kg, 0),
               'cosmetic_kg', COALESCE(lots.cosmetic_kg, 0),
               'protein_kg', COALESCE(lots.protein_kg, 0),
               'cake_kg', COALESCE(cake.cake_kg, 0),
               'raws_kg', COALESCE(raws.raws_kg, 0)) ORDER BY d.day), '[]'::jsonb)
      INTO v_days
    FROM d
    LEFT JOIN lots ON lots.day = d.day
    LEFT JOIN cake ON cake.day = d.day
    LEFT JOIN raws ON raws.day = d.day;

    FOREACH v_key IN ARRAY ARRAY['oil_food_grade_produced_kg', 'oil_cosmetic_produced_kg', 'oil_protein_produced_kg'] LOOP
        v_sum := NULL;
        v_m := date_trunc('month', p_from)::date;
        WHILE v_m <= p_to LOOP
            v_t := public.budget_scale_month(public._report_target_exact(v_key, 'monthly', v_m),
                                             GREATEST(v_m, p_from),
                                             LEAST((v_m + INTERVAL '1 month' - INTERVAL '1 day')::date, p_to));
            IF v_t IS NOT NULL THEN v_sum := COALESCE(v_sum, 0) + v_t; END IF;
            v_m := (v_m + INTERVAL '1 month')::date;
        END LOOP;
        v_targets := v_targets || jsonb_build_object(v_key, v_sum);
    END LOOP;

    RETURN jsonb_build_object('success', true, 'from', p_from, 'to', p_to, 'days', v_days, 'targets', v_targets);
END;
$$;

-- ----------------------------------------------------------------------------
-- 2. Certificates of analysis per oil lot
-- ----------------------------------------------------------------------------
ALTER TABLE public.oil_stock_lots ADD COLUMN IF NOT EXISTS coa_files jsonb NOT NULL DEFAULT '[]'::jsonb;
COMMENT ON COLUMN public.oil_stock_lots.coa_files IS
    'Certificates of analysis for this lot: [{ name, file_link, file_id }] (MacView round 4). '
    'Written only by set_oil_lot_coa.';

CREATE OR REPLACE FUNCTION public.get_oil_lot_coa(p_lot_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT COALESCE(
        (SELECT jsonb_build_object('success', true, 'coa_status', l.coa_status, 'files', l.coa_files)
         FROM public.oil_stock_lots l WHERE l.id = p_lot_id),
        jsonb_build_object('success', false, 'error', 'Oil lot not found.'));
$$;

-- Replaces the lot's certificate list. Only https links in the { name, file_link } shape are kept.
-- An empty COA status becomes 'Received' when a certificate is attached.
CREATE OR REPLACE FUNCTION public.set_oil_lot_coa(p_lot_id uuid, p_files jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_files jsonb;
BEGIN
    IF p_lot_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.oil_stock_lots WHERE id = p_lot_id) THEN
        RETURN jsonb_build_object('success', false, 'error', 'Oil lot not found.');
    END IF;
    IF p_files IS NULL OR jsonb_typeof(p_files) <> 'array' THEN
        RETURN jsonb_build_object('success', false, 'error', 'Files must be a list.');
    END IF;
    IF jsonb_array_length(p_files) > 10 THEN
        RETURN jsonb_build_object('success', false, 'error', 'A lot can hold up to 10 certificates.');
    END IF;

    SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'name', left(COALESCE(NULLIF(btrim(f ->> 'name'), ''), 'certificate'), 200),
               'file_link', f ->> 'file_link',
               'file_id', left(COALESCE(f ->> 'file_id', ''), 300))), '[]'::jsonb)
      INTO v_files
    FROM jsonb_array_elements(p_files) f
    WHERE jsonb_typeof(f) = 'object' AND (f ->> 'file_link') ~* '^https://';

    UPDATE public.oil_stock_lots
       SET coa_files = v_files,
           coa_status = CASE WHEN jsonb_array_length(v_files) > 0 AND NULLIF(btrim(COALESCE(coa_status, '')), '') IS NULL
                             THEN 'Received' ELSE coa_status END,
           updated_at = now()
     WHERE id = p_lot_id;

    RETURN jsonb_build_object('success', true, 'files', v_files);
END;
$$;

GRANT EXECUTE ON FUNCTION public.get_oil_pressing(date, date) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_oil_lot_coa(uuid) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_oil_lot_coa(uuid, jsonb) TO anon, authenticated, service_role;

-- Pressing: every role that can read oil production today. Certificates: read with the lots,
-- change with the same roles that may update an oil lot.
INSERT INTO public.role_permissions (role_id, object_type, object_name, operation, allowed)
SELECT DISTINCT rp.role_id, 'function', m.fn, 'EXECUTE', true
FROM public.role_permissions rp
JOIN (VALUES ('get_oil_bin_batches',       'get_oil_pressing'),
             ('get_oil_stock_lots',        'get_oil_lot_coa'),
             ('update_oil_stock_lot_simple', 'set_oil_lot_coa')) AS m(src, fn) ON rp.object_name = m.src
WHERE rp.object_type = 'function' AND rp.operation = 'EXECUTE' AND rp.allowed
  AND NOT EXISTS (SELECT 1 FROM public.role_permissions x
                  WHERE x.role_id = rp.role_id AND x.object_type = 'function' AND x.object_name = m.fn AND x.operation = 'EXECUTE');

NOTIFY pgrst, 'reload schema';
