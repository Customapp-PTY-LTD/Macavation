/**
 * KernelPackBudget: the monthly sound-kernel packing budget turned into daily targets.
 * Shared by the Kernel dashboard Production log and Kernel Production > Shift entry.
 *
 * Budget = Budgets' "Sound kernel packed" monthly line (report_period_targets monthly, metric
 * kernel_sk_packing_kg): no second set of numbers. Spread over each month's working days in the
 * company calendar (MacView pkDayTarget / pkBudget), so a whole month's target is the month budget.
 * Needs js/mac-target-chart.js. Never rejects: no budget / no calendar just means no target / Mon-Fri.
 */
var KernelPackBudget = (function () {
    'use strict';

    var METRIC = 'kernel_sk_packing_kg';

    function C() { return window.MacTargetChart; }
    function df() { return typeof dataFunctions !== 'undefined' ? dataFunctions : null; }

    /** { months: {'YYYY-MM': kg}, cal: days[] | null, from, to } over the whole months the range touches. */
    function load(from, to) {
        var M = C(), d = df();
        var first = M.monthOf(from).from, last = M.monthOf(to).to;
        var starts = [];
        for (var m = first; m <= to; m = M.addDays(M.monthOf(m).to, 1)) starts.push(m);
        var budgets = Promise.all(starts.map(function (ms) {
            if (!d || typeof d.getReportPeriodTargets !== 'function') return Promise.resolve(null);
            return Promise.resolve(d.getReportPeriodTargets('monthly', ms)).then(function (rows) {
                var hit = (Array.isArray(rows) ? rows : []).filter(function (x) { return x && x.metric_key === METRIC; })[0];
                var v = hit ? Number(hit.target_value) : NaN;
                return isFinite(v) && v > 0 ? v : null;
            }).catch(function () { return null; });
        }));
        var cal = (d && typeof d.getCompanyCalendar === 'function')
            ? Promise.resolve(d.getCompanyCalendar(first, last)).then(function (c) { return c && Array.isArray(c.days) ? c.days : null; }).catch(function () { return null; })
            : Promise.resolve(null);
        return Promise.all([budgets, cal]).then(function (res) {
            var months = {};
            starts.forEach(function (ms, i) { if (res[0][i]) months[ms.slice(0, 7)] = res[0][i]; });
            return { months: months, cal: res[1], from: first, to: last };
        });
    }

    /** Target kg per day from..to: month budget / working days in that month x the day's working value. Has _work. */
    function targets(from, to, budget) {
        var M = C(), out = {};
        if (!M || !budget) return out;
        var work = M.workMap(budget.cal, budget.from, budget.to);
        var monthWork = {};
        for (var m = budget.from; m <= budget.to; m = M.addDays(M.monthOf(m).to, 1)) monthWork[m.slice(0, 7)] = M.sumWork(work, m, M.monthOf(m).to);
        for (var d = from; d <= to; d = M.addDays(d, 1)) {
            var key = d.slice(0, 7);
            out[d] = M.dayTargetFromMonth(budget.months[key] || 0, work[d] || 0, monthWork[key] || 0);
        }
        Object.defineProperty(out, '_work', { value: work, enumerable: false });
        return out;
    }

    function hasBudget(budget) { return !!(budget && Object.keys(budget.months).length); }

    return { METRIC: METRIC, load: load, targets: targets, hasBudget: hasBudget };
}());
window.KernelPackBudget = KernelPackBudget;
