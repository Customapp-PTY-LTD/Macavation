/**
 * Kernel Production Grid Module
 * Loads batch table and wires on-screen buttons. Action buttons trigger their own JS modules.
 * Pattern: same as hatchability.js (return object, arrow functions, const scope = _module).
 */
/**
 * Run `run` once KernelBatchEdit exists, fetching js/kernel-batch-edit.js if this page never
 * loaded it. See the call site for why that happens (stale index.html in a long-lived SPA tab).
 */
function withKernelBatchEditDialog(run) {
    function ready() {
        return typeof KernelBatchEdit !== 'undefined' && KernelBatchEdit && KernelBatchEdit.prompt;
    }
    function fail() {
        if (typeof Swal !== 'undefined') {
            Swal.fire('Error', 'Edit is not available. Please refresh the page and try again.', 'error');
        }
    }
    if (ready()) { run(); return; }

    var existing = document.querySelector('script[data-mac-dialog="KernelBatchEdit"]');
    if (existing) {
        existing.addEventListener('load', function () { if (ready()) run(); else fail(); });
        existing.addEventListener('error', fail);
        return;
    }
    var el = document.createElement('script');
    el.src = 'js/kernel-batch-edit.js';
    el.setAttribute('data-mac-dialog', 'KernelBatchEdit');
    el.onload = function () { if (ready()) run(); else fail(); };
    el.onerror = function () {
        if (el.parentNode) el.parentNode.removeChild(el);
        fail();
    };
    document.head.appendChild(el);
}

var _kernelProductionGrid = function () {
    'use strict';

    // --- TEMPORARY: Role-based UI (hardcoded). To remove: delete this ROLE_FEATURE block and the "if (isKpDataAdmin)" branch in renderBatches (keep only the dropdown branch). ---
    const ROLE_FEATURE = {
        /** Role name that sees only the Production button instead of the full Actions dropdown. */
        KP_DATA_ADMIN_ROLE: 'KP Data Admin',
        /** Returns true if current user has role "KP Data Admin" (from localStorage user_info). */
        isKpDataAdmin: function () {
            try {
                const user = typeof localStorage !== 'undefined' && Session.get('user');
                if (!user) return false;
                return user.role_name === ROLE_FEATURE.KP_DATA_ADMIN_ROLE;
            } catch (e) {
                return false;
            }
        }
    };
    // --- End TEMPORARY role feature ---

    const delay = (ms) => {
        const end = Date.now() + ms;
        return new Promise((resolve) => {
            function tick() {
                if (Date.now() >= end) return resolve();
                requestAnimationFrame(tick);
            }
            requestAnimationFrame(tick);
        });
    };

    /** Convert status from snake_case to title case with spaces for display (e.g. in_production -> In Production). */
    const statusToTitleCase = (str) => {
        if (!str || typeof str !== 'string') return str || '';
        return str.split('_').map((part) =>
            part.charAt(0).toUpperCase() + part.slice(1).toLowerCase()
        ).join(' ');
    };

    const escapeHtml = (text) => {
        if (text == null || typeof text !== 'string') return '';
        return _common.escapeHtml(text);
    };

    const isJobcardApproved = (batch) => {
        if (typeof _dataFunctions !== 'undefined' && _dataFunctions.isKernelJobcardApproved) {
            return _dataFunctions.isKernelJobcardApproved(batch);
        }
        return !!(batch && (batch.has_jobcard_approved === true || batch.jobcard_approved === true));
    };

    const hasMeaningfulStageData = (data) => {
        if (!data || typeof data !== 'object') return false;
        for (const key in data) {
            if (!Object.prototype.hasOwnProperty.call(data, key) || key === 'date') continue;
            const val = data[key];
            if (typeof val === 'boolean') {
                if (val) return true;
                continue;
            }
            if (val == null) continue;
            if (typeof val === 'string') {
                if (val.trim() !== '') return true;
                continue;
            }
            return true;
        }
        return false;
    };

    const batchHasMeaningfulProductionData = (batch, detail) => {
        if (batch && batch._hasMeaningfulProductionData != null) return !!batch._hasMeaningfulProductionData;
        if (batch && batch.production_finished_at) return true;
        if (batch && batch.has_job_card) return true;
        const stageKeys = ['cracking_data', 'washing_data', 'sorting_data', 'packing_data'];
        return stageKeys.some((key) => {
            const arr = detail && Array.isArray(detail[key]) ? detail[key] : [];
            return arr.some((entry) => hasMeaningfulStageData(entry));
        });
    };

    /**
     * Derive display status — uses shared BatchStatus when available.
     */
    const getBatchDisplayStatus = (batch) => {
        if (typeof BatchStatus !== 'undefined') {
            return BatchStatus.getProductionKanbanStatus(batch, {
                hasProductionData: batchHasMeaningfulProductionData(batch)
            });
        }
        const hasProductionData = batchHasMeaningfulProductionData(batch) || !!batch._hasOpenSiloRun;
        const productionFinished = !!batch.production_finished_at;
        const hasEndSample = !!batch.has_qa;

        if (productionFinished && hasEndSample) return { label: 'Ready for stock', filterValue: 'release_ready' };
        if (productionFinished) return { label: 'Awaiting lab results', filterValue: 'awaiting_test' };
        if (hasProductionData) return { label: 'In production', filterValue: 'in_production' };
        return { label: 'Ready to crack', filterValue: 'awaiting_production' };
    };

    // ---- Positive release (migration 20261111090000) -------------------------------------------
    // batch._lab comes from get_kernel_positive_release (merged in loadBatches). No _lab = old behaviour.
    var _labCfg = null;
    function labPassed(batch) {
        var lab = batch && batch._lab;
        return !lab || lab.state === 'passed';
    }
    function labDay(iso) {
        if (!iso) return '';
        var p = String(iso).split('-');
        var d = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
        if (isNaN(d.getTime())) return String(iso);
        return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()] + ' ' + d.getDate() + ' ' +
            ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()];
    }
    /** One short line under the status: "Day 3 of 10 · due Fri 20 Nov" (red when late). Escaped. */
    function labNoteHtml(batch) {
        var lab = batch && batch._lab;
        if (!lab) return '';
        var esc = function (s) { return _common.escapeHtml(String(s == null ? '' : s)); };
        var test = Number(lab.test_number) > 1 ? 'Test ' + esc(lab.test_number) + ' · ' : '';
        var expected = _labCfg && _labCfg.expected_days ? Number(_labCfg.expected_days) : null;
        var unit = _labCfg && _labCfg.count === 'calendar' ? '' : ' working';
        var tip = expected ? ' title="Expected ' + esc(expected) + unit + ' days at the lab (Kernel Pipeline Settings)"' : '';
        if (lab.state === 'at_lab') {
            if (lab.days_at_lab == null) return '<div class="small text-muted">' + test + 'At the lab</div>';
            var line = test + 'Day ' + esc(lab.days_at_lab) + (expected ? ' of ' + esc(expected) : '');
            if (lab.is_late && expected) {
                return '<div class="small text-danger fw-semibold"' + tip + '>' + line + ' · ' + esc(Number(lab.days_at_lab) - expected) + ' days late</div>';
            }
            return '<div class="small text-muted"' + tip + '>' + line + (lab.due_on ? ' · due ' + esc(labDay(lab.due_on)) : '') + '</div>';
        }
        if (lab.state === 'failed') return '<div class="small text-danger">' + test + 'Failed a lab test. Send it for a retest.</div>';
        if (lab.state === 'needs_decision') return '<div class="small text-danger">' + test + 'Failed the retest. Reprocess or reject.</div>';
        if (lab.state === 'rejected') return '<div class="small text-danger">Rejected' + (lab.rejected_reason ? ': ' + esc(lab.rejected_reason) : '') + '</div>';
        if (lab.state === 'reprocessing') return '<div class="small text-muted">Reprocessing · test ' + esc(lab.test_number) + ' next</div>';
        return '';
    }
    function buildLabAction(batch) {
        var id = _common.escapeHtml(String(batch.id));
        var st = batch._lab && batch._lab.state;
        if (st === 'at_lab') {
            return '<button type="button" class="btn btn-sm btn-primary js-lab-results" data-batch-id="' + id + '"><i class="fas fa-flask me-1"></i>Enter lab results</button>';
        }
        if (st === 'failed') {
            return '<button type="button" class="btn btn-sm btn-warning js-lab-decision" data-decision="retest" data-batch-id="' + id + '"><i class="fas fa-redo me-1"></i>Send for retest</button>';
        }
        if (st === 'needs_decision') {
            return '<button type="button" class="btn btn-sm btn-primary js-lab-decision" data-decision="reprocess" data-batch-id="' + id + '"><i class="fas fa-recycle me-1"></i>Reprocess and test again</button>' +
                '<button type="button" class="btn btn-sm btn-outline-danger js-lab-decision" data-decision="reject" data-batch-id="' + id + '">Reject</button>';
        }
        return '<button type="button" class="btn btn-sm btn-outline-secondary js-end-sample-batch" data-batch-id="' + id + '"><i class="fas fa-flask me-1"></i>End sample</button>';
    }

    function buildPrimaryProductionAction(batch, displayStatus, canReleaseToStock, isJobCardApproved) {
        var id = batch.id;
        var fv = displayStatus.filterValue;
        // Lab results in, but not Passed yet: retest / reprocess / reject / enter results.
        if (fv === 'awaiting_test' && batch.has_qa && batch._lab && batch._lab.state !== 'passed') return buildLabAction(batch);
        if (fv === 'awaiting_test') {
            return '<button type="button" class="btn btn-sm btn-primary js-end-sample-batch" data-batch-id="' + id + '"><i class="fas fa-flask me-1"></i>End sample</button>';
        }
        if (fv === 'release_ready') {
            if (canReleaseToStock) {
                return '<button type="button" class="btn btn-sm btn-primary js-release-to-stock" data-batch-id="' + id + '" data-action-perm="kernel.release_to_stock"><i class="fas fa-warehouse me-1"></i>Transfer to stock</button>';
            }
            if (!isJobCardApproved) {
                return '<button type="button" class="btn btn-sm btn-primary js-job-card-batch" data-batch-id="' + id + '"><i class="fas fa-file-alt me-1"></i>Approve job card</button>';
            }
            return '<button type="button" class="btn btn-sm btn-outline-secondary js-release-to-stock-disabled" data-batch-id="' + id + '"><i class="fas fa-warehouse me-1"></i>Transfer to stock</button>';
        }
        if (fv === 'in_production') {
            return '<button type="button" class="btn btn-sm btn-primary js-production-batch" data-batch-id="' + id + '"><i class="fas fa-cogs me-1"></i>Production</button>';
        }
        return '<button type="button" class="btn btn-sm btn-primary js-production-batch" data-batch-id="' + id + '"><i class="fas fa-cogs me-1"></i>Start production</button>';
    }

    const PRODUCTION_STAGE_LABELS = {
        cracking_data: 'Cracking',
        washing_data: 'Washing',
        sorting_data: 'Sorting',
        packing_data: 'Packing'
    };

    const isoFromDate = (date) => {
        if (!(date instanceof Date) || isNaN(date.getTime())) return '';
        return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');
    };

    const parseIsoDate = (iso) => {
        if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(String(iso))) return null;
        const parts = String(iso).split('-');
        return new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
    };

    const formatMonthYear = (date) => {
        if (!(date instanceof Date) || isNaN(date.getTime())) return '';
        return date.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    };

    const formatDisplayDate = (iso) => {
        const date = parseIsoDate(iso);
        if (!date) return iso || '';
        return date.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
    };

    /**
     * "Sheet to finish" button for a batch whose silo runs reached the Cracking log but whose cracking sheet
     * has no shell bags for that day (get_unfinished_cracking_sheets). Opens the batch's production sheet.
     */
    const unfinishedSheetFlagHtml = (batch, days) => {
        if (!batch || !days || !days.length) return '';
        var title = 'Shell bags still to enter on the cracking sheet for: ' + days.map(function (d) {
            return formatDisplayDate(String(d.date).slice(0, 10));
        }).join(', ');
        return '<button type="button" class="btn btn-sm btn-danger py-0 px-2 js-production-batch kp-sheet-flag" data-batch-id="' + escapeHtml(String(batch.id)) +
            '" title="' + escapeHtml(title) + '"><i class="fas fa-circle-exclamation me-1"></i>Sheet to finish</button>';
    };

    const buildBatchProductionCalendarEntries = (batch, detail) => {
        const byDate = {};
        Object.keys(PRODUCTION_STAGE_LABELS).forEach((key) => {
            const arr = detail && Array.isArray(detail[key]) ? detail[key] : [];
            arr.forEach((entry) => {
                const iso = entry && entry.date ? String(entry.date).split('T')[0] : '';
                if (!iso || !hasMeaningfulStageData(entry)) return;
                if (!byDate[iso]) {
                    byDate[iso] = {
                        date: iso,
                        batchId: batch.id,
                        batchNumber: batch.batch_number || 'N/A',
                        growerName: batch.grower_name || 'N/A',
                        stages: []
                    };
                }
                if (byDate[iso].stages.indexOf(PRODUCTION_STAGE_LABELS[key]) === -1) {
                    byDate[iso].stages.push(PRODUCTION_STAGE_LABELS[key]);
                }
            });
        });
        return Object.keys(byDate).sort().map((iso) => {
            byDate[iso].stages.sort();
            return byDate[iso];
        });
    };

    const buildProductionCalendarIndex = (batches) => {
        const index = {};
        (batches || []).forEach((batch) => {
            (batch._productionCalendarEntries || []).forEach((entry) => {
                if (!index[entry.date]) index[entry.date] = [];
                index[entry.date].push(entry);
            });
        });
        Object.keys(index).forEach((iso) => {
            index[iso].sort((a, b) => String(a.batchNumber || '').localeCompare(String(b.batchNumber || '')));
        });
        return index;
    };

    // MacView's production steps, exactly (prodPanels / PT_TABS).
    const STEP_TABS = [
        ['crack', 'Cracking'],
        ['wash', 'Washing'],
        ['sort', 'Sorting & sizing'],
        ['pack', 'Packing'],
        ['reports', 'Reports']
    ];
    const STEP_PANE = { crack: 'crack', wash: 'shift', sort: 'shift', pack: 'shift', reports: 'reports' };
    // Layout choice (Henry, 9 Dec 2026): MacView (the step tabs), or one Board / Table of every batch along the whole
    // production journey, with the cracking screen on top (foldable). Remembered per browser.
    // Board is the default (Henry, 23 Dec 2026). New key so every browser starts on Board once: the old key held
    // 'steps' for everyone because each visit saved it.
    const VIEW_KEY = 'mac.kernelProduction.layout';
    const HIDE_CRACK_KEY = 'mac.kernelProduction.hideCracking';
    // Board columns (and the table's Stage), in the order a batch travels. Each batch sits in one: the stage it has reached.
    const FLOW_COLS = [
        ['ready', 'Ready to crack'],
        ['cracking', 'Cracking'],
        ['wash', 'Washing'],
        ['sort', 'Sorting'],
        ['pack', 'Packing'],
        ['lab', 'Waiting for the lab'],
        ['stock', 'Ready for stock']
    ];
    const FLOW_LABEL = {};
    FLOW_COLS.forEach((c) => { FLOW_LABEL[c[0]] = c[1]; });
    /** Stage totals for a batch from the shift entry (washing / sorting / packing days); {} until it has loaded. */
    const shiftStats = (id) => (typeof _kpShiftEntry !== 'undefined' && _kpShiftEntry.statsOf) ? (_kpShiftEntry.statsOf(id) || {}) : {};
    const shiftLoaded = () => typeof _kpShiftEntry !== 'undefined' && _kpShiftEntry.isLoaded && _kpShiftEntry.isLoaded();
    /**
     * The board column a batch sits in (the furthest stage it has reached), or null when it is not in production.
     * Washing starts with the first washing figures; sorting once a washing day is closed (crates sent on) or sorting
     * has figures; packing once a sorting day is closed or cartons are packed, as MacView's step lists move them.
     */
    const flowColumn = (batch) => {
        const fv = getBatchDisplayStatus(batch).filterValue;
        if (fv === 'awaiting_production') return 'ready';
        if (fv === 'awaiting_test') return 'lab';
        if (fv === 'release_ready') return 'stock';
        if (fv !== 'in_production') return null;
        const st = shiftStats(batch.id);
        if (st.packCartons > 0 || st.sortClosed > 0 || st.sortDone) return 'pack';
        if (st.sortCrates > 0 || st.sortSound > 0 || st.washOutClosed > 0 || st.washDone) return 'sort';
        if (st.washCrates > 0 || st.washIn > 0) return 'wash';
        return 'cracking';
    };
    const crackHidden = () => { try { return localStorage.getItem(HIDE_CRACK_KEY) === '1'; } catch (e) { return false; } };
    const VIEWS = ['steps', 'kanban', 'table'];
    const savedView = () => {
        try { const v = localStorage.getItem(VIEW_KEY); return VIEWS.indexOf(v) >= 0 ? v : 'kanban'; } catch (e) { return 'kanban'; }
    };

    return {
        batches: [],
        filteredBatches: [],
        searchDebounceToken: 0,
        /** The production step on screen (MacView's PT.tab). */
        step: 'crack',
        /** Layout on screen: 'kanban' (Board, the default), 'table', or 'steps' (MacView's step tabs). */
        view: 'kanban',
        /** Old flow: only show batches that are in Release ready and have an approved job card. */
        approvedJobcardsOnly: false,
        productionCalendarMonth: null,
        selectedProductionCalendarDate: null,
        productionCalendarEntriesByDate: {},
        /** kernel id -> [{ date, kg }] cracking-sheet days still missing shell bags. */
        unfinishedSheetsByKernel: {},

        /** Same derived status as in the grid table (for use by batch history modal etc.). */
        getBatchDisplayStatus: getBatchDisplayStatus,

        init: () => {
            const scope = _kernelProductionGrid;
            if (typeof BatchStatus !== 'undefined') BatchStatus.applyModuleSubtitle('kernel-production-grid');
            // "Open Production" from another screen carries a batch number: there is no search box any more, so open
            // Packing (its lab and stock list is where the handed-off batches wait) and pick the batch out.
            var pending = typeof HandoffDialog !== 'undefined' ? HandoffDialog.applyPendingSearchForRoute('kernel-production-grid') : null;
            scope.focusSearch = pending && pending.search ? String(pending.search) : null;
            scope.view = savedView();
            scope.approvedJobcardsOnly = false;
            if (scope.focusSearch) {
                scope.step = 'pack';
                if (scope.view !== 'steps') { $('#searchBatchesInput').val(scope.focusSearch); scope.focusSearch = null; }
            }
            if (typeof _app !== 'undefined' && typeof _app.checkSession === 'function' && !_app.checkSession()) {
                return;
            }
            console.log('[Kernel Production] Initializing grid...');
            scope.bindEvents();
            // Cracking card at the top of the page (kernel_production_cracking.js), as on MacView's Production.
            if (typeof _kpCracking !== 'undefined' && _kpCracking.init) _kpCracking.init();
            scope.setView(scope.view);
            // My Day "Count into stock" task opens the count sheet for its batch (migration 20261119090000).
            var handoff = (typeof _appRouter !== 'undefined' && _appRouter.takeHandoff) ? _appRouter.takeHandoff('kernel-production-grid') : null;
            Promise.resolve(scope.loadBatches()).then(function () {
                if (!handoff || !handoff.transferKernelId) return;
                if (typeof hasAction === 'function' && !hasAction('kernel.release_to_stock')) {
                    Swal.fire('Not permitted', 'You do not have permission to transfer batches to stock.', 'warning');
                    return;
                }
                if (typeof _kernelProductionBatchActions !== 'undefined' && _kernelProductionBatchActions.releaseBatchToStock) {
                    _kernelProductionBatchActions.releaseBatchToStock(handoff.transferKernelId);
                }
            });
            // Modal pattern: load modal content into empty containers, then init child modules (they bind to modal DOM)
            const loadPromises = [];
            $('.modal[route-name]').each((index, el) => {
                const routeName = $(el).attr('route-name');
                const elementSelector = '#' + $(el).attr('id');
                if (routeName && elementSelector && typeof _appRouter !== 'undefined' && _appRouter.loadContent) {
                    loadPromises.push(_appRouter.loadContent({ routeName, elementSelector }));
                }
            });
            Promise.all(loadPromises).then(() => {
                if (typeof _modal_production_stages !== 'undefined' && _modal_production_stages.init) _modal_production_stages.init();
                if (typeof _modal_kernel_job_card !== 'undefined' && _modal_kernel_job_card.init) _modal_kernel_job_card.init();
                if (typeof _modal_end_sample !== 'undefined' && _modal_end_sample.init) _modal_end_sample.init();
                if (typeof _kernelProductionBatchActions !== 'undefined' && _kernelProductionBatchActions.init) _kernelProductionBatchActions.init();
            }).catch((err) => {
                console.error('[Kernel Production] Error loading modals:', err);
                if (typeof _modal_production_stages !== 'undefined' && _modal_production_stages.init) _modal_production_stages.init();
                if (typeof _modal_kernel_job_card !== 'undefined' && _modal_kernel_job_card.init) _modal_kernel_job_card.init();
                if (typeof _modal_end_sample !== 'undefined' && _modal_end_sample.init) _modal_end_sample.init();
                if (typeof _kernelProductionBatchActions !== 'undefined' && _kernelProductionBatchActions.init) _kernelProductionBatchActions.init();
            });
        },

        bindEvents: () => {
            const scope = _kernelProductionGrid;
            $('#exportBatchesBtn').off('click').on('click', (e) => {
                e.preventDefault();
                scope.exportBatches();
            });
            $(document).on('click', '.js-production-batch', function (e) {
                e.preventDefault();
                e.stopPropagation();
                const batchId = $(this).data('batch-id');
                if (typeof _modal_production_stages === 'undefined') {
                    if (typeof Swal !== 'undefined') Swal.fire('Error', 'Production modal not loaded. Please refresh the page.', 'error');
                    return;
                }
                if (!batchId) {
                    if (typeof Swal !== 'undefined') Swal.fire('Error', 'Batch not found.', 'error');
                    return;
                }
                if (typeof _modal_production_stages.init === 'function') _modal_production_stages.init();
                if (_modal_production_stages.showProductionStagesModalForBatch) {
                    _modal_production_stages.showProductionStagesModalForBatch(batchId);
                }
            });
            $(document).on('click', '.js-end-sample-batch', function (e) {
                e.preventDefault();
                e.stopPropagation();
                const batchId = $(this).data('batch-id');
                if (!batchId) return;
                var batch = typeof _kernelProductionGrid !== 'undefined' && _kernelProductionGrid.getBatch ? _kernelProductionGrid.getBatch(batchId) : null;
                if (batch && batch.has_qa && typeof _modal_end_sample_view !== 'undefined' && _modal_end_sample_view.show) {
                    _modal_end_sample_view.show(batchId);
                } else if (typeof _modal_end_sample !== 'undefined' && _modal_end_sample.show) {
                    _modal_end_sample.show(batchId);
                }
            });
            $(document).on('click', '.js-release-to-stock', function (e) {
                e.preventDefault();
                e.stopPropagation();
                if (typeof hasAction === 'function' && !hasAction('kernel.release_to_stock')) {
                    if (typeof Swal !== 'undefined') {
                        Swal.fire('Not permitted', 'You do not have permission to release batches to stock.', 'warning');
                    }
                    return;
                }
                const batchId = $(this).data('batch-id');
                if (batchId && typeof _kernelProductionBatchActions !== 'undefined' && _kernelProductionBatchActions.releaseBatchToStock) {
                    _kernelProductionBatchActions.releaseBatchToStock(batchId);
                }
            });
            $(document).on('click', '.js-archive-batch', function (e) {
                e.preventDefault();
                const batchId = $(this).data('batch-id');
                if (batchId && typeof _kernelProductionBatchActions !== 'undefined' && _kernelProductionBatchActions.archiveBatch) {
                    _kernelProductionBatchActions.archiveBatch(batchId);
                }
            });
            $(document).on('click', '.js-edit-batch', function (e) {
                e.preventDefault();
                e.stopPropagation();
                const scope = _kernelProductionGrid;
                const batchId = $(this).data('batch-id');
                if (!batchId) return;
                // Fetch the dialog if this page predates it. A tab opened before a deploy keeps the
                // old index.html — and therefore the old <script> tags — while the router swaps in
                // fresh module JS like this file, so the Edit button can exist while its global does
                // not. Deliberately duplicated from batch_journey_grid.js rather than shared: any
                // shared home would itself be an index.html script tag, i.e. equally stale.
                withKernelBatchEditDialog(function () {
                    KernelBatchEdit.prompt(scope.getBatch(batchId), {
                        onSaved: function () { scope.loadBatches(true); }
                    });
                });
            });
            // Positive release actions.
            $(document).on('click', '.js-lab-results', function (e) {
                e.preventDefault();
                var batchId = $(this).data('batch-id');
                if (batchId && typeof _modal_end_sample !== 'undefined' && _modal_end_sample.show) _modal_end_sample.show(batchId);
            });
            $(document).on('click', '.js-lab-decision', async function (e) {
                e.preventDefault();
                var $btn = $(this);
                var batchId = $btn.data('batch-id');
                var decision = String($btn.data('decision') || '');
                var batch = _kernelProductionGrid.getBatch ? _kernelProductionGrid.getBatch(batchId) : null;
                var bn = batch ? macBatchNo.format(batch.batch_number || '') : '';
                if (typeof Swal === 'undefined' || !batchId) return;
                var reason = null;
                if (decision === 'retest') {
                    var r1 = await Swal.fire({ icon: 'question', title: 'Send ' + bn + ' for a retest?',
                        text: 'The failed test goes back to Waiting and the day count starts again from today. Enter the retest result on the End sample when it comes back.',
                        showCancelButton: true, confirmButtonText: 'Send for retest' });
                    if (!r1.isConfirmed) return;
                } else if (decision === 'reprocess') {
                    var r2 = await Swal.fire({ icon: 'question', title: 'Reprocess ' + bn + '?',
                        text: 'The batch goes back into production with the same batch number. When it is packed again it needs a new End sample and lab test. Earlier results are kept.',
                        showCancelButton: true, confirmButtonText: 'Reprocess' });
                    if (!r2.isConfirmed) return;
                } else if (decision === 'reject') {
                    var r3 = await Swal.fire({ icon: 'warning', title: 'Reject ' + bn + '?',
                        text: 'The batch can then never be released to stock. Say why:',
                        input: 'text', inputPlaceholder: 'Reason', showCancelButton: true, confirmButtonText: 'Reject batch', confirmButtonColor: '#dc3545',
                        inputValidator: function (v) { return (v && v.trim()) ? null : 'Give a reason.'; } });
                    if (!r3.isConfirmed) return;
                    reason = String(r3.value || '').trim();
                } else {
                    return;
                }
                $btn.prop('disabled', true);
                try {
                    var res = await _dataFunctions.recordKernelLabDecision(batchId, decision, reason);
                    if (!res || res.success === false) throw new Error((res && res.error) || 'Could not save.');
                    if (_common.showSuccessToast) _common.showSuccessToast(decision === 'retest' ? 'Sent for retest.' : decision === 'reprocess' ? 'Back in production for reprocessing.' : 'Batch rejected.');
                    _kernelProductionGrid.loadBatches(true);
                } catch (err) {
                    Swal.fire('Not saved', (err && err.message) || 'Could not save.', 'error');
                    $btn.prop('disabled', false);
                }
            });
            $(document).on('click', '.js-release-to-stock-disabled', function (e) {
                e.preventDefault();
                e.stopPropagation();
                if (typeof Swal === 'undefined') return;
                var batchId = $(this).data('batch-id');
                var batch = batchId && typeof _kernelProductionGrid !== 'undefined' && _kernelProductionGrid.getBatch
                    ? _kernelProductionGrid.getBatch(batchId) : null;
                var releaseReadyColumn = !!(batch && batch.production_finished_at && batch.has_qa);
                var jobOk = isJobcardApproved(batch);
                var labMsg = batch && batch._lab && batch._lab.state !== 'passed' && batch._lab.state !== 'reprocessing'
                    ? (batch._lab.state === 'at_lab'
                        ? 'This batch is still at the lab. Enter the lab results as Passed on the End sample before releasing it to stock.'
                        : batch._lab.state === 'rejected'
                            ? 'This batch was rejected after its lab tests and cannot be released to stock.'
                            : 'This batch failed a lab test. Send it for a retest or reprocess it first.')
                    : null;
                var text = labMsg ? labMsg : (releaseReadyColumn && !jobOk)
                    ? 'This batch is release-ready, but the Job Card must be approved before you can count it into stock.'
                    : 'Complete Production, then complete End sample for this batch. Transfer to stock will become available when the batch is release-ready or completed.';
                Swal.fire({ icon: 'info', title: 'Transfer to stock', text: text });
            });
            $(document).on('click', '.js-batch-history', function (e) {
                e.preventDefault();
                const batchId = $(this).data('batch-id');
                if (batchId && typeof _modal_batch_history !== 'undefined' && _modal_batch_history.show) {
                    _modal_batch_history.show(batchId);
                }
            });
            $(document).on('click', '.js-batch-summary', function (e) {
                e.preventDefault();
                e.stopPropagation();
                const batchId = $(this).data('batch-id');
                if (batchId && typeof _modal_production_stages !== 'undefined' && _modal_production_stages.showBatchSummaryForBatch) {
                    _modal_production_stages.showBatchSummaryForBatch(batchId);
                }
            });
            $(document).on('click', '.js-job-card-batch', function (e) {
                e.preventDefault();
                e.stopPropagation();
                const batchId = $(this).data('batch-id');
                if (!batchId) return;
                // Job card is always editable; open edit modal every time
                if (typeof _modal_kernel_job_card !== 'undefined' && _modal_kernel_job_card.showJobCardModalForBatch) {
                    _modal_kernel_job_card.showJobCardModalForBatch(batchId);
                }
            });
            // Step strip (MacView's .pt-bar).
            $(document).off('click.kpstep').on('click.kpstep', '#kpStepBar [data-kp-step]', function (e) {
                e.preventDefault();
                _kernelProductionGrid.setStep(this.getAttribute('data-kp-step'));
            });
            // Layout switch: Steps (MacView) / Board / Table.
            $(document).off('click.kpview').on('click.kpview', '[data-kp-view]', function (e) {
                e.preventDefault();
                _kernelProductionGrid.setView(this.getAttribute('data-kp-view'));
            });
            // Board / Table: fold the cracking screen away (remembered).
            $(document).off('click.kpcrk').on('click.kpcrk', '#kpCrackToggle', function (e) {
                e.preventDefault();
                try { localStorage.setItem(HIDE_CRACK_KEY, crackHidden() ? '0' : '1'); } catch (err) { /* not remembered */ }
                _kernelProductionGrid.setStep(_kernelProductionGrid.step);
            });
            // Old flow: search, status filter, approved job cards, clear.
            $('#searchBatchesInput').on('input', () => {
                const token = ++scope.searchDebounceToken;
                (async () => {
                    await delay(300);
                    if (token === scope.searchDebounceToken) scope.filterBatches();
                })();
            });
            $('#filterBatchStatus').on('change', () => scope.filterBatches());
            $('#kpApprovedJobcardsFilter').on('change', function () {
                scope.approvedJobcardsOnly = !!this.checked;
                scope.filterBatches();
            });
            $('#clearBatchFiltersBtn').on('click', () => {
                $('#searchBatchesInput').val('');
                $('#filterBatchStatus').val('');
                $('#kpApprovedJobcardsFilter').prop('checked', false);
                scope.approvedJobcardsOnly = false;
                scope.filterBatches();
            });
            // Old flow: table row and board card open the batch history (not the action buttons / menus).
            $(document).off('click.kprow').on('click.kprow', '#batchesTableBody tr.js-batch-row', function (e) {
                if ($(e.target).closest('.dropdown').length || $(e.target).closest('button, .btn').length) return;
                const batchId = $(this).data('batch-id');
                if (batchId && typeof _modal_batch_history !== 'undefined' && _modal_batch_history.show) _modal_batch_history.show(batchId);
            });
            $(document).off('click.kpcard').on('click.kpcard', '#kpKanbanBoard .kanban-card', function (e) {
                if ($(e.target).closest('.kanban-card-actions, .dropdown, button, .btn, a').length) return;
                const batchId = $(this).data('batch-id');
                if (batchId && typeof _modal_batch_history !== 'undefined' && _modal_batch_history.show) _modal_batch_history.show(batchId);
            });
            // Packing lab/stock row: click the batch code for its history.
            $(document).off('click.kplab').on('click.kplab', '#kpLabBody .js-batch-history-code', function (e) {
                e.preventDefault();
                const batchId = $(this).data('batch-id');
                if (batchId && typeof _modal_batch_history !== 'undefined' && _modal_batch_history.show) _modal_batch_history.show(batchId);
            });
            $('#kpProductionCalendarPrevBtn').off('click').on('click', function () {
                _kernelProductionGrid.shiftProductionCalendarMonth(-1);
            });
            $('#kpProductionCalendarNextBtn').off('click').on('click', function () {
                _kernelProductionGrid.shiftProductionCalendarMonth(1);
            });
            if (typeof initMacSectionCollapses === 'function') {
                initMacSectionCollapses(document.querySelector('.module-content'));
            }
            $(document).on('click', '#kpProductionCalendarGrid .kp-production-calendar-day', function () {
                var iso = $(this).attr('data-iso');
                if (!iso) return;
                var date = parseIsoDate(iso);
                if (date) _kernelProductionGrid.productionCalendarMonth = new Date(date.getFullYear(), date.getMonth(), 1);
                _kernelProductionGrid.selectedProductionCalendarDate = iso;
                _kernelProductionGrid.renderProductionCalendar();
            });
        },

        /** Pick the layout: MacView ('steps', the step tabs) or one Board / Table of every batch. */
        setView: (view) => {
            const scope = _kernelProductionGrid;
            if (VIEWS.indexOf(view) < 0) view = 'kanban';
            scope.view = view;
            try { localStorage.setItem(VIEW_KEY, view); } catch (e) { /* private mode: just not remembered */ }
            $('[data-kp-view]').each(function () { $(this).toggleClass('active', this.getAttribute('data-kp-view') === view); });
            if (view === 'steps') {
                // The board's filters do not apply to MacView's screens; the calendar goes back to every batch.
                scope.filteredBatches = scope.batches;
                scope.renderProductionCalendar();
            }
            scope.setStep(scope.step || 'crack');
        },

        /** Redraw whatever is on screen after the batches change. */
        refreshView: () => {
            const scope = _kernelProductionGrid;
            scope.renderStepBar();
            if (scope.view === 'steps') {
                if (scope.step === 'pack') scope.renderLab();
            } else {
                scope.filterBatches();
            }
        },

        /** The shift entry has (re)loaded its stage data: recount the tabs, and redraw the board / table. */
        onShiftData: () => {
            const scope = _kernelProductionGrid;
            scope.renderStepBar();
            if (scope.view !== 'steps') scope.filterBatches();
        },

        /**
         * MacView: the step tabs, one step on screen. Board / Table: no tabs; the cracking screen on top (unless folded
         * away) and every batch below. scope.step is kept, so going back to MacView returns to the same tab.
         */
        setStep: (step) => {
            const scope = _kernelProductionGrid;
            if (!STEP_PANE[step]) step = 'crack';
            scope.step = step;
            const mac = scope.view === 'steps';
            const hideCrack = crackHidden();
            $('#kpStepBar').toggle(mac);
            $('#kpCrackToggle').toggle(!mac).html(hideCrack
                ? '<i class="fas fa-chevron-down me-1"></i>Show cracking'
                : '<i class="fas fa-chevron-up me-1"></i>Hide cracking');
            $('#kpOldFlow').toggle(!mac);
            const pane = mac ? STEP_PANE[step] : (hideCrack ? null : 'crack');
            $('.kp-pane').each(function () { $(this).toggle(this.getAttribute('data-kp-pane') === pane); });
            // The shift entry also feeds the board (which stage each batch has reached), so it loads either way.
            if (typeof _kpShiftEntry !== 'undefined' && _kpShiftEntry.show && ((mac && pane === 'shift') || (!mac && !shiftLoaded() && !(_kpShiftEntry._state && _kpShiftEntry._state.loading)))) _kpShiftEntry.show(step);
            if (mac && pane === 'reports' && typeof _kpReports !== 'undefined' && _kpReports.show) _kpReports.show();
            $('#kpLabCard').toggle(mac && step === 'pack');
            if (mac && step === 'pack') scope.renderLab();
            if (!mac) {
                $('#kpKanbanBoard').toggle(scope.view === 'kanban');
                $('#kpTableCard').toggle(scope.view === 'table');
                scope.filterBatches();
            }
            scope.renderStepBar();
        },

        /** The step strip with MacView's waiting counts. Washing / sorting / packing counts come from the shift entry once it has loaded. */
        renderStepBar: () => {
            const scope = _kernelProductionGrid;
            const el = document.getElementById('kpStepBar');
            if (!el) return;
            const fv = (b) => getBatchDisplayStatus(b).filterValue;
            const shift = (typeof _kpShiftEntry !== 'undefined' && _kpShiftEntry.counts) ? _kpShiftEntry.counts() : {};
            const cnt = {
                crack: scope.batches.filter((b) => fv(b) === 'awaiting_production').length,
                wash: shift.wash, sort: shift.sort, pack: shift.pack
            };
            const tip = { crack: 'batches ready to crack' };
            el.innerHTML = STEP_TABS.map((t, i) => (i ? '<i class="pt-arr" aria-hidden="true">›</i>' : '') +
                '<button type="button" role="tab" class="pt-tab' + (scope.step === t[0] ? ' on' : '') + '" aria-selected="' + (scope.step === t[0]) + '" data-kp-step="' + t[0] + '">' +
                '<span>' + escapeHtml(t[1]) + '</span>' +
                (cnt[t[0]] != null ? '<b title="' + escapeHtml(tip[t[0]] || 'batches waiting') + '">' + cnt[t[0]] + '</b>' : '') + '</button>').join('');
        },

        /** Top of Packing: MacView-style queues (.qsec / .qlist / .qrow) for packed batches on the lab and the stock count. */
        renderLab: () => {
            const scope = _kernelProductionGrid;
            const el = document.getElementById('kpLabBody');
            if (!el) return;
            const fv = (b) => getBatchDisplayStatus(b).filterValue;
            const byCode = (a, b) => String(a.batch_number || '').localeCompare(String(b.batch_number || ''));
            const fdate = (d) => (d && _common.formatDateDDMMYYYY) ? _common.formatDateDDMMYYYY(d) : (d || '');
            const canArchive = typeof hasAction === 'function' && hasAction('kernel.batch.archive');
            const row = (batch) => {
                const id = escapeHtml(String(batch.id));
                const ds = getBatchDisplayStatus(batch);
                const approved = isJobcardApproved(batch);
                const releaseReady = batch.status === 'qa' || batch.status === 'complete' || (batch.production_finished_at && batch.has_qa);
                const canRelease = releaseReady && approved && labPassed(batch);
                const kg = batch.display_wet_nis_kg != null ? batch.display_wet_nis_kg : (batch.wet_nis_received_kg || 0);
                const bits = [_common.formatKg(kg) + ' kg received'];
                if (batch.received_date) bits.push('received ' + fdate(batch.received_date));
                if (batch.best_before_date) bits.push('best before ' + fdate(batch.best_before_date));
                if (ds.filterValue === 'release_ready') bits.push(approved ? 'job card approved' : 'job card not approved yet');
                const more = [
                    '<li><a class="dropdown-item js-production-batch" href="#" data-batch-id="' + id + '">Production stages</a></li>',
                    '<li><a class="dropdown-item js-end-sample-batch" href="#" data-batch-id="' + id + '">' + (batch.has_qa ? '&#10003; ' : '') + 'End sample</a></li>',
                    '<li><a class="dropdown-item js-job-card-batch" href="#" data-batch-id="' + id + '">' + (approved ? '&#10003; ' : '') + 'Job card</a></li>',
                    '<li><a class="dropdown-item js-batch-summary" href="#" data-batch-id="' + id + '">Batch summary</a></li>',
                    '<li><a class="dropdown-item js-batch-history" href="#" data-batch-id="' + id + '">Batch history</a></li>',
                    '<li><a class="dropdown-item js-edit-batch" href="#" data-batch-id="' + id + '">Edit batch details</a></li>'
                ];
                if (canArchive) more.push('<li><a class="dropdown-item js-archive-batch text-secondary" href="#" data-batch-id="' + id + '">Archive batch</a></li>');
                const moreMenu = '<div class="dropdown"><button class="btn btn-sm btn-outline-secondary dropdown-toggle" type="button" data-bs-toggle="dropdown" data-bs-display="static" aria-expanded="false">More</button>' +
                    '<ul class="dropdown-menu dropdown-menu-end">' + more.join('') + '</ul></div>';
                const flag = scope.unfinishedSheetsByKernel[batch.id] ? ' ' + unfinishedSheetFlagHtml(batch, scope.unfinishedSheetsByKernel[batch.id]) : '';
                return '<div class="qrow" data-batch-id="' + id + '"><div class="qmain"><div>' +
                    '<a href="#" class="kpl-code js-batch-history-code" data-batch-id="' + id + '" title="Batch history">' + escapeHtml(macBatchNo.format(batch.batch_number || 'N/A')) + '</a> ' +
                    '<span class="text-muted">' + escapeHtml(batch.grower_name || '') + '</span>' + flag + '</div>' +
                    '<small>' + bits.map(escapeHtml).join(' · ') + '</small>' + labNoteHtml(batch) + '</div>' +
                    '<div class="qside">' + (typeof BatchStatus !== 'undefined' ? BatchStatus.statusBadgeHtml(ds) : '') +
                    buildPrimaryProductionAction(batch, ds, canRelease, approved) + moreMenu + '</div></div>';
            };
            const sec = (title, note, list, empty) => '<div class="qsec"><div class="crk-sub"><h3>' + escapeHtml(title) + ' <span class="qn">' + list.length + '</span></h3><span class="text-muted">' + note + '</span></div>' +
                (list.length ? '<div class="qlist">' + list.map(row).join('') + '</div>' : '<p class="text-muted qempty">' + empty + '</p>') + '</div>';
            const lab = scope.batches.filter((b) => fv(b) === 'awaiting_test').sort(byCode);
            const ready = scope.batches.filter((b) => fv(b) === 'release_ready').sort(byCode);
            const hit = scope.focusSearch;
            el.innerHTML =
                sec('Packed, waiting for the lab', 'Packing is finished. Take the end sample and enter the lab results; a pass moves the batch on.', lab, 'Nothing waiting on the lab.') +
                sec('Lab passed, ready for stock', 'Approve the job card, then count the boxes and transfer the batch to stock.', ready, 'Nothing ready to count into stock.');
            if (hit && scope.batches.length) {
                scope.focusSearch = null;
                const match = scope.batches.filter((b) => b.batch_number && (macBatchNo.matches(b.batch_number, hit) || b.batch_number.toLowerCase().indexOf(hit.toLowerCase()) >= 0))[0];
                const rowEl = match ? el.querySelector('.qrow[data-batch-id="' + String(match.id).replace(/"/g, '') + '"]') : null;
                if (rowEl) { rowEl.classList.add('kpl-hit'); rowEl.scrollIntoView({ block: 'center' }); }
            }
        },

        /** Best-effort: a missing function or a failed call just shows no flags. */
        loadUnfinishedSheets: async () => {
            const scope = _kernelProductionGrid;
            scope.unfinishedSheetsByKernel = {};
            if (typeof _dataFunctions === 'undefined' || !_dataFunctions || typeof _dataFunctions.getUnfinishedCrackingSheets !== 'function') return;
            try {
                var res = await _dataFunctions.getUnfinishedCrackingSheets(null);
                ((res && Array.isArray(res.days)) ? res.days : []).forEach(function (d) {
                    if (!d || !d.kernel_id) return;
                    (scope.unfinishedSheetsByKernel[d.kernel_id] = scope.unfinishedSheetsByKernel[d.kernel_id] || []).push(d);
                });
            } catch (e) {
                console.warn('[Kernel Production] Unfinished cracking sheets unavailable:', e && e.message ? e.message : e);
            }
        },

        loadBatches: (forceRefresh) => {
            const scope = _kernelProductionGrid;
            forceRefresh = !!forceRefresh;
            if (typeof _dataFunctions === 'undefined' || !_dataFunctions || typeof _dataFunctions.getKernelBatches !== 'function') {
                console.warn('[Kernel Production] _dataFunctions not available');
                return Promise.resolve();
            }
            const startTime = performance.now();
            // Only batches released from Grower Intake (status production/qa). Intake/receiving stay on Grower Intake only.
            // Stock (Kernel) uses status 'complete'; we exclude that so the board stays empty when all are in stock.
            return _dataFunctions.getKernelBatches(null, forceRefresh, { status: 'production,qa' }).then(async (batches) => {
                scope.batches = (batches || []).map(function (b) {
                    var displayKg = (b.actual_wet_nis_kg != null && b.actual_wet_nis_kg !== '') ? b.actual_wet_nis_kg : b.wet_nis_received_kg;
                    return Object.assign({}, b, { display_wet_nis_kg: displayKg, _hasMeaningfulProductionData: null, _productionCalendarEntries: [] });
                });
                // A silo open for the batch = In production, before the first run closes and writes the sheet.
                if (typeof _dataFunctions.getSiloOverview === 'function') {
                    try {
                        var ov = await _dataFunctions.getSiloOverview();
                        var cracking = {};
                        ((ov && ov.silos) || []).forEach(function (s) {
                            if (!s || !s.open_run) return;
                            (s.contents || []).forEach(function (c) { if (c && c.kernel_id) cracking[c.kernel_id] = true; });
                        });
                        scope.batches.forEach(function (b) { b._hasOpenSiloRun = !!cracking[b.id]; });
                    } catch (e) {
                        console.warn('[Kernel Production] Silo overview unavailable; open silos not shown as In production', e);
                    }
                }
                // Positive release: lab state per batch (null when the RPC is not on this database yet).
                if (typeof _dataFunctions.getKernelPositiveRelease === 'function') {
                    var pr = await _dataFunctions.getKernelPositiveRelease();
                    _labCfg = pr;
                    var byId = {};
                    ((pr && pr.batches) || []).forEach(function (r) { byId[r.kernel_id] = r; });
                    scope.batches.forEach(function (b) { b._lab = byId[b.id] || null; });
                }
                var batchesNeedingDetail = scope.batches.filter(function (b) {
                    return b.production_day_count > 0;
                });
                if (batchesNeedingDetail.length && typeof _dataFunctions.getKernelBatchDetail === 'function') {
                    await Promise.all(batchesNeedingDetail.map(async function (batch) {
                        try {
                            var detail = await _dataFunctions.getKernelBatchDetail(batch.id, null, forceRefresh);
                            batch._hasMeaningfulProductionData = batchHasMeaningfulProductionData(batch, detail);
                            batch._productionCalendarEntries = buildBatchProductionCalendarEntries(batch, detail);
                        } catch (e) {
                            console.warn('[Kernel Production] Failed to inspect production detail for batch', batch.id, e);
                            batch._hasMeaningfulProductionData = batch.production_day_count > 0;
                            batch._productionCalendarEntries = [];
                        }
                    }));
                }
                await scope.loadUnfinishedSheets();
                scope.filteredBatches = scope.batches;
                if (!scope.productionCalendarMonth) {
                    var today = new Date();
                    scope.productionCalendarMonth = new Date(today.getFullYear(), today.getMonth(), 1);
                }
                scope.refreshView();
                scope.renderProductionCalendar();
                console.log('[Kernel Production] Batches loaded in ' + (performance.now() - startTime).toFixed(2) + 'ms, count: ' + scope.batches.length);
            }).catch((err) => {
                console.error('[Kernel Production] Error loading batches:', err);
            });
        },

        shiftProductionCalendarMonth: (delta) => {
            const scope = _kernelProductionGrid;
            var base = scope.productionCalendarMonth instanceof Date ? scope.productionCalendarMonth : new Date();
            scope.productionCalendarMonth = new Date(base.getFullYear(), base.getMonth() + delta, 1);
            scope.selectedProductionCalendarDate = null;
            scope.renderProductionCalendar();
        },

        renderProductionCalendar: () => {
            const scope = _kernelProductionGrid;
            var gridEl = document.getElementById('kpProductionCalendarGrid');
            var detailEl = document.getElementById('kpProductionCalendarDetail');
            var labelEl = document.getElementById('kpProductionCalendarMonthLabel');
            if (!gridEl || !detailEl || !labelEl) return;

            var monthDate = scope.productionCalendarMonth instanceof Date ? scope.productionCalendarMonth : new Date();
            monthDate = new Date(monthDate.getFullYear(), monthDate.getMonth(), 1);
            scope.productionCalendarMonth = monthDate;
            labelEl.textContent = formatMonthYear(monthDate);

            var index = buildProductionCalendarIndex(scope.filteredBatches);
            scope.productionCalendarEntriesByDate = index;

            if (!scope.selectedProductionCalendarDate) {
                var monthPrefix = monthDate.getFullYear() + '-' + String(monthDate.getMonth() + 1).padStart(2, '0');
                var firstMatch = Object.keys(index).sort().filter(function (iso) { return iso.indexOf(monthPrefix + '-') === 0; })[0] || null;
                scope.selectedProductionCalendarDate = firstMatch;
            }

            var firstCellDate = new Date(monthDate.getFullYear(), monthDate.getMonth(), 1 - ((monthDate.getDay() + 6) % 7)); // Monday-first (MacView)
            var html = '';
            for (var i = 0; i < 42; i++) {
                var cellDate = new Date(firstCellDate.getFullYear(), firstCellDate.getMonth(), firstCellDate.getDate() + i);
                var iso = isoFromDate(cellDate);
                var entries = index[iso] || [];
                var isCurrentMonth = cellDate.getMonth() === monthDate.getMonth();
                var classes = ['kp-production-calendar-day'];
                if (!isCurrentMonth) classes.push('is-outside-month');
                if (entries.length > 0) classes.push('has-production');
                if (scope.selectedProductionCalendarDate === iso) classes.push('is-active');
                html += '<button type="button" class="' + classes.join(' ') + '" data-iso="' + escapeHtml(iso) + '">';
                html += '<div class="kp-production-calendar-daynum">' + cellDate.getDate() + '</div>';
                if (entries.length > 0) html += '<div class="kp-production-calendar-count">' + entries.length + ' batch' + (entries.length === 1 ? '' : 'es') + '</div>';
                html += '</button>';
            }
            gridEl.innerHTML = html;

            scope.renderProductionCalendarDetail(scope.selectedProductionCalendarDate);
        },

        renderProductionCalendarDetail: (iso) => {
            const scope = _kernelProductionGrid;
            var detailEl = document.getElementById('kpProductionCalendarDetail');
            if (!detailEl) return;
            if (!iso) {
                detailEl.innerHTML = '<div class="kp-production-calendar-detail-title">No day selected</div><div class="kp-production-calendar-detail-empty">Select a day with a batch count to see its production activity.</div>';
                return;
            }
            var entries = scope.productionCalendarEntriesByDate[iso] || [];
            if (!entries.length) {
                detailEl.innerHTML = '<div class="kp-production-calendar-detail-title">' + escapeHtml(formatDisplayDate(iso)) + '</div><div class="kp-production-calendar-detail-empty">No saved production activity for this day.</div>';
                return;
            }
            var html = '<div class="kp-production-calendar-detail-title">' + escapeHtml(formatDisplayDate(iso)) + '</div>';
            entries.forEach(function (entry) {
                html += '<div class="kp-production-calendar-entry">';
                html += '<div class="kp-production-calendar-entry-head">';
                html += '<div><div class="kp-production-calendar-entry-batch">' + escapeHtml(macBatchNo.format(entry.batchNumber)) + '</div><div class="kp-production-calendar-entry-grower">' + escapeHtml(entry.growerName) + '</div></div>';
                html += '</div>';
                html += '<div class="kp-production-calendar-stage-badges">';
                (entry.stages || []).forEach(function (stage) {
                    html += '<span class="kp-production-calendar-stage">' + escapeHtml(stage) + '</span>';
                });
                html += '</div>';
                html += '</div>';
            });
            detailEl.innerHTML = html;
        },

        // ---- Board / Table of every batch in production ----
        renderKanban: () => {
            const scope = _kernelProductionGrid;
            if (typeof KanbanHelper === 'undefined') return;
            if (!shiftLoaded()) { $('#kpKanbanBoard').html('<div class="text-muted py-3">Loading the batches&hellip;</div>'); return; }
            // One board along the whole journey; each batch once, in the stage it has reached. No drag and drop: a
            // batch moves on through its figures (MacView's step screens or Production stages).
            KanbanHelper.render(
                'kpKanbanBoard',
                FLOW_COLS.map((c) => ({ key: c[0], label: c[1] })),
                scope.filteredBatches.filter((b) => flowColumn(b)),
                function (batch) { return flowColumn(batch); },
                function (batch) {
                    var receivedDate = (typeof _common !== 'undefined' && _common.formatDateDDMMYYYY)
                        ? (_common.formatDateDDMMYYYY(batch.received_date) || '') : '';
                    var bbDisplay = (batch.best_before_date && (typeof _common !== 'undefined' && _common.formatDateDDMMYYYY ? _common.formatDateDDMMYYYY(batch.best_before_date) : batch.best_before_date)) || '';
                    var displayStatus = getBatchDisplayStatus(batch);
                    var isJobCardApproved = isJobcardApproved(batch);
                    var isReleaseReadyState = batch.status === 'qa' || batch.status === 'complete' || (batch.production_finished_at && batch.has_qa);
                    var canReleaseToStock = isReleaseReadyState && isJobCardApproved && labPassed(batch);
                    var primaryBtn = buildPrimaryProductionAction(batch, displayStatus, canReleaseToStock, isJobCardApproved);
                    var moreItems = [
                        '<li><a class="dropdown-item js-production-batch" href="#" data-batch-id="' + batch.id + '">Production stages</a></li>',
                        '<li><a class="dropdown-item js-job-card-batch" href="#" data-batch-id="' + batch.id + '">Job card</a></li>',
                        '<li><a class="dropdown-item js-end-sample-batch" href="#" data-batch-id="' + batch.id + '">End sample</a></li>',
                        '<li><a class="dropdown-item js-batch-summary" href="#" data-batch-id="' + batch.id + '">Batch summary</a></li>',
                        '<li><a class="dropdown-item js-edit-batch" href="#" data-batch-id="' + batch.id + '">Edit batch details</a></li>'
                    ];
                    if (displayStatus.filterValue === 'release_ready' && canReleaseToStock) {
                        moreItems.unshift('<li><a class="dropdown-item js-release-to-stock" href="#" data-batch-id="' + batch.id + '">Transfer to stock</a></li>');
                    }
                    var moreMenu = '<div class="dropdown d-inline-block">' +
                        '<button class="btn btn-sm btn-outline-secondary dropdown-toggle" type="button" data-bs-toggle="dropdown" data-bs-display="static" aria-expanded="false">More</button>' +
                        '<ul class="dropdown-menu dropdown-menu-end">' + moreItems.join('') + '</ul></div>';
                    return '<div class="kanban-card" data-batch-id="' + batch.id + '">' +
                        '<div class="kanban-card-title">' + KanbanHelper._esc(macBatchNo.format(batch.batch_number || 'N/A')) + '</div>' +
                        (typeof BatchStatus !== 'undefined'
                            ? '<div class="kanban-card-status-row">' + BatchStatus.statusBadgeHtml(displayStatus) + '</div>'
                            : '') +
                        labNoteHtml(batch) +
                        (scope.unfinishedSheetsByKernel[batch.id]
                            ? '<div class="kanban-card-status-row">' + unfinishedSheetFlagHtml(batch, scope.unfinishedSheetsByKernel[batch.id]) + '</div>'
                            : '') +
                        '<div class="kanban-card-meta">' +
                            '<span class="kanban-card-meta-item" title="Supplier"><i class="fas fa-user"></i> ' + KanbanHelper._esc(batch.grower_name || 'N/A') + '</span>' +
                            '<span class="kanban-card-meta-item" title="Weighed total (kg)"><i class="fas fa-weight-hanging"></i> ' + KanbanHelper._esc(_common.formatKg(batch.display_wet_nis_kg != null ? batch.display_wet_nis_kg : (batch.wet_nis_received_kg || 0))) + ' kg</span>' +
                            (receivedDate ? '<span class="kanban-card-meta-item" title="Received date"><i class="fas fa-calendar"></i> ' + KanbanHelper._esc(receivedDate) + '</span>' : '') +
                            (bbDisplay ? '<span class="kanban-card-meta-item" title="Best Before Date (from Job Card)"><i class="fas fa-calendar-check"></i> Best Before Date ' + KanbanHelper._esc(bbDisplay) + '</span>' : '') +
                        '</div>' +
                        '<div class="kanban-card-actions d-flex flex-wrap gap-1 align-items-center">' +
                            primaryBtn + moreMenu +
                        '</div></div>';
                }
            );
        },

        filterBatches: () => {
            const scope = _kernelProductionGrid;
            const searchTerm = ($('#searchBatchesInput').val() || '').toLowerCase();
            const statusFilter = $('#filterBatchStatus').val();
            scope.filteredBatches = scope.batches.filter((batch) => {
                const displayStatus = getBatchDisplayStatus(batch);
                const matchesSearch = !searchTerm ||
                    (batch.batch_number && (batch.batch_number.toLowerCase().indexOf(searchTerm) >= 0 || macBatchNo.matches(batch.batch_number, searchTerm))) ||
                    (batch.grower_name && batch.grower_name.toLowerCase().indexOf(searchTerm) >= 0) ||
                    (batch.status && batch.status.toLowerCase().indexOf(searchTerm) >= 0) ||
                    (displayStatus.label && displayStatus.label.toLowerCase().indexOf(searchTerm) >= 0);
                const matchesStatus = !statusFilter || flowColumn(batch) === statusFilter;
                const matchesApprovedJobcards = !scope.approvedJobcardsOnly ||
                    (displayStatus.filterValue === 'release_ready' && isJobcardApproved(batch));
                return matchesSearch && matchesStatus && matchesApprovedJobcards;
            });
            if (scope.view === 'kanban') scope.renderKanban();
            else if (scope.view === 'table') scope.renderBatches();
            scope.renderProductionCalendar();
        },

        renderBatches: () => {
            const scope = _kernelProductionGrid;
            const tbody = $('#batchesTableBody');
            tbody.empty();
            if (!shiftLoaded()) { tbody.html('<tr><td colspan="8" class="text-center text-muted py-4">Loading the batches&hellip;</td></tr>'); return; }
            const order = FLOW_COLS.map((c) => c[0]);
            // Every batch in production, in the order of the journey, then by batch number.
            const rows = scope.filteredBatches.filter((b) => flowColumn(b)).sort((a, b) =>
                (order.indexOf(flowColumn(a)) - order.indexOf(flowColumn(b))) || String(a.batch_number || '').localeCompare(String(b.batch_number || '')));
            if (rows.length === 0) {
                const any = scope.batches.some((b) => flowColumn(b));
                tbody.html('<tr><td colspan="8" class="text-center text-muted py-4"><i class="fas ' + (any ? 'fa-filter' : 'fa-info-circle') + ' me-2"></i>' +
                    (any ? 'No batches match your search.' : 'No production batches. Release batches from Receiving.') + '</td></tr>');
                return;
            }
            rows.forEach((batch) => {
                const displayStatus = getBatchDisplayStatus(batch);
                const isReleaseReady = batch.status === 'qa' || batch.status === 'complete' || (batch.production_finished_at && batch.has_qa);
                const isJobCardApproved = isJobcardApproved(batch);
                const canReleaseToStock = isReleaseReady && isJobCardApproved && labPassed(batch);
                const receivedDate = (typeof _common !== 'undefined' && _common.formatDateDDMMYYYY)
                    ? (_common.formatDateDDMMYYYY(batch.received_date) || 'N/A')
                    : (batch.received_date ? (batch.received_date.toString().split ? batch.received_date.toString().split('T')[0] : batch.received_date) : 'N/A');
                const bbDisplay = (batch.best_before_date && (typeof _common !== 'undefined' && _common.formatDateDDMMYYYY ? _common.formatDateDDMMYYYY(batch.best_before_date) : batch.best_before_date)) || '—';
                const productionLabel = batch.production_finished_at ? '&#10003; Production' : 'Production';
                const endSampleLabel = batch.has_qa ? '&#10003; End sample' : 'End sample';
                const jobCardLabel = isJobCardApproved ? '&#10003; Job Card' : 'Job Card';
                const jobCardItem = '<a class="dropdown-item js-job-card-batch" href="#" data-batch-id="' + batch.id + '">' + jobCardLabel + '</a>';
                const summaryItem = '<a class="dropdown-item js-batch-summary" href="#" data-batch-id="' + batch.id + '"><i class="fas fa-calculator me-1"></i>Batch summary</a>';
                let menuItems = [
                    '<a class="dropdown-item js-production-batch" href="#" data-batch-id="' + batch.id + '">' + productionLabel + '</a>',
                    '<a class="dropdown-item js-end-sample-batch" href="#" data-batch-id="' + batch.id + '">' + endSampleLabel + '</a>',
                    jobCardItem,
                    summaryItem
                ];
                if (canReleaseToStock) {
                    menuItems.push('<a class="dropdown-item js-release-to-stock" href="#" data-batch-id="' + batch.id + '">Transfer to stock</a>');
                } else {
                    menuItems.push('<span class="dropdown-item text-muted js-release-to-stock-disabled" role="button" tabindex="0">Transfer to stock</span>');
                }
                menuItems.push('<a class="dropdown-item js-edit-batch" href="#" data-batch-id="' + batch.id + '"><i class="fas fa-pen me-1"></i>Edit batch details</a>');
                if (typeof hasAction === 'function' && hasAction('kernel.batch.archive')) {
                    menuItems.push('<a class="dropdown-item js-archive-batch text-secondary" href="#" data-batch-id="' + batch.id + '"><i class="fas fa-archive me-1"></i>Archive batch</a>');
                }
                // TEMPORARY: KP Data Admin sees only Production button. Remove when replacing with real auth.
                const isKpDataAdmin = typeof ROLE_FEATURE !== 'undefined' && ROLE_FEATURE.isKpDataAdmin && ROLE_FEATURE.isKpDataAdmin();
                let actionsCell;
                if (isKpDataAdmin) {
                    actionsCell = '<td class="mac-table-actions-col"><button type="button" class="btn btn-sm btn-outline-secondary js-production-batch" data-batch-id="' + batch.id + '">' + productionLabel + '</button></td>';
                } else {
                    actionsCell = MacTableActions.renderCell({
                        id: 'batchActions' + batch.id,
                        items: menuItems
                    });
                }
                var stagePos = displayStatus.filterValue === 'awaiting_production' ? 'first' : displayStatus.filterValue === 'release_ready' ? 'last' : 'mid';
                const bbTitle = bbDisplay !== '—' ? 'Best Before Date' : 'Best Before Date (set when Job Card is completed)';
                const row = '<tr class="js-batch-row" data-batch-id="' + batch.id + '"><td>' + macBatchNo.format(batch.batch_number || 'N/A') + (scope.unfinishedSheetsByKernel[batch.id] ? ' ' + unfinishedSheetFlagHtml(batch, scope.unfinishedSheetsByKernel[batch.id]) : '') + '</td><td>' + escapeHtml(FLOW_LABEL[flowColumn(batch)] || '') + '</td><td>' + (batch.grower_name || 'N/A') + '</td><td title="Received date">' + receivedDate + '</td><td title="' + (bbTitle.replace(/"/g, '&quot;')) + '">' + bbDisplay + '</td><td>' + _common.formatKg(batch.display_wet_nis_kg != null ? batch.display_wet_nis_kg : (batch.wet_nis_received_kg || 0)) + '</td><td>' + KanbanHelper.statusBadge(displayStatus.label, stagePos) + labNoteHtml(batch) + '</td>' + actionsCell + '</tr>';
                tbody.append(row);
            });
            MacTableActions.init(document.getElementById('batchesTable'));
        },

        getNextStepAndStatus: (currentStep) => {
            const step = currentStep != null ? currentStep : 1;
            if (step >= 17) return { nextStep: 17, nextStatus: 'in_finished_stock', stage: 'finished_stock' };
            const nextStep = step + 1;
            const statusMap = { 1: 'receiving', 2: 'cracking', 3: 'drying', 4: 'sorting_dry', 5: 'packing', 6: 'packing', 7: 'packing', 8: 'packing', 9: 'packing', 10: 'packing', 11: 'packing', 12: 'packing', 13: 'packing', 14: 'packing', 15: 'packing', 16: 'packing', 17: 'in_finished_stock' };
            const nextStatus = nextStep >= 17 ? 'in_finished_stock' : (statusMap[nextStep] || 'packing');
            const stage = nextStep >= 17 ? 'finished_stock' : 'production';
            return { nextStep, nextStatus, stage };
        },

        advanceBatchStep: (batchId, currentStep) => {
            const scope = _kernelProductionGrid;
            if (!batchId) return;
            const step = currentStep != null ? currentStep : 1;
            if (step >= 17) {
                if (typeof Swal !== 'undefined') Swal.fire('Info', 'Batch already at final step (17).', 'info');
                return;
            }
            const out = scope.getNextStepAndStatus(step);
            if (typeof dataFunctions === 'undefined' || !dataFunctions.updateProductionBatch) {
                if (typeof Swal !== 'undefined') Swal.fire('Error', 'Update batch function not available', 'error');
                return;
            }
            dataFunctions.updateProductionBatch(batchId, { status: out.nextStatus, current_step: out.nextStep, stage: out.stage }).then((result) => {
                if (result && result.success !== false) {
                    if (typeof Swal !== 'undefined') Swal.fire({ icon: 'success', title: 'Step updated', text: 'Batch moved to step ' + out.nextStep, timer: 2000, showConfirmButton: false });
                    scope.loadBatches(true);
                } else {
                    throw new Error(result && result.error ? result.error : 'Failed to update batch');
                }
            }).catch((e) => {
                console.error('[Kernel Production] advanceBatchStep failed:', e);
                if (typeof Swal !== 'undefined') Swal.fire('Error', e.message || 'Failed to advance step', 'error');
            });
        },

        patchBatchJobcardApproved: (kernelId, approved) => {
            const scope = _kernelProductionGrid;
            const id = String(kernelId);
            const flag = approved === true;
            const patchRow = function (b) {
                if (!b || String(b.id) !== id) return b;
                const next = Object.assign({}, b, { has_jobcard_approved: flag, jobcard_approved: flag });
                if (flag) {
                    if (!next.production_finished_at) {
                        next.production_finished_at = new Date().toISOString();
                    }
                    if (!next.has_qa) {
                        next.has_qa = true;
                    }
                }
                return next;
            };
            scope.batches = (scope.batches || []).map(patchRow);
            scope.filteredBatches = (scope.filteredBatches || scope.batches).map(patchRow);
            scope.refreshView();
        },

        getBatch: (batchId) => {
            const scope = _kernelProductionGrid;
            const id = String(batchId);
            return scope.batches.filter((b) => String(b.id) === id)[0] || scope.filteredBatches.filter((b) => String(b.id) === id)[0] || null;
        },

        exportBatches: () => {
            const scope = _kernelProductionGrid;
            if (!scope.batches || scope.batches.length === 0) {
                if (typeof Swal !== 'undefined') Swal.fire('Info', 'No batches to export', 'info');
                return;
            }
            const columns = [
                { key: 'batch_number', label: 'Batch Number' },
                { key: 'grower_name', label: 'Supplier' },
                { key: 'received_date', label: 'Received Date' },
                { key: 'best_before_date', label: 'Best Before Date' },
                { key: 'display_wet_nis_kg', label: 'Weighed total (kg)' },
                { key: 'status', label: 'Status' }
            ];
            if (typeof exportUtils !== 'undefined' && exportUtils.exportToCSV) {
                exportUtils.exportToCSV(scope.batches, 'production_batches', columns);
            } else {
                if (typeof Swal !== 'undefined') Swal.fire('Error', 'Export utility not available', 'error');
            }
        }
    };
}();

function initializeKernelProductionGrid() {
    if (typeof _kernelProductionGrid === 'undefined') {
        console.error('[Kernel Production] _kernelProductionGrid not defined');
        return;
    }
    _kernelProductionGrid.init();
}
