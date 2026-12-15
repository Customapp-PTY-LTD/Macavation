-- ============================================================================
-- Kernel plant -> oil plant transfers, with the 10 t oil kernel alert (Henry, 13 + 15 Dec 2026)
-- ============================================================================
-- Mike (11 Dec): cracker dust, oil kernel and sometimes butter go to the oil plant; butter sent is
-- classed as oil kernel. Each transfer is documented and weighed at both ends, in kg.
-- Henry (13 Dec): alert only for oil-grade macs (oil kernel), to Mike and Henry, can be switched off,
-- amount changeable in settings, start at 10 t. Butter-to-oil price configurable, start at the oil
-- kernel transfer price.
--
-- What was there: nothing tracked oil kernel waiting at the kernel plant. Own oil kernel reached the
-- oil plant as an ordinary oil delivery (supplier "Macavation"). Production records oil kernel on the
-- job card (job_card_data.waste_oil_kernel_kg) and on the daily production page, but neither has
-- been filled in reliably since November 2026 (dev: daily = 0 for Nov/Dec; 1 job card with 20 kg).
--
-- What this adds:
--   kernel_oil_transfers      one row per load: weighed out at the kernel plant (kg_out), weighed in
--                             at the oil plant (kg_in). Weigh-in creates the oil plant delivery row
--                             (public.oil, intake_data.source = 'kernel_plant_transfer'), so oil raw
--                             stock (_oil_raw_flows) picks it up with no change, and it goes through
--                             the oil plant's normal lab step (status awaiting_test).
--   Butter sent               booked out of the batch's packed stock (adjust_kernel_stock_on_hand,
--                             the row tagged oil_transfer) and weighed in as oil kernel.
--   Waiting at kernel plant   per material: last count + oil kernel on job cards packed since the
--                             count - kg sent since the count. Shown part by part on the screen.
--   Alert                     costing_settings 'oil_transfer_alert' {on, threshold_kg, user_ids}.
--                             When waiting oil kernel >= threshold: My Day task 'oil_transfer_due'
--                             (switch task-oil-transfer-due) + the open-task WhatsApp to the chosen
--                             people. Closes itself when the pile drops below. Checked hourly and
--                             after every count / send.
--   Weigh-in task             'oil_transfer_receive' for the oil plant (switch task-oil-transfer-receive).
--   Costing                   butter sent to oil is credited to the kernel plant (and charged to the
--                             oil plant) like oil kernel, at costing_settings 'butter_to_oil_price'
--                             ({mode:'oil_kernel'} = the oil kernel transfer price that day, or
--                             {mode:'fixed', price_per_kg}). The stock row that books it out is left
--                             out of "kg packed", so the month the butter was made does not change.
--                             Oil kernel and cracker dust credits are unchanged (daily production kg).
--   Actions                   oil_transfer.send (kernel plant), oil_transfer.receive (oil plant).
--
-- Down: DROP the functions below, the cron job 'oil-transfer-alert-check', TABLE kernel_oil_transfers,
-- the settings rows, actions and features; re-run 20261130130000's _cost_month / _cost_batches_month.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Table
-- ----------------------------------------------------------------------------
CREATE SEQUENCE IF NOT EXISTS public.kernel_oil_transfer_no_seq;

CREATE TABLE IF NOT EXISTS public.kernel_oil_transfers (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    transfer_no   text NOT NULL UNIQUE DEFAULT ('KT-' || lpad(nextval('public.kernel_oil_transfer_no_seq')::text, 4, '0')),
    material      text NOT NULL CHECK (material IN ('oil_kernel', 'cracker_dust', 'butter')),
    kernel_id     uuid REFERENCES public.kernel(id),
    style         text,
    sent_on       date NOT NULL,
    kg_out        numeric(12,2) NOT NULL CHECK (kg_out > 0),
    note          text,
    sent_by       uuid,
    sent_by_name  text,
    sent_at       timestamptz NOT NULL DEFAULT now(),
    received_on   date,
    kg_in         numeric(12,2) CHECK (kg_in IS NULL OR kg_in > 0),
    grade         text CHECK (grade IS NULL OR grade IN ('crude', 'food_grade')),
    oil_id        uuid,
    received_by   uuid,
    received_by_name text,
    received_at   timestamptz,
    cancelled_at  timestamptz,
    cancelled_by  uuid,
    CHECK ((material = 'butter') = (kernel_id IS NOT NULL AND style IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_kernel_oil_transfers_sent_on ON public.kernel_oil_transfers (sent_on);
ALTER TABLE public.kernel_oil_transfers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.kernel_oil_transfers FROM anon, authenticated;

-- ----------------------------------------------------------------------------
-- 2. Settings, actions, task switches
-- ----------------------------------------------------------------------------
INSERT INTO public.costing_settings (key, value) VALUES
    ('oil_transfer_alert', jsonb_build_object('on', true, 'threshold_kg', 10000,
        'user_ids', COALESCE((SELECT jsonb_agg(u.id ORDER BY u.first_name) FROM public.users u LEFT JOIN public.roles r ON r.id = u.role_id
                              WHERE u.is_active AND (lower(u.email) = 'mike@macavation.co.za'
                                                     OR (u.first_name = 'Henry' AND r.role_name = 'super_user'))), '[]'::jsonb))),
    ('butter_to_oil_price', '{"mode": "oil_kernel"}'::jsonb),
    ('oil_waiting_count', jsonb_build_object('date', (now() AT TIME ZONE 'Africa/Johannesburg')::date,
        'oil_kernel_kg', 0, 'cracker_dust_kg', 0, 'by_name', 'Starting point (nothing counted yet)'))
ON CONFLICT (key) DO NOTHING;

INSERT INTO public.actions (key, module, label, description) VALUES
    ('oil_transfer.send', 'Oil plant transfers', 'Send to the oil plant',
     'Record oil kernel, cracker dust or butter weighed out to the oil plant, and count what is waiting.'),
    ('oil_transfer.receive', 'Oil plant transfers', 'Weigh in at the oil plant',
     'Weigh in a load from the kernel plant; it becomes an oil plant delivery.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO public.role_actions (role_id, action_id, value)
SELECT r.id, a.id, 'true'
FROM public.actions a JOIN public.roles r ON
     (a.key = 'oil_transfer.send'    AND r.role_name IN ('super_user', 'admin', 'Procurement Lead', 'Production Manager', 'Factory Manager'))
  OR (a.key = 'oil_transfer.receive' AND r.role_name IN ('super_user', 'admin', 'Procurement Lead', 'Quality Assurance', 'Factory Manager'))
ON CONFLICT (role_id, action_id) DO UPDATE SET value = 'true';

INSERT INTO public.features (key, name, description, is_active) VALUES
    ('task-oil-transfer-due', 'Tasks: oil kernel ready for the oil plant',
     'Gets a My Day task when oil kernel waiting at the kernel plant reaches the amount in Costs settings > Transfer prices.', true),
    ('task-oil-transfer-receive', 'Tasks: weigh in a kernel plant load',
     'Gets a My Day task when the kernel plant sends a load to the oil plant.', true)
ON CONFLICT (key) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description, is_active = true;

INSERT INTO public.role_features (role_id, feature_id, value)
SELECT r.id, f.id, 'true'
FROM public.features f JOIN public.roles r ON
     (f.key = 'task-oil-transfer-due'     AND r.role_name IN ('Procurement Lead', 'super_user'))
  OR (f.key = 'task-oil-transfer-receive' AND r.role_name IN ('Procurement Lead', 'Quality Assurance'))
ON CONFLICT (role_id, feature_id) DO UPDATE SET value = 'true';

-- ----------------------------------------------------------------------------
-- 3. Helpers
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._ot_num(p jsonb, p_key text)
RETURNS numeric
LANGUAGE sql IMMUTABLE
AS $$
    SELECT CASE WHEN (p ->> p_key) ~ '^\s*-?[0-9]+(\.[0-9]+)?\s*$' THEN (p ->> p_key)::numeric END;
$$;

-- What is waiting at the kernel plant, part by part.
CREATE OR REPLACE FUNCTION public._oil_waiting()
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_c     jsonb := COALESCE((SELECT value FROM public.costing_settings WHERE key = 'oil_waiting_count'), '{}'::jsonb);
    v_d     date  := COALESCE(NULLIF(v_c ->> 'date', '')::date, '2000-01-01'::date);
    v_jc    numeric;
    v_jc_n  int;
    v_s_ok  numeric;
    v_s_cd  numeric;
    v_ok    numeric;
    v_cd    numeric;
BEGIN
    -- Oil kernel on job cards of batches packed after the count day.
    SELECT COALESCE(SUM(public._ot_num(k.job_card_data, 'waste_oil_kernel_kg')), 0),
           count(*) FILTER (WHERE public._ot_num(k.job_card_data, 'waste_oil_kernel_kg') > 0)
      INTO v_jc, v_jc_n
    FROM public.kernel k
    WHERE k.is_active AND jsonb_typeof(k.job_card_data) = 'object'
      AND (k.job_card_data ->> 'packing_completion_date') ~ '^\d{4}-\d{2}-\d{2}'
      AND left(k.job_card_data ->> 'packing_completion_date', 10)::date > v_d;

    -- Sent after the count day (butter comes out of packed stock, not this pile).
    SELECT COALESCE(SUM(kg_out) FILTER (WHERE material = 'oil_kernel'), 0),
           COALESCE(SUM(kg_out) FILTER (WHERE material = 'cracker_dust'), 0)
      INTO v_s_ok, v_s_cd
    FROM public.kernel_oil_transfers
    WHERE cancelled_at IS NULL
      AND CASE WHEN (v_c ->> 'at') IS NOT NULL THEN sent_at >= (v_c ->> 'at')::timestamptz   -- sent after the count was typed
               ELSE sent_on > v_d END;

    v_ok := COALESCE(public._ot_num(v_c, 'oil_kernel_kg'), 0) + v_jc - v_s_ok;
    v_cd := COALESCE(public._ot_num(v_c, 'cracker_dust_kg'), 0) - v_s_cd;
    RETURN jsonb_build_object(
        'count_date', v_d, 'count_by', v_c ->> 'by_name', 'count_at', v_c ->> 'at',
        'oil_kernel', jsonb_build_object('count_kg', COALESCE(public._ot_num(v_c, 'oil_kernel_kg'), 0),
                                         'job_cards_kg', v_jc, 'job_cards', v_jc_n, 'sent_kg', v_s_ok,
                                         'waiting_kg', GREATEST(v_ok, 0), 'below_zero', v_ok < 0),
        'cracker_dust', jsonb_build_object('count_kg', COALESCE(public._ot_num(v_c, 'cracker_dust_kg'), 0),
                                           'sent_kg', v_s_cd, 'waiting_kg', GREATEST(v_cd, 0), 'below_zero', v_cd < 0));
END;
$$;

-- Alert: open / refresh / close the task; WhatsApp the chosen people once when it opens.
CREATE OR REPLACE FUNCTION public._oil_transfer_alert_check(p_nudge boolean DEFAULT true)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions
AS $$
DECLARE
    v_set   jsonb := COALESCE((SELECT value FROM public.costing_settings WHERE key = 'oil_transfer_alert'), '{}'::jsonb);
    v_on    boolean := COALESCE((v_set ->> 'on')::boolean, false);
    v_thr   numeric := COALESCE(public._ot_num(v_set, 'threshold_kg'), 10000);
    v_w     numeric := (public._oil_waiting() #>> '{oil_kernel,waiting_kg}')::numeric;
    v_open  boolean;
    v_task  uuid;
    v_key   text;
    v_base  text;
    v_u     record;
    v_n     int := 0;
BEGIN
    IF NOT v_on OR v_w < v_thr THEN
        PERFORM public._close_tasks('oil_transfer_due', 'oil-transfer-due');
        RETURN jsonb_build_object('alert', false, 'waiting_kg', v_w, 'threshold_kg', v_thr, 'on', v_on);
    END IF;

    v_open := EXISTS (SELECT 1 FROM public.workflow_tasks WHERE kind = 'oil_transfer_due' AND dedupe_key = 'oil-transfer-due'
                      AND status NOT IN ('completed', 'dismissed'));
    v_task := public._open_task('oil_transfer_due', 'oil-transfer-due',
        'Send oil kernel to the oil plant · ' || public._fmt_tonnes(v_w) || ' t waiting',
        public._fmt_num2(v_w) || ' kg oil kernel is waiting at the kernel plant (alert at ' || public._fmt_num2(v_thr)
        || ' kg). Record the load on Oil raw materials > From kernel plant.', NULL, NULL);

    IF p_nudge AND NOT v_open THEN
        BEGIN
            SELECT decrypted_secret INTO v_key  FROM vault.decrypted_secrets WHERE name = 'wa_cron_service_role_key';
            SELECT decrypted_secret INTO v_base FROM vault.decrypted_secrets WHERE name = 'wa_cron_functions_base_url';
            IF COALESCE(v_key, '') <> '' AND COALESCE(v_base, '') LIKE 'https://%' THEN
                FOR v_u IN
                    SELECT x.user_id FROM public.open_task_reminder_recipients() x
                    WHERE x.user_id IN (SELECT (j #>> '{}')::uuid FROM jsonb_array_elements(COALESCE(v_set -> 'user_ids', '[]'::jsonb)) j)
                LOOP
                    PERFORM net.http_post(
                        url     := rtrim(v_base, '/') || '/send-task-reminder-whatsapp',
                        headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key),
                        body    := jsonb_build_object('user_id', v_u.user_id));
                    v_n := v_n + 1;
                END LOOP;
            END IF;
        EXCEPTION WHEN OTHERS THEN
            RAISE WARNING '_oil_transfer_alert_check WhatsApp failed: %', SQLERRM;
        END;
    END IF;
    RETURN jsonb_build_object('alert', true, 'waiting_kg', v_w, 'threshold_kg', v_thr, 'on', v_on,
                              'task_id', v_task, 'new', NOT v_open, 'whatsapp', v_n);
END;
$$;

CREATE OR REPLACE FUNCTION public._ot_user_name(p_user_id uuid)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
    SELECT COALESCE(NULLIF(btrim(COALESCE(u.first_name, '') || ' ' || COALESCE(u.last_name, '')), ''), u.email)
    FROM public.users u WHERE u.id = p_user_id;
$$;

-- Butter price per kg sent to the oil plant on a day (NULL = no price).
CREATE OR REPLACE FUNCTION public._butter_to_oil_price(p_day date)
RETURNS numeric
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v jsonb := COALESCE((SELECT value FROM public.costing_settings WHERE key = 'butter_to_oil_price'), '{"mode":"oil_kernel"}'::jsonb);
BEGIN
    IF v ->> 'mode' = 'fixed' THEN
        RETURN public._ot_num(v, 'price_per_kg');
    END IF;
    RETURN (SELECT tp.price_per_kg FROM public.transfer_prices tp
            WHERE tp.is_active AND tp.material = 'oil_kernel'
              AND public._transport_rate_status(tp.valid_from, tp.valid_to, p_day) = 'current'
            ORDER BY tp.valid_from DESC LIMIT 1);
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. Screen data
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_oil_transfers(p_limit int DEFAULT 60)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_can_send boolean := public.portal_actor_can('oil_transfer.send');
    v_can_recv boolean := public.portal_actor_can('oil_transfer.receive');
    v_set      jsonb := COALESCE((SELECT value FROM public.costing_settings WHERE key = 'oil_transfer_alert'), '{}'::jsonb);
BEGIN
    IF NOT (v_can_send OR v_can_recv OR public.portal_actor_can('oil.edit')) THEN
        RETURN jsonb_build_object('success', false, 'error', 'You do not have access to oil plant transfers.', 'denied', true);
    END IF;
    RETURN jsonb_build_object(
        'success', true,
        'today', public._sast_today(),
        'can_send', v_can_send, 'can_receive', v_can_recv,
        'waiting', public._oil_waiting(),
        'alert', jsonb_build_object('on', COALESCE((v_set ->> 'on')::boolean, false),
                                    'threshold_kg', COALESCE(public._ot_num(v_set, 'threshold_kg'), 10000),
                                    'people', COALESCE((SELECT jsonb_agg(public._ot_user_name((j #>> '{}')::uuid))
                                                        FROM jsonb_array_elements(COALESCE(v_set -> 'user_ids', '[]'::jsonb)) j), '[]'::jsonb)),
        'rows', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', t.id, 'no', t.transfer_no, 'material', t.material, 'style', t.style,
                'batch', b.batch_id, 'sent_on', t.sent_on, 'kg_out', t.kg_out, 'note', t.note, 'sent_by', t.sent_by_name,
                'received_on', t.received_on, 'kg_in', t.kg_in, 'grade', t.grade, 'received_by', t.received_by_name,
                'oil_batch', o.batch_id, 'cancelled', t.cancelled_at IS NOT NULL) ORDER BY t.sent_on DESC, t.transfer_no DESC)
            FROM (SELECT * FROM public.kernel_oil_transfers ORDER BY sent_on DESC, transfer_no DESC LIMIT GREATEST(COALESCE(p_limit, 60), 1)) t
            LEFT JOIN public.kernel k ON k.id = t.kernel_id
            LEFT JOIN public.batches b ON b.id = k.batch_id
            LEFT JOIN public.oil o ON o.id = t.oil_id), '[]'::jsonb),
        -- Batches with butter in stock, for "Send butter".
        'butter', CASE WHEN v_can_send THEN COALESCE((
            SELECT jsonb_agg(jsonb_build_object('kernel_id', x.id, 'batch', x.batch, 'style', s.key, 'kg', round((s.value)::numeric, 2))
                             ORDER BY x.batch, s.key)
            FROM (SELECT k.id, b.batch_id AS batch,
                         public.get_batch_remaining_by_style(k.id, public.kernel_packing_yield_by_style(k.packing_data)) AS rem
                  FROM public.kernel k JOIN public.batches b ON b.id = k.batch_id
                  WHERE k.is_active AND k.status IN ('complete', 'dispatch', 'qa') AND jsonb_typeof(k.packing_data) = 'array') x
            CROSS JOIN LATERAL jsonb_each_text(COALESCE(x.rem, '{}'::jsonb)) s
            WHERE s.key IN ('7/8', 'Butter High Oil', 'Butter Low Oil') AND s.value ~ '^[0-9.]+$' AND s.value::numeric > 0), '[]'::jsonb)
            ELSE '[]'::jsonb END);
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. Actions
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.send_to_oil_plant(p_material text, p_kg numeric, p_sent_on date DEFAULT NULL,
                                                    p_kernel_id uuid DEFAULT NULL, p_style text DEFAULT NULL,
                                                    p_note text DEFAULT NULL, p_user_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_day  date := COALESCE(p_sent_on, public._sast_today());
    v_note text := NULLIF(left(btrim(COALESCE(p_note, '')), 300), '');
    v_kg   numeric := round(COALESCE(p_kg, 0), 2);
    v_rem  numeric;
    v_adj  jsonb;
    t      public.kernel_oil_transfers;
BEGIN
    IF NOT public.portal_actor_can('oil_transfer.send') THEN
        RETURN jsonb_build_object('success', false, 'error', 'You cannot send loads to the oil plant.');
    END IF;
    IF p_material NOT IN ('oil_kernel', 'cracker_dust', 'butter') THEN
        RETURN jsonb_build_object('success', false, 'error', 'Choose oil kernel, cracker dust or butter.');
    END IF;
    IF v_kg <= 0 THEN
        RETURN jsonb_build_object('success', false, 'error', 'Type the kg weighed out (more than 0).');
    END IF;
    IF v_day > public._sast_today() OR v_day < public._sast_today() - 60 THEN
        RETURN jsonb_build_object('success', false, 'error', 'The date must be today or in the last 60 days.');
    END IF;

    IF p_material = 'butter' THEN
        IF p_kernel_id IS NULL OR p_style NOT IN ('7/8', 'Butter High Oil', 'Butter Low Oil') THEN
            RETURN jsonb_build_object('success', false, 'error', 'Choose the batch and butter style.');
        END IF;
        SELECT (public.get_batch_remaining_by_style(k.id, public.kernel_packing_yield_by_style(k.packing_data)) ->> p_style)::numeric
          INTO v_rem FROM public.kernel k WHERE k.id = p_kernel_id AND k.is_active;
        IF COALESCE(v_rem, 0) < v_kg THEN
            RETURN jsonb_build_object('success', false, 'error',
                'That batch has only ' || public._fmt_num2(COALESCE(v_rem, 0)) || ' kg of ' || p_style || ' in stock.');
        END IF;
    ELSE
        p_kernel_id := NULL; p_style := NULL;
    END IF;

    INSERT INTO public.kernel_oil_transfers (material, kernel_id, style, sent_on, kg_out, note, sent_by, sent_by_name)
    VALUES (p_material, p_kernel_id, p_style, v_day, v_kg, v_note, p_user_id, public._ot_user_name(p_user_id))
    RETURNING * INTO t;

    IF p_material = 'butter' THEN
        v_adj := public.adjust_kernel_stock_on_hand(p_kernel_id, p_style, -v_kg, 0, 'Sent to the oil plant (' || t.transfer_no || ')');
        IF NOT COALESCE((v_adj ->> 'success')::boolean, false) THEN
            RAISE EXCEPTION 'Stock could not be booked out: %', v_adj ->> 'error';
        END IF;
        -- Tag the stock row so costing does not read it as butter "made" this month.
        UPDATE public.kernel
           SET packing_data = jsonb_set(packing_data, ARRAY[(jsonb_array_length(packing_data) - 1)::text],
                                        packing_data -> (jsonb_array_length(packing_data) - 1)
                                        || jsonb_build_object('oil_transfer', true, 'oil_transfer_id', t.id, 'date', v_day))
         WHERE id = p_kernel_id;
    END IF;

    PERFORM public._open_task('oil_transfer_receive', 'oil-transfer:' || t.id,
        'Weigh in ' || t.transfer_no || ' · ' || public._fmt_num2(v_kg) || ' kg '
            || CASE p_material WHEN 'oil_kernel' THEN 'oil kernel' WHEN 'cracker_dust' THEN 'cracker dust' ELSE 'butter (' || p_style || ')' END,
        'Sent from the kernel plant on ' || public._fmt_day(v_day) || COALESCE(' by ' || t.sent_by_name, '')
            || '. Weigh it in on Oil raw materials > From kernel plant.' || COALESCE(' Note: ' || v_note, ''), NULL, NULL);
    PERFORM public._oil_transfer_alert_check(true);
    RETURN jsonb_build_object('success', true, 'id', t.id, 'no', t.transfer_no);
EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('success', false, 'error', SQLERRM);
END;
$$;

CREATE OR REPLACE FUNCTION public.receive_oil_transfer(p_id uuid, p_kg_in numeric, p_received_on date DEFAULT NULL,
                                                       p_grade text DEFAULT NULL, p_user_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    t      public.kernel_oil_transfers;
    v_day  date := COALESCE(p_received_on, public._sast_today());
    v_kg   numeric := round(COALESCE(p_kg_in, 0), 2);
    v_type text;
    v_r    jsonb;
    v_oil  uuid;
BEGIN
    IF NOT public.portal_actor_can('oil_transfer.receive') THEN
        RETURN jsonb_build_object('success', false, 'error', 'You cannot weigh in loads at the oil plant.');
    END IF;
    SELECT * INTO t FROM public.kernel_oil_transfers WHERE id = p_id FOR UPDATE;
    IF t.id IS NULL OR t.cancelled_at IS NOT NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'Transfer not found.');
    END IF;
    IF t.kg_in IS NOT NULL THEN
        RETURN jsonb_build_object('success', false, 'error', t.transfer_no || ' is already weighed in.');
    END IF;
    IF v_kg <= 0 THEN
        RETURN jsonb_build_object('success', false, 'error', 'Type the kg weighed in (more than 0).');
    END IF;
    IF v_day < t.sent_on OR v_day > public._sast_today() THEN
        RETURN jsonb_build_object('success', false, 'error', 'The weigh-in date must be between the send date and today.');
    END IF;
    v_type := CASE WHEN t.material = 'cracker_dust' THEN 'cracker_dust' ELSE 'oil_kernel' END;
    IF v_type = 'oil_kernel' AND COALESCE(p_grade, '') NOT IN ('crude', 'food_grade') THEN
        RETURN jsonb_build_object('success', false, 'error', 'Choose crude or food grade.');
    END IF;

    v_r := public.upsert_oil_batch(
        p_batch_id := t.transfer_no, p_production_date := v_day, p_status := 'awaiting_test',
        p_intake_data := jsonb_build_object(
            'date_received', v_day, 'supplier', 'Macavation', 'supplier_details', 'Macavation',
            'product_type', v_type, 'grade', CASE WHEN v_type = 'oil_kernel' THEN p_grade END,
            'quantity_kg', v_kg, 'carton_bulk_bags', 1, 'reference', t.transfer_no,
            'delivery_note_ref', t.transfer_no, 'delivery_note_reference', t.transfer_no,
            'source', 'kernel_plant_transfer', 'kernel_oil_transfer_id', t.id, 'kg_out', t.kg_out,
            'description', CASE t.material WHEN 'butter' THEN 'Butter (' || t.style || ') from the kernel plant'
                                           ELSE 'From the kernel plant' END),
        p_created_by := p_user_id, p_updated_by := p_user_id);
    IF NOT COALESCE((v_r ->> 'success')::boolean, false) THEN
        RETURN jsonb_build_object('success', false, 'error', COALESCE(v_r ->> 'error', 'The oil delivery could not be saved.'));
    END IF;
    v_oil := (v_r ->> 'id')::uuid;

    UPDATE public.kernel_oil_transfers
       SET kg_in = v_kg, received_on = v_day, grade = CASE WHEN v_type = 'oil_kernel' THEN p_grade END, oil_id = v_oil,
           received_by = p_user_id, received_by_name = public._ot_user_name(p_user_id), received_at = now()
     WHERE id = t.id;
    PERFORM public._close_tasks('oil_transfer_receive', 'oil-transfer:' || t.id);
    RETURN jsonb_build_object('success', true, 'oil_id', v_oil, 'difference_kg', v_kg - t.kg_out);
END;
$$;

-- Undo a send that was never weighed in (puts butter back in the batch's stock).
CREATE OR REPLACE FUNCTION public.cancel_oil_transfer(p_id uuid, p_user_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    t     public.kernel_oil_transfers;
    v_adj jsonb;
BEGIN
    IF NOT public.portal_actor_can('oil_transfer.send') THEN
        RETURN jsonb_build_object('success', false, 'error', 'You cannot change oil plant transfers.');
    END IF;
    SELECT * INTO t FROM public.kernel_oil_transfers WHERE id = p_id FOR UPDATE;
    IF t.id IS NULL OR t.cancelled_at IS NOT NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'Transfer not found.');
    END IF;
    IF t.kg_in IS NOT NULL THEN
        RETURN jsonb_build_object('success', false, 'error', t.transfer_no || ' is already weighed in at the oil plant, so it cannot be undone here.');
    END IF;
    UPDATE public.kernel_oil_transfers SET cancelled_at = now(), cancelled_by = p_user_id WHERE id = t.id;
    IF t.material = 'butter' THEN
        v_adj := public.adjust_kernel_stock_on_hand(t.kernel_id, t.style, t.kg_out, 0, 'Undo: ' || t.transfer_no || ' not sent to the oil plant');
        IF NOT COALESCE((v_adj ->> 'success')::boolean, false) THEN
            RAISE EXCEPTION 'Stock could not be put back: %', v_adj ->> 'error';
        END IF;
        UPDATE public.kernel
           SET packing_data = jsonb_set(packing_data, ARRAY[(jsonb_array_length(packing_data) - 1)::text],
                                        packing_data -> (jsonb_array_length(packing_data) - 1)
                                        || jsonb_build_object('oil_transfer', true, 'oil_transfer_id', t.id, 'date', t.sent_on))
         WHERE id = t.kernel_id;
    END IF;
    PERFORM public._close_tasks('oil_transfer_receive', 'oil-transfer:' || t.id);
    PERFORM public._oil_transfer_alert_check(true);
    RETURN jsonb_build_object('success', true);
EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('success', false, 'error', SQLERRM);
END;
$$;

-- Count what is waiting at the kernel plant now (resets the starting point).
CREATE OR REPLACE FUNCTION public.save_oil_waiting_count(p_oil_kernel_kg numeric, p_cracker_dust_kg numeric, p_user_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
    IF NOT public.portal_actor_can('oil_transfer.send') THEN
        RETURN jsonb_build_object('success', false, 'error', 'You cannot count oil kernel at the kernel plant.');
    END IF;
    IF COALESCE(p_oil_kernel_kg, -1) < 0 OR COALESCE(p_cracker_dust_kg, -1) < 0 THEN
        RETURN jsonb_build_object('success', false, 'error', 'Type both amounts in kg (0 or more).');
    END IF;
    INSERT INTO public.costing_settings (key, value, updated_by, updated_at)
    VALUES ('oil_waiting_count', jsonb_build_object('date', public._sast_today(), 'oil_kernel_kg', round(p_oil_kernel_kg, 2),
                                                    'cracker_dust_kg', round(p_cracker_dust_kg, 2), 'by_name', public._ot_user_name(p_user_id),
                                                    'at', now()), p_user_id, now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now();
    RETURN jsonb_build_object('success', true, 'alert', public._oil_transfer_alert_check(true));
END;
$$;

-- Costs settings: the alert and the butter price.
CREATE OR REPLACE FUNCTION public.get_oil_transfer_settings()
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
BEGIN
    IF NOT public.portal_actor_sees_margins() THEN
        RETURN jsonb_build_object('success', false, 'error', 'Not allowed.', 'denied', true);
    END IF;
    RETURN jsonb_build_object(
        'success', true,
        'alert', COALESCE((SELECT value FROM public.costing_settings WHERE key = 'oil_transfer_alert'), '{}'::jsonb),
        'butter', COALESCE((SELECT value FROM public.costing_settings WHERE key = 'butter_to_oil_price'), '{"mode":"oil_kernel"}'::jsonb),
        'oil_kernel_price_today', (SELECT tp.price_per_kg FROM public.transfer_prices tp
                                   WHERE tp.is_active AND tp.material = 'oil_kernel'
                                     AND public._transport_rate_status(tp.valid_from, tp.valid_to, public._sast_today()) = 'current'
                                   ORDER BY tp.valid_from DESC LIMIT 1),
        'waiting', public._oil_waiting(),
        -- People who can be alerted: active, with a verified WhatsApp number.
        'people', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', u.id, 'name', public._ot_user_name(u.id),
                                                                'role', COALESCE(r.role_name, u.role)) ORDER BY u.first_name, u.last_name)
                            FROM public.users u LEFT JOIN public.roles r ON r.id = u.role_id
                            WHERE u.is_active AND NULLIF(btrim(u.whatsapp_phone), '') IS NOT NULL
                              AND u.whatsapp_phone_verified_at IS NOT NULL), '[]'::jsonb));
END;
$$;

CREATE OR REPLACE FUNCTION public.save_oil_transfer_settings(p_alert jsonb, p_butter jsonb, p_user_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_thr   numeric := public._ot_num(p_alert, 'threshold_kg');
    v_ids   jsonb;
    v_mode  text := COALESCE(p_butter ->> 'mode', 'oil_kernel');
    v_price numeric := public._ot_num(p_butter, 'price_per_kg');
BEGIN
    IF NOT public.portal_actor_can('costs.edit') THEN
        RETURN jsonb_build_object('success', false, 'error', 'You cannot change cost settings.');
    END IF;
    IF v_thr IS NULL OR v_thr < 500 OR v_thr > 200000 THEN
        RETURN jsonb_build_object('success', false, 'error', 'The alert amount must be between 0.5 t and 200 t.');
    END IF;
    SELECT COALESCE(jsonb_agg(DISTINCT u.id), '[]'::jsonb) INTO v_ids
    FROM jsonb_array_elements_text(COALESCE(p_alert -> 'user_ids', '[]'::jsonb)) j
    JOIN public.users u ON u.id::text = j AND u.is_active;
    IF v_mode NOT IN ('oil_kernel', 'fixed') OR (v_mode = 'fixed' AND (v_price IS NULL OR v_price < 0)) THEN
        RETURN jsonb_build_object('success', false, 'error', 'Type the butter price per kg, or use the oil kernel price.');
    END IF;
    INSERT INTO public.costing_settings (key, value, updated_by, updated_at) VALUES
        ('oil_transfer_alert', jsonb_build_object('on', COALESCE((p_alert ->> 'on')::boolean, false), 'threshold_kg', round(v_thr), 'user_ids', v_ids), p_user_id, now()),
        ('butter_to_oil_price', CASE WHEN v_mode = 'fixed' THEN jsonb_build_object('mode', 'fixed', 'price_per_kg', round(v_price, 4))
                                     ELSE '{"mode":"oil_kernel"}'::jsonb END, p_user_id, now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now();
    -- The task (and so the open-task WhatsApp) reaches people by role: switch it on for each chosen person's role.
    INSERT INTO public.role_features (role_id, feature_id, value)
    SELECT DISTINCT u.role_id, f.id, 'true'
    FROM jsonb_array_elements_text(v_ids) j JOIN public.users u ON u.id::text = j
    JOIN public.features f ON f.key = 'task-oil-transfer-due'
    WHERE u.role_id IS NOT NULL
    ON CONFLICT (role_id, feature_id) DO UPDATE SET value = 'true';
    RETURN jsonb_build_object('success', true, 'alert', public._oil_transfer_alert_check(true));
END;
$$;

-- Hourly check (a job card or a setting can tip it over without anyone sending).
CREATE OR REPLACE FUNCTION public.cron_oil_transfer_alert_check()
RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path = public
AS $$ SELECT public._oil_transfer_alert_check(true); $$;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
        PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'oil-transfer-alert-check';
        PERFORM cron.schedule('oil-transfer-alert-check', '20 * * * *', 'SELECT public.cron_oil_transfer_alert_check()');
    END IF;
END $$;


-- ----------------------------------------------------------------------------
-- 6. Costing: butter sent to oil (copies of 20261130130000, two marked changes each)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._cost_batches_month(p_from date, p_to date)
RETURNS TABLE (kernel_id uuid, batch text, supplier text, cracked_kg numeric, packed jsonb, packed_kg numeric,
               nut_cost_zar numeric, transport_zar numeric, nut_source text, nut_final boolean, nut_missing boolean,
               received_kg numeric, cracked_total_kg numeric, recognised_zar numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
    WITH crd AS (
        SELECT k.id AS kid, public.kernel_day_date(e) AS d, public.kernel_day_kg(e) AS kg
        FROM public.kernel k
        CROSS JOIN LATERAL jsonb_array_elements(
            CASE WHEN jsonb_typeof(k.cracking_data) = 'array' THEN k.cracking_data ELSE '[]'::jsonb END) e
        WHERE k.is_active
    ), cr AS (
        SELECT kid, SUM(kg) FILTER (WHERE d BETWEEN p_from AND p_to) AS kg_m, SUM(kg) AS kg_all
        FROM crd GROUP BY kid
    ), pkd AS (
        SELECT k.id AS kid, public._cost_style_product(ys.key) AS product,
               CASE WHEN jsonb_typeof(ys.value) = 'number' THEN ys.value::text::numeric END AS kg
        FROM public.kernel k
        CROSS JOIN LATERAL jsonb_array_elements(
            CASE WHEN jsonb_typeof(k.packing_data) = 'array' THEN k.packing_data ELSE '[]'::jsonb END) e
        CROSS JOIN LATERAL jsonb_each(COALESCE(public.kernel_packing_yield_by_style(jsonb_build_array(e)), '{}'::jsonb)) ys
        WHERE k.is_active AND public.kernel_day_date(e) BETWEEN p_from AND p_to
          AND NOT COALESCE((e ->> 'oil_transfer')::boolean, false)   -- butter booked out to the oil plant (20261215101000)
    ), pk AS (
        SELECT kid, jsonb_object_agg(product, kg) AS packed, SUM(kg) AS kg
        FROM (SELECT kid, product, SUM(kg) AS kg FROM pkd WHERE kg IS NOT NULL GROUP BY 1, 2 HAVING SUM(kg) <> 0) x
        GROUP BY kid
    ), ids AS (
        SELECT kid FROM cr WHERE COALESCE(kg_m, 0) <> 0
        UNION
        SELECT kid FROM pk
    )
    SELECT k.id, b.batch_id::text, k.grower_name::text, COALESCE(cr.kg_m, 0), COALESCE(pk.packed, '{}'::jsonb), COALESCE(pk.kg, 0),
           np.nut_cost_zar, tr.zar, np.source, np.is_final, np.price_per_kg IS NULL, np.kg, COALESCE(cr.kg_all, 0),
           CASE WHEN GREATEST(COALESCE(np.kg, 0), COALESCE(cr.kg_all, 0)) > 0
                THEN (COALESCE(np.nut_cost_zar, 0) + COALESCE(tr.zar, 0)) * COALESCE(cr.kg_m, 0)
                     / GREATEST(COALESCE(np.kg, 0), COALESCE(cr.kg_all, 0))
                ELSE 0 END
    FROM ids
    JOIN public.kernel k ON k.id = ids.kid
    JOIN public.batches b ON b.id = k.batch_id
    LEFT JOIN cr ON cr.kid = k.id
    LEFT JOIN pk ON pk.kid = k.id
    CROSS JOIN LATERAL public._nut_price_for_delivery(k.id) np
    CROSS JOIN LATERAL (
        SELECT CASE WHEN (k.intake_data #>> '{delivery,transport,rate_zar}') ~ '^\s*[0-9]+(\.[0-9]+)?\s*$'
                    THEN NULLIF((k.intake_data #>> '{delivery,transport,rate_zar}')::numeric, 0) END AS zar) tr
    LIMIT 2000;
$$;

CREATE OR REPLACE FUNCTION public._cost_month(p_month date)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_from  date := date_trunc('month', p_month)::date;
    v_to    date := (date_trunc('month', p_month) + interval '1 month - 1 day')::date;
    v_in    jsonb;
    v_out   jsonb;
    v_sales jsonb;
    v_prod  jsonb := '[]'::jsonb;
    v_main  numeric;
    v_cred  numeric;
    v_marg  numeric;
    v_kcpk  numeric;
    v_ocpk  numeric;
    pr      text;
    v_kg    numeric;
    v_val   numeric;
    v_made  numeric;
    v_cpk   numeric;
BEGIN
    SELECT COALESCE(jsonb_object_agg(x.product, jsonb_build_object('kg', x.kg, 'value', x.value)), '{}'::jsonb)
      INTO v_sales
      FROM (SELECT l.product, SUM(l.kg) AS kg, SUM(l.value) AS value FROM public._cost_sales_lines(v_from, v_to) l GROUP BY l.product) x;

    v_in := jsonb_build_object(
        'batches', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                        'kernel_id', b.kernel_id, 'batch', b.batch, 'cracked_kg', b.cracked_kg, 'packed_kg', b.packed_kg,
                        'packed', b.packed, 'recognised_zar', b.recognised_zar, 'nut_missing', b.nut_missing, 'nut_final', b.nut_final))
                     FROM public._cost_batches_month(v_from, v_to) b), '[]'::jsonb),
        'costs', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                        'category', c.label, 'plant', m.plant, 'amount', m.amount_zar,
                        'basis', CASE m.plant WHEN 'kernel' THEN c.kernel_basis WHEN 'oil' THEN c.oil_basis ELSE c.shared_basis END))
                     FROM public.monthly_costs m JOIN public.cost_categories c ON c.id = m.category_id
                     WHERE m.month = v_from), '[]'::jsonb),
        'sales', v_sales,
        'transfers', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('material', t.material, 'kg', t.kg, 'value', t.value, 'priced', t.unpriced_kg = 0))
            FROM (
                SELECT x.material, SUM(x.kg) AS kg, SUM(x.kg * COALESCE(tp.price_per_kg, 0)) AS value,
                       SUM(CASE WHEN tp.price_per_kg IS NULL THEN x.kg ELSE 0 END) AS unpriced_kg
                FROM (
                    SELECT d.production_date AS day, 'oil_kernel'::text AS material, COALESCE(d.oil_kernel_kg, 0) AS kg
                    FROM public.data_production_daily d WHERE d.production_date BETWEEN v_from AND v_to
                    UNION ALL
                    SELECT d.production_date, 'cracker_dust', COALESCE(d.cracker_dust_kg, 0)
                    FROM public.data_production_daily d WHERE d.production_date BETWEEN v_from AND v_to
                    UNION ALL
                    -- Butter sent to the oil plant (20261215101000), at the butter-to-oil price.
                    SELECT t.sent_on, 'butter', t.kg_out
                    FROM public.kernel_oil_transfers t
                    WHERE t.material = 'butter' AND t.cancelled_at IS NULL AND t.sent_on BETWEEN v_from AND v_to
                ) x
                LEFT JOIN LATERAL (
                    SELECT public._butter_to_oil_price(x.day) AS price_per_kg WHERE x.material = 'butter'
                    UNION ALL
                    (SELECT tp.price_per_kg FROM public.transfer_prices tp
                    WHERE x.material <> 'butter' AND tp.is_active AND tp.material = x.material
                      AND public._transport_rate_status(tp.valid_from, tp.valid_to, x.day) = 'current'
                    ORDER BY tp.valid_from DESC LIMIT 1)) tp ON true
                WHERE x.kg > 0
                GROUP BY x.material) t), '[]'::jsonb),
        'oil_out', jsonb_build_object(
            'crude_oil', (SELECT COALESCE(SUM(l.kilograms), 0) FROM public.oil_stock_lots l
                          WHERE l.counterparty_type IS NULL AND l.grade = 'Cosmetic' AND l.manufacture_date BETWEEN v_from AND v_to),
            'food_grade_oil', (SELECT COALESCE(SUM(l.kilograms), 0) FROM public.oil_stock_lots l
                               WHERE l.counterparty_type IS NULL AND l.grade = 'Food grade' AND l.manufacture_date BETWEEN v_from AND v_to)));

    v_out := public._cost_allocate(v_in);
    v_kcpk := (v_out #>> '{kernel,cost_per_kg}')::numeric;
    v_ocpk := (v_out #>> '{oil,cost_per_kg}')::numeric;

    FOREACH pr IN ARRAY ARRAY['kernel_sound', 'kernel_butter', 'kernel_other', 'shell', 'crude_oil', 'food_grade_oil', 'oil_unclassified', 'protein', 'cake', 'oil_other'] LOOP
        v_kg  := (v_sales #>> ARRAY[pr, 'kg'])::numeric;
        v_val := (v_sales #>> ARRAY[pr, 'value'])::numeric;
        v_made := CASE
            WHEN pr LIKE 'kernel\_%' THEN (SELECT SUM(COALESCE((b #>> ARRAY['packed', pr])::numeric, 0)) FROM jsonb_array_elements(v_out -> 'batches') b)
            WHEN pr = 'crude_oil' THEN (v_out #>> '{oil,crude_kg}')::numeric
            WHEN pr = 'food_grade_oil' THEN (v_out #>> '{oil,food_grade_kg}')::numeric
        END;
        v_cpk := CASE WHEN pr LIKE 'kernel\_%' THEN v_kcpk WHEN pr IN ('crude_oil', 'food_grade_oil', 'oil_unclassified') THEN v_ocpk END;
        v_prod := v_prod || jsonb_build_object(
            'product', pr, 'byproduct', pr IN ('shell', 'protein', 'cake', 'oil_other'),
            'made_kg', v_made, 'sold_kg', v_kg, 'sales_zar', v_val, 'cost_per_kg', v_cpk);
    END LOOP;

    v_main := COALESCE((v_sales #>> '{kernel_sound,value}')::numeric, 0) + COALESCE((v_sales #>> '{kernel_butter,value}')::numeric, 0)
            + COALESCE((v_sales #>> '{kernel_other,value}')::numeric, 0) + COALESCE((v_sales #>> '{crude_oil,value}')::numeric, 0)
            + COALESCE((v_sales #>> '{food_grade_oil,value}')::numeric, 0) + COALESCE((v_sales #>> '{oil_unclassified,value}')::numeric, 0);
    v_cred := (v_out #>> '{kernel,shell_credit_zar}')::numeric + (v_out #>> '{oil,byproduct_credit_zar}')::numeric;
    v_marg := v_main - (v_out ->> 'nut_zar')::numeric - (v_out ->> 'plant_zar')::numeric + v_cred;

    RETURN v_out || jsonb_build_object(
        'month', v_from,
        'products', v_prod,
        'costs', v_in -> 'costs',
        'transfers', v_in -> 'transfers',
        'pnl', jsonb_build_object(
            'sales_zar', v_main,
            'nut_zar', (v_out ->> 'nut_zar')::numeric,
            'plant_zar', (v_out ->> 'plant_zar')::numeric,
            'shell_credit_zar', (v_out #>> '{kernel,shell_credit_zar}')::numeric,
            'oil_byproduct_credit_zar', (v_out #>> '{oil,byproduct_credit_zar}')::numeric,
            'credits_zar', v_cred,
            'margin_zar', v_marg,
            'margin_pct', CASE WHEN v_main > 0 THEN round(v_marg / v_main * 100, 1) END));
END;
$$;

-- ----------------------------------------------------------------------------
-- 7. Grants
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public._oil_waiting() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._oil_transfer_alert_check(boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._butter_to_oil_price(date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._ot_user_name(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cron_oil_transfer_alert_check() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._cost_batches_month(date, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._cost_month(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_oil_transfers(int) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.send_to_oil_plant(text, numeric, date, uuid, text, text, uuid) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.receive_oil_transfer(uuid, numeric, date, text, uuid) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cancel_oil_transfer(uuid, uuid) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_oil_waiting_count(numeric, numeric, uuid) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_oil_transfer_settings() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_oil_transfer_settings(jsonb, jsonb, uuid) TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
