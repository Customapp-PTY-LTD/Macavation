-- ============================================================================
-- Edit rights: archive a batch, costs, Team & roles, oil (2 Dec 2026, fix 5).
--
-- WHY. A live test found read-only people changing things. Mike's MacView role model: Shareholder /
-- Director is read-only; Sales Exec edits only sales; Team & roles is for admins; costs are edited by
-- Procurement (Mike) and admins. Here the button was often the only check, and the write functions
-- are granted to every role with no role check:
--   * Jon (Shareholder) could Archive any kernel batch (deactivate_kernel_batch had no check).
--   * Jon and Pete (Sales Exec) could change Costs settings and Monthly costs: the server only
--     checked "See costs and margins", the same switch as looking.
--   * Sales Exec and Shareholder had User & access (admin-grid) with Add user / Add role / Customize
--     modules, Sales Exec also admin.users.manage, and the role functions had no actor check.
--   * Pete and Jon had every oil edit button on the five oil screens.
--
-- What this adds:
--   portal_actor_can(key)   the server gate. A portal call (X-User-Id) -> portal_actor_has_action(key)
--                           (super_user / admin always, others by role_actions). No actor: the same rule
--                           as portal_actor_sees_margins - service role / direct SQL yes (cron, the ERP
--                           integration, migrations), an anonymous browser call no.
--   actions  kernel.batch.archive  super_user, admin, Procurement Lead, Production Manager, Factory Manager
--            costs.edit            super_user, admin, Procurement Lead
--            oil.edit              Oil receiving, stockholding, pressing, finished goods: every role with
--                                  any of the four oil plant screens except Sales Exec and Shareholder
--                                  (DEV 2 Dec 2026: super_user, admin, Procurement Lead, Quality Assurance)
--            oil.sales.edit        Oil sales / dispatch: every role with oil-dispatch-grid except
--                                  Shareholder (DEV: super_user, admin, Procurement Lead, Quality
--                                  Assurance, Sales Exec)
--   Team & roles  admin-grid (screen) and admin.users.manage taken off Sales Exec and Shareholder (only
--                 those rows). A trigger on roles / role_features / role_actions / role_permissions /
--                 features / actions refuses any change unless the actor has admin.users.manage
--                 (super_user, admin, Procurement Lead). This covers every function that writes those
--                 tables in one place: create_role_simple, update_role_simple, deactivate_role,
--                 create_role_feature_simple, update_role_feature_simple, delete_role_feature_simple,
--                 delete_role_feature_for_role, create_role_action_simple, delete_role_action_simple,
--                 delete_role_action_for_role, create_role_permission_simple, update_role_permission_simple,
--                 delete_role_permission_simple, create_feature_simple, update_feature_simple,
--                 delete_feature_simple. One exception: Kernel pipeline settings lets kernel_settings.edit
--                 roles switch "Edit batch number" (grower_intake.edit_batch_number) per role, as today.
--                 Users: create_user_simple (when it sets a role), update_user_simple, deactivate_user,
--                 delete_user_hard check admin.users.manage inside the function.
--   Function checks (CREATE OR REPLACE with the full current body, copied from the newest migration that
--   defines it; each was compared with pg_get_functiondef on DEV, identical):
--     deactivate_kernel_batch                         kernel.batch.archive
--     save_nut_price_sources, save_nut_price, remove_nut_price, save_transfer_price,
--     remove_transfer_price, save_cost_category, save_margin_floor, set_delivery_nut_price,
--     save_monthly_costs                              costs.edit (after the existing see-margins check)
--     deactivate_supplier_intake_oil_batch, delete_oil_bin_batch, void_oil_cake_movement,
--     update_oil_stock_lot_simple, deactivate_oil_stock_lot      oil.edit
--     create_oil_dispatch_order, save_oil_dispatch_record         oil.sales.edit
--   The actor overloads of update_oil_stock_lot_simple, deactivate_oil_stock_lot and
--   create_oil_dispatch_order (20260816090100) call the originals, so they are covered too.
--
-- NOT covered on the server (hidden in the portal only; follow-up): the other oil writes - upsert_oil_batch
-- (New delivery / Quick stock entry), record_supplier_intake_ffa_bulk, release to production,
-- save_oil_raw_count, save_oil_daily_recipe, set_oil_raw_materials_settings, the oil / protein bin batch
-- functions, save_oil_cake_movement, create_oil_stock_lot_simple, set_oil_dispatch_transport.
--
-- Idempotent. Needs 20261128150000 (portal_actor_has_action), 20261130090000 / 110000 (costs).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. The gate.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.portal_actor_can(p_key text)
RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_actor  uuid;
    v_claims jsonb;
BEGIN
    SELECT a.actor INTO v_actor FROM audit.current_actor() a;
    IF v_actor IS NULL THEN
        -- Same rule as portal_actor_sees_margins: service role / direct SQL yes, anonymous browser no.
        BEGIN
            v_claims := NULLIF(current_setting('request.jwt.claims', true), '')::jsonb;
        EXCEPTION WHEN OTHERS THEN
            v_claims := NULL;
        END;
        RETURN v_claims IS NULL OR COALESCE(v_claims ->> 'role', '') = 'service_role';
    END IF;
    RETURN public.portal_actor_has_action(p_key);
END;
$$;

COMMENT ON FUNCTION public.portal_actor_can(text) IS
    'Server-side action gate for portal writes: the caller (audit.current_actor) holds action p_key '
    '(super_user / admin always, see portal_actor_has_action). No actor: service role / direct SQL yes, anon no.';

REVOKE ALL ON FUNCTION public.portal_actor_can(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.portal_actor_can(text) TO service_role;

-- ----------------------------------------------------------------------------
-- 2. Actions and who has them. (Rows go in before the trigger in section 4 exists.)
-- ----------------------------------------------------------------------------
INSERT INTO public.actions (key, module, label, description) VALUES
    ('kernel.batch.archive', 'Kernel', 'Archive a kernel batch', 'Send a kernel batch to the archive (Batch overview, Receiving, Production, Finished goods).'),
    ('costs.edit', 'Finance', 'Change costs', 'Change Costs settings (nut prices, cost categories, transfer prices, margin floors), Monthly costs and a delivery''s nut price. Looking needs "See costs and margins".'),
    ('oil.edit', 'Oil', 'Change oil stock', 'Oil Receiving, Stockholding, Pressing and Finished goods: new deliveries, FFA, moves, counts, recipes, bin batches, oil cake, stock lots.'),
    ('oil.sales.edit', 'Oil', 'Oil sales and dispatch', 'Send oil and protein to dispatch, and Save & dispatch an order.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO public.role_actions (role_id, action_id, value)
SELECT r.id, a.id, 'true'
FROM public.roles r CROSS JOIN public.actions a
WHERE a.key = 'kernel.batch.archive'
  AND r.role_name IN ('super_user', 'admin', 'Procurement Lead', 'Production Manager', 'Factory Manager')
ON CONFLICT (role_id, action_id) DO UPDATE SET value = 'true';

INSERT INTO public.role_actions (role_id, action_id, value)
SELECT r.id, a.id, 'true'
FROM public.roles r CROSS JOIN public.actions a
WHERE a.key = 'costs.edit'
  AND r.role_name IN ('super_user', 'admin', 'Procurement Lead')
ON CONFLICT (role_id, action_id) DO UPDATE SET value = 'true';

INSERT INTO public.role_actions (role_id, action_id, value)
SELECT DISTINCT r.id, a.id, 'true'
FROM public.roles r CROSS JOIN public.actions a
WHERE a.key = 'oil.edit'
  AND r.role_name NOT IN ('Sales Exec', 'Shareholder')
  AND (r.role_name IN ('super_user', 'admin')
       OR r.id IN (SELECT rf.role_id FROM public.role_features rf JOIN public.features f ON f.id = rf.feature_id
                   WHERE f.key IN ('supplier-intake-grid', 'oil-raw-materials', 'oil-production-grid', 'stock-management-oil')
                     AND rf.value::text IN ('true', '"true"')))
ON CONFLICT (role_id, action_id) DO UPDATE SET value = 'true';

INSERT INTO public.role_actions (role_id, action_id, value)
SELECT DISTINCT r.id, a.id, 'true'
FROM public.roles r CROSS JOIN public.actions a
WHERE a.key = 'oil.sales.edit'
  AND r.role_name <> 'Shareholder'
  AND (r.role_name IN ('super_user', 'admin')
       OR r.id IN (SELECT rf.role_id FROM public.role_features rf JOIN public.features f ON f.id = rf.feature_id
                   WHERE f.key = 'oil-dispatch-grid' AND rf.value::text IN ('true', '"true"')))
ON CONFLICT (role_id, action_id) DO UPDATE SET value = 'true';

-- ----------------------------------------------------------------------------
-- 3. Team & roles off Sales Exec and Shareholder (only these rows).
-- ----------------------------------------------------------------------------
DELETE FROM public.role_features rf
USING public.roles r, public.features f
WHERE rf.role_id = r.id AND rf.feature_id = f.id
  AND r.role_name IN ('Sales Exec', 'Shareholder')
  AND f.key = 'admin-grid';

DELETE FROM public.role_actions ra
USING public.roles r, public.actions a
WHERE ra.role_id = r.id AND ra.action_id = a.id
  AND r.role_name IN ('Sales Exec', 'Shareholder')
  AND a.key = 'admin.users.manage';

-- ----------------------------------------------------------------------------
-- 4. Roles, screens and actions change only by an admin (admin.users.manage).
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._guard_access_tables()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_action_id bigint;
BEGIN
    IF NOT public.portal_actor_can('admin.users.manage') THEN
        -- Kernel pipeline settings: kernel_settings.edit roles switch "Edit batch number" per role.
        IF TG_TABLE_NAME = 'role_actions' AND public.portal_actor_can('kernel_settings.edit') THEN
            IF TG_OP = 'INSERT' THEN
                v_action_id := NEW.action_id;
            ELSIF TG_OP = 'UPDATE' THEN
                IF OLD.action_id = NEW.action_id AND OLD.role_id = NEW.role_id THEN
                    v_action_id := NEW.action_id;
                END IF;
            ELSE
                v_action_id := OLD.action_id;   -- a row taken away
            END IF;
            IF v_action_id IS NULL
               OR NOT EXISTS (SELECT 1 FROM public.actions a WHERE a.id = v_action_id AND a.key = 'grower_intake.edit_batch_number') THEN
                RAISE EXCEPTION 'Only an administrator can change roles and what each role can see or do.' USING ERRCODE = '42501';
            END IF;
        ELSE
            RAISE EXCEPTION 'Only an administrator can change roles and what each role can see or do.' USING ERRCODE = '42501';
        END IF;
    END IF;
    IF TG_OP = 'INSERT' OR TG_OP = 'UPDATE' THEN
        RETURN NEW;
    END IF;
    RETURN OLD;
END;
$$;

REVOKE ALL ON FUNCTION public._guard_access_tables() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS aab_guard_access ON public.roles;
CREATE TRIGGER aab_guard_access BEFORE INSERT OR UPDATE OR DELETE ON public.roles
    FOR EACH ROW EXECUTE FUNCTION public._guard_access_tables();
DROP TRIGGER IF EXISTS aab_guard_access ON public.role_features;
CREATE TRIGGER aab_guard_access BEFORE INSERT OR UPDATE OR DELETE ON public.role_features
    FOR EACH ROW EXECUTE FUNCTION public._guard_access_tables();
DROP TRIGGER IF EXISTS aab_guard_access ON public.role_actions;
CREATE TRIGGER aab_guard_access BEFORE INSERT OR UPDATE OR DELETE ON public.role_actions
    FOR EACH ROW EXECUTE FUNCTION public._guard_access_tables();
DROP TRIGGER IF EXISTS aab_guard_access ON public.role_permissions;
CREATE TRIGGER aab_guard_access BEFORE INSERT OR UPDATE OR DELETE ON public.role_permissions
    FOR EACH ROW EXECUTE FUNCTION public._guard_access_tables();
DROP TRIGGER IF EXISTS aab_guard_access ON public.features;
CREATE TRIGGER aab_guard_access BEFORE INSERT OR UPDATE OR DELETE ON public.features
    FOR EACH ROW EXECUTE FUNCTION public._guard_access_tables();
DROP TRIGGER IF EXISTS aab_guard_access ON public.actions;
CREATE TRIGGER aab_guard_access BEFORE INSERT OR UPDATE OR DELETE ON public.actions
    FOR EACH ROW EXECUTE FUNCTION public._guard_access_tables();

-- Users. Bodies of deactivate_user / delete_user_hard are not in git; copied from pg_get_functiondef
-- on DEV (2 Dec 2026), check added at the top.
CREATE OR REPLACE FUNCTION public.deactivate_user(p_user_id uuid)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
AS $function$
BEGIN
    IF NOT public.portal_actor_can('admin.users.manage') THEN
        RAISE EXCEPTION 'Only an administrator can change users.' USING ERRCODE = '42501';
    END IF;
    UPDATE public.users
    SET is_active = false, updated_at = now()
    WHERE id = p_user_id;

    RETURN json_build_object(
        'success', true,
        'message', 'User deactivated successfully'
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.delete_user_hard(p_user_id uuid)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
AS $function$
BEGIN
    IF NOT public.portal_actor_can('admin.users.manage') THEN
        RAISE EXCEPTION 'Only an administrator can change users.' USING ERRCODE = '42501';
    END IF;
    DELETE FROM public.users WHERE id = p_user_id;

    RETURN json_build_object(
        'success', true,
        'message', 'User deleted successfully'
    );
END;
$function$;

-- ----------------------------------------------------------------------------
-- 5. Write functions with their check (full current bodies).
-- ----------------------------------------------------------------------------
-- Archive a kernel batch: kernel.batch.archive (body from 20260708150000).
CREATE OR REPLACE FUNCTION public.deactivate_kernel_batch(p_kernel_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_batch_uuid uuid;
BEGIN
    IF NOT public.portal_actor_can('kernel.batch.archive') THEN
        RETURN jsonb_build_object('success', false, 'error', 'You do not have permission to archive batches.');
    END IF;
    SELECT k.batch_id INTO v_batch_uuid
    FROM public.kernel k
    WHERE k.id = p_kernel_id;

    IF v_batch_uuid IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'Kernel batch not found');
    END IF;

    PERFORM public._archive_kernel_batch(p_kernel_id, 'soft_delete');

    UPDATE public.batches b
    SET
        is_active = false,
        batch_id = CASE
            WHEN b.batch_id LIKE '\_inactive\_%' ESCAPE '\' THEN b.batch_id
            ELSE '_inactive_' || replace(b.id::text, '-', '')
        END,
        updated_at = NOW()
    WHERE b.id = v_batch_uuid
      AND b.batch_type = 'kernel';

    UPDATE public.kernel
    SET is_active = false,
        updated_at = NOW()
    WHERE id = p_kernel_id;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'Kernel batch not found');
    END IF;

    RETURN jsonb_build_object('success', true);
END;
$$;

-- Costs: save_nut_price_sources needs costs.edit (body from 20261130090000).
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
    IF NOT public.portal_actor_can('costs.edit') THEN
        RETURN jsonb_build_object('success', false, 'error', 'Only Procurement and admins can change costs.');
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

-- Costs: save_nut_price needs costs.edit (body from 20261130090000).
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
    IF NOT public.portal_actor_can('costs.edit') THEN
        RETURN jsonb_build_object('success', false, 'error', 'Only Procurement and admins can change costs.');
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

-- Costs: remove_nut_price needs costs.edit (body from 20261130090000).
CREATE OR REPLACE FUNCTION public.remove_nut_price(p_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
    IF NOT public.portal_actor_sees_margins() THEN
        RETURN jsonb_build_object('success', false, 'error', 'You do not have permission to change costs.');
    END IF;
    IF NOT public.portal_actor_can('costs.edit') THEN
        RETURN jsonb_build_object('success', false, 'error', 'Only Procurement and admins can change costs.');
    END IF;
    UPDATE public.nut_prices SET is_active = false, updated_by = public._costs_actor(), updated_at = now() WHERE id = p_id AND is_active;
    RETURN jsonb_build_object('success', FOUND);
END;
$$;

-- Costs: save_transfer_price needs costs.edit (body from 20261130090000).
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
    IF NOT public.portal_actor_can('costs.edit') THEN
        RETURN jsonb_build_object('success', false, 'error', 'Only Procurement and admins can change costs.');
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

-- Costs: remove_transfer_price needs costs.edit (body from 20261130090000).
CREATE OR REPLACE FUNCTION public.remove_transfer_price(p_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
    IF NOT public.portal_actor_sees_margins() THEN
        RETURN jsonb_build_object('success', false, 'error', 'You do not have permission to change costs.');
    END IF;
    IF NOT public.portal_actor_can('costs.edit') THEN
        RETURN jsonb_build_object('success', false, 'error', 'Only Procurement and admins can change costs.');
    END IF;
    UPDATE public.transfer_prices SET is_active = false, updated_by = public._costs_actor(), updated_at = now() WHERE id = p_id AND is_active;
    RETURN jsonb_build_object('success', FOUND);
END;
$$;

-- Costs: save_cost_category needs costs.edit (body from 20261130090000).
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
    IF NOT public.portal_actor_can('costs.edit') THEN
        RETURN jsonb_build_object('success', false, 'error', 'Only Procurement and admins can change costs.');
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

-- Costs: save_margin_floor needs costs.edit (body from 20261130090000).
CREATE OR REPLACE FUNCTION public.save_margin_floor(p_product text, p_min_margin_pct numeric)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
    IF NOT public.portal_actor_sees_margins() THEN
        RETURN jsonb_build_object('success', false, 'error', 'You do not have permission to change costs.');
    END IF;
    IF NOT public.portal_actor_can('costs.edit') THEN
        RETURN jsonb_build_object('success', false, 'error', 'Only Procurement and admins can change costs.');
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

-- Costs: set_delivery_nut_price needs costs.edit (body from 20261130090000).
CREATE OR REPLACE FUNCTION public.set_delivery_nut_price(p_kernel_id uuid, p_price_per_kg numeric, p_is_final boolean, p_notes text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
    IF NOT public.portal_actor_sees_margins() THEN
        RETURN jsonb_build_object('success', false, 'error', 'You do not have permission to change nut prices.');
    END IF;
    IF NOT public.portal_actor_can('costs.edit') THEN
        RETURN jsonb_build_object('success', false, 'error', 'Only Procurement and admins can change costs.');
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

-- Costs: save_monthly_costs needs costs.edit (body from 20261130110000).
CREATE OR REPLACE FUNCTION public.save_monthly_costs(p_cells jsonb, p_source text DEFAULT 'manual', p_source_ref text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    e        jsonb;
    v_cat    record;
    v_plant  text;
    v_month  date;
    v_amt    numeric;
    v_saved  int := 0;
    v_clear  int := 0;
    v_errors jsonb := '[]'::jsonb;
    v_actor  uuid := public._costs_actor();
BEGIN
    IF NOT public.portal_actor_sees_margins() THEN
        RETURN jsonb_build_object('success', false, 'error', 'You do not have permission to enter costs.');
    END IF;
    IF NOT public.portal_actor_can('costs.edit') THEN
        RETURN jsonb_build_object('success', false, 'error', 'Only Procurement and admins can change costs.');
    END IF;
    IF COALESCE(p_source, '') NOT IN ('manual', 'import', 'erp') THEN
        RETURN jsonb_build_object('success', false, 'error', 'Unknown source.');
    END IF;
    IF p_source = 'erp' AND v_actor IS NOT NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'ERP rows are written by the integration only.');
    END IF;
    IF jsonb_typeof(p_cells) <> 'array' OR jsonb_array_length(p_cells) = 0 THEN
        RETURN jsonb_build_object('success', false, 'error', 'Nothing to save.');
    END IF;
    IF jsonb_array_length(p_cells) > 2000 THEN
        RETURN jsonb_build_object('success', false, 'error', 'Too many cells in one save (2,000 at most).');
    END IF;

    FOR e IN SELECT x FROM jsonb_array_elements(p_cells) x LOOP
        SELECT id, label, plants INTO v_cat FROM public.cost_categories WHERE id = NULLIF(e ->> 'category_id', '')::uuid;
        v_plant := e ->> 'plant';
        BEGIN
            v_month := date_trunc('month', (e ->> 'month')::date)::date;
        EXCEPTION WHEN OTHERS THEN
            v_month := NULL;
        END;
        IF v_cat.id IS NULL OR v_month IS NULL OR NOT (v_plant = ANY (v_cat.plants)) THEN
            v_errors := v_errors || jsonb_build_object('cell', e, 'error', 'Unknown category, plant or month.');
            CONTINUE;
        END IF;
        IF e -> 'amount' IS NULL OR jsonb_typeof(e -> 'amount') = 'null' OR btrim(e ->> 'amount') = '' THEN
            DELETE FROM public.monthly_costs WHERE category_id = v_cat.id AND plant = v_plant AND month = v_month;
            IF FOUND THEN v_clear := v_clear + 1; END IF;
            CONTINUE;
        END IF;
        BEGIN
            v_amt := round((e ->> 'amount')::numeric, 2);
        EXCEPTION WHEN OTHERS THEN
            v_errors := v_errors || jsonb_build_object('cell', e, 'error', v_cat.label || ': "' || (e ->> 'amount') || '" is not an amount.');
            CONTINUE;
        END;
        IF abs(v_amt) >= 1e12 THEN
            v_errors := v_errors || jsonb_build_object('cell', e, 'error', v_cat.label || ': amount too large.');
            CONTINUE;
        END IF;
        INSERT INTO public.monthly_costs (category_id, plant, month, amount_zar, source, source_ref, notes, entered_by, entered_at)
        VALUES (v_cat.id, v_plant, v_month, v_amt, p_source, public._blank_null(p_source_ref), public._blank_null(e ->> 'notes'), v_actor, now())
        ON CONFLICT (category_id, plant, month) DO UPDATE
            SET amount_zar = EXCLUDED.amount_zar, source = EXCLUDED.source, source_ref = EXCLUDED.source_ref,
                notes = COALESCE(EXCLUDED.notes, monthly_costs.notes), entered_by = EXCLUDED.entered_by, entered_at = now();
        v_saved := v_saved + 1;
    END LOOP;

    RETURN jsonb_build_object('success', jsonb_array_length(v_errors) = 0 OR v_saved + v_clear > 0,
                              'saved', v_saved, 'cleared', v_clear, 'errors', v_errors,
                              'error', CASE WHEN jsonb_array_length(v_errors) > 0 AND v_saved + v_clear = 0 THEN v_errors -> 0 ->> 'error' END);
END;
$$;

-- Oil Receiving: remove a delivery row needs oil.edit (body from 20260419210000).
CREATE OR REPLACE FUNCTION public.deactivate_supplier_intake_oil_batch(p_oil_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_status text;
BEGIN
    IF NOT public.portal_actor_can('oil.edit') THEN
        RETURN jsonb_build_object('success', false, 'error', 'You do not have permission to change oil stock.');
    END IF;
    SELECT o.status::text INTO v_status
    FROM public.oil o
    WHERE o.id = p_oil_id;

    IF v_status IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'Batch not found');
    END IF;

    IF v_status NOT IN ('awaiting_test', 'release_ready', 'intake') THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'Only supplier intake batches (awaiting tests or ready for oil production) can be removed. Batches already in production must be handled in Oil Production.'
        );
    END IF;

    IF EXISTS (SELECT 1 FROM public.oil_bin_batch obb WHERE obb.oil_id = p_oil_id) THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'This batch is linked to oil production (oil bin batch). It cannot be removed from Supplier Intake.'
        );
    END IF;

    DELETE FROM public.oil WHERE id = p_oil_id;

    RETURN jsonb_build_object('success', true, 'id', p_oil_id);
END;
$$;

-- Oil Pressing: delete an oil bin batch needs oil.edit (body from 20260348000001).
CREATE OR REPLACE FUNCTION public.delete_oil_bin_batch(
    p_oil_bin_batch_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_row public.oil_bin_batch%ROWTYPE;
BEGIN
    IF NOT public.portal_actor_can('oil.edit') THEN
        RETURN jsonb_build_object('success', false, 'error', 'You do not have permission to change oil stock.');
    END IF;
    SELECT *
    INTO v_row
    FROM public.oil_bin_batch
    WHERE id = p_oil_bin_batch_id;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'Oil bin batch not found');
    END IF;

    IF COALESCE(v_row.status, '') <> 'in_production' THEN
        RETURN jsonb_build_object('success', false, 'error', 'Only in-production oil bin batches can be deleted');
    END IF;

    IF v_row.oil_id IS NOT NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'This oil bin batch has already been sent to stock and cannot be deleted');
    END IF;

    DELETE FROM public.oil_bin_batch
    WHERE id = p_oil_bin_batch_id;

    RETURN jsonb_build_object(
        'success', true,
        'id', p_oil_bin_batch_id,
        'batch_number', v_row.batch_number
    );
END;
$$;

-- Oil Pressing: remove an oil cake entry needs oil.edit (body from 20261029100000).
CREATE OR REPLACE FUNCTION public.void_oil_cake_movement(p_id uuid, p_actor_user_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
    IF NOT public.portal_actor_can('oil.edit') THEN
        RETURN jsonb_build_object('success', false, 'error', 'You do not have permission to change oil stock.');
    END IF;
    UPDATE public.oil_cake_movements SET voided_at = now(), voided_by = p_actor_user_id
     WHERE id = p_id AND voided_at IS NULL;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'That entry was not found.');
    END IF;
    RETURN jsonb_build_object('success', true);
END;
$$;

-- Oil Finished goods: edit / adjust a lot needs oil.edit (original overload, body from 20260108000012;
-- the actor overload from 20260816090100 calls this one, so it is covered too).
CREATE OR REPLACE FUNCTION public.update_oil_stock_lot_simple(
    p_id uuid,
    p_location_code varchar DEFAULT NULL,
    p_stock_category varchar DEFAULT NULL,
    p_kilograms numeric DEFAULT NULL,
    p_status varchar DEFAULT NULL,
    p_counterparty_type varchar DEFAULT NULL,
    p_counterparty_name text DEFAULT NULL,
    p_counterparty_contact_id uuid DEFAULT NULL,
    p_po_reference varchar DEFAULT NULL,
    p_batch_number varchar DEFAULT NULL,
    p_product_code varchar DEFAULT NULL,
    p_product_description text DEFAULT NULL,
    p_grade varchar DEFAULT NULL,
    p_ffa numeric DEFAULT NULL,
    p_coa_status varchar DEFAULT NULL,
    p_units integer DEFAULT NULL,
    p_volume numeric DEFAULT NULL,
    p_delivery_date date DEFAULT NULL,
    p_manufacture_date date DEFAULT NULL,
    p_bb_date date DEFAULT NULL,
    p_notes text DEFAULT NULL,
    p_is_active boolean DEFAULT NULL
)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
    IF NOT public.portal_actor_can('oil.edit') THEN
        RETURN json_build_object('success', false, 'error', 'You do not have permission to change oil stock.');
    END IF;
    IF p_id IS NULL THEN
        RETURN json_build_object('success', false, 'error', 'ID is required');
    END IF;

    UPDATE public.oil_stock_lots SET
        location_code = COALESCE(p_location_code, location_code),
        stock_category = COALESCE(p_stock_category, stock_category),
        kilograms = COALESCE(p_kilograms, kilograms),
        status = COALESCE(p_status, status),
        counterparty_type = COALESCE(p_counterparty_type, counterparty_type),
        counterparty_name = COALESCE(p_counterparty_name, counterparty_name),
        counterparty_contact_id = COALESCE(p_counterparty_contact_id, counterparty_contact_id),
        po_reference = COALESCE(p_po_reference, po_reference),
        batch_number = COALESCE(p_batch_number, batch_number),
        product_code = COALESCE(p_product_code, product_code),
        product_description = COALESCE(p_product_description, product_description),
        grade = COALESCE(p_grade, grade),
        ffa = COALESCE(p_ffa, ffa),
        coa_status = COALESCE(p_coa_status, coa_status),
        units = COALESCE(p_units, units),
        volume = COALESCE(p_volume, volume),
        delivery_date = COALESCE(p_delivery_date, delivery_date),
        manufacture_date = COALESCE(p_manufacture_date, manufacture_date),
        bb_date = COALESCE(p_bb_date, bb_date),
        notes = COALESCE(p_notes, notes),
        is_active = COALESCE(p_is_active, is_active),
        updated_at = now()
    WHERE id = p_id;

    IF NOT FOUND THEN
        RETURN json_build_object('success', false, 'error', 'Oil stock lot not found');
    END IF;

    RETURN json_build_object('success', true, 'id', p_id, 'message', 'Oil stock lot updated');
EXCEPTION
    WHEN OTHERS THEN
        RETURN json_build_object('success', false, 'error', 'Failed to update oil stock lot: ' || SQLERRM);
END;
$$;

-- Oil Finished goods: delete a lot needs oil.edit (original overload, body from 20260108000012).
CREATE OR REPLACE FUNCTION public.deactivate_oil_stock_lot(
    p_id uuid
)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
    IF NOT public.portal_actor_can('oil.edit') THEN
        RETURN json_build_object('success', false, 'error', 'You do not have permission to change oil stock.');
    END IF;
    UPDATE public.oil_stock_lots
    SET is_active = false, updated_at = now()
    WHERE id = p_id;

    IF NOT FOUND THEN
        RETURN json_build_object('success', false, 'error', 'Oil stock lot not found');
    END IF;

    RETURN json_build_object('success', true, 'id', p_id, 'message', 'Oil stock lot deactivated');
EXCEPTION
    WHEN OTHERS THEN
        RETURN json_build_object('success', false, 'error', 'Failed to deactivate oil stock lot: ' || SQLERRM);
END;
$$;

-- Oil Sales: Send to Dispatch needs oil.sales.edit (original overload, body from 20260335000001;
-- the actor overload from 20260816090100 calls this one).
CREATE OR REPLACE FUNCTION public.create_oil_dispatch_order(
    p_buyer_name        text,
    p_delivery_date     date,
    p_lines             jsonb,
    p_buyer_contact_id  uuid  DEFAULT NULL,
    p_best_before_date  date  DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_order_id uuid;
    el jsonb;
    v_lot_id uuid;
    v_qty_kg numeric;
    v_qty_l numeric;
    v_new_kg numeric;
    v_new_vol numeric;
    v_row public.oil_stock_lots%ROWTYPE;
    eps numeric := 0.005;
    v_full boolean;
BEGIN
    IF NOT public.portal_actor_can('oil.sales.edit') THEN
        RETURN jsonb_build_object('success', false, 'error', 'You do not have permission to change oil sales.');
    END IF;
    IF p_buyer_name IS NULL OR trim(p_buyer_name) = '' THEN
        RETURN jsonb_build_object('success', false, 'error', 'Buyer name is required');
    END IF;
    IF p_delivery_date IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'Delivery date is required');
    END IF;

    IF jsonb_array_length(COALESCE(p_lines, '[]'::jsonb)) = 0 THEN
        RETURN jsonb_build_object('success', false, 'error', 'At least one line is required');
    END IF;

    FOR el IN SELECT * FROM jsonb_array_elements(COALESCE(p_lines, '[]'::jsonb))
    LOOP
        IF el->>'oil_batch_id' IS NULL OR trim(el->>'oil_batch_id') = '' THEN
            RETURN jsonb_build_object('success', false, 'error', 'Each line must include oil_batch_id (stock lot id)');
        END IF;

        BEGIN
            v_lot_id := trim(el->>'oil_batch_id')::uuid;
        EXCEPTION WHEN OTHERS THEN
            RETURN jsonb_build_object('success', false, 'error', 'Invalid oil_batch_id on a line');
        END;

        v_qty_kg := COALESCE(NULLIF(trim(el->>'quantity_kg'), '')::numeric, 0);
        v_qty_l := COALESCE(NULLIF(trim(el->>'quantity_litres'), '')::numeric, 0);

        IF v_qty_kg <= 0 AND v_qty_l <= 0 THEN
            RETURN jsonb_build_object('success', false, 'error', 'Each line must have quantity_kg or quantity_litres');
        END IF;

        SELECT * INTO v_row FROM public.oil_stock_lots WHERE id = v_lot_id FOR UPDATE;
        IF NOT FOUND THEN
            RETURN jsonb_build_object('success', false, 'error', format('Stock lot %s not found', v_lot_id));
        END IF;
        IF NOT COALESCE(v_row.is_active, true) THEN
            RETURN jsonb_build_object('success', false, 'error', format('Stock lot %s is inactive', v_lot_id));
        END IF;
        IF v_row.status NOT IN ('on_hand', 'hold') THEN
            RETURN jsonb_build_object('success', false, 'error',
                format('Stock lot %s is not available for dispatch (status %s)', v_lot_id, v_row.status));
        END IF;

        IF v_qty_l > eps THEN
            -- Oil: litres + kg equivalent
            IF v_qty_kg <= 0 THEN
                RETURN jsonb_build_object('success', false, 'error', 'Oil lines require quantity_kg (kg equivalent)');
            END IF;
            v_new_vol := COALESCE(v_row.volume, 0) - v_qty_l;
            v_new_kg := COALESCE(v_row.kilograms, 0) - v_qty_kg;
        ELSE
            -- Protein / kg-only
            IF v_qty_kg <= 0 THEN
                RETURN jsonb_build_object('success', false, 'error', 'Protein lines require quantity_kg');
            END IF;
            v_new_vol := COALESCE(v_row.volume, 0);
            v_new_kg := COALESCE(v_row.kilograms, 0) - v_qty_kg;
        END IF;

        IF v_new_kg < -eps OR v_new_vol < -eps THEN
            RETURN jsonb_build_object('success', false, 'error',
                format('Insufficient stock for lot %s', COALESCE(v_row.batch_number, v_lot_id::text)));
        END IF;

        IF v_new_kg < 0 THEN v_new_kg := 0; END IF;
        IF v_new_vol < 0 THEN v_new_vol := 0; END IF;

        IF v_qty_l > eps THEN
            v_full := (v_new_kg <= eps AND v_new_vol <= eps);
        ELSE
            v_full := (v_new_kg <= eps);
        END IF;

        IF v_full THEN
            UPDATE public.oil_stock_lots SET
                kilograms = 0,
                volume = 0,
                status = 'dispatched',
                updated_at = now()
            WHERE id = v_lot_id;
        ELSE
            UPDATE public.oil_stock_lots SET
                kilograms = v_new_kg,
                volume = CASE WHEN v_qty_l > eps THEN v_new_vol ELSE v_row.volume END,
                updated_at = now()
            WHERE id = v_lot_id;
        END IF;
    END LOOP;

    INSERT INTO public.oil_dispatch_orders (
        buyer_name, buyer_contact_id, delivery_date, best_before_date, lines, status
    ) VALUES (
        trim(p_buyer_name), p_buyer_contact_id, p_delivery_date, p_best_before_date,
        COALESCE(p_lines, '[]'::jsonb), 'pending'
    )
    RETURNING id INTO v_order_id;

    RETURN jsonb_build_object('success', true, 'order_id', v_order_id);
EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('success', false, 'error', SQLERRM);
END;
$$;

-- Oil Sales: Save & dispatch needs oil.sales.edit (body from 20261013090200).
CREATE OR REPLACE FUNCTION public.save_oil_dispatch_record(
    p_dispatch_order_id uuid,
    p_vehicle_clean_yn text DEFAULT NULL::text,
    p_vehicle_enclosed_yn text DEFAULT NULL::text,
    p_hazard_substances_yn text DEFAULT NULL::text,
    p_pest_infestations_yn text DEFAULT NULL::text,
    p_pallets_condition_yn text DEFAULT NULL::text,
    p_truck_bin_locked_yn text DEFAULT NULL::text,
    p_dispatch_person text DEFAULT NULL::text,
    p_transport_company text DEFAULT NULL::text,
    p_delivery_note_number text DEFAULT NULL::text,
    p_date_dispatched date DEFAULT NULL::date,
    p_truck_registration text DEFAULT NULL::text,
    p_driver_name text DEFAULT NULL::text,
    p_time_dispatched time without time zone DEFAULT NULL::time without time zone,
    p_dispatched_to text DEFAULT NULL::text,
    p_dispatch_signature text DEFAULT NULL::text,
    p_attention_cell text DEFAULT NULL::text,
    p_transporter_id uuid DEFAULT NULL::uuid,
    p_inspection_comments jsonb DEFAULT NULL::jsonb,
    p_inspection_photos jsonb DEFAULT NULL::jsonb,
    p_attachments jsonb DEFAULT NULL::jsonb
)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
    IF NOT public.portal_actor_can('oil.sales.edit') THEN
        RETURN json_build_object('success', false, 'error', 'You do not have permission to change oil sales.');
    END IF;
    IF p_dispatch_order_id IS NULL THEN
        RETURN json_build_object('success', false, 'error', 'dispatch_order_id is required');
    END IF;

    UPDATE public.oil_dispatch_orders
    SET
        record = jsonb_build_object(
            'vehicle_clean_yn',     p_vehicle_clean_yn,
            'vehicle_enclosed_yn',  p_vehicle_enclosed_yn,
            'hazard_substances_yn', p_hazard_substances_yn,
            'pest_infestations_yn', p_pest_infestations_yn,
            'pallets_condition_yn', p_pallets_condition_yn,
            'truck_bin_locked_yn',  p_truck_bin_locked_yn,
            'dispatch_person',      p_dispatch_person,
            'transport_company',    p_transport_company,
            'delivery_note_number', p_delivery_note_number,
            'date_dispatched',      p_date_dispatched::text,
            'truck_registration',   p_truck_registration,
            'driver_name',          p_driver_name,
            'time_dispatched',      p_time_dispatched::text,
            'dispatched_to',        p_dispatched_to,
            'dispatch_signature',   p_dispatch_signature,
            'attention_cell',       p_attention_cell,
            'transporter_id',       p_transporter_id::text,
            'inspection_comments',  COALESCE(p_inspection_comments, '{}'::jsonb),
            'inspection_photos',    COALESCE(p_inspection_photos, '{}'::jsonb),
            'attachments',          COALESCE(p_attachments, '[]'::jsonb)
        ),
        status        = 'dispatched',
        dispatched_at = NOW(),
        updated_at    = NOW()
    WHERE id = p_dispatch_order_id;

    IF NOT FOUND THEN
        RETURN json_build_object('success', false, 'error', 'Dispatch order not found');
    END IF;

    RETURN json_build_object('success', true, 'message', 'Dispatch record saved; order marked as dispatched');
EXCEPTION WHEN OTHERS THEN
    RETURN json_build_object('success', false, 'error', SQLERRM);
END;
$function$;

-- Users: create_user_simple with a role needs admin.users.manage (body from 20260828120000).
-- Without a role (the sign-in page sign-up) it stays open, as before: a user with no role can do nothing.
CREATE OR REPLACE FUNCTION public.create_user_simple(
    p_email         text,
    p_first_name    text DEFAULT NULL,
    p_last_name     text DEFAULT NULL,
    p_role_id       uuid DEFAULT NULL,
    p_password      text DEFAULT NULL,
    p_mobile_number text DEFAULT NULL
) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions
AS $$
DECLARE
    v_id uuid;
    v_role_name varchar;
    v_password_hash text;
BEGIN
    IF p_role_id IS NOT NULL AND NOT public.portal_actor_can('admin.users.manage') THEN
        RAISE EXCEPTION 'Only an administrator can change users.' USING ERRCODE = '42501';
    END IF;
    IF p_role_id IS NOT NULL THEN
        SELECT role_name INTO v_role_name FROM public.roles WHERE id = p_role_id;
    END IF;
    IF p_password IS NOT NULL AND p_password <> '' THEN
        v_password_hash := crypt(p_password, gen_salt('bf'));
    END IF;

    INSERT INTO public.users (email, first_name, last_name, role_id, role, password_hash, mobile_number)
    VALUES (
        p_email,
        initcap(nullif(btrim(p_first_name), '')),
        initcap(nullif(btrim(p_last_name), '')),
        p_role_id, v_role_name, v_password_hash,
        nullif(btrim(coalesce(p_mobile_number, '')), '')
    )
    RETURNING id INTO v_id;

    RETURN json_build_object('success', true, 'id', v_id, 'message', 'User created successfully');
END;
$$;

-- Users: update_user_simple needs admin.users.manage (body from 20260828120000).
CREATE OR REPLACE FUNCTION public.update_user_simple(
    p_user_id       uuid,
    p_email         text    DEFAULT NULL,
    p_first_name    text    DEFAULT NULL,
    p_last_name     text    DEFAULT NULL,
    p_role_id       uuid    DEFAULT NULL,
    p_is_active     boolean DEFAULT NULL,
    p_password      text    DEFAULT NULL,
    p_mobile_number text    DEFAULT NULL
) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions
AS $$
DECLARE
    v_role_name varchar;
    v_password_hash text;
BEGIN
    IF NOT public.portal_actor_can('admin.users.manage') THEN
        RAISE EXCEPTION 'Only an administrator can change users.' USING ERRCODE = '42501';
    END IF;
    IF p_role_id IS NOT NULL THEN
        SELECT role_name INTO v_role_name FROM public.roles WHERE id = p_role_id;
    END IF;
    IF p_password IS NOT NULL AND p_password <> '' THEN
        v_password_hash := crypt(p_password, gen_salt('bf'));
    END IF;

    UPDATE public.users
    SET email         = COALESCE(p_email, email),
        first_name    = COALESCE(initcap(nullif(btrim(p_first_name), '')), first_name),
        last_name     = COALESCE(initcap(nullif(btrim(p_last_name), '')), last_name),
        role_id       = COALESCE(p_role_id, role_id),
        role          = COALESCE(v_role_name, role),
        is_active     = COALESCE(p_is_active, is_active),
        password_hash = COALESCE(v_password_hash, password_hash),
        -- NULL = caller sent nothing, leave as-is. Blank = caller cleared the box.
        mobile_number = CASE
                            WHEN p_mobile_number IS NULL     THEN mobile_number
                            WHEN btrim(p_mobile_number) = '' THEN NULL
                            ELSE btrim(p_mobile_number)
                        END,
        updated_at    = now()
    WHERE id = p_user_id;

    RETURN json_build_object('success', true, 'id', p_user_id, 'message', 'User updated successfully');
END;
$$;

NOTIFY pgrst, 'reload schema';
