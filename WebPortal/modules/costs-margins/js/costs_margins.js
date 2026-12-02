/**
 * Costs & margins (route 'costs-margins'; MacView round 5, phase 4, 30 Nov 2026).
 *
 * Four tabs from get_costs_margins / get_batch_margins (migration 20261130130000):
 *   Monthly P&L   sales, nut cost of what was cracked, plant costs, by-product credits, margin and
 *                 margin %, per month and year to date, with budget beside it (Budgets, round 4), and
 *                 the margin on what was sold at the running average cost per kg.
 *   Products      margin per product (kernel by style group, oil products; by-products credited).
 *   Batches       each batch's cost built up and an estimated margin.
 *   Customers     sales value minus kg sold x the product's running cost per kg (kept simple).
 * Margin alerts (Costs settings > Margin alerts) show at the top and in "Needs attention".
 * Everything works with nothing entered: empty states, and "estimated" wherever data is missing.
 *
 * Security: every DB-sourced string goes into the DOM through esc(). The server checks
 * "See costs and margins" on every call.
 */
var _costsMargins = (function () {
    'use strict';

    var NS = '.cmg';
    var state = { fy: null, tab: 'pnl', data: null, batches: null };
    var MONTHS = ['Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec', 'Jan', 'Feb', 'Mar'];
    var PRODUCTS = {
        kernel_sound: 'Sound kernel', kernel_butter: 'Butter styles', kernel_other: 'Other kernel / style not given',
        shell: 'Shell', crude_oil: 'Crude oil', food_grade_oil: 'Food grade oil', oil_unclassified: 'Oil, product not given',
        protein: 'Protein powder', cake: 'Oil cake', oil_other: 'Filter fines'
    };

    function esc(v) { return (typeof _common !== 'undefined' && _common.escapeHtml) ? _common.escapeHtml(v) : String(v == null ? '' : v); }
    function has(v) { return v !== null && v !== undefined && v !== ''; }
    function n(v) { return has(v) ? Number(v) : null; }
    function fyOfToday() { var d = new Date(); return d.getMonth() >= 3 ? d.getFullYear() + 1 : d.getFullYear(); }
    function fyLabel(fy) { return 'FY ' + (fy - 1) + '/' + String(fy).slice(2) + ' (Apr ' + (fy - 1) + ' to Mar ' + fy + ')'; }
    function monthName(iso) { var p = String(iso).slice(0, 7).split('-'); var i = (parseInt(p[1], 10) + 8) % 12; return MONTHS[i] + ' ' + p[0].slice(2); }
    function rand(v) { return has(v) ? (Number(v) < 0 ? '-R ' : 'R ') + Math.abs(Number(v)).toLocaleString('en-US', { maximumFractionDigits: 0 }) : '—'; }
    function rpk(v) { return has(v) ? 'R ' + Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—'; }
    function kg(v) { return has(v) ? (typeof _common !== 'undefined' && _common.formatKg ? _common.formatKg(v) : Number(v).toFixed(2)) : '—'; }
    function pct(v) { return has(v) ? Number(v).toFixed(1) + '%' : '—'; }
    function pctCls(v, floor) { if (!has(v)) return ''; if (Number(v) < 0) return 'cmg-bad'; if (has(floor) && Number(v) < Number(floor)) return 'cmg-bad'; return 'cmg-good'; }

    // The flags the engine raises, in plain words.
    function flagWords(f) {
        var p = String(f).split(':'), k = p[0], x = p[1];
        var mats = { oil_kernel: 'oil kernel', cracker_dust: 'cracker dust', kernel_dust: 'kernel dust' };
        return {
            nut_price_missing: x + ' batch' + (x === '1' ? '' : 'es') + ' cracked with no nut price',
            nut_price_estimated: x + ' batch' + (x === '1' ? '' : 'es') + ' on an estimated (not yet paid) nut price',
            no_costs_entered: 'no monthly costs entered',
            transfer_unpriced: 'no transfer price for ' + (mats[x] || x),
            shared_split_by_output: 'no sales, so shared costs were split by kg made',
            no_kernel_packed: 'kernel costs but no kernel packed (packing is saved when the job card is approved)',
            no_oil_made: 'oil plant costs but no oil made',
            kernel_costs_not_on_batches: 'some kernel costs could not be put on a batch'
        }[k] || f;
    }
    function estBadge(m) {
        if (!m || !m.estimated) return '';
        var words = (m.flags || []).map(flagWords).join('; ');
        return '<div class="cmg-est" title="' + esc('Estimated: ' + words) + '">estimated</div>';
    }
    function nothingIn(m) { return m && m.pnl && Number(m.pnl.nut_zar || 0) === 0 && Number(m.pnl.plant_zar || 0) === 0; }

    async function load() {
        state.data = null; state.batches = null;
        $('#cmgTop').empty();
        $('#cmgBody').html('<div class="text-muted py-4"><i class="fas fa-spinner fa-spin me-2"></i>Working out the costs&hellip;</div>');
        var d = await dataFunctions.costsCall('get_costs_margins', { p_fy: state.fy });
        if (!d || d.success === false) {
            $('#cmgBody').html('<div class="alert alert-warning">' + esc((d && d.error) || 'Costs and margins are not set up on this database yet.') + '</div>');
            return;
        }
        // Preview ("View as a role"): the server answers as the real user, so ask the previewed role here.
        if (typeof MacPriceAccess !== 'undefined' && !MacPriceAccess.canSeeMargins()) {
            $('#cmgBody').html('<div class="alert alert-info">Costs and margins are hidden for your role. Ask an administrator for the "See costs and margins" setting if you need them.</div>');
            return;
        }
        if (typeof MacPriceAccess !== 'undefined' && !MacPriceAccess.canSee()) d.sees_prices = false;
        state.data = d;
        renderTop();
        render();
    }

    function renderTop() {
        var D = state.data, h = '';
        if (!D.has_nut_prices || !D.has_costs) {
            h += '<div class="alert alert-info"><strong>Before real margins appear:</strong><ul class="mb-1">' +
                (D.has_nut_prices ? '' : '<li>Enter what we pay for nuts on <strong>Finance &gt; Costs settings &gt; Nut prices</strong> (a season default price is enough to start), or on each delivery.</li>') +
                (D.has_costs ? '' : '<li>Enter each month\'s costs on <strong>Finance &gt; Monthly costs</strong> (type, paste from Excel or upload).</li>') +
                '</ul><span class="small">Until then figures are marked <strong>estimated</strong>, and a month with no nut cost and no costs shows its margin as "not known yet".</span></div>';
        }
        var alerts = D.alerts || [];
        if (alerts.length) {
            h += '<div class="alert alert-warning"><strong>Margin below the floor</strong><ul class="mb-0">' + alerts.slice(-8).reverse().map(function (a) {
                return '<li>' + esc((PRODUCTS[a.product] || (a.product === 'total' ? 'Whole business' : a.product)) + ', ' + monthName(a.month) + ': ' + pct(a.margin_pct) + ' (floor ' + pct(a.floor_pct) + ')') + '</li>';
            }).join('') + '</ul></div>';
        }
        $('#cmgTop').html(h);
    }

    function render() {
        $('#cmgModule [data-cmgtab]').each(function () { $(this).toggleClass('active', $(this).attr('data-cmgtab') === state.tab); });
        if (!state.data) return;
        if (state.tab === 'batches') { renderBatches(); return; }
        $('#cmgBody').html({ pnl: pnlHtml, products: productsHtml, customers: customersHtml }[state.tab]());
    }

    // ------------------------------------------------------------------ Monthly P&L
    function pnlHtml() {
        var D = state.data, M = D.months || [];
        if (!M.length) return '<div class="alert alert-info">This financial year has not started yet.</div>';
        var ytd = { sales: 0, nut: 0, plant: 0, shell: 0, oil: 0, bs: 0, bn: 0, bp: 0, hasB: false, sold: 0, soldM: 0, soldOk: true };
        M.forEach(function (m) {
            var p = m.pnl || {};
            ytd.sales += n(p.sales_zar) || 0; ytd.nut += n(p.nut_zar) || 0; ytd.plant += n(p.plant_zar) || 0;
            ytd.shell += n(p.shell_credit_zar) || 0; ytd.oil += n(p.oil_byproduct_credit_zar) || 0;
            if (m.budget) { ytd.bs += n(m.budget.sales_zar) || 0; ytd.bn += n(m.budget.nut_zar) || 0; ytd.bp += n(m.budget.plant_zar) || 0; ytd.hasB = ytd.hasB || has(m.budget.sales_zar) || has(m.budget.plant_zar) || has(m.budget.nut_zar); }
            ytd.sold += n(m.sold && m.sold.sales_zar) || 0;
            if (m.sold && has(m.sold.margin_zar)) ytd.soldM += Number(m.sold.margin_zar); else if (m.sold && Number(m.sold.sales_zar) > 0) ytd.soldOk = false;
        });
        var ytdMargin = ytd.sales - ytd.nut - ytd.plant + ytd.shell + ytd.oil;
        var floor = (D.floors || {}).total;

        function row(label, get, ytdVal, cls, sub) {
            return '<tr class="' + (cls || '') + '"><td class="cmg-line">' + label + (sub ? '<div class="cmg-help">' + sub + '</div>' : '') + '</td>' +
                M.map(function (m) { return '<td class="cmg-num' + (m.part ? ' cmg-part' : '') + '">' + get(m) + '</td>'; }).join('') +
                '<td class="cmg-num cmg-ytd">' + ytdVal + '</td></tr>';
        }
        var h = '<div class="card"><div class="card-header d-flex flex-wrap gap-2 align-items-center"><strong>' + esc(fyLabel(D.fy)) + '</strong>' +
            '<span class="small text-muted">Rand excluding VAT. Costs are the month\'s production costs: the nut cost of what was cracked that month and the month\'s plant costs. Hover "estimated" to see what is missing.</span></div>' +
            '<div class="cmg-scroll"><table class="table table-sm mb-0 cmg-table"><thead><tr><th class="cmg-line">Line</th>' +
            M.map(function (m) { return '<th class="text-end">' + esc(monthName(m.month)) + estBadge(m) + '</th>'; }).join('') +
            '<th class="text-end cmg-ytd">Year to date</th></tr></thead><tbody>';
        h += row('Sales', function (m) { return esc(rand(m.pnl.sales_zar)); }, esc(rand(ytd.sales)), '', 'kernel, crude and food grade oil');
        h += row('Nut cost', function (m) { return esc(rand(m.pnl.nut_zar)); }, esc(rand(ytd.nut)), '', 'nut-in-shell + collection transport, as cracked');
        h += row('Plant costs', function (m) { return esc(rand(m.pnl.plant_zar)); }, esc(rand(ytd.plant)), '', 'from Monthly costs');
        h += row('Shell credit', function (m) { return esc(rand(m.pnl.shell_credit_zar)); }, esc(rand(ytd.shell)), 'cmg-sub');
        h += row('Protein, cake, fines credit', function (m) { return esc(rand(m.pnl.oil_byproduct_credit_zar)); }, esc(rand(ytd.oil)), 'cmg-sub');
        h += row('Margin', function (m) { return nothingIn(m) ? '<span class="text-muted">not known yet</span>' : esc(rand(m.pnl.margin_zar)); },
            (ytd.nut || ytd.plant) ? esc(rand(ytdMargin)) : '<span class="text-muted">not known yet</span>', 'cmg-strong');
        h += row('Margin %', function (m) { return nothingIn(m) ? '—' : '<span class="' + pctCls(m.pnl.margin_pct, floor) + '">' + esc(pct(m.pnl.margin_pct)) + '</span>'; },
            (ytd.nut || ytd.plant) && ytd.sales > 0 ? esc(pct(ytdMargin / ytd.sales * 100)) : '—');
        h += row('Margin on what was sold', function (m) {
            if (nothingIn(m) || !m.sold || !has(m.sold.margin_pct)) return '—';
            return '<span class="' + pctCls(m.sold.margin_pct, floor) + '">' + esc(pct(m.sold.margin_pct)) + '</span>';
        }, (ytd.nut || ytd.plant) && ytd.soldOk && ytd.sold > 0 ? esc(pct(ytd.soldM / ytd.sold * 100)) : '—', '', 'kg sold x running average cost per kg; the alerts use this');
        if (D.sees_prices) {
            h += row('Sales budget', function (m) { return esc(rand(m.budget && m.budget.sales_zar)); }, ytd.hasB ? esc(rand(ytd.bs)) : '—', 'cmg-sub');
            h += row('Cost budget (nut + plant)', function (m) {
                var b = m.budget || {}; return has(b.nut_zar) || has(b.plant_zar) ? esc(rand((n(b.nut_zar) || 0) + (n(b.plant_zar) || 0))) : '—';
            }, ytd.hasB ? esc(rand(ytd.bn + ytd.bp)) : '—', 'cmg-sub');
            h += row('Budget margin', function (m) {
                var b = m.budget || {}; if (!has(b.sales_zar)) return '—';
                var bm = Number(b.sales_zar) - (n(b.nut_zar) || 0) - (n(b.plant_zar) || 0);
                return esc(rand(bm)) + '<div class="cmg-help">' + esc(pct(bm / Number(b.sales_zar) * 100)) + '</div>';
            }, ytd.bs > 0 ? esc(rand(ytd.bs - ytd.bn - ytd.bp)) : '—', 'cmg-sub', 'from Budgets');
        }
        h += '</tbody></table></div></div>';
        h += '<p class="cmg-help mt-2 mb-0"><strong>How by-products are costed:</strong> sound kernel carries the kernel plant\'s cost; shell and material sent to the oil plant are taken off it at their value (shell at what it sold for, oil kernel and cracker dust at the transfer price). ' +
            'Crude and food grade oil carry the oil plant\'s cost; protein powder, oil cake and filter fines are taken off at what they sold for. Every rand of cost ends up somewhere: each month is checked to balance to the cent.</p>';
        return h;
    }

    // ------------------------------------------------------------------ Products
    function productsHtml() {
        var D = state.data, M = D.months || [];
        if (!M.length) return '<div class="alert alert-info">This financial year has not started yet.</div>';
        var last = M[M.length - 1], pool = last.pool || {};
        var tot = {};
        M.forEach(function (m) {
            (m.products || []).forEach(function (p) {
                var t = tot[p.product] || (tot[p.product] = { made: 0, sold: 0, sales: 0, cost: 0, uncosted: false, byproduct: p.byproduct });
                t.made += n(p.made_kg) || 0; t.sold += n(p.sold_kg) || 0; t.sales += n(p.sales_zar) || 0;
                if (has(p.cost_of_sales_zar)) t.cost += Number(p.cost_of_sales_zar); else if (Number(p.sales_zar) > 0) t.uncosted = true;
            });
        });
        var h = '<div class="row g-2 mb-3">' +
            tile('Kernel cost per kg now', rpk(last.kernel_cost_per_kg_used), 'running average: ' + kg(pool.packed_kg) + ' kg packed from ' + kg(pool.cracked_kg) + ' kg NIS cracked since ' + monthName(D.pool_start)) +
            tile('Oil cost per kg now', rpk(last.oil_cost_per_kg_used), 'running average over ' + kg(pool.oil_kg) + ' kg crude and food grade oil made') + '</div>';
        if (Number(pool.cracked_kg) > 0 && Number(pool.packed_kg) < 0.15 * Number(pool.cracked_kg)) {
            h += '<div class="alert alert-warning small">Only ' + esc(kg(pool.packed_kg)) + ' kg kernel packed is recorded against ' + esc(kg(pool.cracked_kg)) +
                ' kg NIS cracked. Packing is saved when a job card is approved, so the kernel cost per kg is too high until the job cards are approved.</div>';
        }
        h += '<div class="card"><div class="card-header"><strong>Year to date by product</strong> <span class="small text-muted">cost of sales = kg sold x the running average cost per kg in the month sold</span></div>' +
            '<div class="table-responsive"><table class="table table-sm mb-0"><thead><tr><th>Product</th><th class="text-end">Made (kg)</th><th class="text-end">Sold (kg)</th><th class="text-end">Sales</th><th class="text-end">Cost of sales</th><th class="text-end">Margin</th><th class="text-end">Margin %</th><th class="text-end">Floor</th></tr></thead><tbody>';
        Object.keys(PRODUCTS).forEach(function (k) {
            var t = tot[k]; if (!t || (!t.made && !t.sold && !t.sales)) return;
            var floor = (D.floors || {})[k];
            if (t.byproduct) {
                h += '<tr><td>' + esc(PRODUCTS[k]) + ' <span class="cmg-help">by-product</span></td><td class="cmg-num">' + esc(kg(t.made || null)) + '</td><td class="cmg-num">' + esc(kg(t.sold)) + '</td><td class="cmg-num">' + esc(rand(t.sales)) +
                    '</td><td class="cmg-num" colspan="3"><span class="cmg-help">credited at what it sold for, off the main product\'s cost</span></td><td></td></tr>';
                return;
            }
            var m = t.uncosted ? null : t.sales - t.cost, mp = m != null && t.sales > 0 ? m / t.sales * 100 : null;
            h += '<tr><td>' + esc(PRODUCTS[k]) + '</td><td class="cmg-num">' + esc(kg(t.made || null)) + '</td><td class="cmg-num">' + esc(kg(t.sold)) + '</td><td class="cmg-num">' + esc(rand(t.sales)) +
                '</td><td class="cmg-num">' + (t.uncosted ? '<span class="text-muted" title="No cost per kg yet, or the sale has no kg">part not costed</span>' : esc(rand(t.cost))) +
                '</td><td class="cmg-num">' + esc(rand(m)) + '</td><td class="cmg-num"><span class="' + pctCls(mp, floor) + '">' + esc(pct(mp)) + '</span></td><td class="cmg-num">' + esc(has(floor) ? pct(floor) : '') + '</td></tr>';
        });
        h += '</tbody></table></div></div>';

        h += '<div class="card mt-3"><div class="card-header"><strong>Margin % by month</strong></div><div class="cmg-scroll"><table class="table table-sm mb-0 cmg-table"><thead><tr><th class="cmg-line">Product</th>' +
            M.map(function (m) { return '<th class="text-end">' + esc(monthName(m.month)) + estBadge(m) + '</th>'; }).join('') + '</tr></thead><tbody>';
        ['kernel_sound', 'kernel_butter', 'kernel_other', 'crude_oil', 'food_grade_oil', 'oil_unclassified'].forEach(function (k) {
            if (!tot[k] || !tot[k].sales) return;
            h += '<tr><td class="cmg-line">' + esc(PRODUCTS[k]) + '</td>' + M.map(function (m) {
                var p = (m.products || []).filter(function (x) { return x.product === k; })[0];
                return '<td class="cmg-num">' + (p && has(p.margin_pct) && !nothingIn(m) ? '<span class="' + pctCls(p.margin_pct, (D.floors || {})[k]) + '">' + esc(pct(p.margin_pct)) + '</span>' : '—') + '</td>';
            }).join('') + '</tr>';
        });
        h += '</tbody></table></div></div>';
        return h;
    }

    function tile(label, value, sub) {
        return '<div class="col-12 col-md-6"><div class="card h-100"><div class="card-body p-2"><div class="small text-muted">' + esc(label) + '</div>' +
            '<div class="fs-5 fw-semibold">' + esc(value) + '</div><div class="cmg-help">' + esc(sub) + '</div></div></div></div>';
    }

    // ------------------------------------------------------------------ Batches
    async function renderBatches() {
        if (!state.batches) {
            $('#cmgBody').html('<div class="text-muted py-4"><i class="fas fa-spinner fa-spin me-2"></i>Costing each batch&hellip;</div>');
            var fy = state.fy, r = await dataFunctions.costsCall('get_batch_margins', { p_fy: fy });
            if (fy !== state.fy || state.tab !== 'batches') return;
            if (!r || r.success === false) { $('#cmgBody').html('<div class="alert alert-warning">' + esc((r && r.error) || 'Could not cost the batches.') + '</div>'); return; }
            state.batches = r;
        }
        var B = state.batches.batches || [], floor = (state.batches.floors || {}).kernel_sound;
        if (!B.length) { $('#cmgBody').html('<div class="alert alert-info">No batch was cracked or packed in this financial year.</div>'); return; }
        var h = '<div class="card"><div class="card-header"><strong>Batches</strong> <span class="small text-muted">estimated: cost = nut + transport as cracked + plant costs + shared costs - by-product credits; value = kg packed x that month\'s average selling price for the style group</span></div>' +
            '<div class="cmg-scroll"><table class="table table-sm mb-0 cmg-table"><thead><tr><th class="cmg-line">Batch</th><th>Supplier</th><th class="text-end">Cracked (kg)</th><th class="text-end">Packed (kg)</th>' +
            '<th class="text-end">Nut cost</th><th class="text-end">Plant</th><th class="text-end">Shared</th><th class="text-end">Credits</th><th class="text-end">Total cost</th><th class="text-end">Cost per kg</th>' +
            '<th class="text-end">Est. value</th><th class="text-end">Margin</th><th class="text-end">Margin %</th><th>Notes</th></tr></thead><tbody>';
        B.forEach(function (b) {
            var notes = [];
            if (b.no_cracking_record) notes.push('no cracking record, so no nut cost');
            if (b.nut_missing) notes.push('no nut price');
            else if (!b.nut_final) notes.push('nut price estimated');
            if (Number(b.months_missing_costs) > 0) notes.push(b.months_missing_costs + ' month(s) without costs');
            if (Number(b.cracked_kg) > 0 && Number(b.packed_kg) < 0.15 * Number(b.cracked_kg)) notes.push('packed kg look low: job card not approved?');
            if (Number(b.unpriced_kg) > 0) notes.push(kg(b.unpriced_kg) + ' kg with no selling price');
            h += '<tr><td class="cmg-line">' + esc(b.batch) + (b.estimated ? '<div class="cmg-est">estimated</div>' : '') + '</td><td>' + esc(b.supplier || '') + '</td>' +
                '<td class="cmg-num">' + esc(kg(b.cracked_kg)) + '</td><td class="cmg-num">' + esc(kg(b.packed_kg)) + '</td>' +
                '<td class="cmg-num">' + esc(rand(b.nut_zar)) + '</td><td class="cmg-num">' + esc(rand(b.plant_zar)) + '</td><td class="cmg-num">' + esc(rand(b.shared_zar)) + '</td>' +
                '<td class="cmg-num">' + esc(rand(-Number(b.credit_zar || 0))) + '</td><td class="cmg-num fw-semibold">' + esc(rand(b.total_zar)) + '</td>' +
                '<td class="cmg-num">' + esc(rpk(b.cost_per_kg_packed)) + '</td><td class="cmg-num">' + esc(rand(b.value_zar)) + '</td>' +
                '<td class="cmg-num">' + esc(rand(b.margin_zar)) + '</td><td class="cmg-num"><span class="' + pctCls(b.margin_pct, floor) + '">' + esc(pct(b.margin_pct)) + '</span></td>' +
                '<td class="small text-muted">' + esc(notes.join('; ')) + '</td></tr>';
        });
        h += '</tbody></table></div></div>';
        $('#cmgBody').html(h);
    }

    // ------------------------------------------------------------------ Customers
    function customersHtml() {
        var C = state.data.customers || [];
        if (!C.length) return '<div class="alert alert-info">No sales in this financial year yet.</div>';
        var anyCost = (state.data.months || []).some(function (m) { return !nothingIn(m); });
        var h = '<div class="card"><div class="card-header"><strong>Customers, year to date</strong> <span class="small text-muted">kept simple: sales value minus kg sold x the product\'s running average cost per kg in the month sold. Shell, protein, cake and fines are by-products, so they show no margin of their own.</span></div>';
        if (!anyCost) h += '<div class="card-body pb-0"><div class="alert alert-info small mb-2">No nut prices or monthly costs yet, so these margins are not known yet.</div></div>';
        h += '<div class="table-responsive"><table class="table table-sm mb-0"><thead><tr><th>Customer</th><th>Products</th><th class="text-end">Kg</th><th class="text-end">Sales</th><th class="text-end">Cost</th><th class="text-end">Margin</th><th class="text-end">Margin %</th></tr></thead><tbody>' +
            C.map(function (c) {
                var prods = (c.products || []).map(function (p) { return PRODUCTS[p] || p; }).join(', ');
                return '<tr><td>' + esc(c.customer) + '</td><td class="small">' + esc(prods) + '</td><td class="cmg-num">' + esc(kg(c.kg)) + '</td><td class="cmg-num">' + esc(rand(c.sales_zar)) + '</td>' +
                    '<td class="cmg-num">' + (anyCost ? esc(rand(c.cost_zar)) : '—') + (Number(c.uncosted_kg) > 0 ? '<div class="cmg-help">' + esc(kg(c.uncosted_kg)) + ' kg not costed</div>' : '') + '</td>' +
                    '<td class="cmg-num">' + (anyCost ? esc(rand(c.margin_zar)) : '—') + '</td><td class="cmg-num">' + (anyCost ? '<span class="' + pctCls(c.margin_pct) + '">' + esc(pct(c.margin_pct)) + '</span>' : '—') + '</td></tr>';
            }).join('') + '</tbody></table></div></div>';
        return h;
    }

    function init() {
        var $m = $('#cmgModule');
        $m.off(NS);
        if (!state.fy) state.fy = fyOfToday();
        var opts = '';
        for (var y = fyOfToday(); y >= 2026; y--) opts += '<option value="' + y + '"' + (y === state.fy ? ' selected' : '') + '>' + esc(fyLabel(y)) + '</option>';
        $('#cmgFy').html(opts);
        $m.on('change' + NS, '#cmgFy', function () { state.fy = parseInt(this.value, 10); load(); });
        $m.on('click' + NS, '[data-cmgtab]', function () { state.tab = $(this).attr('data-cmgtab'); render(); });
        load();
    }

    return { init: init };
})();
