/**
 * Costs settings (route 'costs-settings'; MacView round 5, phase 1, 30 Nov 2026).
 *
 * Four tabs, all from get_costs_settings (migration 20261130090000):
 *   Nut prices      which price sources are used and in what order (first found wins), and the
 *                   contract / supplier price list / season default prices, valid from/to.
 *                   The price typed on one delivery is entered on the delivery itself.
 *   Cost categories the rows of the Monthly costs grid; which plants each is entered for and how
 *                   each plant's share is split. Each category is also a Budgets cost line.
 *   Transfer prices price per kg for material the kernel plant sends to the oil plant.
 *   Margin alerts   the lowest acceptable margin % per product.
 *
 * Every read and save is checked on the server against "See costs and margins".
 * Changing anything also needs the costs.edit action (Procurement Lead and admins, 2 Dec 2026): without it
 * the page is look-only (no edit controls), and every save_* function refuses on the server too.
 * Security: every DB-sourced string goes into the DOM through esc().
 */
var _costsSettings = (function () {
    'use strict';

    var NS = '.cst';
    var state = { tab: 'nut', data: null, editNut: null, editTransfer: null };

    var SOURCES = {
        delivery: { label: 'Price on the delivery', help: 'Typed on the delivery at intake or afterwards. Tick "paid / confirmed" to make it final.' },
        contract: { label: 'Supplier contract price', help: 'A price per kg agreed with one supplier, valid from/to.' },
        supplier_list: { label: 'Supplier price list', help: 'A supplier\'s default price per kg, valid from/to.' },
        season_default: { label: 'Season default price', help: 'One price per kg for every supplier, valid from/to.' }
    };
    var KINDS = { contract: 'Contract', supplier_list: 'Price list', season_default: 'Season default' };
    var MATERIALS = { oil_kernel: 'Oil kernel (unsound kernel)', cracker_dust: 'Cracker dust', kernel_dust: 'Kernel dust' };
    var BASES = {
        kg_cracked: 'By kg NIS cracked (kernel batches)',
        kg_packed: 'By kg kernel packed',
        kg_oil_raws: 'To the oil plant (by kg oil produced)',
        sales_value: 'By sales value (both plants)'
    };
    var PLANTS = { kernel: 'Kernel plant', oil: 'Oil plant', shared: 'Shared' };
    var FLOORS = [
        ['kernel_sound', 'Sound kernel'], ['kernel_butter', 'Butter styles'], ['kernel_other', 'Other kernel (fines)'],
        ['crude_oil', 'Crude oil'], ['food_grade_oil', 'Food grade oil'], ['total', 'Whole business']
    ];

    function esc(v) { return (typeof _common !== 'undefined' && _common.escapeHtml) ? _common.escapeHtml(v) : String(v == null ? '' : v); }
    function toast(msg, type) { if (typeof _common !== 'undefined' && _common.showToastMessage) _common.showToastMessage(msg, type || 'success'); }
    function num(v) { var s = String(v == null ? '' : v).replace(/\s/g, '').replace(/^R/i, ''); if (s === '') return NaN; var n = parseFloat(s.replace(',', '.')); return isFinite(n) ? n : NaN; }
    function has(v) { return v !== null && v !== undefined && v !== ''; }
    function rand(v, dp) { if (!has(v)) return '—'; return 'R ' + Number(v).toLocaleString('en-US', { minimumFractionDigits: dp == null ? 2 : dp, maximumFractionDigits: dp == null ? 2 : dp }); }
    function day(v) { if (!v) return ''; var p = String(v).slice(0, 10).split('-'); return p.length === 3 ? p[2] + '/' + p[1] + '/' + p[0] : String(v); }
    function statusHtml(s) {
        var w = { current: 'Current', expired: 'Expired', future: 'Starts later' }[s] || s;
        return '<span class="cst-status-' + esc(s) + '">' + esc(w) + '</span>';
    }
    /** Edit right: costs.edit (super_user / admin always). Viewing stays on "See costs and margins". */
    function canEdit() { return typeof hasAction === 'function' && hasAction('costs.edit'); }

    async function call(fn, params) {
        if (!canEdit()) { toast('Only Procurement and admins can change costs.', 'error'); return null; }
        var r = await dataFunctions.costsCall(fn, params || {});
        if (!r || r.success === false) { toast((r && r.error) || 'Could not save.', 'error'); return null; }
        return r;
    }

    async function load() {
        var d = await dataFunctions.costsCall('get_costs_settings', {});
        if (!d || d.success === false) {
            $('#cstBody').html('<div class="alert alert-warning">' + esc((d && d.error) || 'Costs settings are not set up on this database yet.') + '</div>');
            return;
        }
        state.data = d;
        render();
    }

    function render() {
        $('#cstModule [data-csttab]').each(function () { $(this).toggleClass('active', $(this).attr('data-csttab') === state.tab); });
        var h = { nut: renderNut, cat: renderCategories, transfer: renderTransfer, floor: renderFloors }[state.tab]();
        if (!canEdit()) h = '<p class="cst-help">You can look at these settings. Procurement and admins change them.</p>' + h;
        $('#cstBody').html(h);
        if (!canEdit()) {
            // Look-only: no edit buttons, inputs shown but not changeable (tabs live outside #cstBody).
            $('#cstBody').find('button').remove();
            $('#cstBody').find('input, select, textarea').prop('disabled', true);
        }
    }

    // ------------------------------------------------------------------ Nut prices
    function renderNut() {
        var D = state.data, h = '';
        h += '<div class="row g-3"><div class="col-lg-5"><div class="card h-100"><div class="card-header"><strong>Where a delivery\'s nut price comes from</strong></div><div class="card-body">' +
            '<p class="cst-help">The first source in this list that has a price for the delivery is used. Switch a source off to skip it. Each delivery shows which source its price came from, and whether it is final or estimated.</p>';
        (D.sources || []).forEach(function (s, i) {
            var m = SOURCES[s.source] || { label: s.source, help: '' };
            h += '<div class="cst-src' + (s.on ? '' : ' cst-off') + '"><span class="cst-src-n">' + (i + 1) + '</span>' +
                '<span class="cst-src-l"><strong>' + esc(m.label) + '</strong><br><span class="cst-help">' + esc(m.help) + '</span></span>' +
                '<div class="btn-group btn-group-sm">' +
                '<button type="button" class="btn btn-outline-secondary" data-srcmove="' + i + '" data-dir="-1" title="Move up"' + (i === 0 ? ' disabled' : '') + '><i class="fas fa-arrow-up"></i></button>' +
                '<button type="button" class="btn btn-outline-secondary" data-srcmove="' + i + '" data-dir="1" title="Move down"' + (i === D.sources.length - 1 ? ' disabled' : '') + '><i class="fas fa-arrow-down"></i></button>' +
                '<button type="button" class="btn btn-outline-secondary" data-srctoggle="' + i + '">' + (s.on ? 'Switch off' : 'Switch on') + '</button>' +
                '</div></div>';
        });
        h += '<p class="cst-help mt-2 mb-0">Prices only known when the supplier is paid: leave the estimate in place, then type the paid price on the delivery and tick "paid / confirmed". The margins work themselves out again.</p>';
        h += '</div></div></div>';
        if (!canEdit()) {
            h += '</div>';   // no add / change form without costs.edit
            return h + renderNutList(D);
        }

        // Add / change form.
        var e = state.editNut || { kind: 'contract' };
        var sup = '<option value="">Choose a supplier&hellip;</option>' + (D.suppliers || []).map(function (s) {
            return '<option value="' + esc(s.id) + '"' + (s.id === e.supplier_id ? ' selected' : '') + '>' + esc(s.name) + '</option>';
        }).join('');
        h += '<div class="col-lg-7"><div class="card h-100"><div class="card-header"><strong>' + (e.id ? 'Change a nut price' : 'Add a nut price') + '</strong></div><div class="card-body"><div class="row g-2">' +
            '<div class="col-sm-4"><label class="form-label small mb-0" for="cstNutKind">Type</label><select class="form-select form-select-sm" id="cstNutKind">' +
            Object.keys(KINDS).map(function (k) { return '<option value="' + k + '"' + (k === e.kind ? ' selected' : '') + '>' + esc(KINDS[k]) + '</option>'; }).join('') + '</select></div>' +
            '<div class="col-sm-8"><label class="form-label small mb-0" for="cstNutSup">Supplier</label><select class="form-select form-select-sm" id="cstNutSup"' + (e.kind === 'season_default' ? ' disabled' : '') + '>' + sup + '</select></div>' +
            '<div class="col-sm-4"><label class="form-label small mb-0" for="cstNutPrice">Price per kg NIS (R)</label><input type="text" inputmode="decimal" class="form-control form-control-sm cst-num" id="cstNutPrice" value="' + esc(has(e.price_per_kg) ? e.price_per_kg : '') + '"></div>' +
            '<div class="col-sm-4"><label class="form-label small mb-0" for="cstNutFrom">Valid from</label><input type="date" class="form-control form-control-sm" id="cstNutFrom" value="' + esc(e.valid_from || D.today || '') + '"></div>' +
            '<div class="col-sm-4"><label class="form-label small mb-0" for="cstNutTo">Valid to (blank = open)</label><input type="date" class="form-control form-control-sm" id="cstNutTo" value="' + esc(e.valid_to || '') + '"></div>' +
            '<div class="col-12"><label class="form-label small mb-0" for="cstNutNotes">Notes</label><input type="text" class="form-control form-control-sm" id="cstNutNotes" maxlength="300" value="' + esc(e.notes || '') + '"></div>' +
            '<div class="col-12 d-flex gap-2"><button type="button" class="btn btn-primary btn-sm" id="cstNutSave">' + (e.id ? 'Save changes' : 'Add price') + '</button>' +
            (e.id ? '<button type="button" class="btn btn-outline-secondary btn-sm" id="cstNutCancel">Cancel</button>' : '') + '</div>' +
            '<div class="col-12 cst-help">Prices are per kg of wet nut-in-shell as weighed at intake, the same kg every report uses. Per-cultivar prices are not possible yet: deliveries do not record a cultivar.</div>' +
            '</div></div></div></div></div>';
        return h + renderNutList(D);
    }

    function renderNutList(D) {
        var h = '';
        var rows = D.nut_prices || [];
        h += '<div class="card mt-3"><div class="card-header"><strong>Nut prices</strong> <span class="small text-muted">' + rows.length + '</span></div>';
        if (!rows.length) {
            h += '<div class="card-body text-muted">No nut prices yet. Until there is one, every delivery\'s nut cost shows as missing and margins are marked estimated.</div></div>';
            return h;
        }
        h += '<div class="table-responsive"><table class="table table-sm mb-0"><thead><tr><th>Type</th><th>Supplier</th><th class="text-end">Price per kg</th><th>Valid from</th><th>Valid to</th><th>Status</th><th>Notes</th><th></th></tr></thead><tbody>' +
            rows.map(function (r) {
                return '<tr><td>' + esc(KINDS[r.kind] || r.kind) + '</td><td>' + esc(r.supplier_name || 'All suppliers') + '</td><td class="cst-num">' + esc(rand(r.price_per_kg)) + '</td>' +
                    '<td>' + esc(day(r.valid_from)) + '</td><td>' + esc(day(r.valid_to) || 'open') + '</td><td>' + statusHtml(r.status) + '</td><td>' + esc(r.notes || '') + '</td>' +
                    '<td class="text-end text-nowrap"><button type="button" class="btn btn-link btn-sm p-0 me-2" data-nutedit="' + esc(r.id) + '">Change</button>' +
                    '<button type="button" class="btn btn-link btn-sm p-0 text-danger" data-nutdel="' + esc(r.id) + '">Remove</button></td></tr>';
            }).join('') + '</tbody></table></div></div>';
        return h;
    }

    async function saveSources(list) {
        if (await call('save_nut_price_sources', { p_sources: list })) { toast('Price sources saved.'); load(); }
    }

    async function saveNut() {
        var e = state.editNut || {};
        var kind = $('#cstNutKind').val(), price = num($('#cstNutPrice').val());
        if (!(price >= 0)) { toast('Type the price per kg.', 'error'); return; }
        var r = await call('save_nut_price', {
            p_id: e.id || null, p_kind: kind, p_supplier_id: kind === 'season_default' ? null : ($('#cstNutSup').val() || null),
            p_price_per_kg: price, p_valid_from: $('#cstNutFrom').val() || null, p_valid_to: $('#cstNutTo').val() || null,
            p_notes: $('#cstNutNotes').val() || null
        });
        if (r) { toast('Nut price saved.'); state.editNut = null; load(); }
    }

    // ------------------------------------------------------------------ Cost categories
    function basisSelect(id, field, value) {
        return '<select class="form-select form-select-sm" data-catfield="' + field + '" data-catid="' + esc(id) + '">' +
            Object.keys(BASES).map(function (b) { return '<option value="' + b + '"' + (b === value ? ' selected' : '') + '>' + esc(BASES[b]) + '</option>'; }).join('') + '</select>';
    }

    function renderCategories() {
        var cats = state.data.categories || [];
        var h = '<div class="card"><div class="card-header"><strong>Cost categories</strong> <span class="small text-muted">the rows of the Monthly costs grid, and the cost lines on Budgets</span></div>' +
            '<div class="card-body pb-0"><p class="cst-help mb-2">Tick the plants each cost is entered for: each ticked plant gets its own row on the Monthly costs grid. ' +
            'Then choose how that plant\'s cost reaches each kg. Defaults: kernel plant labour, electricity and maintenance by kg NIS cracked; kernel packaging by kg kernel packed; ' +
            'oil plant costs to oil produced; shared costs and overheads by sales value across both plants. Nut collection transport is not here: it already comes from each delivery.</p></div>' +
            '<div class="table-responsive"><table class="table table-sm mb-0 align-middle"><thead><tr><th>Category</th><th>Plants</th><th>Kernel plant share</th><th>Oil plant share</th><th>Shared</th><th>In use</th><th></th></tr></thead><tbody>';
        cats.forEach(function (c) {
            var plants = c.plants || [];
            h += '<tr' + (c.is_active ? '' : ' class="text-muted"') + '><td><input type="text" class="form-control form-control-sm" data-catfield="label" data-catid="' + esc(c.id) + '" value="' + esc(c.label) + '" maxlength="60"></td>' +
                '<td class="text-nowrap">' + Object.keys(PLANTS).map(function (p) {
                    return '<label class="form-check form-check-inline small mb-0"><input type="checkbox" class="form-check-input" data-catplant="' + p + '" data-catid="' + esc(c.id) + '"' + (plants.indexOf(p) >= 0 ? ' checked' : '') + '> ' + esc(PLANTS[p]) + '</label>';
                }).join('') + '</td>' +
                '<td>' + (plants.indexOf('kernel') >= 0 ? basisSelect(c.id, 'kernel_basis', c.kernel_basis) : '<span class="text-muted">—</span>') + '</td>' +
                '<td>' + (plants.indexOf('oil') >= 0 ? basisSelect(c.id, 'oil_basis', c.oil_basis) : '<span class="text-muted">—</span>') + '</td>' +
                '<td>' + (plants.indexOf('shared') >= 0 ? basisSelect(c.id, 'shared_basis', c.shared_basis) : '<span class="text-muted">—</span>') + '</td>' +
                '<td><div class="form-check form-switch mb-0"><input type="checkbox" class="form-check-input" data-catactive="1" data-catid="' + esc(c.id) + '"' + (c.is_active ? ' checked' : '') + ' aria-label="In use"></div></td>' +
                '<td class="text-end"><button type="button" class="btn btn-outline-primary btn-sm" data-catsave="' + esc(c.id) + '">Save</button></td></tr>';
        });
        h += '<tr><td><input type="text" class="form-control form-control-sm" id="cstNewCat" placeholder="New category, e.g. Security" maxlength="60"></td>' +
            '<td class="text-nowrap">' + Object.keys(PLANTS).map(function (p) {
                return '<label class="form-check form-check-inline small mb-0"><input type="checkbox" class="form-check-input" data-newplant="' + p + '"' + (p === 'kernel' ? ' checked' : '') + '> ' + esc(PLANTS[p]) + '</label>';
            }).join('') + '</td><td colspan="4" class="cst-help">Split rules can be changed after it is added.</td>' +
            '<td class="text-end"><button type="button" class="btn btn-primary btn-sm" id="cstAddCat">Add</button></td></tr>';
        h += '</tbody></table></div></div>';
        return h;
    }

    function catPayload(id) {
        var $r = $('#cstModule [data-catid="' + id + '"]');
        var c = (state.data.categories || []).filter(function (x) { return x.id === id; })[0] || {};
        var p = { label: $r.filter('[data-catfield="label"]').val(), plants: [], is_active: $r.filter('[data-catactive]').is(':checked'),
            kernel_basis: c.kernel_basis, oil_basis: c.oil_basis, shared_basis: c.shared_basis };
        $r.filter('[data-catplant]').each(function () { if (this.checked) p.plants.push($(this).attr('data-catplant')); });
        $r.filter('select[data-catfield]').each(function () { p[$(this).attr('data-catfield')] = $(this).val(); });
        return p;
    }

    // ------------------------------------------------------------------ Transfer prices
    function renderTransfer() {
        var D = state.data, e = state.editTransfer || { material: 'oil_kernel' };
        var h = !canEdit() ? '' : '<div class="card mb-3"><div class="card-header"><strong>' + (e.id ? 'Change a transfer price' : 'Add a transfer price') + '</strong></div><div class="card-body">' +
            '<p class="cst-help">What the kernel plant is credited per kg for material it sends to the oil plant, and what the oil plant pays for it. ' +
            'This is the standard by-product method: the kernel keeps the cost, and these by-products are taken off it at a set value. Kg come from the daily production page (oil kernel and cracker dust kg).</p>' +
            '<div class="row g-2"><div class="col-sm-4"><label class="form-label small mb-0" for="cstTrMat">Material</label><select class="form-select form-select-sm" id="cstTrMat">' +
            Object.keys(MATERIALS).map(function (k) { return '<option value="' + k + '"' + (k === e.material ? ' selected' : '') + '>' + esc(MATERIALS[k]) + '</option>'; }).join('') + '</select></div>' +
            '<div class="col-sm-2"><label class="form-label small mb-0" for="cstTrPrice">Price per kg (R)</label><input type="text" inputmode="decimal" class="form-control form-control-sm cst-num" id="cstTrPrice" value="' + esc(has(e.price_per_kg) ? e.price_per_kg : '') + '"></div>' +
            '<div class="col-sm-3"><label class="form-label small mb-0" for="cstTrFrom">Valid from</label><input type="date" class="form-control form-control-sm" id="cstTrFrom" value="' + esc(e.valid_from || D.today || '') + '"></div>' +
            '<div class="col-sm-3"><label class="form-label small mb-0" for="cstTrTo">Valid to (blank = open)</label><input type="date" class="form-control form-control-sm" id="cstTrTo" value="' + esc(e.valid_to || '') + '"></div>' +
            '<div class="col-12"><label class="form-label small mb-0" for="cstTrNotes">Notes</label><input type="text" class="form-control form-control-sm" id="cstTrNotes" maxlength="300" value="' + esc(e.notes || '') + '"></div>' +
            '<div class="col-12 d-flex gap-2"><button type="button" class="btn btn-primary btn-sm" id="cstTrSave">' + (e.id ? 'Save changes' : 'Add price') + '</button>' +
            (e.id ? '<button type="button" class="btn btn-outline-secondary btn-sm" id="cstTrCancel">Cancel</button>' : '') + '</div></div></div></div>';
        var rows = D.transfer_prices || [];
        h += '<div class="card"><div class="card-header"><strong>Transfer prices</strong></div>';
        if (!rows.length) return h + '<div class="card-body text-muted">No transfer prices yet. Until there is one, material sent to the oil plant is credited at R 0 and margins are marked estimated.</div></div>';
        h += '<div class="table-responsive"><table class="table table-sm mb-0"><thead><tr><th>Material</th><th class="text-end">Price per kg</th><th>Valid from</th><th>Valid to</th><th>Status</th><th>Notes</th><th></th></tr></thead><tbody>' +
            rows.map(function (r) {
                return '<tr><td>' + esc(MATERIALS[r.material] || r.material) + '</td><td class="cst-num">' + esc(rand(r.price_per_kg)) + '</td><td>' + esc(day(r.valid_from)) + '</td>' +
                    '<td>' + esc(day(r.valid_to) || 'open') + '</td><td>' + statusHtml(r.status) + '</td><td>' + esc(r.notes || '') + '</td>' +
                    '<td class="text-end text-nowrap"><button type="button" class="btn btn-link btn-sm p-0 me-2" data-tredit="' + esc(r.id) + '">Change</button>' +
                    '<button type="button" class="btn btn-link btn-sm p-0 text-danger" data-trdel="' + esc(r.id) + '">Remove</button></td></tr>';
            }).join('') + '</tbody></table></div></div>';
        return h;
    }

    // ------------------------------------------------------------------ Margin floors
    function renderFloors() {
        var f = state.data.margin_floors || {};
        return '<div class="card"><div class="card-header"><strong>Lowest acceptable margin</strong></div><div class="card-body">' +
            '<p class="cst-help">When a month (or a batch) falls below this margin %, it shows in "Needs attention" on the home page for the people who see costs and margins. Leave blank for no alert.</p>' +
            '<table class="table table-sm mb-0 w-auto"><tbody>' + FLOORS.map(function (p) {
                return '<tr><td class="pe-4">' + esc(p[1]) + '</td><td><div class="input-group input-group-sm"><input type="text" inputmode="decimal" class="form-control cst-num cst-input-sm" data-floor="' + p[0] + '" value="' + esc(has(f[p[0]]) ? f[p[0]] : '') + '" aria-label="' + esc(p[1] + ' lowest margin %') + '"><span class="input-group-text">%</span></div></td></tr>';
            }).join('') + '</tbody></table><p class="cst-help mt-2 mb-0">Shell, protein powder and oil cake have no floor: they are by-products, credited at what they sell for.</p></div></div>';
    }

    // ------------------------------------------------------------------ init
    function init() {
        var $m = $('#cstModule');
        $m.off(NS);
        state.editNut = null; state.editTransfer = null;
        $m.on('click' + NS, '[data-csttab]', function () { state.tab = $(this).attr('data-csttab'); if (state.data) render(); });

        $m.on('click' + NS, '[data-srcmove]', function () {
            var i = parseInt($(this).attr('data-srcmove'), 10), d = parseInt($(this).attr('data-dir'), 10);
            var list = (state.data.sources || []).slice(), j = i + d;
            if (j < 0 || j >= list.length) return;
            var t = list[i]; list[i] = list[j]; list[j] = t;
            saveSources(list);
        });
        $m.on('click' + NS, '[data-srctoggle]', function () {
            var i = parseInt($(this).attr('data-srctoggle'), 10);
            var list = (state.data.sources || []).map(function (s, k) { return { source: s.source, on: k === i ? !s.on : s.on }; });
            saveSources(list);
        });
        $m.on('change' + NS, '#cstNutKind', function () { $('#cstNutSup').prop('disabled', this.value === 'season_default'); });
        $m.on('click' + NS, '#cstNutSave', saveNut);
        $m.on('click' + NS, '#cstNutCancel', function () { state.editNut = null; render(); });
        $m.on('click' + NS, '[data-nutedit]', function () {
            var id = $(this).attr('data-nutedit');
            state.editNut = (state.data.nut_prices || []).filter(function (r) { return r.id === id; })[0] || null;
            render(); window.scrollTo(0, 0);
        });
        $m.on('click' + NS, '[data-nutdel]', async function () {
            if (!window.confirm('Remove this nut price? Deliveries that used it fall back to the next source.')) return;
            if (await call('remove_nut_price', { p_id: $(this).attr('data-nutdel') })) { toast('Removed.'); load(); }
        });

        $m.on('click' + NS, '[data-catsave]', async function () {
            if (await call('save_cost_category', { p_id: $(this).attr('data-catsave'), p_data: catPayload($(this).attr('data-catsave')) })) { toast('Category saved.'); load(); }
        });
        $m.on('click' + NS, '#cstAddCat', async function () {
            var plants = [];
            $m.find('[data-newplant]').each(function () { if (this.checked) plants.push($(this).attr('data-newplant')); });
            if (await call('save_cost_category', { p_id: null, p_data: { label: $('#cstNewCat').val(), plants: plants } })) { toast('Category added.'); load(); }
        });

        $m.on('click' + NS, '#cstTrSave', async function () {
            var e = state.editTransfer || {}, price = num($('#cstTrPrice').val());
            if (!(price >= 0)) { toast('Type the price per kg.', 'error'); return; }
            var r = await call('save_transfer_price', {
                p_id: e.id || null, p_material: $('#cstTrMat').val(), p_price_per_kg: price,
                p_valid_from: $('#cstTrFrom').val() || null, p_valid_to: $('#cstTrTo').val() || null, p_notes: $('#cstTrNotes').val() || null
            });
            if (r) { toast('Transfer price saved.'); state.editTransfer = null; load(); }
        });
        $m.on('click' + NS, '#cstTrCancel', function () { state.editTransfer = null; render(); });
        $m.on('click' + NS, '[data-tredit]', function () {
            var id = $(this).attr('data-tredit');
            state.editTransfer = (state.data.transfer_prices || []).filter(function (r) { return r.id === id; })[0] || null;
            render(); window.scrollTo(0, 0);
        });
        $m.on('click' + NS, '[data-trdel]', async function () {
            if (!window.confirm('Remove this transfer price?')) return;
            if (await call('remove_transfer_price', { p_id: $(this).attr('data-trdel') })) { toast('Removed.'); load(); }
        });

        $m.on('change' + NS, '[data-floor]', async function () {
            var raw = String($(this).val() || '').trim(), v = raw === '' ? null : num(raw.replace('%', ''));
            if (raw !== '' && !isFinite(v)) { toast('Type a percentage, e.g. 15.', 'error'); return; }
            if (await call('save_margin_floor', { p_product: $(this).attr('data-floor'), p_min_margin_pct: v })) {
                state.data.margin_floors = state.data.margin_floors || {};
                if (v == null) delete state.data.margin_floors[$(this).attr('data-floor')]; else state.data.margin_floors[$(this).attr('data-floor')] = v;
                $(this).addClass('is-valid'); var el = this; window.setTimeout(function () { $(el).removeClass('is-valid'); }, 1200);
            }
        });
        load();
    }

    return { init: init };
})();
