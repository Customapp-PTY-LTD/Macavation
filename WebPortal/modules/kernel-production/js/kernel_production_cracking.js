/**
 * Production > Cracking, drawn like MacView's production page "Cracking" card (30 Nov 2026):
 * the period bar (js/mac-period-bar.js), then one card with the daily target line, the drying silos
 * (js/mac-silo-view.js, the same cells as Stockholding), three tiles, the daily chart with its target
 * line (js/mac-target-chart.js) and the Cracking log grouped by day.
 *
 * Open silo / Stop / Opened by mistake / Edit times run the Stockholding dialogs themselves
 * (_siloAllocationGrid.actions, silo_allocation_grid.js), so there is one cracking flow, not two.
 * Data: get_silo_overview, get_silo_runs_between (falls back to the last 500 runs), the daily target
 * (Kernel Pipeline Settings daily_cracking_target_kg) and the company calendar. No new tables.
 * Every database string is escaped (MacSiloView.esc) before it reaches markup.
 */
var _kpCracking = (function () {
    'use strict';

    var NS = '.kpCrack';
    var state = { bar: null, range: null, overview: null, runs: null, target: null, calDays: null, timer: null, seq: 0 };
    var DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

    function esc(v) { return MacSiloView.esc(v); }
    function kg(v, dp) { var n = Number(v); return _common.formatKg(isFinite(n) ? n : 0, dp == null ? 2 : dp); }
    function fkg(v) { return kg(v) + ' kg'; }
    function pad(n) { return (n < 10 ? '0' : '') + n; }
    function isOk(r) { return !!r && r.success !== false && !r.error; }
    function safe(p) { return Promise.resolve(p).catch(function (e) { return { success: false, error: String(e) }; }); }
    function localDate(iso) { var d = new Date(iso); return isNaN(d.getTime()) ? '' : d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
    function localTime(iso) { var d = new Date(iso); return isNaN(d.getTime()) ? '' : pad(d.getHours()) + ':' + pad(d.getMinutes()); }
    function today() { return localDate(new Date().toISOString()); }
    function fdate(s) { var p = String(s || '').split('-'); return p.length === 3 ? Number(p[2]) + ' ' + MON[Number(p[1]) - 1] + ' ' + p[0] : ''; }
    function hm(minutes) { var m = Math.max(0, Math.round(Number(minutes) || 0)); return Math.floor(m / 60) + 'h ' + pad(m % 60) + 'm'; }
    function fmtBatch(b) { return macBatchNo.format(String(b || '').trim()); }

    function canOperate() { return typeof _siloAllocationGrid !== 'undefined' && _siloAllocationGrid.actions; }

    // ------------------------------------------------------------------ data

    function load() {
        var r = state.range || { from: today(), to: today() };
        var key = ++state.seq;
        return Promise.all([
            safe(dataFunctions.getSiloOverview()),
            safe(dataFunctions.getSiloRunsBetween ? dataFunctions.getSiloRunsBetween(r.from, r.to) : null),
            safe(dataFunctions.getKernelPipelineConfig()),
            safe(dataFunctions.getCompanyCalendar ? dataFunctions.getCompanyCalendar(r.from, r.to) : null)
        ]).then(function (res) {
            if (key !== state.seq) { return; }
            state.overview = isOk(res[0]) && Array.isArray(res[0].silos) ? res[0].silos : null;
            var st = res[2] && res[2].settings ? res[2].settings : {};
            var tg = parseFloat(st.daily_cracking_target_kg);
            state.target = isFinite(tg) && tg > 0 ? tg : null;
            state.calDays = res[3] && Array.isArray(res[3].days) ? res[3].days : null;
            if (isOk(res[1]) && Array.isArray(res[1].runs)) { state.runs = res[1].runs; return; }
            // Database without get_silo_runs_between: the last 500 runs, filtered here.
            return safe(dataFunctions.getSiloRuns(500)).then(function (r2) {
                state.runs = isOk(r2) && Array.isArray(r2.runs) ? r2.runs.filter(function (x) {
                    var d = localDate(x.closed_at || x.opened_at);
                    return d >= r.from && d <= r.to;
                }) : null;
            });
        }).then(function () { if (key === state.seq) { render(); } });
    }

    // ------------------------------------------------------------------ render

    function targetByDay(from, to) {
        var out = {};
        if (!state.target) { return out; }
        var work = MacTargetChart.workMap(state.calDays, from, to, { noCrackingIsOff: true });
        Object.keys(work).forEach(function (d) { out[d] = state.target * work[d]; });
        return out;
    }

    function kgByDay(runs) {
        var out = {};
        (runs || []).forEach(function (x) {
            if (!x.closed_at) { return; }
            var d = localDate(x.closed_at);
            out[d] = (out[d] || 0) + (Number(x.volume_kg) || 0);
        });
        return out;
    }

    function render() {
        var $c = $('#kpCrackCard');
        if (!$c.length) { return; }
        var r = state.range, t = today(), M = MacTargetChart;
        $('#kpCrackTarget').text(state.target
            ? 'Daily target ' + fkg(state.target) + ' (working days on the company calendar) · open a drying silo below to start the timer'
            : 'No daily target set (Kernel Pipeline Settings) · open a drying silo below to start the timer');

        // Drying silos
        if (state.overview === null) {
            $('#kpCrackTot').empty();
            $('#kpCrackSilos').html('<div class="text-muted">The drying silos are not available on this database yet.</div>');
        } else {
            $('#kpCrackTot').html(MacSiloView.totalsHtml(state.overview, { short: true }));
            $('#kpCrackSilos').html(state.overview.map(function (s) { return MacSiloView.cell(s, { addBags: false }); }).join('') ||
                '<div class="text-muted">No silos configured.</div>');
        }

        // Tiles and chart
        var runs = state.runs || [];
        var tg = targetByDay(r.from, r.to), byDay = kgByDay(runs);
        var end = r.to > t ? t : r.to;
        var work = M.workMap(state.calDays, r.from, r.to, { noCrackingIsOff: true });
        var wdAll = M.sumWork(work, r.from, r.to), wdSoFar = r.from <= end ? M.sumWork(work, r.from, end) : 0;
        var total = runs.reduce(function (s, x) { return s + (x.closed_at ? Number(x.volume_kg) || 0 : 0); }, 0);
        var periodTarget = 0, d;
        for (d = r.from; d <= r.to; d = M.addDays(d, 1)) { periodTarget += tg[d] || 0; }
        var hit = M.daysOnTarget(byDay, tg, r.from, r.to, t);
        var pct = periodTarget > 0 ? total / periodTarget * 100 : null;
        var tiles = [
            { label: 'Cracked in period', value: fkg(total), pct: pct,
                subHtml: periodTarget > 0 ? 'Target ' + esc(fkg(periodTarget)) + ' · <b class="' + M.pctClass(pct) + '">' + esc(Math.round(pct)) + '%</b> · ' + esc(wdAll) + ' working day' + (wdAll === 1 ? '' : 's')
                    : esc(state.target ? 'No working days in this period' : 'No daily target set') },
            { label: 'Average per working day', value: fkg(wdSoFar ? total / wdSoFar : 0), sub: state.target ? 'Target ' + fkg(state.target) + ' per day' : '' },
            { label: 'Days on target', value: hit.hit + ' of ' + hit.of, sub: state.target ? 'working days at or above ' + fkg(state.target) : '' }
        ];
        $('#kpCrackTiles').html(M.tilesHtml(tiles));
        var bars = M.buckets(r.from, r.to, t).map(function (bk) {
            var v = 0, g = 0;
            for (var x = bk.from; x <= bk.to; x = M.addDays(x, 1)) { v += byDay[x] || 0; g += tg[x] || 0; }
            var dt = new Date(Number(bk.from.slice(0, 4)), Number(bk.from.slice(5, 7)) - 1, Number(bk.from.slice(8, 10)));
            return { from: bk.from, to: bk.to, daily: bk.daily, today: bk.today, value: bk.from > t ? 0 : v, target: g,
                label: bk.daily ? DAYS[dt.getDay()].charAt(0) + ' ' + dt.getDate() : 'W' + (typeof MacPeriods !== 'undefined' && MacPeriods.isoWeek ? MacPeriods.isoWeek(bk.from) : ''),
                title: (bk.daily ? fdate(bk.from) : fdate(bk.from) + ' – ' + fdate(bk.to)) + ': ' + fkg(v) + (g ? ' · target ' + fkg(g) : '') };
        });
        $('#kpCrackChart').html(M.chartHtml(bars, {
            title: (r.from === r.to ? fdate(r.from) : fdate(r.from) + ' – ' + fdate(r.to)) + (bars.length && bars[0].daily ? ' · daily' : ' · by week') + ' · follows the period buttons',
            legend: state.target ? 'Target ' + fkg(state.target) + (bars.length && bars[0].daily ? ' per working day' : ' × working days in the week') : 'No daily target set',
            fmt: function (v) { return kg(v, 0); }
        }));

        renderLog(runs);
        startTicker();
    }

    // MacView Cracking log: Silo, Batches, Opened, Stopped, Time, In silo kg, Balance kg, Cracked kg, kg/hour.
    function renderLog(runs) {
        var $b = $('#kpCrackLog');
        if (state.runs === null) { $b.html('<tr><td colspan="10" class="text-muted">Could not load the cracking log.</td></tr>'); return; }
        var rows = runs.slice();
        // Silos running now come from the overview (open_run), listed first like MacView's running rows.
        (state.overview || []).forEach(function (s) {
            if (!s.open_run) { return; }
            var d = localDate(s.open_run.opened_at);
            if (d < state.range.from || d > state.range.to) { return; }
            rows.push({ running: true, silo_number: s.silo_number, opened_at: s.open_run.opened_at, in_kg: Number(s.filled_kg) || 0,
                batch_numbers: (s.contents || []).map(function (c) { return c.batch_number; }).join(', ') });
        });
        if (!rows.length) { $b.html('<tr><td colspan="10" class="text-muted kpc-empty">No cracking logged in this period. Open a drying silo above to start.</td></tr>'); return; }
        rows.sort(function (a, b) { return String(b.opened_at || '').localeCompare(String(a.opened_at || '')); });
        var h = '', last = null;
        rows.forEach(function (x, i) {
            var day = localDate(x.opened_at);
            if (day !== last) {
                var grp = rows.filter(function (y) { return localDate(y.opened_at) === day && !y.running; });
                var gk = grp.reduce(function (s, y) { return s + (Number(y.volume_kg) || 0); }, 0), gm = grp.reduce(function (s, y) { return s + (Number(y.minutes) || 0); }, 0);
                var dt = new Date(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)));
                h += (i ? '<tr class="crk-gap"><td colspan="10"></td></tr>' : '') +
                    '<tr class="crk-day"><td colspan="4">' + esc(DAYS[dt.getDay()] + ', ' + dt.getDate() + ' ' + MONTHS[dt.getMonth()]) + '</td>' +
                    '<td class="text-end">' + (gm ? esc(hm(gm)) : '') + '</td><td colspan="2"></td><td class="text-end">' + esc(kg(gk)) + '</td>' +
                    '<td class="text-end">' + (gm && gk ? esc(kg(gk / (gm / 60), 0)) : '') + '</td><td></td></tr>';
                last = day;
            }
            var batches = String(x.batch_numbers || '').split(',').filter(function (b) { return b.trim(); })
                .map(function (b) { return '<span class="mac-codelink">' + esc(fmtBatch(b)) + '</span>'; }).join(' ') || '–';
            if (x.running) {
                h += '<tr class="crk-on"><td><b>Silo ' + esc(x.silo_number) + '</b></td><td>' + batches + '</td><td>' + esc(fdate(day) + ' ' + localTime(x.opened_at)) + '</td>' +
                    '<td><b class="kpc-good">Running</b></td><td class="text-end"><span class="crk-timer silo-timer" data-opened="' + esc(x.opened_at) + '">00:00:00</span></td>' +
                    '<td class="text-end">' + esc(kg(x.in_kg)) + '</td><td class="text-end">–</td><td class="text-end">–</td><td class="text-end">–</td><td></td></tr>';
                return;
            }
            var cracked = Number(x.volume_kg) || 0, left = x.left_kg == null ? 0 : Number(x.left_kg) || 0;
            h += '<tr><td><b>Silo ' + esc(x.silo_number) + '</b></td><td>' + batches + '</td>' +
                '<td>' + esc(fdate(localDate(x.opened_at)) + ' ' + localTime(x.opened_at)) + '</td>' +
                '<td>' + esc(fdate(localDate(x.closed_at)) + ' ' + localTime(x.closed_at)) + '</td>' +
                '<td class="text-end">' + esc(hm(x.minutes)) + '</td><td class="text-end">' + esc(kg(cracked + left)) + '</td>' +
                '<td class="text-end">' + (left ? esc(kg(left)) : 'Empty') + '</td><td class="text-end">' + esc(kg(cracked)) + '</td>' +
                '<td class="text-end">' + (x.kg_per_hour == null ? '–' : esc(kg(x.kg_per_hour, 0))) + '</td>' +
                '<td class="text-end">' + (canOperate() ? '<a href="#" class="kpc-edit" data-run="' + esc(x.id) + '">Edit times</a>' : '') + '</td></tr>';
        });
        $b.html(h);
    }

    function startTicker() {
        if (state.timer) { clearInterval(state.timer); state.timer = null; }
        var root = document.getElementById('kpCracking');
        if (!root || !root.querySelector('.silo-timer')) { return; }
        MacSiloView.tick(root);
        state.timer = setInterval(function () {
            var el = document.getElementById('kpCracking');
            if (!el) { clearInterval(state.timer); state.timer = null; return; }
            MacSiloView.tick(el);
        }, 1000);
    }

    // ------------------------------------------------------------------ events

    // Hand the Stockholding dialogs the silos and runs on screen, and reload this card afterwards.
    function act(fn, arg) {
        if (!canOperate()) { return; }
        _siloAllocationGrid.actions.use({ overview: state.overview, runs: state.runs, afterChange: load });
        _siloAllocationGrid.actions[fn](arg);
    }

    function bind() {
        var $root = $('#kpCracking');
        $root.off(NS)
            .on('click' + NS, '.silo-open-btn', function () { act('open', Number($(this).attr('data-silo'))); })
            .on('click' + NS, '.silo-close', function () { act('close', Number($(this).attr('data-silo'))); })
            .on('click' + NS, '.silo-cancel-open', function () { act('cancelOpen', Number($(this).attr('data-silo'))); })
            .on('click' + NS, '.kpc-edit', function (e) { e.preventDefault(); act('editTimes', $(this).attr('data-run')); })
            .on('click' + NS, '.kpc-gear', function () { if (_appRouter && _appRouter.routeTo) { _appRouter.routeTo('kernel-pipeline-settings', true); } })
            .on('click' + NS, '.kpc-stock', function (e) { e.preventDefault(); if (_appRouter && _appRouter.routeTo) { _appRouter.routeTo('silo-allocation-grid', true); } });
    }

    function init() {
        var host = document.getElementById('kpCracking');
        if (!host || typeof MacSiloView === 'undefined' || typeof MacTargetChart === 'undefined') { return; }
        bind();
        // The gear opens Kernel Pipeline Settings; the router refuses it for a role without that key,
        // so hide it rather than lead to "Access denied" (views per person, 23 Dec 2026).
        var canSettings = typeof roleMenuConfig === 'undefined' || roleMenuConfig.hasAccess('kernel-pipeline-settings');
        $('#kpCracking .kpc-gear').toggleClass('d-none', !canSettings);
        var barHost = document.getElementById('kpCrackPeriod');
        if (typeof MacPeriodBar !== 'undefined' && barHost) {
            state.bar = MacPeriodBar.mount(barHost, { preset: '7d', remember: 'kernelProduction.cracking.period', onChange: function (r) { state.range = { from: r.from, to: r.to }; load(); } });
        }
        var r0 = state.bar ? state.bar.range() : null;
        state.range = r0 ? { from: r0.from, to: r0.to } : { from: MacTargetChart.addDays(today(), -6), to: today() };
        load();
    }

    return { init: init, reload: load };
})();
window._kpCracking = _kpCracking;
