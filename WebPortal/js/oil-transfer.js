/**
 * Kernel plant -> oil plant transfers (migration 20261215101000, Henry 13 + 15 Dec 2026).
 *
 *   OilTransfer.panel(el, { quietIfHidden: bool })
 *
 * One panel, shown on Oil raw materials ("From kernel plant" tab) and on Kernel reports:
 *   - what is waiting at the kernel plant (oil kernel, cracker dust), part by part
 *     (last count + oil kernel on job cards since - sent since), with the alert amount;
 *   - "Send a load": oil kernel, cracker dust or butter (from a batch's stock), kg weighed out;
 *   - "Count": what is there now (resets the starting point);
 *   - the loads, each weighed in at the oil plant (kg in, crude / food grade). Weighing in makes the
 *     oil plant delivery, so oil raw stock and the oil lab step pick it up.
 * Buttons follow oil_transfer.send / oil_transfer.receive (checked again in the database).
 *
 * Security: every value from the database goes through esc(); no links are built from data.
 */
(function (w) {
    'use strict';

    var MAT = { oil_kernel: 'Oil kernel', cracker_dust: 'Cracker dust', butter: 'Butter' };
    var GRADE = { crude: 'Crude', food_grade: 'Food grade' };

    function esc(v) { return (typeof _common !== 'undefined' && _common.escapeHtml) ? _common.escapeHtml(v == null ? '' : String(v)) : String(v == null ? '' : v); }
    function has(v) { return v !== null && v !== undefined && v !== ''; }
    function toast(m, t) { if (typeof _common !== 'undefined' && _common.showToastMessage) _common.showToastMessage(m, t || 'success'); }
    function num(v, d) { return Number(v || 0).toLocaleString('en-US', { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 }); }
    function kg(v) { return has(v) ? num(v, 0) + ' kg' : '—'; }
    function tonnes(v) { return num(Number(v || 0) / 1000, 1) + ' t'; }
    function day(v) {
        if (!v) return '';
        var d = new Date(String(v).length === 10 ? v + 'T00:00:00' : v);
        return isNaN(d.getTime()) ? String(v) : d.toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' });
    }
    function call(fn, params) { return dataFunctions.oilTransferCall(fn, params || {}); }

    function Panel(el, opts) {
        this.el = el; this.opts = opts || {}; this.d = null; this.form = null; this.recv = null; this.filter = 'open'; this.busy = false;
        var self = this;
        $(el).off('.ot').on('click.ot', '[data-ot]', function (e) { e.preventDefault(); self.act($(this).data('ot'), $(this)); })
            .on('change.ot', 'input[name="otMat"]', function () { self.form.mat = this.value; self.draw(); });
    }

    Panel.prototype.load = function () {
        var self = this;
        return call('get_oil_transfers', { p_limit: 80 }).then(function (r) {
            if (!r || r.success === false) {
                if (r && r.denied && self.opts.quietIfHidden) { $(self.el).closest('.ot-card').remove(); return; }
                $(self.el).html('<p class="text-muted small mb-0">' + esc((r && r.error) || 'Could not load the transfers.') + '</p>');
                return;
            }
            self.d = r; self.draw();
        }).catch(function () { $(self.el).html('<p class="text-muted small mb-0">Could not load the transfers.</p>'); });
    };

    Panel.prototype.tiles = function () {
        var W = this.d.waiting || {}, ok = W.oil_kernel || {}, cd = W.cracker_dust || {}, A = this.d.alert || {};
        var thr = Number(A.threshold_kg || 10000), w = Number(W.total_waiting_kg != null ? W.total_waiting_kg : (Number(ok.waiting_kg || 0) + Number(cd.waiting_kg || 0))), p = Math.min(100, Math.round(w / thr * 100));
        var over = A.on && w >= thr;
        var cnt = 'Count ' + esc(day(W.count_date)) + (W.count_by ? ' (' + esc(W.count_by) + ')' : '');
        var h = '<div class="ot-tiles">' +
            '<div class="ot-tile' + (over ? ' ot-over' : '') + '"><div class="ot-lbl">Waiting for the oil plant (oil kernel + cracker dust)</div>' +
            '<div class="ot-big">' + esc(kg(w)) + '</div>' +
            '<div class="ot-bar" role="progressbar" aria-valuemin="0" aria-valuemax="' + thr + '" aria-valuenow="' + w + '" aria-label="Oil kernel and cracker dust waiting against the alert amount"><span style="width:' + p + '%"></span></div>' +
            '<div class="ot-small">' + (A.on ? 'Alert at ' + esc(tonnes(thr)) + (A.people && A.people.length ? ' to ' + esc(A.people.join(', ')) : '') : 'Alert switched off') +
            (over ? ' · <b>ready to send</b>' : '') + '</div>' +
            '<div class="ot-parts">Oil kernel ' + esc(kg(ok.waiting_kg)) + ' (' + cnt + ': ' + esc(kg(ok.count_kg)) + ' + job cards since: ' + esc(kg(ok.job_cards_kg)) +
            (ok.job_cards ? ' (' + esc(ok.job_cards) + ' batch' + (ok.job_cards === 1 ? '' : 'es') + ')' : '') + ' − sent since: ' + esc(kg(ok.sent_kg)) + ')' +
            (ok.below_zero ? ' <span class="ot-warn">More was sent than counted: update the count.</span>' : '') + '</div></div>' +
            '<div class="ot-tile"><div class="ot-lbl">Cracker dust waiting</div><div class="ot-big">' + esc(kg(cd.waiting_kg)) + '</div>' +
            '<div class="ot-parts">' + cnt + ': ' + esc(kg(cd.count_kg)) + ' − sent since: ' + esc(kg(cd.sent_kg)) +
            (cd.below_zero ? ' <span class="ot-warn">More was sent than counted: update the count.</span>' : '') + '</div></div></div>';
        if (this.d.can_send) {
            h += '<div class="d-flex flex-wrap gap-2 mb-3"><button type="button" class="btn btn-primary btn-sm" data-ot="send"><i class="fas fa-truck me-1"></i>Send a load</button>' +
                '<button type="button" class="btn btn-outline-secondary btn-sm" data-ot="count"><i class="fas fa-balance-scale me-1"></i>Count what is there</button></div>';
        }
        return h;
    };

    Panel.prototype.sendForm = function () {
        var f = this.form, but = this.d.butter || [];
        var h = '<div class="ot-box mb-3"><div class="fw-semibold mb-2">Send a load to the oil plant</div>' +
            '<div class="btn-group btn-group-sm mb-2" role="group" aria-label="What is sent">';
        ['oil_kernel', 'cracker_dust', 'butter'].forEach(function (m) {
            h += '<input type="radio" class="btn-check" name="otMat" id="otMat_' + m + '" value="' + m + '"' + (f.mat === m ? ' checked' : '') + (m === 'butter' && !but.length ? ' disabled' : '') + '>' +
                '<label class="btn btn-outline-secondary" for="otMat_' + m + '">' + MAT[m] + '</label>';
        });
        h += '</div>' + (!but.length ? '<div class="ot-small mb-2">No batch has butter in stock.</div>' : '') + '<div class="row g-2 align-items-end">';
        if (f.mat === 'butter') {
            h += '<div class="col-12 col-md-5"><label class="form-label small" for="otButter">Batch and style</label><select class="form-select form-select-sm" id="otButter">';
            but.forEach(function (b, i) { h += '<option value="' + i + '">' + esc(b.batch) + ' · ' + esc(b.style) + ' · ' + esc(kg(b.kg)) + ' in stock</option>'; });
            h += '</select></div>';
        }
        h += '<div class="col-6 col-md-2"><label class="form-label small" for="otKg">kg weighed out</label><input type="number" min="0" step="0.01" inputmode="decimal" class="form-control form-control-sm" id="otKg"></div>' +
            '<div class="col-6 col-md-2"><label class="form-label small" for="otDay">Date</label><input type="date" class="form-control form-control-sm" id="otDay" value="' + esc(this.d.today) + '" max="' + esc(this.d.today) + '"></div>' +
            '<div class="col-12 col-md-3"><label class="form-label small" for="otNote">Note (optional)</label><input type="text" maxlength="300" class="form-control form-control-sm" id="otNote" placeholder="e.g. 6 bulk bags"></div>' +
            '</div><div class="ot-small mt-2">' + (f.mat === 'butter' ? 'Butter is taken out of the batch\'s stock now and weighed in at the oil plant as oil kernel.'
                : 'The oil plant gets a task to weigh it in.') + '</div>' +
            '<div class="d-flex gap-2 mt-2"><button type="button" class="btn btn-primary btn-sm" data-ot="sendSave">Save load</button><button type="button" class="btn btn-link btn-sm" data-ot="close">Cancel</button></div></div>';
        return h;
    };

    Panel.prototype.countForm = function () {
        var W = this.d.waiting || {};
        return '<div class="ot-box mb-3"><div class="fw-semibold mb-1">Count what is waiting now</div>' +
            '<div class="ot-small mb-2">Weigh or estimate what is at the kernel plant for the oil plant. From now on: this count + oil kernel on job cards − loads sent.</div>' +
            '<div class="row g-2 align-items-end"><div class="col-6 col-md-3"><label class="form-label small" for="otCntOk">Oil kernel kg</label><input type="number" min="0" step="1" inputmode="decimal" class="form-control form-control-sm" id="otCntOk" value="' + esc(Math.round((W.oil_kernel || {}).waiting_kg || 0)) + '"></div>' +
            '<div class="col-6 col-md-3"><label class="form-label small" for="otCntCd">Cracker dust kg</label><input type="number" min="0" step="1" inputmode="decimal" class="form-control form-control-sm" id="otCntCd" value="' + esc(Math.round((W.cracker_dust || {}).waiting_kg || 0)) + '"></div>' +
            '<div class="col-12 col-md-6 d-flex gap-2"><button type="button" class="btn btn-primary btn-sm" data-ot="countSave">Save count</button><button type="button" class="btn btn-link btn-sm" data-ot="close">Cancel</button></div></div></div>';
    };

    Panel.prototype.table = function () {
        var self = this, rows = this.d.rows || [];
        var open = rows.filter(function (r) { return !r.cancelled && !has(r.kg_in); });
        var list = this.filter === 'open' ? open : rows;
        var h = '<div class="d-flex flex-wrap align-items-center gap-2 mb-2"><div class="fw-semibold me-2">Loads</div><div class="ot-chips">' +
            '<button type="button" data-ot="filter" data-f="open" class="' + (this.filter === 'open' ? 'on' : '') + '">On the way ' + open.length + '</button>' +
            '<button type="button" data-ot="filter" data-f="all" class="' + (this.filter === 'all' ? 'on' : '') + '">All ' + rows.length + '</button></div></div>';
        if (!list.length) return h + '<p class="text-muted small mb-0">' + (this.filter === 'open' ? 'Nothing on the way to the oil plant.' : 'No loads yet.') + '</p>';
        h += '<div class="table-responsive"><table class="table table-sm align-middle ot-table"><thead><tr><th>Load</th><th>Sent</th><th>What</th><th class="text-end">kg out</th>' +
            '<th>Weighed in</th><th class="text-end">kg in</th><th class="text-end">Difference</th><th>Oil plant</th><th></th></tr></thead><tbody>';
        list.forEach(function (r) {
            var what = esc(MAT[r.material] || r.material) + (r.material === 'butter' ? '<small class="d-block text-muted">' + esc(r.batch || '') + ' · ' + esc(r.style || '') + '</small>' : '') +
                (r.note ? '<small class="d-block text-muted">' + esc(r.note) + '</small>' : '');
            var diff = has(r.kg_in) ? Number(r.kg_in) - Number(r.kg_out) : null;
            var act = '';
            if (r.cancelled) act = '<span class="ot-st ot-st-off">Undone</span>';
            else if (!has(r.kg_in)) {
                act = '<span class="ot-st ot-st-act">On the way</span>' +
                    (self.d.can_receive ? ' <button type="button" class="btn btn-primary btn-sm" data-ot="recv" data-id="' + esc(r.id) + '">Weigh in</button>' : '') +
                    (self.d.can_send ? ' <button type="button" class="btn btn-link btn-sm" data-ot="undo" data-id="' + esc(r.id) + '">Undo</button>' : '');
            } else act = '<span class="ot-st ot-st-ok">Received</span>';
            h += '<tr' + (r.cancelled ? ' class="text-muted"' : '') + '><td class="ot-mono">' + esc(r.no) + '</td><td>' + esc(day(r.sent_on)) + (r.sent_by ? '<small class="d-block text-muted">' + esc(r.sent_by) + '</small>' : '') + '</td>' +
                '<td>' + what + '</td><td class="text-end">' + esc(num(r.kg_out, 2)) + '</td>' +
                '<td>' + (has(r.received_on) ? esc(day(r.received_on)) + (r.received_by ? '<small class="d-block text-muted">' + esc(r.received_by) + '</small>' : '') : '') + '</td>' +
                '<td class="text-end">' + (has(r.kg_in) ? esc(num(r.kg_in, 2)) : '') + '</td>' +
                '<td class="text-end' + (diff !== null && Math.abs(diff) > Number(r.kg_out) * 0.02 ? ' ot-warn' : '') + '">' + (diff !== null ? (diff > 0 ? '+' : '') + esc(num(diff, 2)) : '') + '</td>' +
                '<td>' + (r.oil_batch ? esc(r.oil_batch) + (r.grade ? '<small class="d-block text-muted">' + esc(GRADE[r.grade] || r.grade) + '</small>' : '') : '') + '</td>' +
                '<td class="text-end text-nowrap">' + act + '</td></tr>';
            if (self.recv === r.id) {
                var oilType = r.material !== 'cracker_dust';
                h += '<tr class="ot-recv"><td colspan="9"><div class="row g-2 align-items-end">' +
                    '<div class="col-6 col-md-2"><label class="form-label small" for="otInKg">kg weighed in</label><input type="number" min="0" step="0.01" inputmode="decimal" class="form-control form-control-sm" id="otInKg"></div>' +
                    '<div class="col-6 col-md-2"><label class="form-label small" for="otInDay">Date</label><input type="date" class="form-control form-control-sm" id="otInDay" value="' + esc(self.d.today) + '" min="' + esc(r.sent_on) + '" max="' + esc(self.d.today) + '"></div>' +
                    (oilType ? '<div class="col-6 col-md-2"><label class="form-label small" for="otInGrade">Grade</label><select class="form-select form-select-sm" id="otInGrade"><option value="">Choose…</option><option value="crude">Crude</option><option value="food_grade">Food grade</option></select></div>' : '') +
                    '<div class="col-12 col-md-6 d-flex gap-2"><button type="button" class="btn btn-primary btn-sm" data-ot="recvSave" data-id="' + esc(r.id) + '">Save weigh-in</button><button type="button" class="btn btn-link btn-sm" data-ot="close">Cancel</button>' +
                    '<span class="ot-small align-self-center">Becomes an oil plant delivery (' + esc(r.no) + ') waiting for its lab test.</span></div></div></td></tr>';
            }
        });
        return h + '</tbody></table></div>';
    };

    Panel.prototype.draw = function () {
        if (!this.d) return;
        var h = this.tiles();
        if (this.form && this.form.kind === 'send') h += this.sendForm();
        if (this.form && this.form.kind === 'count') h += this.countForm();
        $(this.el).html(h + this.table());
    };

    Panel.prototype.act = function (a, $b) {
        var self = this;
        if (this.busy) return;
        if (a === 'send') { this.form = { kind: 'send', mat: 'oil_kernel' }; this.recv = null; return this.draw(); }
        if (a === 'count') { this.form = { kind: 'count' }; this.recv = null; return this.draw(); }
        if (a === 'close') { this.form = null; this.recv = null; return this.draw(); }
        if (a === 'filter') { this.filter = String($b.data('f')); return this.draw(); }
        if (a === 'recv') { this.recv = String($b.data('id')); this.form = null; this.draw(); $('#otInKg').trigger('focus'); return; }
        var job = null;
        if (a === 'sendSave') {
            var m = this.form.mat, b = m === 'butter' ? (this.d.butter || [])[Number($('#otButter').val())] : null;
            job = call('send_to_oil_plant', { p_material: m, p_kg: parseFloat($('#otKg').val()), p_sent_on: $('#otDay').val() || null,
                p_kernel_id: b ? b.kernel_id : null, p_style: b ? b.style : null, p_note: $('#otNote').val() || null })
                .then(function (r) { if (r && r.success) toast('Load ' + r.no + ' saved. The oil plant will weigh it in.'); return r; });
        } else if (a === 'countSave') {
            job = call('save_oil_waiting_count', { p_oil_kernel_kg: parseFloat($('#otCntOk').val()), p_cracker_dust_kg: parseFloat($('#otCntCd').val()) })
                .then(function (r) { if (r && r.success) toast('Count saved.'); return r; });
        } else if (a === 'recvSave') {
            job = call('receive_oil_transfer', { p_id: String($b.data('id')), p_kg_in: parseFloat($('#otInKg').val()),
                p_received_on: $('#otInDay').val() || null, p_grade: $('#otInGrade').length ? ($('#otInGrade').val() || null) : null })
                .then(function (r) { if (r && r.success) toast('Weighed in. It is now an oil plant delivery.'); return r; });
        } else if (a === 'undo') {
            if (!w.confirm('Undo this load? Use this only if it was never sent.')) return;
            job = call('cancel_oil_transfer', { p_id: String($b.data('id')) }).then(function (r) { if (r && r.success) toast('Load undone.'); return r; });
        }
        if (!job) return;
        this.busy = true; $b.prop('disabled', true);
        job.then(function (r) {
            self.busy = false;
            if (!r || r.success === false) { $b.prop('disabled', false); toast((r && r.error) || 'Could not save.', 'error'); return; }
            self.form = null; self.recv = null; return self.load();
        }).catch(function () { self.busy = false; $b.prop('disabled', false); toast('Could not save.', 'error'); });
    };

    w.OilTransfer = {
        panel: function (el, opts) {
            if (!el || typeof dataFunctions === 'undefined' || !dataFunctions.oilTransferCall) return null;
            var p = new Panel(el, opts);
            $(el).html('<p class="text-muted small mb-0">Loading…</p>');
            p.load();
            return p;
        }
    };
})(window);
