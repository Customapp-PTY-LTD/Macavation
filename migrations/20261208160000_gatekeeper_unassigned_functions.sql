-- 20261208160000_gatekeeper_unassigned_functions.sql
--
-- Why: 33 functions the portal calls have NO role_permissions row for any role (they were added after
-- the Lambda proxy was retired on 2026-07-07, so nobody created rows for them). In 'enforce' mode the
-- gatekeeper (20261208150000_db_gatekeeper.sql) would refuse them for everyone and break those screens.
--
-- What: let any signed-in, active user call them (needs_session = true), the same treatment the Lambda
-- gave its "relaxed" lists. This is still far tighter than before the gatekeeper, when anyone with the
-- anon key could call them without signing in.
--
-- TODO (business decision): decide which roles should have each of these, add role_permissions rows,
-- then delete the row here. Found by comparing every function name the portal calls with role_permissions
-- on dev, 2026-12-08.

INSERT INTO public.gatekeeper_open_functions (proname, needs_session, reason)
SELECT fn, true, 'no role_permissions row yet (2026-12-08) - assign roles, then remove'
FROM unnest(ARRAY[
    'change_password', 'clear_shared_load', 'get_cracking_log_daily', 'get_oil_cake_movements',
    'get_oil_daily_recipes', 'get_oil_raw_materials', 'get_oil_raw_stock', 'get_oil_raw_weekly',
    'get_oil_supplier_recon', 'get_packing_log', 'get_report_targets_grid', 'get_role_tasks',
    'get_silo_activity', 'get_silo_runs_between', 'get_task_history', 'get_unfinished_cracking_sheets',
    'list_report_distribution', 'report_normalise_period_start', 'report_period_end',
    'save_oil_cake_movement', 'save_oil_daily_recipe', 'save_oil_raw_count',
    'set_oil_raw_materials_settings', 'set_oil_raw_stock_settings', 'set_report_recipient_staff',
    'set_report_subscription', 'set_shared_load_rate', 'set_transport_paid_by_supplier',
    'set_transport_rate', 'set_transport_rate_from_route', 'snooze_workflow_task',
    'suggest_oil_batch_number', 'void_oil_cake_movement'
]) AS t(fn)
ON CONFLICT (proname) DO NOTHING;
