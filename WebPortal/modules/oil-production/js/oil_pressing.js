/**
 * Oil Production > Pressing (Mike's MacView viewPressing, round 4, 29 Nov 2026).
 *
 * Oil out against the monthly targets (the same numbers as Targets / Budgets, scaled to the period
 * on Mike's rule: whole months in full, other days at month / 4 per 7 days), oil yield %, kg per
 * production day, and crude/food oil against oil cake per day, week or month.
 *
 * Data: get_oil_pressing(from, to) (migration 20261129090000). Oil kg come from finished
 * production lots (the same rule the reports use for the oil targets). Yield is oil kg out over
 * the raws RECEIVED in the period (oil kernel and kernel dust in full, cracker dust at half, as
 * MacView does); we don't record what went into the press each day, so the screen says so.
 *
 * Security: every value goes into the DOM through esc().
 */
var _oilPressing = (function () {
    'use strict';

    var NS = '.opPress';
    var state = { period: 'this-month', data: null, ticket: 0 };

    function esc(v) { return (typeof _common !== 'undefined' && _common.escapeHtml) ? _common.escapeHtml(v) : String(v == null ? '' : v); }
    function n(v) { var x = Number(v); return isFinite(x) ? x : 0; }
    function kg(v) { return n(v).toLocaleString('en-US', { maximumFractionDigits: 0 }) + ' kg'; }
    function sum(days, k) { return days.reduce(function (a, d) { return a + n(d[k]); }, 0); }

    function shell() {
        var $p = $('#opPanePressing');
        if ($p.children().length) return;
        $p.html(
            '<div class="d-flex flex-wrap align-items-end gap-3 mb-3">' +
            '<label class="mb-0" for="opPressPeriod"><span class="d-block small text-muted">Period</span><select class="form-select" id="opPressPeriod"></select></label>' +
            '<label class="mb-0 d-none op-press-custom" for="opPressFrom"><span class="d-block small text-muted">From</span><input type="date" class="form-control" id="opPressFrom"></label>' +
            '<label class="mb-0 d-none op-press-custom" for="opPressTo"><span class="d-block small text-muted">To</span><input type="date" class="form-control" id="opPressTo"></label>' +
            '</div><div id="opPressBody"><div class="text-muted py-4"><i class="fas fa-spinner fa-spin me-2"></i>Loading&hellip;</div></div>');
        // Reopen on the period last chosen here (js/mac-remember.js); a custom date range is not kept.
        var keptPeriod = typeof MacRemember !== 'undefined' ? MacRemember.get('oilPressing.period', null) : null;
        if (keptPeriod && keptPeriod !== 'custom' && MacPeriods.optionsHtml(state.period).indexOf('value="' + keptPeriod + '"') >= 0) state.period = keptPeriod;
        $('#opPressPeriod').html(MacPeriods.optionsHtml(state.period));
        $p.off(NS)
            .on('change' + NS, '#opPressPeriod', function () {
                state.period = this.value;
                if (typeof MacRemember !== 'undefined') MacRemember.set('oilPressing.period', state.period);
                $('.op-press-custom').toggleClass('d-none', state.period !== 'custom');
                load();
            })
            .on('change' + NS, '#opPressFrom, #opPressTo', function () { if (state.period === 'custom') load(); });
    }

    async function load() {
        var r = MacPeriods.range(state.period, $('#opPressFrom').val(), $('#opPressTo').val());
        if (MacPeriods.addDays(r.from, 400) < r.to) r.from = MacPeriods.addDays(r.to, -400);
        var t = ++state.ticket;
        $('#opPressBody').html('<div class="text-muted py-4"><i class="fas fa-spinner fa-spin me-2"></i>Loading&hellip;</div>');
        var d = await dataFunctions.getOilPressing(r.from, r.to);
        if (t !== state.ticket) return;
        if (!d || d.success === false) {
            $('#opPressBody').html('<div class="alert alert-warning">' + esc((d && d.error) || 'The pressing summary is not set up on this database yet.') + '</div>');
            return;
        }
        state.data = d;
        render(r);
    }

    function bar(pct) {
        var cls = pct >= 100 ? 'bg-success' : pct >= 80 ? 'bg-warning' : 'bg-danger';
        return '<div class="progress my-1" style="height:6px" role="progressbar" aria-valuenow="' + Math.round(pct) + '" aria-valuemin="0" aria-valuemax="100">' +
            '<div class="progress-bar ' + cls + '" style="width:' + Math.min(100, Math.max(0, pct)) + '%"></div></div>';
    }

    function tile(label, value, target, sub) {
        var pct = target ? n(value) / n(target) * 100 : null;
        return '<div class="col-6 col-lg-3"><div class="card h-100"><div class="card-body p-2">' +
            '<div class="small text-muted">' + esc(label) + '</div><div class="fs-5 fw-semibold">' + esc(kg(value)) + '</div>' +
            (pct != null ? bar(pct) + '<div class="small">Target ' + esc(kg(target)) + ' · <strong>' + esc(Math.round(pct) + '%') + '</strong></div>'
                         : '<div class="small text-muted">No target set for this period (Finance &gt; Budgets or Targets)</div>') +
            (sub ? '<div class="small text-muted">' + sub + '</div>' : '') + '</div></div></div>';
    }

    function plain(label, value, sub) {
        return '<div class="col-6 col-lg-3"><div class="card h-100"><div class="card-body p-2"><div class="small text-muted">' + esc(label) + '</div>' +
            '<div class="fs-5 fw-semibold">' + value + '</div>' + (sub ? '<div class="small text-muted">' + sub + '</div>' : '') + '</div></div></div>';
    }

    // Day bars up to ~6 weeks, then weeks (Monday) up to ~4 months, then months.
    function buckets(days) {
        var len = days.length, out = [], map = {};
        days.forEach(function (d) {
            var k, l;
            if (len <= 45) { k = d.date; l = MacPeriods.day(d.date).replace(/ \d{4}$/, ''); }
            else if (len <= 120) {
                var dt = new Date(d.date + 'T00:00:00Z'), back = (dt.getUTCDay() + 6) % 7;
                k = MacPeriods.addDays(d.date, -back); l = 'Wk of ' + MacPeriods.day(k).replace(/ \d{4}$/, '');
            } else { k = d.date.slice(0, 7); l = MacPeriods.day(k + '-01').replace(/^1 /, ''); }
            if (!map[k]) { map[k] = { l: l, oil: 0, cake: 0 }; out.push(map[k]); }
            map[k].oil += n(d.food_kg) + n(d.cosmetic_kg);
            map[k].cake += n(d.cake_kg);
        });
        return out;
    }

    function chart(days) {
        var bk = buckets(days), mx = Math.max(1, Math.max.apply(null, bk.map(function (b) { return Math.max(b.oil, b.cake); })));
        if (!bk.some(function (b) { return b.oil || b.cake; })) {
            return '<div class="text-muted small py-3">No oil or cake in this period.</div>';
        }
        return '<div class="op-press-chart" role="img" aria-label="Oil and oil cake produced per period">' + bk.map(function (b) {
            return '<div class="op-press-col" title="' + esc(b.l + ': oil ' + kg(b.oil) + ', cake ' + kg(b.cake)) + '">' +
                '<div class="op-press-bars"><i class="op-press-oil" style="height:' + (b.oil / mx * 100) + '%"></i><i class="op-press-cake" style="height:' + (b.cake / mx * 100) + '%"></i></div>' +
                '<div class="op-press-lbl">' + esc(b.l) + '</div></div>';
        }).join('') + '</div>' +
            '<div class="small mt-1"><i class="op-press-key op-press-oil"></i> Oil (crude + food grade) <i class="op-press-key op-press-cake ms-3"></i> Oil cake</div>';
    }

    function render(r) {
        var D = state.data, days = D.days || [], T = D.targets || {};
        var food = sum(days, 'food_kg'), cos = sum(days, 'cosmetic_kg'), prot = sum(days, 'protein_kg'), cake = sum(days, 'cake_kg'), raws = sum(days, 'raws_kg');
        var oil = food + cos;
        var prodDays = days.filter(function (d) { return n(d.food_kg) + n(d.cosmetic_kg) + n(d.protein_kg) > 0; }).length;
        var yieldPct = raws > 0 ? oil / raws * 100 : null;

        var h = '<div class="small text-muted mb-2">' + esc(MacPeriods.day(r.from)) + ' to ' + esc(MacPeriods.day(r.to)) + ' · ' + esc(prodDays) + ' production day' + (prodDays === 1 ? '' : 's') + '</div>';
        h += '<div class="row g-2 mb-3">' +
            tile('Crude (cosmetic) oil', cos, T.oil_cosmetic_produced_kg, prodDays ? esc(kg(cos / prodDays)) + ' per production day' : '') +
            tile('Food grade oil', food, T.oil_food_grade_produced_kg, prodDays ? esc(kg(food / prodDays)) + ' per production day' : '') +
            tile('Protein', prot, T.oil_protein_produced_kg, '') +
            plain('Oil yield', yieldPct != null ? esc(yieldPct.toFixed(1) + '%') : '—',
                yieldPct != null ? esc(kg(oil)) + ' oil from ' + esc(kg(raws)) + ' raws received (cracker dust counted at half). We don\'t record the raws pressed each day, so this is a guide.'
                                 : 'Needs oil raws received in the period.') +
            '</div>';
        h += '<div class="row g-2 mb-3">' +
            plain('Oil per production day', prodDays ? esc(kg(oil / prodDays)) : '—', 'crude and food grade together') +
            plain('Oil cake produced', esc(kg(cake)), cake ? (prodDays ? esc(kg(cake / prodDays)) + ' per production day' : '') : 'Log cake on the Oil cake tab') +
            '</div>';
        h += '<div class="card mb-3"><div class="card-header"><strong>Oil against oil cake</strong></div><div class="card-body">' + chart(days) + '</div></div>';
        $('#opPressBody').html(h);
    }

    function show() {
        shell();
        load();
    }

    return { show: show };
})();
