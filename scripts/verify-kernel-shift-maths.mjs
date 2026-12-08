#!/usr/bin/env node
/**
 * Kernel Production > Shift entry: hermetic checks (pure Node, no browser/network).
 *  1. js/kernel-shift-maths.js: entry building, MacView mass balance and the "more than was cracked" check.
 *  2. Round trip: every field Shift entry writes for a stage is an input on that tab of the production pop-up,
 *     so saving the day again from the pop-up never drops it (the pop-up only saves its own ps_<stage>_* inputs).
 *  3. Wiring: route loads the module, index.html loads the maths, the save goes through upsertKernelProduction
 *     with only the chosen stage, and the permission is checked at render time.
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
vm.runInContext(read('WebPortal/js/kernel-shift-maths.js'), ctx);
const M = ctx.self.KernelShiftMaths;
ok(!!M, 'kernel-shift-maths.js exposes KernelShiftMaths');

// --- 1. maths
ok(M.num('1,000') === 1000 && M.num('12,5') === 12.5 && M.num('1,234.50') === 1234.5 && M.num('') === null && M.num('x') === null,
    'num() reads typed weights like _common.parseKg');

const factors = { 'washing.in': 9, 'washing.floater': 8.5 };
const existing = { date: '2026-11-30', test1_time: '08:00', test1_pass: true, recovery: 99, total_output: 999 };
const w = M.buildWashing(existing, '2026-11-30', {
    crates_in: '50', floater_crates: '30', sinker_crates: '20', sinker_qty: '170', waste_shellfines: '12,5', finished: true
}, factors);
ok(w.qty_in === '450' && w.floater_qty === '255' && w.sinker_qty === '170', 'washing kg = crates x Settings factor, else the typed kg');
ok(w.total_crates === '50' && w.crate_diff === '0' && w.total_qty === '425' && w.qty_diff === '25', 'washing totals match the pop-up form');
ok(w.waste_shellfines === '12.5' && w.waste_total === '12.5' && w.finished === true, 'waste and finished tick stored');
ok(w.test1_time === '08:00' && w.test1_pass === true, 'fields Shift entry does not show are kept (peracetic tests)');
ok(!('recovery' in w) && !('total_output' in w), 'old derived totals are dropped before rebuilding');

const p = M.buildPacking(null, '2026-11-30', { sk_4l_cartons: '10', sk_1_cartons: '2', bt_low_cartons: '1' });
ok(p.sk_4l_qty === '113.4' && p.sk_total_cartons === '12' && p.bt_total_cartons === '1' && p.totals_cartons === '13', 'packing kg = cartons x 11.34, totals per group');
ok(Math.abs(Number(p.totals_qty) - 147.42) < 0.001 && p.finished === false, 'packing grand total and default unticked');

const s = M.buildSorting(null, '2026-11-30', { style4l_crates: '4', style4l_qty: '40', butterlow_crates: '1', butterlow_qty: '9' }, {});
ok(s.sound_crates === '4' && s.sound_qty === '40' && s.butter_crates === '1' && s.butter_qty === '9', 'sorting sound / butter totals');

ok(M.washBalance({ qty_in: '100', floater_qty: '60', sinker_qty: '39' }).cls === 'good', 'mass balance 1% is green');
ok(M.washBalance({ qty_in: '100', floater_qty: '60', sinker_qty: '37' }).cls === 'warn', 'mass balance 3% is amber');
ok(M.washBalance({ qty_in: '100', floater_qty: '60', sinker_qty: '34' }).cls === 'bad', 'mass balance 6% is red');
ok(M.washBalance({ qty_in: '100' }) === null, 'no balance until kg out is filled in');

const cracking = [{ date: '2026-11-29', volume_cracked: '1000' }];
const washing = [{ date: '2026-11-29', qty_in: '600', waste_compost: '50' }, { date: '2026-11-30T00:00:00', qty_in: '999' }];
ok(M.bathCheck(cracking, washing, '2026-11-30', { qty_in: '350' }).over === false, 'into bath + waste 1000 of 1000 cracked is fine (today\'s stored entry replaced)');
ok(M.bathCheck(cracking, washing, '2026-11-30', { qty_in: '450' }).over === true, '1100 of 1000 cracked is flagged (over 105%)');
ok(M.bathCheck([], washing, '2026-11-30', { qty_in: '450' }).over === false, 'no cracking recorded = no flag');

ok(JSON.stringify(M.shellBags({ shell_qty2: '40', shell_qty1: '850', shell_qty3: '' })) === '[850,40]', 'shell bags read in bag order from the cracking sheet');
const ws = M.withShellBags({ date: 'd', volume_cracked: '4000', shell_bag1: 'A', shell_qty1: '1', shell_qty5: '9', shell_total: '1' }, 'd', [850, 40.5]);
ok(ws.volume_cracked === '4000' && ws.shell_bag1 === 'A' && ws.shell_bag2 === '2' && ws.shell_qty2 === '40.5' && ws.shell_total === '890.5' && !('shell_qty5' in ws), 'shell bags replaced, rest of the cracking sheet kept');
const mbx = M.washMassBalance([{ date: 'a', volume_cracked: '1000', shell_qty1: '300' }], [{ date: 'a', qty_in: '500', waste_compost: '50' }], 'b', { qty_in: '100' }, 20);
ok(mbx.inKg === 600 && mbx.wasteKg === 370 && mbx.unaccountedKg === 30 && mbx.cls === 'warn', 'MacView mass balance: cracked = kernel in + waste (shell bags, fines, compost)');
ok(M.entryFor(washing, '2026-11-30') === washing[1], 'entryFor matches dates with a time part');
ok(M.sameEntry({ a: 1, b: '2' }, { b: '2', a: 1 }) && !M.sameEntry({ a: 1 }, { a: 2 }) && M.sameEntry(null, undefined), 'sameEntry ignores key order');
// --- day close (MacView washSave / sortSave closed flag)
ok(M.buildWashing(null, 'd', { crates_in: '5' }, {}).closed === false, 'a washing day saved without Close day stays open');
ok(M.buildWashing(null, 'd', { finished: true }, {}).closed === true, 'finishing washing closes the day');
ok(M.buildSorting(null, 'd', { closed: true, style0_crates: '3' }, {}).closed === true, 'Close day stored on sorting');
ok(M.isClosed({ date: 'd' }) === true && M.isClosed({ closed: false }) === false, 'entries without the flag count as closed (as MacView)');
ok(M.washedOutClosed({ closed: false, floater_crates: '4' }) === 0 && M.washedOutClosed({ floater_crates: '4', sinker_crates: '2' }) === 6, 'only closed washing days count towards Sorting');
ok(M.washedOutClosed({ crates_in: '9' }) === 0, 'crates into the bath alone do not send a batch to Sorting (MacView counts crates out)');
ok(M.sortedClosed({ butter_qty: '20' }) === 20 && M.sortedClosed({ oil_qty: '7' }) === 7 && M.sortedClosed({ closed: false, sound_crates: '3' }) === 0, 'any sorted style (butter, rejects) on a closed day counts towards Packing');
ok(M.hasData({ date: 'x', finished: false, a: '' }) === false && M.hasData({ date: 'x', a: '0' }) === true, 'hasData follows the pop-up rule');

// --- 2. round trip with the pop-up
const html = read('WebPortal/modules/modals/modal-production-stages/html/modal_production_stages.html');
const popupIds = new Set([...html.matchAll(/id="ps_(wash|sort|pack)_([a-z0-9_]+)"/g)].map((m) => m[1] + '.' + m[2]));
const stageKeys = {
    wash: Object.keys(M.buildWashing(null, 'd', {}, {})),
    sort: Object.keys(M.buildSorting(null, 'd', {}, {})),
    pack: Object.keys(M.buildPacking(null, 'd', {}))
};
for (const [stage, keys] of Object.entries(stageKeys)) {
    // closed = MacView's day close, Shift entry only; the pop-up leaves it off, which counts as closed.
    const missing = keys.filter((k) => k !== 'closed' && !popupIds.has(stage + '.' + k));
    ok(missing.length === 0, `every ${stage} field Shift entry writes is a pop-up input` + (missing.length ? ' (missing: ' + missing.join(', ') + ')' : ''));
}
ok(!/id="ps_wash_balance/.test(html) && /id="psWashBalanceNote"/.test(html), 'balance note id is outside the ps_wash_ prefix (never saved as a field)');

// --- 3. wiring
const routes = JSON.parse(read('WebPortal/js/appRouteConfig.json')).appRoutes;
ok((routes['kernel-production-grid'].js || []).includes('js/kernel_production_shift_entry.js'), 'Kernel Production route loads the Shift entry module');
const index = read('WebPortal/index.html');
ok(/<script src="js\/kernel-shift-maths\.js\?v=[^"]+"><\/script>/.test(index), 'index.html loads kernel-shift-maths.js');
const se = read('WebPortal/modules/kernel-production/js/kernel_production_shift_entry.js');
ok(/upsertKernelProduction\(j\.row\.batch\.id, opts\)/.test(se) && /opts\[S\.optKey\] = j\.entry/.test(se), 'Shift entry saves through upsertKernelProduction with only the chosen stage');
ok((se.match(/crackingData/g) || []).length === 1 && /crackingData: j\.crack/.test(se) && /withShellBags\(/.test(se), 'the only cracking write is the shell bags (the cracking sheet\'s own fields)');
ok(/autoCreateShellLotFromProduction\(j\.row\.batch\.batch_number, j\.shellKg, 'Shift entry', null, date\)/.test(se), 'shell bags are booked into shell stock the way the pop-up does');
ok(!/upsertKernelJobCard|releaseBatchToStock|approveKernelJobCard|jobcard_approved\s*:\s*true/.test(se), 'Shift entry never approves job cards or releases stock');
ok(/finishProduction: true, jobCardData: jc/.test(se) && /step === 'pack' && job\.entry && job\.entry\.finished === true && !row\.batch\.production_finished_at/.test(se),
    'Packing finished finishes production once (MacView etPackDone: to the lab hold)');
ok(/hasAction\('kernel\.production_stages\.edit'\)/.test(se), 'Shift entry checks the production-stages permission at render time');
ok(/sameEntry\(/.test(se) && /Someone else changed these/.test(se), 'Shift entry warns before overwriting a batch-day changed since load');

if (failed) { console.error(`\nverify-kernel-shift-maths: ${failed} check(s) failed`); process.exit(1); }
console.log('\nverify-kernel-shift-maths: all checks passed');
