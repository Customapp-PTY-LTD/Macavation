/**
 * Yearly customer price review (migration 20261215110000, Henry 15 Dec 2026).
 *
 *   PriceReview.panel(el)      Sales > Prices, above the standard prices.
 *
 * No open review: when the next yearly prompt is, a "Start the review" form (new prices start on a date
 * about a month ahead) and the prompt settings. Open review: one row per customer (prices set, letter sent,
 * accepted). A customer's window: new prices per style in rand or US$ (with the exchange rate used to store
 * them in rand), the drafted letter (Save as PDF, email, WhatsApp, copy), "Mark as sent", and the acceptance
 * (who signed, when, how, signed copy). Accepting writes the prices from the start date; undo until then.
 * Changes need kernel_prices.edit (Pete, Mike, admins), checked again in the database.
 *
 * Security: every value from the database goes through esc(); links are only mailto:, https://wa.me/ with
 * encodeURIComponent'd parts, and https file links.
 */
(function (w) {
    'use strict';

    var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    var HOW = { signed_letter: 'Signed letter', email: 'Email reply', whatsapp: 'WhatsApp reply', other: 'Other' };
    var STYLE = { BHO: 'Butter High Oil', BLO: 'Butter Low Oil', FINES: 'Fines', SP: 'SP' };

    function esc(v) { return (typeof _common !== 'undefined' && _common.escapeHtml) ? _common.escapeHtml(v == null ? '' : String(v)) : String(v == null ? '' : v); }
    function has(v) { return v !== null && v !== undefined && v !== ''; }
    function toast(m, t) { if (typeof _common !== 'undefined' && _common.showToastMessage) _common.showToastMessage(m, t || 'success'); }
    function n2(v) { return Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
    function cur(c) { return c === 'USD' ? 'US$' : 'R'; }
    function money(v, c) { return has(v) ? cur(c) + ' ' + n2(v) : '—'; }
    function styleName(s) { return STYLE[s] || ('Style ' + s); }
    function day(v) {
        if (!v) return '';
        var d = new Date(String(v).length === 10 ? v + 'T00:00:00' : v);
        return isNaN(d.getTime()) ? String(v) : d.toLocaleDateString('en-ZA', { day: 'numeric', month: 'long', year: 'numeric' });
    }
    function addDays(iso, n) { var d = new Date(iso + 'T00:00:00'); d.setDate(d.getDate() + n); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
    function https(u) { return typeof u === 'string' && /^https:\/\//i.test(u); }
    function waPhone(p) {
        var d = String(p || '').replace(/[^\d+]/g, '');
        if (/^\+/.test(d)) d = d.slice(1); else if (/^0\d{9}$/.test(d)) d = '27' + d.slice(1);
        return /^\d{10,15}$/.test(d) ? d : null;
    }
    function call(fn, params) { return dataFunctions.priceReviewCall(fn, params || {}); }
    function me() { try { var u = typeof Session !== 'undefined' && Session.get ? Session.get('user') : null; return u ? ((u.first_name || '') + ' ' + (u.last_name || '')).trim() : ''; } catch (e) { return ''; } }

    // Current price shown in the customer's currency (rand / exchange rate for US$ customers).
    function nowIn(L, s) {
        var r = (L.current || {})[s];
        if (!has(r)) return null;
        return L.currency === 'USD' ? (has(L.fx_rate) ? Number(r) / Number(L.fx_rate) : null) : Number(r);
    }
    function changes(L) {
        return Object.keys(L.prices || {}).filter(function (s) {
            var a = nowIn(L, s); return a === null || Math.abs(Number(L.prices[s]) - a) > 0.004;
        });
    }
    function lineStatus(L) {
        if (L.accepted_on) return ['Accepted', 'pr-st-ok'];
        if (L.sent_at) return ['Waiting for acceptance', 'pr-st-wait'];
        if (changes(L).length) return ['Letter to send', 'pr-st-act'];
        return ['Prices to set', 'pr-st-off'];
    }

    // ------------------------------------------------------------------ the letter
    function letter(R, L, from) {
        var c = L.currency, list = Object.keys(L.prices || {}).sort();
        var h = '<div class="pr-letter"><div class="pr-lh"><div class="pr-lh-name">Macavation</div><div class="pr-lh-date">' + esc(day(new Date().toISOString().slice(0, 10))) + '</div></div>' +
            '<p class="mb-1"><b>' + esc(L.company || L.name) + '</b></p>' + (L.contact ? '<p>Attention: ' + esc(L.contact) + '</p>' : '') +
            '<p class="pr-subject">Kernel prices from ' + esc(day(R.effective_from)) + '</p>' +
            '<p>Dear ' + esc(L.contact || 'Sir / Madam') + ',</p>' +
            '<p>We have reviewed our macadamia kernel prices for the coming year. From <b>' + esc(day(R.effective_from)) + '</b> the prices below apply to your orders. ' +
            'Prices are per kg, excluding VAT, in ' + (c === 'USD' ? 'US dollars' : 'rand') + '. Styles not listed stay as they are.</p>' +
            '<table class="pr-ltable"><thead><tr><th>Style</th><th class="pr-n">Current price</th><th class="pr-n">New price</th></tr></thead><tbody>' +
            list.map(function (s) { var a = nowIn(L, s); return '<tr><td>' + esc(styleName(s)) + '</td><td class="pr-n">' + (a === null ? '—' : esc(money(a, c))) + '</td><td class="pr-n"><b>' + esc(money(L.prices[s], c)) + '</b></td></tr>'; }).join('') +
            '</tbody></table>' +
            '<p>Please confirm that you accept these prices by signing below and returning this letter, or by replying to this message, before ' + esc(day(R.effective_from)) + '.</p>' +
            '<p>Kind regards,<br>' + esc(from || 'Macavation') + '<br>Macavation</p>' +
            '<div class="pr-sign"><div><span>Accepted for ' + esc(L.company || L.name) + '</span></div><div><span>Name</span></div><div><span>Signature</span></div><div><span>Date</span></div></div></div>';
        return h;
    }
    function message(R, L, from) {
        var c = L.currency;
        return 'Good day ' + (L.contact || '') + ',\n\nFrom ' + day(R.effective_from) + ' our kernel prices for ' + (L.company || L.name) + ' change as follows (per kg, excl. VAT):\n' +
            Object.keys(L.prices || {}).sort().map(function (s) { var a = nowIn(L, s); return '- ' + styleName(s) + ': ' + (a === null ? '' : money(a, c) + ' → ') + money(L.prices[s], c); }).join('\n') +
            '\n\nThe letter is attached. Please sign and return it, or reply to accept, before ' + day(R.effective_from) + '.\n\nKind regards,\n' + (from || 'Macavation');
    }

    // ------------------------------------------------------------------ panel
    function Panel(el) {
        this.el = el; this.d = null; this.open = null; this.files = []; this.busy = false;
        var self = this;
        $(el).off('.pr').on('click.pr', '[data-pr]', function (e) { e.preventDefault(); self.act($(this).data('pr'), $(this)); });
        $(document).off('.prm').on('click.prm', '#prModal [data-pr]', function (e) { e.preventDefault(); self.act($(this).data('pr'), $(this)); })
            .on('input.prm change.prm', '#prModal [data-prprice], #prModal #prCur, #prModal #prFx', function () { self.preview(); })
            .on('change.prm', '#prModal #prFile', function () { self.upload(this); })
            .on('hidden.bs.modal.prm', '#prModal', function () { self.open = null; self.files = []; });
    }

    Panel.prototype.load = function () {
        var self = this;
        return call('get_price_review', {}).then(function (r) {
            if (!r || r.success === false) {
                if (r && r.denied) { $(self.el).closest('.pr-card').remove(); return; }
                $(self.el).html('<p class="text-muted small mb-0">' + esc((r && r.error) || 'Could not load the price review.') + '</p>'); return;
            }
            self.d = r; self.draw();
            if (self.open) self.drawModal();
        }).catch(function () { $(self.el).html('<p class="text-muted small mb-0">Could not load the price review.</p>'); });
    };

    Panel.prototype.draw = function () {
        var d = this.d, R = d.review, S = d.settings, ed = d.can_edit, h = '';
        if (!R) {
            var y = Number(String(d.today).slice(0, 4)), next = new Date(y, S.month - 1, S.day);
            if (next < new Date(d.today + 'T00:00:00')) next = new Date(y + 1, S.month - 1, S.day);
            h += '<p class="mb-2">' + (S.on ? 'Next reminder to Pete and Mike: <b>' + esc(next.toLocaleDateString('en-ZA', { day: 'numeric', month: 'long', year: 'numeric' })) + '</b>, with ' + esc(S.notice_days) + ' days\' notice to customers.'
                : 'The yearly reminder is switched off.') + '</p>';
            if (ed) {
                h += '<div class="pr-box mb-3"><div class="fw-semibold mb-2">Start a price review</div><div class="row g-2 align-items-end">' +
                    '<div class="col-6 col-md-3"><label class="form-label small" for="prEff">New prices start on</label><input type="date" class="form-control form-control-sm" id="prEff" min="' + esc(addDays(d.today, 1)) + '" value="' + esc(addDays(d.today, S.notice_days)) + '"></div>' +
                    '<div class="col-6 col-md-4"><label class="form-label small" for="prTitle">Name (optional)</label><input type="text" maxlength="80" class="form-control form-control-sm" id="prTitle" placeholder="e.g. 2027 prices"></div>' +
                    '<div class="col-12 col-md-5"><button type="button" class="btn btn-primary btn-sm" data-pr="start">Start the review</button></div></div>' +
                    '<div class="pr-small mt-2">Every customer with their own prices or a kernel order in the last 12 months is added, with today\'s prices filled in.</div></div>' +
                    '<details class="mb-2"><summary class="small">Reminder settings</summary><div class="row g-2 align-items-end mt-1">' +
                    '<div class="col-12"><div class="form-check form-switch"><input class="form-check-input" type="checkbox" role="switch" id="prSOn"' + (S.on ? ' checked' : '') + '><label class="form-check-label" for="prSOn">Remind Pete and Mike every year</label></div></div>' +
                    '<div class="col-6 col-md-3"><label class="form-label small" for="prSM">Month</label><select class="form-select form-select-sm" id="prSM">' + MONTHS.map(function (m, i) { return '<option value="' + (i + 1) + '"' + (S.month === i + 1 ? ' selected' : '') + '>' + m + '</option>'; }).join('') + '</select></div>' +
                    '<div class="col-6 col-md-2"><label class="form-label small" for="prSD">Day</label><input type="number" min="1" max="28" class="form-control form-control-sm" id="prSD" value="' + esc(S.day) + '"></div>' +
                    '<div class="col-6 col-md-3"><label class="form-label small" for="prSN">Days\' notice</label><input type="number" min="7" max="120" class="form-control form-control-sm" id="prSN" value="' + esc(S.notice_days) + '"></div>' +
                    '<div class="col-6 col-md-4"><button type="button" class="btn btn-outline-secondary btn-sm" data-pr="settings">Save settings</button></div></div></details>';
            }
            if ((d.past || []).length) {
                h += '<div class="small text-muted">Earlier reviews: ' + d.past.map(function (p) { return esc(p.title) + ' (' + esc(p.accepted) + ' of ' + esc(p.customers) + ' accepted)'; }).join(' · ') + '</div>';
            }
            $(this.el).html(h); return;
        }
        var L = R.lines || [], cnt = { set: 0, sent: 0, acc: 0 };
        L.forEach(function (x) { if (changes(x).length) cnt.set++; if (x.sent_at) cnt.sent++; if (x.accepted_on) cnt.acc++; });
        var left = Math.round((new Date(R.effective_from + 'T00:00:00') - new Date(d.today + 'T00:00:00')) / 86400000);
        h += '<div class="d-flex flex-wrap align-items-center gap-2 mb-2"><div class="fw-semibold">' + esc(R.title) + '</div>' +
            '<span class="pr-small">starts ' + esc(day(R.effective_from)) + (left > 0 ? ' · ' + left + ' days to go' : ' · started') + '</span></div>' +
            '<div class="pr-steps mb-3"><div><b>' + L.length + '</b><span>customers</span></div><div><b>' + cnt.set + '</b><span>new prices set</span></div>' +
            '<div><b>' + cnt.sent + '</b><span>letters sent</span></div><div><b>' + cnt.acc + '</b><span>accepted</span></div></div>' +
            '<div class="table-responsive"><table class="table table-sm align-middle pr-table"><thead><tr><th>Customer</th><th>Currency</th><th>Price changes</th><th>Letter</th><th>Accepted</th><th></th></tr></thead><tbody>';
        L.forEach(function (x) {
            var ch = changes(x), st = lineStatus(x);
            h += '<tr><td>' + esc(x.name) + (x.contact ? '<small class="d-block text-muted">' + esc(x.contact) + '</small>' : '') + '</td><td>' + esc(cur(x.currency)) + '</td>' +
                '<td>' + (ch.length ? ch.slice(0, 3).map(function (s) { var a = nowIn(x, s); return esc(styleName(s)) + ' ' + (a !== null && a > 0 ? '<span class="pr-pct">' + ((Number(x.prices[s]) / a - 1) * 100 > 0 ? '+' : '') + esc(((Number(x.prices[s]) / a - 1) * 100).toFixed(1)) + '%</span>' : esc(money(x.prices[s], x.currency))); }).join(', ') + (ch.length > 3 ? ' +' + (ch.length - 3) : '') : '<span class="text-muted">no change yet</span>') + '</td>' +
                '<td>' + (x.sent_at ? esc(day(x.sent_at)) : '') + '</td><td>' + (x.accepted_on ? esc(day(x.accepted_on)) + '<small class="d-block text-muted">' + esc(x.accepted_by || '') + '</small>' : '') + '</td>' +
                '<td class="text-end text-nowrap"><span class="pr-st ' + st[1] + '">' + st[0] + '</span> <button type="button" class="btn btn-outline-primary btn-sm" data-pr="open" data-id="' + esc(x.id) + '">Open</button></td></tr>';
        });
        h += '</tbody></table></div>';
        if (ed) {
            var inList = {}; L.forEach(function (x) { inList[x.customer_id] = 1; });
            h += '<div class="d-flex flex-wrap gap-2 align-items-end"><div><label class="form-label small" for="prAdd">Add a customer</label><select class="form-select form-select-sm" id="prAdd"><option value="">Choose…</option>' +
                (d.customers || []).filter(function (c) { return !inList[c.id]; }).map(function (c) { return '<option value="' + esc(c.id) + '">' + esc(c.name) + '</option>'; }).join('') + '</select></div>' +
                '<button type="button" class="btn btn-outline-secondary btn-sm" data-pr="add">Add</button><span class="flex-grow-1"></span>' +
                '<button type="button" class="btn btn-link btn-sm" data-pr="close">Close this review</button></div>';
        }
        $(this.el).html(h);
    };

    Panel.prototype.line = function () {
        var id = this.open, R = this.d.review;
        return R ? (R.lines || []).filter(function (x) { return x.id === id; })[0] : null;
    };

    Panel.prototype.drawModal = function () {
        var L = this.line(), R = this.d.review, ed = this.d.can_edit;
        if (!L) return;
        if (!document.getElementById('prModal')) {
            $('body').append('<div class="modal fade" id="prModal" tabindex="-1" aria-labelledby="prModalTitle" aria-hidden="true"><div class="modal-dialog modal-xl modal-dialog-scrollable"><div class="modal-content">' +
                '<div class="modal-header"><h5 class="modal-title" id="prModalTitle"></h5><button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Close"></button></div>' +
                '<div class="modal-body" id="prModalBody"></div></div></div></div><div id="prPrint"></div>');
        }
        $('#prModalTitle').text('Price review · ' + (L.name || ''));
        var locked = !!L.accepted_on || !ed, styles = this.d.styles || [];
        var h = '<div class="row g-3"><div class="col-lg-7">' +
            '<div class="row g-2 mb-2"><div class="col-6 col-md-4"><label class="form-label small" for="prCur">Currency</label><select class="form-select form-select-sm" id="prCur"' + (locked ? ' disabled' : '') + '>' +
            '<option value="ZAR"' + (L.currency === 'ZAR' ? ' selected' : '') + '>Rand (R)</option><option value="USD"' + (L.currency === 'USD' ? ' selected' : '') + '>US dollar (US$)</option></select></div>' +
            '<div class="col-6 col-md-4 pr-fx' + (L.currency === 'USD' ? '' : ' d-none') + '"><label class="form-label small" for="prFx">Rand per US$</label><input type="number" min="0" step="0.0001" class="form-control form-control-sm" id="prFx" value="' + esc(has(L.fx_rate) ? L.fx_rate : '') + '"' + (locked ? ' disabled' : '') + '></div></div>' +
            '<table class="table table-sm align-middle pr-table"><thead><tr><th>Style</th><th class="text-end">Now</th><th class="text-end">New price per kg</th><th class="text-end">Change</th></tr></thead><tbody>';
        styles.forEach(function (s) {
            var a = nowIn(L, s), v = (L.prices || {})[s];
            h += '<tr><td>' + esc(styleName(s)) + '</td><td class="text-end">' + (a === null ? '<span class="text-muted">—</span>' : esc(money(a, L.currency))) + '</td>' +
                '<td class="text-end"><input type="number" min="0" step="0.01" class="form-control form-control-sm pr-price" data-prprice="' + esc(s) + '" aria-label="' + esc('New price ' + styleName(s)) + '" value="' + esc(has(v) ? v : '') + '"' + (locked ? ' disabled' : '') + '></td>' +
                '<td class="text-end pr-pct" data-prpct="' + esc(s) + '"></td></tr>';
        });
        h += '</tbody></table><div class="pr-small mb-2">Blank = not in the letter (that style keeps its price). ' + (L.currency === 'USD' ? 'Stored in rand at the rate above, so orders and margins stay in rand.' : '') + '</div>' +
            '<label class="form-label small" for="prNote">Note (not in the letter)</label><input type="text" maxlength="300" class="form-control form-control-sm mb-2" id="prNote" value="' + esc(L.note || '') + '"' + (locked ? ' disabled' : '') + '>' +
            (!locked ? '<button type="button" class="btn btn-primary btn-sm" data-pr="save">Save prices</button>' : '') +
            (ed && !L.sent_at && !L.accepted_on ? ' <button type="button" class="btn btn-link btn-sm text-danger" data-pr="remove">Leave this customer out</button>' : '') +
            '<div class="mt-3"><div class="pr-small mb-1">The letter</div><div id="prLetter"></div></div></div>' +
            '<div class="col-lg-5"><div class="pr-side">' + this.side(L, R, ed) + '</div></div></div>';
        $('#prModalBody').html(h);
        this.preview();
        var m = bootstrap.Modal.getOrCreateInstance(document.getElementById('prModal'));
        if (!$('#prModal').hasClass('show')) m.show();
    };

    Panel.prototype.side = function (L, R, ed) {
        var from = me(), msg = message(R, L, from), ph = waPhone(L.phone), h = '';
        h += '<ol class="pr-steps2"><li class="' + (changes(L).length ? 'done' : '') + '">Prices set</li><li class="' + (L.sent_at ? 'done' : '') + '">Letter sent</li><li class="' + (L.accepted_on ? 'done' : '') + '">Accepted</li></ol>';
        if (!L.sent_at) {
            h += '<div class="pr-box mb-2"><div class="fw-semibold mb-1">Send the letter</div><div class="pr-small mb-2">Save the prices first, then send the PDF from your own email or WhatsApp.</div>' +
                '<div class="d-flex flex-wrap gap-2 mb-2"><button type="button" class="btn btn-outline-secondary btn-sm" data-pr="pdf"><i class="fas fa-file-pdf me-1"></i>Save as PDF</button>' +
                (L.email ? '<a class="btn btn-outline-secondary btn-sm" href="mailto:' + encodeURIComponent(L.email) + '?subject=' + encodeURIComponent('Kernel prices from ' + day(R.effective_from)) + '&body=' + encodeURIComponent(msg) + '"><i class="fas fa-envelope me-1"></i>Email</a>' : '') +
                (ph ? '<a class="btn btn-outline-secondary btn-sm" target="_blank" rel="noopener noreferrer" href="https://wa.me/' + ph + '?text=' + encodeURIComponent(msg) + '"><i class="fab fa-whatsapp me-1"></i>WhatsApp</a>' : '') +
                '<button type="button" class="btn btn-outline-secondary btn-sm" data-pr="copy"><i class="far fa-copy me-1"></i>Copy message</button></div>' +
                (!L.email && !ph ? '<div class="pr-small mb-2">No email or mobile on this customer: add them on the customer\'s page.</div>' : '') +
                (ed ? '<div class="d-flex flex-wrap gap-3 mb-2">' + [['email', 'Email'], ['whatsapp', 'WhatsApp'], ['post', 'By hand / post']].map(function (c) {
                    return '<div class="form-check"><input class="form-check-input" type="checkbox" id="prCh_' + c[0] + '" data-prch="' + c[0] + '"><label class="form-check-label" for="prCh_' + c[0] + '">' + c[1] + '</label></div>';
                }).join('') + '</div><button type="button" class="btn btn-primary btn-sm" data-pr="sent">Mark as sent</button>' : '') + '</div>';
            return h;
        }
        h += '<p class="small mb-2">Sent ' + esc(day(L.sent_at)) + (L.sent_by ? ' by ' + esc(L.sent_by) : '') + (L.sent_channels && L.sent_channels.length ? ' (' + esc(L.sent_channels.join(', ')) + ')' : '') +
            '. <button type="button" class="btn btn-link btn-sm p-0 align-baseline" data-pr="pdf">Save as PDF again</button></p>';
        if (!L.accepted_on) {
            if (!ed) return h + '<p class="small text-muted">Waiting for the customer to accept.</p>';
            h += '<div class="pr-box"><div class="fw-semibold mb-2">The customer accepted</div><div class="row g-2">' +
                '<div class="col-6"><label class="form-label small" for="prAccBy">Who accepted</label><input type="text" maxlength="120" class="form-control form-control-sm" id="prAccBy" value="' + esc(L.contact || '') + '"></div>' +
                '<div class="col-6"><label class="form-label small" for="prAccOn">Date</label><input type="date" class="form-control form-control-sm" id="prAccOn" value="' + esc(this.d.today) + '" max="' + esc(this.d.today) + '"></div>' +
                '<div class="col-12"><label class="form-label small" for="prAccHow">How</label><select class="form-select form-select-sm" id="prAccHow">' + Object.keys(HOW).map(function (k) { return '<option value="' + k + '">' + HOW[k] + '</option>'; }).join('') + '</select></div>' +
                '<div class="col-12"><label class="form-label small" for="prFile">Signed copy or their reply (PDF / photo)</label><input type="file" class="form-control form-control-sm" id="prFile" accept="application/pdf,image/*">' +
                '<div class="pr-small mt-1" id="prFiles">' + this.files.map(function (f) { return esc(f.file_name || 'file'); }).join(', ') + '</div></div>' +
                '<div class="col-12"><button type="button" class="btn btn-primary btn-sm" data-pr="accept">Save: prices start ' + esc(day(R.effective_from)) + '</button></div></div></div>';
            return h;
        }
        h += '<p class="small mb-1"><b>Accepted ' + esc(day(L.accepted_on)) + '</b> by ' + esc(L.accepted_by || '') + ' (' + esc(HOW[L.acceptance_how] || L.acceptance_how || '') + ')' + (L.recorded_by ? ', recorded by ' + esc(L.recorded_by) : '') + '.</p>' +
            ((L.acceptance_docs || []).filter(function (f) { return https(f.file_link); }).map(function (f) { return '<a class="small d-block" target="_blank" rel="noopener noreferrer" href="' + esc(f.file_link) + '"><i class="fas fa-paperclip me-1"></i>' + esc(f.file_name || 'Signed copy') + '</a>'; }).join('')) +
            '<p class="small text-muted mt-2 mb-1">The new prices are on the customer\'s own prices from ' + esc(day(R.effective_from)) + '.</p>' +
            (ed && R.effective_from > this.d.today ? '<button type="button" class="btn btn-link btn-sm p-0" data-pr="undo">Undo the acceptance</button>' : '');
        return h;
    };

    Panel.prototype.collect = function () {
        var p = {};
        $('#prModal [data-prprice]').each(function () { var v = String($(this).val() || '').trim(); if (v !== '') p[$(this).data('prprice')] = Number(v); });
        return { currency: $('#prCur').val(), fx: $('#prFx').val() ? Number($('#prFx').val()) : null, prices: p };
    };

    Panel.prototype.preview = function () {
        var L = this.line(), R = this.d && this.d.review;
        if (!L || !R) return;
        var c = this.collect(), tmp = $.extend({}, L, { currency: c.currency || L.currency, fx_rate: c.fx !== null ? c.fx : L.fx_rate, prices: L.accepted_on ? L.prices : c.prices });
        $('.pr-fx').toggleClass('d-none', tmp.currency !== 'USD');
        (this.d.styles || []).forEach(function (s) {
            var a = nowIn(tmp, s), v = tmp.prices[s], $c = $('#prModal [data-prpct="' + s.replace(/"/g, '') + '"]');
            $c.text(a && has(v) ? ((Number(v) / a - 1) * 100 > 0 ? '+' : '') + ((Number(v) / a - 1) * 100).toFixed(1) + ' %' : '');
        });
        $('#prLetter').html(letter(R, tmp, me()));
        this.tmp = tmp;
    };

    Panel.prototype.upload = function (input) {
        var self = this, f = input.files && input.files[0];
        if (!f) return;
        if (typeof DispatchFormShared === 'undefined' || !DispatchFormShared.uploadOne) { toast('File upload is not available here.', 'error'); return; }
        $('#prFiles').text('Uploading…');
        Promise.resolve(DispatchFormShared.uploadOne(f, 'Macavation/PriceAcceptances/', 'pacc')).then(function (doc) {
            if (doc && https(doc.file_link)) { self.files.push({ file_name: doc.file_name || f.name, file_link: doc.file_link }); }
            else toast('The file could not be uploaded.', 'error');
            $('#prFiles').text(self.files.map(function (x) { return x.file_name; }).join(', '));
        }).catch(function () { toast('The file could not be uploaded.', 'error'); $('#prFiles').text(''); });
    };

    Panel.prototype.act = function (a, $b) {
        var self = this, d = this.d, L = this.line(), job = null;
        if (this.busy) return;
        if (a === 'open') { this.open = String($b.data('id')); this.files = []; return this.drawModal(); }
        if (a === 'pdf') {
            this.preview();
            $('#prPrint').html(letter(d.review, this.tmp || L, me()));
            $('body').addClass('pr-printing');
            setTimeout(function () { w.print(); $('body').removeClass('pr-printing'); }, 50);
            return;
        }
        if (a === 'copy') {
            var msg = message(d.review, this.tmp || L, me());
            if (navigator.clipboard) navigator.clipboard.writeText(msg).then(function () { toast('Message copied.'); }, function () { toast('Could not copy.', 'error'); });
            return;
        }
        if (a === 'start') job = call('start_price_review', { p_effective_from: $('#prEff').val() || null, p_title: $('#prTitle').val() || null });
        else if (a === 'settings') job = call('save_price_review_settings', { p_settings: { on: $('#prSOn').is(':checked'), month: Number($('#prSM').val()), day: Number($('#prSD').val()), notice_days: Number($('#prSN').val()) } });
        else if (a === 'add') { if (!$('#prAdd').val()) return; job = call('add_price_review_customer', { p_review_id: d.review.id, p_customer_id: $('#prAdd').val() }); }
        else if (a === 'close') { if (!w.confirm('Close this review? Customers who have not accepted keep their current prices.')) return; job = call('close_price_review', { p_review_id: d.review.id }); }
        else if (a === 'save') { var c = this.collect(); job = call('save_price_review_line', { p_line_id: L.id, p_currency: c.currency, p_fx_rate: c.fx, p_prices: c.prices, p_note: $('#prNote').val() || null }); }
        else if (a === 'remove') job = call('remove_price_review_customer', { p_line_id: L.id }).then(function (r) { if (r && r.success) { self.open = null; bootstrap.Modal.getOrCreateInstance(document.getElementById('prModal')).hide(); } return r; });
        else if (a === 'sent') {
            var ch = $('#prModal [data-prch]:checked').map(function () { return $(this).data('prch'); }).get();
            if (!ch.length) { toast('Tick how it was sent.', 'error'); return; }
            job = call('mark_price_letter_sent', { p_line_id: L.id, p_channels: ch });
        } else if (a === 'accept') job = call('record_price_acceptance', { p_line_id: L.id, p_accepted_on: $('#prAccOn').val() || null, p_accepted_by: $('#prAccBy').val() || null, p_how: $('#prAccHow').val(), p_documents: this.files });
        else if (a === 'undo') { if (!w.confirm('Undo the acceptance? The new prices are taken off again.')) return; job = call('undo_price_acceptance', { p_line_id: L.id }); }
        if (!job) return;
        this.busy = true; $b.prop('disabled', true);
        job.then(function (r) {
            self.busy = false; $b.prop('disabled', false);
            if (!r || r.success === false) { toast((r && r.error) || 'Could not save.', 'error'); return; }
            toast({ start: 'Review started: ' + (r.customers || 0) + ' customers added.', save: 'Prices saved.', sent: 'Marked as sent.', accept: 'Accepted. The new prices start on the date in the letter.' }[a] || 'Saved.');
            if (a === 'accept') self.files = [];
            return self.load();
        }).catch(function () { self.busy = false; $b.prop('disabled', false); toast('Could not save.', 'error'); });
    };

    w.PriceReview = {
        panel: function (el) {
            if (!el || typeof dataFunctions === 'undefined' || !dataFunctions.priceReviewCall) return null;
            var p = new Panel(el);
            $(el).html('<p class="text-muted small mb-0">Loading…</p>');
            p.load();
            return p;
        },
        _letter: letter
    };
})(window);
