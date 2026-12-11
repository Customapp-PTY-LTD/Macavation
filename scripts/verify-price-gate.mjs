#!/usr/bin/env node
/**
 * verify-price-gate.mjs — keeps the "See costs and prices" gate on the functions that return rand
 * values (migration 20261128170000_role_price_gate.sql, MacView round 3).
 *
 * Each gated function was renamed to <name>__all and a gate with the original name now calls it,
 * blanking money fields for roles without the switch. A later migration that redefines the
 * original name with a full body would silently remove the gate. This check fails any migration
 * after the gate that defines one of these names without calling portal_actor_sees_prices().
 * (Change <name>__all instead; it is not callable from the browser.)
 *
 * Pure fs, no network. Part of npm run test:fleet.
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const DIR = path.join(ROOT, 'migrations');
const GATE = '20261128170000_role_price_gate.sql';
const GATED = [
  'get_kernel_style_prices', 'get_kernel_dashboard_sales', 'get_kernel_dashboard_dispatch_sales',
  'get_transport_performance', 'get_report_transport', 'get_kernel_dispatch_returns',
  'get_data_kernel_sales_lines', 'get_data_oil_sales_lines', 'get_data_oil_export_register',
  // 2 Dec 2026: Home sales tile and the Transporters rate sheet
  'get_executive_kpis', 'get_transport_sheet',
  // new screens built with the gate inside them
  'get_customer_performance', 'get_kernel_stock_prices', 'get_shell_overview',
  // round 4: budgets and the Targets screen's rand rows
  'get_budget_year', 'set_budget_month', 'get_report_targets_grid', 'upsert_report_period_target',
  // 11 Dec 2026: Receiving's truck R/kg
  'get_receiving_extras',
];

const problems = [];
const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort();
if (!files.includes(GATE)) problems.push(`missing ${GATE}`);

for (const f of files) {
  if (f < GATE.slice(0, 14)) continue;
  const sql = fs.readFileSync(path.join(DIR, f), 'utf8');
  for (const fn of GATED) {
    const re = new RegExp(`FUNCTION\\s+(public\\.)?${fn}\\s*\\(`, 'i');
    if (!re.test(sql)) continue;
    // Each definition of the name must sit in a file that also calls the check.
    if (!/portal_actor_sees_prices\s*\(/.test(sql)) {
      problems.push(`${f}: redefines ${fn} without portal_actor_sees_prices(). Change ${fn}__all instead, or keep the check.`);
    }
  }
}

// Round 5 (20261130090000+): costs and margins answer only with "See costs and margins". Each
// definition of these names must sit in a file that calls portal_actor_sees_margins().
const MARGINS_FROM = '20261130090000';
const MARGINS_GATED = [
  'get_costs_settings', 'save_nut_price_sources', 'save_nut_price', 'remove_nut_price', 'save_transfer_price',
  'remove_transfer_price', 'save_cost_category', 'save_margin_floor', 'set_delivery_nut_price', 'get_delivery_nut_cost',
  'get_monthly_costs', 'save_monthly_costs', 'get_costs_margins', 'get_batch_margins',
];
for (const f of files) {
  if (f < MARGINS_FROM) continue;
  const sql = fs.readFileSync(path.join(DIR, f), 'utf8');
  for (const fn of MARGINS_GATED) {
    const re = new RegExp(`FUNCTION\\s+(public\\.)?${fn}\\s*\\(`, 'i');
    if (re.test(sql) && !/portal_actor_sees_margins\s*\(/.test(sql)) {
      problems.push(`${f}: defines ${fn} without portal_actor_sees_margins(). Costs and margins must be checked on the server.`);
    }
  }
}

if (problems.length) {
  console.error('price-gate:verify FAILED');
  for (const p of problems) console.error('  - ' + p);
  process.exit(1);
}
console.log(`price-gate:verify OK (${GATED.length} price-gated + ${MARGINS_GATED.length} margins-gated functions checked across migrations from ${GATE.slice(0, 14)})`);
