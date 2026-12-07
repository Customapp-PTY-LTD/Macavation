/**
 * Monthly costs (route 'monthly-costs'; MacView round 5, phase 2, 30 Nov 2026).
 *
 * A grid: cost categories (one row per category and plant, from Costs settings) down the side,
 * the 12 months of the financial year (April to March) across the top, totals per row and column.
 *   - Type in a cell and click away: that cell saves (source 'manual').
 *   - Paste a block copied from Excel into any cell: it fills from that cell right and down, then
 *     saves every changed cell in one call.
 *   - Download the grid as Excel, fill it in, and upload it: a preview shows what will change before
 *     anything is saved (source 'import'). Rows are matched on Category + Plant; the 12 month columns
 *     are read in order April to March.
 * Storage is one row per category, plant and month with a source column, so a later ERP integration
 * (source 'erp') fills the same grid. Server: get_monthly_costs / save_monthly_costs (20261130110000),
 * both checked against "See costs and margins".
 *
 * Security: every DB-sourced string goes into the DOM through esc().
 */
var _monthlyCosts = (function () {
    'use strict';

    var NS = '.mco';
    var state = { fy: null, data: null, pending: null };
    var MONTHS = ['Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec', 'Jan', 'Feb', 'Mar'];
    var PLANTS = { kernel: 'Kernel plant', oil: 'Oil plant', shared: 'Shared' };

    function esc(v) { return (typeof _common !== 'undefined' && _common.escapeHtml) ? _common.escapeHtml(v) : String(v == null ? '' : v); }
    function toast(msg, type) { if (typeof _common !== 'undefined' && _common.showToastMessage) _common.showToastMessage(msg, type || 'success'); }
    function has(v) { return v !== null && v !== undefined && v !== ''; }
    function fyOfToday() { var d = new Date(); return d.getMonth() >= 3 ? d.getFullYear() + 1 : d.getFullYear(); }
    function fyLabel(fy) { return 'FY ' + (fy - 1) + '/' + String(fy).slice(2) + ' (Apr ' + (fy - 1) + ' to Mar ' + fy + ')'; }
    function monthLabel(i, fy) { return MONTHS[i] + ' ' + String(i < 9 ? fy - 1 : fy).slice(2); }
    function money(v) { return has(v) ? Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : ''; }
    function rand(v) { return has(v) ? 'R ' + Number(v).toLocaleString('en-US', { maximumFractionDigits: 0 }) : '—'; }

    /**
     * An amount as typed or pasted: "12 345,67", "R12,345.67", "(1 200)" or "-1200". '' -> null (clear).
     * Returns NaN when it is not a number.
     */
    function parseAmount(raw) {
        if (typeof raw === 'number') return isFinite(raw) ? raw : NaN;
        var s = String(raw == null ? '' : raw).trim();
        if (s === '' || s === '-') return null;
        var neg = /^\(.*\)$/.test(s);
        s = s.replace(/[()]/g, '').replace(/^R\s*/i, '').replace(/[\s ']/g, '');
        if (s.indexOf(',') >= 0 && s.indexOf('.') >= 0) s = s.replace(/,/g, '');
        else if (/,\d{1,2}$/.test(s) && s.split(',').length === 2) s = s.replace(',', '.');
        else s = s.replace(/,/g, '');
        if (!/^-?\d+(\.\d+)?$/.test(s)) return NaN;
        var n = parseFloat(s);
        return neg ? -n : n;
    }

    function rowKey(r) { return r.category_id + '|' + r.plant; }

    /** Edit right: costs.edit (Procurement Lead, super_user, admin). Without it the grid is look-only. */
    function canEdit() { return typeof hasAction === 'function' && hasAction('costs.edit'); }

    async function load() {
        $('#mcoPreview').empty();
        state.pending = null;
        var d = await dataFunctions.costsCall('get_monthly_costs', { p_fy: state.fy });
        if (!d || d.success === false) {
            $('#mcoBody').html('<div class="alert alert-warning">' + esc((d && d.error) || 'Monthly costs are not set up on this database yet.') + '</div>');
            return;
        }
        state.data = d;
        render();
    }

    function cellOf(r, m) { return (r.cells || {})[m] || null; }

    function render() {
        var D = state.data, months = D.months || [], rows = D.rows || [];
        var ro = !canEdit();
        if (!rows.length) {
            $('#mcoBody').html('<div class="alert alert-info">No cost categories are in use. Add them on Finance &gt; Costs settings.</div>');
            return;
        }
        var today = String(D.today || '').slice(0, 7);
        var h = '';
        var filled = rows.reduce(function (n, r) { return n + Object.keys(r.cells || {}).length; }, 0);
        if (!filled) h += '<div class="alert alert-info py-2 small">Nothing entered for this year yet. Until a month\'s costs are entered, its margins show the nut cost only and are marked <strong>estimated</strong>.</div>';
        h += '<div class="card"><div class="card-header d-flex flex-wrap gap-2 align-items-center"><strong>' + esc(fyLabel(D.fy)) + '</strong>' +
            '<span class="small text-muted">Rand, excluding VAT. Blue edge: came from an uploaded file. Dashed: from the ERP. Hover a cell to see who entered it.</span></div>' +
            '<div class="mco-scroll"><table class="table table-sm mb-0 mco-table"><thead><tr><th class="mco-line">Cost</th>' +
            months.map(function (m, i) { return '<th class="text-end' + (String(m).slice(0, 7) > today ? ' mco-future' : '') + '">' + esc(monthLabel(i, D.fy)) + '</th>'; }).join('') +
            '<th class="text-end mco-total">Year</th></tr></thead><tbody>';
        var colTot = months.map(function () { return 0; }), colHas = months.map(function () { return false; });
        rows.forEach(function (r, ri) {
            var rowTot = 0, rowHas = false;
            h += '<tr><td class="mco-line">' + esc(r.label) + '<br><span class="mco-plant">' + esc(PLANTS[r.plant] || r.plant) + '</span></td>';
            months.forEach(function (m, mi) {
                var c = cellOf(r, m), v = c && has(c.amount) ? Number(c.amount) : null;
                if (v != null) { rowTot += v; rowHas = true; colTot[mi] += v; colHas[mi] = true; }
                var title = c ? ((c.source === 'import' ? 'Uploaded' : c.source === 'erp' ? 'From the ERP' : 'Typed') + (c.entered_by ? ' by ' + c.entered_by : '') + (c.entered_at ? ' on ' + String(c.entered_at).slice(0, 10) : '')) : '';
                h += '<td><input type="text" inputmode="decimal" class="form-control form-control-sm mco-cell' + (c && c.source !== 'manual' ? ' mco-' + esc(c.source) : '') + '"' +
                    ' data-r="' + ri + '" data-m="' + mi + '" value="' + esc(v == null ? '' : money(v)) + '"' + (title ? ' title="' + esc(title) + '"' : '') + (ro ? ' readonly' : '') +
                    ' aria-label="' + esc(r.label + ', ' + (PLANTS[r.plant] || r.plant) + ', ' + monthLabel(mi, D.fy)) + '"></td>';
            });
            h += '<td class="mco-num mco-total">' + (rowHas ? esc(rand(rowTot)) : '—') + '</td></tr>';
        });
        var grand = colTot.reduce(function (a, b) { return a + b; }, 0);
        h += '</tbody><tfoot><tr class="mco-foot"><td class="mco-line">Total</td>' +
            colTot.map(function (t, i) { return '<td class="mco-num">' + (colHas[i] ? esc(rand(t)) : '—') + '</td>'; }).join('') +
            '<td class="mco-num mco-total">' + (colHas.some(Boolean) ? esc(rand(grand)) : '—') + '</td></tr></tfoot></table></div></div>';
        if ((D.orphans || []).length) {
            h += '<div class="alert alert-warning small mt-3 mb-0">Some costs this year are on a category or plant no longer in use and still count in the margins: ' +
                D.orphans.map(function (o) { return esc(o.label + ' (' + (PLANTS[o.plant] || o.plant) + ', ' + String(o.month).slice(0, 7) + '): ' + rand(o.amount)); }).join('; ') +
                '. Switch the category back on in Costs settings to change them.</div>';
        }
        $('#mcoBody').html(h);
    }

    async function save(cells, source, ref) {
        if (!cells.length) return true;
        if (!canEdit()) { toast('Only Procurement and admins can change costs.', 'error'); return false; }
        var r = await dataFunctions.costsCall('save_monthly_costs', { p_cells: cells, p_source: source || 'manual', p_source_ref: ref || null });
        if (!r || r.success === false) { toast((r && r.error) || 'Could not save.', 'error'); return false; }
        if (r.errors && r.errors.length) toast(r.errors.length + ' cell(s) were not saved: ' + r.errors[0].error, 'warning');
        return true;
    }

    function cellPayload(ri, mi, amount) {
        var r = state.data.rows[ri], m = state.data.months[mi];
        return { category_id: r.category_id, plant: r.plant, month: m, amount: amount };
    }

    async function saveOne(el) {
        var $i = $(el), ri = +$i.attr('data-r'), mi = +$i.attr('data-m');
        var r = state.data.rows[ri], m = state.data.months[mi], c = cellOf(r, m);
        var v = parseAmount($i.val());
        if (v !== null && isNaN(v)) { toast('"' + $i.val() + '" is not an amount.', 'error'); $i.addClass('is-invalid'); return; }
        $i.removeClass('is-invalid');
        var old = c && has(c.amount) ? Number(c.amount) : null;
        if (old === v || (old != null && v != null && Math.abs(old - v) < 0.005)) { $i.val(v == null ? '' : money(v)); return; }
        $i.prop('disabled', true);
        var ok = await save([cellPayload(ri, mi, v)], 'manual');
        $i.prop('disabled', false);
        if (ok) await load();
    }

    /** Paste a tab/newline block from Excel starting at this cell. */
    async function onPaste(el, e) {
        var cd = (e.originalEvent || e).clipboardData;
        var text = cd && cd.getData ? cd.getData('text') : '';
        if (!text || (text.indexOf('\t') < 0 && text.indexOf('\n') < 0)) return;   // one value: let the input take it
        e.preventDefault();
        var r0 = +$(el).attr('data-r'), m0 = +$(el).attr('data-m');
        var lines = text.replace(/\r/g, '').split('\n');
        if (lines.length && lines[lines.length - 1] === '') lines.pop();
        var cells = [], bad = 0, skipped = 0;
        lines.forEach(function (line, dr) {
            line.split('\t').forEach(function (raw, dm) {
                var ri = r0 + dr, mi = m0 + dm;
                if (ri >= state.data.rows.length || mi >= 12) { skipped++; return; }
                var v = parseAmount(raw);
                if (v !== null && isNaN(v)) { bad++; return; }
                cells.push(cellPayload(ri, mi, v));
            });
        });
        if (bad) { toast(bad + ' pasted value(s) are not amounts. Nothing was saved.', 'error'); return; }
        if (await save(cells, 'manual')) {
            toast('Pasted ' + cells.length + ' cell(s).' + (skipped ? ' ' + skipped + ' fell outside the grid and were left out.' : ''));
            load();
        }
    }

    // ---------------------------------------------------------------- Excel download / upload
    function sheetRows() {
        var D = state.data;
        var head = ['Category', 'Plant'].concat(D.months.map(function (m, i) { return monthLabel(i, D.fy); }));
        return [head].concat(D.rows.map(function (r) {
            return [r.label, PLANTS[r.plant] || r.plant].concat(D.months.map(function (m) { var c = cellOf(r, m); return c && has(c.amount) ? Number(c.amount) : null; }));
        }));
    }

    function download() {
        if (typeof XLSX === 'undefined') { toast('The spreadsheet tool has not loaded. Refresh the page and try again.', 'error'); return; }
        if (!state.data) return;
        var ws = XLSX.utils.aoa_to_sheet(sheetRows()), wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, 'Monthly costs');
        XLSX.writeFile(wb, 'Macavation monthly costs FY' + state.fy + '.xlsx');
    }

    async function upload(file) {
        if (!file) return;
        if (typeof XLSX === 'undefined') { toast('The spreadsheet tool has not loaded. Refresh the page and try again.', 'error'); return; }
        var rows;
        try {
            var wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
            rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: null, raw: true });
        } catch (e) { toast('Could not read that file.', 'error'); return; }
        var D = state.data, problems = [], cells = [], changes = [];
        var byName = {};
        D.rows.forEach(function (r, ri) {
            byName[(r.label + '|' + (PLANTS[r.plant] || r.plant)).toLowerCase()] = ri;
            byName[(r.label + '|' + r.plant).toLowerCase()] = ri;
        });
        rows.slice(1).forEach(function (row, i) {
            if (!row || row.every(function (x) { return !has(x); })) return;
            var name = String(row[0] || '').trim(), plant = String(row[1] || '').trim();
            var ri = byName[(name + '|' + plant).toLowerCase()];
            if (ri == null) { problems.push('Row ' + (i + 2) + ': "' + name + ' / ' + plant + '" is not a category and plant on the grid.'); return; }
            for (var mi = 0; mi < 12; mi++) {
                var raw = row[mi + 2], v = parseAmount(raw);
                if (v !== null && isNaN(v)) { problems.push('Row ' + (i + 2) + ', ' + monthLabel(mi, D.fy) + ': "' + raw + '" is not an amount.'); continue; }
                var c = cellOf(D.rows[ri], D.months[mi]), old = c && has(c.amount) ? Number(c.amount) : null;
                if (v == null && old == null) continue;
                if (old != null && v != null && Math.abs(old - v) < 0.005) continue;
                cells.push(cellPayload(ri, mi, v));
                changes.push({ ri: ri, mi: mi, old: old, v: v });
            }
        });
        state.pending = { cells: cells, name: file.name };
        var h = '<div class="card mb-3"><div class="card-header"><strong>Upload preview: ' + esc(file.name) + '</strong></div><div class="card-body">';
        if (problems.length) h += '<div class="alert alert-warning small"><strong>' + problems.length + ' problem(s)</strong>, these cells are left out:<ul class="mb-0">' +
            problems.slice(0, 15).map(function (p) { return '<li>' + esc(p) + '</li>'; }).join('') + (problems.length > 15 ? '<li>&hellip;</li>' : '') + '</ul></div>';
        if (!changes.length) {
            h += '<p class="mb-2">Nothing to change: the file matches the grid.</p><button type="button" class="btn btn-outline-secondary btn-sm" id="mcoCancelUp">Close</button>';
        } else {
            h += '<p class="small mb-2">' + changes.length + ' cell(s) will change. A blank cell in the file clears that month.</p>' +
                '<div class="table-responsive mb-2"><table class="table table-sm mb-0"><thead><tr><th>Cost</th><th>Month</th><th class="text-end">Now</th><th class="text-end">From the file</th></tr></thead><tbody>' +
                changes.slice(0, 50).map(function (c) {
                    var r = D.rows[c.ri];
                    return '<tr><td>' + esc(r.label + ' · ' + (PLANTS[r.plant] || r.plant)) + '</td><td>' + esc(monthLabel(c.mi, D.fy)) + '</td><td class="mco-num">' + esc(rand(c.old)) + '</td><td class="mco-num">' + (c.v == null ? 'clear' : esc(rand(c.v))) + '</td></tr>';
                }).join('') + '</tbody></table></div>' + (changes.length > 50 ? '<p class="small text-muted">and ' + (changes.length - 50) + ' more.</p>' : '') +
                '<div class="d-flex gap-2"><button type="button" class="btn btn-primary btn-sm" id="mcoApplyUp">Save these ' + changes.length + ' changes</button>' +
                '<button type="button" class="btn btn-outline-secondary btn-sm" id="mcoCancelUp">Cancel</button></div>';
        }
        $('#mcoPreview').html(h + '</div></div>');
    }

    function init() {
        var $m = $('#mcoModule');
        $m.off(NS);
        if (!state.fy) state.fy = fyOfToday();
        var opts = '';
        for (var y = fyOfToday() + 1; y >= 2026; y--) opts += '<option value="' + y + '"' + (y === state.fy ? ' selected' : '') + '>' + esc(fyLabel(y)) + '</option>';
        $('#mcoFy').html(opts);
        $m.find('label[for="mcoFile"]').toggleClass('d-none', !canEdit());   // upload needs costs.edit; download stays
        $m.on('change' + NS, '#mcoFy', function () { state.fy = parseInt(this.value, 10); load(); });
        $m.on('change' + NS, '.mco-cell', function () { if (!this.readOnly) saveOne(this); });
        $m.on('paste' + NS, '.mco-cell', function (e) { if (!this.readOnly) onPaste(this, e); });
        $m.on('focus' + NS, '.mco-cell', function () { var v = parseAmount(this.value); if (v != null && !isNaN(v)) this.value = String(v); this.select(); });
        $m.on('blur' + NS, '.mco-cell', function () { var v = parseAmount(this.value); if (v != null && !isNaN(v)) this.value = money(v); });
        $m.on('click' + NS, '#mcoTemplate', download);
        $m.on('change' + NS, '#mcoFile', function () { var f = this.files && this.files[0]; this.value = ''; upload(f); });
        $m.on('click' + NS, '#mcoCancelUp', function () { state.pending = null; $('#mcoPreview').empty(); });
        $m.on('click' + NS, '#mcoApplyUp', async function () {
            if (!state.pending) return;
            $(this).prop('disabled', true);
            if (await save(state.pending.cells, 'import', state.pending.name)) { toast('Saved ' + state.pending.cells.length + ' cell(s) from the file.'); load(); }
            else $(this).prop('disabled', false);
        });
        load();
    }

    return { init: init, _parseAmount: parseAmount };
})();
