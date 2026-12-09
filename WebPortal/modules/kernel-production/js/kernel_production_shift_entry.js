/**
 * Kernel Production > Shift entry, laid out like MacView's production page (Mike's spec: washPanel
 * M:1286-1340, sortPanel M:1382-1398, packPanel M:2899-2945, jump rail M:2114, period bar M:2586).
 *
 * One page with a period bar, a jump rail and three stacked cards (Washing, Sorting & sizing, Sound kernel
 * packed). Each card has its own shift date, MacView's tiles for the period, one capture card per batch and
 * its log. Saving a card writes the SAME per-date entry the production pop-up writes (kernel.<stage>_data)
 * through the SAME upsert_kernel_production call, with only that stage set. Shell bags on the washing card
 * are the cracking sheet's own shell bags (cracking_data shell_bagN / shell_qtyN / shell_total, booked into
 * shell stock exactly as the pop-up does): one record, two screens. No new table.
 *
 * Two people at once: before saving, each changed card re-reads its batch and warns if that batch-day
 * changed since the page loaded. Never approves job cards or releases stock; packing is locked once a job
 * card is approved. Permission kernel.production_stages.edit, checked at render time.
 *
 * Moving on, as in MacView (flowLists / washSave / sortSave / etPackDone):
 *  - Washing -> Sorting: only crates washed out on a CLOSED washing day ("Close day, send to Sorting").
 *  - Sorting -> Packing: only crates sorted on a CLOSED sorting day ("Close day, send to Packing"), any style.
 *  - Packing finished -> lab hold: saving a ticked "Packing finished" also finishes production (with the
 *    job card prefilled, as the pop-up's Finish production does), so the batch moves to "Packed, waiting for the lab".
 */
var _kpShiftEntry = (function () {
    'use strict';

    var STEPS = {
        wash: { label: 'Washing', short: 'Wash', dataKey: 'washing_data', optKey: 'washingData', done: 'Washing finished' },
        sort: { label: 'Sorting & sizing', short: 'Sort', dataKey: 'sorting_data', optKey: 'sortingData', done: 'Sorting finished' },
        pack: { label: 'Sound kernel packed', short: 'Pack', dataKey: 'packing_data', optKey: 'packingData', done: 'Packing finished' }
    };
    var PERIODS = [['today', 'Today'], ['7d', '7 days'], ['30d', '30 days'], ['mtd', 'This month'], ['week', 'Week']];

    var state = {
        period: '7d',
        dates: { wash: null, sort: null, pack: null },
        rows: [],          // [{ batch, detail, fv }] every batch with stage data in the period or in production
        factors: {},
        baseline: {},      // step -> kid -> stored entry; 'crack' -> kid -> cracking entry (shell bags)
        dirty: { wash: {}, sort: {}, pack: {} },
        packRows: null,    // get_packing_log rows for the period
        budget: null,
        loading: false,
        loaded: false,
        active: 'wash',    // the step on screen (wash / sort / pack)
        saving: false,
        token: 0
    };

    // ------------------------------------------------------------------ helpers

    function M() { return window.KernelShiftMaths; }
    function T() { return window.MacTargetChart; }
    function df() { return (typeof _dataFunctions !== 'undefined' && _dataFunctions) ? _dataFunctions : (typeof dataFunctions !== 'undefined' ? dataFunctions : null); }
    function esc(s) { return _common.escapeHtml(String(s == null ? '' : s)); }
    function n(v) { return M().num(v) || 0; }
    function kg(v) { return _common.formatKg(v); }
    function fkg(v) { return _common.formatKg(v) + ' kg'; }
    function cnt(v) { var x = Math.round((Number(v) || 0) * 100) / 100; return x.toLocaleString('en-US', { maximumFractionDigits: 2 }); }
    function sg(v) { return (v > 0 ? '+' : v < 0 ? '−' : '') + kg(Math.abs(v)); }
    function canEdit() { return typeof hasAction !== 'function' || hasAction('kernel.production_stages.edit'); }
    function todayIso() { var d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
    function parse(s) { var p = String(s).split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); }
    function fdate(iso) { var d = parse(iso); return isNaN(d.getTime()) ? (iso || '') : d.toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' }); }
    function longDay(iso) { return parse(iso).toLocaleDateString('en-ZA', { weekday: 'long', day: 'numeric', month: 'long' }); }
    function dayOf(e) { return e && e.date ? String(e.date).slice(0, 10) : ''; }
    function code(b) { return '<span class="mac-codelink kps-code">' + esc(macBatchNo.format(b.batch_number || '')) + '</span>'; }
    function approved(b, d) {
        var f = df();
        if (f && f.isKernelJobcardApproved && (f.isKernelJobcardApproved(b) || f.isKernelJobcardApproved(d))) return true;
        return !!((b && (b.jobcard_approved === true || b.has_jobcard_approved === true)) || (d && d.jobcard_approved === true));
    }

    function periodRange() {
        var t = todayIso(), C = T();
        switch (state.period) {
            case 'today': return { from: t, to: t, label: 'Today' };
            case '30d': return { from: C.addDays(t, -29), to: t, label: 'Last 30 days' };
            case 'mtd': return { from: C.monthOf(t).from, to: t, label: 'This month' };
            case 'week': { var w = C.weekOf(t); return { from: w.from, to: w.to, label: 'This week' }; }
            default: return { from: C.addDays(t, -6), to: t, label: 'Last 7 days' };
        }
    }
    function inPeriod(d) { var r = periodRange(); return d >= r.from && d <= r.to; }

    // Stage totals per batch from the stored entries.
    function stats(r) {
        var d = r.detail, w = d.washing_data || [], s = d.sorting_data || [], p = d.packing_data || [];
        var out = {
            cracked: M().crackedTotal(d.cracking_data),
            washCrates: 0, washIn: 0, washOut: 0, washDone: '', lastWash: '', washOutClosed: 0,
            sortCrates: 0, sortSound: 0, sortDone: '', sortClosed: 0,
            packCartons: 0, packDone: ''
        };
        w.forEach(function (e) {
            out.washCrates += n(e.crates_in); out.washIn += n(e.qty_in); out.washOut += n(e.floater_qty) + n(e.sinker_qty);
            out.washOutClosed += M().washedOutClosed(e);
            if (e.finished === true && dayOf(e) > out.washDone) out.washDone = dayOf(e);
            if ((n(e.crates_in) || n(e.qty_in)) && dayOf(e) > out.lastWash) out.lastWash = dayOf(e);
        });
        s.forEach(function (e) {
            out.sortCrates += n(e.sound_crates) + n(e.butter_crates); out.sortSound += n(e.sound_qty);
            out.sortClosed += M().sortedClosed(e);
            if (e.finished === true && dayOf(e) > out.sortDone) out.sortDone = dayOf(e);
        });
        p.forEach(function (e) {
            out.packCartons += n(e.totals_cartons);
            if (e.finished === true && dayOf(e) > out.packDone) out.packDone = dayOf(e);
        });
        return out;
    }
    function rowFor(kid) { return state.rows.filter(function (r) { return String(r.batch.id) === String(kid); })[0]; }
    function entryOf(r, step, date) { return M().entryFor(r.detail[STEPS[step].dataKey], date); }

    /** MacView's "Close day and send to …" for washing and sorting. A day saved without it stays on its step. */
    function closeBox(step, row, date, ro) {
        var stored = entryOf(row, step, date), on = stored ? M().isClosed(stored) : false;
        var next = step === 'wash' ? 'Sorting' : 'Packing';
        return '<label class="kps-done" title="Only closed days move on to ' + next + '"><input type="checkbox" class="form-check-input kps-in" data-k="closed"' + (on ? ' checked' : '') + (ro ? ' disabled' : '') + '> Close day, send to ' + next + '</label>';
    }
    function savedPill(step, row, date) {
        var stored = entryOf(row, step, date);
        if (!stored) return '';
        return M().isClosed(stored) ? '<span class="kps-saved">Saved · day closed</span>' : '<span class="kps-saved">Saved · day open</span>';
    }

    /** Batches to capture for a step on its shift date (MacView: the step's waiting list). */
    function captureRows(step) {
        var date = state.dates[step];
        return state.rows.filter(function (r) {
            if (entryOf(r, step, date)) return true;
            if (r.fv !== 'in_production' && r.fv !== 'awaiting_test') return false;
            var st = stats(r);
            var doneOn = step === 'wash' ? st.washDone : step === 'sort' ? st.sortDone : st.packDone;
            if (doneOn && doneOn < date) return false;
            if (step === 'wash') return r.fv === 'in_production';
            // MacView flowLists: L.sort needs washed-out crates on a closed day; L.pack a closed sorting day or packing begun.
            if (step === 'sort') return st.washOutClosed > 0;
            return st.sortClosed > 0 || st.packCartons > 0;
        }).sort(function (a, b) { return String(a.batch.batch_number).localeCompare(String(b.batch.batch_number)); });
    }

    // ------------------------------------------------------------------ loading

    function loadFactors() {
        var d = df();
        if (!d || typeof d.getKernelPipelineConfig !== 'function') return Promise.resolve();
        return Promise.resolve(d.getKernelPipelineConfig()).then(function (cfg) {
            var map = {};
            ((cfg && cfg.crate_weights) || []).forEach(function (cw) {
                var f = cw && cw.kg_per_crate != null ? parseFloat(cw.kg_per_crate) : NaN;
                if (isFinite(f) && f > 0) map[cw.stage + '.' + cw.crate_type] = f;
            });
            state.factors = map;
        }).catch(function () { state.factors = {}; });
    }

    function load() {
        var grid = typeof _kernelProductionGrid !== 'undefined' ? _kernelProductionGrid : null;
        var d = df();
        var token = ++state.token;
        state.loading = true;
        state.dirty = { wash: {}, sort: {}, pack: {} };
        render();
        if (!grid || !d) { state.loading = false; render(); return Promise.resolve(); }
        var r = periodRange();
        var fvOf = function (b) { return grid.getBatchDisplayStatus ? grid.getBatchDisplayStatus(b).filterValue : ''; };
        // Board batches (production / lab) plus batches finished recently, so the period logs are complete.
        var recent = Promise.resolve(d.getKernelBatches(null, true, { status: 'production,qa,complete' })).catch(function () { return []; });
        var packLog = typeof d.getPackingLog === 'function'
            ? Promise.resolve(d.getPackingLog(r.from, r.to)).then(function (x) { return x && Array.isArray(x.rows) ? x.rows : null; }).catch(function () { return null; })
            : Promise.resolve(null);
        var budget = window.KernelPackBudget ? KernelPackBudget.load(r.from, r.to) : Promise.resolve(null);
        return Promise.all([recent, packLog, budget, loadFactors()]).then(function (res) {
            var byId = {};
            (grid.batches || []).forEach(function (b) { byId[b.id] = b; });
            (res[0] || []).forEach(function (b) {
                if (byId[b.id]) return;
                var touched = b.updated_at ? String(b.updated_at).slice(0, 10) : '';
                if (touched >= r.from) byId[b.id] = b;
            });
            state.packRows = res[1];
            state.budget = res[2];
            var list = Object.keys(byId).map(function (k) { return byId[k]; });
            return Promise.all(list.map(function (b) {
                return Promise.resolve(d.getKernelBatchDetail(b.id, null, true)).then(function (det) { return det ? { batch: b, detail: det, fv: fvOf(b) } : null; })
                    .catch(function () { return null; });
            }));
        }).then(function (rows) {
            if (token !== state.token) return;
            state.rows = (rows || []).filter(Boolean);
            snapshot();
            state.loading = false;
            state.loaded = true;
            render();
        }).catch(function (e) {
            state.loading = false;
            render();
            Swal.fire('Error', (e && e.message) || 'Could not load Shift entry.', 'error');
        });
    }

    /** Remember what each capture card started from (the overwrite check compares against this). */
    function snapshot() {
        state.baseline = { wash: {}, sort: {}, pack: {}, crack: {} };
        state.rows.forEach(function (r) {
            ['wash', 'sort', 'pack'].forEach(function (st) { state.baseline[st][r.batch.id] = entryOf(r, st, state.dates[st]) || null; });
            state.baseline.crack[r.batch.id] = M().entryFor(r.detail.cracking_data, state.dates.wash) || null;
        });
    }

    // ------------------------------------------------------------------ rendering: page

    function render() {
        var $root = $('#kpShiftEntry');
        if (!$root.length) return;
        var r = periodRange();
        var seg = PERIODS.map(function (p) { return '<button type="button" class="' + (p[0] === state.period ? 'on' : '') + '" data-kps-period="' + p[0] + '">' + esc(p[1]) + '</button>'; }).join('');
        var bar = '<div class="kps-pbar"><div><span class="kps-pchip">' + esc(r.label) + '</span> <span class="kps-muted">' + esc(fdate(r.from)) + (r.from !== r.to ? ' – ' + esc(fdate(r.to)) : '') + '</span></div>' +
            '<div class="kps-seg" role="group" aria-label="Period">' + seg + '</div></div>';
        // One step on screen at a time (the Production step strip picks it); all three stay in the page so
        // unsaved figures survive a switch to another step and back.
        $root.html('<div class="kps-main">' + bar +
            '<section class="card kps-card" id="kpsWash"></section><section class="card kps-card" id="kpsSort"></section><section class="card kps-card" id="kpsPack"></section></div>');
        renderStep('wash'); renderStep('sort'); renderStep('pack');
        applyActive();
        var grid = typeof _kernelProductionGrid !== 'undefined' ? _kernelProductionGrid : null;
        // The step tabs' counts and the steps' boards / tables follow the stage data.
        if (grid && !state.loading) {
            if (grid.onShiftData) grid.onShiftData();
            else if (grid.renderStepBar) grid.renderStepBar();
        }
    }

    function applyActive() {
        ['wash', 'sort', 'pack'].forEach(function (k) {
            $('#' + { wash: 'kpsWash', sort: 'kpsSort', pack: 'kpsPack' }[k]).toggle(k === state.active);
        });
    }

    function secHead(step, sub) {
        var t = todayIso();
        return '<div class="kps-h"><div><h2>' + esc(STEPS[step].label) + '</h2>' + (sub ? '<div class="kps-muted kps-hsub">' + sub + '</div>' : '') + '</div>' +
            '<label class="kps-date">Shift date <input type="date" class="form-control form-control-sm" data-kps-date="' + step + '" value="' + esc(state.dates[step]) + '" max="' + esc(t) + '"></label></div>';
    }

    function renderStep(step) {
        var $s = $('#' + { wash: 'kpsWash', sort: 'kpsSort', pack: 'kpsPack' }[step]);
        if (!$s.length) return;
        if (state.loading) { $s.html(secHead(step, '') + '<div class="mac-empty-state kps-empty"><i class="fas fa-spinner fa-spin me-2"></i>Loading…</div>'); return; }
        var html = step === 'wash' ? washHtml() : step === 'sort' ? sortHtml() : packHtml();
        $s.html('<div class="card-body">' + html + '</div>');
        $s.find('.kps-ecard').each(function () { recalc($(this)); });
        updateCount(step);
    }

    function saveBar(step, rows) {
        if (!canEdit() || !rows.length) return '';
        return '<div class="kps-save"><span class="kps-count" data-kps-count="' + step + '"></span><button type="button" class="btn btn-primary" data-kps-save="' + step + '">Save ' +
            esc(step === 'pack' ? 'packing' : STEPS[step].label.toLowerCase()) + ' for ' + esc(fdate(state.dates[step])) + '</button></div>';
    }
    function sub(title, note) { return '<div class="kps-sub"><h3>' + esc(title) + '</h3><span class="kps-muted">' + note + '</span></div>'; }

    // Crates input + "≈ kg" (Settings crate weight) or a kg box when no weight is set.
    function crateBox(pair, e, ro) {
        var f = state.factors[pair.key];
        var c = '<input class="form-control kps-in" type="number" inputmode="numeric" min="0" step="1" data-k="' + esc(pair.crates) + '" value="' + esc(n(e && e[pair.crates]) || '') + '" placeholder="0"' + (ro ? ' disabled' : '') + '>';
        var k = f ? '<em class="kps-ckg" data-ckg="' + esc(pair.crates) + '"></em>'
            : '<input class="form-control kps-in kps-kgin" type="text" inputmode="decimal" data-k="' + esc(pair.kg) + '" value="' + esc(n(e && e[pair.kg]) ? kg(n(e[pair.kg])) : '') + '" placeholder="kg"' + (ro ? ' disabled' : '') + ' title="No crate weight in Settings: type the kg">';
        return '<div class="kps-ckgbox">' + c + k + '</div>';
    }

    // ------------------------------------------------------------------ Washing (MacView washPanel)

    function washRecs(from, to) {
        var out = [];
        state.rows.forEach(function (r) {
            (r.detail.washing_data || []).forEach(function (e) {
                var d = dayOf(e);
                if (d >= from && d <= to && (n(e.crates_in) || n(e.qty_in) || n(e.floater_qty) || n(e.sinker_qty) || e.finished === true)) {
                    out.push({ r: r, e: e, d: d, shell: M().shellKg(M().entryFor(r.detail.cracking_data, d)) });
                }
            });
        });
        return out;
    }
    function washTot(recs) {
        var t = { c: 0, i: 0, fc: 0, sc: 0, fl: 0, sk: 0, shell: 0, fines: 0, comp: 0, vi: 0, vo: 0 };
        recs.forEach(function (x) {
            var e = x.e, out = n(e.floater_qty) + n(e.sinker_qty);
            t.c += n(e.crates_in); t.i += n(e.qty_in); t.fc += n(e.floater_crates); t.sc += n(e.sinker_crates);
            t.fl += n(e.floater_qty); t.sk += n(e.sinker_qty); t.shell += x.shell; t.fines += n(e.waste_shellfines); t.comp += n(e.waste_compost);
            if (out && n(e.qty_in)) { t.vi += n(e.qty_in); t.vo += out; }
        });
        return t;
    }

    function washHtml() {
        var M_ = M(), C = T(), r = periodRange(), date = state.dates.wash, ed = canEdit();
        var F = state.factors, wk = function (k) { return F[k] ? kg(F[k]) + ' kg' : 'no weight set'; };
        var T0 = washTot(washRecs(r.from, r.to)), vK = T0.vo - T0.vi, vP = T0.vi ? vK / T0.vi * 100 : null;
        var tiles = C.tilesHtml([
            { label: 'Kernel into the bath', value: fkg(T0.i), sub: cnt(T0.c) + ' crates' },
            { label: 'Floating / sinking out', value: fkg(T0.fl + T0.sk), sub: cnt(T0.fc) + ' floating (' + fkg(T0.fl) + ') · ' + cnt(T0.sc) + ' sinking (' + fkg(T0.sk) + ')' + (T0.fl + T0.sk ? ' · ' + (T0.fl / (T0.fl + T0.sk) * 100).toFixed(1) + '% floating' : '') },
            { label: 'Mass balance variation', value: T0.vi ? sg(vK) + ' kg' : '–', sub: T0.vi ? vP.toFixed(1) + '% of kernel in · out ' + fkg(T0.vo) + ' vs in ' + fkg(T0.vi) : 'needs crates in and out' },
            { label: 'Waste before the bath', value: fkg(T0.shell + T0.fines + T0.comp), sub: 'shell ' + fkg(T0.shell) + ' · shell fines ' + fkg(T0.fines) + ' · compost ' + fkg(T0.comp) }
        ]);
        var rows = captureRows('wash');
        var cards = rows.map(function (row) {
            var e = entryOf(row, 'wash', date) || {}, ro = !ed, st = stats(row);
            var before = washTot((row.detail.washing_data || []).filter(function (x) { return dayOf(x) !== date; }).map(function (x) { return { e: x, shell: 0 }; }));
            var bags = M_.shellBags(M_.entryFor(row.detail.cracking_data, date));
            if (!bags.length) bags = [''];
            var rowsL = M_.WASH_PAIRS.map(function (p) {
                var lab = { crates_in: 'Crates into the basin', floater_crates: 'Floating crates out', sinker_crates: 'Sinking crates out' }[p.crates];
                return '<label><span>' + esc(lab) + '</span>' + crateBox(p, e, ro) + '</label>';
            }).join('');
            var bagHtml = bags.map(function (v, i) {
                return '<span class="kps-sbb"><i>' + (i + 1) + '</i><input class="form-control kps-sbin" type="text" inputmode="decimal" value="' + esc(v ? kg(v) : '') + '" placeholder="kg"' + (ro ? ' disabled' : '') + '>' +
                    (ro ? '' : '<button type="button" class="kps-sbx" data-kps-rmbag="1" title="Remove this bag">×</button>') + '</span>';
            }).join('') + (ro ? '' : '<button type="button" class="btn btn-sm btn-outline-secondary kps-addbag" data-kps-addbag="1">+ Bag</button>');
            return '<div class="kps-ecard" data-step="wash" data-kid="' + esc(row.batch.id) + '"><div class="kps-ech">' + code(row.batch) +
                '<span class="kps-muted">' + esc(row.batch.grower_name || '') + ' · cracked ' + esc(fkg(st.cracked)) +
                (before.c || before.i ? ' · washed before: ' + esc(cnt(before.c)) + ' crates in, ' + esc(cnt(before.fc)) + ' floating, ' + esc(cnt(before.sc)) + ' sinking' : '') + '</span>' +
                savedPill('wash', row, date) + '</div>' +
                '<div class="kps-2c"><div><div class="kps-grp">Kernel through the bath</div><div class="kps-rows">' + rowsL + '</div></div>' +
                '<div><div class="kps-grp">Waste weighed before the bath</div><div class="kps-rows">' +
                '<div class="kps-sb"><div class="kps-sbh"><span>Shell bags <small>weigh each bag (kg) · same bags as the cracking sheet</small></span><span class="kps-sbt"></span></div><div class="kps-sbl">' + bagHtml + '</div></div>' +
                M_.WASH_WASTE.map(function (w) {
                    return '<label><span>' + esc(w.label) + ' (kg)</span><input class="form-control kps-in kps-kgw" type="text" inputmode="decimal" data-k="' + esc(w.kg) + '" value="' + esc(n(e[w.kg]) ? kg(n(e[w.kg])) : '') + '" placeholder="0"' + (ro ? ' disabled' : '') + '></label>';
                }).join('') + '</div></div></div>' +
                '<div class="kps-calc" data-calc="1"></div>' +
                '<div class="kps-line">' + closeBox('wash', row, date, ro) + '<label class="kps-done"><input type="checkbox" class="form-check-input kps-in" data-k="finished"' + (e.finished === true ? ' checked' : '') + (ro ? ' disabled' : '') + '> Washing finished</label>' +
                '<input class="form-control kps-in kps-note" type="text" data-k="notes" maxlength="500" value="' + esc(e.notes || '') + '" placeholder="Notes (optional)"' + (ro ? ' disabled' : '') + '></div></div>';
        }).join('');

        // Washing log, grouped by day (this period).
        var recs = washRecs(r.from, r.to).sort(function (a, b) { return b.d.localeCompare(a.d) || String(a.r.batch.batch_number).localeCompare(String(b.r.batch.batch_number)); });
        var lg = '', last = '';
        recs.forEach(function (x) {
            if (x.d !== last) {
                var D2 = washTot(recs.filter(function (y) { return y.d === x.d; }));
                lg += '<tr class="kps-day"><td>' + esc(longDay(x.d)) + '</td><td class="text-end">' + esc(cnt(D2.c)) + '</td><td class="text-end">' + esc(kg(D2.i)) + '</td><td class="text-end">' + esc(cnt(D2.fc)) +
                    '</td><td class="text-end">' + esc(cnt(D2.sc)) + '</td><td class="text-end">' + esc(kg(D2.fl + D2.sk)) + '</td><td class="text-end">' + (D2.vi ? esc(sg(D2.vo - D2.vi)) : '') +
                    '</td><td class="text-end">' + esc(kg(D2.shell + D2.fines + D2.comp)) + '</td><td></td></tr>';
                last = x.d;
            }
            var e = x.e, out = n(e.floater_qty) + n(e.sinker_qty), v = out && n(e.qty_in) ? out - n(e.qty_in) : null, waste = x.shell + n(e.waste_shellfines) + n(e.waste_compost);
            var bd = [x.shell && 'shell ' + kg(x.shell), n(e.waste_shellfines) && 'fines ' + kg(n(e.waste_shellfines)), n(e.waste_compost) && 'compost ' + kg(n(e.waste_compost))].filter(Boolean).join(' · ');
            lg += '<tr><td>' + code(x.r.batch) + (e.finished === true ? ' <span class="mac-pill mac-pill-success">Finished</span>' : '') + (e.notes ? ' <span class="kps-muted" title="' + esc(e.notes) + '">ⓘ</span>' : '') +
                '</td><td class="text-end">' + esc(cnt(n(e.crates_in))) + '</td><td class="text-end">' + esc(kg(n(e.qty_in))) + '</td><td class="text-end">' + esc(cnt(n(e.floater_crates))) +
                '</td><td class="text-end">' + esc(cnt(n(e.sinker_crates))) + '</td><td class="text-end">' + esc(kg(out)) + '</td><td class="text-end' + (v != null && Math.abs(v) > n(e.qty_in) * 0.1 ? ' kps-bad' : '') + '">' + (v != null ? esc(sg(v)) : '–') +
                '</td><td class="text-end">' + (waste ? esc(kg(waste)) + (bd ? '<div class="kps-muted kps-bd">' + esc(bd) + '</div>' : '') : '–') + '</td><td>' +
                (ed ? '<button type="button" class="btn btn-sm btn-outline-secondary" data-kps-editday="wash" data-day="' + esc(x.d) + '">Edit</button>' : '') + '</td></tr>';
        });

        // Mass balance by batch: everything washed so far.
        var mb = state.rows.filter(function (row) { return (row.detail.washing_data || []).some(function (e) { return n(e.qty_in) || n(e.crates_in); }); })
            .sort(function (a, b) { return String(a.batch.batch_number).localeCompare(String(b.batch.batch_number)); }).map(function (row) {
                var B = washTot((row.detail.washing_data || []).map(function (x) { return { e: x, shell: 0 }; }));
                var shell = (row.detail.cracking_data || []).reduce(function (t, c) { return t + M_.shellKg(c); }, 0);
                var cr = M_.crackedTotal(row.detail.cracking_data), wst = shell + B.fines + B.comp, un = cr - wst - B.i, v = B.vo - B.vi, st = stats(row);
                return '<tr><td>' + code(row.batch) + (st.washDone ? ' <span class="mac-pill mac-pill-success">Finished</span>' : '') + '</td><td class="text-end">' + esc(kg(cr)) + '</td><td class="text-end">' + esc(kg(wst)) +
                    '</td><td class="text-end">' + esc(kg(B.i)) + '</td><td class="text-end">' + esc(kg(wst + B.i)) + '</td><td class="text-end kps-bal-' + M_.balanceClass(un, cr) + '">' +
                    (cr ? esc(sg(un)) + ' <span>(' + (un / cr * 100).toFixed(1) + '%)</span>' : '–') + '</td><td class="text-end">' + esc(kg(B.fl)) + ' / ' + esc(kg(B.sk)) +
                    '</td><td class="text-end' + (B.vi && B.vo ? ' kps-bal-' + M_.balanceClass(v, B.vi) : '') + '">' + (B.vi ? esc(sg(v)) + ' <span>(' + (v / B.vi * 100).toFixed(1) + '%)</span>' : '–') +
                    '</td><td class="text-end">' + (B.fl + B.sk ? (B.fl / (B.fl + B.sk) * 100).toFixed(1) + '%' : '–') + '</td><td class="text-end">' + (cr ? (B.i / cr * 100).toFixed(1) + '%' : '–') + '</td></tr>';
            }).join('');

        return secHead('wash', 'Kernel goes into the basin in crates (≈ ' + esc(wk('washing.in')) + ' each) and comes out as floating (≈ ' + esc(wk('washing.floater')) +
                ' a crate) and sinking (≈ ' + esc(wk('washing.sinker')) + ' a crate) kernel. Shell, shell fines and compost are weighed before the bath.') +
            tiles + sub('Capture washing for ' + fdate(date), 'One line per batch, never mixed · tick <b>Close day</b> when the day is done and it moves on to Sorting · tick <b>Washing finished</b> when the whole batch is done') +
            (cards || '<p class="kps-muted kps-empty">No cracked batches waiting to be washed.</p>') + saveBar('wash', rows) +
            sub('Washing log', 'Per batch, grouped by day · variation = kg out − kg in') +
            '<div class="table-responsive kps-tw"><table class="table table-sm kps-log"><thead><tr><th>Batch</th><th class="text-end">Crates in</th><th class="text-end">kg in</th><th class="text-end">Floating</th><th class="text-end">Sinking</th><th class="text-end">kg out</th><th class="text-end">Variation kg</th><th class="text-end">Waste kg</th><th></th></tr></thead><tbody>' +
            (lg || '<tr><td colspan="9" class="kps-muted">No washing captured in this period.</td></tr>') + '</tbody></table></div>' +
            (mb ? sub('Mass balance by batch', 'NIS cracked = kernel in + waste (shell, fines, compost). Not accounted for = NIS cracked − kernel in − waste') +
                '<div class="table-responsive kps-tw"><table class="table table-sm kps-log"><thead><tr><th>Batch</th><th class="text-end">NIS cracked kg</th><th class="text-end">Waste kg</th><th class="text-end">Kernel in kg</th><th class="text-end">Accounted kg</th><th class="text-end">Not accounted for</th><th class="text-end">Floating / sinking kg</th><th class="text-end">Bath variation</th><th class="text-end">Floating %</th><th class="text-end">Kernel in ÷ NIS</th></tr></thead><tbody>' + mb + '</tbody></table></div>' : '');
    }

    // ------------------------------------------------------------------ Sorting & sizing (MacView sortPanel)

    function sortHtml() {
        var M_ = M(), C = T(), r = periodRange(), date = state.dates.sort, ed = canEdit(), t = todayIso();
        var waiting = state.rows.filter(function (row) { var st = stats(row); return st.washOutClosed > 0 && !st.sortDone && (row.fv === 'in_production' || row.fv === 'awaiting_test'); })
            .sort(function (a, b) { return String(a.batch.batch_number).localeCompare(String(b.batch.batch_number)); });
        var notSorted = waiting.reduce(function (a, row) { var st = stats(row); return a + Math.max(0, st.washCrates - st.sortCrates); }, 0);
        var sortedInPeriod = 0;
        state.rows.forEach(function (row) { (row.detail.sorting_data || []).forEach(function (e) { if (inPeriod(dayOf(e))) sortedInPeriod += n(e.sound_crates) + n(e.butter_crates); }); });
        var days = function (x) { if (!x) return '–'; var k = Math.round((parse(t) - parse(x)) / 864e5); return k <= 0 ? 'today' : k === 1 ? '1 day' : k + ' days'; };
        var dry = waiting.map(function (row) {
            var st = stats(row);
            return '<tr><td>' + code(row.batch) + '<div class="kps-muted kps-bd">' + esc(row.batch.grower_name || '') + '</div></td><td>' + (st.lastWash ? esc(fdate(st.lastWash)) : '–') +
                '</td><td class="text-end">' + esc(cnt(st.washCrates)) + '<div class="kps-muted kps-bd">≈ ' + esc(fkg(st.washIn)) + '</div></td><td class="text-end">' + esc(days(st.lastWash)) + '</td><td>' +
                (st.washDone ? '<span class="mac-pill mac-pill-warning">Drying</span>' : '<span class="mac-pill mac-pill-info">Still washing</span>') + '</td><td class="text-end">' + esc(cnt(st.sortCrates)) + '</td></tr>';
        }).join('');
        var rows = captureRows('sort');
        var cards = rows.map(function (row) {
            var e = entryOf(row, 'sort', date) || {}, ro = !ed, st = stats(row);
            var soFar = function (k) { return (row.detail.sorting_data || []).filter(function (x) { return dayOf(x) !== date; }).reduce(function (a, x) { return a + n(x[k]); }, 0); };
            var styleBox = function (p) {
                var f = state.factors[p.key], s = soFar(p.crates);
                return '<label><span>' + esc(p.label) + '</span><input class="form-control kps-in" type="number" inputmode="numeric" min="0" step="1" data-k="' + esc(p.crates) + '" value="' + esc(n(e[p.crates]) || '') + '" placeholder="0"' + (ro ? ' disabled' : '') + '>' +
                    (f ? '' : '<input class="form-control kps-in kps-kgin" type="text" inputmode="decimal" data-k="' + esc(p.kg) + '" value="' + esc(n(e[p.kg]) ? kg(n(e[p.kg])) : '') + '" placeholder="kg"' + (ro ? ' disabled' : '') + ' title="No crate weight in Settings: type the kg">') +
                    '<em data-ckg="' + esc(p.crates) + '" data-sofar="' + esc(s) + '"></em></label>';
            };
            var kgBox = function (w) {
                return '<label><span>' + esc(w.label) + ' (kg)</span><input class="form-control kps-in" type="text" inputmode="decimal" data-k="' + esc(w.kg) + '" value="' + esc(n(e[w.kg]) ? kg(n(e[w.kg])) : '') + '" placeholder="0"' + (ro ? ' disabled' : '') + '><em></em></label>';
            };
            return '<div class="kps-ecard" data-step="sort" data-kid="' + esc(row.batch.id) + '"><div class="kps-ech">' + code(row.batch) +
                '<span class="kps-muted">' + esc(row.batch.grower_name || '') + ' · washed ' + esc(cnt(st.washCrates)) + ' crates' + (st.washDone ? '' : ' (washing not finished)') + ' · sorted so far ' + esc(cnt(st.sortCrates - n(e.sound_crates) - n(e.butter_crates))) + ' crates</span>' +
                savedPill('sort', row, date) +
                closeBox('sort', row, date, ro) + '<label class="kps-done"><input type="checkbox" class="form-check-input kps-in" data-k="finished"' + (e.finished === true ? ' checked' : '') + (ro ? ' disabled' : '') + '> Sorting finished</label></div>' +
                '<div class="kps-sty">' + M_.SORT_STYLES.map(styleBox).join('') + '</div>' +
                '<div class="kps-grp">Into sorting and waste out</div><div class="kps-sty">' + M_.SORT_IN.map(styleBox).join('') + M_.SORT_WASTE.map(kgBox).join('') + '</div>' +
                '<div class="kps-calc" data-calc="1"></div>' +
                '<input class="form-control kps-in kps-note" type="text" data-k="notes" maxlength="500" value="' + esc(e.notes || '') + '" placeholder="Notes (optional)"' + (ro ? ' disabled' : '') + '></div>';
        }).join('');
        return secHead('sort', 'Closed washing days arrive here. They dry first, then are sorted into styles.') +
            C.tilesHtml([
                { label: 'Drying / waiting to be sorted', value: waiting.length + (waiting.length === 1 ? ' batch' : ' batches'), sub: cnt(notSorted) + ' crates washed, not yet sorted' },
                { label: 'Crates sorted in the period', value: cnt(sortedInPeriod), sub: 'across all styles' }
            ]) +
            sub('Drying', 'Washed batches waiting to be sorted') +
            '<div class="table-responsive kps-tw"><table class="table table-sm kps-log"><thead><tr><th>Batch</th><th>Last washed</th><th class="text-end">Crates washed</th><th class="text-end">Drying for</th><th>Status</th><th class="text-end">Sorted so far</th></tr></thead><tbody>' +
            (dry || '<tr><td colspan="6" class="kps-muted">Nothing drying. Batches appear here as soon as they have been washed.</td></tr>') + '</tbody></table></div>' +
            sub('Capture sorting for ' + fdate(date), 'One line per batch · crates per style · tick <b>Close day</b> to send it on to Packing · tick <b>Sorting finished</b> when the batch is done') +
            (cards || '<p class="kps-muted kps-empty">Nothing waiting. Batches appear here once a washing day has been closed.</p>') + saveBar('sort', rows);
    }

    // ------------------------------------------------------------------ Sound kernel packed (MacView packPanel)

    function packHtml() {
        var M_ = M(), C = T(), r = periodRange(), date = state.dates.pack, ed = canEdit(), today = todayIso();
        var pr = state.packRows || [];
        var byDay = {}, skAll = 0, ctnAll = 0;
        pr.forEach(function (p) { var d = String(p.day).slice(0, 10); byDay[d] = (byDay[d] || 0) + (+p.sk_kg || 0); skAll += +p.sk_kg || 0; ctnAll += +p.sk_cartons || 0; });
        var chartR = r.from === r.to ? C.weekOf(r.from) : r;
        var tg = window.KernelPackBudget ? KernelPackBudget.targets(chartR.from < r.from ? chartR.from : r.from, chartR.to > r.to ? chartR.to : r.to, state.budget) : {};
        var hasB = window.KernelPackBudget && KernelPackBudget.hasBudget(state.budget);
        var sumT = function (a, b) { var x = 0; for (var d = a; d <= b; d = C.addDays(d, 1)) x += tg[d] || 0; return x; };
        var end = r.to > today ? today : r.to, work = tg._work || C.workMap(null, r.from, r.to);
        var wd = C.sumWork(work, r.from, end), pT = sumT(r.from, r.to), pct = pT ? skAll / pT * 100 : null, hit = C.daysOnTarget(byDay, tg, r.from, r.to, today);
        var tiles = C.tilesHtml([
            { label: 'Packed in period', value: fkg(skAll), pct: pct, subHtml: pT ? 'Budget ' + C.esc(fkg(pT)) + ' · <b class="' + C.pctClass(pct) + '">' + C.esc(Math.round(pct)) + '%</b> · ' + C.esc(cnt(ctnAll)) + ' cartons' : C.esc((hasB ? '' : 'No packing budget in Budgets · ') + cnt(ctnAll) + ' cartons') },
            { label: 'Average per working day', value: fkg(wd ? skAll / wd : 0), sub: cnt(wd ? ctnAll / wd : 0) + ' cartons per day' + (wd && sumT(r.from, end) ? ' · target ' + fkg(sumT(r.from, end) / wd) : '') },
            { label: 'Days on target', value: hasB ? hit.hit + ' of ' + hit.of : '–', sub: 'working days at or above the daily target' }
        ]);
        var bars = C.buckets(chartR.from, chartR.to, today).map(function (b) {
            var v = 0, d;
            for (d = b.from; d <= b.to; d = C.addDays(d, 1)) v += byDay[d] || 0;
            var target = sumT(b.from, b.to);
            return { from: b.from, to: b.to, daily: b.daily, today: b.today, value: b.from > today ? 0 : v, target: target, label: b.daily ? String(parse(b.from).getDate()) : fdate(b.from),
                title: fdate(b.from) + ': ' + fkg(v) + (target ? ' · target ' + fkg(target) : '') };
        });
        var chart = C.chartHtml(bars, { title: 'Each day', legend: hasB ? 'Budget spread over working days' : 'No packing budget set in Budgets', fmt: function (v) { return _common.formatKg(Math.round(v), 0); } });
        var rows = captureRows('pack');
        var cards = rows.map(function (row) {
            var e = entryOf(row, 'pack', date) || {}, locked = approved(row.batch, row.detail), ro = !ed || locked, st = stats(row);
            var soFar = function (k) { return (row.detail.packing_data || []).filter(function (x) { return dayOf(x) !== date; }).reduce(function (a, x) { return a + n(x[k]); }, 0); };
            var box = function (s) {
                return '<label><span>' + esc(s.label) + '</span><input class="form-control kps-in" type="number" inputmode="numeric" min="0" step="1" data-k="' + esc(s.id) + '_cartons" value="' + esc(n(e[s.id + '_cartons']) || '') + '" placeholder="0"' + (ro ? ' disabled' : '') + '>' +
                    '<em data-ctn="' + esc(s.id) + '" data-sofar="' + esc(soFar(s.id + '_cartons')) + '"></em></label>';
            };
            return '<div class="kps-ecard" data-step="pack" data-kid="' + esc(row.batch.id) + '"><div class="kps-ech">' + code(row.batch) +
                '<span class="kps-muted">' + esc(row.batch.grower_name || '') + ' · sorted sound kernel ' + esc(fkg(st.sortSound)) + ' · packed so far ' + esc(cnt(st.packCartons - n(e.totals_cartons))) + ' cartons</span>' +
                (entryOf(row, 'pack', date) ? '<span class="kps-saved">Saved</span>' : '') +
                '<label class="kps-done"><input type="checkbox" class="form-check-input kps-in" data-k="finished"' + (e.finished === true ? ' checked' : '') + (ro ? ' disabled' : '') + '> Packing finished</label></div>' +
                '<div class="kps-grp">Sound kernel cartons (' + esc(kg(M_.KG_PER_CARTON)) + ' kg each)</div><div class="kps-sty">' + M_.PACK_STYLES.filter(function (s) { return s.group === 'sk'; }).map(box).join('') + '</div>' +
                '<div class="kps-grp">Butter kernel cartons</div><div class="kps-sty">' + M_.PACK_STYLES.filter(function (s) { return s.group === 'bt'; }).map(box).join('') + '</div>' +
                '<div class="kps-calc" data-calc="1"></div>' +
                (locked ? '<div class="kps-muted kps-lock"><i class="fas fa-lock me-1"></i>Job card approved: packing is locked here. Change it on the job card.</div>' : '') +
                '<input class="form-control kps-in kps-note" type="text" data-k="notes" maxlength="500" value="' + esc(e.notes || '') + '" placeholder="Notes (optional)"' + (ro ? ' disabled' : '') + '></div>';
        }).join('');
        // Packed log: per batch, grouped by day (get_packing_log, same figures as the Kernel dashboard).
        var SK = ['SP', '0', '1', '1S', '4L', '5', '6'];
        var used = SK.filter(function (s) { return pr.some(function (p) { return Number(p.by_style && p.by_style[s]); }); });
        var ncol = used.length + 5, lg = '', last = '';
        pr.slice().sort(function (a, b) { return String(b.day).localeCompare(String(a.day)) || String(a.batch_number).localeCompare(String(b.batch_number)); }).forEach(function (p, i, arr) {
            var d = String(p.day).slice(0, 10);
            if (d !== last) {
                var g = arr.filter(function (x) { return String(x.day).slice(0, 10) === d; });
                var gs = function (f) { return g.reduce(function (a, x) { return a + f(x); }, 0); };
                var dt = tg[d] || 0, gk = gs(function (x) { return +x.sk_kg || 0; });
                lg += '<tr class="kps-day"><td colspan="2">' + esc(longDay(d)) + (dt ? ' <span class="kps-tgt ' + C.pctClass(gk / dt * 100) + '">' + Math.round(gk / dt * 100) + '% of ' + esc(_common.formatKg(Math.round(dt), 0)) + ' kg</span>' : '') +
                    '</td><td class="text-end">' + esc(kg(gk)) + '</td><td class="text-end">' + esc(cnt(gs(function (x) { return +x.sk_cartons || 0; }))) + '</td>' +
                    used.map(function (s) { return '<td class="text-end">' + esc(kg(gs(function (x) { return Number(x.by_style && x.by_style[s]) || 0; }))) + '</td>'; }).join('') +
                    '<td class="text-end">' + esc(kg(gs(function (x) { return +x.bt_kg || 0; }))) + '</td></tr>';
                last = d;
            }
            lg += '<tr><td>' + esc(macBatchNo.format(p.batch_number || '')) + '</td><td>' + esc(p.supplier || '–') + '</td><td class="text-end"><b>' + esc(kg(+p.sk_kg || 0)) + '</b></td><td class="text-end">' + esc(cnt(p.sk_cartons)) + '</td>' +
                used.map(function (s) { var v = Number(p.by_style && p.by_style[s]) || 0; return '<td class="text-end' + (v ? '' : ' kps-z') + '">' + esc(kg(v)) + '</td>'; }).join('') +
                '<td class="text-end' + (+p.bt_kg ? '' : ' kps-z') + '">' + esc(kg(+p.bt_kg || 0)) + '</td></tr>';
        });
        return secHead('pack', 'Cartons of ' + esc(fkg(M_.KG_PER_CARTON)) + ' per style · totals add up across styles' + (hasB ? ' · budget from Budgets, spread over working days' : '')) +
            tiles + chart + sub('Capture packing for ' + fdate(date), 'One line per batch · cartons per style · tick <b>Packing finished</b> when the batch is done: saving sends it to the lab hold') +
            (cards || '<p class="kps-muted kps-empty">No batches waiting for packing. Batches appear here once a sorting day has been closed.</p>') + saveBar('pack', rows) +
            sub('Packed log', 'Per batch, grouped by day') +
            '<div class="table-responsive kps-tw"><table class="table table-sm kps-log"><thead><tr><th>Batch</th><th>Supplier</th><th class="text-end">Sound kernel kg</th><th class="text-end">Cartons</th>' +
            used.map(function (s) { return '<th class="text-end">' + esc(s) + ' kg</th>'; }).join('') + '<th class="text-end">Butter kg</th></tr></thead><tbody>' +
            (state.packRows === null ? '<tr><td colspan="' + ncol + '" class="kps-muted">The packed log is not available on this database yet.</td></tr>'
                : (lg || '<tr><td colspan="' + ncol + '" class="kps-muted">Nothing packed in this period.</td></tr>')) + '</tbody></table></div>';
    }

    // ------------------------------------------------------------------ reading + live maths

    function readCard($c) {
        var typed = {};
        $c.find('.kps-in[data-k]').each(function () { typed[this.getAttribute('data-k')] = this.type === 'checkbox' ? this.checked : this.value; });
        typed._bags = $c.find('.kps-sbin').map(function () { return M().num(this.value); }).get().filter(function (v) { return v != null && v > 0; });
        return typed;
    }

    function buildEntry(step, row, typed) {
        var M_ = M(), date = state.dates[step], ex = entryOf(row, step, date), e;
        if (step === 'wash') e = M_.buildWashing(ex, date, typed, state.factors);
        else if (step === 'sort') e = M_.buildSorting(ex, date, typed, state.factors);
        else e = M_.buildPacking(ex, date, typed);
        if (typeof enrichProductionStageCalculations === 'function') {
            var key = STEPS[step].dataKey, a = { cracking_data: null, washing_data: null, sorting_data: null, packing_data: null };
            a[key] = e;
            e = enrichProductionStageCalculations(a.cracking_data, a.washing_data, a.sorting_data, a.packing_data, row.detail && row.detail.wet_nis_received_kg)[key];
        }
        return e;
    }

    function recalc($c) {
        var step = $c.attr('data-step'), row = rowFor($c.attr('data-kid'));
        if (!row) return;
        var M_ = M(), typed = readCard($c), e = buildEntry(step, row, typed), $calc = $c.find('[data-calc]').empty();
        var allPairs = M_.WASH_PAIRS.concat(M_.SORT_IN, M_.SORT_STYLES);
        $c.find('[data-ckg]').each(function () {
            var cr = this.getAttribute('data-ckg'), p = allPairs.filter(function (x) { return x.crates === cr; })[0];
            var f = p && state.factors[p.key], c = M_.num(typed[cr]), so = Number(this.getAttribute('data-sofar')) || 0;
            var bits = [];
            if (this.hasAttribute('data-sofar') && so) bits.push('so far ' + cnt(so));
            if (f && c) bits.push('≈ ' + fkg(c * f));
            this.textContent = bits.join(' · ');
        });
        $c.find('[data-ctn]').each(function () {
            var c = M_.num(typed[this.getAttribute('data-ctn') + '_cartons']), so = Number(this.getAttribute('data-sofar')) || 0, bits = [];
            if (so) bits.push('so far ' + cnt(so));
            if (c) bits.push(fkg(c * M_.KG_PER_CARTON));
            this.textContent = bits.join(' · ');
        });
        if (step === 'wash') {
            var bags = typed._bags, bagKg = bags.reduce(function (a, v) { return a + v; }, 0);
            $c.find('.kps-sbt').text(bags.length ? bags.length + ' bag' + (bags.length === 1 ? '' : 's') + ' · ' + fkg(bagKg) : '');
            var i = n(e.qty_in), o = n(e.floater_qty) + n(e.sinker_qty), ws = bagKg + n(e.waste_shellfines) + n(e.waste_compost), v = o - i;
            var line = $('<div></div>');
            if (i || o) {
                line.append(document.createTextNode('≈ ')).append($('<b></b>').text(fkg(i))).append(document.createTextNode(' in → ')).append($('<b></b>').text(fkg(o))).append(document.createTextNode(' out'));
                if (i && o) line.append(document.createTextNode(' · variation ')).append($('<b></b>').addClass('kps-bal-' + M_.balanceClass(v, i)).text(sg(v) + ' kg (' + (v / i * 100).toFixed(1) + '%)'));
            }
            if (ws) line.append(document.createTextNode((i || o ? ' · ' : '') + 'waste ' + fkg(ws)));
            $calc.append(line);
            var mb = M_.washMassBalance(row.detail.cracking_data, row.detail.washing_data, state.dates.wash, e, bagKg);
            if (mb.crackedKg && (mb.inKg || mb.wasteKg)) {
                $calc.append($('<div class="kps-bal"></div>').append(document.createTextNode('Mass balance, all washing to date: ')).append($('<b></b>').text(fkg(mb.crackedKg)))
                    .append(document.createTextNode(' NIS cracked = kernel in ' + fkg(mb.inKg) + ' + waste ' + fkg(mb.wasteKg) + ' = '))
                    .append($('<b></b>').text(fkg(mb.accountedKg))).append(document.createTextNode(' accounted · '))
                    .append($('<b></b>').addClass('kps-bal-' + mb.cls).text((mb.unaccountedKg > 0 ? fkg(mb.unaccountedKg) + ' not yet accounted for' : mb.unaccountedKg < 0 ? fkg(-mb.unaccountedKg) + ' more than was cracked' : 'balances') + ' (' + mb.pct.toFixed(1) + '%)')));
            }
            $c.toggleClass('kps-warn', mb.over);
        } else if (step === 'sort') {
            $calc.text('Sound kernel ' + cnt(n(e.sound_crates)) + ' crates (' + fkg(n(e.sound_qty)) + ') · butter ' + cnt(n(e.butter_crates)) + ' crates (' + fkg(n(e.butter_qty)) + ')');
        } else {
            $calc.text('Sound kernel ' + cnt(n(e.sk_total_cartons)) + ' cartons (' + fkg(n(e.sk_total_qty)) + ') · butter ' + cnt(n(e.bt_total_cartons)) + ' cartons (' + fkg(n(e.bt_total_qty)) + ')');
        }
    }

    function updateCount(step) {
        var k = Object.keys(state.dirty[step]).length;
        $('[data-kps-count="' + step + '"]').text(k ? k + ' batch' + (k === 1 ? '' : 'es') + ' changed' : 'No changes yet');
    }
    function anyDirty() { return ['wash', 'sort', 'pack'].some(function (s) { return Object.keys(state.dirty[s]).length; }); }
    function confirmDiscard(step) {
        var dirty = step ? Object.keys(state.dirty[step]).length : anyDirty();
        if (!dirty) return Promise.resolve(true);
        return Swal.fire({ icon: 'question', title: 'Discard your changes?', text: 'Some batch cards have numbers that are not saved yet.', showCancelButton: true, confirmButtonText: 'Discard', cancelButtonText: 'Keep editing' })
            .then(function (x) { return !!x.isConfirmed; });
    }

    // ------------------------------------------------------------------ saving

    /**
     * Finish production for a batch whose packing is finished: the pop-up's Finish production (production_finished_at,
     * status qa, job card prefilled when empty), built from the batch as saved a moment ago.
     */
    function finishProduction(row) {
        var d = df(), P = typeof _modal_production_stages !== 'undefined' ? _modal_production_stages : null;
        var shelf = P && !P._shelfLifeReady && _common.loadKernelPipelineConfig
            ? Promise.resolve(_common.loadKernelPipelineConfig()).then(function () { P._shelfLifeReady = true; }).catch(function () {})
            : Promise.resolve();
        return shelf.then(function () { return d.getKernelBatchDetail(row.batch.id, null, true); }).then(function (fresh) {
            var jc = P && P.jobCardDataFromDetail ? P.jobCardDataFromDetail(row.batch.id, row.batch, fresh) : null;
            return d.upsertKernelProduction(row.batch.id, { finishProduction: true, jobCardData: jc });
        });
    }

    function save(step) {
        if (state.saving) return;
        if (!canEdit()) { Swal.fire('Not permitted', 'You do not have permission to edit production stages.', 'warning'); return; }
        var M_ = M(), d = df(), S = STEPS[step], date = state.dates[step], jobs = [];
        Object.keys(state.dirty[step]).forEach(function (kid) {
            var row = rowFor(kid), $c = $('#kpShiftEntry .kps-ecard[data-step="' + step + '"][data-kid="' + kid + '"]');
            if (!row || !$c.length || (step === 'pack' && approved(row.batch, row.detail))) return;
            var typed = readCard($c), e = buildEntry(step, row, typed), job = { row: row, typed: typed };
            var stored = entryOf(row, step, date);
            if (M_.hasData(e)) job.entry = e; else if (stored) job.entry = { date: date };
            if (step === 'wash') {
                var crackStored = M_.entryFor(row.detail.cracking_data, date);
                var oldBags = M_.shellBags(crackStored);
                if (JSON.stringify(oldBags) !== JSON.stringify(typed._bags)) {
                    var ce = M_.withShellBags(crackStored, date, typed._bags);
                    job.crack = M_.hasData(ce) ? ce : (crackStored ? { date: date } : null);
                    job.shellKg = typed._bags.reduce(function (a, v) { return a + v; }, 0);
                    job.shellWas = oldBags.length > 0;
                }
            }
            // MacView etPackDone: "Packing finished" sends the batch to the lab hold, i.e. finishes production.
            if (step === 'pack' && job.entry && job.entry.finished === true && !row.batch.production_finished_at) job.finish = true;
            if (job.entry || job.crack) jobs.push(job);
        });
        if (!jobs.length) { _common.showToastMessage('Nothing to save yet.', 'info'); return; }
        var empty = jobs.filter(function (j) {
            if (!j.finish) return false;
            var before = (j.row.detail.packing_data || []).filter(function (x) { return dayOf(x) !== date; }).reduce(function (a, x) { return a + n(x.totals_cartons); }, 0);
            return before + n(j.entry.totals_cartons) <= 0;
        });
        if (empty.length) {
            Swal.fire('Add packing first', 'Packing can only be finished once cartons are packed: ' + empty.map(function (j) { return esc(macBatchNo.format(j.row.batch.batch_number)); }).join(', ') + '.', 'warning');
            return;
        }

        var overs = step === 'wash' ? jobs.filter(function (j) {
            return M_.washMassBalance(j.row.detail.cracking_data, j.row.detail.washing_data, date, j.entry || null, j.typed._bags.reduce(function (a, v) { return a + v; }, 0)).over;
        }) : [];
        var first = overs.length ? Swal.fire({
            icon: 'warning', title: 'More than was cracked',
            html: 'Kernel into the bath plus waste is more than was cracked for <b>' + overs.map(function (j) { return esc(macBatchNo.format(j.row.batch.batch_number)); }).join(', ') +
                '</b>. Check the crate counts and waste weights. If cracking hasn’t been stopped and recorded yet, do that first.',
            showCancelButton: true, confirmButtonText: 'Save anyway', cancelButtonText: 'Go back and check'
        }).then(function (x) { return !!x.isConfirmed; }) : Promise.resolve(true);

        first.then(function (go) {
            if (!go) return null;
            state.saving = true;
            $('[data-kps-save="' + step + '"]').prop('disabled', true).text('Checking…');
            return Promise.all(jobs.map(function (j) {
                return Promise.resolve(d.getKernelBatchDetail(j.row.batch.id, null, true)).then(function (fresh) {
                    j.changed = (j.entry && !M_.sameEntry(M_.entryFor(fresh && fresh[S.dataKey], date), state.baseline[step][j.row.batch.id])) ||
                        (j.crack && !M_.sameEntry(M_.entryFor(fresh && fresh.cracking_data, date), state.baseline.crack[j.row.batch.id]));
                }).catch(function () { j.changed = false; });
            })).then(function () {
                var cf = jobs.filter(function (j) { return j.changed; });
                if (!cf.length) return jobs;
                return Swal.fire({
                    icon: 'warning', title: 'Someone else changed these',
                    html: 'Since this page loaded, someone saved ' + esc(fdate(date)) + ' for <b>' + cf.map(function (j) { return esc(macBatchNo.format(j.row.batch.batch_number)); }).join(', ') + '</b>. Keep their numbers, or overwrite them with yours?',
                    showDenyButton: true, showCancelButton: true, confirmButtonText: 'Keep theirs (save the rest)', denyButtonText: 'Overwrite with mine', cancelButtonText: 'Cancel'
                }).then(function (x) { return x.isConfirmed ? jobs.filter(function (j) { return !j.changed; }) : x.isDenied ? jobs : null; });
            }).then(function (list) {
                if (!list) return null;
                $('[data-kps-save="' + step + '"]').text('Saving…');
                var ok = [], failed = [], sent = [];
                return list.reduce(function (p, j) {
                    return p.then(function () {
                        var check = function (res) {
                            var inner = res && res.upsert_kernel_production ? res.upsert_kernel_production : res;
                            if (inner && inner.success === false) throw new Error(inner.error || 'Save failed');
                        };
                        var opts = { finishProduction: false };
                        var chain = Promise.resolve();
                        if (j.entry) { opts[S.optKey] = j.entry; chain = chain.then(function () { return d.upsertKernelProduction(j.row.batch.id, opts).then(check); }); }
                        if (j.crack) {
                            // Shell bags are the cracking sheet's own; book them into shell stock exactly as the pop-up does.
                            chain = chain.then(function () { return d.upsertKernelProduction(j.row.batch.id, { crackingData: j.crack, finishProduction: false }).then(check); })
                                .then(function () {
                                    if ((j.shellKg > 0 || j.shellWas) && d.autoCreateShellLotFromProduction) {
                                        return Promise.resolve(d.autoCreateShellLotFromProduction(j.row.batch.batch_number, j.shellKg, 'Shift entry', null, date)).catch(function () { /* non-blocking, as in the pop-up */ });
                                    }
                                });
                        }
                        if (j.finish) chain = chain.then(function () { return finishProduction(j.row).then(check); }).then(function () { sent.push(j); });
                        return chain.then(function () { ok.push(j); }).catch(function (e) { failed.push({ j: j, msg: (e && e.message) || 'Save failed' }); });
                    });
                }, Promise.resolve()).then(function () { return { ok: ok, failed: failed, sent: sent, skipped: jobs.length - list.length }; });
            });
        }).then(function (res) {
            state.saving = false;
            if (!res) { $('[data-kps-save="' + step + '"]').prop('disabled', false).text('Save for ' + fdate(date)); return; }
            var msg = res.ok.length + ' batch' + (res.ok.length === 1 ? '' : 'es') + ' saved for ' + fdate(date) + '.' + (res.skipped ? ' ' + res.skipped + ' left as the other person saved them.' : '') +
                (res.sent.length ? ' ' + res.sent.map(function (j) { return macBatchNo.format(j.row.batch.batch_number); }).join(', ') + ' sent to the lab hold (Packed, waiting for the lab).' : '');
            if (res.failed.length) Swal.fire('Some did not save', msg + '<br>Not saved: ' + res.failed.map(function (f) { return esc(macBatchNo.format(f.j.row.batch.batch_number)) + ' (' + esc(f.msg) + ')'; }).join(', '), 'error');
            else _common.showToastMessage(msg, 'success');
            var grid = typeof _kernelProductionGrid !== 'undefined' ? _kernelProductionGrid : null;
            return Promise.resolve(grid && grid.loadBatches ? grid.loadBatches(true) : null).then(load);
        }).catch(function (e) {
            state.saving = false;
            $('[data-kps-save="' + step + '"]').prop('disabled', false);
            Swal.fire('Error', (e && e.message) || 'Could not save.', 'error');
        });
    }

    // ------------------------------------------------------------------ events

    function markDirty($c) {
        var step = $c.attr('data-step');
        state.dirty[step][$c.attr('data-kid')] = true;
        $c.addClass('kps-dirty');
        recalc($c);
        updateCount(step);
    }

    function bind() {
        $(document).off('.kps');
        $(document).on('click.kps', '#kpShiftEntry [data-kps-period]', function () {
            var p = this.getAttribute('data-kps-period');
            if (p === state.period) return;
            confirmDiscard().then(function (ok) { if (ok) { state.period = p; load(); } });
        });
        $(document).on('change.kps', '#kpShiftEntry [data-kps-date]', function () {
            var step = this.getAttribute('data-kps-date'), v = this.value, el = this;
            if (!v || v === state.dates[step]) return;
            if (v > todayIso()) { el.value = state.dates[step]; return; }
            confirmDiscard(step).then(function (ok) {
                if (!ok) { el.value = state.dates[step]; return; }
                state.dates[step] = v; state.dirty[step] = {}; snapshot(); renderStep(step);
            });
        });
        $(document).on('input.kps change.kps', '#kpShiftEntry .kps-ecard .kps-in, #kpShiftEntry .kps-ecard .kps-sbin', function () { markDirty($(this).closest('.kps-ecard')); });
        // MacView asks "finished?" only when closing the day: finishing closes the day, reopening it un-finishes.
        $(document).on('change.kps', '#kpShiftEntry .kps-ecard [data-k="finished"], #kpShiftEntry .kps-ecard [data-k="closed"]', function () {
            var $c = $(this).closest('.kps-ecard'), k = this.getAttribute('data-k');
            if (k === 'finished' && this.checked) $c.find('[data-k="closed"]').prop('checked', true);
            if (k === 'closed' && !this.checked) $c.find('[data-k="finished"]').prop('checked', false);
        });
        $(document).on('click.kps', '#kpShiftEntry [data-kps-addbag]', function (e) {
            e.preventDefault();
            var $l = $(this).closest('.kps-sbl'), k = $l.find('.kps-sbb').length + 1;
            $('<span class="kps-sbb"></span>').append($('<i></i>').text(k)).append('<input class="form-control kps-sbin" type="text" inputmode="decimal" placeholder="kg">')
                .append('<button type="button" class="kps-sbx" data-kps-rmbag="1" title="Remove this bag">×</button>').insertBefore(this).find('input').trigger('focus');
        });
        $(document).on('click.kps', '#kpShiftEntry [data-kps-rmbag]', function (e) {
            e.preventDefault();
            var $l = $(this).closest('.kps-sbl'), $b = $(this).closest('.kps-sbb'), $c = $(this).closest('.kps-ecard');
            if ($l.find('.kps-sbb').length > 1) $b.remove(); else $b.find('input').val('');
            $l.find('.kps-sbb i').each(function (i) { $(this).text(i + 1); });
            markDirty($c);
        });
        $(document).on('click.kps', '#kpShiftEntry [data-kps-save]', function (e) { e.preventDefault(); save(this.getAttribute('data-kps-save')); });
        $(document).on('click.kps', '#kpShiftEntry [data-kps-editday]', function () {
            var step = this.getAttribute('data-kps-editday'), day = this.getAttribute('data-day');
            confirmDiscard(step).then(function (ok) {
                if (!ok) return;
                state.dates[step] = day; state.dirty[step] = {}; snapshot(); renderStep(step);
                var el = document.getElementById({ wash: 'kpsWash', sort: 'kpsSort', pack: 'kpsPack' }[step]);
                if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
            });
        });
    }

    return {
        /** Called by _kernelProductionGrid.setStep('wash' | 'sort' | 'pack'). Loads once per visit to the page. */
        show: function (step) {
            if (!window.KernelShiftMaths || !window.MacTargetChart) {
                $('#kpShiftEntry').html('<div class="mac-empty-state">This step needs a page refresh to load. Please refresh the page.</div>');
                return;
            }
            if (STEPS[step]) state.active = step;
            // The module HTML is re-injected on every visit, so an empty root means a fresh page: load again.
            if (state.loaded && $('#kpsWash').length) { applyActive(); return; }
            var t = todayIso();
            ['wash', 'sort', 'pack'].forEach(function (s) { if (!state.dates[s]) state.dates[s] = t; });
            bind();
            load();
        },
        /** Batches waiting at each step on its shift date, for the step strip. Empty until loaded. */
        counts: function () {
            if (!state.loaded) return {};
            return { wash: captureRows('wash').length, sort: captureRows('sort').length, pack: captureRows('pack').length };
        },
        /** True once the stage data has loaded on this visit. */
        // The module HTML is re-injected on every visit: data from an earlier visit does not count until show() reloads it.
        isLoaded: function () { return state.loaded && !state.loading && $('#kpsWash').length > 0; },
        /** Stage totals for one batch (stats(): cracked, washCrates, washDone, sortClosed, packCartons, ...), or null. */
        statsOf: function (kid) {
            var r = state.loaded ? rowFor(kid) : null;
            return r ? stats(r) : null;
        },
        _state: state,
        _buildEntry: buildEntry
    };
}());
