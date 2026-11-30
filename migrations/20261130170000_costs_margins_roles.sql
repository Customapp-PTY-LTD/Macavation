-- ============================================================================
-- "See costs and margins" for the key players (MacView round 5, Henry confirmed 30 Nov 2026).
--
-- Henry: on for Sales Exec (Pete, Magadien), Procurement Lead (Mike - he moved from Sales Exec to
-- Procurement Lead) and Shareholder (Jon, Paul), plus super_user and admin (already on). Each role also
-- gets the three screens (Costs & margins, Monthly costs, Costs settings) and the API grants for them.
-- Idempotent. Needs 20261130090000, 20261130110000, 20261130150000.
-- ============================================================================

INSERT INTO public.role_features (role_id, feature_id, value)
SELECT r.id, f.id, 'true'
FROM public.roles r CROSS JOIN public.features f
WHERE r.role_name IN ('Sales Exec', 'Procurement Lead', 'Shareholder')
  AND f.key IN ('see-costs-margins', 'costs-margins', 'monthly-costs', 'costs-settings')
ON CONFLICT (role_id, feature_id) DO UPDATE SET value = 'true';

INSERT INTO public.role_permissions (role_id, object_type, object_name, operation, allowed)
SELECT DISTINCT r.id, 'function', fn, 'EXECUTE', true
FROM public.roles r
CROSS JOIN unnest(ARRAY['portal_actor_sees_margins', 'get_costs_settings', 'save_nut_price_sources', 'save_nut_price',
                        'remove_nut_price', 'save_transfer_price', 'remove_transfer_price', 'save_cost_category',
                        'save_margin_floor', 'set_delivery_nut_price', 'get_delivery_nut_cost',
                        'get_monthly_costs', 'save_monthly_costs', 'get_costs_margins', 'get_batch_margins']) AS fn
WHERE r.role_name IN ('Sales Exec', 'Procurement Lead', 'Shareholder')
  AND NOT EXISTS (SELECT 1 FROM public.role_permissions x
                  WHERE x.role_id = r.id AND x.object_type = 'function' AND x.object_name = fn AND x.operation = 'EXECUTE');

NOTIFY pgrst, 'reload schema';
