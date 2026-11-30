/**
 * Shared period picker for performance screens (Suppliers, Customers, Shell; MacView round 3).
 * Same presets and "period before" rules as Transporters > Performance & spend, so arrows on
 * every screen compare like with like. Financial year = April to March.
 *
 *   MacPeriods.optionsHtml(selected)           <option> list for a <select> (the old dropdown presets)
 *   MacPeriods.range(preset, from, to, offset) { from, to, pFrom, pTo, word, tag }
 *   MacPeriods.BAR                             MacView period bar choices (js/mac-period-bar.js draws them)
 *   MacPeriods.trend(cur, prev, goodUp)        "↑ 12%" span (goodUp false = rising is bad)
 *   MacPeriods.today()                         SAST date as YYYY-MM-DD
 *
 * MacView period bar (30 Nov 2026), same as Mike's prototype: Today, 7 days, 30 days, This month, Week, Quarter,
 * Financial year ('ye', the whole April-March year), Custom. Week / Quarter / Financial year step with an offset
 * (0 = current, -1 = the one before). Quarters follow the financial year (Q1 = Apr-Jun). The old dropdown
 * presets (this-month, last-month, last-3, fy = year to date, last-fy, last-12, custom) keep their rules.
 */
var MacPeriods = (function () {
    'use strict';

    var PRESETS = [
        ['this-month', 'This month'], ['last-month', 'Last month'], ['last-3', 'Last 3 months'],
        ['fy', 'This financial year'], ['last-fy', 'Last financial year'], ['last-12', 'Last 12 months'],
        ['custom', 'Choose dates']
    ];
    var BAR = [
        ['today', 'Today'], ['7d', '7 days'], ['30d', '30 days'], ['this-month', 'This month'],
        ['week', 'Week'], ['quarter', 'Quarter'], ['ye', 'Financial year'], ['custom', 'Custom']
    ];
    var STEPS = { week: 1, quarter: 1, ye: 1 };   // MacView: ‹ › and a picker on these three only

    function today() { return new Date(Date.now() + 2 * 3600 * 1000).toISOString().slice(0, 10); }
    function s2d(s) { return new Date(s + 'T00:00:00Z'); }
    function addDays(s, n) { return new Date(s2d(s).getTime() + n * 864e5).toISOString().slice(0, 10); }
    function daysBetween(a, b) { return Math.round((s2d(b) - s2d(a)) / 864e5); }
    function monthStart(s) { return s.slice(0, 7) + '-01'; }
    function addMonths(s, n) { var d = s2d(monthStart(s)); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 10); }
    function fyStart(s) { var y = parseInt(s.slice(0, 4), 10); if (parseInt(s.slice(5, 7), 10) < 4) y--; return y + '-04-01'; }

    function mondayOf(s) { return addDays(s, -((s2d(s).getUTCDay() + 6) % 7)); }
    function isoWeek(s) {
        var d = s2d(s); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7) + 3);
        var j4 = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
        return 1 + Math.round(((d - j4) / 864e5 - 3 + ((j4.getUTCDay() + 6) % 7)) / 7);
    }
    function quarterStart(s) { var m = parseInt(s.slice(5, 7), 10), sm = m - ((m - 1) % 3); return s.slice(0, 5) + (sm < 10 ? '0' : '') + sm + '-01'; }
    /** Financial year is named by the year it ends: YE2027 = 1 Apr 2026 - 31 Mar 2027. */
    function fyName(s) { return 'YE' + (parseInt(fyStart(s).slice(0, 4), 10) + 1); }
    function fyQuarter(s) { var m = parseInt(s.slice(5, 7), 10); return m >= 4 ? Math.floor((m - 4) / 3) + 1 : 4; }
    function minS(a, b) { return a < b ? a : b; }

    function optionsHtml(sel) {
        return PRESETS.map(function (p) {
            return '<option value="' + p[0] + '"' + (p[0] === sel ? ' selected' : '') + '>' + p[1] + '</option>';
        }).join('');
    }

    /**
     * MacView's bar periods (periodRange / prevOf in Mike's prototype). Week, Quarter and Financial year ('ye')
     * are the WHOLE period (offset 0 = the current one, -1 = the one before); a period still running is compared
     * with the same point of the one before. Null = not a bar preset, use the old rules.
     */
    function barRange(p, n) {
        var t = today(), from, to, pFrom, pTo, word, months = 0, part;
        n = Math.min(0, Math.round(Number(n) || 0));
        if (p === 'today') { from = to = t; word = 'yesterday'; }
        else if (p === '7d') { to = t; from = addDays(t, -6); word = 'previous 7 days'; }
        else if (p === '30d') { to = t; from = addDays(t, -29); word = 'previous 30 days'; }
        else if (p === 'week') { from = addDays(mondayOf(t), 7 * n); to = addDays(from, 6); }
        else if (p === 'quarter') { from = addMonths(quarterStart(t), 3 * n); to = addDays(addMonths(from, 3), -1); months = 3; }
        else if (p === 'ye') { from = addMonths(fyStart(t), 12 * n); to = addDays(addMonths(from, 12), -1); months = 12; }
        else return null;
        var e = to > t && from <= t ? t : to;
        part = e < to;
        if (months) { pFrom = addMonths(from, -months); pTo = minS(addDays(pFrom, daysBetween(from, e)), addDays(from, -1)); }
        else { var len = daysBetween(from, to) + 1; pFrom = addDays(from, -len); pTo = addDays(e, -len); }
        if (p === 'week') word = part ? 'same days last week' : 'last week';
        if (p === 'quarter') word = part ? 'same point last quarter' : 'last quarter';
        if (p === 'ye') word = part ? 'same point last year' : 'last financial year';
        return { from: from, to: to, pFrom: pFrom, pTo: pTo, word: word, tag: label(from, to) };
    }

    /** MacView's periodLabel: "YE2027 · full financial year", "YE2027 Q3", "Week 49 · YE2027", a day, or from – to. */
    function label(from, to) {
        var fa = fyStart(from), fb = addDays(addMonths(fa, 12), -1);
        if (from === fa && to === fb) return fyName(from) + ' · full financial year';
        if (from === fa && to === today()) return fyName(from) + ' · year to date';
        if (from === quarterStart(from) && to === addDays(addMonths(from, 3), -1)) return fyName(from) + ' Q' + fyQuarter(from);
        if (from === mondayOf(from) && to === addDays(from, 6)) return 'Week ' + isoWeek(from) + ' · ' + fyName(from);
        return from === to ? day(from) : day(from) + ' – ' + day(to);
    }

    function range(p, cFrom, cTo, offset) {
        var b = barRange(p, offset);
        if (b) return b;
        var t = today(), from, to, pFrom, pTo, word;
        if (p === 'last-month') { from = addMonths(t, -1); to = addDays(monthStart(t), -1); pFrom = addMonths(t, -2); pTo = addDays(from, -1); word = 'the month before'; }
        else if (p === 'last-3') { from = addMonths(t, -2); to = t; pFrom = addMonths(t, -5); pTo = addDays(from, -1); word = 'the 3 months before'; }
        else if (p === 'fy') { from = fyStart(t); to = t; pFrom = addMonths(from, -12); pTo = addDays(pFrom, daysBetween(from, to)); word = 'the same time last year'; }
        else if (p === 'last-fy') { to = addDays(fyStart(t), -1); from = addMonths(fyStart(t), -12); pFrom = addMonths(from, -12); pTo = addDays(from, -1); word = 'the year before'; }
        else if (p === 'last-12') { from = addMonths(t, -11); to = t; pTo = addDays(from, -1); pFrom = addMonths(from, -12); word = 'the 12 months before'; }
        else if (p === 'custom') {
            from = cFrom || monthStart(t); to = cTo || t;
            if (to < from) { var x = from; from = to; to = x; }
            var len = daysBetween(from, to);
            pTo = addDays(from, -1); pFrom = addDays(pTo, -len); word = 'the ' + (len + 1) + ' days before';
        } else { from = monthStart(t); to = t; pFrom = addMonths(t, -1); pTo = addDays(pFrom, daysBetween(from, to)); word = 'the same days last month'; }
        var tag = label(from, to);
        return { from: from, to: to, pFrom: pFrom, pTo: pTo, word: word, tag: tag };
    }

    function trend(cur, prev, goodUp) {
        if (cur == null || prev == null || !isFinite(cur) || !isFinite(prev) || prev === 0) return '';
        var pct = (cur - prev) / Math.abs(prev) * 100;
        if (Math.abs(pct) < 0.5) return '<span class="small text-muted">same as before</span>';
        var up = pct > 0;
        var cls = goodUp == null ? 'text-muted' : ((up === !!goodUp) ? 'text-success' : 'text-danger');
        return '<span class="small ' + cls + '">' + (up ? '↑' : '↓') + ' ' + Math.round(Math.abs(pct)) + '%</span>';
    }

    /** "3 Nov 2026" */
    function day(s) {
        if (!s) return '';
        var d = s2d(String(s).slice(0, 10));
        return d.getUTCDate() + ' ' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()] + ' ' + d.getUTCFullYear();
    }

    return {
        optionsHtml: optionsHtml, range: range, trend: trend, today: today, day: day, addDays: addDays, fyStart: fyStart, addMonths: addMonths,
        BAR: BAR, canStep: function (p) { return !!STEPS[p]; }, mondayOf: mondayOf, isoWeek: isoWeek, fyName: fyName, label: label
    };
})();
