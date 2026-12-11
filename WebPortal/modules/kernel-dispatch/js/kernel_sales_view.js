/**
 * Sales page (route kernel-dispatch-grid), laid out exactly like Mike's MacView "kernel-sales" view
 * (viewSales in the prototype; Henry, 30 Nov 2026):
 *   period bar (js/mac-period-bar.js) -> one "Kernel sales" card:
 *     tiles  Kernel sold · Sales value (budget bar) · Average price · Invoices, each with ▲/▼ vs the period before
 *     By product (cartons, kg, R) and By customer (kg, R)
 *     Sales register, VAT excluded, grouped by week (Mon-Sun)
 * "+ Sale" opens our dispatch flow (kernel_dispatch_grid.js showOrders).
 *
 * Data: get_data_kernel_sales_lines (paged, 500 a page) and the monthly sales budget from get_budget_year (the same
 * source Sales > Today uses; part months on Mike's rule = MacTargetChart.scaleMonth = budget_scale_month).
 * Rand values come back empty from the server for roles without "See costs and prices" (migration
 * 20261128170000) and the page also checks MacPriceAccess: those roles get no rand tiles or columns.
 * Security: DB text goes into the DOM with .text() / createTextNode only.
 */
var _kernelSalesView = (function () {
    'use strict';

    var PAGE = 500, MAX_PAGES = 40, REGISTER_MAX = 1000;
    var state = { bar: null, range: null, lines: {}, budgets: {}, ticket: 0 };

    function num(v) { var n = Number(v); return isFinite(n) ? n : 0; }
    function has(v) { return v !== null && v !== undefined && v !== '' && isFinite(Number(v)); }
    function fmt(v, dp) { return num(v).toLocaleString('en-US', { minimumFractionDigits: dp || 0, maximumFractionDigits: dp || 0 }); }
    function fkg(v) { return fmt(v, 2) + ' kg'; }
    function rand(v) { return 'R ' + fmt(v, 2); }
    function el(tag, cls, text) {
        var $e = $(document.createElement(tag));
        if (cls) $e.attr('class', cls);
        if (text != null) $e.text(String(text));
        return $e;
    }
    function rowsOf(raw) { return Array.isArray(raw) ? raw : (raw && Array.isArray(raw.data) ? raw.data : []); }
    function prices() { return typeof MacPriceAccess === 'undefined' || MacPriceAccess.canSee(); }
    var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    var WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    function dm(s) { return Number(s.slice(8, 10)) + ' ' + MON[Number(s.slice(5, 7)) - 1]; }
    function wdm(s) { return WD[new Date(s + 'T00:00:00Z').getUTCDay()] + ', ' + dm(s); }
    function product(r) { return r.style_code || r.description || r.item_code || '–'; }
    function day(x) { return String(x.sale_date || '').slice(0, 10); }

    // ---------------------------------------------------------------- data

    async function loadLines(from, to, force) {
        var key = from + '|' + to;
        if (!force && state.lines[key]) return state.lines[key];
        var out = [];
        for (var p = 0; p < MAX_PAGES; p++) {
            var page = rowsOf(await dataFunctions.getDataKernelSalesLines(from, to, PAGE, p * PAGE, null, !!force));
            out = out.concat(page);
            var total = page.length ? num(page[0].total_count) : 0;
            if (page.length < PAGE || (total && out.length >= total)) break;
        }
        state.lines[key] = out;
        return out;
    }

    /** Monthly kernel sales budget (R excl. VAT) for each financial year the period touches: { 'YYYY-MM-01': R }. */
    async function loadBudget(from, to, force) {
        var out = {};
        if (!prices() || typeof dataFunctions.getBudgetYear !== 'function') return out;
        var a = parseInt(MacPeriods.fyName(from).slice(2), 10), b = parseInt(MacPeriods.fyName(to).slice(2), 10);
        for (var fy = a; fy <= b && fy < a + 4; fy++) {
            if (force || !state.budgets[fy]) {
                var d = await dataFunctions.getBudgetYear(fy);
                state.budgets[fy] = (d && d.success !== false) ? d : { lines: [] };
            }
            (state.budgets[fy].lines || []).forEach(function (l) {
                if (l.key !== 'kernel_sales_excl_vat_zar' || l.hidden) return;
                (l.months || []).forEach(function (m) { if (has(m.budget)) out[String(m.month).slice(0, 10)] = Number(m.budget); });
            });
        }
        return out;
    }

    /** Budget for from..to: whole months in full, other days at month / 28 (MacView mScale, our budget_scale_month). */
    function budgetFor(months, from, to) {
        var total = 0, m = from.slice(0, 7) + '-01';
        while (m <= to) {
            var next = MacPeriods.addMonths(m, 1), end = MacPeriods.addDays(next, -1);
            if (months[m] > 0) total += MacTargetChart.scaleMonth(months[m], m < from ? from : m, end > to ? to : end) || 0;
            m = next;
        }
        return total || null;
    }

    function totals(lines) {
        var t = { kg: 0, cartons: 0, value: 0, inv: {}, cust: {} };
        lines.forEach(function (r) {
            t.kg += num(r.quantity_kg); t.cartons += num(r.cartons); t.value += num(r.vat_excl_zar);
            t.inv[r.invoice_number || r.id] = 1; t.cust[r.customer_name || ''] = 1;
        });
        t.nInv = Object.keys(t.inv).length; t.nCust = Object.keys(t.cust).length; t.n = lines.length;
        return t;
    }

    // ---------------------------------------------------------------- render (MacView markup, our class names)

    /** MacView trendH: "▲ 12.3%  vs previous 7 days (R 1,234.00)". */
    function trend(cur, prev, word, f) {
        if (!has(prev) || !has(cur) || (!cur && !prev)) return null;
        var $r = el('div', 'mac-trd-r'), d, txt, c;
        if (!prev) { $r.append(el('span', 'mac-trd up', '▲ new'), el('span', null, 'vs nil ' + word)); return $r; }
        d = (cur - prev) / Math.abs(prev) * 100; txt = fmt(Math.abs(d), 1) + '%';
        c = Math.abs(d) < 0.05 ? 'flat' : d > 0 ? 'up' : 'down';
        $r.attr('title', word + ': ' + f(prev));
        $r.append(el('span', 'mac-trd ' + c, (c === 'up' ? '▲' : c === 'down' ? '▼' : '▬') + ' ' + txt), el('span', null, 'vs ' + word + ' (' + f(prev) + ')'));
        return $r;
    }

    function tile(label, value, $trend, $small, $bar) {
        var $t = el('div', 'mac-tile').append(el('span', null, label), el('b', null, value));
        if ($trend) $t.append($trend);
        if ($bar) $t.append($bar);
        return $t.append($small);
    }

    function renderTiles(T, P, budget, R) {
        var word = state.range.word;
        var $box = $('#kdSalesTiles').empty();
        $box.append(tile('Kernel sold', fkg(T.kg), trend(T.kg, P.kg, word, fkg), el('small', null, fmt(T.cartons) + ' cartons')));
        if (R) {
            var pp = budget ? T.value / budget * 100 : 0, c = pp >= 100 ? 'up' : pp >= 80 ? 'mid' : 'down';
            var $small = el('small', null, 'excl. VAT');
            if (budget) $small.append(document.createTextNode(' · Budget ' + rand(budget) + ' · '), el('b', c, fmt(pp) + '%'));
            var $bar = budget ? el('div', 'mac-wk-bar').append(el('i', c).css('width', Math.min(100, pp).toFixed(1) + '%')) : null;
            $box.append(tile('Sales value', rand(T.value), trend(T.value, P.value, word, rand), $small, $bar));
            $box.append(tile('Average price', T.kg ? rand(T.value / T.kg) + '/kg' : '–',
                T.kg && P.kg ? trend(T.value / T.kg, P.value / P.kg, word, rand) : null, el('small', null, 'weighted by kg')));
        }
        $box.append(tile('Invoices', fmt(T.nInv), trend(T.nInv, P.nInv, word, function (v) { return fmt(v); }),
            el('small', null, fmt(T.nCust) + ' customer' + (T.nCust === 1 ? '' : 's') + ' · ' + fmt(T.n) + ' lines')));
    }

    function groupBy(lines, keyFn) {
        var m = {};
        lines.forEach(function (r) {
            var k = keyFn(r), g = m[k] = m[k] || { k: k, kg: 0, value: 0, cartons: 0 };
            g.kg += num(r.quantity_kg); g.value += num(r.vat_excl_zar); g.cartons += num(r.cartons);
        });
        return Object.keys(m).map(function (k) { return m[k]; });
    }

    function renderMini(target, list, cells) {
        var $tb = $(target).empty();
        if (!list.length) { $tb.append($('<tr>').append(el('td', 'text-muted', '–'))); return; }
        list.forEach(function (g) { var $tr = $('<tr>'); cells(g).forEach(function (c) { $tr.append(c); }); $tb.append($tr); });
    }

    function renderRegister(lines, R) {
        var cols = [['Date · customer'], ['Invoice'], ['Product'], ['Code'], ['Cartons', 1], ['kg', 1]].concat(R ? [['R/kg', 1], ['Value', 1]] : []).concat([['']]);
        var $head = $('#kdRegisterHead').empty();
        cols.forEach(function (c) { $head.append(el('th', c[1] ? 'num' : null, c[0])); });
        var $tb = $('#kdRegisterBody').empty();
        if (!lines.length) {
            $tb.append($('<tr>').append(el('td', 'text-muted mac-empty-cell', 'No kernel sales in this period.').attr('colspan', cols.length)));
            return;
        }
        var rows = lines.slice().sort(function (a, b) {
            return day(b).localeCompare(day(a)) || String(a.invoice_number || '').localeCompare(String(b.invoice_number || ''));
        });
        var weeks = {};
        rows.forEach(function (x) {
            var w = MacPeriods.mondayOf(day(x)), g = weeks[w] = weeks[w] || { kg: 0, cartons: 0, value: 0 };
            g.kg += num(x.quantity_kg); g.cartons += num(x.cartons); g.value += num(x.vat_excl_zar);
        });
        var last = null;
        rows.slice(0, REGISTER_MAX).forEach(function (x, i) {
            var d = day(x), w = MacPeriods.mondayOf(d);
            if (w !== last) {
                last = w;
                var g = weeks[w];
                if (i) $tb.append($('<tr class="mac-crk-gap">').append(el('td').attr('colspan', cols.length)));
                var $g = $('<tr class="mac-crk-day">').append(el('td', null, 'Week ' + MacPeriods.isoWeek(w) + ' · ' + dm(w) + ' – ' + dm(MacPeriods.addDays(w, 6))).attr('colspan', 4),
                    el('td', 'num', fmt(g.cartons)), el('td', 'num', fmt(g.kg, 2)));
                if (R) $g.append(el('td', 'num', g.kg ? rand(g.value / g.kg) : ''), el('td', 'num', rand(g.value)));
                $tb.append($g.append(el('td')));
            }
            var $tr = $('<tr>');
            $tr.append(el('td').append(el('span', 'text-muted me-2', wdm(d))).append(document.createTextNode(x.customer_name || '–')));
            $tr.append(el('td', 'mac-mono', x.invoice_number || ''));
            $tr.append(el('td', null, product(x)));
            $tr.append(el('td', 'text-muted mac-code-cell', x.item_code || ''));
            $tr.append(el('td', 'num', fmt(x.cartons)), el('td', 'num', fmt(x.quantity_kg, 2)));
            if (R) {
                $tr.append(el('td', 'num', has(x.price_per_kg) ? rand(x.price_per_kg) : '–'));
                $tr.append(el('td', 'num').append(el('b', null, has(x.vat_excl_zar) ? rand(x.vat_excl_zar) : 'no price')));
            }
            $tb.append($tr.append(el('td')));
        });
        if (rows.length > REGISTER_MAX) {
            $tb.append($('<tr>').append(el('td', 'text-muted small', 'Showing the newest ' + REGISTER_MAX + ' of ' + rows.length + ' lines. Sales > Sales figures downloads them all.').attr('colspan', cols.length)));
        }
    }

    async function load(force) {
        if (!state.range || typeof dataFunctions === 'undefined' || !dataFunctions.getDataKernelSalesLines) return;
        var r = state.range, my = ++state.ticket;
        var lo = r.pFrom && r.pFrom < r.from ? r.pFrom : r.from, hi = r.pTo && r.pTo > r.to ? r.pTo : r.to;
        var all, months;
        try {
            var res = await Promise.all([loadLines(lo, hi, force), loadBudget(r.from, r.to, force).catch(function () { return {}; })]);
            all = res[0]; months = res[1];
        } catch (e) {
            if (my !== state.ticket) return;
            console.error('[Sales] sales lines failed:', e);
            $('#kdSalesTiles').empty().append(el('div', 'alert alert-warning mb-0', 'Sales figures could not be loaded for your role. + Sale still opens the orders.'));
            $('#kdByProduct, #kdByCustomer, #kdRegisterHead, #kdRegisterBody').empty();
            return;
        }
        if (my !== state.ticket) return;
        var cur = all.filter(function (x) { var d = day(x); return d >= r.from && d <= r.to; });
        var prev = r.pFrom ? all.filter(function (x) { var d = day(x); return d >= r.pFrom && d <= r.pTo; }) : [];
        // Rand only when this role may see prices AND the server sent them (an empty period still shows R 0.00, as MacView does).
        var R = prices() && (!cur.length || cur.some(function (x) { return has(x.vat_excl_zar); }));
        renderTiles(totals(cur), totals(prev), budgetFor(months, r.from, r.to), R);
        renderMini('#kdByProduct', groupBy(cur, product).sort(function (a, b) { return b.kg - a.kg; }), function (g) {
            return [el('td', null, g.k), el('td', 'num', fmt(g.cartons) + ' ctn'), el('td', 'num', fmt(g.kg, 2) + ' kg')].concat(R ? [el('td', 'num', rand(g.value))] : []);
        });
        renderMini('#kdByCustomer', groupBy(cur, function (x) { return x.customer_name || '–'; }).sort(function (a, b) { return R ? b.value - a.value : b.kg - a.kg; }), function (g) {
            return [el('td', null, g.k), el('td', 'num', fmt(g.kg, 2) + ' kg')].concat(R ? [el('td', 'num', rand(g.value))] : []);
        });
        renderRegister(cur, R);
    }

    function init() {
        if (typeof MacPeriodBar === 'undefined' || typeof MacPeriods === 'undefined') return;
        state.bar = MacPeriodBar.mount(document.getElementById('kdPeriodBar'), {
            preset: '7d',
            remember: 'kernelSales.period',
            onChange: function (r) { state.range = r; load(false); }
        });
        state.range = state.bar ? state.bar.range() : MacPeriods.range('7d');
        load(false);
    }

    /** Refresh in the orders dialog: fetch again (pricing an order records new sales lines). */
    function refresh() { state.lines = {}; state.budgets = {}; return load(true); }

    return { init: init, refresh: refresh };
})();
