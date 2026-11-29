/**
 * Find a batch > Trace a code (Mike's MacView "Traceability", round 4 item C1, 28 Nov 2026;
 * migration 20261128210000_trace_any_code.sql).
 *
 * One box: type any code (batch number, delivery note, consignment, silo run id, shell lot, dispatch
 * order id, dispatch / sales invoice, PO) and see the chain for the batch(es) it belongs to:
 *   supplier delivery -> silos -> cracking -> packing (job card) -> shell -> dispatch / customer -> invoice
 * plus a "Download trace pack" PDF (pdfmake, loaded on demand through ReportFiguresPdf.ensureLib()).
 *
 * The RPC (trace_any_code) returns no rand values, so nothing here needs MacPriceAccess.
 * Read-only screen: no actions to gate. Every database string goes through _common.escapeHtml
 * (screen) or is a plain pdfmake text node (PDF), never innerHTML.
 */
var _traceAnyCode = function () {
    var state = { code: '', result: null, busy: false, bound: false, error: '' };

    function esc(v) { return _common.escapeHtml(v == null ? '' : String(v)); }
    function has(v) { return v != null && String(v).trim() !== '' && String(v) !== 'null'; }
    function num(v) { var n = Number(v); return v != null && String(v).trim() !== '' && isFinite(n) ? n : null; }
    function kg(v) { var n = num(v); return n == null ? '' : _common.formatKg(n, 2) + ' kg'; }
    function day(iso) {
        if (!has(iso)) return '';
        var s = String(iso);
        var d = new Date(s.length === 10 ? s + 'T00:00:00' : s);
        return isNaN(d.getTime()) ? s : d.toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' });
    }
    function when(iso) {
        if (!has(iso)) return '';
        var d = new Date(iso);
        return isNaN(d.getTime()) ? '' : d.toLocaleString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    }
    function batchNo(b) {
        return (typeof macBatchNo !== 'undefined' && macBatchNo.format) ? macBatchNo.format(b) : String(b || '');
    }
    function panel() { return document.getElementById('bjTracePanel'); }
    function arr(v) { return Array.isArray(v) ? v : []; }

    /** Job card style rows come as [{style, cartons, weight_kg}]; anything else is ignored. */
    function styleRows(v) {
        return arr(v).filter(function (r) { return r && typeof r === 'object'; }).map(function (r) {
            return { style: r.style, cartons: r.cartons, kg: r.weight_kg != null ? r.weight_kg : r.kg };
        });
    }

    // ---------------------------------------------------------------- chain model (shared by screen + PDF)

    /** One chain -> ordered sections: { kind, title, rows:[[label,value]], lines:[text], empty:text }. */
    function sectionsFor(c) {
        var out = [];
        var d = c.delivery || {};
        out.push({
            kind: 'rcv', title: 'Supplier delivery',
            rows: [['Received', day(c.received_date)], ['Supplier', c.grower_name], ['Nut in shell', kg(c.nis_kg)],
                ['Delivery note', d.delivery_note_ref], ['Consignment', d.consignment_ref], ['Transporter', d.transporter],
                ['Bags', has(d.bags) ? String(d.bags) : ''], ['Moisture at receiving', has(d.moisture_pct) ? d.moisture_pct + '%' : '']]
        });

        var silo = [];
        arr(c.silo_bags).forEach(function (s) {
            silo.push('Silo ' + s.silo_number + ': ' + s.bags + ' bag' + (Number(s.bags) === 1 ? '' : 's') + ', ' + kg(s.kg) + ' (' + String(s.status || '').replace(/_/g, ' ') + ')');
        });
        arr(c.silo_runs).forEach(function (r) {
            silo.push('Silo ' + r.silo_number + ' run ' + String(r.run_id || '').slice(0, 8) + ': opened ' + when(r.opened_at) +
                (r.closed_at ? ', closed ' + when(r.closed_at) : ', still open') + (num(r.volume_kg) != null ? ', ' + kg(r.volume_kg) : ''));
        });
        out.push({ kind: 'sto', title: 'Storage and silos', lines: silo, empty: 'No silo record for this batch.' });

        var crack = arr(c.cracking);
        var crackLines = [];
        if (crack.length) {
            var tot = crack.reduce(function (a, r) { return a + (num(r.kg) || 0); }, 0);
            crackLines.push(crack.length + ' cracking day' + (crack.length === 1 ? '' : 's') + ': ' + day(crack[0].date) +
                (crack.length > 1 ? ' to ' + day(crack[crack.length - 1].date) : '') + (tot ? ', ' + kg(tot) + ' cracked' : ''));
            crack.slice(0, 14).forEach(function (r) {
                crackLines.push(day(r.date) + (has(r.silo_number) ? ' · silo ' + r.silo_number : '') + (num(r.kg) != null ? ' · ' + kg(r.kg) : ''));
            });
            if (crack.length > 14) crackLines.push('and ' + (crack.length - 14) + ' more days');
        }
        out.push({ kind: 'prd', title: 'Cracking', lines: crackLines, empty: 'Not cracked yet.' });

        var p = c.packing || {};
        var packLines = [];
        styleRows(p.sound_styles).forEach(function (r) {
            packLines.push('Sound kernel ' + r.style + ': ' + (has(r.cartons) ? r.cartons + ' cartons' : '') + (num(r.kg) != null ? ' · ' + kg(r.kg) : ''));
        });
        styleRows(p.butter_styles).forEach(function (r) {
            packLines.push('Butter grade ' + r.style + ': ' + (has(r.cartons) ? r.cartons + ' cartons' : '') + (num(r.kg) != null ? ' · ' + kg(r.kg) : ''));
        });
        var packRows = [['Packing started', day(p.start)], ['Packing completed', day(p.completed)], ['Best before', day(p.best_before)],
            ['Sound kernel', num(p.sound_kg) != null ? kg(p.sound_kg) + (has(p.sound_cartons) ? ' · ' + p.sound_cartons + ' cartons' : '') : ''],
            ['Butter grade', num(p.butter_kg) != null ? kg(p.butter_kg) + (has(p.butter_cartons) ? ' · ' + p.butter_cartons + ' cartons' : '') : ''],
            ['Waste shell', kg(p.waste_shell_kg)], ['Waste compost', kg(p.waste_compost_kg)], ['Waste oil kernel', kg(p.waste_oil_kernel_kg)],
            ['Mass balance', num(p.mass_balance_pct) != null ? Number(p.mass_balance_pct).toFixed(1) + '%' : ''],
            ['Job card', p.approved === true ? 'Approved' : (p.approved === false ? 'Not approved yet' : '')]];
        var packHas = packLines.length || packRows.some(function (r) { return r[1] && r[0] !== 'Job card'; });
        out.push({ kind: 'fg', title: 'Packing (finished kernel)', rows: packRows, lines: packLines, empty: packHas ? '' : 'Not packed yet.', onlyIf: packHas });

        var shell = arr(c.shell_lots);
        if (shell.length) {
            out.push({
                kind: 'sto', title: 'Shell',
                lines: shell.map(function (l) { return 'Lot ' + l.lot_number + ' · ' + kg(l.kg) + ' · ' + String(l.status || '').replace(/_/g, ' '); })
            });
        }

        var disp = arr(c.dispatches);
        out.push({ kind: 'dsp', title: 'Dispatch and customers', dispatches: disp, empty: 'Nothing dispatched from this batch yet.' });

        var inv = c.invoice;
        if (inv) {
            var ref = has(inv.invoice_ref) ? inv.invoice_ref : '';
            out.push({
                kind: 'dsp', title: 'Invoice status',
                rows: [['Status', inv.legacy ? 'Completed before invoice stages were added' : (inv.invoiced_at ? 'Invoiced' : 'Invoice requested')],
                    ['Requested', inv.legacy ? '' : day(inv.requested_at)], ['Invoiced', inv.legacy ? '' : day(inv.invoiced_at)], ['Invoice number', ref]]
            });
        }
        return out;
    }

    function orderLine(l) {
        return (has(l.style) ? l.style : 'Style ?') + ' · ' + (has(l.cartons) ? l.cartons + ' cartons' : '') + (num(l.kg) != null ? ' · ' + kg(l.kg) : '');
    }
    function orderRefs(o) {
        var refs = [];
        if (has(o.invoice_reference)) refs.push(o.invoice_reference);
        arr(o.sales_invoices).forEach(function (i) { if (has(i) && refs.indexOf(i) < 0) refs.push(i); });
        return refs;
    }
    function customersOf(c) {
        var seen = {};
        arr(c.dispatches).forEach(function (o) { if (has(o.customer) && String(o.status) === 'dispatched') seen[o.customer] = 1; });
        return Object.keys(seen);
    }

    // ---------------------------------------------------------------- screen

    function kvHtml(rows) {
        var h = (rows || []).filter(function (r) { return has(r[1]); }).map(function (r) {
            return '<div><span>' + esc(r[0]) + '</span><b>' + esc(r[1]) + '</b></div>';
        }).join('');
        return h ? '<div class="bj-tkv">' + h + '</div>' : '';
    }

    function dispatchHtml(o) {
        var refs = orderRefs(o);
        var done = String(o.status) === 'dispatched';
        var head = '<div class="bj-tord"><div class="fw-semibold">' + esc(o.customer || 'Customer not named') + ' ' +
            '<span class="badge ' + (done ? 'text-bg-success' : 'text-bg-secondary') + '">' + esc(done ? 'Dispatched' : String(o.status || 'pending').replace(/_/g, ' ')) + '</span></div>';
        var kv = kvHtml([['Dispatched', done ? when(o.dispatched_at) : ''], ['Delivery date', day(o.delivery_date)],
            ['Delivery note', o.delivery_note], ['PO', o.po_reference], ['Invoice', refs.join(', ')],
            ['Transporter', o.transport_company], ['Pallets', has(o.pallets) ? String(o.pallets) : '']]);
        var lines = arr(o.lines).map(function (l) { return '<li>' + esc(orderLine(l)) + '</li>'; }).join('');
        return head + kv + (lines ? '<ul class="bj-tlines">' + lines + '</ul>' : '') + '</div>';
    }

    function sectionHtml(s) {
        if (s.onlyIf === false) {
            return node(s.kind, s.title, '<div class="text-muted small">' + esc(s.empty) + '</div>');
        }
        var body = kvHtml(s.rows);
        if (s.lines && s.lines.length) body += '<ul class="bj-tlines">' + s.lines.map(function (t) { return '<li>' + esc(t) + '</li>'; }).join('') + '</ul>';
        if (s.dispatches && s.dispatches.length) body += s.dispatches.map(dispatchHtml).join('');
        if (!body) body = '<div class="text-muted small">' + esc(s.empty || '') + '</div>';
        return node(s.kind, s.title, body);
    }

    function node(kind, title, inner) {
        return '<div class="bj-tnode bj-tk-' + esc(kind) + '"><span class="bj-tpin" aria-hidden="true"></span><div class="bj-tcard">' +
            '<div class="bj-tttl">' + esc(title) + '</div>' + inner + '</div></div>';
    }

    function chainHtml(c) {
        var matched = arr(c.matched).map(function (m) {
            return '<span class="badge text-bg-light border">' + esc(m.kind) + (has(m.value) ? ': ' + esc(m.value) : '') + '</span>';
        }).join(' ');
        var custs = customersOf(c);
        var open = has(c.kernel_id) && typeof _batchJourneyGrid !== 'undefined' && _batchJourneyGrid.openBatch
            ? ' <button type="button" class="btn btn-sm btn-outline-secondary" data-trace-open="' + esc(c.kernel_id) + '">Open batch page</button>' : '';
        return '<div class="card mb-3"><div class="card-body">' +
            '<div class="d-flex flex-wrap align-items-center gap-2 mb-1"><h2 class="h5 mb-0">' + esc(batchNo(c.batch_number)) + '</h2>' +
            '<span class="badge text-bg-secondary">' + esc(String(c.status || '').replace(/_/g, ' ')) + '</span>' + open + '</div>' +
            '<div class="small text-muted mb-1">Matched on ' + (matched || 'this batch') + '</div>' +
            '<div class="small mb-2">Customers reached: <b>' + (custs.length ? esc(custs.join(', ')) : 'none yet') + '</b></div>' +
            '<div class="bj-trace">' + sectionsFor(c).map(sectionHtml).join('') + '</div></div></div>';
    }

    function render() {
        var el = panel();
        if (!el) return;
        var r = state.result;
        var body = '';
        if (state.busy) {
            body = '<p class="text-muted"><i class="fas fa-spinner fa-spin me-2"></i>Tracing&hellip;</p>';
        } else if (state.error) {
            body = '<div class="alert alert-warning">' + esc(state.error) + '</div>';
        } else if (!r) {
            body = '<div class="card"><div class="card-body text-muted">' +
                '<b class="d-block text-body mb-1">Search any code to trace it</b>' +
                'Type a batch number (BN 32.26.03), delivery note, consignment number, silo run, shell lot, dispatch order, PO or invoice number. ' +
                'You will see the chain back to the supplier delivery and forward to the customer. Kernel lot and pallet codes are not recorded anywhere yet, so they cannot be traced.</div></div>';
        } else if (!arr(r.chains).length) {
            body = '<div class="card"><div class="card-body"><b class="d-block mb-1">No record found for &ldquo;' + esc(r.code) + '&rdquo;</b>' +
                '<span class="text-muted">Check the code and try again. Oil batches are not traced here.</span></div></div>';
        } else {
            var n = arr(r.chains).length;
            body = '<div class="d-flex flex-wrap align-items-center gap-2 mb-3">' +
                '<span><b>' + esc(r.total_matches) + '</b> batch' + (Number(r.total_matches) === 1 ? '' : 'es') + ' found for <b>' + esc(r.code) + '</b>' +
                (r.truncated ? ' (showing the newest ' + n + ')' : '') + '</span>' +
                '<button type="button" class="btn btn-sm btn-primary ms-auto" data-trace-pdf="1"><i class="fas fa-file-pdf me-1"></i>Download trace pack</button></div>' +
                arr(r.chains).map(chainHtml).join('');
        }
        el.innerHTML =
            '<div class="card mb-3"><div class="card-body"><form class="row g-2 align-items-end" id="bjTraceForm">' +
            '<div class="col-md-8 col-lg-6"><label for="bjTraceInput" class="form-label">Code</label>' +
            '<input type="search" class="form-control" id="bjTraceInput" autocomplete="off" placeholder="e.g. BN 32.26.03, a delivery note, an invoice number" value="' + esc(state.code) + '"></div>' +
            '<div class="col-auto"><button type="submit" class="btn btn-primary" ' + (state.busy ? 'disabled' : '') + '><i class="fas fa-route me-1"></i>Trace</button></div>' +
            '</form></div></div><div id="bjTraceResult" aria-live="polite">' + body + '</div>';
    }

    async function run(code) {
        state.code = String(code || '').trim();
        state.error = '';
        if (state.code.length < 2) {
            state.result = null;
            state.error = 'Type at least 2 characters of a code.';
            render();
            return;
        }
        state.busy = true;
        render();
        var r = null;
        try { r = await dataFunctions.traceAnyCode(state.code); } catch (e) { r = null; }
        state.busy = false;
        if (!r || r.success === false) {
            state.result = null;
            state.error = (r && r.error) || 'Could not trace that code. Check your connection and try again.';
        } else {
            state.result = r;
        }
        render();
        var inp = document.getElementById('bjTraceInput');
        if (inp) inp.focus();
    }

    // ---------------------------------------------------------------- PDF

    function pdfSafe(s) { return String(s == null ? '' : s); }

    function pdfDoc(result) {
        var generated = new Date().toLocaleString('en-ZA', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
        var content = [
            { text: 'Trace pack', style: 'title' },
            { text: 'Code searched: ' + pdfSafe(result.code), style: 'sub' },
            { text: 'Generated ' + generated + ' · ' + result.chains.length + ' batch' + (result.chains.length === 1 ? '' : 'es') +
                (result.truncated ? ' (newest of ' + result.total_matches + ' matches)' : ''), style: 'sub', margin: [0, 0, 0, 8] }
        ];
        result.chains.forEach(function (c, idx) {
            var custs = customersOf(c);
            content.push({ text: batchNo(c.batch_number), style: 'batch', pageBreak: idx > 0 ? 'before' : undefined });
            content.push({
                text: [pdfSafe(String(c.status || '').replace(/_/g, ' ')), ' · matched on ',
                    arr(c.matched).map(function (m) { return pdfSafe(m.kind) + (has(m.value) ? ' ' + pdfSafe(m.value) : ''); }).join(', ') || 'this batch'].join(''),
                style: 'sub'
            });
            content.push({ text: 'Customers reached: ' + (custs.length ? custs.join(', ') : 'none yet'), style: 'sub', margin: [0, 0, 0, 6] });
            sectionsFor(c).forEach(function (s) {
                content.push({ text: s.title, style: 'section' });
                var rows = (s.rows || []).filter(function (r) { return has(r[1]); }).map(function (r) {
                    return [{ text: pdfSafe(r[0]), color: '#555555' }, { text: pdfSafe(r[1]), bold: true }];
                });
                if (rows.length) {
                    content.push({ table: { widths: [130, '*'], body: rows }, layout: 'lightHorizontalLines', margin: [0, 0, 0, 3] });
                }
                if (s.lines && s.lines.length) content.push({ ul: s.lines.map(pdfSafe), margin: [0, 0, 0, 3], fontSize: 9 });
                if (s.dispatches && s.dispatches.length) {
                    var body = [[{ text: 'Customer', bold: true }, { text: 'Dispatched', bold: true }, { text: 'Delivery note / PO / invoice', bold: true }, { text: 'Lines', bold: true }]];
                    s.dispatches.forEach(function (o) {
                        var refs = [];
                        if (has(o.delivery_note)) refs.push('DN ' + o.delivery_note);
                        if (has(o.po_reference)) refs.push('PO ' + o.po_reference);
                        orderRefs(o).forEach(function (i) { refs.push('Inv ' + i); });
                        body.push([
                            pdfSafe(o.customer || '-'),
                            String(o.status) === 'dispatched' ? when(o.dispatched_at) : pdfSafe(String(o.status || 'pending').replace(/_/g, ' ')),
                            refs.join('\n') || '-',
                            arr(o.lines).map(orderLine).join('\n') || '-'
                        ]);
                    });
                    content.push({ table: { headerRows: 1, widths: ['*', 80, 110, 130], body: body }, layout: 'lightHorizontalLines', fontSize: 8.5, margin: [0, 0, 0, 3] });
                }
                if (!rows.length && !(s.lines && s.lines.length) && !(s.dispatches && s.dispatches.length)) {
                    content.push({ text: pdfSafe(s.empty || 'No record.'), italics: true, color: '#555555', fontSize: 9 });
                }
            });
        });
        return {
            pageSize: 'A4',
            pageMargins: [36, 60, 36, 40],
            header: function () {
                return { columns: [{ text: 'Macavation', bold: true, margin: [36, 22, 0, 0] }, { text: 'Trace pack', alignment: 'right', margin: [0, 22, 36, 0] }] };
            },
            footer: function (cur, total) {
                return { text: 'Page ' + cur + ' of ' + total + '  -  Generated ' + generated, alignment: 'center', fontSize: 8, margin: [0, 0, 0, 10] };
            },
            content: content,
            defaultStyle: { fontSize: 10 },
            styles: {
                title: { fontSize: 20, bold: true, margin: [0, 0, 0, 2] },
                batch: { fontSize: 16, bold: true, margin: [0, 6, 0, 2] },
                sub: { fontSize: 9, color: '#555555' },
                section: { fontSize: 11, bold: true, margin: [0, 8, 0, 3] }
            }
        };
    }

    function downloadPdf(btn) {
        var r = state.result;
        if (!r || !arr(r.chains).length) return;
        if (typeof ReportFiguresPdf === 'undefined' || !ReportFiguresPdf.ensureLib) {
            Swal.fire({ icon: 'error', title: 'Could not build the PDF', text: 'The PDF tools are not loaded. Refresh the page and try again.' });
            return;
        }
        if (btn) btn.disabled = true;
        ReportFiguresPdf.ensureLib().then(function () {
            var safe = String(r.code).replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'code';
            pdfMake.createPdf(pdfDoc(r)).download('Macavation-Trace-' + safe + '.pdf');
        }).catch(function (err) {
            console.warn('[trace-any-code] PDF failed', err);
            Swal.fire({ icon: 'error', title: 'Could not build the PDF', text: 'Check your connection and try again.' });
        }).then(function () { if (btn) btn.disabled = false; });
    }

    // ---------------------------------------------------------------- wiring

    function bind() {
        var el = panel();
        if (!el || el.getAttribute('data-bound') === '1') return;
        el.setAttribute('data-bound', '1');
        el.addEventListener('submit', function (e) {
            if (e.target && e.target.id === 'bjTraceForm') {
                e.preventDefault();
                var inp = document.getElementById('bjTraceInput');
                run(inp ? inp.value : '');
            }
        });
        el.addEventListener('click', function (e) {
            var pdf = e.target.closest('[data-trace-pdf]');
            if (pdf) { downloadPdf(pdf); return; }
            var open = e.target.closest('[data-trace-open]');
            if (open && typeof _batchJourneyGrid !== 'undefined' && _batchJourneyGrid.openBatch) {
                _batchJourneyGrid.openBatch(open.getAttribute('data-trace-open'));
            }
        });
    }

    return {
        /** Called by batch_journey_grid.js each time the Trace a code tab is shown. opts.code traces at once. */
        show: function (opts) {
            if (!panel()) return;
            bind();
            render();
            if (opts && opts.code) run(opts.code);
            else {
                var inp = document.getElementById('bjTraceInput');
                if (inp) inp.focus();
            }
        },
        // pure helpers, exposed for checks
        _sectionsFor: sectionsFor,
        _pdfDoc: pdfDoc
    };
}();
