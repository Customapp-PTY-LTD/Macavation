/**
 * Budgets (route 'budgets'; Mike's MacView PLAN.budgets, round 4, 28 Nov 2026).
 *
 * Monthly budget against actual for the financial year (April to March), with variance per month
 * and year to date. A budget IS a monthly target: get_budget_year / set_budget_month read and write
 * the same report_period_targets rows the Targets screen edits (migration 20261128190000), so there
 * is one set of numbers.
 *
 * The current month is compared on Mike's rule (MacView mScale): a whole month counts in full,
 * other days at the monthly budget / 4 per 7 days. The server works that out (budget_to_date).
 * Costs have budgets only; their actuals wait on Mike saying where costs come from.
 * Rand lines come back empty (hidden: true) for roles without "See costs and prices".
 *
 * Security: every DB-sourced string goes into the DOM through esc().
 */
var _budgets = (function () {
    'use strict';

    var NS = '.bud';
    var state = { fy: null, data: null, editing: false };

    function esc(v) { return (typeof _common !== 'undefined' && _common.escapeHtml) ? _common.escapeHtml(v) : String(v == null ? '' : v); }
    function toast(msg, type) { if (typeof _common !== 'undefined' && _common.showToastMessage) _common.showToastMessage(msg, type || 'success'); }
    function num(v) { var n = parseFloat(String(v == null ? '' : v).replace(/\s/g, '').replace(',', '.')); return isFinite(n) ? n : NaN; }
    function has(v) { return v !== null && v !== undefined && v !== ''; }

    function fyOfToday() { var d = new Date(); return d.getMonth() >= 3 ? d.getFullYear() + 1 : d.getFullYear(); }
    function fyLabel(fy) { return 'FY ' + (fy - 1) + '/' + String(fy).slice(2) + ' (Apr ' + (fy - 1) + ' to Mar ' + fy + ')'; }
    var MONTHS = ['Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec', 'Jan', 'Feb', 'Mar'];

    function fmt(line, v) {
        if (!has(v)) return '—';
        var n = Number(v);
        if (line.money) {
            if (line.price) return 'R ' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
            return 'R ' + n.toLocaleString('en-US', { maximumFractionDigits: 0 });
        }
        return n.toLocaleString('en-US', { maximumFractionDigits: 0 }) + ' kg';
    }

    // Green when on or ahead of budget (for costs: on or under), red when behind.
    function varianceHtml(line, actual, budget) {
        if (!has(actual) || !has(budget) || Number(budget) <= 0) return '';
        var a = Number(actual), b = Number(budget), pct = a / b * 100;
        var good = line.lower_is_better ? a <= b : a >= b;
        return '<div class="bud-var ' + (good ? 'bud-up' : 'bud-down') + '" title="' + esc((a - b >= 0 ? 'Ahead by ' : 'Behind by ') + fmt(line, Math.abs(a - b))) + '">' +
            esc(Math.round(pct) + '%') + '</div>';
    }

    async function load() {
        $('#budBody').html('<div class="text-muted py-4"><i class="fas fa-spinner fa-spin me-2"></i>Loading&hellip;</div>');
        var d = await dataFunctions.getBudgetYear(state.fy);
        if (!d || d.success === false) {
            $('#budBody').html('<div class="alert alert-warning">' + esc((d && d.error) || 'Budgets are not set up on this database yet.') + '</div>');
            return;
        }
        // The server answers as the real user. During "View as a role" the preview must hide what that role cannot see.
        if (typeof MacPriceAccess !== 'undefined') {
            var seesP = MacPriceAccess.canSee(), seesM = MacPriceAccess.canSeeMargins();
            if (!seesP) d.sees_prices = false;
            if (!seesM) d.sees_margins = false;
            (d.lines || []).forEach(function (l) {
                if (l.money && !seesP) l.hidden = true;
                else if (l.group === 'Costs' && !seesM) {
                    l.ytd_actual = null;
                    (l.months || []).forEach(function (m) { m.actual = null; });
                }
            });
        }
        state.data = d;
        var canEdit = !!d.can_edit && (typeof window.hasAction !== 'function' || window.hasAction('reports.target.edit'));
        $('#budEdit').toggleClass('d-none', !canEdit)
            .html(state.editing ? '<i class="fas fa-check me-1"></i>Done' : '<i class="fas fa-pen me-1"></i>Edit budgets');
        render();
    }

    function line(key) { return ((state.data && state.data.lines) || []).filter(function (l) { return l.key === key; })[0]; }

    function tile(l) {
        if (!l || l.hidden) return '';
        var a = l.ytd_actual, b = l.ytd_budget, pct = has(a) && has(b) && Number(b) > 0 ? Number(a) / Number(b) * 100 : null;
        var good = pct == null ? null : (l.lower_is_better ? pct <= 100 : pct >= 100);
        return '<div class="col-6 col-md-3"><div class="card h-100"><div class="card-body p-2"><div class="small text-muted">' + esc(l.label) + ', year to date</div>' +
            '<div class="fs-5 fw-semibold">' + esc(fmt(l, a)) + '</div>' +
            '<div class="small ' + (good == null ? 'text-muted' : good ? 'bud-up' : 'bud-down') + '">' +
            (has(b) ? 'against a budget of ' + esc(fmt(l, b)) + (pct != null ? ' (' + esc(Math.round(pct)) + '%)' : '') : 'No budget set') + '</div></div></div></div>';
    }

    function cell(l, m) {
        var cls = 'bud-cell' + (m.future ? ' bud-future' : '') + (m.part ? ' bud-part' : '');
        if (l.hidden) return '<td class="' + cls + '"><span class="text-muted" title="Needs the See costs and prices setting">hidden</span></td>';
        if (state.editing) {
            return '<td class="' + cls + '"><input type="text" inputmode="decimal" class="form-control form-control-sm bud-input d-inline-block" ' +
                'data-budkey="' + esc(l.key) + '" data-budmonth="' + esc(m.month) + '" value="' + esc(has(m.budget) ? m.budget : '') + '" ' +
                'aria-label="' + esc(l.label + ' budget ' + m.month) + '"></td>';
        }
        var cmp = m.part ? m.budget_to_date : m.budget;
        var h = '';
        if (!m.future && l.has_actual) h += '<div class="bud-act">' + esc(fmt(l, m.actual)) + '</div>';
        if (has(m.budget)) {
            h += '<div class="bud-bud">budget ' + esc(fmt(l, m.budget)) +
                (m.part && !l.price && has(m.budget_to_date) ? '<br>to date ' + esc(fmt(l, m.budget_to_date)) : '') + '</div>';
        } else if (!m.future || !l.has_actual) {
            h += '<div class="bud-bud">no budget</div>';
        }
        if (!m.future && l.has_actual) h += varianceHtml(l, m.actual, cmp);
        return '<td class="' + cls + '">' + h + '</td>';
    }

    function render() {
        var D = state.data;
        if (!D) return;
        var lines = D.lines || [];
        var h = '';
        if (!D.sees_prices) {
            h += '<div class="alert alert-info py-2 small">Rand figures (sales value, prices and costs) are hidden for your role. Ask an administrator for the "See costs and prices" setting if you need them.</div>';
        }
        h += '<div class="row g-2 mb-3">' + ['kernel_nis_cracking_kg', 'kernel_sk_packing_kg', 'kernel_sales_excl_vat_zar', 'oil_sales_excl_vat_zar']
            .map(function (k) { return tile(line(k)); }).join('') + '</div>';

        h += '<div class="card mb-3"><div class="card-header d-flex flex-wrap gap-2 align-items-center"><strong>' + esc(fyLabel(D.fy)) + '</strong>' +
            '<span class="small text-muted">' + (state.editing
                ? 'Type a budget for each month and click away to save. This is the same number as the monthly target on Targets.'
                : 'Actual, then budget, then actual as % of budget (green on or ahead, red behind). This month is compared with its budget to date: a whole month counts in full, other days at the monthly budget ÷ 4 for every 7 days.') +
            '</span></div><div class="bud-scroll"><table class="table table-sm mb-0 bud-table"><thead><tr><th class="bud-line">Line</th>' +
            MONTHS.map(function (m, i) { return '<th class="text-end">' + esc(m + ' ' + String(i < 9 ? D.fy - 1 : D.fy).slice(2)) + '</th>'; }).join('') +
            '<th class="text-end bud-ytd">Year to date</th></tr></thead><tbody>';

        var group = null;
        lines.forEach(function (l) {
            if (l.group !== group) {
                group = l.group;
                h += '<tr class="bud-group"><td class="bud-line" colspan="1">' + esc(group) + '</td><td colspan="13">' +
                    (group === 'Costs' ? '<span class="text-muted text-lowercase fw-normal">' + (D.sees_margins
                        ? 'actual costs come from finance &gt; monthly costs; raw material from the nut prices'
                        : 'actual costs show for roles with "see costs and margins"') + '</span>' : '') + '</td></tr>';
            }
            h += '<tr><td class="bud-line">' + esc(l.label) + '</td>' + (l.months || []).map(function (m) { return cell(l, m); }).join('');
            if (l.hidden) {
                h += '<td class="bud-cell bud-ytd"><span class="text-muted">hidden</span></td>';
            } else {
                var budgeted = (l.months || []).filter(function (m) { return !m.future && has(m.budget); }).length;
                var past = (l.months || []).filter(function (m) { return !m.future; }).length;
                h += '<td class="bud-cell bud-ytd">' + (l.has_actual ? '<div class="bud-act">' + esc(fmt(l, l.ytd_actual)) + '</div>' : '') +
                    '<div class="bud-bud">' + (has(l.ytd_budget) ? 'budget ' + esc(fmt(l, l.ytd_budget)) : 'no budget') +
                    (budgeted && budgeted < past ? '<br>' + esc(budgeted + ' of ' + past + ' months budgeted') : '') + '</div>' +
                    (l.has_actual ? varianceHtml(l, l.ytd_actual, l.ytd_budget) : '') + '</td>';
            }
            h += '</tr>';
        });
        h += '</tbody></table></div></div>';
        $('#budBody').html(h);
    }

    async function saveInput(el) {
        var $i = $(el), key = $i.attr('data-budkey'), month = $i.attr('data-budmonth'), raw = String($i.val() || '').trim();
        if (raw === '') return;
        var v = num(raw);
        if (!(v >= 0)) { toast('A budget must be a number of zero or more.', 'error'); return; }
        var l = line(key), m = l && (l.months || []).filter(function (x) { return x.month === month; })[0];
        if (m && has(m.budget) && Number(m.budget) === v) return;
        $i.prop('disabled', true);
        try {
            var r;
            try { r = await dataFunctions.setBudgetMonth(key, month, v); }
            catch (e) { r = { success: false, error: (e && e.message) || 'Could not save the budget.' }; }
            if (!r || r.success === false) {
                $i.addClass('is-invalid');
                if (typeof Swal !== 'undefined') Swal.fire({ icon: 'error', title: 'Budget not saved', text: (r && r.error) || 'Could not save the budget.' });
                else toast((r && r.error) || 'Could not save the budget.', 'error');
                return;
            }
            $i.removeClass('is-invalid');
            if (m) m.budget = v;
            $i.addClass('is-valid');
            window.setTimeout(function () { $i.removeClass('is-valid'); }, 1200);
        } finally { $i.prop('disabled', false); }
    }

    function init() {
        var $m = $('#budModule');
        $m.off(NS);
        state.editing = false;
        if (!state.fy) state.fy = fyOfToday();
        var opts = '';
        for (var y = fyOfToday() + 1; y >= 2026; y--) opts += '<option value="' + y + '"' + (y === state.fy ? ' selected' : '') + '>' + esc(fyLabel(y)) + '</option>';
        $('#budFy').html(opts);
        $m.on('change' + NS, '#budFy', function () { state.fy = parseInt(this.value, 10); load(); });
        $m.on('click' + NS, '#budEdit', function () {
            state.editing = !state.editing;
            if (!state.editing) { load(); return; }
            $(this).html('<i class="fas fa-check me-1"></i>Done');
            render();
        });
        $m.on('change' + NS, '.bud-input', function () { saveInput(this); });
        load();
    }

    return { init: init };
})();
