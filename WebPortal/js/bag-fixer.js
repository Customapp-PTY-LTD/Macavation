/**
 * MacBagFixer — fix a batch's bags in one go (Speedy, 11 Dec 2026; migration 20261211170000).
 *
 * Batch 93's 16 bags were booked onto batch 92, and taking 14 off meant 14 "Remove bag" dialogs,
 * each with its reason. Here: tick the bags (or "keep the first N"), then either
 *   Move them to another batch  move_kernel_bags_to_batch   weight, est. flag and storage place go along
 *   Remove them from this batch remove_kernel_bags          one reason for all of them
 * Both are all or nothing, and both leave a bag change on each batch saying what happened.
 *
 *   MacBagFixer.open({ kernelId, onDone })   onDone(result) after a save
 *
 * Every value from the database is escaped (esc) before it goes into markup.
 */
var MacBagFixer = (function () {
    'use strict';

    var REMOVE_REASONS = [
        { v: 'mistake', t: 'Booked by mistake' },
        { v: 'spilled', t: 'Spilled' },
        { v: 'wet', t: 'Wet' },
        { v: 'damaged', t: 'Damaged' },
        { v: 'other', t: 'Other (say what in the note)' }
    ];

    function esc(v) {
        if (typeof _common !== 'undefined' && _common.escapeHtml) return _common.escapeHtml(v == null ? '' : String(v));
        return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }
    function kg(v) {
        var n = Number(v) || 0;
        return (typeof _common !== 'undefined' && _common.formatKg) ? _common.formatKg(n) : n.toFixed(2);
    }
    function bn(v) { return typeof macBatchNo !== 'undefined' ? macBatchNo.format(v || '') : String(v || ''); }

    /** Why a bag cannot be fixed here ('' when it can). */
    function lockOf(b) {
        if (b.silo_status === 'cracked') return 'cracked';
        if (b.silo_status) return 'in silo ' + (b.silo_number != null ? b.silo_number : '');
        return '';
    }

    async function load(kernelId) {
        var r = await dataFunctions._rpcRead('get_kernel_bags_for_fix', { p_kernel_id: kernelId });
        if (!r || r.success === false) throw new Error((r && r.error) || 'Could not load the bags. Refresh the page and try again.');
        return r;
    }

    function html(d) {
        var bags = d.bags || [];
        var total = bags.reduce(function (s, b) { return s + (Number(b.weight_kg) || 0); }, 0);
        var targets = (d.targets || []).map(function (t) {
            return '<option value="' + esc(t.kernel_id) + '">' + esc(bn(t.batch) + ' · ' + (t.supplier || '') + ' · ' + t.bags + ' bags' +
                (t.received_date ? ' · ' + t.received_date : '')) + '</option>';
        }).join('');
        var tiles = bags.map(function (b) {
            var lock = lockOf(b);
            var id = 'mbfBag' + esc(b.no);
            return '<label class="border rounded p-2 small d-flex flex-column gap-1' + (lock ? ' text-muted' : '') + '" for="' + id + '">' +
                '<span class="d-flex align-items-center gap-2"><input type="checkbox" class="form-check-input m-0 mbf-bag" id="' + id + '" value="' + esc(b.no) + '"' +
                ' data-kg="' + esc(Number(b.weight_kg) || 0) + '"' + (lock ? ' disabled' : '') + '>' +
                '<strong>Bag ' + esc(b.no) + '</strong><span class="ms-auto">' + esc(kg(b.weight_kg)) + (b.estimated ? ' <span class="badge text-bg-light border">est.</span>' : '') + '</span></span>' +
                '<span class="text-muted">' + esc(lock ? 'Locked: ' + lock : (b.area_label || 'Not placed yet')) + '</span></label>';
        }).join('');
        return '<div class="text-start">' +
            '<p class="small mb-2">' + esc((d.supplier || '') + ' · ' + bags.length + ' bags · ' + kg(total) + ' kg') + '</p>' +
            '<div class="d-flex flex-wrap align-items-center gap-2 mb-2 small">' +
            '<label for="mbfKeep" class="mb-0">Keep the first</label>' +
            '<input type="text" inputmode="numeric" id="mbfKeep" class="form-control form-control-sm text-end" style="width:70px" aria-describedby="mbfKeepHint">' +
            '<span id="mbfKeepHint">bags and tick the rest</span>' +
            '<button type="button" class="btn btn-link btn-sm ms-auto" id="mbfAll">Tick all</button>' +
            '<button type="button" class="btn btn-link btn-sm" id="mbfNone">Untick all</button></div>' +
            '<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:.5rem;max-height:40vh;overflow:auto" class="mb-3">' + tiles + '</div>' +
            '<p class="small fw-semibold mb-3" id="mbfSum" aria-live="polite">No bags ticked.</p>' +
            '<fieldset class="mb-2"><legend class="form-label fs-6 mb-1">What should happen to them?</legend>' +
            '<div class="form-check"><input class="form-check-input" type="radio" name="mbfAct" id="mbfActMove" value="move"' + (targets ? ' checked' : ' disabled') + '>' +
            '<label class="form-check-label" for="mbfActMove">They belong on another batch: move them</label></div>' +
            '<select class="form-select form-select-sm mt-1 mb-2 ms-4" id="mbfTarget" aria-label="Batch to move them to" style="width:calc(100% - 1.5rem)">' +
            (targets ? '<option value="">Choose the batch</option>' + targets : '<option value="">No other batch is open for bags</option>') + '</select>' +
            '<div class="form-check"><input class="form-check-input" type="radio" name="mbfAct" id="mbfActRemove" value="remove"' + (targets ? '' : ' checked') + '>' +
            '<label class="form-check-label" for="mbfActRemove">They were never here: remove them</label></div>' +
            '<select class="form-select form-select-sm mt-1 ms-4" id="mbfReason" aria-label="Why they are removed" style="width:calc(100% - 1.5rem)">' +
            REMOVE_REASONS.map(function (r) { return '<option value="' + r.v + '">' + esc(r.t) + '</option>'; }).join('') + '</select></fieldset>' +
            '<label class="form-label small mb-1" for="mbfNote">Note <span class="text-muted" id="mbfNoteHint">(optional)</span></label>' +
            '<input type="text" class="form-control form-control-sm" id="mbfNote" maxlength="300" autocomplete="off">' +
            '<p class="small text-muted mt-2 mb-0">Saves straight away. Bags in a silo or cracked cannot change here. A batch keeps at least one bag: to drop a whole batch, archive it.</p></div>';
    }

    function picked() {
        return Array.prototype.slice.call(document.querySelectorAll('.mbf-bag:checked')).map(function (c) {
            return { no: parseInt(c.value, 10), kg: Number(c.getAttribute('data-kg')) || 0 };
        });
    }

    function wire(d) {
        var sum = document.getElementById('mbfSum');
        var btn = Swal.getConfirmButton();
        var targetName = function () {
            var sel = document.getElementById('mbfTarget');
            var t = (d.targets || []).filter(function (x) { return String(x.kernel_id) === String(sel.value); })[0];
            return t ? bn(t.batch) : '';
        };
        var act = function () { var r = document.querySelector('input[name="mbfAct"]:checked'); return r ? r.value : ''; };
        var refresh = function () {
            var p = picked();
            var tot = p.reduce(function (s, x) { return s + x.kg; }, 0);
            var left = (d.bags || []).length - p.length;
            sum.textContent = p.length
                ? p.length + (p.length === 1 ? ' bag' : ' bags') + ' ticked · ' + kg(tot) + ' kg. ' + bn(d.batch) + ' keeps ' + left + (left === 1 ? ' bag.' : ' bags.')
                : 'No bags ticked.';
            var a = act();
            document.getElementById('mbfTarget').disabled = a !== 'move';
            document.getElementById('mbfReason').disabled = a !== 'remove';
            document.getElementById('mbfNoteHint').textContent = a === 'remove' && document.getElementById('mbfReason').value === 'other' ? '(required)' : '(optional)';
            var n = p.length ? p.length + (p.length === 1 ? ' bag' : ' bags') : 'bags';
            btn.textContent = a === 'move' ? 'Move ' + n + (targetName() ? ' to ' + targetName() : '') : 'Remove ' + n;
        };
        document.querySelectorAll('.mbf-bag, input[name="mbfAct"], #mbfTarget, #mbfReason').forEach(function (el) { el.addEventListener('change', refresh); });
        var keep = document.getElementById('mbfKeep');
        keep.addEventListener('input', function () {
            var n = /^\d{1,4}$/.test(keep.value.trim()) ? parseInt(keep.value.trim(), 10) : null;
            if (n == null) return;
            var i = 0;
            document.querySelectorAll('.mbf-bag').forEach(function (c) {
                i += 1;
                if (!c.disabled) c.checked = i > n;
            });
            refresh();
        });
        var setAll = function (on) { document.querySelectorAll('.mbf-bag').forEach(function (c) { if (!c.disabled) c.checked = on; }); keep.value = ''; refresh(); };
        document.getElementById('mbfAll').addEventListener('click', function () { setAll(true); });
        document.getElementById('mbfNone').addEventListener('click', function () { setAll(false); });
        refresh();
    }

    async function save(d) {
        var p = picked();
        if (!p.length) { Swal.showValidationMessage('Tick the bags to fix.'); return false; }
        if (p.length >= (d.bags || []).length) {
            Swal.showValidationMessage('A batch keeps at least one bag. Leave one unticked, or archive the batch instead.');
            return false;
        }
        var note = (document.getElementById('mbfNote').value || '').trim();
        var nos = p.map(function (x) { return x.no; });
        var a = (document.querySelector('input[name="mbfAct"]:checked') || {}).value;
        var r;
        if (a === 'move') {
            var to = document.getElementById('mbfTarget').value;
            if (!to) { Swal.showValidationMessage('Choose the batch the bags belong on.'); return false; }
            r = await dataFunctions.moveKernelBagsToBatch(d.kernel_id, nos, to, note);
        } else {
            var reason = document.getElementById('mbfReason').value;
            if (reason === 'other' && !note) { Swal.showValidationMessage('Say what happened to the bags in the note.'); return false; }
            r = await dataFunctions.removeKernelBags(d.kernel_id, nos, reason, note);
        }
        if (!r || r.success === false) { Swal.showValidationMessage((r && r.error) || 'Could not save. Nothing was changed.'); return false; }
        return Object.assign({ action: a }, r);
    }

    async function open(opts) {
        if (typeof Swal === 'undefined' || typeof dataFunctions === 'undefined' || !dataFunctions.removeKernelBags) return null;
        var d;
        try { d = await load(opts.kernelId); } catch (e) { Swal.fire('Could not open', e.message, 'error'); return null; }
        var res = await Swal.fire({
            title: 'Fix bags · ' + bn(d.batch),
            html: html(d), width: 760, showCancelButton: true, confirmButtonText: 'Move bags', focusConfirm: false,
            didOpen: function () { wire(d); },
            preConfirm: function () { return save(d); }
        });
        if (!res.isConfirmed || !res.value) return null;
        var v = res.value;
        var msg = v.action === 'move'
            ? v.moved + (v.moved === 1 ? ' bag' : ' bags') + ' moved to ' + bn(v.to_batch) + '. ' + bn(v.from_batch) + ' is now ' + kg(v.from_total_kg) + ' kg.'
            : v.removed + (v.removed === 1 ? ' bag' : ' bags') + ' removed. ' + bn(d.batch) + ' is now ' + kg(v.weighed_total_kg) + ' kg.';
        if (dataFunctions.clearCachePattern) dataFunctions.clearCachePattern('kernel_batch');
        Swal.fire({ icon: 'success', title: 'Saved', text: msg, timer: 3500, showConfirmButton: false, toast: true, position: 'top-end' });
        if (typeof opts.onDone === 'function') opts.onDone(v);
        return v;
    }

    return { open: open };
})();
