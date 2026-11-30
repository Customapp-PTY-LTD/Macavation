#!/usr/bin/env node
/**
 * MacView period bar (js/period-presets.js + js/mac-period-bar.js) and the Sales page built on it: hermetic checks, pure Node.
 *  1. The new presets (Today, 7 days, 30 days, This month, Week, Quarter, Financial year, Custom) give the right
 *     dates on fixed days, including stepping back with ‹ and the financial year running April to March.
 *  2. The old dropdown presets used by Suppliers, Customers and Oil pressing keep their exact rules.
 *  3. Wiring: Shell loads the bar and no longer has its dropdown.
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
let failed = 0;
const ok = (cond, msg) => { if (cond) console.log('  ok  ' + msg); else { failed++; console.error('  FAIL ' + msg); } };

/** Load period-presets.js with "now" pinned to a SAST date (today() adds 2 hours to UTC). */
function load(onDay) {
    const fixed = new Date(onDay + 'T08:00:00Z').getTime();
    class FixedDate extends Date {
        constructor(...a) { if (a.length) super(...a); else super(fixed); }
        static now() { return fixed; }
    }
    FixedDate.UTC = Date.UTC;
    const ctx = { Date: FixedDate, Math, parseInt, isFinite, Number, String };
    vm.createContext(ctx);
    vm.runInContext(read('WebPortal/js/period-presets.js') + '\nthis.MacPeriods = MacPeriods;', ctx);
    return ctx.MacPeriods;
}
const R = (M, p, o, f, t) => { const r = M.range(p, f, t, o); return [r.from, r.to, r.pFrom, r.pTo].join(' '); };

// --- 1. new presets on Monday 30 Nov 2026
let M = load('2026-11-30');
ok(M.today() === '2026-11-30', 'today() is pinned for the test');
ok(M.BAR.map((b) => b[1]).join('|') === 'Today|7 days|30 days|This month|Week|Quarter|Financial year|Custom', 'bar has the eight MacView choices in order');
ok(R(M, 'today', 0) === '2026-11-30 2026-11-30 2026-11-29 2026-11-29', 'Today vs yesterday');
ok(R(M, '7d', 0) === '2026-11-24 2026-11-30 2026-11-17 2026-11-23', '7 days = 24-30 Nov vs the 7 days before');
ok(R(M, '30d', 0) === '2026-11-01 2026-11-30 2026-10-02 2026-10-31', '30 days vs the 30 days before');
ok(R(M, 'this-month', 0) === '2026-11-01 2026-11-30 2026-10-01 2026-10-30', 'This month to date (old rule kept)');
ok(R(M, 'week', 0) === '2026-11-30 2026-12-06 2026-11-23 2026-11-23', 'Week = the whole ISO week (as MacView), compared to the same days last week');
ok(M.range('week', '', '', 0).tag === 'Week 49 · YE2027', 'Week pill reads "Week 49 · YE2027" (MacView periodLabel)');
ok(R(M, 'week', -1) === '2026-11-23 2026-11-29 2026-11-16 2026-11-22' && M.range('week', '', '', -1).word === 'last week', 'Week stepped back = the whole week before');
ok(R(M, 'quarter', 0) === '2026-10-01 2026-12-31 2026-07-01 2026-08-30', 'Quarter = all of Oct-Dec, compared at the same point last quarter');
ok(M.range('quarter', '', '', 0).tag === 'YE2027 Q3', 'Oct-Dec 2026 is YE2027 Q3 (financial year April-March)');
ok(R(M, 'quarter', -1) === '2026-07-01 2026-09-30 2026-04-01 2026-06-30', 'Quarter stepped back = Jul-Sep');
ok(R(M, 'ye', 0) === '2026-04-01 2027-03-31 2025-04-01 2025-11-30', 'Financial year = all of YE2027, compared at the same point last year');
ok(M.range('ye', '', '', 0).tag === 'YE2027 · full financial year', 'Financial year pill as MacView');
ok(R(M, 'ye', -1) === '2025-04-01 2026-03-31 2024-04-01 2025-03-31', 'Financial year stepped back = YE2026 in full');
ok(R(M, 'fy', 0) === '2026-04-01 2026-11-30 2025-04-01 2025-11-30' && M.range('fy').tag === 'YE2027 · year to date', 'old "fy" (year to date) kept for the dropdown screens');
ok(M.label('2026-11-24', '2026-11-30') === '24 Nov 2026 – 30 Nov 2026' && M.label('2026-11-30', '2026-11-30') === '30 Nov 2026', 'other ranges read as dates');
ok(R(M, 'custom', 0, '2026-11-10', '2026-11-01') === '2026-11-01 2026-11-10 2026-10-22 2026-10-31', 'Custom swaps reversed dates and compares the days before');
ok(R(M, 'week', 3) === R(M, 'week', 0), 'no stepping into the future');
ok(M.canStep('week') && M.canStep('quarter') && M.canStep('ye') && !M.canStep('today') && !M.canStep('7d') && !M.canStep('custom'), 'only Week, Quarter and Financial year step (MacView)');

// Quarter in Jan-Mar is Q4 of the financial year that ends that March; Wed 17 Feb 2027 sits in the week from Mon 15 Feb.
M = load('2027-02-17');
ok(M.range('quarter', '', '', 0).tag === 'YE2027 Q4' && M.range('quarter', '', '', 0).from === '2027-01-01', 'Jan-Mar is Q4');
ok(R(M, 'week', 0) === '2027-02-15 2027-02-21 2027-02-08 2027-02-10', 'midweek: the whole week, compared to the same days last week');
ok(R(M, 'fy', 0).startsWith('2026-04-01 2027-02-17'), 'February is in the financial year that began the April before');
ok(R(M, 'quarter', 0) === '2027-01-01 2027-03-31 2026-10-01 2026-11-17', 'quarter compares to the same point last quarter');

// --- 2. old presets byte-for-byte unchanged against the original rules (copied from before 30 Nov 2026)
M = load('2026-11-30');
const OLD = {
    'last-month': '2026-10-01 2026-10-31 2026-09-01 2026-09-30',
    'last-3': '2026-09-01 2026-11-30 2026-06-01 2026-08-31',
    'last-fy': '2025-04-01 2026-03-31 2024-04-01 2025-03-31',
    'last-12': '2025-12-01 2026-11-30 2024-12-01 2025-11-30'
};
Object.keys(OLD).forEach((k) => ok(R(M, k) === OLD[k], 'old preset ' + k + ' unchanged'));
ok(R(M, 'custom', undefined, '2026-11-01', '2026-11-10') === '2026-11-01 2026-11-10 2026-10-22 2026-10-31', 'old custom unchanged');
ok(/This financial year/.test(M.optionsHtml('fy')) && /Last 12 months/.test(M.optionsHtml('fy')) && !/7 days/.test(M.optionsHtml('fy')), 'optionsHtml keeps the old dropdown list');

// --- 3. wiring
const routes = JSON.parse(read('WebPortal/js/appRouteConfig.json'));
const find = (o, key) => { if (!o || typeof o !== 'object') return null; if (o[key]) return o[key]; for (const v of Object.values(o)) { const r = find(v, key); if (r) return r; } return null; };
const shell = find(routes, 'shell');
ok(shell && shell.js.indexOf('../../js/period-presets.js') !== -1 && shell.js.indexOf('../../js/mac-period-bar.js') > shell.js.indexOf('../../js/period-presets.js')
    && shell.js.indexOf('js/shell.js') > shell.js.indexOf('../../js/mac-period-bar.js'), 'shell route loads period-presets, then the bar, then shell.js');
const shellHtml = read('WebPortal/modules/shell/html/shell.html'), shellJs = read('WebPortal/modules/shell/js/shell.js');
ok(/id="shlPeriodBar"/.test(shellHtml) && !/id="shlPeriod"/.test(shellHtml), 'Shell has the bar host and no dropdown');
ok(/MacPeriodBar\.mount\(/.test(shellJs), 'Shell mounts the bar');
const bar = read('WebPortal/js/mac-period-bar.js');
ok(!/innerHTML/.test(bar), 'the bar builds its markup with textContent, not innerHTML');
ok(/\.mac-pbar\b/.test(read('WebPortal/css/mac-components.css')), 'bar look lives in mac-components.css');

// --- 4. Sales (route kernel-dispatch-grid) in MacView's layout
const kd = find(routes, 'kernel-dispatch-grid');
const order = ['../../js/period-presets.js', '../../js/mac-period-bar.js', 'js/kernel_sales_view.js', 'js/kernel_dispatch_grid.js'].map((f) => kd.js.indexOf(f));
ok(order.every((i, k) => i >= 0 && (k === 0 || i > order[k - 1])), 'Sales route loads the bar, then the sales view, then the dispatch grid');
const kdHtml = read('WebPortal/modules/kernel-dispatch/html/kernel_dispatch_grid.html');
const pos = ['id="kdSaleBtn"', 'id="kdPeriodBar"', 'id="kdSalesCard"', 'id="kdSalesTiles"', 'id="kdByProduct"', 'id="kdByCustomer"', 'id="kdRegisterTable"', 'id="kdOrdersModal"'].map((x) => kdHtml.indexOf(x));
ok(pos.every((i, k) => i >= 0 && (k === 0 || i > pos[k - 1])), 'Sales page as MacView: + Sale, period bar, Kernel sales card (tiles, by product, by customer, register); orders in the + Sale dialog');
ok(!/kdOrdersCard|kdViewKanban|kdKanbanBoard|kdCsvBtn/.test(kdHtml), 'no old sections on the page (orders card, board toggle)');
const modal = kdHtml.slice(kdHtml.indexOf('id="kdOrdersModal"'));
['kdSendToDispatchBtn', 'kernelDispatchRefreshBtn', 'kdActivityCalendarMount', 'kdStageChips', 'kdFilterBatch', 'kernelDispatchTable', 'kdReturnsCard'].forEach((id) => ok(modal.indexOf('id="' + id + '"') !== -1, '+ Sale dialog has #' + id));
['kdSendToDispatchBtn', 'kernelDispatchRefreshBtn', 'kdActivityCalendarMount', 'kdStageChips',
    'kdFilterBatch', 'kdFilterSupplierDate', 'kernelDispatchTable', 'kernelDispatchModal', 'kernelDispatchFormModal', 'kernelDispatchEditModal',
    'sendToDispatchModal', 'kernelDispatchApproveModal'].forEach((id) => ok(kdHtml.indexOf('id="' + id + '"') !== -1, 'Sales page keeps #' + id));
const kdJs = read('WebPortal/modules/kernel-dispatch/js/kernel_dispatch_grid.js');
ok(!/kernelDispatchedTable/.test(kdJs + kdHtml), 'the second (finished) table is gone; Done / Older orders chips show those orders');
ok(/\['done', 'Done'/.test(kdJs) && /\['legacy', 'Older orders'/.test(kdJs) && /'js-kd-invoice-undo'/.test(kdJs) && /'js-edit-dispatched-basket'/.test(kdJs),
    'finished orders keep Undo invoice sent / Undo truck loaded');
const sv = read('WebPortal/modules/kernel-dispatch/js/kernel_sales_view.js');
ok(/getDataKernelSalesLines/.test(sv) && /getBudgetYear/.test(sv) && /MacPeriodBar\.mount\(/.test(sv), 'sales view reads the gated sales lines and the budgets');
ok(/MacPriceAccess\.canSee\(\)/.test(sv) && /if \(R\) \{\s*var pp = budget/.test(sv), 'rand tiles only when prices are visible');
ok(/showOrders/.test(kdJs) && /kdSaleBtn/.test(kdJs), '+ Sale opens the orders dialog');
ok(!/\.html\([^)]*(customer_name|invoice_number|style_code|item_code|description)/.test(sv) && !/innerHTML/.test(sv), 'sales view puts DB text in with .text()');

if (failed) { console.error(`\nmac-period-bar:verify — ${failed} failed`); process.exit(1); }
console.log('\nmac-period-bar:verify — all passed');
