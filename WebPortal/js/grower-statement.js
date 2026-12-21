/**
 * Grower statement (step 3 of the costing work, 13 Dec 2026; migration 20261213160000).
 *
 * One window, opened from Batch stages, Kernel reports and the supplier page:
 *   GrowerStatement.open(kernelId, { onChange: fn })
 *
 * The batch report Mike emails to the grower (receiving date, batch, moisture, WNIS, TKR, SKR / USK, price per kg,
 * kg and amount per style, SAMAC levy, VAT, total), then the steps that follow it:
 *   approve (Mike, Pete, Joslyn, admins: grower_statement.approve) -> send (PDF + email / WhatsApp from the
 *   person's own mail or phone, then "Mark as sent", which asks for the invoice) -> invoice received (number,
 *   date, file; pay due = date + 30 days) -> paid.
 * The PDF is the browser's "Save as PDF" of the printed statement (only the statement prints).
 *
 * GrowerStatement.list(el, { supplierId }) draws the statements list (Kernel reports, supplier page).
 *
 * Security: every value from the database goes through esc(); links are only built for https file links,
 * mailto: and https://wa.me/ with encodeURIComponent'd parts.
 */
(function (w) {
    'use strict';

    var state = { id: null, data: null, opts: {}, vat: null, files: [], busy: false };
    var STATUS = {
        to_approve: ['To approve', 'gs-st-wait'], to_send: ['To send', 'gs-st-act'], awaiting_invoice: ['Waiting for invoice', 'gs-st-wait'],
        to_pay: ['To pay', 'gs-st-act'], paid: ['Paid', 'gs-st-ok']
    };

    function esc(v) { return (typeof _common !== 'undefined' && _common.escapeHtml) ? _common.escapeHtml(v == null ? '' : String(v)) : String(v == null ? '' : v); }
    function has(v) { return v !== null && v !== undefined && v !== ''; }
    function toast(m, t) { if (typeof _common !== 'undefined' && _common.showToastMessage) _common.showToastMessage(m, t || 'success'); }
    function money(v) { return has(v) ? 'R ' + Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—'; }
    function kg(v) { return has(v) ? Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' kg' : '—'; }
    function pct(v) { return has(v) ? Number(v).toFixed(2) + ' %' : '—'; }
    function day(v) {
        if (!v) return '';
        var d = new Date(String(v).length === 10 ? v + 'T00:00:00' : v);
        return isNaN(d.getTime()) ? String(v) : d.toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' });
    }
    function today() { var d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
    function https(u) { return typeof u === 'string' && /^https:\/\//i.test(u); }
    function waPhone(p) {
        var d = String(p || '').replace(/[^\d+]/g, '');
        if (/^\+/.test(d)) d = d.slice(1);
        else if (/^0\d{9}$/.test(d)) d = '27' + d.slice(1);
        return /^\d{10,15}$/.test(d) ? d : null;
    }
    function call(fn, params) { return dataFunctions.growerStatementCall(fn, params || {}); }

    // ------------------------------------------------------------------ the statement sheet
    function sheet(S) {
        var sup = S.supplier || {};
        var h = '<div class="gs-sheet">' +
            (S.draft ? '<div class="gs-draft-prices">DRAFT PRICES: NOT FOR THE GROWER</div>' : '') +
            '<div class="gs-head"><div><div class="gs-title">Batch statement</div><div class="gs-sub">Macadamia nut-in-shell delivered for cracking</div></div>' +
            '<div class="gs-batch">' + esc(S.batch || '') + '</div></div>' +
            '<div class="gs-grid">' +
            '<div><span>Grower</span><b>' + esc(sup.name || '') + '</b>' + (has(sup.number) ? '<small>Supplier no. ' + esc(sup.number) + '</small>' : '') +
            (sup.vat_number ? '<small>VAT no. ' + esc(sup.vat_number) + '</small>' : '') + '</div>' +
            '<div><span>Received</span><b>' + esc(day(S.received_date)) + '</b></div>' +
            '<div><span>Moisture at intake</span><b>' + esc(pct(S.moisture_pct)) + '</b></div>' +
            '<div><span>Wet nut-in-shell delivered</span><b>' + esc(kg(S.wnis_kg)) + '</b></div>' +
            '</div>' +
            '<table class="gs-table gs-rec"><tbody>' +
            '<tr><td>Total kernel recovery (TKR)</td><td class="gs-n">' + esc(pct(S.tkr_pct)) + '</td></tr>' +
            '<tr><td><b>Sound kernel recovery (SKR)</b></td><td class="gs-n"><b>' + esc(pct(S.skr_pct)) + '</b></td></tr>' +
            '<tr><td>Unsound kernel (USK)</td><td class="gs-n">' + esc(pct(S.usk_pct)) + '</td></tr>' +
            '<tr><td>Price per kg sound kernel' + (has(S.band_from_pct) ? ' <small>(SKR band from ' + esc(pct(S.band_from_pct)) + ')</small>' : '') + '</td><td class="gs-n">' +
            (S.currency === 'USD' && has(S.price_per_kg) ? 'US$ ' + esc(Number(S.price_per_kg).toFixed(2)) + ' × R ' + esc(Number(S.fx_rate).toFixed(2)) : esc(money(S.price_per_kg))) + '</td></tr>' +
            '</tbody></table>';
        var st = S.styles || [];
        h += '<table class="gs-table"><thead><tr><th>Sound kernel by style</th><th class="gs-n">Kg</th><th class="gs-n">Amount excl VAT</th></tr></thead><tbody>' +
            (st.length ? st.map(function (x) { return '<tr><td>Style ' + esc(x.style) + '</td><td class="gs-n">' + esc(kg(x.kg)) + '</td><td class="gs-n">' + esc(money(x.amount_zar)) + '</td></tr>'; }).join('')
                : '<tr><td colspan="3" class="gs-muted">No packed styles on the approved job card yet.</td></tr>') +
            '<tr class="gs-strong"><td>Total sound kernel</td><td class="gs-n">' + esc(kg(S.sound_kg)) + '</td><td class="gs-n">' + esc(money(S.amount_excl_vat_zar)) + '</td></tr>' +
            '</tbody></table>' +
            '<table class="gs-table gs-totals"><tbody>' +
            '<tr><td>Amount excl VAT</td><td class="gs-n">' + esc(money(S.amount_excl_vat_zar)) + '</td></tr>' +
            (S.deductions || []).map(function (d) {
                var how = d.basis === 'pct_of_amount' ? Number(d.rate) + ' %' : 'R ' + Number(d.rate) + ' per kg ' + (d.basis === 'per_kg_sound' ? 'sound kernel' : 'nut-in-shell');
                return '<tr><td>Less ' + esc(d.label) + ' <small>' + esc(how) + '</small></td><td class="gs-n">−' + esc(money(d.amount_zar)) + '</td></tr>';
            }).join('') +
            '<tr><td>Subtotal</td><td class="gs-n">' + esc(money(S.subtotal_zar)) + '</td></tr>' +
            '<tr><td>VAT' + (S.vat_registered ? ' ' + esc(Number(S.vat_rate)) + ' %' : ' <small>(not VAT registered)</small>') + '</td><td class="gs-n">' + esc(money(S.vat_zar)) + '</td></tr>' +
            '<tr class="gs-total"><td>Total</td><td class="gs-n">' + esc(money(S.total_zar)) + '</td></tr>' +
            '</tbody></table>' +
            '<div class="gs-foot">Please send your invoice for the total, quoting batch ' + esc(S.batch || '') + '. Payment is made ' + esc(state.data && state.data.pay_days || 30) + ' days from the invoice date.</div>' +
            '</div>';
        return h;
    }

    function message(S) {
        var sup = S.supplier || {};
        return 'Good day ' + (sup.contact || sup.name || '') + ',\n\n' +
            'The results for batch ' + (S.batch || '') + ' (delivered ' + day(S.received_date) + ') are ready:\n' +
            '- ' + kg(S.wnis_kg) + ' nut-in-shell, SKR ' + pct(S.skr_pct) + '\n' +
            '- ' + kg(S.sound_kg) + ' sound kernel at ' + money(S.price_per_kg) + ' per kg\n' +
            '- Total ' + money(S.total_zar) + (S.vat_registered ? ' incl VAT' : '') + '\n\n' +
            'The full statement is attached. Please send us your invoice for ' + money(S.total_zar) + ', quoting batch ' + (S.batch || '') + '.\n\nThank you.';
    }

    // ------------------------------------------------------------------ the action panel
    function stepper(D) {
        var steps = [['Approved', D.approved], ['Sent', !!D.sent_at], ['Invoice received', !!D.invoice_received_at], ['Paid', !!D.paid_on]];
        return '<ol class="gs-steps">' + steps.map(function (s) { return '<li class="' + (s[1] ? 'done' : '') + '">' + esc(s[0]) + '</li>'; }).join('') + '</ol>';
    }

    function actions(D) {
        var S = D.statement || {}, no = Number(D.stage && D.stage.stage_no), can = !!D.can_approve, h = stepper(D);
        if (!D.approved) {
            if (S.missing === 'job_card') return h + '<div class="alert alert-info small mb-0">The statement uses the approved job card. Approve the job card first.</div>';
            if (S.missing === 'no_scale') return h + '<div class="alert alert-warning small mb-0">No grower sliding scale covers this delivery date. Add it in Finance › Costs settings › Grower pay.</div>';
            if (S.missing) return h + '<div class="alert alert-warning small mb-0">The amount cannot be worked out yet (no sound kernel or no price).</div>';
            if (S.draft) return h + '<div class="alert alert-warning small mb-0">These figures use <b>DRAFT</b> grower prices or a DRAFT levy, so the statement cannot be approved or sent. Put in the real numbers and untick Draft in Finance › Costs settings › Grower pay.</div>';
            if (no < 6) return h + '<div class="alert alert-info small mb-0">Ready to approve once the lab clears the batch (now: ' + esc(D.stage.stage) + ').</div>';
            if (!can) return h + '<p class="small text-muted mb-0">Waiting for Mike, Pete or Joslyn to approve it.</p>';
            return h + '<div class="form-check mb-2"><input class="form-check-input" type="checkbox" id="gsVat"' + (S.vat_registered ? ' checked' : '') + '>' +
                '<label class="form-check-label small" for="gsVat">Grower is VAT registered (add ' + esc(Number(S.vat_rate || 15)) + ' % VAT)</label></div>' +
                '<p class="small text-muted">Check the figures on the left. Approving freezes them: later changes to the scale, levy or job card will not change this statement.</p>' +
                '<button type="button" class="btn btn-primary" data-gs="approve">Approve statement</button>';
        }
        h += '<p class="small text-muted mb-2">Approved ' + esc(day(D.approved_at)) + (D.approved_by_name ? ' by ' + esc(D.approved_by_name) : '') + '.</p>';
        if (!D.sent_at) {
            if (!can) return h + '<p class="small text-muted mb-0">Waiting to be sent to the grower.</p>';
            var sup = S.supplier || {}, msg = message(S), ph = waPhone(sup.phone);
            h += '<div class="gs-box"><div class="fw-semibold mb-1">Send to the grower</div>' +
                (no < 7 ? '<div class="alert alert-info small py-1 px-2">Send it once the batch is transferred to stock (now: ' + esc(D.stage.stage) + ').</div>' : '') +
                '<ol class="small ps-3 mb-2"><li>Save the statement as a PDF.</li><li>Email it, or WhatsApp the grower that the results are ready.</li><li>Tick how it went and press <b>Mark as sent</b>. That asks for their invoice.</li></ol>' +
                '<div class="d-flex flex-wrap gap-2 mb-2"><button type="button" class="btn btn-outline-secondary btn-sm" data-gs="pdf"><i class="fas fa-file-pdf me-1"></i>Save as PDF</button>' +
                (sup.email ? '<a class="btn btn-outline-secondary btn-sm" href="mailto:' + encodeURIComponent(sup.email) + '?subject=' + encodeURIComponent('Batch ' + (S.batch || '') + ' results') + '&body=' + encodeURIComponent(msg) + '"><i class="fas fa-envelope me-1"></i>Email</a>'
                    : '<span class="small text-muted align-self-center">No email on Contacts</span>') +
                (ph ? '<a class="btn btn-outline-secondary btn-sm" target="_blank" rel="noopener noreferrer" href="https://wa.me/' + ph + '?text=' + encodeURIComponent(msg) + '"><i class="fab fa-whatsapp me-1"></i>WhatsApp</a>'
                    : '<span class="small text-muted align-self-center">No cell number on Contacts</span>') +
                '<button type="button" class="btn btn-outline-secondary btn-sm" data-gs="copy"><i class="far fa-copy me-1"></i>Copy message</button></div>' +
                '<details class="small mb-2"><summary>Message</summary><pre class="gs-msg">' + esc(msg) + '</pre></details>' +
                '<div class="d-flex flex-wrap gap-3 small mb-2">' + [['email', 'Email'], ['whatsapp', 'WhatsApp'], ['other', 'Other']].map(function (c) {
                    return '<label class="form-check mb-0"><input class="form-check-input" type="checkbox" data-gsch="' + c[0] + '"> ' + c[1] + '</label>';
                }).join('') + '</div>' +
                '<div class="d-flex gap-2"><button type="button" class="btn btn-primary btn-sm" data-gs="sent"' + (no < 7 ? ' disabled' : '') + '>Mark as sent</button>' +
                '<button type="button" class="btn btn-link btn-sm" data-gs="reopen">Re-open (change it)</button></div></div>';
            return h;
        }
        h += '<p class="small text-muted mb-2">Sent ' + esc(day(D.sent_at)) + (D.sent_by_name ? ' by ' + esc(D.sent_by_name) : '') +
            (D.sent_channels && D.sent_channels.length ? ' (' + esc(D.sent_channels.join(', ')) + ')' : '') + '. <button type="button" class="btn btn-link btn-sm p-0 align-baseline" data-gs="pdf">Save as PDF again</button></p>';
        if (!D.invoice_received_at || !D.invoice_date) {
            if (!can) return h + '<p class="small text-muted mb-0">Waiting for the grower\'s invoice.</p>';
            return h + '<div class="gs-box"><div class="fw-semibold mb-2">Grower\'s invoice received</div><div class="row g-2">' +
                '<div class="col-6"><label class="form-label small mb-0" for="gsInvRef">Invoice number</label><input class="form-control form-control-sm" id="gsInvRef" maxlength="80"></div>' +
                '<div class="col-6"><label class="form-label small mb-0" for="gsInvDate">Invoice date</label><input type="date" class="form-control form-control-sm" id="gsInvDate" value="' + today() + '"></div>' +
                '<div class="col-12"><label class="form-label small mb-0" for="gsInvFile">The invoice (photo or PDF, optional)</label><input type="file" class="form-control form-control-sm" id="gsInvFile" accept="image/*,application/pdf"><div id="gsInvFiles" class="mt-1"></div></div>' +
                '<div class="col-12 small text-muted">Pay by: ' + esc(D.pay_days) + ' days from the invoice date.</div>' +
                '<div class="col-12"><button type="button" class="btn btn-primary btn-sm" data-gs="invoice">Save invoice</button></div></div></div>';
        }
        h += '<p class="small mb-1">Invoice <b>' + esc(D.invoice_ref || '') + '</b> dated ' + esc(day(D.invoice_date)) + '.</p>' +
            (D.invoice_documents || []).filter(function (f) { return https(f.file_link); }).map(function (f) {
                return '<div class="small"><a href="' + esc(f.file_link) + '" target="_blank" rel="noopener noreferrer"><i class="fas fa-paperclip me-1"></i>' + esc(f.name || 'invoice') + '</a></div>';
            }).join('');
        if (!D.paid_on) {
            var late = D.pay_due && D.pay_due < today();
            h += '<p class="small mb-2 mt-2">Pay by <b class="' + (late ? 'text-danger' : '') + '">' + esc(day(D.pay_due)) + '</b>' + (late ? ' (overdue)' : '') + '.</p>';
            if (can) h += '<div class="d-flex gap-2 align-items-end"><div><label class="form-label small mb-0" for="gsPaidOn">Paid on</label><input type="date" class="form-control form-control-sm" id="gsPaidOn" value="' + today() + '"></div>' +
                '<button type="button" class="btn btn-primary btn-sm" data-gs="paid">Mark paid</button></div>';
            return h;
        }
        return h + '<p class="small mt-2 mb-0 text-success"><i class="fas fa-check me-1"></i>Paid ' + esc(day(D.paid_on)) + '.</p>' +
            (can ? '<button type="button" class="btn btn-link btn-sm p-0" data-gs="unpaid">Undo paid</button>' : '');
    }

    // ------------------------------------------------------------------ window
    function ensureModal() {
        if (document.getElementById('gsModal')) return;
        var div = document.createElement('div');
        div.innerHTML = '<div class="modal fade" id="gsModal" tabindex="-1" aria-labelledby="gsModalTitle" aria-hidden="true"><div class="modal-dialog modal-xl modal-dialog-scrollable"><div class="modal-content">' +
            '<div class="modal-header"><h5 class="modal-title" id="gsModalTitle">Grower statement</h5><button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Close"></button></div>' +
            '<div class="modal-body" id="gsBody"></div></div></div></div>';
        document.body.appendChild(div.firstChild);
        bind();
    }

    function paint() {
        var D = state.data;
        if (!D) return;
        if (D.success === false) { $('#gsBody').html('<div class="alert alert-warning mb-0">' + esc(D.error || 'Could not load the statement.') + '</div>'); return; }
        var S = D.statement || {};
        $('#gsModalTitle').text('Grower statement · ' + (S.batch || '') + ' · ' + ((S.supplier || {}).name || ''));
        $('#gsBody').html('<div class="row g-3"><div class="col-lg-7">' + (D.approved ? '' : '<div class="gs-draft">Draft: worked out from today\'s figures</div>') + sheet(S) + '</div>' +
            '<div class="col-lg-5"><div class="gs-side">' + actions(D) + '</div></div></div>');
        renderFiles();
    }

    async function load() {
        state.data = await call('get_grower_statement', { p_kernel_id: state.id, p_vat: state.vat });
        paint();
    }

    function renderFiles() {
        var $el = $('#gsInvFiles');
        if (!$el.length) return;
        $el.html(state.files.map(function (f) { return '<div class="small"><i class="fas fa-paperclip me-1"></i>' + esc(f.name) + '</div>'; }).join(''));
    }

    function printSheet() {
        var host = document.getElementById('gsPrint');
        if (!host) { host = document.createElement('div'); host.id = 'gsPrint'; document.body.appendChild(host); }
        host.innerHTML = sheet(state.data.statement || {});
        document.body.classList.add('gs-printing');
        var done = function () { document.body.classList.remove('gs-printing'); w.removeEventListener('afterprint', done); };
        w.addEventListener('afterprint', done);
        w.print();
        w.setTimeout(done, 1500);
    }

    async function act(what) {
        if (state.busy) return;
        var D = state.data, r = null;
        state.busy = true;
        try {
            if (what === 'approve') r = await call('approve_grower_statement', { p_kernel_id: state.id, p_vat: $('#gsVat').is(':checked') });
            else if (what === 'reopen') r = await call('reopen_grower_statement', { p_kernel_id: state.id });
            else if (what === 'sent') {
                var ch = $('[data-gsch]:checked').map(function () { return this.getAttribute('data-gsch'); }).get();
                if (!ch.length) { toast('Tick how it was sent.', 'error'); return; }
                r = await call('send_grower_statement', { p_kernel_id: state.id, p_channels: ch });
            } else if (what === 'invoice') {
                r = await call('record_grower_invoice', { p_kernel_id: state.id, p_invoice_ref: $('#gsInvRef').val(), p_invoice_date: $('#gsInvDate').val() || null, p_documents: state.files });
            } else if (what === 'paid') r = await call('mark_grower_paid', { p_kernel_id: state.id, p_paid_on: $('#gsPaidOn').val() || null });
            else if (what === 'unpaid') r = await call('mark_grower_paid', { p_kernel_id: state.id, p_paid_on: null });
            if (!r || r.success === false) { toast((r && r.error) || 'Could not save.', 'error'); return; }
            toast({ approve: 'Statement approved.', reopen: 'Re-opened.', sent: 'Marked as sent. The invoice is now asked for.', invoice: 'Invoice saved. Pay by ' + day(r.pay_due) + '.',
                paid: 'Marked paid.', unpaid: 'Paid taken off.' }[what]);
            if (what === 'invoice') state.files = [];
            await load();
            if (state.opts.onChange) state.opts.onChange();
        } finally { state.busy = false; }
        return D;
    }

    function bind() {
        var $m = $('#gsModal');
        $m.on('click', '[data-gs]', function () {
            var a = this.getAttribute('data-gs');
            if (a === 'pdf') { printSheet(); return; }
            if (a === 'copy') {
                var txt = message(state.data.statement || {});
                if (navigator.clipboard) navigator.clipboard.writeText(txt).then(function () { toast('Message copied.'); }, function () { toast('Could not copy. Open "Message" and copy it.', 'error'); });
                return;
            }
            act(a);
        });
        $m.on('change', '#gsVat', function () { state.vat = this.checked; load(); });
        $m.on('change', '#gsInvFile', async function () {
            var f = this.files && this.files[0];
            if (!f) return;
            if (typeof DispatchFormShared === 'undefined' || !DispatchFormShared.fileAllowed(f)) { toast('Attach a photo or a PDF.', 'error'); return; }
            try {
                $('#gsInvFiles').html('<span class="small text-muted"><i class="fas fa-spinner fa-spin me-1"></i>Uploading&hellip;</span>');
                state.files.push(await DispatchFormShared.uploadOne(f, 'Macavation/GrowerInvoices/', 'ginv'));
            } catch (e) { toast(e.message || 'Upload failed.', 'error'); }
            this.value = '';
            renderFiles();
        });
    }

    // ------------------------------------------------------------------ list (Kernel reports, supplier page)
    async function list(el, opts) {
        opts = opts || {};
        if (!el) return;
        var $el = $(el), filter = opts.filter || 'open';
        $el.html('<div class="text-muted small py-2"><i class="fas fa-spinner fa-spin me-1"></i>Loading statements&hellip;</div>');
        var r = await call('list_grower_statements', { p_supplier_id: opts.supplierId || null, p_limit: 200 });
        if (!r || r.success === false) {
            if (opts.quietIfHidden) { $el.closest('.gs-card').remove(); return; }
            $el.html('<div class="text-muted small">' + esc((r && r.error) || 'Could not load the statements.') + '</div>'); return;
        }
        var rows = r.rows || [];
        function draw() {
            var shown = rows.filter(function (x) { return filter === 'all' || (filter === 'open' ? x.status !== 'paid' : x.status === filter); });
            var counts = {}; rows.forEach(function (x) { counts[x.status] = (counts[x.status] || 0) + 1; });
            var chips = [['open', 'Open'], ['to_approve', 'To approve'], ['to_send', 'To send'], ['awaiting_invoice', 'Waiting for invoice'], ['to_pay', 'To pay'], ['paid', 'Paid'], ['all', 'All']];
            var h = '<div class="gs-chips">' + chips.map(function (c) {
                var n = c[0] === 'all' ? rows.length : c[0] === 'open' ? rows.filter(function (x) { return x.status !== 'paid'; }).length : (counts[c[0]] || 0);
                return '<button type="button" class="' + (filter === c[0] ? 'on' : '') + '" data-gsf="' + c[0] + '">' + esc(c[1]) + ' <small>' + n + '</small></button>';
            }).join('') + '</div>';
            if (!shown.length) { $el.html(h + '<div class="text-muted small py-2">No statements here.</div>'); return; }
            h += '<div class="table-responsive"><table class="table table-sm mb-0 align-middle"><thead><tr><th>Batch</th>' + (opts.supplierId ? '' : '<th>Grower</th>') +
                '<th>Received</th><th class="text-end">SKR</th><th class="text-end">Total</th><th>Status</th><th>Pay by</th><th></th></tr></thead><tbody>' +
                shown.map(function (x) {
                    var s = STATUS[x.status] || [x.status, ''], late = x.status === 'to_pay' && x.pay_due && x.pay_due < r.today;
                    return '<tr><td class="text-nowrap">' + esc(x.batch) + '</td>' + (opts.supplierId ? '' : '<td>' + esc(x.supplier || '') + '</td>') +
                        '<td class="text-nowrap">' + esc(day(x.received_date)) + '</td><td class="text-end">' + esc(pct(x.skr_pct)) + '</td><td class="text-end">' + esc(has(x.total_zar) ? money(x.total_zar) : '') + '</td>' +
                        '<td><span class="gs-st ' + s[1] + '">' + esc(s[0]) + '</span></td><td class="text-nowrap' + (late ? ' text-danger' : '') + '">' + esc(x.paid_on ? 'Paid ' + day(x.paid_on) : day(x.pay_due)) + '</td>' +
                        '<td class="text-end"><button type="button" class="btn btn-outline-primary btn-sm" data-gsopen="' + esc(x.kernel_id) + '">Open</button></td></tr>';
                }).join('') + '</tbody></table></div>';
            $el.html(h);
        }
        $el.off('.gsl').on('click.gsl', '[data-gsf]', function () { filter = this.getAttribute('data-gsf'); draw(); })
            .on('click.gsl', '[data-gsopen]', function () { open(this.getAttribute('data-gsopen'), { onChange: function () { list(el, $.extend({}, opts, { filter: filter })); } }); });
        draw();
    }

    function open(kernelId, opts) {
        ensureModal();
        state.id = kernelId; state.opts = opts || {}; state.vat = null; state.files = []; state.data = null;
        $('#gsModalTitle').text('Grower statement');
        $('#gsBody').html('<div class="text-muted py-4"><i class="fas fa-spinner fa-spin me-2"></i>Working it out&hellip;</div>');
        bootstrap.Modal.getOrCreateInstance(document.getElementById('gsModal')).show();
        load();
    }

    w.GrowerStatement = { open: open, list: list, _sheet: sheet, _message: message };
}(window));
