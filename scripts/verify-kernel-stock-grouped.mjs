#!/usr/bin/env node
/**
 * Stock > Kernel > Grouped by style (MacView "Stock by batch"): hermetic source checks, pure Node.
 * It must be a second layout of the grid's own numbers, never a second stock calculation.
 */
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
let failed = 0;
const ok = (cond, msg) => { if (cond) console.log('  ok  ' + msg); else { failed++; console.error('  FAIL ' + msg); } };

const js = read('WebPortal/modules/stock-management/js/stock_management_grid.js');
const start = js.indexOf('buildKernelStockGroups: function');
const end = js.indexOf('renderKernelStockGrouped: function');
const build = start > 0 && end > start ? js.slice(start, end) : '';
ok(!!build, 'buildKernelStockGroups exists');
ok(/getKernelStyleCellsForDisplay\(b\)/.test(build), 'grouped rows use the grid\'s own carton figures (release - dispatch + adjustments)');
ok(!/callFunction|getKernelBatches|dispatch/i.test(build), 'grouped view makes no stock calculation or data call of its own');
ok(/bestBeforeBandClass\(tu, bands\)/.test(build), 'shelf life uses the configurable bands');
ok(/scope\.kernelStockPrices/.test(build) && /MacPriceAccess\.canSee\(\)/.test(build), 'value only from the server-gated style prices');
ok(/peroxide_result/.test(js), 'PV read from the end sample (qa_data.peroxide_result)');
ok(/if \(layout === 'grouped' && scope\.kernelAdjustMode\) scope\.setKernelAdjustMode\(false\)/.test(js), 'Correct stock stays on the grid');
ok(/exportToCSV\(data, 'kernel-stock-by-style'/.test(js), 'CSV download of the grouped view');
const html = read('WebPortal/modules/stock-management/html/stock_management_grid.html');
ok(/id="kernelStockLayout"/.test(html) && /data-layout="grouped"/.test(html) && /id="kernelStockGrouped"/.test(html), 'Grid / Grouped by style toggle and host in the stock page');

if (failed) { console.error(`\nverify-kernel-stock-grouped: ${failed} check(s) failed`); process.exit(1); }
console.log('\nverify-kernel-stock-grouped: all checks passed');
