/**
 * MacTargetChart: MacView's "against target" tiles and daily/weekly bar chart with a target line
 * (Mike's spec: Cracking card M:2947-2960, Sound kernel packed M:2899-2923). Used by Silos (cracking
 * against the daily target) and the Kernel dashboard (packing against the monthly budget).
 *
 * Targets follow the company calendar: a day's target = daily target x that day's working value
 * (company_calendar_days: weekday 1, half day 0.5, weekend / holiday / shutdown / closed 0). Days the
 * calendar marks "no cracking" can be zeroed by the caller (Silos does; packing does not).
 *
 * Pure maths + HTML strings (escaped). Colours come from css/mac-target-chart.css tokens only.
 * Loaded in the browser (window.MacTargetChart) and by scripts/verify-mac-target-chart.mjs under Node.
 */
(function (root, factory) {
    var api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.MacTargetChart = api;
}(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    function pad(n) { return String(n).padStart(2, '0'); }
    function parse(iso) { var p = String(iso).split('-'); return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2])); }
    function iso(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
    function addDays(s, n) { var d = parse(s); d.setDate(d.getDate() + n); return iso(d); }
    function daysBetween(a, b) { return Math.round((parse(b) - parse(a)) / 864e5); }
    function esc(s) {
        return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    /** Monday-first week holding the date. */
    function weekOf(s) { var d = parse(s); var from = addDays(s, -((d.getDay() + 6) % 7)); return { from: from, to: addDays(from, 6) }; }
    function monthOf(s) { var d = parse(s); var from = iso(new Date(d.getFullYear(), d.getMonth(), 1)); return { from: from, to: iso(new Date(d.getFullYear(), d.getMonth() + 1, 0)) }; }

    /**
     * Working value per day from get_company_calendar days ({day, value, kind}). Missing days (calendar not
     * loaded) fall back to Monday-Friday = 1, weekend = 0, MacView's default. opts.noCrackingIsOff zeroes
     * days the calendar marks 'no_cracking'.
     */
    function workMap(calendarDays, from, to, opts) {
        opts = opts || {};
        var given = {};
        (calendarDays || []).forEach(function (c) {
            if (!c || !c.day) return;
            var v = Number(c.value);
            if (opts.noCrackingIsOff && c.kind === 'no_cracking') v = 0;
            given[String(c.day).slice(0, 10)] = isFinite(v) ? v : 0;
        });
        var out = {};
        for (var d = from; d <= to; d = addDays(d, 1)) {
            if (Object.prototype.hasOwnProperty.call(given, d)) out[d] = given[d];
            else { var w = parse(d).getDay(); out[d] = (w === 0 || w === 6) ? 0 : 1; }
        }
        return out;
    }

    function sumWork(work, from, to) {
        var t = 0;
        for (var d = from; d <= to; d = addDays(d, 1)) t += work[d] || 0;
        return t;
    }

    /**
     * Mike's part-month rule for a MONTHLY budget (MacView M:3697-3720, our budget_scale_month): a whole
     * calendar month counts in full; any other day counts month / 28 (= month / 4 / 7).
     */
    function scaleMonth(monthly, from, to) {
        if (!(monthly > 0)) return null;
        var t = 0, x = from;
        while (x <= to) {
            var m = monthOf(x);
            if (x === m.from && m.to <= to) { t += monthly; x = addDays(m.to, 1); } else { t += monthly / 28; x = addDays(x, 1); }
        }
        return Math.round(t * 100) / 100;
    }

    /**
     * A month budget spread over that month's working days (company calendar): the target for one day.
     * monthWork = working days in that whole month. 0 on a non-working day.
     */
    function dayTargetFromMonth(monthly, dayWork, monthWork) {
        if (!(monthly > 0) || !(monthWork > 0) || !(dayWork > 0)) return 0;
        return monthly / monthWork * dayWork;
    }

    /** Daily buckets up to 31 days, else ISO weeks (MacView chBuckets). */
    function buckets(from, to, today) {
        var out = [], n = daysBetween(from, to) + 1;
        if (n <= 31) {
            for (var d = from; d <= to; d = addDays(d, 1)) out.push({ from: d, to: d, daily: true, today: d === today });
            return out;
        }
        for (var a = weekOf(from).from; a <= to; a = addDays(a, 7)) {
            var b = addDays(a, 6);
            out.push({ from: a < from ? from : a, to: b > to ? to : b, daily: false, today: today >= a && today <= b });
        }
        return out;
    }

    /** MacView barCls: no value / at or above target / within 80% / below. */
    function barClass(v, tg) { return !v ? 'z' : !tg ? 'pk' : v >= tg ? 'up' : v >= tg * 0.8 ? 'mid' : 'low'; }
    function pctClass(p) { return p >= 100 ? 'up' : p >= 80 ? 'mid' : 'low'; }

    /** Working days (target > 0) from `from` to min(to, today) that reached their target: { hit, of }. */
    function daysOnTarget(valueByDay, targetByDay, from, to, today) {
        var end = to > today ? today : to, hit = 0, of = 0;
        for (var d = from; d <= end; d = addDays(d, 1)) {
            var tg = targetByDay[d] || 0;
            if (tg <= 0) continue;
            of++;
            if ((valueByDay[d] || 0) >= tg) hit++;
        }
        return { hit: hit, of: of };
    }

    // ---------------------------------------------------------------- HTML

    /** tiles: [{ label, value, sub, pct (0..), hint }] -> MacView .crk-tiles look. Text is escaped; sub may pass html via subHtml. */
    function tilesHtml(tiles) {
        return '<div class="mtc-tiles">' + tiles.map(function (t) {
            var bar = t.pct != null && isFinite(t.pct)
                ? '<div class="mtc-meter"><i class="' + pctClass(t.pct) + '" style="width:' + Math.max(0, Math.min(100, t.pct)).toFixed(1) + '%"></i></div>' : '';
            return '<div class="mtc-tile"' + (t.hint ? ' title="' + esc(t.hint) + '"' : '') + '><span>' + esc(t.label) + '</span><b>' + esc(t.value) + '</b>' + bar +
                '<small>' + (t.subHtml != null ? t.subHtml : esc(t.sub || '')) + '</small></div>';
        }).join('') + '</div>';
    }

    /**
     * bars: [{ from, to, daily, today, value, target, label, title, dayAttr }]; fmt(v) formats bar labels.
     * opts.legend: text after the target swatch. opts.barClass: extra class on each bar (e.g. clickable day).
     */
    function chartHtml(bars, opts) {
        opts = opts || {};
        var mx = 0;
        bars.forEach(function (b) { mx = Math.max(mx, b.value || 0, b.target || 0); });
        mx = mx || 1;
        var many = bars.length > 16;
        var cols = bars.map(function (b) {
            var v = b.value || 0, tg = b.target || 0, h = Math.max(0, v) / mx * 92;
            var label = b.label || (b.daily ? String(parse(b.from).getDate()) : 'W');
            var tag = b.dayAttr ? 'button type="button"' : 'div';
            var close = b.dayAttr ? 'button' : 'div';
            return '<' + tag + ' class="mtc-b' + (tg ? '' : ' off') + (b.today ? ' today' : '') + (opts.barClass ? ' ' + opts.barClass : '') + '"' +
                (b.dayAttr ? ' data-day="' + esc(b.dayAttr) + '"' : '') + ' title="' + esc(b.title || '') + '">' +
                '<div class="mtc-col"><i class="' + barClass(v, tg) + '" style="height:' + h.toFixed(1) + '%">' +
                (v && !many ? '<b class="mtc-v' + (h < 14 ? ' above' : '') + '">' + esc(opts.fmt ? opts.fmt(v) : v) + '</b>' : '') + '</i>' +
                (tg ? '<em style="bottom:' + (tg / mx * 92).toFixed(1) + '%"></em>' : '') + '</div>' +
                '<span class="mtc-lab">' + esc(label) + '</span></' + close + '>';
        }).join('');
        return '<div class="mtc-chart">' + (opts.title || opts.legend ? '<div class="mtc-ct"><span>' + esc(opts.title || '') + '</span>' +
            (opts.legend ? '<span><i class="mtc-lg"></i>' + esc(opts.legend) + '</span>' : '') + '</div>' : '') +
            '<div class="mtc-bars' + (many ? ' many' : '') + '">' + cols + '</div></div>';
    }

    return {
        addDays: addDays, weekOf: weekOf, monthOf: monthOf, daysBetween: daysBetween,
        workMap: workMap, sumWork: sumWork, scaleMonth: scaleMonth, dayTargetFromMonth: dayTargetFromMonth,
        buckets: buckets, barClass: barClass, pctClass: pctClass, daysOnTarget: daysOnTarget,
        tilesHtml: tilesHtml, chartHtml: chartHtml, esc: esc
    };
}));
