/**
 * Costs settings (route 'costs-settings'; MacView round 5, phase 1, 30 Nov 2026).
 *
 * Five tabs, all from get_costs_settings (migrations 20261130090000, 20261213120000):
 *   Nut prices      which price sources are used and in what order (first found wins), and the
 *                   contract / supplier price list / season default prices, valid from/to.
 *                   The price typed on one delivery is entered on the delivery itself.
 *   Grower pay      the season sliding scale (SKR bands -> price per kg sound kernel, rand or US$)
 *                   and the deductions off the grower's payout (SAMAC levy etc.), a calculator, and
 *                   the last batches worked out on the scale (get_grower_pay_preview).
 *   Cost categories the rows of the Monthly costs grid; which plants each is entered for and how
 *                   each plant's share is split. Each category is also a Budgets cost line. Also how
 *                   the kernel cost is shared between kernel products (by selling price or per kg).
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
    var state = { tab: 'nut', data: null, editNut: null, editTransfer: null, editScale: null, editDed: null, preview: null, calc: { skr: '', kg: '' } };

    var SOURCES = {
        delivery: { label: 'Price on the delivery', help: 'Typed on the delivery at intake or afterwards. Tick "paid / confirmed" to make it final.' },
        sliding_scale: { label: 'Grower sliding scale', help: 'Kg sound kernel x the season scale price for the batch\'s SKR (Grower pay tab). Final once the job card is approved.' },
        contract: { label: 'Supplier contract price', help: 'A price per kg agreed with one supplier, valid from/to.' },
        supplier_list: { label: 'Supplier price list', help: 'A supplier\'s default price per kg, valid from/to.' },
        season_default: { label: 'Season default price', help: 'One price per kg for every supplier, valid from/to.' }
    };
    var DED_BASES = { pct_of_amount: '% of the amount', per_kg_sound: 'R per kg sound kernel', per_kg_nis: 'R per kg nut-in-shell' };
    var PAY_BASIS = { job_card: 'Job card', packed: 'Packed so far (estimate)', sample: 'Intake sample (estimate)', none: '' };
    var MISSING = { no_scale: 'No scale for this date', no_yield: 'No yield yet (no job card, packing or sample SKR)', no_price: 'Scale has no price' };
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
        if (d && d.success !== false && state.tab === 'grower') state.preview = null;
        if (!d || d.success === false) {
            $('#cstBody').html('<div class="alert alert-warning">' + esc((d && d.error) || 'Costs settings are not set up on this database yet.') + '</div>');
            return;
        }
        state.data = d;
        render();
    }

    function render() {
        $('#cstModule [data-csttab]').each(function () { $(this).toggleClass('active', $(this).attr('data-csttab') === state.tab); });
        var h = { nut: renderNut, grower: renderGrower, cat: renderCategories, transfer: renderTransfer, floor: renderFloors }[state.tab]();
        if (!canEdit()) h = '<p class="cst-help">You can look at these settings. Procurement and admins change them.</p>' + h;
        $('#cstBody').html(h);
        if (state.tab === 'grower') { refreshCovers(); if (!state.preview) loadPreview(); }
        if (state.tab === 'transfer') loadOilAlert();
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


    // ------------------------------------------------------------------ Grower pay
    function money(v, cur) { if (!has(v)) return '—'; return (cur === 'USD' ? 'US$ ' : 'R ') + Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
    function kg(v) { return has(v) ? Number(v).toLocaleString('en-US', { maximumFractionDigits: 1 }) + ' kg' : '—'; }
    function pct(v) { return has(v) ? Number(v).toFixed(2) + ' %' : '—'; }
    function sortedBands(b) { return (b || []).slice().sort(function (x, y) { return Number(x.from_pct) - Number(y.from_pct); }); }
    function bandRange(bands, i) {
        var next = bands[i + 1];
        return pct(bands[i].from_pct).replace(' %', '') + (next ? ' – ' + (Number(next.from_pct) - 0.01).toFixed(2) + ' %' : ' % and up');
    }
    function currentScale() { return (state.data.grower_scales || []).filter(function (g) { return g.status === 'current'; })[0] || null; }
    function currentDeds() { return (state.data.grower_deductions || []).filter(function (d) { return d.status === 'current'; }); }
    function dedText(d) { return d.basis === 'pct_of_amount' ? Number(d.rate) + ' %' : 'R ' + Number(d.rate).toFixed(4).replace(/0{1,2}$/, '') + ' per kg ' + (d.basis === 'per_kg_sound' ? 'sound kernel' : 'NIS'); }

    /** Same arithmetic as _grower_pay_for_delivery, for the calculator only. */
    function calcPay(scale, deds, skr, soundKg, wetKg) {
        if (!scale || !(skr >= 0) || !(soundKg > 0)) return null;
        var band = null;
        sortedBands(scale.bands).forEach(function (b) { if (Number(b.from_pct) <= skr) band = b; });
        if (!band) return null;
        var fx = scale.currency === 'USD' ? Number(scale.fx_rate) : 1;
        var gross = Math.round(soundKg * Number(band.price_per_kg) * fx * 100) / 100, tot = 0;
        var lines = deds.map(function (d) {
            var a = d.basis === 'pct_of_amount' ? gross * d.rate / 100 : d.basis === 'per_kg_sound' ? soundKg * d.rate : (wetKg || 0) * d.rate;
            a = Math.round(a * 100) / 100; tot += a;
            return { label: d.label, text: dedText(d), amount: a };
        });
        return { band: band, gross: gross, lines: lines, ded: Math.round(tot * 100) / 100, pay: Math.round((gross - tot) * 100) / 100, fx: fx };
    }

    function renderGrower() {
        var D = state.data, h = '', cur = currentScale(), deds = currentDeds();
        h += '<p class="cst-help">Growers are paid per kg of <strong>sound kernel</strong>. The batch\'s sound kernel recovery (SKR = sound kernel kg / wet nut-in-shell kg) picks the band, and the band sets the price per kg. ' +
            'Sound kernel = styles ' + esc((D.sound_styles || []).join(', ')) + ' (7/8 is butter and is not counted). The job card sets the final figure; until it is approved the cost is an estimate.</p>';

        // Scales
        var scales = D.grower_scales || [];
        h += '<div class="row g-3"><div class="col-xl-7"><div class="card h-100"><div class="card-header d-flex justify-content-between align-items-center"><strong>Season sliding scales</strong>' +
            (state.editScale ? '' : '<button type="button" class="btn btn-primary btn-sm" id="cstScaleNew"><i class="fas fa-plus me-1"></i>New scale</button>') + '</div>';
        if (state.editScale) h += '<div class="card-body">' + scaleForm(state.editScale) + '</div>';
        else if (!scales.length) h += '<div class="card-body text-muted">No scale yet. Until there is one, batches use the next price source on the Nut prices tab.</div>';
        else {
            h += '<div class="table-responsive"><table class="table table-sm mb-0 align-middle"><thead><tr><th>Scale</th><th>Valid</th><th>Status</th><th class="d-none d-md-table-cell">Bands</th><th></th></tr></thead><tbody>' +
                scales.map(function (g) {
                    var b = sortedBands(g.bands);
                    return '<tr><td><strong>' + esc(g.name) + '</strong>' + (g.is_draft ? ' <span class="badge text-bg-warning">DRAFT</span>' : '') + '<div class="cst-help">' + (g.currency === 'USD' ? 'US$, R ' + esc(Number(g.fx_rate).toFixed(2)) + ' per US$' : 'Rand') + (g.notes ? ' · ' + esc(g.notes) : '') + '</div></td>' +
                        '<td class="text-nowrap">' + esc(day(g.valid_from)) + ' – ' + esc(day(g.valid_to) || 'open') + '</td><td>' + statusHtml(g.status) + '</td>' +
                        '<td class="cst-help d-none d-md-table-cell">' + b.length + ' band' + (b.length === 1 ? '' : 's') + ', ' + esc(money(b[0].price_per_kg, g.currency)) + (b.length > 1 ? ' to ' + esc(money(b[b.length - 1].price_per_kg, g.currency)) : '') + ' /kg</td>' +
                        '<td class="text-end text-nowrap"><button type="button" class="btn btn-link btn-sm p-0 me-2" data-scaleedit="' + esc(g.id) + '">Change</button>' +
                        '<button type="button" class="btn btn-link btn-sm p-0 me-2" data-scalecopy="' + esc(g.id) + '">Copy to new season</button>' +
                        '<button type="button" class="btn btn-link btn-sm p-0 text-danger" data-scaledel="' + esc(g.id) + '">Remove</button></td></tr>' +
                        (g.status === 'current' ? '<tr><td colspan="5" class="pt-0 cst-bands-cell">' + bandTable(b, g.currency) + '</td></tr>' : '');
                }).join('') + '</tbody></table></div>';
        }
        h += '</div></div>';

        // Deductions + calculator
        h += '<div class="col-xl-5">' + dedCard(D) + calcCard(cur, deds) + '</div></div>';
        h += previewCard();
        return h;
    }

    function bandTable(b, cur) {
        return '<div class="cst-bands">' + b.map(function (x, i) {
            return '<span class="cst-band"><span class="cst-help">SKR ' + esc(bandRange(b, i)) + '</span><strong>' + esc(money(x.price_per_kg, cur)) + '</strong></span>';
        }).join('') + '</div>';
    }

    function scaleForm(e) {
        var bands = e.bands && e.bands.length ? e.bands : [{ from_pct: 0, price_per_kg: '' }];
        var h = '<div class="row g-2">' +
            '<div class="col-sm-5"><label class="form-label small mb-0" for="cstScName">Name</label><input type="text" class="form-control form-control-sm" id="cstScName" maxlength="60" placeholder="e.g. 2027 season" value="' + esc(e.name || '') + '"></div>' +
            '<div class="col-sm-3"><label class="form-label small mb-0" for="cstScCur">Currency</label><select class="form-select form-select-sm" id="cstScCur"><option value="ZAR"' + (e.currency !== 'USD' ? ' selected' : '') + '>Rand</option><option value="USD"' + (e.currency === 'USD' ? ' selected' : '') + '>US dollar</option></select></div>' +
            '<div class="col-sm-4' + (e.currency === 'USD' ? '' : ' d-none') + '" id="cstScFxWrap"><label class="form-label small mb-0" for="cstScFx">Rand per US$</label><input type="text" inputmode="decimal" class="form-control form-control-sm cst-num" id="cstScFx" value="' + esc(has(e.fx_rate) ? e.fx_rate : '') + '"></div>' +
            '<div class="col-sm-4"><label class="form-label small mb-0" for="cstScFrom">Valid from</label><input type="date" class="form-control form-control-sm" id="cstScFrom" value="' + esc(e.valid_from || state.data.today || '') + '"></div>' +
            '<div class="col-sm-4"><label class="form-label small mb-0" for="cstScTo">Valid to (blank = open)</label><input type="date" class="form-control form-control-sm" id="cstScTo" value="' + esc(e.valid_to || '') + '"></div>' +
            '<div class="col-sm-4"><label class="form-label small mb-0" for="cstScNotes">Notes</label><input type="text" class="form-control form-control-sm" id="cstScNotes" maxlength="300" value="' + esc(e.notes || '') + '"></div>' +
            '<div class="col-12"><table class="table table-sm mb-1 align-middle w-auto"><thead><tr><th class="small">SKR from (%)</th><th class="small">Price per kg sound kernel</th><th class="small cst-help fw-normal">Covers</th><th></th></tr></thead><tbody id="cstBands">' +
            bands.map(function (b, i) { return bandRow(b, i); }).join('') + '</tbody></table>' +
            '<button type="button" class="btn btn-outline-secondary btn-sm" id="cstBandAdd"><i class="fas fa-plus me-1"></i>Add band</button>' +
            '<div class="cst-help mt-1">Type each band\'s lowest SKR. The first band starts at 0 %. A batch at exactly a band\'s "from" SKR gets that band\'s price.</div></div>' +
            '<div class="col-12"><div class="form-check"><input class="form-check-input" type="checkbox" id="cstScDraft"' + (e.is_draft ? ' checked' : '') + '>' +
            '<label class="form-check-label" for="cstScDraft">Draft: made-up prices until the real scale arrives</label></div>' +
            '<div class="cst-help">A draft scale is not used for Margins, and statements on it show DRAFT and cannot be approved or sent. Untick it once the prices are real.</div></div>' +
            '<div class="col-12 d-flex gap-2"><button type="button" class="btn btn-primary btn-sm" id="cstScSave">' + (e.id ? 'Save changes' : 'Add scale') + '</button>' +
            '<button type="button" class="btn btn-outline-secondary btn-sm" id="cstScCancel">Cancel</button></div></div>';
        return h;
    }
    function bandRow(b, i) {
        return '<tr data-band="' + i + '"><td><input type="text" inputmode="decimal" class="form-control form-control-sm cst-num cst-input-sm" data-bandfrom value="' + esc(has(b.from_pct) ? b.from_pct : '') + '"' + (i === 0 ? ' readonly' : '') + ' aria-label="SKR from %"></td>' +
            '<td><input type="text" inputmode="decimal" class="form-control form-control-sm cst-num cst-input-sm" data-bandprice value="' + esc(has(b.price_per_kg) ? b.price_per_kg : '') + '" aria-label="Price per kg sound kernel"></td>' +
            '<td class="cst-help" data-bandcovers></td>' +
            '<td>' + (i === 0 ? '' : '<button type="button" class="btn btn-link btn-sm p-0 text-danger" data-banddel title="Remove band"><i class="fas fa-times"></i></button>') + '</td></tr>';
    }
    function readBands() {
        var out = [];
        $('#cstBands tr').each(function () { out.push({ from_pct: num($(this).find('[data-bandfrom]').val()), price_per_kg: num($(this).find('[data-bandprice]').val()) }); });
        return out;
    }
    function refreshCovers() {
        var rows = $('#cstBands tr').toArray().map(function (tr) { return { tr: tr, f: num($(tr).find('[data-bandfrom]').val()) }; });
        var sorted = rows.filter(function (r) { return isFinite(r.f); }).sort(function (a, b) { return a.f - b.f; });
        rows.forEach(function (r) {
            var i = sorted.indexOf(r), next = sorted[i + 1];
            $(r.tr).find('[data-bandcovers]').text(i < 0 ? '' : r.f.toFixed(2) + (next ? ' – ' + (next.f - 0.01).toFixed(2) + ' %' : ' % and up'));
        });
    }

    function dedCard(D) {
        var e = state.editDed, rows = D.grower_deductions || [];
        var h = '<div class="card mb-3"><div class="card-header d-flex justify-content-between align-items-center"><strong>Deductions off the grower\'s payout</strong>' +
            (e ? '' : '<button type="button" class="btn btn-outline-primary btn-sm" id="cstDedNew"><i class="fas fa-plus me-1"></i>Add</button>') + '</div>';
        if (e) {
            h += '<div class="card-body"><div class="row g-2">' +
                '<div class="col-sm-6"><label class="form-label small mb-0" for="cstDedLabel">Name</label><input type="text" class="form-control form-control-sm" id="cstDedLabel" maxlength="60" placeholder="SAMAC levy" value="' + esc(e.label || '') + '"></div>' +
                '<div class="col-sm-6"><label class="form-label small mb-0" for="cstDedBasis">Worked out as</label><select class="form-select form-select-sm" id="cstDedBasis">' +
                Object.keys(DED_BASES).map(function (k) { return '<option value="' + k + '"' + (k === (e.basis || 'pct_of_amount') ? ' selected' : '') + '>' + esc(DED_BASES[k]) + '</option>'; }).join('') + '</select></div>' +
                '<div class="col-sm-4"><label class="form-label small mb-0" for="cstDedRate">Rate</label><input type="text" inputmode="decimal" class="form-control form-control-sm cst-num" id="cstDedRate" value="' + esc(has(e.rate) ? e.rate : '') + '"></div>' +
                '<div class="col-sm-4"><label class="form-label small mb-0" for="cstDedFrom">Valid from</label><input type="date" class="form-control form-control-sm" id="cstDedFrom" value="' + esc(e.valid_from || D.today || '') + '"></div>' +
                '<div class="col-sm-4"><label class="form-label small mb-0" for="cstDedTo">Valid to</label><input type="date" class="form-control form-control-sm" id="cstDedTo" value="' + esc(e.valid_to || '') + '"></div>' +
                '<div class="col-12"><label class="form-label small mb-0" for="cstDedNotes">Notes</label><input type="text" class="form-control form-control-sm" id="cstDedNotes" maxlength="300" value="' + esc(e.notes || '') + '"></div>' +
                '<div class="col-12"><div class="form-check"><input class="form-check-input" type="checkbox" id="cstDedDraft"' + (e.is_draft ? ' checked' : '') + '>' +
                '<label class="form-check-label" for="cstDedDraft">Draft: made-up rate until the real one is known</label></div></div>' +
                '<div class="col-12 d-flex gap-2"><button type="button" class="btn btn-primary btn-sm" id="cstDedSave">' + (e.id ? 'Save changes' : 'Add deduction') + '</button><button type="button" class="btn btn-outline-secondary btn-sm" id="cstDedCancel">Cancel</button></div>' +
                '<div class="col-12 cst-help">When a rate changes, end the old one (valid to) and add the new one from the next day, so older batches keep the old rate.</div></div></div>';
        } else if (!rows.length) {
            h += '<div class="card-body text-muted">None yet. Add the SAMAC levy when the rate is known.</div>';
        } else {
            h += '<ul class="list-group list-group-flush">' + rows.map(function (d) {
                return '<li class="list-group-item d-flex justify-content-between align-items-center gap-2"><span><strong>' + esc(d.label) + '</strong> ' + esc(dedText(d)) + (d.is_draft ? ' <span class="badge text-bg-warning">DRAFT</span>' : '') +
                    '<div class="cst-help">' + esc(day(d.valid_from)) + ' – ' + esc(day(d.valid_to) || 'open') + ' · ' + statusHtml(d.status) + (d.notes ? ' · ' + esc(d.notes) : '') + '</div></span>' +
                    '<span class="text-nowrap"><button type="button" class="btn btn-link btn-sm p-0 me-2" data-ededit="' + esc(d.id) + '">Change</button><button type="button" class="btn btn-link btn-sm p-0 text-danger" data-ededdel="' + esc(d.id) + '">Remove</button></span></li>';
            }).join('') + '</ul>';
        }
        return h + '<div class="card-footer cst-help">Deductions come off what the grower is paid. They do not lower our nut cost: the levy is paid on to SAMAC.</div></div>';
    }

    function calcCard(cur, deds) {
        var c = state.calc;
        var h = '<div class="card"><div class="card-header"><strong>Try it</strong> <span class="cst-help">on the current scale' + (cur ? ' (' + esc(cur.name) + ')' : '') + '</span></div><div class="card-body">';
        if (!cur) return h + '<span class="text-muted">Add a scale that is valid today to try it.</span></div></div>';
        h += '<div class="row g-2 mb-2"><div class="col-6"><label class="form-label small mb-0" for="cstCalcWet">Wet nut-in-shell</label><div class="input-group input-group-sm"><input type="text" inputmode="decimal" class="form-control cst-num" id="cstCalcWet" value="' + esc(c.kg) + '" placeholder="30000"><span class="input-group-text">kg</span></div></div>' +
            '<div class="col-6"><label class="form-label small mb-0" for="cstCalcSkr">SKR</label><div class="input-group input-group-sm"><input type="text" inputmode="decimal" class="form-control cst-num" id="cstCalcSkr" value="' + esc(c.skr) + '" placeholder="31.5"><span class="input-group-text">%</span></div></div></div>' +
            '<div id="cstCalcOut">' + calcOut(cur, deds) + '</div>' +
            (cur.is_draft || deds.some(function (d) { return d.is_draft; }) ? '<div class="alert alert-warning small py-1 px-2 mt-2 mb-0">Draft numbers: Margins do not use them and statements cannot be approved.</div>' : '') + '</div></div>';
        return h;
    }
    function calcOut(cur, deds) {
        var wet = num(state.calc.kg), skr = num(state.calc.skr);
        if (!(wet > 0) || !(skr >= 0)) return '<span class="cst-help">Type the kg and the SKR.</span>';
        var sound = Math.round(wet * skr) / 100;
        var r = calcPay(cur, deds, skr, sound, wet);
        if (!r) return '<span class="cst-help">No band for that SKR.</span>';
        return '<table class="table table-sm mb-0"><tbody>' +
            '<tr><td>Sound kernel</td><td class="cst-num">' + esc(kg(sound)) + '</td></tr>' +
            '<tr><td>Band from ' + esc(pct(r.band.from_pct)) + '</td><td class="cst-num">' + esc(money(r.band.price_per_kg, cur.currency)) + ' /kg' + (cur.currency === 'USD' ? ' × R ' + esc(r.fx.toFixed(2)) : '') + '</td></tr>' +
            '<tr><td><strong>Amount excl VAT</strong> <span class="cst-help">(our nut cost)</span></td><td class="cst-num"><strong>' + esc(money(r.gross)) + '</strong></td></tr>' +
            r.lines.map(function (l) { return '<tr><td>less ' + esc(l.label) + ' <span class="cst-help">' + esc(l.text) + '</span></td><td class="cst-num">−' + esc(money(l.amount)) + '</td></tr>'; }).join('') +
            '<tr><td><strong>Grower subtotal excl VAT</strong> <span class="cst-help">+ VAT on their invoice</span></td><td class="cst-num"><strong>' + esc(money(r.pay)) + '</strong></td></tr></tbody></table>';
    }

    function previewCard() {
        var h = '<div class="card mt-3"><div class="card-header"><strong>Latest batches on the scale</strong> <span class="cst-help">what each would be paid with today\'s settings</span></div>';
        var P = state.preview;
        if (!P) return h + '<div class="card-body text-muted"><i class="fas fa-spinner fa-spin me-2"></i>Working it out&hellip;</div></div>';
        if (P.error) return h + '<div class="card-body text-muted">' + esc(P.error) + '</div></div>';
        if (!P.rows.length) return h + '<div class="card-body text-muted">No batches yet.</div></div>';
        h += '<div class="table-responsive"><table class="table table-sm mb-0 align-middle"><thead><tr><th>Batch</th><th>Supplier</th><th>Received</th><th class="text-end">Wet NIS</th><th class="text-end">Sound kernel</th><th class="text-end">SKR</th><th>From</th><th class="text-end">Per kg</th><th class="text-end">Amount excl VAT</th><th class="text-end">Deductions</th><th class="text-end">Grower subtotal</th></tr></thead><tbody>' +
            P.rows.map(function (r) {
                var est = r.basis === 'packed' || r.basis === 'sample';
                var cells = has(r.gross_zar)
                    ? '<td class="cst-num">' + esc(money(r.price_per_kg_sound, r.currency)) + '</td><td class="cst-num">' + esc(money(r.gross_zar)) + '</td><td class="cst-num">' + esc(has(r.deductions_zar) && Number(r.deductions_zar) ? '−' + money(r.deductions_zar) : '—') + '</td><td class="cst-num"><strong>' + esc(money(r.payout_excl_vat_zar)) + '</strong></td>'
                    : '<td colspan="4" class="cst-help">' + esc(MISSING[r.missing] || '') + '</td>';
                return '<tr><td class="text-nowrap">' + esc(r.batch || '') + '</td><td>' + esc(r.supplier || '') + '</td><td class="text-nowrap">' + esc(day(r.delivery_date)) + '</td>' +
                    '<td class="cst-num">' + esc(kg(r.wet_kg)) + '</td><td class="cst-num">' + esc(kg(r.sound_kg)) + '</td>' +
                    '<td class="cst-num">' + esc(pct(r.skr_pct)) + (has(r.sample_skr_pct) && r.basis !== 'sample' ? '<div class="cst-help">sample ' + esc(pct(r.sample_skr_pct)) + '</div>' : '') + '</td>' +
                    '<td class="' + (est ? 'cst-est' : '') + '">' + esc(PAY_BASIS[r.basis] || '') + '</td>' + cells + '</tr>';
            }).join('') + '</tbody></table></div>';
        return h + '</div>';
    }

    async function loadPreview() {
        var r = await dataFunctions.costsCall('get_grower_pay_preview', { p_limit: 25 });
        state.preview = (!r || r.success === false) ? { error: (r && r.error) || 'Could not work out the batches.' } : { rows: r.rows || [] };
        if (state.tab === 'grower') render();
    }

    async function saveScale() {
        var e = state.editScale || {}, bands = readBands();
        if (bands.some(function (b) { return !isFinite(b.from_pct) || !isFinite(b.price_per_kg); })) { toast('Every band needs an SKR % and a price.', 'error'); return; }
        var r = await call('save_grower_price_scale', { p_id: e.id || null, p_data: {
            name: $('#cstScName').val(), currency: $('#cstScCur').val(), fx_rate: $('#cstScCur').val() === 'USD' ? num($('#cstScFx').val()) : null,
            valid_from: $('#cstScFrom').val() || null, valid_to: $('#cstScTo').val() || null, notes: $('#cstScNotes').val() || null, bands: bands,
            is_draft: $('#cstScDraft').is(':checked') } });
        if (r) { toast('Scale saved.'); state.editScale = null; state.preview = null; load(); }
    }
    async function saveDed() {
        var e = state.editDed || {}, rate = num($('#cstDedRate').val());
        if (!(rate >= 0)) { toast('Type the rate.', 'error'); return; }
        var r = await call('save_grower_deduction', { p_id: e.id || null, p_data: {
            label: $('#cstDedLabel').val(), basis: $('#cstDedBasis').val(), rate: rate,
            valid_from: $('#cstDedFrom').val() || null, valid_to: $('#cstDedTo').val() || null, notes: $('#cstDedNotes').val() || null,
            is_draft: $('#cstDedDraft').is(':checked') } });
        if (r) { toast('Deduction saved.'); state.editDed = null; state.preview = null; load(); }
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
            '<div class="table-responsive"><table class="table table-sm mb-0 align-middle"><thead><tr><th>Category</th><th>Plants</th><th>Kernel plant share</th><th>Oil plant share</th><th>Shared</th><th title="Same bill whatever the tonnage, e.g. salaries, rent">Fixed cost</th><th>In use</th><th></th></tr></thead><tbody>';
        cats.forEach(function (c) {
            var plants = c.plants || [];
            h += '<tr' + (c.is_active ? '' : ' class="text-muted"') + '><td><input type="text" class="form-control form-control-sm" data-catfield="label" data-catid="' + esc(c.id) + '" value="' + esc(c.label) + '" maxlength="60"></td>' +
                '<td class="text-nowrap">' + Object.keys(PLANTS).map(function (p) {
                    return '<label class="form-check form-check-inline small mb-0"><input type="checkbox" class="form-check-input" data-catplant="' + p + '" data-catid="' + esc(c.id) + '"' + (plants.indexOf(p) >= 0 ? ' checked' : '') + '> ' + esc(PLANTS[p]) + '</label>';
                }).join('') + '</td>' +
                '<td>' + (plants.indexOf('kernel') >= 0 ? basisSelect(c.id, 'kernel_basis', c.kernel_basis) : '<span class="text-muted">—</span>') + '</td>' +
                '<td>' + (plants.indexOf('oil') >= 0 ? basisSelect(c.id, 'oil_basis', c.oil_basis) : '<span class="text-muted">—</span>') + '</td>' +
                '<td>' + (plants.indexOf('shared') >= 0 ? basisSelect(c.id, 'shared_basis', c.shared_basis) : '<span class="text-muted">—</span>') + '</td>' +
                '<td><div class="form-check mb-0"><input type="checkbox" class="form-check-input" data-catfixed="1" data-catid="' + esc(c.id) + '"' + (c.is_fixed ? ' checked' : '') + ' aria-label="Fixed cost"></div></td>' +
                '<td><div class="form-check form-switch mb-0"><input type="checkbox" class="form-check-input" data-catactive="1" data-catid="' + esc(c.id) + '"' + (c.is_active ? ' checked' : '') + ' aria-label="In use"></div></td>' +
                '<td class="text-end"><button type="button" class="btn btn-outline-primary btn-sm" data-catsave="' + esc(c.id) + '">Save</button></td></tr>';
        });
        h += '<tr><td><input type="text" class="form-control form-control-sm" id="cstNewCat" placeholder="New category, e.g. Security" maxlength="60"></td>' +
            '<td class="text-nowrap">' + Object.keys(PLANTS).map(function (p) {
                return '<label class="form-check form-check-inline small mb-0"><input type="checkbox" class="form-check-input" data-newplant="' + p + '"' + (p === 'kernel' ? ' checked' : '') + '> ' + esc(PLANTS[p]) + '</label>';
            }).join('') + '</td><td colspan="5" class="cst-help">Split rules and Fixed can be changed after it is added.</td>' +
            '<td class="text-end"><button type="button" class="btn btn-primary btn-sm" id="cstAddCat">Add</button></td></tr>';
        h += '</tbody></table></div></div>';
        var NC = state.data.normal_capacity || {}, ncNow = NC.now || {};
        h += '<div class="card mt-3"><div class="card-header"><strong>Normal year</strong> <span class="small text-muted">so a quiet month does not make kernel look expensive</span></div><div class="card-body">' +
            '<p class="cst-help">Fixed costs (ticked above) are the same whether the plant cracks a little or a lot. Each kg cracked carries them at the rate of a <strong>normal year</strong>; ' +
            'what is left over in a quiet month shows on Costs &amp; margins as <strong>Unused capacity</strong>, not in the cost per kg. In a busy month it is negative (the kg carried more than the month\'s fixed costs). ' +
            'Over a normal year it comes to about zero. The total margin does not change, only where the cost shows.</p>' +
            '<div class="d-flex flex-wrap align-items-center gap-3"><div class="form-check form-switch mb-0"><input class="form-check-input" type="checkbox" role="switch" id="cstNcOn"' + (NC.on ? ' checked' : '') + '>' +
            '<label class="form-check-label" for="cstNcOn">Use a normal year of</label></div>' +
            '<div class="input-group input-group-sm cst-input-sm"><input type="text" inputmode="decimal" class="form-control cst-num" id="cstNcT" aria-label="Normal year in tonnes" value="' + esc(has(NC.tonnes_per_year) ? NC.tonnes_per_year : 9000) + '"><span class="input-group-text">t NIS cracked</span></div>' +
            '<button type="button" class="btn btn-primary btn-sm" id="cstNcSave">Save</button></div>' +
            '<p class="cst-help mt-2 mb-0">' + (NC.on && has(ncNow.fixed_rate_per_kg) ? 'Fixed costs per kg cracked now: <strong>' + esc(rand(ncNow.fixed_rate_per_kg, 2)) + '</strong> (fixed costs of the last 12 months ÷ the normal year).'
                : NC.on ? 'No fixed costs entered on Monthly costs yet, so nothing changes until they are.' : 'Off: every month\'s fixed costs go straight into that month\'s cost per kg.') + '</p></div></div>';
        var sv = state.data.kernel_cost_split !== 'per_kg';
        h += '<div class="card mt-3"><div class="card-header"><strong>Sharing the kernel cost between kernel products</strong></div><div class="card-body">' +
            '<p class="cst-help">Sound kernel, butter and fines all come out of the same nuts. This decides how that cost is shared on Costs &amp; margins.</p>' +
            '<div class="form-check"><input class="form-check-input" type="radio" name="cstSplit" id="cstSplitSv" value="sales_value"' + (sv ? ' checked' : '') + '>' +
            '<label class="form-check-label" for="cstSplitSv"><strong>By selling price</strong> (recommended) <span class="cst-help">Each product carries cost in line with what it sells for, so butter is not shown at a loss and sound kernel is not flattered. Over the running period every kernel product then shows about the same margin %.</span></label></div>' +
            '<div class="form-check mt-1"><input class="form-check-input" type="radio" name="cstSplit" id="cstSplitKg" value="per_kg"' + (sv ? '' : ' checked') + '>' +
            '<label class="form-check-label" for="cstSplitKg"><strong>Same cost per kg</strong> <span class="cst-help">Every kg of kernel costs the same, whatever it sells for.</span></label></div>' +
            '<p class="cst-help mt-2 mb-0">Selling price = what customers actually paid per kg for that product over the running period. A product not sold yet takes the average.</p></div></div>';
        return h;
    }

    function catPayload(id) {
        var $r = $('#cstModule [data-catid="' + id + '"]');
        var c = (state.data.categories || []).filter(function (x) { return x.id === id; })[0] || {};
        var p = { label: $r.filter('[data-catfield="label"]').val(), plants: [], is_active: $r.filter('[data-catactive]').is(':checked'), is_fixed: $r.filter('[data-catfixed]').is(':checked'),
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
            'This is the standard by-product method: the kernel keeps the cost, and these by-products are taken off it at a set value. Kg: the loads sent to the oil plant (Oil raw materials &gt; From kernel plant) from 15 Dec 2026; before that, the daily production page.</p>' +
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
        if (!rows.length) return h + '<div class="card-body text-muted">No transfer prices yet. Until there is one, material sent to the oil plant is credited at R 0 and margins are marked estimated.</div></div><div id="cstOilAlert" class="mt-3"></div>';
        h += '<div class="table-responsive"><table class="table table-sm mb-0"><thead><tr><th>Material</th><th class="text-end">Price per kg</th><th>Valid from</th><th>Valid to</th><th>Status</th><th>Notes</th><th></th></tr></thead><tbody>' +
            rows.map(function (r) {
                return '<tr><td>' + esc(MATERIALS[r.material] || r.material) + '</td><td class="cst-num">' + esc(rand(r.price_per_kg)) + '</td><td>' + esc(day(r.valid_from)) + '</td>' +
                    '<td>' + esc(day(r.valid_to) || 'open') + '</td><td>' + statusHtml(r.status) + '</td><td>' + esc(r.notes || '') + '</td>' +
                    '<td class="text-end text-nowrap"><button type="button" class="btn btn-link btn-sm p-0 me-2" data-tredit="' + esc(r.id) + '">Change</button>' +
                    '<button type="button" class="btn btn-link btn-sm p-0 text-danger" data-trdel="' + esc(r.id) + '">Remove</button></td></tr>';
            }).join('') + '</tbody></table></div></div><div id="cstOilAlert" class="mt-3"></div>';
        return h;
    }

    // ------------------------------------------------------------------ Oil plant transfer alert + butter price
    // (migration 20261215101000; loaded after the Transfer prices tab draws, saved on its own button)
    function loadOilAlert() {
        var el = document.getElementById('cstOilAlert');
        if (!el || typeof dataFunctions === 'undefined' || !dataFunctions.oilTransferCall) return;
        dataFunctions.oilTransferCall('get_oil_transfer_settings', {}).then(function (r) {
            if (!r || r.success === false) { $(el).empty(); return; }
            state.oil = r; drawOilAlert();
        }).catch(function () { $(el).empty(); });
    }
    function drawOilAlert() {
        var r = state.oil, A = r.alert || {}, B = r.butter || {}, ids = (A.user_ids || []).map(String), ed = canEdit();
        var dis = ed ? '' : ' disabled', w = (r.waiting || {}).total_waiting_kg;
        var h = '<div class="card"><div class="card-header"><strong>Oil plant transfers</strong></div><div class="card-body">' +
            '<p class="cst-help">Oil kernel + cracker dust waiting at the kernel plant now: <strong>' + esc(Number(w || 0).toLocaleString('en-US', { maximumFractionDigits: 0 })) + ' kg</strong> (Oil raw materials &gt; From kernel plant).</p>' +
            '<div class="form-check form-switch mb-2"><input class="form-check-input" type="checkbox" role="switch" id="cstOaOn"' + (A.on ? ' checked' : '') + dis + '>' +
            '<label class="form-check-label" for="cstOaOn">Alert when oil kernel + cracker dust waiting reaches</label></div>' +
            '<div class="input-group input-group-sm mb-3 cst-input-sm"><input type="text" inputmode="decimal" class="form-control cst-num" id="cstOaT" aria-label="Alert amount in tonnes" value="' + esc(Number(A.threshold_kg || 10000) / 1000) + '"' + dis + '><span class="input-group-text">t</span></div>' +
            '<div class="small fw-semibold mb-1">Who gets it (My Day task and WhatsApp)</div>' +
            '<div class="cst-people mb-1">' + (r.people || []).map(function (p) {
                return '<div class="form-check"><input class="form-check-input" type="checkbox" data-oauser="' + esc(p.id) + '" id="cstOa_' + esc(p.id) + '"' + (ids.indexOf(String(p.id)) >= 0 ? ' checked' : '') + dis + '>' +
                    '<label class="form-check-label" for="cstOa_' + esc(p.id) + '">' + esc(p.name) + ' <span class="cst-help">' + esc(p.role || '') + '</span></label></div>';
            }).join('') + '</div><p class="cst-help">Only people with a checked WhatsApp number are listed. The chosen people get a WhatsApp; everyone in their role sees the task in My Day. It closes by itself once a load brings the pile below the amount.</p>' +
            '<div class="small fw-semibold mb-1 mt-3">Butter sent to the oil plant is credited at</div>' +
            '<div class="form-check"><input class="form-check-input" type="radio" name="cstOaB" id="cstOaB1" value="oil_kernel"' + (B.mode !== 'fixed' ? ' checked' : '') + dis + '>' +
            '<label class="form-check-label" for="cstOaB1">The oil kernel transfer price' + (has(r.oil_kernel_price_today) ? ' (' + esc(rand(r.oil_kernel_price_today)) + ' per kg today)' : ' (none set yet)') + '</label></div>' +
            '<div class="form-check d-flex align-items-center gap-2"><input class="form-check-input" type="radio" name="cstOaB" id="cstOaB2" value="fixed"' + (B.mode === 'fixed' ? ' checked' : '') + dis + '>' +
            '<label class="form-check-label" for="cstOaB2">Its own price</label><div class="input-group input-group-sm cst-input-sm"><span class="input-group-text">R</span><input type="text" inputmode="decimal" class="form-control cst-num" id="cstOaBp" aria-label="Butter to oil price per kg" value="' + esc(has(B.price_per_kg) ? B.price_per_kg : '') + '"' + dis + '><span class="input-group-text">/kg</span></div></div>' +
            (ed ? '<button type="button" class="btn btn-primary btn-sm mt-3" id="cstOaSave">Save</button>' : '') + '</div></div>';
        $('#cstOilAlert').html(h);
    }
    async function saveOilAlert() {
        var t = parseFloat(String($('#cstOaT').val()).replace(',', '.'));
        var mode = $('input[name="cstOaB"]:checked').val() || 'oil_kernel';
        var bp = parseFloat(String($('#cstOaBp').val()).replace(',', '.'));
        var ids = $('[data-oauser]:checked').map(function () { return $(this).attr('data-oauser'); }).get();
        if (isNaN(t)) { toast('Type the alert amount in tonnes.', 'error'); return; }
        $('#cstOaSave').prop('disabled', true);
        var r = await dataFunctions.oilTransferCall('save_oil_transfer_settings', {
            p_alert: { on: $('#cstOaOn').is(':checked'), threshold_kg: Math.round(t * 1000), user_ids: ids },
            p_butter: mode === 'fixed' ? { mode: 'fixed', price_per_kg: isNaN(bp) ? null : bp } : { mode: 'oil_kernel' }
        });
        $('#cstOaSave').prop('disabled', false);
        if (!r || r.success === false) { toast((r && r.error) || 'Could not save.', 'error'); return; }
        toast('Saved.'); loadOilAlert();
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
        state.editNut = null; state.editTransfer = null; state.editScale = null; state.editDed = null; state.preview = null;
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
        $m.on('click' + NS, '#cstOaSave', saveOilAlert);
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


        // Grower pay
        $m.on('click' + NS, '#cstScaleNew', function () { state.editScale = { currency: 'ZAR', bands: [{ from_pct: 0, price_per_kg: '' }] }; render(); });
        $m.on('click' + NS, '[data-scaleedit], [data-scalecopy]', function () {
            var id = $(this).attr('data-scaleedit') || $(this).attr('data-scalecopy');
            var g = (state.data.grower_scales || []).filter(function (x) { return x.id === id; })[0];
            if (!g) return;
            state.editScale = $.extend(true, {}, g, { bands: sortedBands(g.bands) });
            if ($(this).is('[data-scalecopy]')) { delete state.editScale.id; state.editScale.name = ''; state.editScale.valid_from = ''; state.editScale.valid_to = ''; }
            render(); window.scrollTo(0, 0);
        });
        $m.on('click' + NS, '[data-scaledel]', async function () {
            if (!window.confirm('Remove this scale? Batches on it fall back to the next price source.')) return;
            if (await call('remove_grower_price_scale', { p_id: $(this).attr('data-scaledel') })) { toast('Removed.'); state.preview = null; load(); }
        });
        $m.on('change' + NS, '#cstScCur', function () { $('#cstScFxWrap').toggleClass('d-none', this.value !== 'USD'); });
        $m.on('click' + NS, '#cstBandAdd', function () {
            var b = readBands(), last = b[b.length - 1] || { from_pct: 0 };
            $('#cstBands').append(bandRow({ from_pct: isFinite(last.from_pct) ? Math.round((last.from_pct + 1) * 100) / 100 : '', price_per_kg: '' }, b.length));
            refreshCovers();
        });
        $m.on('click' + NS, '[data-banddel]', function () { $(this).closest('tr').remove(); refreshCovers(); });
        $m.on('input' + NS, '[data-bandfrom]', refreshCovers);
        $m.on('click' + NS, '#cstScSave', saveScale);
        $m.on('click' + NS, '#cstScCancel', function () { state.editScale = null; render(); });
        $m.on('click' + NS, '#cstDedNew', function () { state.editDed = { basis: 'pct_of_amount' }; render(); });
        $m.on('click' + NS, '[data-ededit]', function () {
            var id = $(this).attr('data-ededit');
            state.editDed = (state.data.grower_deductions || []).filter(function (x) { return x.id === id; })[0] || null; render();
        });
        $m.on('click' + NS, '[data-ededdel]', async function () {
            if (!window.confirm('Remove this deduction?')) return;
            if (await call('remove_grower_deduction', { p_id: $(this).attr('data-ededdel') })) { toast('Removed.'); state.preview = null; load(); }
        });
        $m.on('click' + NS, '#cstDedSave', saveDed);
        $m.on('click' + NS, '#cstDedCancel', function () { state.editDed = null; render(); });
        $m.on('input' + NS, '#cstCalcWet, #cstCalcSkr', function () {
            state.calc = { kg: $('#cstCalcWet').val(), skr: $('#cstCalcSkr').val() };
            $('#cstCalcOut').html(calcOut(currentScale(), currentDeds()));
        });

        $m.on('click' + NS, '#cstNcSave', async function () {
            var t = num($('#cstNcT').val()), on = $('#cstNcOn').is(':checked');
            if (on && !(t > 0)) { toast('Type the tonnes cracked in a normal year.', 'error'); return; }
            if (await call('save_normal_capacity', { p_on: on, p_tonnes: t > 0 ? t : null })) { toast('Saved. Costs & margins now use this.'); load(); }
        });
        $m.on('change' + NS, 'input[name="cstSplit"]', async function () {
            if (await call('save_kernel_cost_split', { p_mode: this.value })) { toast('Saved. Costs & margins now use this.'); state.data.kernel_cost_split = this.value; }
            else render();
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
