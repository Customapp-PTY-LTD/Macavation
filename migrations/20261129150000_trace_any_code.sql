-- ============================================================================
-- Trace any code (Mike's MacView, round 4 item C1, 28 Nov 2026).
--
-- WHY. Find a batch only searches batch numbers / growers. Mike wants ONE box: type a code from
-- anywhere on the floor or the paperwork and see the whole chain, back to the supplier delivery and
-- forward to the customer, with a PDF "trace pack" for audits and recalls.
--
-- trace_any_code(p_code) works out which batch(es) a code belongs to and returns, per batch, the chain:
--   delivery (delivery note, consignment, transporter, bags) -> silo bags and silo runs -> cracking
--   days -> packing / job card (sound + butter kernel by style, waste) -> shell lots -> dispatch orders
--   (customer, PO, delivery note, invoice numbers) -> invoice request status.
--
-- Codes it resolves (checked against the dev schema 28 Nov 2026):
--   batch number (any spacing: BN 32.26.03, Bn 32 26 03, 32.26.03), kernel id, delivery note ref,
--   consignment ref, silo run id (8+ characters of it), shell lot number, dispatch order id (8+ chars),
--   dispatch invoice / PO / delivery note number, sales invoice number.
-- It cannot resolve kernel lot or pallet codes: no such code is stored anywhere (stock_items is empty,
-- dispatch pallets is only a count). Oil batches are not traced here.
--
-- NO rand values are returned (no prices, values or transport cost), so the function needs no
-- price gate. At most 8 batches are returned (total_matches says how many matched).
-- Read-only; nothing is applied until a human runs this file.
-- ============================================================================

CREATE OR REPLACE FUNCTION public._trace_norm(p text)
RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = public
AS $$ SELECT NULLIF(upper(regexp_replace(COALESCE(p, ''), '[^A-Za-z0-9]', '', 'g')), '') $$;

CREATE OR REPLACE FUNCTION public.trace_any_code(p_code text)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_raw   text := btrim(COALESCE(p_code, ''));
    v_n     text := public._trace_norm(p_code);
    v_hex   text := lower(btrim(COALESCE(p_code, '')));
    v_isid  boolean;
    v_total integer;
    v_chains jsonb;
BEGIN
    IF v_n IS NULL OR length(v_n) < 2 THEN
        RETURN jsonb_build_object('success', false, 'error', 'Type at least 2 characters of a code.');
    END IF;
    v_isid := v_hex ~ '^[0-9a-f-]{8,36}$';

    WITH ord AS (
        -- dispatch orders reached by an order / invoice / PO / delivery note code or a sales invoice
        SELECT o.id AS oid, 'Dispatch order' AS kind, COALESCE(o.invoice_reference, o.po_reference, left(o.id::text, 8)) AS label
        FROM kernel_dispatch_orders o
        WHERE v_isid AND o.id::text LIKE v_hex || '%'
        UNION ALL
        SELECT o.id, 'Dispatch invoice', o.invoice_reference FROM kernel_dispatch_orders o
        WHERE public._trace_norm(o.invoice_reference) = v_n
        UNION ALL
        SELECT o.id, 'Dispatch PO', o.po_reference FROM kernel_dispatch_orders o
        WHERE public._trace_norm(o.po_reference) = v_n
        UNION ALL
        SELECT o.id, 'Dispatch delivery note', o.record->>'delivery_note_number' FROM kernel_dispatch_orders o
        WHERE public._trace_norm(o.record->>'delivery_note_number') = v_n
        UNION ALL
        SELECT s.dispatch_order_id, 'Sales invoice', s.invoice_number FROM data_kernel_sales_lines s
        WHERE s.dispatch_order_id IS NOT NULL AND public._trace_norm(s.invoice_number) = v_n
    ),
    m AS (
        SELECT k.id AS kid, 'Batch number' AS kind, b.batch_id AS label
        FROM kernel k JOIN batches b ON b.id = k.batch_id
        WHERE k.is_active AND public._trace_norm(b.batch_id) IN (v_n, 'BN' || v_n)
        UNION ALL
        SELECT k.id, 'Batch (kernel id)', b.batch_id
        FROM kernel k JOIN batches b ON b.id = k.batch_id
        WHERE k.is_active AND v_isid AND k.id::text = v_hex
        UNION ALL
        SELECT k.id, 'Delivery note', k.intake_data #>> '{delivery,transport,delivery_note_ref}'
        FROM kernel k
        WHERE k.is_active AND public._trace_norm(k.intake_data #>> '{delivery,transport,delivery_note_ref}') = v_n
        UNION ALL
        SELECT k.id, 'Consignment', k.intake_data #>> '{delivery,transport,consignment_ref}'
        FROM kernel k
        WHERE k.is_active AND public._trace_norm(k.intake_data #>> '{delivery,transport,consignment_ref}') = v_n
        UNION ALL
        -- silo run: by the bags drawn into it ...
        SELECT a.kernel_id, 'Silo run', 'Silo ' || r.silo_number || ' run ' || left(r.id::text, 8)
        FROM silo_runs r
        JOIN silo_run_bags rb ON rb.run_id = r.id
        JOIN silo_allocations a ON a.id = rb.allocation_id
        WHERE v_isid AND r.id::text LIKE v_hex || '%'
        UNION ALL
        -- ... and by the batch numbers written on the run (older runs have no bag rows)
        SELECT k.id, 'Silo run', 'Silo ' || r.silo_number || ' run ' || left(r.id::text, 8)
        FROM silo_runs r
        JOIN batches b ON EXISTS (
            SELECT 1 FROM unnest(regexp_split_to_array(COALESCE(r.batch_numbers, ''), '\s*[,;/]\s*')) t
            WHERE public._trace_norm(t) = public._trace_norm(b.batch_id))
        JOIN kernel k ON k.batch_id = b.id AND k.is_active
        WHERE v_isid AND r.id::text LIKE v_hex || '%'
        UNION ALL
        SELECT k.id, 'Shell lot', l.lot_number
        FROM shell_stock_lot l
        JOIN batches b ON public._trace_norm(b.batch_id) = public._trace_norm(l.source_batch_number)
        JOIN kernel k ON k.batch_id = b.id AND k.is_active
        WHERE public._trace_norm(l.lot_number) = v_n
        UNION ALL
        SELECT k.id, ord.kind, ord.label
        FROM ord
        JOIN kernel_dispatch_orders o ON o.id = ord.oid
        CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(o.lines) = 'array' THEN o.lines ELSE '[]'::jsonb END) e
        JOIN batches b ON TRUE
        JOIN kernel k ON k.batch_id = b.id AND k.is_active
        WHERE e->>'kernel_id' = k.id::text
           OR (public._trace_norm(e->>'batch_number') IS NOT NULL
               AND public._trace_norm(e->>'batch_number') = public._trace_norm(b.batch_id))
    ),
    hit AS (
        SELECT kid, jsonb_agg(DISTINCT jsonb_build_object('kind', kind, 'value', label)) AS matched
        FROM m GROUP BY kid
    ),
    pick AS (
        SELECT h.kid, h.matched FROM hit h JOIN kernel k ON k.id = h.kid
        ORDER BY k.received_date DESC NULLS LAST, k.id
        LIMIT 8
    )
    SELECT (SELECT count(*) FROM hit),
           COALESCE(jsonb_agg(jsonb_build_object(
        'kernel_id', k.id,
        'batch_number', b.batch_id,
        'grower_name', k.grower_name,
        'status', k.status,
        'received_date', k.received_date,
        'nis_kg', COALESCE(k.actual_wet_nis_kg, k.wet_nis_received_kg),
        'matched', p.matched,
        'delivery', jsonb_build_object(
            'delivery_note_ref', k.intake_data #>> '{delivery,transport,delivery_note_ref}',
            'consignment_ref', k.intake_data #>> '{delivery,transport,consignment_ref}',
            'transporter', k.intake_data #>> '{delivery,transport,transporter_name}',
            'bags', CASE WHEN jsonb_typeof(k.intake_data #> '{delivery,bags}') = 'array'
                         THEN jsonb_array_length(k.intake_data #> '{delivery,bags}') END,
            'moisture_pct', k.intake_data #>> '{ziplock_sample,moisture_result}'),
        'silo_bags', (
            SELECT COALESCE(jsonb_agg(jsonb_build_object('silo_number', g.silo_number, 'status', g.status,
                                                         'bags', g.bags, 'kg', g.kg) ORDER BY g.silo_number), '[]'::jsonb)
            FROM (SELECT a.silo_number, a.status, count(*) AS bags, sum(a.weight_kg) AS kg
                  FROM silo_allocations a WHERE a.kernel_id = k.id GROUP BY a.silo_number, a.status) g),
        'silo_runs', (
            SELECT COALESCE(jsonb_agg(jsonb_build_object('run_id', r.id, 'silo_number', r.silo_number,
                       'opened_at', r.opened_at, 'closed_at', r.closed_at, 'volume_kg', r.volume_kg)
                       ORDER BY r.opened_at), '[]'::jsonb)
            FROM (SELECT r2.* FROM silo_runs r2
                  WHERE r2.id IN (SELECT rb.run_id FROM silo_run_bags rb JOIN silo_allocations a ON a.id = rb.allocation_id
                                  WHERE a.kernel_id = k.id)
                     OR EXISTS (SELECT 1 FROM unnest(regexp_split_to_array(COALESCE(r2.batch_numbers, ''), '\s*[,;/]\s*')) t
                                WHERE public._trace_norm(t) = public._trace_norm(b.batch_id))
                  ORDER BY r2.opened_at LIMIT 40) r),
        'cracking', (
            SELECT COALESCE(jsonb_agg(jsonb_build_object('date', c.e->>'date', 'silo_number', c.e->>'silo_number',
                       'kg', COALESCE(NULLIF(c.e->>'total_output', ''), NULLIF(c.e->>'volume_cracked', ''))) ORDER BY c.e->>'date'), '[]'::jsonb)
            FROM (SELECT e FROM jsonb_array_elements(CASE WHEN jsonb_typeof(k.cracking_data) = 'array' THEN k.cracking_data ELSE '[]'::jsonb END) e
                  WHERE NULLIF(e->>'date', '') IS NOT NULL LIMIT 60) c),
        'packing', jsonb_build_object(
            'start', k.job_card_data->'packing_start_date',
            'completed', k.job_card_data->'packing_completion_date',
            'best_before', k.job_card_data->'best_before_date',
            'sound_kg', k.job_card_data->'sound_kernel_total_kg',
            'sound_cartons', k.job_card_data->'sound_kernel_total_cartons',
            'sound_styles', k.job_card_data->'sound_kernel_styles',
            'butter_kg', k.job_card_data->'butter_grade_total_kg',
            'butter_cartons', k.job_card_data->'butter_grade_total_cartons',
            'butter_styles', k.job_card_data->'butter_grade_styles',
            'waste_shell_kg', k.job_card_data->'waste_shell_kg',
            'waste_compost_kg', k.job_card_data->'waste_compost_kg',
            'waste_oil_kernel_kg', k.job_card_data->'waste_oil_kernel_kg',
            'mass_balance_pct', k.job_card_data->'mass_balance_percentage',
            'approved', k.jobcard_approved),
        'shell_lots', (
            SELECT COALESCE(jsonb_agg(jsonb_build_object('lot_number', l.lot_number, 'kg', l.quantity_kg, 'status', l.status)
                       ORDER BY l.lot_number), '[]'::jsonb)
            FROM (SELECT * FROM shell_stock_lot l2
                  WHERE public._trace_norm(l2.source_batch_number) = public._trace_norm(b.batch_id) LIMIT 20) l),
        'dispatches', (
            SELECT COALESCE(jsonb_agg(jsonb_build_object(
                       'order_id', o.id, 'customer', o.buyer_name, 'status', o.status,
                       'dispatched_at', o.dispatched_at, 'delivery_date', o.delivery_date,
                       'po_reference', o.po_reference, 'invoice_reference', o.invoice_reference,
                       'delivery_note', o.record->>'delivery_note_number',
                       'transport_company', COALESCE(o.transport_company, o.record->>'transport_company'),
                       'pallets', o.pallets,
                       'sales_invoices', (SELECT COALESCE(jsonb_agg(DISTINCT s.invoice_number), '[]'::jsonb)
                                          FROM data_kernel_sales_lines s
                                          WHERE s.dispatch_order_id = o.id AND NULLIF(s.invoice_number, '') IS NOT NULL),
                       'lines', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                                     'style', le.e->>'style', 'cartons', le.e->>'cartons', 'kg', le.e->>'quantity_kg')), '[]'::jsonb)
                                 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(o.lines) = 'array' THEN o.lines ELSE '[]'::jsonb END) le(e)
                                 WHERE public.kernel_production_history_dispatch_line_matches(le.e, k.id, k.batch_id, b.batch_id))
                   ) ORDER BY COALESCE(o.dispatched_at, o.created_at)), '[]'::jsonb)
            FROM (SELECT o2.* FROM kernel_dispatch_orders o2
                  WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(o2.lines) = 'array' THEN o2.lines ELSE '[]'::jsonb END) x
                                WHERE public.kernel_production_history_dispatch_line_matches(x, k.id, k.batch_id, b.batch_id))
                  ORDER BY COALESCE(o2.dispatched_at, o2.created_at) LIMIT 40) o),
        'invoice', (SELECT jsonb_build_object('requested_at', q.requested_at, 'invoiced_at', q.invoiced_at,
                                              'invoice_ref', q.invoice_ref, 'legacy', q.legacy)
                    FROM kernel_invoice_requests q WHERE q.kernel_id = k.id AND q.cancelled_at IS NULL)
    ) ORDER BY k.received_date DESC NULLS LAST), '[]'::jsonb)
    INTO v_total, v_chains
    FROM pick p
    JOIN kernel k ON k.id = p.kid
    JOIN batches b ON b.id = k.batch_id;

    RETURN jsonb_build_object('success', true, 'code', v_raw, 'total_matches', COALESCE(v_total, 0),
                              'truncated', COALESCE(v_total, 0) > 8, 'chains', COALESCE(v_chains, '[]'::jsonb),
                              'generated_at', now());
END;
$$;

REVOKE ALL ON FUNCTION public._trace_norm(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trace_any_code(text) TO anon, authenticated, service_role;

-- Every role that can open Find a batch may trace (the same rows the batch page already shows).
INSERT INTO public.role_permissions (role_id, object_type, object_name, operation, allowed)
SELECT DISTINCT rf.role_id, 'function', 'trace_any_code', 'EXECUTE', true
FROM public.role_features rf JOIN public.features f ON f.id = rf.feature_id
WHERE f.key = 'batch-journey' AND rf.value::text IN ('true', '"true"')
  AND NOT EXISTS (SELECT 1 FROM public.role_permissions x
                  WHERE x.role_id = rf.role_id AND x.object_type = 'function'
                    AND x.object_name = 'trace_any_code' AND x.operation = 'EXECUTE');

NOTIFY pgrst, 'reload schema';
