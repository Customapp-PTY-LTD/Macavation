#!/usr/bin/env node
/**
 * Kernel > Finished goods (MacView viewKStock, mockup 30 Nov 2026): hermetic source checks, pure Node.
 * The by-style page must be a layout of the grid's own numbers, never a second stock calculation;
 * the old batch x style grid stays reachable behind "All lines".
 */
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
let failed = 0;
const ok = (cond, msg) => { if (cond) console.log('  ok  ' + msg); else { failed++; console.error('  FAIL ' + msg); } };

const js = read('WebPortal/modules/stock-management/js/stock_management_grid.js');
const start = js.indexOf('buildKernelStockGroups: function');
const end = js.indexOf('fgStyleName: function');
const build = start > 0 && end > start ? js.slice(start, end) : '';
ok(!!build, 'buildKernelStockGroups exists');
ok(/getKernelStyleCellsForDisplay\(b\)/.test(build), 'grouped rows use the grid\'s own carton figures (release - dispatch + adjustments)');
ok(!/callFunction|getKernelBatches|dispatch/i.test(build), 'grouped view makes no stock calculation or data call of its own');
ok(/scope\.fgBand\(bb, todayIso\)/.test(build) && /'m3'[\s\S]*'m8'[\s\S]*'m12'/.test(js), "best-before mix uses MacView's bands (under 3, 3-8, 8-12, over 12 months)");
ok(/scope\.kernelStockPrices/.test(build) && /MacPriceAccess\.canSee\(\)/.test(build), 'value only from the server-gated style prices');
ok(/peroxide_result/.test(js), 'PV read from the end sample (qa_data.peroxide_result)');
ok(/hidden\.bs\.modal[\s\S]{0,120}setKernelAdjustMode\(false\)/.test(js), 'Correct stock lives in the All lines pop-up and switches off when it closes');
const rs = js.indexOf('renderFinishedGoods: function');
const render = rs > 0 ? js.slice(rs, js.indexOf('exportKernelGroupedCsv: function', rs)) : '';
ok(!!render, 'renderFinishedGoods exists');
ok(!/innerHTML/.test(render) && !/callFunction|getKernelBatches/.test(render), 'Finished goods renders from loaded data only, through escapeHtml/.text()');
for (const t of ['Kernel on hand', 'Stock value', 'Expiring within 12 months', 'Next to expire', 'Quality (weighted)']) ok(render.includes("'" + t + "'"), 'tile: ' + t);
ok(/if \(showValue\) h \+= tile\('Stock value'/.test(render), 'stock value tile only when the server returned prices');
ok(/opts\.soldOut/.test(build), 'Show sold-out lines');
ok(/exportToCSV\(data, 'kernel-stock-by-style'/.test(js), 'CSV download of the grouped view');
const html = read('WebPortal/modules/stock-management/html/stock_management_grid.html');
ok(/id="fgStockCard"/.test(html) && /id="fgStyleTable"/.test(html) && /id="fgBatchTable"/.test(html) && /id="fgShowSoldOut"/.test(html) && /id="fgSearch"/.test(html), 'Finished goods card: By style, Stock by batch, search, show sold-out');
ok(/id="kernelAllLinesBtn"/.test(html) && /id="ksByStylePanel"/.test(html) && /id="kernelStockByStyleTable"/.test(html), 'old grid behind "All lines"');
ok(/id="kernelAllLinesModal"/.test(html) && html.indexOf('id="kernelAllLinesModal"') < html.indexOf('id="ksByStylePanel"'), 'the old grid is in a pop-up, not a page view');
ok(/>\+ Stock line</.test(html), 'MacView head: + Stock line');
for (const id of ['toggleKernelAdjustModeBtn', 'kernelBatchViewArchiveBtn', 'refreshKernelStockBtn', 'kernelAdjustModeAddBatchBtn', 'importHistoricalKernelBtn', 'shellWasteDropdownBtn', 'stockHistoryBtn', 'exportStockBtn', 'oilStockLedgerCard']) ok(html.includes('id="' + id + '"'), 'still on the page: #' + id);

if (failed) { console.error(`\nverify-kernel-stock-grouped: ${failed} check(s) failed`); process.exit(1); }
console.log('\nverify-kernel-stock-grouped: all checks passed');
