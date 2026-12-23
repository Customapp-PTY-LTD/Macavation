-- =============================================================================
-- Views per person (23 Dec 2026)
--
-- Each person sees only the screens for their job, and their My Day gets only their tasks.
--   Mike    -> new role Owner        : every screen and every button (was Procurement Lead)
--   Pete    -> Sales Exec (trimmed)  : sales, dispatch, stock, customers, prices
--   Joslyn  -> new role Finance      : costs, budgets, production, job cards, dispatch invoicing
--                                      (was Palladium Manager)
--   Jon     -> new role Procurement  : receiving, silo holding, oil intake, suppliers, trucks
--                                      (was Shareholder)
--   Production login -> Production Manager (trimmed): My Day, Production, Silo holding,
--                       Dispatch (she picks) and Find a batch (she enters lab results)
--
-- Menus come from role_features (WebPortal/js/menu-filter.js) and the router refuses a screen
-- whose key a role lacks (appRouter.js -> roleMenuConfig.hasAccess), even when another screen
-- links to it. So each role also gets the hidden keys its screens open:
--   silo-allocation-grid (Silo holding, Production, Find a batch open it), shell (stock screens),
--   procurement-plan (Receiving, Calendar), document-management-grid (Find a batch), and so on.
--
-- Tasks: My Day routes a task kind to every role holding task-<kind> (get_role_tasks /
-- _task_kind_roles). Mike keeps users.sees_all_tasks = true, so Owner holds no task-* keys and
-- still sees every task.
--
-- Buttons (role_actions) and API grants (role_permissions) for the new roles are copied from
-- the role each person had, so nothing they do today stops working. Pete's and Production's
-- buttons are not changed. Other roles (Factory Manager, Quality Assurance, Shareholder,
-- Procurement Lead, Palladium Manager, admin, super_user) are not touched.
--
-- Undo: scripts/undo_views_per_person.sql (puts the people and the two trimmed roles back).
-- Safe to run twice.
-- =============================================================================
BEGIN;

-- 1. The three new roles ------------------------------------------------------
INSERT INTO public.roles (role_name, description, is_active) VALUES
    ('Owner',       'Runs the business: every screen and every button, sees every task.', true),
    ('Finance',     'Costs, budgets, job cards, production figures and dispatch invoicing.', true),
    ('Procurement', 'Nut in shell and oil intake, silo holding, suppliers, transporters and trucks.', true)
ON CONFLICT (role_name) DO UPDATE SET description = EXCLUDED.description, is_active = true;

-- 2. Screens and tasks per role -------------------------------------------------
CREATE TEMP TABLE _vpp_want (role_name text NOT NULL, key text NOT NULL) ON COMMIT DROP;

-- Owner: every active feature except task-* (sees all tasks through users.sees_all_tasks).
INSERT INTO _vpp_want (role_name, key)
SELECT 'Owner', f.key FROM public.features f WHERE f.is_active AND f.key NOT LIKE 'task-%';

INSERT INTO _vpp_want (role_name, key)
SELECT v.role_name, k.key
FROM (VALUES
    ('Sales Exec', ARRAY[
        -- menu (18)
        'dashboard','my-day','company-calendar',
        'batch-journey','stock-management-kernel','kernel-dispatch-grid',
        'stock-management-oil','oil-dispatch-grid',
        'sales-hub','customers','crm-grid','crm-whatsapp-grid','transporters',
        'sales-forecasting-grid','sales-data-grid','report-targets-grid','kernel-production-forecast-grid',
        'kernel-pipeline-settings',          -- price tasks open its Prices tab
        -- opened from those screens
        'shell','document-management-grid','procurement-plan','silo-allocation-grid',
        'kernel-style-prices','sales-report-editor','report-distribution-grid','scheduled-reports-grid',
        'messaging-compose-grid','see-costs-prices','see-costs-margins','dashboard-view-all-batches',
        'notify-dispatch-pick-changed',
        -- tasks
        'task-dispatch-approve','task-dispatch-return-decide','task-style-prices-stale',
        'task-customer-prices-expiring','task-price-review-due']),
    ('Finance', ARRAY[
        -- menu (15)
        'dashboard','my-day','company-calendar',
        'batch-journey','kernel-production-grid','stock-management-kernel','kernel-dispatch-grid',
        'customers','transporters',
        'costs-margins','budgets','monthly-costs','costs-settings',
        'kernel-dashboard','report-targets-grid',
        -- opened from those screens
        'shell','document-management-grid','procurement-plan','silo-allocation-grid',
        'see-costs-prices','see-costs-margins','dashboard-view-all-batches','notify-dispatch-pick-changed',
        -- tasks
        'task-transport-rate','task-transport-invoice','task-dispatch-invoice','task-invoice-request',
        'task-dispatch-return-credit','task-kernel-transfer-check']),
    ('Procurement', ARRAY[
        -- menu (11)
        'dashboard','my-day','company-calendar',
        'batch-journey','grower-intake-grid','nis-storage',
        'supplier-intake-grid','oil-raw-materials',
        'suppliers','transporters',
        'kernel-production-forecast-grid',
        -- opened from those screens
        'procurement-plan','silo-allocation-grid','document-management-grid','see-costs-prices',
        -- tasks
        'task-truck-due','task-truck-late','task-truck-unconfirmed','task-nis-runway-low','task-nis-unplaced',
        'task-transport-rate-expiring','task-transporter-docs-expiring',
        'task-oil-transfer-due','task-oil-ffa-decision']),
    ('Production Manager', ARRAY[
        -- menu (5)
        'my-day','kernel-production-grid','nis-storage','kernel-dispatch-grid','batch-journey',
        -- opened from those screens
        'silo-allocation-grid','shell','document-management-grid',
        -- tasks
        'task-kernel-transfer-check','task-dispatch-pick','task-intake-results-missing'])
) AS v(role_name, keys)
CROSS JOIN LATERAL unnest(v.keys) AS k(key);

-- Stop if a key is misspelt or missing, rather than silently leaving a screen out.
-- (A key that exists but is switched off, like kernel-style-prices on dev, is still granted.)
DO $$
DECLARE v_missing text;
BEGIN
    SELECT string_agg(DISTINCT w.key, ', ') INTO v_missing
    FROM _vpp_want w LEFT JOIN public.features f ON f.key = w.key
    WHERE f.id IS NULL;
    IF v_missing IS NOT NULL THEN
        RAISE EXCEPTION 'views_per_person: unknown feature keys: %', v_missing;
    END IF;
END $$;

-- Exactly these keys for these four roles: remove the rest, add what is missing.
DELETE FROM public.role_features rf
USING public.roles r, public.features f
WHERE rf.role_id = r.id AND rf.feature_id = f.id
  AND r.role_name IN ('Owner','Sales Exec','Finance','Procurement','Production Manager')
  AND NOT EXISTS (SELECT 1 FROM _vpp_want w WHERE w.role_name = r.role_name AND w.key = f.key);

INSERT INTO public.role_features (role_id, feature_id, value)
SELECT r.id, f.id, 'true'
FROM _vpp_want w
JOIN public.roles r ON r.role_name = w.role_name
JOIN public.features f ON f.key = w.key
ON CONFLICT (role_id, feature_id) DO UPDATE SET value = 'true';

-- 3. Buttons for the new roles ---------------------------------------------------
-- Owner: every active button.
INSERT INTO public.role_actions (role_id, action_id, value)
SELECT r.id, a.id, 'true'
FROM public.roles r CROSS JOIN public.actions a
WHERE r.role_name = 'Owner' AND a.is_active
ON CONFLICT (role_id, action_id) DO UPDATE SET value = 'true';

-- Finance: Joslyn's buttons as Palladium Manager, plus editing costs.
INSERT INTO public.role_actions (role_id, action_id, value)
SELECT dst.id, ra.action_id, 'true'
FROM public.role_actions ra
JOIN public.roles src ON src.id = ra.role_id AND src.role_name = 'Palladium Manager'
CROSS JOIN public.roles dst
WHERE dst.role_name = 'Finance' AND ra.value = 'true'
ON CONFLICT (role_id, action_id) DO UPDATE SET value = 'true';

INSERT INTO public.role_actions (role_id, action_id, value)
SELECT r.id, a.id, 'true'
FROM public.roles r JOIN public.actions a ON a.key = 'costs.edit'
WHERE r.role_name = 'Finance'
ON CONFLICT (role_id, action_id) DO UPDATE SET value = 'true';

-- Procurement: the buttons on its own screens.
INSERT INTO public.role_actions (role_id, action_id, value)
SELECT r.id, a.id, 'true'
FROM public.roles r JOIN public.actions a ON a.key IN (
    'dashboard.needs_attention','company_calendar.edit',
    'grower.intake.create','grower.procurement.manage','grower_intake.edit_batch_number',
    'nis_storage.move','procurement.plan.edit','transport_rates.edit','suppliers.location.edit',
    'oil.edit','messaging.chat.use','messaging.whatsapp.contact.send')
WHERE r.role_name = 'Procurement' AND a.is_active
ON CONFLICT (role_id, action_id) DO UPDATE SET value = 'true';

-- 4. API grants for the new roles (copied from the role each person had) ----------
INSERT INTO public.role_permissions (role_id, object_type, object_name, operation, allowed)
SELECT dst.id, rp.object_type, rp.object_name, rp.operation, rp.allowed
FROM (VALUES ('Owner','admin'), ('Finance','Palladium Manager'), ('Procurement','Procurement Lead')) AS m(dst, src)
JOIN public.roles s ON s.role_name = m.src
JOIN public.role_permissions rp ON rp.role_id = s.id
JOIN public.roles dst ON dst.role_name = m.dst
WHERE NOT EXISTS (
    SELECT 1 FROM public.role_permissions x
    WHERE x.role_id = dst.id AND x.object_type IS NOT DISTINCT FROM rp.object_type
      AND x.object_name IS NOT DISTINCT FROM rp.object_name
      AND x.operation IS NOT DISTINCT FROM rp.operation);

-- 5. Move the people --------------------------------------------------------------
UPDATE public.users u
SET role_id = r.id, role = r.role_name
FROM (VALUES ('mike@macavation.co.za','Owner'),
             ('joslyn@macavation.co.za','Finance'),
             ('jon@macavation.co.za','Procurement')) AS m(email, role_name)
JOIN public.roles r ON r.role_name = m.role_name
WHERE lower(u.email) = m.email
  AND u.role_id IS DISTINCT FROM r.id;

COMMIT;
