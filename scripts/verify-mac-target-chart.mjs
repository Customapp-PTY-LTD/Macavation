#!/usr/bin/env node
/**
 * MacTargetChart (WebPortal/js/mac-target-chart.js): hermetic checks, pure Node.
 * Targets follow the company calendar; the month budget part-month rule matches SQL budget_scale_month
 * (fixtures below are its results on the dev DB, 30 Nov 2026).
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
let failed = 0;
const ok = (cond, msg) => { if (cond) console.log('  ok  ' + msg); else { failed++; console.error('  FAIL ' + msg); } };

const ctx = { self: {} };
vm.createContext(ctx);
vm.runInContext(read('WebPortal/js/mac-target-chart.js'), ctx);
const C = ctx.self.MacTargetChart;
ok(!!C, 'mac-target-chart.js exposes MacTargetChart');

ok(C.scaleMonth(17500, '2026-11-01', '2026-11-30') === 17500, 'whole month counts in full (SQL budget_scale_month: 17500.00)');
ok(C.scaleMonth(17500, '2026-11-01', '2026-11-15') === 9375, 'part month = month / 28 per day (SQL: 9375.00)');
ok(C.scaleMonth(17500, '2026-10-20', '2026-12-03') === 26875, 'span across months (SQL: 26875.00)');
ok(C.scaleMonth(0, '2026-11-01', '2026-11-30') === null, 'no budget -> null');

const w = C.workMap([], '2026-11-28', '2026-12-01');
ok(w['2026-11-28'] === 0 && w['2026-11-29'] === 0 && w['2026-11-30'] === 1 && w['2026-12-01'] === 1, 'no calendar: Mon-Fri 1, weekend 0');
const cal = [
    { day: '2026-12-16', value: 0, kind: 'public_holiday' },
    { day: '2026-12-17', value: 1, kind: 'no_cracking' },
    { day: '2026-12-18', value: 0.5, kind: 'half_day' }
];
const w2 = C.workMap(cal, '2026-12-16', '2026-12-18', { noCrackingIsOff: true });
ok(w2['2026-12-16'] === 0 && w2['2026-12-17'] === 0 && w2['2026-12-18'] === 0.5, 'calendar values used; holiday 0, half day 0.5, no-cracking zeroed when asked');
ok(C.workMap(cal, '2026-12-17', '2026-12-17')['2026-12-17'] === 1, 'no-cracking day still a working day for packing');
ok(C.sumWork(C.workMap([], '2026-11-01', '2026-11-30'), '2026-11-01', '2026-11-30') === 21, 'November 2026 has 21 weekdays');

ok(Math.abs(C.dayTargetFromMonth(21000, 1, 21) - 1000) < 1e-9 && C.dayTargetFromMonth(21000, 0, 21) === 0 && C.dayTargetFromMonth(21000, 0.5, 21) === 500,
    'month budget spread over working days; none on a day off; half on a half day');

ok(C.buckets('2026-11-01', '2026-11-30', '2026-11-30').length === 30, 'up to 31 days: one bar per day');
const wk = C.buckets('2026-09-01', '2026-11-30', '2026-11-30');
ok(wk.length > 10 && wk.every((b) => !b.daily) && wk[0].from === '2026-09-01', 'longer periods: weekly bars, clipped to the period');

ok(C.barClass(0, 100) === 'z' && C.barClass(100, 100) === 'up' && C.barClass(85, 100) === 'mid' && C.barClass(50, 100) === 'low' && C.barClass(5, 0) === 'pk', 'bar colours follow MacView (at target / within 80% / below)');
const hit = C.daysOnTarget({ '2026-11-30': 5000, '2026-11-27': 4000 }, { '2026-11-27': 5000, '2026-11-28': 0, '2026-11-30': 5000, '2026-12-01': 5000 }, '2026-11-27', '2026-12-01', '2026-11-30');
ok(hit.hit === 1 && hit.of === 2, 'days on target counts working days up to today only');

const html = C.chartHtml([{ from: '2026-11-30', to: '2026-11-30', daily: true, value: 10, target: 20, label: '<b>x', title: '"t"', dayAttr: '2026-11-30' }], { legend: '<script>' });
ok(html.indexOf('<b>x') === -1 && html.indexOf('&lt;b&gt;x') !== -1 && html.indexOf('<script>') === -1, 'chart labels, titles and legend are escaped');
ok(/data-day="2026-11-30"/.test(html) && /<em style="bottom:/.test(html), 'clickable day bar with a target line');
const tiles = C.tilesHtml([{ label: 'A<', value: '1 kg', pct: 150, sub: 'x&' }]);
ok(tiles.indexOf('A&lt;') !== -1 && tiles.indexOf('x&amp;') !== -1 && /width:100\.0%/.test(tiles), 'tiles escaped; meter capped at 100%');

const index = read('WebPortal/index.html');
ok(/<script src="js\/mac-target-chart\.js\?v=[^"]+"><\/script>/.test(index) && /<link href="css\/mac-target-chart\.css\?v=[^"]+" rel="stylesheet">/.test(index), 'index.html loads the chart script and stylesheet');
const silo = read('WebPortal/modules/silo-allocation/js/silo_allocation_grid.js');
ok(/getCompanyCalendar\(/.test(silo) && /noCrackingIsOff: true/.test(silo) && /daily_cracking_target_kg/.test(silo), 'Silos uses the daily target and the company calendar (no-cracking days off)');
ok(/downCell\(r\.downtime_minutes, r\.downtime_reason\)/.test(silo) && /silo-run-day/.test(silo), 'Silos log grouped by day and keeps the Downtime column');

const plog = read('WebPortal/modules/management-dashboard/js/production_log.js');
const kpb = read('WebPortal/js/kernel-pack-budget.js');
ok(/METRIC = 'kernel_sk_packing_kg'/.test(kpb) && /getReportPeriodTargets\('monthly'/.test(kpb) && /KernelPackBudget\.load\(/.test(plog), 'packing budget comes from Budgets (monthly kernel_sk_packing_kg), not a second set of numbers');
ok(/dayTargetFromMonth\(/.test(kpb) && /getCompanyCalendar\(/.test(kpb), 'packing daily target = month budget spread over the company calendar working days');
ok(/id="plogTarget"/.test(read('WebPortal/modules/management-dashboard/html/kernel_dashboard.html')), 'Kernel dashboard has the packing target tiles host');

if (failed) { console.error(`\nverify-mac-target-chart: ${failed} check(s) failed`); process.exit(1); }
console.log('\nverify-mac-target-chart: all checks passed');
