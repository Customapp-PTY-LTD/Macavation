# Production database schema (snapshot)

A reference copy of the live production schema (Supabase `sofanhfpxifgdtooefzq`), taken **2026-12-08**
with read-only queries. The database is the source of truth and this file goes stale with every
migration: check a function's live body with `pg_get_functiondef` before changing it. How the pieces fit:
`docs/ARCHITECTURE.md`. The dev database (`nmdmddugxclpqrwylyfa`) should match it apart from data (`npm
run rbac:verify`, `npm run audit:verify`).

Row counts are as of the snapshot date, to show what is in use. JSONB columns are marked `*`.

## Size at a glance

- Schemas used by the app: `public` and `audit` (`audit.audit_log`, 52,705 rows).
- 839 functions in `public`: 244 `get_*`, 41 `create_*`, 37 `update_*`, 33 `upsert_*`, 31 `delete_*`,
  31 `set_*`, 28 `report_*`, 23 `save_*`, 20 `kernel_*`, 19 `chat_*`, 15 `assistant_*`, 11 `whatsapp_*`,
  13 trigger functions, and others. 668 are executable by the `anon` role.
- Triggers on 149 tables: `aaa_stamp_actor` (fills `created_by` / `updated_by` from the `X-User-Id`
  header) and `zzz_audit_row` / `zzz_audit_truncate` (write `audit.audit_log`). 6 tables also carry
  `aab_guard_access`.
- `anon` has no direct table privileges; all access is through functions.

## Core production tables

| Table | Rows | Key columns |
|---|---|---|
| `batches` | 180 | id, batch_id, batch_type (kernel/oil), is_active. Header for every physical batch |
| `kernel` | 180 | batch_id -> batches, supplier_id -> contacts, grower_name, status, wet_nis_received_kg, actual_wet_nis_kg, received_date, intake_data*, cracking_data*, washing_data*, sorting_data*, packing_data*, job_card_data*, qa_data*, dispatch_data*, lab_history*, transfer_check*, jobcard_approved, production_finished_at |
| `oil` | 191 | batch_id, production_date, status, total_oil_litre, intake_data*, production_data*, stock_data*, dispatch_data*, *_completed_at |
| `kernel_intake_procurement` | 16 | scheduled grower deliveries: scheduled_date, supplier_id, predicted_weight_kg, status, batch_id, storage_area_code, transporter_id, bags |
| `kernel_stage_log` | 99 | stage changes per kernel batch |
| `kernel_invoice_requests` | 72 | per kernel batch |
| `kernel_dispatch_orders` | 93 | buyer_name, buyer_contact_id, delivery_date, status, workflow_stage, lines*, record*, picked/approved/invoice fields, transport fields, sale_value_zar, po_documents*, invoice_documents* |
| `kernel_dispatch_returns` | 1 | stock sent back after loading |
| `oil_stock_lots` | 818 | location_code, stock_category, status, counterparty_*, batch_number, product_code, grade, ffa, units, volume, kilograms, delivery/manufacture/bb dates, coa_files* |
| `oil_raw_receipts` | 116 | oil raw-material receipts by supplier (dust and kernel kg) |
| `oil_bin_batch` | 1 | |
| `shell_stock_lot` / `shell_stock_movement` / `shell_lot_day_contributions` | 36 / 483 / 45 | shell as a sellable product |
| `silos` / `silo_runs` / `silo_allocations` / `silo_run_bags` | 12 / 70 / 260 / 196 | silo allocation of kernel |
| `nis_storage_areas` / `nis_storage_movements` / `nis_bag_locations` | 4 / 168 / 285 | nut-in-shell storage |
| `receiving_checklists` / `received_items` | 39 / 56 | |
| `stock_soh_history` | 2,391 | who changed stock on hand, written by triggers |
| `stock_accuracy_snapshot` | 6 | |
| `kernel_style_registry` / `kernel_style_prices` | 13 / 10 | kernel styles and prices |
| `kernel_batch_archive` | 8 | |

## Sales, reporting and targets

| Table | Rows | Notes |
|---|---|---|
| `data_production_daily` | 707 | daily cracked/packed (`_system` = computed, plain = corrected) and by-products |
| `data_kernel_sales_lines` | 349 | kernel invoice lines |
| `data_oil_sales_lines` | 185 | local oil and protein sales |
| `data_oil_export_register` | 54 | bulk oil exports in USD with rand value; a separate channel from oil sales |
| `data_nis_intake` | 167 | nut-in-shell deliveries |
| `data_datasets` | 5 | catalogue of the data page tabs |
| `report_instances` | 11 | weekly/monthly reports; published = immutable, corrections supersede |
| `report_instance_sections` / `_lines` / `_metric_values` | 185 / 174 / 139 | frozen report content |
| `report_templates` / `report_sections` / `report_template_sections` / `report_metrics` | 2 / 26 / 38 / 36 | report definitions |
| `report_period_targets` / `report_manual_period_baselines` | 431 / 69 | targets and pre-system actuals |
| `report_recipients` / `report_subscriptions` / `report_deliveries` / `report_link_codes` | 4 / 12 / 188 / 2 | WhatsApp distribution |
| `dashboard_targets` | 5 | KPI targets and runway forecast assumptions |
| `dashboard_alerts` / `dashboard_alert_wa_pushes` | 70 / 0 | alerts and their WhatsApp pushes |
| `transporters` / `transport_types` / `transport_routes` / `transport_rates` | 15 / 5 / 12 / 68 | |
| `costing_settings`, `cost_categories` | 1, 6 | `nut_prices`, `delivery_nut_prices`, `transfer_prices`, `margin_floors`, `monthly_costs` are empty |

## People, permissions and messaging

| Table | Rows | Notes |
|---|---|---|
| `users` | 19 | email, password_hash, role_id -> roles, role, is_active, whatsapp_phone, mobile_number, sees_all_tasks. Also a legacy `password` column |
| `roles` | 9 | super_user, admin, Procurement Lead, Sales Exec, Factory Manager, Quality Assurance, Palladium Manager, Production Manager, Shareholder |
| `role_permissions` | 3,758 | function EXECUTE grants per role (read by only ~10 functions since the Lambda was retired) |
| `features` / `role_features` | 78 / 380 | menu/module visibility |
| `actions` / `role_actions` | 59 / 302 | button permissions (checked in the browser only) |
| `contacts` | 222 | suppliers, customers, transporters (contact_type), addresses, rates, payment terms |
| `party_bank_details` | 0 | service role only |
| `workflow_tasks` | 150 | "My Day" tasks |
| `notifications` / `notification_reads` | 404 / 2 | |
| `chat_conversations` / `chat_participants` / `chat_messages` / `chat_message_reads` | 7 / 5 / 174 / 61 | internal chat |
| `whatsapp_enrolment_codes` / `whatsapp_command_log` / `whatsapp_pending_commands` / `task_reminder_wa_sends` | 2 / 173 / 0 / 59 | |
| `documents` / `document_categories` | 22 / 4 | |
| `assistant_*` (9 tables) | small | AI portal assistant sessions, knowledge base, budget |

## MacView import

| Table | Rows | Notes |
|---|---|---|
| `legacy_macview_records` | 2,111 | every MacView document as exported 2026-12-07 (service role only; contains bank details) |
| `legacy_macview_attachments` | 59 | files in private bucket `macview-attachments` |
| `macview_import_runs` / `macview_import_changes` / `macview_import_issues` | 12 / 1,147 / 6 | undo with `undo_macview_import_run('<run id>')` |

## Empty tables (leftovers or not yet used)

`production_batches`, `quality_tests`, `sample_submissions`, `stock_items`, `stock_takes`,
`stock_take_items`, `supplier_intake_batches`, `oil_production_sheets`, `oil_production_mixes`,
`oil_dispatch_orders`, `oil_consolidated_batch`, `oil_consolidated_batch_member`, `protein_bin_batch`,
`product`, `oil_bin`, `kernel_production_forecast`, `oil_production_forecast`, `stock_alert_rules`,
`scheduled_reports`, `raw_material_issued`, `certifications`, `compliance_rules`, `downstream_impacts`,
`due_items`, `issues`, `linked_records`, `metric_values`, `predictive_insights`, `recent_activity`,
`watching_items`, `action_conflicts`, `test_scenarios`, `test_instances`, `test_runs`,
`data_import_batches`, `oil_cake_movements`, `oil_daily_recipes`, `oil_delivery_transport`,
`intake_pod_inbox`, `kernel_intake_reviews`, `kernel_stock_count_flags`, `shell_sales`, `app_secrets`,
`password_reset_tokens`. Some are features waiting for data (forecasts, stock alert rules); others are
from earlier designs. Check for callers before building on one or dropping it.

## Scheduled jobs (pg_cron)

reseed-production-daily (hourly at :05 and 23:20), send-daily-whatsapp-report (17:00), send-weekly
(Mon 04:00), send-monthly (1st 04:00), push-dashboard-alerts-to-whatsapp (every 5 min),
open-task-whatsapp-reminder (11:00), ensure-report-drafts, and task checks for procurement, oil raw,
transport, intake lab and cracking sheets. Times are UTC.

## Refreshing this file

Read-only, against production (Supabase SQL editor or the Supabase MCP `list_tables` / `execute_sql`):

```sql
-- tables with columns (* = jsonb)
select table_name, string_agg(column_name || case when data_type = 'jsonb' then '*' else '' end, ', ' order by ordinal_position)
from information_schema.columns where table_schema = 'public' group by table_name;
-- functions by prefix, and how many anon can run
select split_part(proname, '_', 1), count(*), count(*) filter (where has_function_privilege('anon', oid, 'EXECUTE'))
from pg_proc where pronamespace = 'public'::regnamespace and prokind = 'f' group by 1 order by 2 desc;
-- roles and active users
select r.role_name, count(u.*) from roles r left join users u on u.role_id = r.id and coalesce(u.is_active, true) group by 1;
-- cron jobs
select jobname, schedule from cron.job order by 1;
```
