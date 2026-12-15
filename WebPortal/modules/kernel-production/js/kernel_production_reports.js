/**
 * Production > Reports, exactly like MacView's (prodPanels' Reports step = sheetsPanel + dailyProdPanel +
 * jobCardsPanel, MacView_source.html M:4339-4386). Data: get_macview_production_reports (migration
 * 20261207150000), which hands over MacView's archived sheets, dailyprod, jobcards, packing and receipts in
 * MacView's own shape. Everything here is a cross-check: nothing on this step adds to stock.
 *
 * All values are written with esc() before they reach markup; numbers go through num()/fmt().
 *
 * Grower statements (13 Dec 2026): a list on top, one row per batch from "Cleared for Transfer" on, with where
 * its statement stands (js/grower-statement.js). Hidden for people without "see costs and prices".
 */
var _kpReports = (function () {
    'use strict';

    var state = { data: null, loading: false, loaded: false, batch: '', type: '', token: 0 };
    var SH_TYPES = [['crack', 'Cracking'], ['wash', 'Washing'], ['sort', 'Sorting'], ['pack', 'Packing']];

    // ---- MacView's small helpers, same names and rules ----
    function esc(s) { return _common.escapeHtml(String(s == null ? '' : s)); }
    function has(v) { return v !== undefined && v !== null && v !== '' && !(typeof v === 'number' && isNaN(v)); }
    function num(v) { var n = typeof v === 'number' ? v : parseFloat(String(v == null ? '' : v).replace(/[ ,]/g, '')); return isFinite(n) ? n : 0; }
    function fmt(v, d) { d = d || 0; return num(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }); }
    function fkg(v) { return fmt(v, 2) + ' kg'; }
    function fk0(v) { return fmt(v, 0) + ' kg'; }
    function fdate(iso) {
        if (!iso) return '';
        var p = String(iso).slice(0, 10).split('-'), d = new Date(+p[0], +p[1] - 1, +p[2]);
        return isNaN(d.getTime()) ? String(iso) : d.toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' });
    }
    function bnKey(b) { return String(b || '').replace(/^BN\s*/i, '').split('.').map(function (x) { return /^\d+$/.test(x.trim()) ? String(+x) : x.trim(); }).join('.'); }
    function secHead(title, sub, right) {
        return '<div class="mac-crk-h"><div><h2>' + title + '</h2>' + (sub ? '<div class="text-muted">' + sub + '</div>' : '') + '</div>' + (right ? '<div class="kpr-act">' + right + '</div>' : '') + '</div>';
    }
    function tile(l, v, s) { return '<div class="mac-tile"><span>' + l + '</span><b>' + v + '</b><small>' + s + '</small></div>'; }

    function D() { return state.data || { sheets: [], dailyprod: [], jobcards: [], packing: [], receipts: [] }; }
    function pkCtn(p) { return Object.keys(p.styles || {}).reduce(function (a, k) { return a + num(p.styles[k]); }, 0); }
    function pkKg(p) { return Math.round(pkCtn(p) * (num(p.cartonKg) || 11.34) * 100) / 100; }
    function ksRcv(b) { return (D().receipts || []).filter(function (r) { return bnKey(r.code) === bnKey(b) || bnKey(r.batch) === bnKey(b); })[0]; }

    function shDetail(x) {
        var k = function (a, b) { return b === undefined || b === null || b === '' ? '' : a + ' ' + b; };
        if (x.type === 'crack') return [k('Cracked', has(x.crackedKg) ? fkg(x.crackedKg) : ''), k('left in silo', has(x.siloLeft) ? fkg(x.siloLeft) : ''), k('shell', has(x.shellTotal) ? fkg(x.shellTotal) : '')].filter(Boolean).join(' · ');
        if (x.type === 'wash') return ['In ' + fmt(x.cratesIn) + ' cr / ' + fkg(x.qtyIn), 'floaters ' + fkg(x.floaterKg), 'sinkers ' + fkg(x.sinkerKg), 'fines ' + fkg(x.shellFines),
            'PAA ' + ((x.paa || []).map(function (t) { return t.t + (t.r === 'pass' ? ' ✓' : t.r === 'fail' ? ' ✗' : ' ?'); }).join(', ') || 'none')].join(' · ');
        if (x.type === 'sort') return ['TKR ' + fkg(x.tkrKg), 'SKR ' + fkg(x.skrKg), has(x.butterLowKg) ? 'butter low oil ' + fkg(x.butterLowKg) : '', 'oil set aside ' + fkg(x.oilKg)].filter(Boolean).join(' · ');
        if (x.type === 'pack') return [fmt(x.cartons) + ' cartons / ' + fkg(x.kg), has(x.butterLowKg) ? 'butter low oil ' + fkg(x.butterLowKg) : '', x.grade || ''].filter(Boolean).join(' · ');
        return '';
    }

    // ---- Paper production sheets (MacView sheetsPanel) ----
    function sheetsPanel() {
        var all = D().sheets || [];
        if (!all.length) return '';
        var by = {};
        all.forEach(function (s) { (by[s.batch] = by[s.batch] || []).push(s); });
        var batches = Object.keys(by).sort();
        var rows = batches.map(function (b) {
            var L = by[b];
            var sum = function (t, f) { return L.filter(function (x) { return x.type === t; }).reduce(function (a, x) { return a + num(x[f]); }, 0); };
            var has0 = function (t) { return L.some(function (x) { return x.type === t; }); };
            var ds = L.map(function (x) { return x.date; }).sort(), d0 = ds[0], d1 = ds[ds.length - 1], r = ksRcv(b);
            var packKg = sum('pack', 'kg') + sum('pack', 'butterLowKg');
            var jc = (D().packing || []).filter(function (p) { return bnKey(p.batch) === bnKey(b) && p.date >= d0 && p.date <= d1; });
            var jcKg = jc.reduce(function (a, p) { return a + pkKg(p); }, 0);
            var nfl = L.reduce(function (a, x) { return a + (x.flags || []).length; }, 0);
            var c = function (t, v) { return has0(t) ? fkg(v) : '–'; };
            var vr = !has0('pack') ? '–' : jc.length
                ? '<b class="' + (Math.abs(packKg - jcKg) < 1 ? '' : packKg > jcKg ? 'kpr-down' : 'kpr-up') + '">' + (packKg - jcKg > 0 ? '+' : '') + fmt(packKg - jcKg, 2) + ' kg</b>'
                : '<span class="text-muted">No job-card figures for these dates</span>';
            return '<tr><td><b class="mac-mono">' + esc(b) + '</b>' + (nfl ? ' <span class="badge kpr-warn">' + nfl + ' flag' + (nfl > 1 ? 's' : '') + '</span>' : '') +
                '<div class="text-muted kpr-s">' + esc(L[0].grower || '') + ' · ' + esc(fdate(d0)) + (d1 !== d0 ? ' – ' + esc(fdate(d1)) : '') + '</div></td>' +
                '<td class="num">' + (r ? fkg(r.net) : '–') + '</td><td class="num">' + c('crack', sum('crack', 'crackedKg')) + '</td><td class="num">' + c('wash', sum('wash', 'totalKg')) + '</td>' +
                '<td class="num">' + c('sort', sum('sort', 'tkrKg')) + '</td><td class="num">' + c('sort', sum('sort', 'skrKg')) + '</td><td class="num">' + c('sort', sum('sort', 'oilKg')) + '</td>' +
                '<td class="num">' + c('pack', packKg) + '</td><td class="num">' + (jc.length ? fkg(jcKg) : '–') + '</td><td class="num">' + vr + '</td></tr>';
        }).join('');
        var sel = '<select id="kprShBatch" class="form-select form-select-sm"><option value="">All batches</option>' +
            batches.map(function (b) { return '<option value="' + esc(b) + '"' + (state.batch === b ? ' selected' : '') + '>' + esc(b) + '</option>'; }).join('') + '</select>';
        var chips = [['', 'All']].concat(SH_TYPES).map(function (t) { return '<button type="button" class="' + (state.type === t[0] ? 'on' : '') + '" data-kpr-shtype="' + t[0] + '">' + esc(t[1]) + '</button>'; }).join('');
        var tn = {}; SH_TYPES.forEach(function (t) { tn[t[0]] = t[1]; });
        var list = all.filter(function (x) { return (!state.batch || x.batch === state.batch) && (!state.type || x.type === state.type); })
            .sort(function (a, b) { return String(b.date).localeCompare(String(a.date)) || String(a.batch).localeCompare(String(b.batch)) || String(a.type).localeCompare(String(b.type)); });
        var lg = list.map(function (x) {
            return '<tr><td>' + esc(fdate(x.date)) + '</td><td>' + esc(tn[x.type] || x.type) + '</td><td class="mac-mono">' + esc(x.batch) + '</td><td>' + esc(shDetail(x)) +
                (x.note ? '<div class="text-muted kpr-s">' + esc(x.note) + '</div>' : '') +
                (x.flags || []).map(function (f) { return '<div class="kpr-bad kpr-s">⚠ ' + esc(f) + '</div>'; }).join('') +
                ((x.derived || []).length ? '<div class="text-muted kpr-s">Derived: ' + esc(x.derived.join(', ')) + '</div>' : '') +
                '</td><td class="text-muted">p. ' + esc(x.page == null ? '' : x.page) + '</td></tr>';
        }).join('');
        return '<div class="card mac-crkcard">' + secHead('Paper production sheets', 'Captured from the paper sheets as a cross-check only. They never add to stock: finished goods comes from the completed job cards. The variance column shows how far the sheets are from the job-card packing for the same dates.', sel) +
            '<div class="mac-tablewrap"><table class="table mac-crk-log mb-0"><thead><tr><th>Batch</th><th class="num">Received</th><th class="num">Cracked</th><th class="num">Washed out</th><th class="num">TKR sorted</th><th class="num">SKR sorted</th><th class="num">Oil set aside</th><th class="num">Packed (sheets)</th><th class="num">Packed (job cards)</th><th class="num">Variance</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
            '<div class="mac-crk-sub"><h3>Sheet log</h3><div class="kpr-chips">' + chips + '</div></div>' +
            '<div class="mac-tablewrap" style="max-height:380px"><table class="table mac-crk-log mb-0"><thead><tr><th>Date</th><th>Process</th><th>Batch</th><th>Figures from the sheet</th><th>Page</th></tr></thead><tbody>' +
            (lg || '<tr><td colspan="5" class="text-muted mac-empty-cell">No sheets match.</td></tr>') + '</tbody></table></div></div>';
    }

    // ---- Daily production summaries (MacView dailyProdPanel) ----
    function dailyProdPanel() {
        var all = (D().dailyprod || []).filter(function (x) { return x.id; }).sort(function (a, b) { return String(b.id).localeCompare(String(a.id)); });
        if (!all.length) return '';
        var mon = function (d) { var p = String(d).split('-'), t = new Date(+p[0], +p[1] - 1, +p[2]), k = (t.getDay() + 6) % 7; t.setDate(t.getDate() - k);
            return t.getFullYear() + '-' + String(t.getMonth() + 1).padStart(2, '0') + '-' + String(t.getDate()).padStart(2, '0'); };
        var wk = {};
        all.forEach(function (x) { var m = mon(x.id), w = wk[m] = wk[m] || { m: m, cr: 0, pk: 0, oil: 0, sh: 0, fi: 0, days: 0, fl: 0 };
            w.cr += num(x.cracked); w.pk += num(x.packed); w.oil += num(x.oil); w.sh += num(x.shell); w.fi += num(x.fines); if (num(x.cracked)) w.days++; if (x.flag) w.fl++; });
        var weeks = Object.keys(wk).map(function (k) { return wk[k]; }).sort(function (a, b) { return b.m.localeCompare(a.m); });
        var mx = Math.max.apply(null, weeks.map(function (w) { return w.cr; })) || 1;
        var jcMon = {};
        (D().jobcards || []).forEach(function (c) { if (c.end) { var m = String(c.end).slice(0, 7); jcMon[m] = (jcMon[m] || 0) + num(c.pkg) + num((c.butter && c.butter.lo && c.butter.lo[1]) || 0); } });
        var mo = {};
        all.forEach(function (x) { var m = String(x.id).slice(0, 7), o = mo[m] = mo[m] || { cr: 0, pk: 0, oil: 0, sh: 0, fi: 0 };
            o.cr += num(x.cracked); o.pk += num(x.packed); o.oil += num(x.oil); o.sh += num(x.shell); o.fi += num(x.fines); });
        var mrows = Object.keys(mo).sort().reverse().map(function (m) {
            var o = mo[m], j = jcMon[m] || 0, v = o.pk - j, p = m.split('-');
            return '<tr><td><b>' + esc(new Date(+p[0], +p[1] - 1, 1).toLocaleDateString('en-ZA', { month: 'long', year: 'numeric' })) + '</b></td><td class="num">' + fkg(o.cr) + '</td><td class="num">' + fkg(o.pk) + '</td><td class="num">' + (j ? fkg(j) : '–') + '</td>' +
                '<td class="num">' + (j ? '<b class="' + (v > 0 ? 'kpr-down' : 'kpr-up') + '">' + (v > 0 ? '+' : '') + fmt(v, 0) + ' kg</b>' : '–') + '</td><td class="num">' + fkg(o.oil) + '</td><td class="num">' + fkg(o.sh) + '</td><td class="num">' + fkg(o.fi) + '</td></tr>';
        }).join('');
        var wrows = weeks.map(function (w) {
            return '<tr><td>' + esc(fdate(w.m)) + '</td><td class="num">' + fkg(w.cr) + '</td><td style="width:26%"><div class="mac-wk-bar"><i class="mid" style="width:' + (w.cr / mx * 100) + '%"></i></div></td>' +
                '<td class="num">' + fkg(w.pk) + '</td><td class="num">' + fkg(w.oil) + '</td><td class="num">' + fkg(w.sh) + '</td><td class="num">' + fkg(w.fi) + '</td><td class="num">' + w.days + '</td>' +
                '<td>' + (w.fl ? '<span class="badge kpr-warn">' + w.fl + ' flag' + (w.fl > 1 ? 's' : '') + '</span>' : '') + '</td></tr>';
        }).join('');
        var dl = all.slice(0, 60).map(function (x) {
            var c = function (v, d) { return has(v) ? fmt(v, d) : '–'; };
            return '<tr><td>' + esc(fdate(x.id)) + '</td><td class="num">' + c(x.cracked, 1) + '</td><td class="num">' + c(x.washed, 0) + '</td><td class="num">' + c(x.sorted, 0) + '</td><td class="num">' + c(x.packed, 2) + '</td>' +
                '<td class="num">' + c(x.oil, 2) + '</td><td class="num">' + c(x.shell, 1) + '</td><td class="num">' + c(x.fines, 2) + '</td><td>' + (x.flag ? '<span class="kpr-bad kpr-s">⚠ ' + esc(x.flag) + '</span>' : '') + '</td></tr>';
        }).join('');
        var rec = all.filter(function (x) { return has(x.cracked) || has(x.packed); }).slice(0, 90).reverse();
        var mc = Math.max.apply(null, rec.map(function (x) { return num(x.cracked); }).concat([1])), mp = Math.max.apply(null, rec.map(function (x) { return num(x.packed); }).concat([1]));
        var bars = function (k, m) {
            return rec.map(function (x) {
                return '<div class="kpr-bar" title="' + esc(fdate(x.id) + ': ' + (k === 'cracked' ? 'Cracked' : 'Packed') + ' = ' + fk0(num(x[k])) + (x.flag ? ' ⚠ ' + x.flag : '')) + '">' +
                    '<i class="' + (x.flag ? 'kpr-flag' : '') + (num(x[k]) ? '' : ' kpr-zero') + '" style="height:' + Math.max(1, num(x[k]) / m * 100) + '%"></i></div>';
            }).join('');
        };
        return '<div class="card mac-crkcard">' + secHead('Daily production summaries', 'From the weekly summary sheets (MP5.1.1), 5 Jan to 27 Nov 2026, kept exactly as written with flags. Cross-check only: the packed column is the running daily figure and never adds to stock. Variance = summary packed minus job-card packed (by job-card completion month).') +
            '<div class="mac-crk-sub"><h3>Cracked per day</h3><span class="text-muted">Last ' + rec.length + ' recorded days · amber = flagged on the sheet</span></div><div class="kpr-bars">' + bars('cracked', mc) + '</div>' +
            '<div class="mac-crk-sub"><h3>Packed per day (summary sheets)</h3><span class="text-muted">Cross-check only, not stock</span></div><div class="kpr-bars">' + bars('packed', mp) + '</div>' +
            '<div class="mac-crk-sub"><h3>By month</h3></div><div class="mac-tablewrap"><table class="table mac-crk-log mb-0"><thead><tr><th>Month</th><th class="num">Cracked</th><th class="num">Packed (summary)</th><th class="num">Packed (job cards)</th><th class="num">Variance</th><th class="num">Oil kernel</th><th class="num">Shell</th><th class="num">Shell fines</th></tr></thead><tbody>' + mrows + '</tbody></table></div>' +
            '<div class="mac-crk-sub"><h3>By week</h3><span class="text-muted">Week starting Monday</span></div><div class="mac-tablewrap" style="max-height:420px"><table class="table mac-crk-log mb-0"><thead><tr><th>Week</th><th class="num">Cracked</th><th></th><th class="num">Packed</th><th class="num">Oil kernel</th><th class="num">Shell</th><th class="num">Fines</th><th class="num">Days</th><th></th></tr></thead><tbody>' + wrows + '</tbody></table></div>' +
            '<div class="mac-crk-sub"><h3>Latest 60 days</h3></div><div class="mac-tablewrap" style="max-height:380px"><table class="table mac-crk-log mb-0"><thead><tr><th>Date</th><th class="num">Cracked kg</th><th class="num">Washed cr</th><th class="num">Sorted cr</th><th class="num">Packed kg</th><th class="num">Oil kg</th><th class="num">Shell kg</th><th class="num">Fines kg</th><th>Flag</th></tr></thead><tbody>' + dl + '</tbody></table></div></div>';
    }

    // ---- Completed job cards (MacView jobCardsPanel) ----
    function jobCardsPanel() {
        var L = (D().jobcards || []).filter(function (c) { return c.batch; }).sort(function (a, b) { return String(b.end || '').localeCompare(String(a.end || '')); });
        if (!L.length) return '';
        var bt = function (c) { return num((c.butter && c.butter.lo && c.butter.lo[1]) || 0); };
        var tot = L.reduce(function (a, c) { return a + num(c.kg); }, 0), pk = L.reduce(function (a, c) { return a + num(c.pkg) + bt(c); }, 0);
        var pc = function (v, c) { return num(c.kg) ? fmt(v / num(c.kg) * 100, 1) + '%' : '–'; };
        var rows = L.map(function (c) {
            var p = num(c.pkg) + bt(c), nf = (c.flags || []).length;
            return '<tr><td><b class="mac-mono">' + esc(c.batch) + '</b>' + (nf ? ' <span class="badge kpr-warn">' + nf + '</span>' : '') + '<div class="text-muted kpr-s">' + esc(c.sup || '') + '</div></td>' +
                '<td>' + esc(fdate(c.start)) + (c.end && c.end !== c.start ? ' – ' + esc(fdate(c.end)) : '') + '</td><td class="num">' + fkg(c.kg) + '</td><td class="num"><b>' + fkg(p) + '</b></td>' +
                '<td class="num">' + pc(p, c) + '</td><td class="num">' + pc(num(c.oil), c) + '</td><td class="num">' + pc(num(c.shell), c) + '</td><td class="num">' + pc(num(c.fines), c) + '</td><td class="num">' + fmt(c.ctn) + '</td>' +
                '<td>' + (c.flags || []).map(function (f) { return '<div class="kpr-bad kpr-s">⚠ ' + esc(f) + '</div>'; }).join('') + '</td></tr>';
        }).join('');
        return '<div class="card mac-crkcard">' + secHead('Completed job cards', 'Packed kg here is what updates finished goods (job card MP5.2.3.11). Percentages are of kg received after the pre-sizer. Backlog of ' + L.length + ' cards, kept as written, flags shown.') +
            '<div class="mac-tiles">' + tile('Job cards', String(L.length), fkg(tot) + ' received') + tile('Sound kernel + butter packed', fkg(pk), pc(pk, { kg: tot }) + ' of received') + '</div>' +
            '<div class="mac-tablewrap" style="max-height:560px"><table class="table mac-crk-log mb-0"><thead><tr><th>Batch</th><th>Packed on</th><th class="num">Received</th><th class="num">Packed kg</th><th class="num">Yield</th><th class="num">Oil kernel</th><th class="num">Shell</th><th class="num">Fines</th><th class="num">Cartons</th><th>Flags</th></tr></thead><tbody>' + rows + '</tbody></table></div></div>';
    }

    function render() {
        var el = document.getElementById('kpReports');
        if (!el) return;
        if (state.loading && !state.loaded) { el.innerHTML = '<div class="card mac-crkcard"><div class="text-muted py-2"><i class="fas fa-spinner fa-spin me-2"></i>Loading&hellip;</div></div>'; return; }
        var gs = typeof GrowerStatement !== 'undefined'
            ? '<div class="card mac-crkcard gs-card">' + secHead('Grower statements', 'Each finished batch\'s report for the grower: approve, send, invoice received, paid.') + '<div id="kprGs"></div></div>' : '';
        // Oil kernel / cracker dust / butter to the oil plant (js/oil-transfer.js); hidden without access.
        var ot = typeof OilTransfer !== 'undefined'
            ? '<div class="card mac-crkcard ot-card">' + secHead('To the oil plant', 'Oil kernel waiting here, loads sent and weighed in at the oil plant.') + '<div id="kprOt"></div></div>' : '';
        var html = sheetsPanel() + dailyProdPanel() + jobCardsPanel();
        el.innerHTML = ot + gs + (html || '<div class="card mac-crkcard"><div class="text-muted py-2">No production sheets, daily summaries or job cards to show.</div></div>');
        if (ot) OilTransfer.panel(document.getElementById('kprOt'), { quietIfHidden: true });
        if (gs) GrowerStatement.list(document.getElementById('kprGs'), { quietIfHidden: true });
    }

    function bind() {
        $(document).off('.kpr');
        $(document).on('change.kpr', '#kprShBatch', function () { state.batch = this.value; render(); });
        $(document).on('click.kpr', '#kpReports [data-kpr-shtype]', function () { state.type = this.getAttribute('data-kpr-shtype'); render(); });
    }

    return {
        /** Called by _kernelProductionGrid.setStep('reports'). Loads once per visit to the page. */
        show: function () {
            bind();
            if (state.loaded && document.querySelector('#kpReports .mac-crkcard')) return;
            var d = typeof _dataFunctions !== 'undefined' ? _dataFunctions : null;
            var token = ++state.token;
            state.loading = true; state.loaded = false;
            render();
            if (!d || typeof d.getMacviewProductionReports !== 'function') {
                state.loading = false; state.loaded = true; render();
                return;
            }
            Promise.resolve(d.getMacviewProductionReports()).then(function (res) {
                if (token !== state.token) return;
                state.data = res; state.loading = false; state.loaded = true; render();
            }).catch(function () { state.loading = false; state.loaded = true; render(); });
        }
    };
}());
