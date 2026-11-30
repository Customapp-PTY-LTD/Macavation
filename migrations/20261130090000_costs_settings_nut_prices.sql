-- ============================================================================
-- Costs settings and nut prices (MacView round 5, phase 1 of 4, 30 Nov 2026).
--
-- WHY. Mike's MacView PLAN.margins asks for cost per kg, margins and a monthly P&L. We did not record
-- what Macavation pays for nut-in-shell, or any other cost. Henry's decisions (30 Nov 2026): the nut
-- price is configurable (several sources, first one found wins), other costs are typed into a monthly
-- grid (phase 2), and margins follow the standard by-product method (phase 3).
--
-- What this adds:
--   switch   feature 'see-costs-margins' + portal_actor_sees_margins(). Every function below (and
--            in phases 2-4) checks it ON THE SERVER, not just the menu. super_user and admin always
--            have it. It is NOT switched on for any other role here: Henry is asked first (proposed:
--            Sales Exec, Shareholder). It is a separate switch from 'see-costs-prices' because
--            margins are more sensitive than prices (Palladium Manager and Procurement Lead see
--            prices but were not proposed for margins).
--   costing_settings          key/value: nut price sources (on/off + order)
--   nut_prices                contract / supplier price list / season default, price per kg,
--                             valid from/to (same rule as transport_rates: _transport_rate_status)
--   delivery_nut_prices       optional price per kg on one delivery (kernel row), final or estimated
--   cost_categories           Labour, Electricity, Packaging, Transport (other than nut collection),
--                             Maintenance, Overheads; which plants each is entered for; how each
--                             plant's share is split; the Budgets line it shares (report_metrics)
--   transfer_prices           price per kg for material sent from the kernel plant to the oil plant
--                             (oil kernel, cracker dust, kernel dust), valid from/to
--   margin_floors             lowest acceptable margin % per product (alerts, phase 4)
--   _nut_price_for_delivery   the price, which source it came from, and final/estimated
--   get_costs_settings / save_* / remove_* / set_delivery_nut_price / get_delivery_nut_cost
--   screen   feature 'costs-settings' (Finance group) for super_user and admin
--
-- NOT POSSIBLE YET (checked 30 Nov 2026): a contract price "per cultivar". No delivery records a
-- cultivar (no cultivar column or key anywhere), so a per-cultivar price could never match. Contract
-- prices are per supplier; add cultivar when intake captures it.
--
-- Nut cost of a delivery = price per kg x COALESCE(actual_wet_nis_kg, wet_nis_received_kg), the same
-- wet kg every report uses for a delivery.
--
-- Idempotent. Needs 20261127090000 (_transport_rate_status, _sast_today, _blank_null),
-- 20261128190000 (budget cost metrics), 20261128150000 (portal_actor_has_action).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Switch: who sees costs and margins.
-- ----------------------------------------------------------------------------
INSERT INTO public.features (key, name, description, is_active)
VALUES ('see-costs-margins', 'See costs and margins',
        'Switch, not a screen: this role sees nut prices, monthly costs, cost per kg, margins and the monthly P&L, and can enter them. super_user and admin always have it.', true)
ON CONFLICT (key) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description, is_active = true;

INSERT INTO public.role_features (role_id, feature_id, value)
SELECT r.id, f.id, 'true'
FROM public.roles r CROSS JOIN public.features f
WHERE f.key = 'see-costs-margins' AND r.role_name IN ('super_user', 'admin')
ON CONFLICT (role_id, feature_id) DO UPDATE SET value = 'true';

CREATE OR REPLACE FUNCTION public.portal_actor_sees_margins()
RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_actor uuid;
    v_claims jsonb;
BEGIN
    SELECT a.actor INTO v_actor FROM audit.current_actor() a;
    IF v_actor IS NULL THEN
        -- Same rule as portal_actor_sees_prices: service role / direct SQL yes, anonymous browser no.
        BEGIN
            v_claims := NULLIF(current_setting('request.jwt.claims', true), '')::jsonb;
        EXCEPTION WHEN OTHERS THEN
            v_claims := NULL;
        END;
        RETURN v_claims IS NULL OR COALESCE(v_claims ->> 'role', '') = 'service_role';
    END IF;
    RETURN EXISTS (
        SELECT 1
        FROM public.users u
        JOIN public.roles r ON r.id = u.role_id
        WHERE u.id = v_actor AND COALESCE(u.is_active, true)
          AND (r.role_name IN ('super_user', 'admin')
               OR EXISTS (SELECT 1 FROM public.role_features rf JOIN public.features f ON f.id = rf.feature_id
                          WHERE rf.role_id = r.id AND f.key = 'see-costs-margins' AND f.is_active AND rf.value = 'true')));
END;
$$;

CREATE OR REPLACE FUNCTION public._costs_actor()
RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$ SELECT a.actor FROM audit.current_actor() a LIMIT 1; $$;

-- ----------------------------------------------------------------------------
-- Tables. All read and written only through the functions below.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.costing_settings (
    key         text PRIMARY KEY,
    value       jsonb NOT NULL,
    updated_by  uuid,
    updated_at  timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.costing_settings (key, value) VALUES
    ('nut_price_sources', '[{"source":"delivery","on":true},{"source":"contract","on":true},{"source":"supplier_list","on":true},{"source":"season_default","on":true}]'::jsonb)
ON CONFLICT (key) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.nut_prices (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    kind          text NOT NULL CHECK (kind IN ('contract', 'supplier_list', 'season_default')),
    supplier_id   uuid REFERENCES public.contacts(id) ON DELETE CASCADE,
    price_per_kg  numeric(12,4) NOT NULL CHECK (price_per_kg >= 0),
    valid_from    date NOT NULL,
    valid_to      date,
    notes         text,
    is_active     boolean NOT NULL DEFAULT true,
    created_by    uuid,
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_by    uuid,
    updated_at    timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT nut_prices_dates_check CHECK (valid_to IS NULL OR valid_to >= valid_from),
    CONSTRAINT nut_prices_supplier_check CHECK ((kind = 'season_default') = (supplier_id IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_nut_prices_unique_start
    ON public.nut_prices (kind, COALESCE(supplier_id, '00000000-0000-0000-0000-000000000000'::uuid), valid_from) WHERE is_active;
CREATE INDEX IF NOT EXISTS idx_nut_prices_supplier_id ON public.nut_prices (supplier_id) WHERE is_active;

CREATE TABLE IF NOT EXISTS public.delivery_nut_prices (
    kernel_id     uuid PRIMARY KEY REFERENCES public.kernel(id) ON DELETE CASCADE,
    price_per_kg  numeric(12,4) NOT NULL CHECK (price_per_kg >= 0),
    is_final      boolean NOT NULL DEFAULT false,
    notes         text,
    set_by        uuid,
    set_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.cost_categories (
    id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    key                text NOT NULL UNIQUE CHECK (key ~ '^[a-z][a-z0-9_]{1,40}$'),
    label              text NOT NULL CHECK (length(btrim(label)) > 0),
    plants             text[] NOT NULL DEFAULT ARRAY['kernel'] CHECK (cardinality(plants) > 0 AND plants <@ ARRAY['kernel', 'oil', 'shared']),
    kernel_basis       text NOT NULL DEFAULT 'kg_cracked' CHECK (kernel_basis IN ('kg_cracked', 'kg_packed', 'kg_oil_raws', 'sales_value')),
    oil_basis          text NOT NULL DEFAULT 'kg_oil_raws' CHECK (oil_basis IN ('kg_cracked', 'kg_packed', 'kg_oil_raws', 'sales_value')),
    shared_basis       text NOT NULL DEFAULT 'sales_value' CHECK (shared_basis IN ('kg_cracked', 'kg_packed', 'kg_oil_raws', 'sales_value')),
    budget_metric_key  text REFERENCES public.report_metrics(metric_key) ON UPDATE CASCADE ON DELETE SET NULL,
    display_order      integer NOT NULL DEFAULT 100,
    is_active          boolean NOT NULL DEFAULT true,
    created_at         timestamptz NOT NULL DEFAULT now(),
    updated_by         uuid,
    updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_cost_categories_budget_metric_key ON public.cost_categories (budget_metric_key);

CREATE TABLE IF NOT EXISTS public.transfer_prices (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    material      text NOT NULL CHECK (material IN ('oil_kernel', 'cracker_dust', 'kernel_dust')),
    price_per_kg  numeric(12,4) NOT NULL CHECK (price_per_kg >= 0),
    valid_from    date NOT NULL,
    valid_to      date,
    notes         text,
    is_active     boolean NOT NULL DEFAULT true,
    created_by    uuid,
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_by    uuid,
    updated_at    timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT transfer_prices_dates_check CHECK (valid_to IS NULL OR valid_to >= valid_from)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_transfer_prices_unique_start ON public.transfer_prices (material, valid_from) WHERE is_active;

CREATE TABLE IF NOT EXISTS public.margin_floors (
    product        text PRIMARY KEY CHECK (product IN ('kernel_sound', 'kernel_butter', 'kernel_other', 'crude_oil', 'food_grade_oil', 'total')),
    min_margin_pct numeric(6,2) NOT NULL CHECK (min_margin_pct BETWEEN -100 AND 100),
    updated_by     uuid,
    updated_at     timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.costing_settings    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nut_prices          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.delivery_nut_prices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cost_categories     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.transfer_prices     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.margin_floors       ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.costing_settings, public.nut_prices, public.delivery_nut_prices, public.cost_categories,
              public.transfer_prices, public.margin_floors FROM anon, authenticated;

-- ----------------------------------------------------------------------------
-- Default cost categories, shared with the Budgets cost lines (round 4). Two new budget lines for the
-- categories Budgets did not have yet.
-- ----------------------------------------------------------------------------
INSERT INTO public.report_metrics
    (metric_key, label, admin_label, section_key, division, unit, aggregation, source_kind,
     source_args, period_types, has_target, display_order)
VALUES
    ('cost_transport_other_zar', 'Transport (other)', 'Transport, other than nut collection (budget)', 'budget', 'finance', 'zar', 'sum_over_period', 'manual', '{}'::jsonb, ARRAY['monthly'], true, 85),
    ('cost_maintenance_zar',     'Maintenance',       'Maintenance (budget)',                          'budget', 'finance', 'zar', 'sum_over_period', 'manual', '{}'::jsonb, ARRAY['monthly'], true, 87)
ON CONFLICT (metric_key) DO NOTHING;

INSERT INTO public.cost_categories (key, label, plants, kernel_basis, budget_metric_key, display_order) VALUES
    ('labour',          'Labour',                                 ARRAY['kernel', 'oil'], 'kg_cracked', 'cost_labour_zar',          10),
    ('electricity',     'Electricity',                            ARRAY['kernel', 'oil'], 'kg_cracked', 'cost_energy_zar',          20),
    ('packaging',       'Packaging',                              ARRAY['kernel', 'oil'], 'kg_packed',  'cost_packaging_zar',       30),
    ('transport_other', 'Transport (other than nut collection)', ARRAY['shared'],         'kg_cracked', 'cost_transport_other_zar', 40),
    ('maintenance',     'Maintenance',                            ARRAY['kernel', 'oil'], 'kg_cracked', 'cost_maintenance_zar',     50),
    ('overheads',       'Overheads',                              ARRAY['shared'],         'kg_cracked', 'cost_overheads_zar',       60)
ON CONFLICT (key) DO NOTHING;

-- ----------------------------------------------------------------------------
-- The nut price of one delivery: the first source (in the settings order, switched on) that has one.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._nut_price_for_delivery(p_kernel_id uuid)
RETURNS TABLE (price_per_kg numeric, source text, is_final boolean, price_id uuid, kg numeric, nut_cost_zar numeric, delivery_date date)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    k       record;
    s       jsonb;
    v_day   date;
    v_price numeric;
    v_id    uuid;
    v_final boolean;
BEGIN
    SELECT kk.id, kk.supplier_id, COALESCE(kk.actual_wet_nis_kg, kk.wet_nis_received_kg) AS kg,
           COALESCE(kk.received_date, (kk.created_at AT TIME ZONE 'Africa/Johannesburg')::date) AS day
      INTO k
      FROM public.kernel kk WHERE kk.id = p_kernel_id;
    IF NOT FOUND THEN RETURN; END IF;
    v_day := k.day;

    FOR s IN SELECT e FROM jsonb_array_elements(
                 COALESCE((SELECT value FROM public.costing_settings WHERE key = 'nut_price_sources'), '[]'::jsonb)) AS t(e)
    LOOP
        CONTINUE WHEN COALESCE((s ->> 'on')::boolean, true) IS NOT TRUE;
        v_price := NULL; v_id := NULL; v_final := false;
        IF s ->> 'source' = 'delivery' THEN
            SELECT d.price_per_kg, d.is_final INTO v_price, v_final FROM public.delivery_nut_prices d WHERE d.kernel_id = k.id;
        ELSIF s ->> 'source' IN ('contract', 'supplier_list', 'season_default') THEN
            -- Current on the delivery day; latest valid_from wins (as _transport_sheet_rate).
            SELECT n.price_per_kg, n.id INTO v_price, v_id
              FROM public.nut_prices n
             WHERE n.is_active AND n.kind = s ->> 'source'
               AND (n.kind = 'season_default' OR n.supplier_id = k.supplier_id)
               AND public._transport_rate_status(n.valid_from, n.valid_to, v_day) = 'current'
             ORDER BY n.valid_from DESC
             LIMIT 1;
        END IF;
        IF v_price IS NOT NULL THEN
            RETURN QUERY SELECT v_price, s ->> 'source', COALESCE(v_final, false), v_id, k.kg,
                                CASE WHEN k.kg IS NOT NULL THEN round(v_price * k.kg, 2) END, v_day;
            RETURN;
        END IF;
    END LOOP;
    RETURN QUERY SELECT NULL::numeric, 'none'::text, false, NULL::uuid, k.kg, NULL::numeric, v_day;
END;
$$;

-- ----------------------------------------------------------------------------
-- Read: everything on the Costs settings screen.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_costs_settings()
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_today date := public._sast_today();
BEGIN
    IF NOT public.portal_actor_sees_margins() THEN
        RETURN jsonb_build_object('success', false, 'error', 'Costs and margins need the "See costs and margins" setting.');
    END IF;
    RETURN jsonb_build_object(
        'success', true, 'today', v_today,
        'sources', COALESCE((SELECT value FROM public.costing_settings WHERE key = 'nut_price_sources'), '[]'::jsonb),
        'nut_prices', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                       'id', n.id, 'kind', n.kind, 'supplier_id', n.supplier_id,
                       'supplier_name', COALESCE(NULLIF(c.trading_name, ''), c.company_name),
                       'price_per_kg', n.price_per_kg, 'valid_from', n.valid_from, 'valid_to', n.valid_to, 'notes', n.notes,
                       'status', public._transport_rate_status(n.valid_from, n.valid_to, v_today))
                   ORDER BY n.kind, COALESCE(NULLIF(c.trading_name, ''), c.company_name) NULLS FIRST, n.valid_from DESC)
            FROM (SELECT * FROM public.nut_prices WHERE is_active ORDER BY valid_from DESC LIMIT 2000) n
            LEFT JOIN public.contacts c ON c.id = n.supplier_id), '[]'::jsonb),
        'suppliers', COALESCE((
            SELECT jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name) ORDER BY x.name)
            FROM (SELECT c.id, COALESCE(NULLIF(c.trading_name, ''), c.company_name) AS name
                  FROM public.contacts c
                  WHERE c.deleted_at IS NULL AND c.contact_type IN ('nis_supplier', 'supplier', 'both')
                  ORDER BY 2 LIMIT 1000) x), '[]'::jsonb),
        'categories', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                       'id', g.id, 'key', g.key, 'label', g.label, 'plants', to_jsonb(g.plants),
                       'kernel_basis', g.kernel_basis, 'oil_basis', g.oil_basis, 'shared_basis', g.shared_basis,
                       'budget_metric_key', g.budget_metric_key, 'display_order', g.display_order, 'is_active', g.is_active)
                   ORDER BY g.is_active DESC, g.display_order, g.label)
            FROM public.cost_categories g), '[]'::jsonb),
        'transfer_prices', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                       'id', t.id, 'material', t.material, 'price_per_kg', t.price_per_kg,
                       'valid_from', t.valid_from, 'valid_to', t.valid_to, 'notes', t.notes,
                       'status', public._transport_rate_status(t.valid_from, t.valid_to, v_today))
                   ORDER BY t.material, t.valid_from DESC)
            FROM public.transfer_prices t WHERE t.is_active), '[]'::jsonb),
        'margin_floors', COALESCE((SELECT jsonb_object_agg(m.product, m.min_margin_pct) FROM public.margin_floors m), '{}'::jsonb));
END;
$$;

-- ----------------------------------------------------------------------------
-- Saves. Every one needs the switch.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.save_nut_price_sources(p_sources jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_keys text[];
BEGIN
    IF NOT public.portal_actor_sees_margins() THEN
        RETURN jsonb_build_object('success', false, 'error', 'You do not have permission to change costs.');
    END IF;
    IF jsonb_typeof(p_sources) <> 'array' THEN
        RETURN jsonb_build_object('success', false, 'error', 'The price sources must be a list.');
    END IF;
    SELECT array_agg(e ->> 'source' ORDER BY e ->> 'source') INTO v_keys FROM jsonb_array_elements(p_sources) e;
    IF v_keys IS DISTINCT FROM ARRAY['contract', 'delivery', 'season_default', 'supplier_list'] THEN
        RETURN jsonb_build_object('success', false, 'error', 'All four price sources must be listed once.');
    END IF;
    INSERT INTO public.costing_settings (key, value, updated_by, updated_at)
    VALUES ('nut_price_sources',
            (SELECT jsonb_agg(jsonb_build_object('source', e ->> 'source', 'on', COALESCE((e ->> 'on')::boolean, true)) ORDER BY o)
             FROM jsonb_array_elements(p_sources) WITH ORDINALITY AS t(e, o)),
            public._costs_actor(), now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now();
    RETURN jsonb_build_object('success', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.save_nut_price(p_id uuid, p_kind text, p_supplier_id uuid, p_price_per_kg numeric,
                                                 p_valid_from date, p_valid_to date, p_notes text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_from date := COALESCE(p_valid_from, public._sast_today());
    v_sup  uuid := CASE WHEN p_kind = 'season_default' THEN NULL ELSE p_supplier_id END;
    v_id   uuid;
BEGIN
    IF NOT public.portal_actor_sees_margins() THEN
        RETURN jsonb_build_object('success', false, 'error', 'You do not have permission to change costs.');
    END IF;
    IF COALESCE(p_kind, '') NOT IN ('contract', 'supplier_list', 'season_default') THEN
        RETURN jsonb_build_object('success', false, 'error', 'Choose contract, supplier price list or season default.');
    END IF;
    IF p_kind <> 'season_default' AND v_sup IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'Choose the supplier.');
    END IF;
    IF p_price_per_kg IS NULL OR p_price_per_kg < 0 THEN
        RETURN jsonb_build_object('success', false, 'error', 'The price per kg must be zero or more.');
    END IF;
    IF p_valid_to IS NOT NULL AND p_valid_to < v_from THEN
        RETURN jsonb_build_object('success', false, 'error', 'Valid to cannot be before valid from.');
    END IF;
    IF EXISTS (SELECT 1 FROM public.nut_prices
               WHERE is_active AND kind = p_kind AND supplier_id IS NOT DISTINCT FROM v_sup
                 AND valid_from = v_from AND id IS DISTINCT FROM p_id) THEN
        RETURN jsonb_build_object('success', false, 'error', 'There is already a price starting on that day. Change that one instead.');
    END IF;
    IF p_id IS NULL THEN
        INSERT INTO public.nut_prices (kind, supplier_id, price_per_kg, valid_from, valid_to, notes, created_by, updated_by)
        VALUES (p_kind, v_sup, round(p_price_per_kg, 4), v_from, p_valid_to, public._blank_null(p_notes), public._costs_actor(), public._costs_actor())
        RETURNING id INTO v_id;
    ELSE
        UPDATE public.nut_prices
           SET kind = p_kind, supplier_id = v_sup, price_per_kg = round(p_price_per_kg, 4), valid_from = v_from,
               valid_to = p_valid_to, notes = public._blank_null(p_notes), updated_by = public._costs_actor(), updated_at = now()
         WHERE id = p_id AND is_active
        RETURNING id INTO v_id;
        IF v_id IS NULL THEN
            RETURN jsonb_build_object('success', false, 'error', 'That price was not found.');
        END IF;
    END IF;
    RETURN jsonb_build_object('success', true, 'id', v_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.remove_nut_price(p_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
    IF NOT public.portal_actor_sees_margins() THEN
        RETURN jsonb_build_object('success', false, 'error', 'You do not have permission to change costs.');
    END IF;
    UPDATE public.nut_prices SET is_active = false, updated_by = public._costs_actor(), updated_at = now() WHERE id = p_id AND is_active;
    RETURN jsonb_build_object('success', FOUND);
END;
$$;

CREATE OR REPLACE FUNCTION public.save_transfer_price(p_id uuid, p_material text, p_price_per_kg numeric,
                                                      p_valid_from date, p_valid_to date, p_notes text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_from date := COALESCE(p_valid_from, public._sast_today());
    v_id   uuid;
BEGIN
    IF NOT public.portal_actor_sees_margins() THEN
        RETURN jsonb_build_object('success', false, 'error', 'You do not have permission to change costs.');
    END IF;
    IF COALESCE(p_material, '') NOT IN ('oil_kernel', 'cracker_dust', 'kernel_dust') THEN
        RETURN jsonb_build_object('success', false, 'error', 'Choose the material.');
    END IF;
    IF p_price_per_kg IS NULL OR p_price_per_kg < 0 THEN
        RETURN jsonb_build_object('success', false, 'error', 'The price per kg must be zero or more.');
    END IF;
    IF p_valid_to IS NOT NULL AND p_valid_to < v_from THEN
        RETURN jsonb_build_object('success', false, 'error', 'Valid to cannot be before valid from.');
    END IF;
    IF EXISTS (SELECT 1 FROM public.transfer_prices
               WHERE is_active AND material = p_material AND valid_from = v_from AND id IS DISTINCT FROM p_id) THEN
        RETURN jsonb_build_object('success', false, 'error', 'There is already a price for that material starting on that day.');
    END IF;
    IF p_id IS NULL THEN
        INSERT INTO public.transfer_prices (material, price_per_kg, valid_from, valid_to, notes, created_by, updated_by)
        VALUES (p_material, round(p_price_per_kg, 4), v_from, p_valid_to, public._blank_null(p_notes), public._costs_actor(), public._costs_actor())
        RETURNING id INTO v_id;
    ELSE
        UPDATE public.transfer_prices
           SET material = p_material, price_per_kg = round(p_price_per_kg, 4), valid_from = v_from, valid_to = p_valid_to,
               notes = public._blank_null(p_notes), updated_by = public._costs_actor(), updated_at = now()
         WHERE id = p_id AND is_active
        RETURNING id INTO v_id;
        IF v_id IS NULL THEN
            RETURN jsonb_build_object('success', false, 'error', 'That price was not found.');
        END IF;
    END IF;
    RETURN jsonb_build_object('success', true, 'id', v_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.remove_transfer_price(p_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
    IF NOT public.portal_actor_sees_margins() THEN
        RETURN jsonb_build_object('success', false, 'error', 'You do not have permission to change costs.');
    END IF;
    UPDATE public.transfer_prices SET is_active = false, updated_by = public._costs_actor(), updated_at = now() WHERE id = p_id AND is_active;
    RETURN jsonb_build_object('success', FOUND);
END;
$$;

-- Add or change a cost category. A new one gets its own Budgets line (cost_<key>_zar) so budgets
-- and actual costs stay one list.
CREATE OR REPLACE FUNCTION public.save_cost_category(p_id uuid, p_data jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_label  text := btrim(COALESCE(p_data ->> 'label', ''));
    v_key    text;
    v_plants text[];
    v_bases  text[] := ARRAY['kg_cracked', 'kg_packed', 'kg_oil_raws', 'sales_value'];
    v_kb     text := COALESCE(p_data ->> 'kernel_basis', 'kg_cracked');
    v_ob     text := COALESCE(p_data ->> 'oil_basis', 'kg_oil_raws');
    v_sb     text := COALESCE(p_data ->> 'shared_basis', 'sales_value');
    v_metric text;
    v_id     uuid;
BEGIN
    IF NOT public.portal_actor_sees_margins() THEN
        RETURN jsonb_build_object('success', false, 'error', 'You do not have permission to change costs.');
    END IF;
    IF v_label = '' THEN
        RETURN jsonb_build_object('success', false, 'error', 'Give the category a name.');
    END IF;
    SELECT array_agg(DISTINCT x) INTO v_plants
      FROM jsonb_array_elements_text(COALESCE(p_data -> 'plants', '[]'::jsonb)) x
     WHERE x IN ('kernel', 'oil', 'shared');
    IF v_plants IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'Tick at least one plant: kernel plant, oil plant or shared.');
    END IF;
    IF NOT (v_kb = ANY (v_bases) AND v_ob = ANY (v_bases) AND v_sb = ANY (v_bases)) THEN
        RETURN jsonb_build_object('success', false, 'error', 'Unknown split rule.');
    END IF;

    IF p_id IS NULL THEN
        v_key := left(regexp_replace(lower(v_label), '[^a-z0-9]+', '_', 'g'), 30);
        v_key := btrim(v_key, '_');
        IF v_key !~ '^[a-z]' THEN v_key := 'c_' || v_key; END IF;
        WHILE EXISTS (SELECT 1 FROM public.cost_categories WHERE key = v_key) LOOP
            v_key := v_key || '_2';
        END LOOP;
        v_metric := 'cost_' || v_key || '_zar';
        INSERT INTO public.report_metrics
            (metric_key, label, admin_label, section_key, division, unit, aggregation, source_kind,
             source_args, period_types, has_target, display_order)
        VALUES (v_metric, v_label, v_label || ' (budget)', 'budget', 'finance', 'zar', 'sum_over_period', 'manual',
                '{}'::jsonb, ARRAY['monthly'], true, 95)
        ON CONFLICT (metric_key) DO NOTHING;
        INSERT INTO public.cost_categories (key, label, plants, kernel_basis, oil_basis, shared_basis, budget_metric_key, display_order, updated_by)
        VALUES (v_key, v_label, v_plants, v_kb, v_ob, v_sb, v_metric,
                COALESCE((p_data ->> 'display_order')::int, (SELECT COALESCE(max(display_order), 0) + 10 FROM public.cost_categories)),
                public._costs_actor())
        RETURNING id INTO v_id;
    ELSE
        UPDATE public.cost_categories
           SET label = v_label, plants = v_plants, kernel_basis = v_kb, oil_basis = v_ob, shared_basis = v_sb,
               display_order = COALESCE((p_data ->> 'display_order')::int, display_order),
               is_active = COALESCE((p_data ->> 'is_active')::boolean, is_active),
               updated_by = public._costs_actor(), updated_at = now()
         WHERE id = p_id
        RETURNING id, budget_metric_key INTO v_id, v_metric;
        IF v_id IS NULL THEN
            RETURN jsonb_build_object('success', false, 'error', 'That category was not found.');
        END IF;
        UPDATE public.report_metrics SET label = v_label, admin_label = v_label || ' (budget)', updated_at = now()
         WHERE metric_key = v_metric AND metric_key NOT IN
               ('cost_labour_zar', 'cost_energy_zar', 'cost_packaging_zar', 'cost_overheads_zar', 'cost_raw_material_zar');
    END IF;
    RETURN jsonb_build_object('success', true, 'id', v_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.save_margin_floor(p_product text, p_min_margin_pct numeric)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
    IF NOT public.portal_actor_sees_margins() THEN
        RETURN jsonb_build_object('success', false, 'error', 'You do not have permission to change costs.');
    END IF;
    IF COALESCE(p_product, '') NOT IN ('kernel_sound', 'kernel_butter', 'kernel_other', 'crude_oil', 'food_grade_oil', 'total') THEN
        RETURN jsonb_build_object('success', false, 'error', 'Unknown product.');
    END IF;
    IF p_min_margin_pct IS NULL THEN
        DELETE FROM public.margin_floors WHERE product = p_product;
        RETURN jsonb_build_object('success', true);
    END IF;
    IF p_min_margin_pct < -100 OR p_min_margin_pct > 100 THEN
        RETURN jsonb_build_object('success', false, 'error', 'A margin floor is a percentage between -100 and 100.');
    END IF;
    INSERT INTO public.margin_floors (product, min_margin_pct, updated_by, updated_at)
    VALUES (p_product, round(p_min_margin_pct, 2), public._costs_actor(), now())
    ON CONFLICT (product) DO UPDATE SET min_margin_pct = EXCLUDED.min_margin_pct, updated_by = EXCLUDED.updated_by, updated_at = now();
    RETURN jsonb_build_object('success', true);
END;
$$;

-- ----------------------------------------------------------------------------
-- The price on one delivery (Grower Intake / batch page). NULL price = take it off.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_delivery_nut_price(p_kernel_id uuid, p_price_per_kg numeric, p_is_final boolean, p_notes text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
    IF NOT public.portal_actor_sees_margins() THEN
        RETURN jsonb_build_object('success', false, 'error', 'You do not have permission to change nut prices.');
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.kernel WHERE id = p_kernel_id) THEN
        RETURN jsonb_build_object('success', false, 'error', 'That delivery was not found.');
    END IF;
    IF p_price_per_kg IS NULL THEN
        DELETE FROM public.delivery_nut_prices WHERE kernel_id = p_kernel_id;
        RETURN jsonb_build_object('success', true, 'cleared', true);
    END IF;
    IF p_price_per_kg < 0 THEN
        RETURN jsonb_build_object('success', false, 'error', 'The price per kg must be zero or more.');
    END IF;
    INSERT INTO public.delivery_nut_prices (kernel_id, price_per_kg, is_final, notes, set_by, set_at)
    VALUES (p_kernel_id, round(p_price_per_kg, 4), COALESCE(p_is_final, false), public._blank_null(p_notes), public._costs_actor(), now())
    ON CONFLICT (kernel_id) DO UPDATE
        SET price_per_kg = EXCLUDED.price_per_kg, is_final = EXCLUDED.is_final, notes = EXCLUDED.notes,
            set_by = EXCLUDED.set_by, set_at = now();
    RETURN jsonb_build_object('success', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.get_delivery_nut_cost(p_kernel_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    r record;
    d record;
BEGIN
    IF NOT public.portal_actor_sees_margins() THEN
        RETURN jsonb_build_object('success', false, 'hidden', true);
    END IF;
    SELECT * INTO r FROM public._nut_price_for_delivery(p_kernel_id);
    SELECT * INTO d FROM public.delivery_nut_prices WHERE kernel_id = p_kernel_id;
    RETURN jsonb_build_object(
        'success', true,
        'price_per_kg', r.price_per_kg, 'source', COALESCE(r.source, 'none'), 'is_final', COALESCE(r.is_final, false),
        'kg', r.kg, 'nut_cost_zar', r.nut_cost_zar, 'delivery_date', r.delivery_date,
        'delivery_price', CASE WHEN d.kernel_id IS NOT NULL THEN jsonb_build_object(
            'price_per_kg', d.price_per_kg, 'is_final', d.is_final, 'notes', d.notes, 'set_at', d.set_at) END);
END;
$$;

-- ----------------------------------------------------------------------------
-- Screen + grants. Only super_user and admin until Henry confirms the proposed roles.
-- ----------------------------------------------------------------------------
INSERT INTO public.features (key, name, description, is_active)
VALUES ('costs-settings', 'Costs settings',
        'Nut prices (contract, supplier price list, season default) and where each delivery''s price comes from, cost categories, how shared costs are split, transfer prices to the oil plant and margin floors.', true)
ON CONFLICT (key) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description, is_active = true;

INSERT INTO public.role_features (role_id, feature_id, value)
SELECT r.id, f.id, 'true'
FROM public.roles r CROSS JOIN public.features f
WHERE f.key = 'costs-settings' AND r.role_name IN ('super_user', 'admin')
ON CONFLICT (role_id, feature_id) DO UPDATE SET value = 'true';

REVOKE ALL ON FUNCTION public._nut_price_for_delivery(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._costs_actor() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.portal_actor_sees_margins() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_costs_settings() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_nut_price_sources(jsonb) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_nut_price(uuid, text, uuid, numeric, date, date, text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.remove_nut_price(uuid) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_transfer_price(uuid, text, numeric, date, date, text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.remove_transfer_price(uuid) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_cost_category(uuid, jsonb) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_margin_floor(text, numeric) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_delivery_nut_price(uuid, numeric, boolean, text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_delivery_nut_cost(uuid) TO anon, authenticated, service_role;

-- API layer (role_permissions): every role that has the screen, plus every role that can open a
-- delivery (the delivery price box calls get_delivery_nut_cost; the function itself answers
-- "hidden" unless the caller has the switch).
INSERT INTO public.role_permissions (role_id, object_type, object_name, operation, allowed)
SELECT DISTINCT rf.role_id, 'function', fn, 'EXECUTE', true
FROM public.role_features rf JOIN public.features f ON f.id = rf.feature_id
CROSS JOIN unnest(ARRAY['get_costs_settings', 'save_nut_price_sources', 'save_nut_price', 'remove_nut_price',
                        'save_transfer_price', 'remove_transfer_price', 'save_cost_category', 'save_margin_floor',
                        'set_delivery_nut_price', 'get_delivery_nut_cost', 'portal_actor_sees_margins']) AS fn
WHERE f.key IN ('costs-settings', 'see-costs-margins') AND rf.value = 'true'
  AND NOT EXISTS (SELECT 1 FROM public.role_permissions x
                  WHERE x.role_id = rf.role_id AND x.object_type = 'function' AND x.object_name = fn AND x.operation = 'EXECUTE');

INSERT INTO public.role_permissions (role_id, object_type, object_name, operation, allowed)
SELECT DISTINCT rp.role_id, 'function', 'get_delivery_nut_cost', 'EXECUTE', true
FROM public.role_permissions rp
WHERE rp.object_type = 'function' AND rp.object_name = 'save_kernel_delivery' AND rp.allowed
  AND NOT EXISTS (SELECT 1 FROM public.role_permissions x
                  WHERE x.role_id = rp.role_id AND x.object_type = 'function' AND x.object_name = 'get_delivery_nut_cost' AND x.operation = 'EXECUTE');

NOTIFY pgrst, 'reload schema';
