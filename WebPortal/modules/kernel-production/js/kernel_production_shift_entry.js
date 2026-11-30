/**
 * Kernel Production > Shift entry (MacView's per-step capture screens, Mike's spec M:1284-1398, M:2925-2945).
 *
 * Pick a step (Washing, Sorting & sizing, Packing) and a shift date: one card per batch in production, with the
 * same fields as that tab of the production pop-up, and a "finished" tick. Saving writes the SAME entry the
 * pop-up writes (kernel.<stage>_data, one entry per date) through the SAME upsert_kernel_production call, with
 * only that stage's payload set, so cracking and the other stages are never touched. No new table.
 *
 * Two people at once: before saving, each changed card re-reads its batch. If that batch-day changed since this
 * screen loaded (pop-up or another Shift entry), the user is warned and chooses to keep theirs or overwrite.
 * The pop-up itself is unchanged (it still saves last-write-wins).
 *
 * Does NOT approve job cards, release stock or move stages: packing is locked once a job card is approved
 * (the server already ignores packing then). Permission: kernel.production_stages.edit, checked at render time.
 */
var _kpShiftEntry = (function () {
    'use strict';

    var STEPS = {
        wash: { label: 'Washing', dataKey: 'washing_data', optKey: 'washingData', enrichKey: 'washing_data' },
        sort: { label: 'Sorting & sizing', dataKey: 'sorting_data', optKey: 'sortingData', enrichKey: 'sorting_data' },
        pack: { label: 'Packing', dataKey: 'packing_data', optKey: 'packingData', enrichKey: 'packing_data' }
    };

    var state = {
        step: 'wash',
        date: null,
        rows: [],          // [{ batch, detail, existing, locked, hiddenFinished }]
        hiddenCount: 0,
        baseline: {},      // kernel id -> stored entry for step+date when loaded
        factors: {},       // '<stage>.<crate_type>' -> kg per crate (Settings)
        dirty: {},         // kernel id -> true
        loading: false,
        saving: false,
        loadToken: 0
    };

    function M() { return window.KernelShiftMaths; }
    function df() { return (typeof _dataFunctions !== 'undefined' && _dataFunctions) ? _dataFunctions : (typeof dataFunctions !== 'undefined' ? dataFunctions : null); }
    function esc(s) { return _common.escapeHtml(String(s == null ? '' : s)); }
    function kg(n) { return _common.formatKg(n); }
    function canEdit() { return typeof hasAction !== 'function' || hasAction('kernel.production_stages.edit'); }
    function todayIso() {
        var d = new Date();
        return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    }
    function niceDate(iso) {
        var p = String(iso || '').split('-');
        var d = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
        if (isNaN(d.getTime())) return iso || '';
        return d.toLocaleDateString('en-ZA', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
    }
    function batchLabel(b) {
        return (typeof macBatchNo !== 'undefined' && macBatchNo.format) ? macBatchNo.format(b.batch_number || '') : (b.batch_number || '');
    }
    function isApproved(b, detail) {
        var d = df();
        if (d && d.isKernelJobcardApproved && (d.isKernelJobcardApproved(b) || d.isKernelJobcardApproved(detail))) return true;
        return !!((b && (b.jobcard_approved === true || b.has_jobcard_approved === true)) || (detail && detail.jobcard_approved === true));
    }
    function dirtyCount() { return Object.keys(state.dirty).length; }
    function confirmDiscard() {
        if (!dirtyCount()) return Promise.resolve(true);
        return Swal.fire({
            icon: 'question', title: 'Discard your changes?',
            text: dirtyCount() + ' batch card(s) have numbers that are not saved yet.',
            showCancelButton: true, confirmButtonText: 'Discard', cancelButtonText: 'Keep editing'
        }).then(function (r) { return !!r.isConfirmed; });
    }

    /** Last date this step was ticked finished for the batch (any day), '' if never. */
    function finishedOn(detail, dataKey) {
        var last = '';
        ((detail && detail[dataKey]) || []).forEach(function (e) {
            var d = e && e.date ? String(e.date).slice(0, 10) : '';
            if (e && e.finished === true && d > last) last = d;
        });
        return last;
    }
    function sumField(arr, keys, exceptDate) {
        var t = 0;
        (arr || []).forEach(function (e) {
            var d = e && e.date ? String(e.date).slice(0, 10) : '';
            if (exceptDate && d === exceptDate) return;
            keys.forEach(function (k) { t += M().num(e && e[k]) || 0; });
        });
        return t;
    }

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

    /** Batches on the board that are in production, plus any batch that already has this step on this date. */
    function load() {
        var grid = typeof _kernelProductionGrid !== 'undefined' ? _kernelProductionGrid : null;
        var d = df();
        var token = ++state.loadToken;
        state.loading = true;
        state.dirty = {};
        render();
        if (!grid || !d) { state.loading = false; render(); return Promise.resolve(); }
        var step = STEPS[state.step];
        var candidates = (grid.batches || []).filter(function (b) {
            var fv = grid.getBatchDisplayStatus ? grid.getBatchDisplayStatus(b).filterValue : '';
            return fv === 'in_production' || b.production_day_count > 0;
        });
        return Promise.all([loadFactors()].concat(candidates.map(function (b) {
            return Promise.resolve(d.getKernelBatchDetail(b.id, null, true)).then(function (detail) {
                return { batch: b, detail: detail };
            }).catch(function () { return { batch: b, detail: null }; });
        }))).then(function (res) {
            if (token !== state.loadToken) return;
            var rows = [], hidden = 0;
            res.slice(1).forEach(function (x) {
                if (!x.detail) return;
                var fv = grid.getBatchDisplayStatus ? grid.getBatchDisplayStatus(x.batch).filterValue : '';
                var existing = M().entryFor(x.detail[step.dataKey], state.date);
                var fin = finishedOn(x.detail, step.dataKey);
                if (!existing) {
                    if (fv !== 'in_production') return;
                    if (fin && fin < state.date) { hidden++; return; } // finished on an earlier shift (MacView hides these)
                }
                rows.push({
                    batch: x.batch, detail: x.detail, existing: existing,
                    locked: state.step === 'pack' && isApproved(x.batch, x.detail)
                });
            });
            rows.sort(function (a, b) { return String(a.batch.batch_number || '').localeCompare(String(b.batch.batch_number || '')); });
            state.rows = rows;
            state.hiddenCount = hidden;
            state.baseline = {};
            rows.forEach(function (r) { state.baseline[r.batch.id] = r.existing || null; });
            state.loading = false;
            render();
        }).catch(function (e) {
            state.loading = false;
            render();
            Swal.fire('Error', (e && e.message) || 'Could not load the batches for Shift entry.', 'error');
        });
    }

    // ---------------------------------------------------------------- rendering

    function val(entry, key) { return entry && entry[key] != null ? String(entry[key]) : ''; }
    function kgVal(entry, key) { var n = M().num(entry && entry[key]); return n == null ? '' : kg(n); }

    function cratesPair(p, entry, ro) {
        var f = state.factors[p.key];
        var crates = '<input type="number" inputmode="decimal" min="0" step="0.01" class="form-control form-control-sm kp-shift-in" data-k="' + esc(p.crates) + '" value="' + esc(val(entry, p.crates)) + '"' + (ro ? ' disabled' : '') + ' aria-label="' + esc(p.label) + ' crates">';
        var kgIn = '<input type="text" inputmode="decimal" class="form-control form-control-sm kp-shift-in kp-shift-kg' + (f ? ' kp-shift-auto' : '') + '" data-k="' + esc(p.kg) + '" value="' + esc(kgVal(entry, p.kg)) + '"' + (f || ro ? ' readonly tabindex="-1"' : '') + ' aria-label="' + esc(p.label) + ' kg">';
        return '<div class="kp-shift-f"><span class="kp-shift-l">' + esc(p.label) + '</span>' +
            '<div class="kp-shift-pair">' + crates + '<em>crates</em>' + kgIn + '<em>kg</em></div>' +
            '<small class="kp-shift-hint">' + (f ? '× ' + esc(kg(f)) + ' kg a crate <span class="ps-auto-pill">auto</span>' : 'type the kg (no crate weight in Settings)') + '</small></div>';
    }
    function kgField(w, entry, ro) {
        return '<div class="kp-shift-f"><span class="kp-shift-l">' + esc(w.label) + '</span>' +
            '<div class="kp-shift-pair"><input type="text" inputmode="decimal" class="form-control form-control-sm kp-shift-in kp-shift-kg" data-k="' + esc(w.kg) + '" value="' + esc(kgVal(entry, w.kg)) + '"' + (ro ? ' disabled' : '') + ' aria-label="' + esc(w.label) + ' kg"><em>kg</em></div></div>';
    }
    function cartonField(s, entry, ro) {
        return '<label class="kp-shift-sty"><span>' + esc(s.label) + '</span>' +
            '<input type="number" inputmode="numeric" min="0" step="1" class="form-control form-control-sm kp-shift-in" data-k="' + esc(s.id) + '_cartons" value="' + esc(val(entry, s.id + '_cartons')) + '" placeholder="0"' + (ro ? ' disabled' : '') + '>' +
            '<em class="kp-shift-ctnkg" data-kgof="' + esc(s.id) + '"></em></label>';
    }

    function contextLine(r) {
        var det = r.detail, date = state.date;
        if (state.step === 'wash') {
            var cracked = M().crackedTotal(det.cracking_data);
            var inSoFar = sumField(det.washing_data, ['qty_in'], date);
            return 'Cracked ' + kg(cracked) + ' kg · into the bath on other days ' + kg(inSoFar) + ' kg';
        }
        if (state.step === 'sort') {
            var washedOut = sumField(det.washing_data, ['floater_qty', 'sinker_qty']);
            var sorted = sumField(det.sorting_data, ['sound_qty', 'butter_qty'], date);
            return 'Washed out ' + kg(washedOut) + ' kg · sorted on other days ' + kg(sorted) + ' kg';
        }
        var sound = sumField(det.sorting_data, ['sound_qty']);
        var packed = sumField(det.packing_data, ['totals_cartons'], date);
        return 'Sorted sound kernel ' + kg(sound) + ' kg · packed on other days ' + _common.formatKg(packed, 0) + ' cartons';
    }

    function cardHtml(r) {
        var M_ = M(), e = r.existing, ro = !canEdit() || r.locked;
        var b = r.batch, id = esc(b.id);
        var fin = e && e.finished === true;
        var body = '';
        if (state.step === 'wash') {
            body = '<div class="kp-shift-grid">' + M_.WASH_PAIRS.map(function (p) { return cratesPair(p, e, ro); }).join('') +
                M_.WASH_WASTE.map(function (w) { return kgField(w, e, ro); }).join('') + '</div>' +
                '<div class="kp-shift-calc" data-calc="1"></div>';
        } else if (state.step === 'sort') {
            body = '<div class="kp-shift-grid">' + M_.SORT_IN.map(function (p) { return cratesPair(p, e, ro); }).join('') + '</div>' +
                '<div class="kp-shift-sub">Sound kernel and butter out, per style</div>' +
                '<div class="kp-shift-grid">' + M_.SORT_STYLES.map(function (p) { return cratesPair(p, e, ro); }).join('') + '</div>' +
                '<div class="kp-shift-grid">' + M_.SORT_WASTE.map(function (w) { return kgField(w, e, ro); }).join('') + '</div>' +
                '<div class="kp-shift-calc" data-calc="1"></div>';
        } else {
            body = '<div class="kp-shift-sub">Sound kernel cartons (' + esc(kg(M_.KG_PER_CARTON)) + ' kg each)</div>' +
                '<div class="kp-shift-stys">' + M_.PACK_STYLES.filter(function (s) { return s.group === 'sk'; }).map(function (s) { return cartonField(s, e, ro); }).join('') + '</div>' +
                '<div class="kp-shift-sub">Butter kernel cartons</div>' +
                '<div class="kp-shift-stys">' + M_.PACK_STYLES.filter(function (s) { return s.group === 'bt'; }).map(function (s) { return cartonField(s, e, ro); }).join('') + '</div>' +
                '<div class="kp-shift-calc" data-calc="1"></div>' +
                (r.locked ? '<div class="kp-shift-lock"><i class="fas fa-lock me-1"></i>Job card approved: packing is locked here. Change it on the job card.</div>' : '');
        }
        return '<div class="kp-shift-card" data-kid="' + id + '">' +
            '<div class="kp-shift-ch"><span class="mac-codelink kp-shift-code">' + esc(batchLabel(b)) + '</span>' +
            '<span class="kp-shift-meta">' + esc(b.grower_name || '') + ' · ' + esc(contextLine(r)) + '</span>' +
            (e ? '<span class="kp-shift-saved" title="This batch already has ' + esc(STEPS[state.step].label.toLowerCase()) + ' saved for this date">Saved</span>' : '') +
            '<label class="kp-shift-done"><input type="checkbox" class="form-check-input kp-shift-in" data-k="finished"' + (fin ? ' checked' : '') + (ro ? ' disabled' : '') + '> ' +
            esc(STEPS[state.step].label.replace(' & sizing', '')) + ' finished</label></div>' + body + '</div>';
    }

    function render() {
        var $root = $('#kpShiftEntry');
        if (!$root.length) return;
        var t = todayIso();
        var stepBtns = Object.keys(STEPS).map(function (k) {
            return '<button type="button" class="kp-shift-tab' + (k === state.step ? ' on' : '') + '" data-step="' + k + '">' + esc(STEPS[k].label) + '</button>';
        }).join('');
        var head = '<div class="card kp-shift-head"><div class="card-body">' +
            '<div class="kp-shift-top"><div><h2 class="kp-shift-h">Shift entry</h2>' +
            '<div class="kp-shift-sub0">One card per batch in production. Fill in the whole shift, then save once. Saves into the same production sheet as the pop-up.</div></div>' +
            '<label class="kp-shift-date">Shift date <input type="date" class="form-control form-control-sm" id="kpShiftDate" value="' + esc(state.date) + '" max="' + esc(t) + '"></label></div>' +
            '<div class="kp-shift-tabs" role="tablist">' + stepBtns + '</div></div></div>';
        if (state.loading) {
            $root.html(head + '<div class="mac-empty-state kp-shift-empty"><i class="fas fa-spinner fa-spin me-2"></i>Loading batches…</div>');
            return;
        }
        var cards = state.rows.map(cardHtml).join('');
        var hiddenNote = state.hiddenCount
            ? '<p class="kp-shift-note">' + esc(state.hiddenCount) + ' batch(es) already finished ' + esc(STEPS[state.step].label.toLowerCase()) + ' on an earlier shift are not shown.</p>' : '';
        var empty = '<div class="mac-empty-state kp-shift-empty">No batches in production for ' + esc(STEPS[state.step].label.toLowerCase()) + ' on ' + esc(niceDate(state.date)) + '.</div>';
        var save = canEdit() && state.rows.length
            ? '<div class="kp-shift-save"><span class="kp-shift-count" id="kpShiftCount"></span><button type="button" class="btn btn-primary" id="kpShiftSave"' + (state.saving ? ' disabled' : '') + '>Save ' + esc(STEPS[state.step].label.toLowerCase()) + ' for ' + esc(niceDate(state.date)) + '</button></div>'
            : '';
        $root.html(head + hiddenNote + (cards || empty) + save);
        $root.find('.kp-shift-card').each(function () { recalcCard($(this)); });
        updateCount();
    }

    function updateCount() {
        var n = dirtyCount();
        $('#kpShiftCount').text(n ? n + ' batch' + (n === 1 ? '' : 'es') + ' changed' : 'No changes yet');
    }

    // ---------------------------------------------------------------- reading + live maths

    function readCard($card) {
        var typed = {};
        $card.find('.kp-shift-in').each(function () {
            var k = this.getAttribute('data-k');
            typed[k] = this.type === 'checkbox' ? this.checked : this.value;
        });
        return typed;
    }

    function rowFor(kid) { return state.rows.filter(function (r) { return String(r.batch.id) === String(kid); })[0]; }

    function buildEntry(r, typed) {
        var M_ = M(), e;
        if (state.step === 'wash') e = M_.buildWashing(r.existing, state.date, typed, state.factors);
        else if (state.step === 'sort') e = M_.buildSorting(r.existing, state.date, typed, state.factors);
        else e = M_.buildPacking(r.existing, state.date, typed);
        // Same derived figures (recovery, totals) the pop-up adds before it saves.
        if (typeof enrichProductionStageCalculations === 'function') {
            var key = STEPS[state.step].enrichKey;
            var args = { cracking_data: null, washing_data: null, sorting_data: null, packing_data: null };
            args[key] = e;
            var out = enrichProductionStageCalculations(args.cracking_data, args.washing_data, args.sorting_data, args.packing_data, r.detail && r.detail.wet_nis_received_kg);
            e = out[key];
        }
        return e;
    }

    function recalcCard($card) {
        var r = rowFor($card.attr('data-kid'));
        if (!r) return;
        var typed = readCard($card);
        var M_ = M();
        // Auto kg from crate factors (display; the saved value is rebuilt the same way).
        $card.find('.kp-shift-auto').each(function () {
            var k = this.getAttribute('data-k');
            var pair = M_.WASH_PAIRS.concat(M_.SORT_IN, M_.SORT_STYLES).filter(function (p) { return p.kg === k; })[0];
            if (!pair) return;
            var c = M_.num(typed[pair.crates]);
            this.value = c == null ? '' : kg(c * state.factors[pair.key]);
        });
        var e = buildEntry(r, readCard($card));
        var $calc = $card.find('[data-calc]').empty();
        if (state.step === 'wash') {
            var bal = M_.washBalance(e);
            if (bal) {
                $calc.append($('<span></span>').addClass('kp-bal kp-bal-' + bal.cls).text(
                    'Mass balance ' + (bal.diffKg > 0 ? '+' : '') + kg(bal.diffKg) + ' kg (' + (bal.pct > 0 ? '+' : '') + bal.pct.toFixed(1) + '%)'))
                    .append($('<span></span>').text(' · ' + kg(bal.outKg) + ' kg out against ' + kg(bal.inKg) + ' kg in'));
            } else {
                $calc.append($('<span class="kp-shift-muted"></span>').text('Mass balance shows once kg in and out are filled in.'));
            }
            var chk = M_.bathCheck(r.detail.cracking_data, r.detail.washing_data, state.date, e);
            $card.toggleClass('kp-shift-warn', chk.over);
            if (chk.over) {
                $calc.append($('<div class="kp-bal kp-bal-bad"></div>').text(
                    'More than was cracked: into the bath plus waste comes to ' + kg(chk.accountedKg) + ' kg over all washing days, but only ' +
                    kg(chk.crackedKg) + ' kg has been cracked. Check the crate counts and waste weights.'));
            }
        } else if (state.step === 'sort') {
            $calc.text('Sound kernel ' + kg(M_.num(e.sound_qty) || 0) + ' kg (' + (M_.num(e.sound_crates) || 0) + ' crates) · butter ' +
                kg(M_.num(e.butter_qty) || 0) + ' kg (' + (M_.num(e.butter_crates) || 0) + ' crates)');
        } else {
            M_.PACK_STYLES.forEach(function (s) {
                var c = M_.num(typed[s.id + '_cartons']);
                $card.find('[data-kgof="' + s.id + '"]').text(c ? kg(c * M_.KG_PER_CARTON) + ' kg' : '');
            });
            $calc.text('Sound kernel ' + kg(M_.num(e.sk_total_qty) || 0) + ' kg (' + (M_.num(e.sk_total_cartons) || 0) + ' cartons) · butter ' +
                kg(M_.num(e.bt_total_qty) || 0) + ' kg (' + (M_.num(e.bt_total_cartons) || 0) + ' cartons)');
        }
    }

    // ---------------------------------------------------------------- saving

    function save() {
        if (state.saving) return;
        if (!canEdit()) { Swal.fire('Not permitted', 'You do not have permission to edit production stages.', 'warning'); return; }
        var d = df();
        var step = STEPS[state.step];
        var date = state.date;
        var jobs = [];
        Object.keys(state.dirty).forEach(function (kid) {
            var r = rowFor(kid);
            var $card = $('#kpShiftEntry .kp-shift-card[data-kid="' + kid + '"]');
            if (!r || r.locked || !$card.length) return;
            var e = buildEntry(r, readCard($card));
            if (!M().hasData(e)) {
                if (!r.existing) return;      // nothing typed, nothing stored
                e = { date: date };           // everything cleared: remove this day's entry (server rule)
            }
            jobs.push({ row: r, entry: e });
        });
        if (!jobs.length) { _common.showToastMessage('Nothing changed yet.', 'info'); return; }

        var overs = state.step === 'wash' ? jobs.filter(function (j) {
            return M().bathCheck(j.row.detail.cracking_data, j.row.detail.washing_data, date, j.entry).over;
        }) : [];
        var warnFirst = overs.length ? Swal.fire({
            icon: 'warning', title: 'These weights don’t add up',
            html: 'Kernel into the bath plus waste is more than was cracked for: <b>' + overs.map(function (j) { return esc(batchLabel(j.row.batch)); }).join(', ') +
                '</b>.<br>If cracking for these batches hasn’t been stopped and recorded yet, do that first.',
            showCancelButton: true, confirmButtonText: 'Save anyway', cancelButtonText: 'Go back and check'
        }).then(function (x) { return !!x.isConfirmed; }) : Promise.resolve(true);

        warnFirst.then(function (go) {
            if (!go) return;
            state.saving = true;
            $('#kpShiftSave').prop('disabled', true).text('Checking…');
            // Re-read each batch: warn if someone saved this batch-day since the screen loaded.
            return Promise.all(jobs.map(function (j) {
                return Promise.resolve(d.getKernelBatchDetail(j.row.batch.id, null, true)).then(function (fresh) {
                    j.changed = !M().sameEntry(M().entryFor(fresh && fresh[step.dataKey], date), state.baseline[j.row.batch.id]);
                }).catch(function () { j.changed = false; });
            })).then(function () {
                var conflicts = jobs.filter(function (j) { return j.changed; });
                if (!conflicts.length) return jobs;
                return Swal.fire({
                    icon: 'warning', title: 'Someone else changed these',
                    html: 'Since you opened this screen, ' + esc(step.label.toLowerCase()) + ' for ' + esc(niceDate(date)) + ' was saved by someone else for: <b>' +
                        conflicts.map(function (j) { return esc(batchLabel(j.row.batch)); }).join(', ') + '</b>.<br>Keep their numbers, or overwrite them with yours?',
                    showDenyButton: true, showCancelButton: true,
                    confirmButtonText: 'Keep theirs (save the rest)', denyButtonText: 'Overwrite with mine', cancelButtonText: 'Cancel'
                }).then(function (x) {
                    if (x.isConfirmed) return jobs.filter(function (j) { return !j.changed; });
                    if (x.isDenied) return jobs;
                    return null;
                });
            }).then(function (toSave) {
                if (!toSave) return null;
                $('#kpShiftSave').text('Saving…');
                var ok = [], failed = [];
                // One batch at a time, through the pop-up's own save call (only this step's payload is set).
                return toSave.reduce(function (p, j) {
                    return p.then(function () {
                        var opts = { finishProduction: false };
                        opts[step.optKey] = j.entry;
                        return d.upsertKernelProduction(j.row.batch.id, opts).then(function (res) {
                            var inner = (res && res.upsert_kernel_production) ? res.upsert_kernel_production : res;
                            if (inner && inner.success === false) throw new Error(inner.error || 'Save failed');
                            ok.push(j);
                        }).catch(function (e) { failed.push({ job: j, msg: (e && e.message) || 'Save failed' }); });
                    });
                }, Promise.resolve()).then(function () { return { ok: ok, failed: failed, skipped: jobs.length - toSave.length }; });
            });
        }).then(function (res) {
            state.saving = false;
            if (!res) { $('#kpShiftSave').prop('disabled', false).text('Save ' + step.label.toLowerCase() + ' for ' + niceDate(date)); return; }
            var msg = res.ok.length + ' batch' + (res.ok.length === 1 ? '' : 'es') + ' saved for ' + niceDate(date) + '.';
            if (res.skipped) msg += ' ' + res.skipped + ' left as the other person saved them.';
            if (res.failed.length) {
                Swal.fire('Some did not save', msg + '<br>Not saved: ' + res.failed.map(function (f) { return esc(batchLabel(f.job.row.batch)) + ' (' + esc(f.msg) + ')'; }).join(', '), 'error');
            } else {
                _common.showToastMessage(msg, 'success');
            }
            state.dirty = {};
            var grid = typeof _kernelProductionGrid !== 'undefined' ? _kernelProductionGrid : null;
            // Board status follows the save (first stage data moves a batch to In production), then reload the cards.
            return Promise.resolve(grid && grid.loadBatches ? grid.loadBatches(true) : null).then(load);
        }).catch(function (e) {
            state.saving = false;
            $('#kpShiftSave').prop('disabled', false);
            Swal.fire('Error', (e && e.message) || 'Could not save the shift.', 'error');
        });
    }

    // ---------------------------------------------------------------- events

    function bind() {
        $(document).off('.kpShift');
        $(document).on('click.kpShift', '#kpShiftEntry .kp-shift-tab', function () {
            var step = this.getAttribute('data-step');
            if (!STEPS[step] || step === state.step) return;
            confirmDiscard().then(function (ok) { if (ok) { state.step = step; load(); } });
        });
        $(document).on('change.kpShift', '#kpShiftDate', function () {
            var v = this.value, el = this;
            if (!v || v === state.date) return;
            if (v > todayIso()) { el.value = state.date; return; }
            confirmDiscard().then(function (ok) {
                if (ok) { state.date = v; load(); } else { el.value = state.date; }
            });
        });
        $(document).on('input.kpShift change.kpShift', '#kpShiftEntry .kp-shift-card .kp-shift-in', function () {
            var $card = $(this).closest('.kp-shift-card');
            state.dirty[$card.attr('data-kid')] = true;
            $card.addClass('kp-shift-dirty');
            recalcCard($card);
            updateCount();
        });
        $(document).on('click.kpShift', '#kpShiftSave', function (e) { e.preventDefault(); save(); });
    }

    return {
        /** Called by _kernelProductionGrid.toggleView('shift'). */
        show: function () {
            if (!window.KernelShiftMaths) {
                $('#kpShiftEntry').html('<div class="mac-empty-state">Shift entry needs a page refresh to load. Please refresh the page.</div>');
                return;
            }
            if (!state.date) state.date = todayIso();
            bind();
            load();
        },
        /** Test hooks. */
        _state: state,
        _buildEntry: buildEntry
    };
}());
