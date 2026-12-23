-- Undo for migrations/20261223100000_views_per_person.sql
-- Puts Mike, Joslyn and Jon back on their old roles and restores the Sales Exec and
-- Production Manager menus as they were on production on 23 Dec 2026 (before the change).
-- The Owner / Finance / Procurement roles are left in place, with nobody on them.
-- Run with: npm run db:apply -- scripts/undo_views_per_person.sql   (dev)
BEGIN;
UPDATE public.users u SET role_id = r.id, role = r.role_name
FROM (VALUES ('mike@macavation.co.za','Procurement Lead'),
             ('joslyn@macavation.co.za','Palladium Manager'),
             ('jon@macavation.co.za','Shareholder')) AS m(email, role_name)
JOIN public.roles r ON r.role_name = m.role_name
WHERE lower(u.email) = m.email;

CREATE TEMP TABLE _vpp_old (role_name text, key text) ON COMMIT DROP;
INSERT INTO _vpp_old SELECT v.role_name, unnest(v.keys) FROM (VALUES
    ('Sales Exec', ARRAY[
        'batch-journey','budgets','company-calendar','costs-margins','costs-settings','crm-grid','crm-whatsapp-grid','customers','dashboard','dashboard-view-all-batches','document-management-grid','grower-intake-grid','kernel-dashboard','kernel-dispatch-grid','kernel-pipeline-settings','kernel-production-forecast-grid','kernel-production-grid','kernel-style-prices','messaging-compose-grid','monthly-costs','my-day','nis-storage','notify-dispatch-pick-changed','oil-dashboard','oil-dispatch-grid','oil-production-forecast-grid','oil-production-grid','oil-raw-materials','procurement-plan','quality-assurance-grid','report-distribution-grid','report-targets-grid','role-features-grid','role-permissions-grid','roles-grid','sales-data-grid','sales-forecasting-grid','sales-hub','sales-report-editor','scheduled-reports-grid','see-costs-margins','see-costs-prices','shell','silo-allocation-grid','stock-alert-rules-grid','stock-management-kernel','stock-management-oil','supplier-intake-grid','suppliers','task-customer-prices-expiring','task-dispatch-approve','task-dispatch-pick','task-dispatch-return-decide','task-price-review-due','task-style-prices-stale','task-transport-rate','task-transport-rate-expiring','task-transporter-docs-expiring','transporters','users-grid']),
    ('Production Manager', ARRAY[
        'amanda-dashboard','batch-journey','budgets','company-calendar','dashboard','dashboard-view-all-batches','document-management-grid','grower-intake-grid','kernel-dashboard','kernel-dispatch-grid','kernel-pipeline-settings','kernel-production-forecast-grid','kernel-production-grid','my-day','nis-storage','oil-dashboard','procurement-plan','report-targets-grid','scheduled-reports-grid','shell','silo-allocation-grid','stock-management-kernel','suppliers','task-dispatch-pick','task-intake-results-missing','task-intake-results-overspec','task-kernel-transfer-check','task-nis-unplaced','task-truck-due','transporters'])
) AS v(role_name, keys);

DELETE FROM public.role_features rf USING public.roles r, public.features f
WHERE rf.role_id = r.id AND rf.feature_id = f.id
  AND r.role_name IN ('Sales Exec','Production Manager')
  AND NOT EXISTS (SELECT 1 FROM _vpp_old o WHERE o.role_name = r.role_name AND o.key = f.key);

INSERT INTO public.role_features (role_id, feature_id, value)
SELECT r.id, f.id, 'true' FROM _vpp_old o
JOIN public.roles r ON r.role_name = o.role_name JOIN public.features f ON f.key = o.key
ON CONFLICT (role_id, feature_id) DO UPDATE SET value = 'true';
COMMIT;
