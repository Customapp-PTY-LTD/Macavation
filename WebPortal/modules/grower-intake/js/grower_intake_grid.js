/**
 * Grower Intake Grid Module
 * Route-only modal pattern: parent loads modal content, routes to modals; modals own logic.
 * See MODAL_PATTERN_INSTRUCTIONS.md, SEPARATING_LARGE_JS_FILES.md
 */
var _growerIntakeGrid = function () {
    'use strict';

    var INTAKE_KANBAN_COLUMNS = [
        { key: 'receiving', label: 'Receiving' },
        // Checklist done, sample still to take (Quality Pending folded in: nothing ever sat there).
        { key: 'intake_received', label: 'Samples' },
        // Checklist and samples done but something is out of spec: kernel_auto_release (20261103140000)
        // held it, so it is released by hand. In-spec batches skip this column.
        { key: 'quality_approved', label: 'Needs a decision' },
        // Released to production but with bags still waiting in storage or a silo (grower_intake_bags.js).
        { key: 'released', label: 'Ready to crack' }
    ];

    function getIntakeColumnKey(b) {
        if (b._released) return 'released';
        if (b.status === 'quality_pending') return 'intake_received';
        if (['receiving', 'intake_received', 'quality_pending', 'quality_approved'].indexOf(b.status) >= 0) {
            return b.status;
        }
        var checklistDone = !!b.has_receiving_checklist;
        var sampleDone = !!b.has_ziplock_sample && !!b.has_5kg_sample;
        if (!checklistDone) return 'receiving';
        if (!sampleDone) return 'intake_received';
        return 'quality_approved';
    }

    // MacView layout (30 Nov 2026): the table grouped by month is the main view; the stage board sits
    // behind Table | Board (remembered on this device). Released batches whose bags are all cracked
    // show as "In production" rows (table only, never on the board).
    var STAGES = INTAKE_KANBAN_COLUMNS.concat([{ key: 'production', label: 'In production' }, { key: 'qa', label: 'At QA' }, { key: 'complete', label: 'Complete' }]);
    var STAGE_TONE = { receiving: 'neutral', intake_received: 'info', quality_approved: 'warning', released: 'success', production: 'accent', qa: 'accent', complete: 'neutral' };
    var VIEW_KEY = 'mac.growerIntake.view';
    var TRUCKS_OPEN_KEY = 'mac.growerIntake.trucksOpen';
    var LAB_FETCH_CAP = 80;

    function stageKey(b) { return b._stageKey || (b._inProduction ? 'production' : getIntakeColumnKey(b)); }
    // Rows past intake (released, in production, at QA, complete): the intake-stage actions (edit the delivery,
    // release, archive, take the sample) are for batches still at intake and must not show on these.
    function isIntakeStage(b) { return !b._released && !b._inProduction; }
    var INTAKE_STATUSES = ['intake', 'receiving', 'intake_received', 'quality_pending', 'quality_approved'];
    /** Every active delivery arrives in one list whatever its status; sort each into the same kinds of row the
     *  screen always had: at intake, ready to crack (bags waiting), in production, at QA, complete. */
    function classifyBatch(b, gib) {
        var st = String(b.status || '').trim();
        if (INTAKE_STATUSES.indexOf(st) >= 0 || !st) return b;
        if (st === 'production') {
            if (gib && gib.hasWaitingBags && gib.hasWaitingBags(b.id)) return Object.assign({}, b, { _released: true });
            return Object.assign({}, b, { _inProduction: true });
        }
        return Object.assign({}, b, { _inProduction: true, _stageKey: st === 'qa' ? 'qa' : st === 'complete' ? 'complete' : 'production' });
    }
    function stageLabel(key) { return (STAGES.filter(function (s) { return s.key === key; })[0] || { label: key || '' }).label; }
    function readPref(key, fallback) { try { var v = window.localStorage.getItem(key); return v == null ? fallback : v; } catch (e) { return fallback; } }
    function writePref(key, value) { try { window.localStorage.setItem(key, value); } catch (e) { /* private mode: not remembered */ } }
    function escHtml(v) { return _common.escapeHtml(v == null ? '' : String(v)); }
    function pillHtml(tone, label, title) {
        var cls = tone === 'accent' ? 'mac-pill gi-pill-accent' : 'mac-pill mac-pill-' + tone;
        return '<span class="' + cls + '"' + (title ? ' title="' + escHtml(title) + '"' : '') + '>' + escHtml(label) + '</span>';
    }
    function batchNorm(v) { return String(v || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase(); }
    function isoDay(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
    function pct1(v) { return v == null || !isFinite(v) ? '–' : Number(v).toFixed(1); }

    // Remembered view (Speedy, 11 Dec 2026): period, search, sort, Lab testing and column filters come back
    // as they were left when you return to Receiving (js/mac-remember.js).
    var REMEMBER_KEY = 'receiving.view';
    var FILTER_KEYS = ['date', 'batch', 'job', 'supplier', 'nis', 'bags', 'moist', 'skr', 'uskr', 'sample', 'pv', 'ffa', 'truck', 'storage', 'stage'];
    var SORT_KEYS = FILTER_KEYS;
    var NUM_COLS = { job: 1, nis: 1, bags: 1, moist: 1, skr: 1, uskr: 1, pv: 1, ffa: 1, truck: 1 };
    var WEIGHT_WORDS = { est: 'est', estimate: 'est', estimated: 'est', act: 'act', actual: 'act', part: 'part' };

    /** A number filter: 5000, >5000, >=5000, <3, =71, 1000-5000 (thousand commas and spaces ignored).
     *  Returns null when the text is not a number filter, so it is matched as text instead. */
    function numTest(expr) {
        var t = String(expr || '').replace(/[\s,]/g, '').replace(/–/g, '-');
        var m = /^(<=|>=|<|>|=)?(-?\d+(?:\.\d+)?)$/.exec(t);
        if (m) {
            var n = Number(m[2]), op = m[1] || '=', dp = (m[2].split('.')[1] || '').length;
            return function (v) {
                if (v == null || !isFinite(v)) return false;
                // A plain number matches at the precision typed: 4 finds what shows as 4 (3.5 to 4.49), 4.2 finds 4.15 to 4.249.
                if (op === '=') return Number(Number(v).toFixed(dp)) === n;
                return op === '>' ? v > n : op === '>=' ? v >= n : op === '<' ? v < n : v <= n;
            };
        }
        m = /^(\d+(?:\.\d+)?)(?:-|to)(\d+(?:\.\d+)?)$/i.exec(t);
        if (m) {
            var a = Math.min(Number(m[1]), Number(m[2])), b = Math.max(Number(m[1]), Number(m[2]));
            return function (v) { return v != null && isFinite(v) && v >= a && v <= b; };
        }
        return null;
    }
    /** Spec band from the lab limits (sample_spec_thresholds): ok / warn / bad, or null. */
    function specBand(limits, key, v) {
        var l = limits && limits[key];
        if (v == null || !isFinite(v) || !l || l.green == null || l.yellow == null) return null;
        v = Number(v);
        if (l.direction === 'min') return v >= l.green ? 'ok' : v >= l.yellow ? 'warn' : 'bad';
        return v <= l.green ? 'ok' : v <= l.yellow ? 'warn' : 'bad';
    }
    var BAND_WORD = { ok: 'Within spec', warn: 'Marginal', bad: 'Overspec' };

        return {
        samples: [],
        filteredSamples: [],
        intakeBatches: [],
        filteredIntakeBatches: [],
        currentPage: 1,
        itemsPerPage: 20,
        currentView: 'table',
        wetNisDisplayMode: 'best', // 'best' (weighed, else declared) | 'supplied' | 'actual' | 'both'
        stageFilter: '',
        periodFilter: 'all',
        labOnly: false,
        sortAsc: false,
        sortKey: 'date',
        colFilters: {},     // column key -> typed filter text (see numTest)
        showFilters: false,
        extras: {},         // kernel id -> get_receiving_extras row (job, PV / FFA, bands, weighed, truck R/kg)
        extrasLimits: {},
        pricesHidden: true,
        _extrasBusy: false,
        labById: {},        // kernel id -> get_kernel_intake_lab result (rows still at intake)
        perfByBatch: {},    // normalised batch number -> { skr, uskr, moisture } from get_supplier_performance
        _perfFrom: null,
        _perfBusy: false,
        _labBusy: {},

        // Expected trucks state (from the procurement plan)
        procurementItems: [],
        procurementAreas: [],
        procurementToday: null,
        procurementLoadFailed: false,
        _truckSortables: [],
        trucksOpen: true,
        _procurementReceivingSortable: null,

        init: () => {
            const scope = _growerIntakeGrid;
            if (typeof BatchStatus !== 'undefined') BatchStatus.applyModuleSubtitle('grower-intake-grid');
            scope.stageFilter = '';
            scope.labById = {};
            scope._labBusy = {};
            scope.currentView = 'table';
            scope.restoreView();
            scope.trucksOpen = readPref(TRUCKS_OPEN_KEY, '1') !== '0';
            scope.bindEvents();
            if (typeof HandoffDialog !== 'undefined') HandoffDialog.applyPendingSearchForRoute('grower-intake-grid');
            if (typeof _giBags !== 'undefined') _giBags.init();
            if (typeof initMacSectionCollapses === 'function') {
                initMacSectionCollapses(document.querySelector('.module-content'));
            }
            scope.initActivityCalendar();
            scope.loadIntakeBatches(true);
            // Handoff from My Day etc.: { bookInProcurementId } opens Book in once data and modals are ready
            var handoff = (typeof _appRouter !== 'undefined' && _appRouter.takeHandoff) ? _appRouter.takeHandoff('grower-intake-grid') : null;
            var plansLoaded = scope.loadProcurements(true);
            scope.loadPodInbox();
            const loadPromises = [];
            $('.modal[route-name]').each((index, el) => {
                const routeName = $(el).attr('route-name');
                const elementSelector = '#' + $(el).attr('id');
                if (routeName && elementSelector && typeof _appRouter !== 'undefined' && _appRouter.loadContent) {
                    loadPromises.push(_appRouter.loadContent({ routeName, elementSelector }));
                }
            });
            var modalsReady = Promise.all(loadPromises).then(() => {
                if (typeof _modal_grower_receiving_checklist !== 'undefined' && _modal_grower_receiving_checklist.init) _modal_grower_receiving_checklist.init();
                if (typeof _modal_grower_create_kernel_batch !== 'undefined' && _modal_grower_create_kernel_batch.init) _modal_grower_create_kernel_batch.init();
                if (typeof _modal_grower_link_sample_to_batch !== 'undefined' && _modal_grower_link_sample_to_batch.init) _modal_grower_link_sample_to_batch.init();
                if (typeof actionAccess !== 'undefined' && actionAccess.apply) {
                    actionAccess.apply(document.querySelector('.module-content') || document.getElementById('content-area') || document);
                }
            }).catch((err) => {
                console.error('[Grower Intake] Error loading modals:', err);
                if (typeof _modal_grower_receiving_checklist !== 'undefined' && _modal_grower_receiving_checklist.init) _modal_grower_receiving_checklist.init();
                if (typeof _modal_grower_create_kernel_batch !== 'undefined' && _modal_grower_create_kernel_batch.init) _modal_grower_create_kernel_batch.init();
                if (typeof _modal_grower_link_sample_to_batch !== 'undefined' && _modal_grower_link_sample_to_batch.init) _modal_grower_link_sample_to_batch.init();
            });
            if (handoff && handoff.bookInProcurementId) {
                Promise.all([plansLoaded, modalsReady]).then(() => {
                    scope.bookIn(handoff.bookInProcurementId);
                });
            }
            // Storage areas moved to Stockholding (30 Nov 2026): an old "Place them" link goes there.
            if (handoff && (handoff.placeBags || handoff.storage) && typeof _appRouter !== 'undefined' && _appRouter.openWith) {
                _appRouter.openWith('silo-allocation-grid', { placeBags: !!handoff.placeBags, storage: true });
            }
        },

        bindEvents: () => {
            const scope = _growerIntakeGrid;

            // Expected trucks: Book in, and the link to the Procurement plan
            $(document).off('click.giTrucks').on('click.giTrucks', '#giExpectedTrucks .js-book-in-btn', function (e) {
                e.preventDefault();
                if (typeof actionAccess !== 'undefined' && actionAccess.denyUnless &&
                    !actionAccess.denyUnless('grower.intake.create', 'You do not have permission to create kernel intake batches.')) {
                    return;
                }
                scope.bookIn($(this).data('procurement-id'));
            });
            $(document).off('click.giTrucksStrip').on('click.giTrucksStrip', '#giTrucksToggle', function (e) {
                e.preventDefault();
                scope.trucksOpen = !scope.trucksOpen;
                writePref(TRUCKS_OPEN_KEY, scope.trucksOpen ? '1' : '0');
                scope.renderExpectedTrucks();
            }).on('click.giTrucksStrip', '#giAddTruckBtn', function (e) {
                e.preventDefault();
                if (typeof _appRouter !== 'undefined' && _appRouter.routeTo) _appRouter.routeTo('procurement-plan', true);
            }).on('click.giTrucksStrip', '#giExpectedTrucks .js-truck-edit', function (e) {
                e.preventDefault();
                scope.editTruck($(this).data('procurement-id'));
            }).on('click.giTrucksStrip', '#giExpectedTrucks .js-truck-cancel', function (e) {
                e.preventDefault();
                scope.cancelTruck($(this).data('procurement-id'));
            }).on('click.giTrucksStrip', '#giTrucksOld', function (e) {
                e.preventDefault();
                if (typeof _appRouter !== 'undefined' && _appRouter.routeTo) _appRouter.routeTo('procurement-plan', true);
            });
            // POD received on WhatsApp: Book in / Dismiss, and refresh after a delivery saves.
            $(document).off('click.giPod').on('click.giPod', '#giPodInbox .js-pod-book', function (e) {
                e.preventDefault();
                if (typeof actionAccess !== 'undefined' && actionAccess.denyUnless &&
                    !actionAccess.denyUnless('grower.intake.create', 'You do not have permission to create kernel intake batches.')) {
                    return;
                }
                scope.bookInPod($(this).data('pod-id'));
            }).on('click.giPod', '#giPodInbox .js-pod-dismiss', function (e) {
                e.preventDefault();
                scope.dismissPod($(this).data('pod-id'));
            });
            document.removeEventListener('mac:pod-inbox-changed', scope._onPodInboxChanged);
            document.addEventListener('mac:pod-inbox-changed', scope._onPodInboxChanged);

            $('#giOpenProcurementPlanBtn').off('click').on('click', () => {
                if (typeof _appRouter !== 'undefined' && _appRouter.routeTo) _appRouter.routeTo('procurement-plan', true);
            });

            $('#addSampleBtn').off('click').on('click', () => scope.showAddSampleModal());
            $('#createKernelBatchBtn').off('click').on('click', () => {
                if (typeof actionAccess !== 'undefined' && actionAccess.denyUnless &&
                    !actionAccess.denyUnless('grower.intake.create', 'You do not have permission to create kernel intake batches.')) {
                    return;
                }
                if (typeof _modal_grower_create_kernel_batch !== 'undefined' && _modal_grower_create_kernel_batch.show) {
                    _modal_grower_create_kernel_batch.show();
                } else if (typeof Swal !== 'undefined') {
                    Swal.fire('Error', 'Create batch modal not loaded. Please refresh the page.', 'error');
                }
            });
            $('#exportIntakeBatchesBtn').off('click').on('click', () => scope.exportIntakeBatches());

            $('#searchIntakeBatchesInput').off('input.gi').on('input.gi', () => { scope.saveView(); scope.filterIntakeBatches(); });
            $('#giPeriodSel').off('change.gi').on('change.gi', function () {
                scope.periodFilter = String($(this).val() || 'all');
                scope.saveView();
                scope.filterIntakeBatches();
            });
            $('#clearIntakeBatchFiltersBtn, #giClearFiltersBtn').off('click.gi').on('click.gi', () => {
                scope.clearFilters();
                scope.filterIntakeBatches();
            });
            // Column filters: typed text filters as you type; the row stays open while any filter is on.
            $('#giFilterBtn').off('click.gi').on('click.gi', () => {
                scope.showFilters = !scope.showFilters;
                scope.saveView();
                scope._syncFilterUi();
                if (scope.showFilters) $('#giFilterRow .gi-flt').first().trigger('focus');
            });
            $('#giFilterRow').off('.gi').on('input.gi change.gi', '.gi-flt', function () {
                var k = String($(this).attr('data-flt') || ''), v = String($(this).val() || '').trim();
                if (FILTER_KEYS.indexOf(k) < 0) return;
                if (v) scope.colFilters[k] = v.slice(0, 60); else delete scope.colFilters[k];
                scope.saveView();
                scope.filterIntakeBatches();
            }).on('keydown.gi', '.gi-flt', function (e) {
                if (e.key === 'Escape' && $(this).val()) { e.preventDefault(); $(this).val('').trigger('input'); }
            });
            $('#giStageChips').off('click').on('click', '.gi-chip', function () {
                scope.stageFilter = String($(this).attr('data-stage') || '');
                scope.filterIntakeBatches();
            });
            $('#giLabReviewBtn').off('click').on('click', () => {
                scope.labOnly = !scope.labOnly;
                scope.saveView();
                scope.filterIntakeBatches();
            });
            // Any heading sorts (MacView): click again to flip. Months group only while sorted by date.
            $('#intakeBatchesTable').off('click.giSort').on('click.giSort', '.gi-sort', function () {
                var k = String($(this).attr('data-sort') || '');
                if (SORT_KEYS.indexOf(k) < 0) return;
                if (scope.sortKey === k) scope.sortAsc = !scope.sortAsc;
                else { scope.sortKey = k; scope.sortAsc = k === 'batch' || k === 'supplier' || k === 'storage' || k === 'job'; }
                scope.saveView();
                scope.filterIntakeBatches();
            });
            $('#intakeBatchesTableBody').off('click.giPlace').on('click.giPlace', '.js-gi-toplace', function (e) {
                e.preventDefault();
                e.stopPropagation();
                if (typeof _appRouter !== 'undefined' && _appRouter.routeTo) _appRouter.routeTo('silo-allocation-grid', true);
            });
            $('#intakeBatchesTableBody').off('click.giLab').on('click.giLab', '.js-gi-lab', function (e) {
                e.preventDefault();
                e.stopPropagation();
                var id = $(this).attr('data-kernel-id');
                if (id && typeof _appRouter !== 'undefined' && _appRouter.openWith) {
                    _appRouter.openWith('batch-journey', { openKernelId: id, section: 'samples' });
                }
            });

            $('#giViewKanban, #giViewTable').off('click').on('click', function () {
                scope.toggleView($(this).data('view'));
                writePref(VIEW_KEY, scope.currentView);
            });

            $(document).off('click.giWet').on('click.giWet', '#intakeWetNisDropdownMenu .js-wet-nis-mode', function (e) {
                e.preventDefault();
                var mode = $(this).data('mode');
                if (mode && scope.wetNisDisplayMode !== mode) {
                    scope.wetNisDisplayMode = mode;
                    var titles = { best: 'NIS kg', supplied: 'Declared kg', actual: 'Weighed kg', both: 'Weighed / declared kg' };
                    $('#intakeWetNisTitle').text(titles[mode] || 'NIS kg');
                    scope.renderIntakeBatches();
                }
            });

            $(document).on('click', '#intakeBatchesTableBody .js-intake-batch-number-link, #giKanbanBoard .js-intake-batch-number-link', function (e) {
                e.preventDefault();
                e.stopPropagation();
                const batchId = $(this).data('batch-id');
                const checklistDone = $(this).data('has-checklist') === 1 || $(this).data('has-checklist') === '1';
                const sampleDone = $(this).data('sample-done') === 1 || $(this).data('sample-done') === '1';
                if (!batchId) return;
                if (!checklistDone) {
                    if (typeof _modal_grower_receiving_checklist !== 'undefined' && _modal_grower_receiving_checklist.show) {
                        _modal_grower_receiving_checklist.show(batchId, undefined);
                    }
                } else if (!sampleDone) {
                    if (typeof _modal_grower_link_sample_to_batch !== 'undefined' && _modal_grower_link_sample_to_batch.show) {
                        _modal_grower_link_sample_to_batch.show(batchId);
                    }
                } else {
                    if (typeof _modal_grower_receiving_checklist !== 'undefined' && _modal_grower_receiving_checklist.show) {
                        _modal_grower_receiving_checklist.show(batchId, undefined);
                    }
                }
            });
            $(document).on('click', '#intakeBatchesTableBody .js-intake-checklist-btn, #giKanbanBoard .js-intake-checklist-btn', function (e) {
                e.stopPropagation();
                const batchId = $(this).data('batch-id');
                const checklistId = ($(this).data('receiving-checklist-id') || '').trim() || undefined;
                if (batchId && typeof _modal_grower_receiving_checklist !== 'undefined' && _modal_grower_receiving_checklist.show) {
                    _modal_grower_receiving_checklist.show(batchId, checklistId);
                }
            });
            $(document).on('click', '#intakeBatchesTableBody .js-intake-sample-btn, #giKanbanBoard .js-intake-sample-btn', function (e) {
                e.stopPropagation();
                const batchId = $(this).data('batch-id');
                const batchNumber = $(this).data('batch-number');
                const sampleId = ($(this).data('sample-submission-id') || '').trim();
                if (sampleId && typeof _growerIntakeGrid !== 'undefined' && _growerIntakeGrid.viewSample) {
                    _growerIntakeGrid.viewSample(sampleId);
                } else if (batchId && typeof _modal_grower_link_sample_to_batch !== 'undefined' && _modal_grower_link_sample_to_batch.show) {
                    _modal_grower_link_sample_to_batch.show(batchId, batchNumber);
                }
            });
            $(document).on('click', '#intakeBatchesTableBody .js-intake-release-btn, #giKanbanBoard .js-intake-release-btn', function (e) {
                e.preventDefault();
                e.stopPropagation();
                const batchId = $(this).data('batch-id');
                if (batchId && typeof _growerIntakeGrid !== 'undefined' && _growerIntakeGrid.moveBatchToRawStock) {
                    _growerIntakeGrid.moveBatchToRawStock(batchId);
                }
            });
            $(document).on('click', '#intakeBatchesTableBody .js-intake-edit, #giKanbanBoard .js-intake-edit', function (e) {
                e.preventDefault();
                e.stopPropagation();
                const batchId = $(this).data('batch-id');
                const checklistId = ($(this).data('receiving-checklist-id') || '').trim() || undefined;
                if (batchId && typeof _modal_grower_receiving_checklist !== 'undefined' && _modal_grower_receiving_checklist.show) {
                    _modal_grower_receiving_checklist.show(batchId, checklistId);
                } else if (typeof Swal !== 'undefined') {
                    Swal.fire('Error', 'Receiving checklist modal not loaded. Please refresh the page.', 'error');
                }
            });
            $(document).on('click', '#intakeBatchesTableBody .js-gi-fix-bags, #giKanbanBoard .js-gi-fix-bags', function (e) {
                e.preventDefault();
                e.stopPropagation();
                var kid = $(this).data('kernel-id');
                if (!kid || typeof MacBagFixer === 'undefined') return;
                MacBagFixer.open({ kernelId: kid, onDone: function () {
                    if (typeof dataFunctions !== 'undefined' && dataFunctions.clearCachePattern) dataFunctions.clearCachePattern('kernel_batches');
                    if (typeof _growerIntakeGrid !== 'undefined' && _growerIntakeGrid.loadIntakeBatches) _growerIntakeGrid.loadIntakeBatches(true);
                } });
            });
            $(document).on('click', '#intakeBatchesTableBody .js-intake-archive-btn, #giKanbanBoard .js-intake-archive-btn', function (e) {
                e.preventDefault();
                e.stopPropagation();
                const batchId = $(this).data('batch-id');
                if (batchId && typeof _growerIntakeGrid !== 'undefined' && _growerIntakeGrid.deleteBatch) {
                    _growerIntakeGrid.deleteBatch(batchId);
                }
            });
        },

        /** The view as it was left (period, search, sort, Lab testing, column filters), or the defaults. */
        restoreView: () => {
            const scope = _growerIntakeGrid;
            var v = typeof MacRemember !== 'undefined' ? MacRemember.get(REMEMBER_KEY, null) : null;
            v = v && typeof v === 'object' ? v : {};
            scope.periodFilter = /^(all|\d{4}(-[1-4])?)$/.test(String(v.period || '')) ? String(v.period) : 'all';
            scope.labOnly = v.labOnly === true;
            scope.sortKey = SORT_KEYS.indexOf(v.sortKey) >= 0 ? v.sortKey : 'date';
            scope.sortAsc = v.sortAsc === true;
            scope.colFilters = {};
            if (v.filters && typeof v.filters === 'object') {
                FILTER_KEYS.forEach((k) => { var t = v.filters[k]; if (typeof t === 'string' && t.trim()) scope.colFilters[k] = t.slice(0, 60); });
            }
            scope.showFilters = v.showFilters === true || Object.keys(scope.colFilters).length > 0;
            $('#searchIntakeBatchesInput').val(typeof v.search === 'string' ? v.search.slice(0, 100) : '');
            $('#giPeriodSel').val(scope.periodFilter);
            $('#giFilterRow .gi-flt').each(function () { $(this).val(scope.colFilters[$(this).attr('data-flt')] || ''); });
        },

        saveView: () => {
            const scope = _growerIntakeGrid;
            if (typeof MacRemember === 'undefined') return;
            MacRemember.set(REMEMBER_KEY, {
                period: scope.periodFilter, labOnly: scope.labOnly, sortKey: scope.sortKey, sortAsc: scope.sortAsc,
                filters: scope.colFilters, showFilters: scope.showFilters, search: String($('#searchIntakeBatchesInput').val() || '')
            });
        },

        /** Filter row open / closed, the count on the Filter button and the Clear link. */
        _syncFilterUi: () => {
            const scope = _growerIntakeGrid;
            var n = Object.keys(scope.colFilters).length;
            $('#giFilterRow').prop('hidden', !scope.showFilters);
            $('#giFilterBtn').toggleClass('active', scope.showFilters).attr('aria-pressed', scope.showFilters ? 'true' : 'false');
            $('#giFilterCount').prop('hidden', !n).text(n ? ' · ' + n : '');
            var anyOn = n > 0 || scope.labOnly || String($('#searchIntakeBatchesInput').val() || '').trim() !== '';
            $('#giClearFiltersBtn').prop('hidden', !anyOn);
            var $st = $('#giStageFlt');
            if ($st.length && $st.children().length <= 1) {
                $st.append(STAGES.map((x) => '<option value="' + escHtml(x.key) + '">' + escHtml(x.label) + '</option>').join(''));
                $st.val(scope.colFilters.stage || '');
            }
            $('#intakeBatchesTable .gi-sort').each(function () {
                var on = $(this).attr('data-sort') === scope.sortKey;
                $(this).toggleClass('is-sorted', on).find('.gi-sarr').html(on ? (scope.sortAsc ? ' &#9652;' : ' &#9662;') : '');
                $(this).closest('th').attr('aria-sort', on ? (scope.sortAsc ? 'ascending' : 'descending') : null);
            });
        },

        filterSamples: () => {
            const scope = _growerIntakeGrid;
            const searchTerm = ($('#searchSamplesInput').val() || '').toLowerCase();
            const statusFilter = $('#filterSampleStatus').val();
            const dateFilter = $('#filterSampleDate').val();
            const now = new Date();
            const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
            const weekAgo = new Date(today.getTime() - 7 * 24 * 60 * 60 * 1000);
            const monthAgo = new Date(today.getTime() - 30 * 24 * 60 * 60 * 1000);
            scope.filteredSamples = scope.samples.filter((sample) => {
                const matchesSearch = !searchTerm ||
                    (sample.submission_number && sample.submission_number.toLowerCase().indexOf(searchTerm) >= 0) ||
                    (sample.grower_name && sample.grower_name.toLowerCase().indexOf(searchTerm) >= 0) ||
                    (sample.status && sample.status.toLowerCase().indexOf(searchTerm) >= 0);
                const matchesStatus = !statusFilter || sample.status === statusFilter;
                let matchesDate = true;
                if (dateFilter && sample.delivery_date) {
                    const deliveryDate = new Date(sample.delivery_date);
                    if (dateFilter === 'today') matchesDate = deliveryDate >= today;
                    else if (dateFilter === 'week') matchesDate = deliveryDate >= weekAgo;
                    else if (dateFilter === 'month') matchesDate = deliveryDate >= monthAgo;
                }
                return matchesSearch && matchesStatus && matchesDate;
            });
            scope.renderSamples();
        },

        loadSamples: async (forceRefresh = false) => {
            const scope = _growerIntakeGrid;
            try {
                const samples = await dataFunctions.getSampleSubmissions(null, forceRefresh);
                scope.samples = samples || [];
                scope.filteredSamples = scope.samples;
                scope.renderSamples();
            } catch (error) {
                console.error('Error loading samples:', error);
                scope.showError('Error loading samples: ' + error.message);
            }
        },

        renderSamples: () => {
            const scope = _growerIntakeGrid;
            const tbody = $('#samplesTableBody');
            if (!tbody.length) return;
            tbody.empty();
            if (scope.filteredSamples.length === 0) {
                if (scope.samples.length === 0) {
                    tbody.html('<tr><td colspan="7" class="text-center text-muted py-4"><i class="fas fa-info-circle me-2"></i>No sample submissions found. Click "New Sample Submission" to create one.</td></tr>');
                } else {
                    tbody.html('<tr><td colspan="7" class="text-center text-muted py-4"><i class="fas fa-filter me-2"></i>No samples match your search criteria. Try adjusting your filters.</td></tr>');
                }
                return;
            }
            scope.filteredSamples.forEach((sample) => {
                const row = '<tr><td>' + (sample.submission_number || 'N/A') + '</td><td>' + (sample.grower_name || 'N/A') + '</td><td>' + ((typeof _common !== 'undefined' && _common.formatDateDDMMYYYY ? _common.formatDateDDMMYYYY(sample.delivery_date) : sample.delivery_date) || 'N/A') + '</td><td>' + (sample.wet_nut_in_shell_kg || '0') + '</td><td>' + (sample.moisture_content_percentage || '0') + '%</td><td><span class="badge bg-info">' + (sample.status || 'pending') + '</span></td><td><button class="btn btn-sm btn-outline-primary js-view-sample" data-sample-id="' + sample.id + '"><i class="fas fa-eye"></i></button></td></tr>';
                tbody.append(row);
            });
            tbody.find('.js-view-sample').on('click', function () {
                const sampleId = $(this).data('sample-id');
                if (sampleId) scope.viewSample(sampleId);
            });
        },

        /** Search box, period, stage chip and Lab review back to "everything". */
        resetFilters: () => {
            const scope = _growerIntakeGrid;
            $('#giPeriodSel').val('all');
            scope.periodFilter = 'all';
            scope.clearFilters();
        },

        /** Clear filters: search, column filters and Lab testing. The period stays as chosen. */
        clearFilters: () => {
            const scope = _growerIntakeGrid;
            $('#searchIntakeBatchesInput').val('');
            $('#giFilterRow .gi-flt').val('');
            scope.colFilters = {};
            scope.stageFilter = '';
            scope.labOnly = false;
            scope.saveView();
        },

        /** Period box like MacView's: All years, then each financial year (April-March) and its quarters. */
        _fillPeriods: (all) => {
            const scope = _growerIntakeGrid;
            var $s = $('#giPeriodSel');
            if (!$s.length) return;
            var yes = {};
            all.forEach((b) => {
                var d = String(b.received_date || '').slice(0, 10);
                if (!/^\d{4}-\d{2}/.test(d)) return;
                var y = Number(d.slice(0, 4)), m = Number(d.slice(5, 7));
                yes[m >= 4 ? y + 1 : y] = 1;
            });
            var list = Object.keys(yes).map(Number).sort((a, b) => b - a);
            if (!list.length) return;   // nothing loaded yet: keep the remembered period until there are years to show
            var key = list.join(',');
            if ($s.data('years') === key) return;
            $s.data('years', key);
            var q = ['Apr–Jun', 'Jul–Sept', 'Oct–Dec', 'Jan–Mar'];
            var html = '<option value="all">All years</option>';
            list.forEach((ye) => {
                html += '<optgroup label="YE' + ye + '"><option value="' + ye + '">YE' + ye + ' · full year</option>';
                for (var i = 1; i <= 4; i++) html += '<option value="' + ye + '-' + i + '">YE' + ye + ' Q' + i + ' · ' + q[i - 1] + ' ' + (i < 4 ? ye - 1 : ye) + '</option>';
                html += '</optgroup>';
            });
            $s.html(html).val(scope.periodFilter);
            if ($s.val() == null) { $s.val('all'); scope.periodFilter = 'all'; }
        },

        /** [from, to] received dates the period box keeps (null = all). Financial year YE<y> = Apr y-1 .. Mar y. */
        _periodRange: () => {
            const p = String(_growerIntakeGrid.periodFilter || 'all');
            var m = /^(\d{4})(?:-(\d))?$/.exec(p);
            if (!m) return null;
            var ye = Number(m[1]);
            if (!m[2]) return [(ye - 1) + '-04-01', ye + '-03-31'];
            var qi = Number(m[2]);
            var starts = [[ye - 1, 4], [ye - 1, 7], [ye - 1, 10], [ye, 1]];
            var st = starts[qi - 1];
            var end = new Date(st[0], st[1] - 1 + 3, 0);
            return [st[0] + '-' + String(st[1]).padStart(2, '0') + '-01', isoDay(end)];
        },

        /** Lab result needs a look: no results yet, out of spec, marginal, on hold or rejected. */
        _labNeedsLook: (b) => {
            const lab = _growerIntakeGrid.labById[b.id];
            if (!lab) return false;
            return lab.auto_result === 'none' || ['fail', 'hold', 'reject'].indexOf(lab.outcome) >= 0 || (lab.marginal || []).length > 0;
        },

        filterIntakeBatches: () => {
            const scope = _growerIntakeGrid;
            const searchTerm = ($('#searchIntakeBatchesInput').val() || '').toLowerCase();
            const gib = (typeof _giBags !== 'undefined') ? _giBags : null;
            const all = scope.intakeBatches.map((b) => classifyBatch(b, gib));
            scope._fillPeriods(all);
            const range = scope._periodRange();
            var rows = all.filter((b) => {
                const matchesSearch = !searchTerm ||
                    (b.batch_number && (b.batch_number.toLowerCase().indexOf(searchTerm) >= 0 || macBatchNo.matches(b.batch_number, searchTerm))) ||
                    (b.grower_name && b.grower_name.toLowerCase().indexOf(searchTerm) >= 0);
                var d = String(b.received_date || '').slice(0, 10);
                const matchesPeriod = !range || (d >= range[0] && d <= range[1]);
                return matchesSearch && matchesPeriod;
            });
            if (scope.labOnly) rows = rows.filter(scope._labNeedsLook);
            rows = scope._applyColumnFilters(rows);
            var dir = scope.sortAsc ? 1 : -1;
            var byDate = (a, b) => {
                var da = String(a.received_date || ''), db = String(b.received_date || '');
                if (da !== db) return da < db ? -dir : dir;
                return String(a.batch_number || '').localeCompare(String(b.batch_number || ''), 'en', { numeric: true }) * dir;
            };
            if (scope.sortKey === 'date') {
                rows = rows.slice().sort(byDate);
            } else {
                // Other columns: blanks always last, ties in date order (newest first).
                var key = scope.sortKey, vals = new Map();
                rows.forEach((b) => vals.set(b, scope._colVal(key, b, scope._rowInfo(b))));
                rows = rows.slice().sort((a, b) => {
                    var x = vals.get(a), y = vals.get(b);
                    var xe = x == null || x === '', ye = y == null || y === '';
                    if (xe || ye) return xe && ye ? 0 : xe ? 1 : -1;
                    var c = NUM_COLS[key] ? x - y : String(x).localeCompare(String(y), 'en', { numeric: true, sensitivity: 'base' });
                    if (c) return c * dir;
                    return String(b.received_date || '').localeCompare(String(a.received_date || ''));
                });
            }
            scope.filteredIntakeBatches = rows;
            scope.renderTotals(rows);
            scope._syncFilterUi();
            $('#giLabReviewBtn').toggleClass('active', scope.labOnly).attr('aria-pressed', scope.labOnly ? 'true' : 'false');
            scope.renderIntakeBatches();
            scope._loadQuality(all);
        },

        /** A column's value for one row, as filtered and sorted (numbers for number columns, text otherwise). */
        _colVal: (key, b, r) => {
            switch (key) {
                case 'date': return String(b.received_date || '').slice(0, 10);
                case 'batch': return macBatchNo.format(String(b.batch_number || ''));
                case 'job': return r.job != null && r.job !== '' && isFinite(Number(r.job)) ? Number(r.job) : null;
                case 'supplier': return String(b.grower_name || '').trim();
                case 'sample': return !isIntakeStage(b) ? ((b._released || (b.has_ziplock_sample && b.has_5kg_sample)) ? 'done' : '') : ((b.has_ziplock_sample && b.has_5kg_sample) ? 'done' : 'due');
                case 'storage':
                    if (!r.st) return '';
                    if (r.st.notPlaced > 0) return 'To place';
                    if (r.st.allCracked) return 'Cracked';
                    return (r.st.places || []).join(', ');
                case 'stage': return r.stage;
                case 'truck': return r.truck;
                default: return r[key] != null ? r[key] : null;
            }
        },

        /** Keep the rows that pass every column filter (text contains; number columns take numTest's forms). */
        _applyColumnFilters: (rows) => {
            const scope = _growerIntakeGrid;
            var keys = Object.keys(scope.colFilters).filter((k) => FILTER_KEYS.indexOf(k) >= 0);
            if (scope.pricesHidden) keys = keys.filter((k) => k !== 'truck');
            if (!keys.length) return rows;
            var tests = keys.map((k) => {
                var raw = String(scope.colFilters[k]), low = raw.toLowerCase().trim();
                if (k === 'sample' || k === 'stage') return (b, r) => scope._colVal(k, b, r) === raw;
                if (k === 'nis' && WEIGHT_WORDS[low]) return (b, r) => r.weight === WEIGHT_WORDS[low];
                if (k === 'batch') return (b) => macBatchNo.matches(String(b.batch_number || ''), raw) ||
                    macBatchNo.format(String(b.batch_number || '')).toLowerCase().indexOf(low) >= 0;
                if (k === 'date') return (b) => {
                    var d = String(b.received_date || '').slice(0, 10);
                    var shown = /^\d{4}-\d{2}-\d{2}$/.test(d) ? (parseInt(d.slice(8, 10), 10) + ' ' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][parseInt(d.slice(5, 7), 10) - 1] + ' ' + d.slice(0, 4)) : '';
                    return d.indexOf(low) >= 0 || shown.toLowerCase().indexOf(low) >= 0;
                };
                var nt = NUM_COLS[k] ? numTest(raw) : null;
                if (nt) return (b, r) => nt(scope._colVal(k, b, r));
                return (b, r) => { var v = scope._colVal(k, b, r); return v != null && String(v).toLowerCase().indexOf(low) >= 0; };
            });
            return rows.filter((b) => { var r = scope._rowInfo(b); return tests.every((t) => t(b, r)); });
        },

        /** Figures for one row: kg, bags, quality and where the bags are. */
        _rowInfo: (b) => {
            const scope = _growerIntakeGrid;
            const gib = (typeof _giBags !== 'undefined') ? _giBags : null;
            var st = gib && gib.batchStats ? gib.batchStats(b.id) : null;
            var lab = scope.labById[b.id] || null;
            var perf = scope.perfByBatch[batchNorm(b.batch_number)] || null;
            var num = function (v) { return v == null || v === '' || !isFinite(Number(v)) ? null : Number(v); };
            var nis = num(b.actual_wet_nis_kg) != null ? num(b.actual_wet_nis_kg) : num(b.wet_nis_received_kg);
            var ex = scope.extras[b.id] || null;
            var moist = lab && lab.values ? num(lab.values.moisture) : null;
            var pv = lab && lab.values ? num(lab.values.pv) : null;
            var ffa = lab && lab.values ? num(lab.values.ffa) : null;
            if (moist == null && perf) moist = num(perf.moisture);
            // Every other row (past intake, or MacView's imported deliveries): get_receiving_extras.
            if (moist == null && ex) moist = num(ex.moisture);
            if (pv == null && ex) pv = num(ex.pv);
            if (ffa == null && ex) ffa = num(ex.ffa);
            return {
                stage: stageKey(b), nis: nis, st: st, lab: lab,
                bags: st ? st.bags : (ex && ex.bags != null ? num(ex.bags) : null),
                moist: moist, pv: pv, ffa: ffa,
                job: ex && ex.job != null ? String(ex.job) : null,
                weight: ex ? ex.weight || null : null,
                weighed: ex && ex.weighed != null ? num(ex.weighed) : null,
                truck: ex && !scope.pricesHidden ? num(ex.truck_per_kg) : null,
                sharedN: ex && ex.shared_n != null ? num(ex.shared_n) : null,
                skr: perf ? num(perf.skr) : null,
                uskr: perf ? num(perf.uskr) : null,
                stockKg: st ? st.stockKg : (b._inProduction ? 0 : (nis || 0))
            };
        },

        /** MacView's summary line. Transport (R/kg, weighted by kg) only for roles that see prices. */
        renderTotals: (rows) => {
            const scope = _growerIntakeGrid;
            var $t = $('#giTotals');
            if (!$t.length) return;
            var kg = 0, stock = 0, awaiting = 0, over = 0, marginal = 0, trR = 0, trKg = 0;
            var w = { skr: [0, 0], uskr: [0, 0], moist: [0, 0] };
            rows.forEach((b) => {
                var r = scope._rowInfo(b);
                kg += r.nis || 0;
                if (r.truck != null && r.nis > 0) { trR += r.truck * r.nis; trKg += r.nis; }
                stock += r.stockKg || 0;
                ['skr', 'uskr', 'moist'].forEach((k) => {
                    if (r[k] != null && r.nis > 0) { w[k][0] += r[k] * r.nis; w[k][1] += r.nis; }
                });
                if (isIntakeStage(b) && !(b.has_ziplock_sample && b.has_5kg_sample)) awaiting++;
                if (r.lab && (r.lab.outcome === 'fail' || r.lab.outcome === 'reject')) over++;
                else if (r.lab && (r.lab.marginal || []).length) marginal++;
            });
            var avg = function (k) { return w[k][1] > 0 ? pct1(w[k][0] / w[k][1]) + '%' : '–'; };
            var part = function (label, value) { return '<span>' + escHtml(label) + ': <b>' + escHtml(value) + '</b></span>'; };
            $t.html(part('Deliveries', rows.length) + part('Nut in shell', _common.formatKg(kg) + ' kg') +
                part('SKR (weighted)', avg('skr')) + part('USKR', avg('uskr')) + part('Moisture', avg('moist')) +
                (scope.pricesHidden ? '' : part('Transport', trKg > 0 ? 'R ' + (trR / trKg).toFixed(2) + '/kg' : '–')) +
                part('Awaiting sample analysis', awaiting) + part('Overspec', over) + part('Marginal', marginal) +
                part('Still in stock', _common.formatKg(stock) + ' kg'));
        },

        /** Quality figures, loaded once per row: SKR / USKR / moisture per batch from get_supplier_performance
         *  (one call for the dates on screen), and each at-intake delivery's lab result (get_kernel_intake_lab).
         *  Either missing (role or database) just leaves a dash. */
        _loadQuality: (all) => {
            const scope = _growerIntakeGrid;
            var df = typeof dataFunctions !== 'undefined' ? dataFunctions : null;
            if (!df) return;
            scope._loadExtras(all, df);
            var earliest = '';
            all.forEach((b) => { var d = String(b.received_date || '').slice(0, 10); if (d && (!earliest || d < earliest)) earliest = d; });
            if (earliest && typeof df.getSupplierPerformance === 'function' && !scope._perfBusy && (!scope._perfFrom || earliest < scope._perfFrom)) {
                scope._perfBusy = true;
                var from = earliest;
                df.getSupplierPerformance(from, isoDay(new Date())).then((r) => {
                    var map = {};
                    (r && Array.isArray(r.deliveries) ? r.deliveries : []).forEach((d) => {
                        var k = batchNorm(d.batch);
                        if (!k) return;
                        var cur = map[k] || {};
                        map[k] = {
                            skr: cur.skr != null ? cur.skr : d.skr,
                            uskr: cur.uskr != null ? cur.uskr : d.uskr,
                            moisture: cur.moisture != null ? cur.moisture : d.moisture
                        };
                    });
                    scope.perfByBatch = map;
                    scope._perfFrom = from;
                }).catch(() => { scope._perfFrom = from; }).then(() => {
                    scope._perfBusy = false;
                    scope.filterIntakeBatches();
                });
            }
            if (typeof df.getKernelIntakeLab !== 'function') return;
            var want = all.filter((b) => isIntakeStage(b) && b.id && !(b.id in scope.labById) && !scope._labBusy[b.id]).slice(0, LAB_FETCH_CAP);
            if (!want.length) return;
            want.forEach((b) => { scope._labBusy[b.id] = true; });
            var i = 0;
            var worker = () => {
                if (i >= want.length) return Promise.resolve();
                var b = want[i++];
                return df.getKernelIntakeLab(b.id).then((lab) => { scope.labById[b.id] = lab || null; })
                    .catch(() => { scope.labById[b.id] = null; })
                    .then(() => { delete scope._labBusy[b.id]; return worker(); });
            };
            Promise.all([worker(), worker(), worker(), worker()]).then(() => scope.filterIntakeBatches());
        },

        /** Job, PV / FFA, spec bands, weighed status and truck R/kg for every row, in one call
         *  (get_receiving_extras, migration 20261211090000). Before that is applied the cells stay as they were. */
        _loadExtras: (all, df) => {
            const scope = _growerIntakeGrid;
            if (scope._extrasBusy || typeof df.getReceivingExtras !== 'function') return;
            var want = all.map((b) => b.id).filter((id) => id && !(id in scope.extras));
            if (!want.length) return;
            scope._extrasBusy = true;
            df.getReceivingExtras(want.slice(0, 1000)).then((r) => {
                var rows = (r && r.rows) || {};
                want.forEach((id) => { scope.extras[id] = rows[id] || null; });
                if (r) {
                    scope.extrasLimits = r.limits || {};
                    scope.pricesHidden = r.prices_hidden !== false;
                }
                $('#intakeBatchesTable').toggleClass('gi-no-truck', scope.pricesHidden);
            }).catch(() => {
                want.forEach((id) => { scope.extras[id] = null; });
            }).then(() => {
                scope._extrasBusy = false;
                scope.filterIntakeBatches();
            });
        },

        loadIntakeBatches: async (forceRefresh) => {
            const scope = _growerIntakeGrid;
            const df =
                typeof _dataFunctions !== 'undefined' && _dataFunctions && typeof _dataFunctions.getKernelBatches === 'function'
                    ? _dataFunctions
                    : typeof dataFunctions !== 'undefined' && dataFunctions && typeof dataFunctions.getKernelBatches === 'function'
                      ? dataFunctions
                      : null;
            if (!df) {
                console.error('[Grower Intake] dataFunctions.getKernelBatches not available');
                scope.intakeBatches = [];
                scope.filterIntakeBatches();
                if (typeof Swal !== 'undefined') {
                    Swal.fire({
                        icon: 'error',
                        title: 'Cannot load batches',
                        text: 'Data layer not ready. Refresh the page or sign in again.'
                    });
                }
                return;
            }
            try {
                // Every active delivery whatever its status (the period box does the filtering); 500 is the server's page size.
                const all = await df.getKernelBatches(null, forceRefresh, { status: null, limit: 500 });
                scope.intakeBatches = all || [];
                if (forceRefresh) { scope.labById = {}; scope._labBusy = {}; scope.extras = {}; }
                scope.filterIntakeBatches();
                if (typeof _giBags !== 'undefined') _giBags.load();
            } catch (e) {
                console.error('Error loading intake batches:', e);
                scope.intakeBatches = [];
                scope.filterIntakeBatches();
                var msg = (e && e.message) ? String(e.message) : 'Could not load grower intake batches.';
                if (typeof Swal !== 'undefined') {
                    Swal.fire({
                        icon: 'warning',
                        title: 'Failed to load batches',
                        text: msg,
                        footer: '<span class="small text-muted">Try Refresh (Ctrl+F5). If you were signed out, sign in again.</span>'
                    });
                }
            }
        },

        /** Update one batch's actual weight in memory and re-render (so table shows new value without waiting for refetch). */
        setBatchActualWeight: (batchId, actualWetNisKg, suppliedKg) => {
            const scope = _growerIntakeGrid;
            const id = (batchId || '').toString().trim();
            if (!id) return;
            const idLower = id.toLowerCase();
            const batch = scope.intakeBatches.find((b) => {
                if (!b) return false;
                const bid = (b.id != null ? String(b.id) : '').trim();
                const bnum = (b.batch_number != null ? String(b.batch_number) : '').trim();
                return bid.toLowerCase() === idLower || bnum === id;
            });
            if (batch) {
                batch.actual_wet_nis_kg = actualWetNisKg != null ? Number(actualWetNisKg) : null;
                if (suppliedKg != null) batch.wet_nis_received_kg = Number(suppliedKg);
                batch.weight_difference_kg = (batch.wet_nis_received_kg != null && batch.actual_wet_nis_kg != null)
                    ? batch.wet_nis_received_kg - batch.actual_wet_nis_kg : null;
                scope.filterIntakeBatches();
            }
        },

        renderIntakeBatches: () => {
            const scope = _growerIntakeGrid;
            const tbody = $('#intakeBatchesTableBody');
            if (!tbody.length) return;
            var COLS = 16;
            if (scope.filteredIntakeBatches.length === 0) {
                var filtered = Object.keys(scope.colFilters).length || scope.labOnly || String($('#searchIntakeBatchesInput').val() || '').trim();
                tbody.html('<tr><td colspan="' + COLS + '" class="text-center text-muted py-4">' +
                    (scope.intakeBatches.length === 0 ? 'No deliveries at intake. Use + New delivery to book a truck in.'
                        : 'No deliveries match ' + (filtered ? 'the filters in this period. <button type="button" class="btn btn-link btn-sm p-0 align-baseline js-gi-clear">Clear filters</button>' : 'this period.')) + '</td></tr>');
                tbody.find('.js-gi-clear').on('click', () => { scope.clearFilters(); scope.filterIntakeBatches(); });
                return;
            }
            var limits = scope.extrasLimits || {};
            // MacView's spec colours on Moist / PV / FFA: green within spec, amber marginal, red overspec.
            var specCell = function (key, v, dp) {
                if (v == null || !isFinite(v)) return '<td class="text-end">–</td>';
                var txt = escHtml(Number(v).toFixed(dp)), band = specBand(limits, key, v), l = limits[key];
                if (!band) return '<td class="text-end">' + txt + '</td>';
                var tip = BAND_WORD[band] + (l ? ' · within ' + (l.direction === 'min' ? '≥ ' : '≤ ') + l.green + ', marginal to ' + l.yellow : '');
                return '<td class="text-end"><span class="gi-spec gi-spec-' + band + '" title="' + escHtml(tip) + '">' + txt + '</span></td>';
            };
            var WT = {
                act: ['ACT', 'Actual weight: every bag weighed'],
                part: [null, 'Some bags weighed; the rest are still estimates'],
                est: ['EST', 'Estimate / supplier declared until weighed']
            };
            var wtTag = function (r) {
                var t = WT[r.weight];
                if (!t) return '';
                var label = r.weight === 'part' ? (r.weighed + '/' + r.bags) : t[0];
                var tip = r.weight === 'part' ? r.weighed + ' of ' + r.bags + ' bags weighed; the rest are still estimates' : t[1];
                return '<span class="gi-wt gi-wt-' + r.weight + '" title="' + escHtml(tip) + '">' + escHtml(label) + '</span>';
            };
            var truckCell = function (r) {
                if (r.truck == null) return '<td class="text-end gi-col-truck">–</td>';
                return '<td class="text-end gi-col-truck">R ' + escHtml(r.truck.toFixed(2)) +
                    (r.sharedN > 1 ? '<span class="text-muted" title="' + escHtml('Shared truck: ' + r.sharedN + ' deliveries, cost split by kg') + '"> &#8644;</span>' : '') + '</td>';
            };
            var gib = (typeof _giBags !== 'undefined') ? _giBags : null;
            var months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
            var shortMonths = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
            var STAGE_N = { receiving: 1, intake_received: 2, quality_approved: 3, released: 4, production: 5, qa: 5, complete: 5 };
            var LOC_TONE = { drying: 'drying', shelter: 'shelter', fuels_depot: 'fuels-depot' };
            var fmtKg = function (v) { return v == null ? '–' : _common.formatKg(v); };
            var num = function (v, dp) { return '<td class="text-end">' + (v == null ? '–' : escHtml(Number(v).toFixed(dp == null ? 1 : dp))) + '</td>'; };
            var wavg = function (infos, k) {
                var a = 0, n = 0;
                infos.forEach(function (r) { if (r[k] != null && r.nis > 0) { a += r[k] * r.nis; n += r.nis; } });
                return n > 0 ? a / n : null;
            };

            // Month breaks only make sense in date order (MacView); any other sort is one flat list.
            var monthly = scope.sortKey === 'date';
            var groups = [], byKey = {};
            scope.filteredIntakeBatches.forEach((b) => {
                var key = monthly ? String(b.received_date || '').slice(0, 7) : 'all';
                if (!byKey[key]) { byKey[key] = { key: key, rows: [] }; groups.push(byKey[key]); }
                byKey[key].rows.push(b);
            });

            var html = '';
            groups.forEach((g) => {
                var infos = g.rows.map(scope._rowInfo);
                var kg = 0, bags = 0, due = 0, inStock = 0, sup = {};
                infos.forEach((r, i) => {
                    var b = g.rows[i];
                    kg += r.nis || 0;
                    bags += r.bags || 0;
                    if (isIntakeStage(b) && !(b.has_ziplock_sample && b.has_5kg_sample)) due++;
                    if (r.stockKg > 0.005) inStock++;
                    var name = String(b.grower_name || '').trim().toLowerCase();
                    if (name) sup[name] = 1;
                });
                var label = 'No date', fy = '';
                if (/^\d{4}-\d{2}$/.test(g.key)) {
                    var y = Number(g.key.slice(0, 4)), m = Number(g.key.slice(5, 7));
                    label = months[m - 1] + ' ' + y;
                    fy = 'YE' + (m >= 4 ? y + 1 : y) + ' · Q' + (Math.floor(((m + 8) % 12) / 3) + 1);
                }
                var nSup = Object.keys(sup).length;
                var pc = function (v, dp) { return '<td class="text-end">' + (v == null ? '' : escHtml(Number(v).toFixed(dp == null ? 1 : dp))) + '</td>'; };
                var trAvg = wavg(infos.map((r) => ({ v: r.truck, nis: r.nis })), 'v');
                if (!monthly) {
                    label = 'Sorted by ' + $('#intakeBatchesTable .gi-sort[data-sort="' + scope.sortKey + '"]').clone().children().remove().end().text().trim();
                    fy = 'sort by Date to group by month again';
                }
                html += '<tr class="mrow mlabel"><td colspan="' + COLS + '"><b>' + escHtml(label) + '</b>' + (fy ? '<span>' + escHtml(fy) + '</span>' : '') + '</td></tr>' +
                    '<tr class="mrow mfig"><td></td><td>' + g.rows.length + (g.rows.length === 1 ? ' batch' : ' batches') + '</td><td></td>' +
                    '<td>' + nSup + (nSup === 1 ? ' supplier' : ' suppliers') + '</td>' +
                    '<td class="text-end">' + escHtml(_common.formatKg(kg)) + '</td><td class="text-end">' + (bags ? escHtml(bags) : '') + '</td>' +
                    pc(wavg(infos, 'moist')) + pc(wavg(infos, 'skr')) + pc(wavg(infos, 'uskr')) +
                    '<td>' + (due ? due + ' due' : '') + '</td>' + pc(wavg(infos, 'pv'), 2) + pc(wavg(infos, 'ffa'), 2) +
                    '<td class="text-end gi-col-truck">' + (trAvg == null ? '' : 'R ' + escHtml(trAvg.toFixed(2))) + '</td>' +
                    '<td></td><td>' + (inStock ? inStock + ' in stock' : '') + '</td><td></td></tr>';

                g.rows.forEach((b, i) => {
                    var r = infos[i];
                    const checklistDone = !!b.has_receiving_checklist;
                    const sampleDone = !!b.has_ziplock_sample && !!b.has_5kg_sample;
                    const canRelease = checklistDone && sampleDone;
                    var batchNum = (b.batch_number || '').toString();
                    var id = escHtml(b.id);
                    var codeTxt = escHtml(macBatchNo.format(batchNum));
                    var batchCell = !isIntakeStage(b)
                        ? '<span class="mac-codelink">' + codeTxt + '</span>'
                        : '<a href="#" class="mac-codelink js-intake-batch-number-link" role="button" data-batch-id="' + id + '" data-has-checklist="' + (checklistDone ? '1' : '0') +
                          '" data-sample-done="' + (sampleDone ? '1' : '0') + '">' + codeTxt + '</a>';

                    // Sample: MacView's "Do" button runs our next intake step (Receiving checklist, then the batch sample).
                    var sample;
                    if (!isIntakeStage(b)) sample = (b._released || sampleDone) ? '<span class="rsabtn done is-ro">&#10003; Done</span>' : '–';
                    else if (!checklistDone) sample = '<button type="button" class="rsabtn js-intake-checklist-btn" data-batch-id="' + id + '" title="Receiving checklist, then the intake sample"><i class="fas fa-vial" aria-hidden="true"></i> Do</button>';
                    else if (!sampleDone) sample = '<button type="button" class="rsabtn js-intake-sample-btn" data-batch-id="' + id + '" data-batch-number="' + escHtml(batchNum) + '" title="Take the intake sample"><i class="fas fa-vial" aria-hidden="true"></i> Do</button>';
                    else sample = '<button type="button" class="rsabtn done js-intake-sample-btn" data-batch-id="' + id + '" data-batch-number="' + escHtml(batchNum) + '" title="View the 5 kg sample analysis (sound kernel)">&#10003; Done</button>';

                    var store = '–';
                    if (r.st) {
                        if (r.st.notPlaced > 0) store = '<a href="#" class="toplace js-gi-toplace" title="' + escHtml(r.st.notPlaced + (r.st.notPlaced === 1 ? ' bag is' : ' bags are') + ' waiting to be placed in Stockholding') + '">To place</a>';
                        else if (r.st.allCracked) store = '<span class="lchip" style="--lc: var(--mac-bag-cracked)">Cracked</span>';
                        else {
                            var first = r.st.places[0] || '';
                            var tone = /^Silo /.test(first) ? 'in-silo' : (LOC_TONE[(r.st.codes || [])[0]] || 'other-area');
                            store = '<span class="lchip" style="--lc: var(--mac-bag-' + tone + ')" title="' + escHtml(r.st.places.join(', ')) + '">' + escHtml(first) +
                                (r.st.places.length > 1 ? ' +' + (r.st.places.length - 1) : '') + '</span>';
                        }
                    }

                    var stage = '<span class="badge sbadge" style="--sc: var(--mac-stage-' + (STAGE_N[r.stage] || 1) + ')">' + escHtml(stageLabel(r.stage)) + '</span>';
                    if (r.lab) {
                        var o = r.lab.outcome, extra = '';
                        if (o === 'fail' || o === 'reject') extra = '<span class="badge mac-pill-danger" title="' + escHtml((r.lab.fail_reasons || []).join('; ')) + '">' + (o === 'reject' ? 'Rejected' : 'Overspec') + '</span>';
                        else if (o === 'hold') extra = '<span class="badge mac-pill-warning">On hold</span>';
                        else if ((r.lab.marginal || []).length) extra = '<span class="badge mac-pill-warning" title="' + escHtml(r.lab.marginal.join('; ')) + '">Marginal</span>';
                        if (extra) stage += ' <a href="#" class="gi-lab-link js-gi-lab" data-kernel-id="' + id + '" title="Open the lab results">' + extra + '</a>';
                    }

                    // Row pencil: our edit, release, bags and archive.
                    var items = [];
                    if (isIntakeStage(b)) {
                        items.push('<a class="dropdown-item js-intake-edit" href="#" data-batch-id="' + id + '"><i class="fas fa-pen me-2"></i>Edit delivery (receiving checklist)</a>');
                        items.push(canRelease
                            ? '<a class="dropdown-item js-intake-release-btn" href="#" data-batch-id="' + id + '"><i class="fas fa-arrow-right me-2"></i>Release to production</a>'
                            : '<span class="dropdown-item text-muted">Release to production (after checklist and sample)</span>');
                    }
                    if (r.st) items.push('<a class="dropdown-item js-gib-toggle" href="#" data-kernel-id="' + id + '"><i class="fas fa-boxes-stacked me-2"></i>Bags</a>');
                    // Wrong bags on a batch (Speedy, 11 Dec 2026): remove several, or move them to the batch they belong on.
                    if (typeof MacBagFixer !== 'undefined' && (isIntakeStage(b) || String(b.status || '').toLowerCase() === 'production')) {
                        items.push('<a class="dropdown-item js-gi-fix-bags" href="#" data-kernel-id="' + id + '"><i class="fas fa-right-left me-2"></i>Fix bags (remove or move to another batch)</a>');
                    }
                    if (r.lab) items.push('<a class="dropdown-item js-gi-lab" href="#" data-kernel-id="' + id + '"><i class="fas fa-flask me-2"></i>Lab results</a>');
                    if (isIntakeStage(b) && typeof hasAction === 'function' && hasAction('kernel.batch.archive')) items.push('<a class="dropdown-item js-intake-archive-btn text-secondary" href="#" data-batch-id="' + id + '"><i class="fas fa-archive me-2"></i>Archive batch</a>');
                    var pencil = items.length ? '<div class="dropdown mac-table-actions"><button class="gi-pencil" type="button" id="giAct' + id + '" data-bs-toggle="dropdown" aria-expanded="false" aria-label="Edit">' +
                        '<i class="fas fa-pencil" aria-hidden="true"></i></button><ul class="dropdown-menu dropdown-menu-end" aria-labelledby="giAct' + id + '">' +
                        items.map(function (x) { return '<li>' + x + '</li>'; }).join('') + '</ul></div>' : '';

                    var d = String(b.received_date || '').slice(0, 10);
                    var dateTxt = /^\d{4}-\d{2}-\d{2}$/.test(d) ? parseInt(d.slice(8, 10), 10) + ' ' + shortMonths[parseInt(d.slice(5, 7), 10) - 1] : '–';
                    var wetTitle = (b.actual_wet_nis_kg != null ? 'Weighed ' + fmtKg(b.actual_wet_nis_kg) + ' kg' : 'Not weighed yet') + (b.wet_nis_received_kg != null ? ' · declared ' + fmtKg(b.wet_nis_received_kg) + ' kg' : '');
                    html += '<tr class="js-intake-batch-row" data-batch-id="' + id + '">' +
                        '<td title="' + escHtml(_common.formatDateDDMMYYYY ? _common.formatDateDDMMYYYY(b.received_date) : d) + '">' + escHtml(dateTxt) + '</td>' +
                        '<td>' + batchCell + '</td><td class="text-end">' + (r.job ? escHtml(r.job) : '–') + '</td>' +
                        '<td class="intake-col-grower" title="' + escHtml(b.grower_name || '') + '">' + escHtml(b.grower_name || '') + '</td>' +
                        '<td class="text-end" title="' + escHtml(wetTitle) + '">' + escHtml(fmtKg(r.nis)) + wtTag(r) + '</td>' +
                        '<td class="text-end">' + (r.bags == null ? '–' : escHtml(r.bags)) + '</td>' +
                        specCell('moisture', r.moist, 1) + num(r.skr) + num(r.uskr) +
                        '<td>' + sample + '</td>' + specCell('pv', r.pv, 2) + specCell('ffa', r.ffa, 2) + truckCell(r) +
                        '<td>' + store + '</td><td class="gi-stage-cell">' + stage + '</td>' +
                        '<td class="intake-col-actions mac-table-actions-col">' + pencil + '</td></tr>' +
                        (gib ? gib.tableRow(b.id, COLS) : '');
                });
            });
            tbody.html(html);
            MacTableActions.init(document.getElementById('intakeBatchesTable'));
        },

        toggleView: () => { _growerIntakeGrid.filterIntakeBatches(); },

        renderKanbanIntake: () => {
            const scope = _growerIntakeGrid;
            if (typeof KanbanHelper === 'undefined') return;

            KanbanHelper.render('giKanbanBoard', INTAKE_KANBAN_COLUMNS, scope.filteredIntakeBatches.filter(function (b) { return !b._inProduction; }), getIntakeColumnKey, function (b) {
                var batchNum = (b.batch_number || '').toString();
                var esc = KanbanHelper._esc;
                var receivedDate = (typeof _common !== 'undefined' && _common.formatDateDDMMYYYY ? _common.formatDateDDMMYYYY(b.received_date) : b.received_date) || '';
                var checklistDone = !!b.has_receiving_checklist;
                var sampleDone = !!b.has_ziplock_sample && !!b.has_5kg_sample;
                var canRelease = checklistDone && sampleDone;

                var stage1Html;
                if (!checklistDone) {
                    stage1Html = '<button type="button" class="btn btn-sm btn-primary js-intake-checklist-btn" data-batch-id="' + b.id + '" title="Receiving checklist"><i class="fas fa-clipboard-check me-1"></i>Checklist</button>';
                } else if (!sampleDone) {
                    stage1Html = '<button type="button" class="btn btn-sm btn-primary js-intake-sample-btn" data-batch-id="' + b.id + '" data-batch-number="' + esc(batchNum) + '" title="Take the batch sample"><i class="fas fa-vial me-1"></i>Take sample</button>';
                } else {
                    stage1Html = '<button type="button" class="btn btn-sm btn-outline-secondary js-intake-sample-btn" data-batch-id="' + b.id + '" data-batch-number="' + esc(batchNum) + '" title="View the batch sample"><i class="fas fa-check"></i><span class="visually-hidden">View sample</span></button>';
                }

                var releaseHtml = canRelease
                    ? '<button type="button" class="btn btn-sm btn-primary js-intake-release-btn" data-batch-id="' + b.id + '" title="Release to production"><i class="fas fa-arrow-right me-1"></i>Release</button>'
                    : '';
                var deleteHtml = (typeof hasAction === 'function' && hasAction('kernel.batch.archive'))
                    ? '<button type="button" class="btn btn-sm btn-outline-secondary js-intake-archive-btn" data-batch-id="' + b.id + '" title="Archive batch"><i class="fas fa-archive"></i></button>'
                    : '';

                var kgForCard = b.actual_wet_nis_kg != null ? b.actual_wet_nis_kg : b.wet_nis_received_kg;
                var tonnesLabel = kgForCard != null ? _common.formatKg(Number(kgForCard) / 1000, 1) + ' t' : '';
                var gib = (typeof _giBags !== 'undefined') ? _giBags : null;

                // Collapsed card: number and tonnes, grower, one bag line, the next step. The column is the status.
                var html = '<div class="kanban-card js-intake-batch-row gi-card' + (b._released ? ' gi-card-released' : '') + '" data-batch-id="' + b.id + '">';
                html += '<div class="gi-card-head"><span class="kanban-card-title">' + esc(macBatchNo.format(batchNum)) + '</span>' +
                    (tonnesLabel ? '<span class="gi-card-t" title="' + (b.actual_wet_nis_kg != null ? 'Weighed total' : "Supplier's declared") + (receivedDate ? ' · received ' + esc(receivedDate) : '') + '">' + esc(tonnesLabel) + '</span>' : '') + '</div>';
                if (b.grower_name) html += '<div class="kanban-card-meta"><div class="kanban-card-meta-item" title="Grower / supplier"><i class="fas fa-user"></i> ' + esc(b.grower_name) + '</div></div>';
                if (gib) html += gib.cardSummary(b.id, !!b._released);
                var bagsBtn = gib ? gib.toggleButton(b.id) : '';
                var steps = b._released ? '' : (canRelease ? releaseHtml + stage1Html : stage1Html) + deleteHtml;
                if (steps || bagsBtn) html += '<div class="kanban-card-actions gi-card-actions">' + steps + (bagsBtn ? '<span class="gi-card-bags">' + bagsBtn + '</span>' : '') + '</div>';
                if (gib) html += gib.cardPanel(b.id);
                html += '</div>';
                return html;
            });

            // Drag-and-drop: forward transitions only
            var colOrder = ['receiving', 'intake_received', 'quality_approved'];
            // Re-bind procurement drop zone after every Kanban render (DOM is replaced by KanbanHelper)
            if (typeof _growerIntakeGrid._bindProcurementReceivingDrop === 'function') {
                _growerIntakeGrid._bindProcurementReceivingDrop();
            }
            KanbanHelper.enableDragDrop('giKanbanBoard', function (batchId, fromKey, toKey) {
                if (fromKey === 'released' || toKey === 'released') return;
                var fromIdx = colOrder.indexOf(fromKey);
                var toIdx = colOrder.indexOf(toKey);
                if (toIdx <= fromIdx) return; // block backward moves

                if (toKey === 'intake_received' && fromKey === 'receiving') {
                    if (typeof _modal_grower_receiving_checklist !== 'undefined' && _modal_grower_receiving_checklist.show) {
                        _modal_grower_receiving_checklist.show(batchId);
                    }
                } else if ((toKey === 'quality_pending' || toKey === 'quality_approved') && (fromKey === 'intake_received' || fromKey === 'receiving')) {
                    if (typeof _modal_grower_link_sample_to_batch !== 'undefined' && _modal_grower_link_sample_to_batch.show) {
                        _modal_grower_link_sample_to_batch.show(batchId);
                    }
                }
            }, { noDrag: (typeof _giBags !== 'undefined') ? _giBags.noDragSelector : '' });
        },

        moveBatchToRawStock: async (batchId) => {
            const scope = _growerIntakeGrid;
            if (!batchId) return;
            var relBatch = scope.intakeBatches.find(function (x) { return String(x.id) === String(batchId); });
            var relNumber = relBatch && relBatch.batch_number ? relBatch.batch_number : 'batch';
            var relDelivery = relBatch && relBatch.intake_data && relBatch.intake_data.delivery;
            var relBags = relDelivery && Array.isArray(relDelivery.bags) ? relDelivery.bags : [];
            var relHtml = '';
            if (relBags.length) {
                var relTotal = relBags.reduce(function (sum, bag) { return sum + (Number(bag.weight_kg) || 0); }, 0);
                relHtml += '<p class="mb-2">Weighed total: <strong>' + _common.escapeHtml(_common.formatKg(relTotal)) + ' kg</strong> from ' + relBags.length + ' bag' + (relBags.length === 1 ? '' : 's') + '.</p>';
            }
            relHtml += '<p class="mb-0 text-muted">The pre-sizer figure is now entered when bags are allocated to a silo.</p>';
            const confirmRes = await Swal.fire({
                title: 'Release ' + _common.escapeHtml(macBatchNo.format(relNumber)) + ' to production',
                html: relHtml,
                showCancelButton: true,
                confirmButtonText: 'Release',
                cancelButtonText: 'Cancel'
            });
            if (!confirmRes.isConfirmed) return;
            try {
                const result = await dataFunctions.releaseKernelToProduction({ kernel_id: batchId });
                if (result && result.success !== false) {
                    var batch = scope.intakeBatches.find(function (x) { return String(x.id) === String(batchId); });
                    scope.loadIntakeBatches(true);
                    if (typeof HandoffDialog !== 'undefined' && HandoffDialog.showKernelReleaseToProduction) {
                        await HandoffDialog.showKernelReleaseToProduction(batch || { batch_number: batchId });
                    } else if (typeof Swal !== 'undefined') {
                        Swal.fire({ icon: 'success', title: 'Released to production', text: 'Batch is now in Production. Start production, then complete and run tests to release to stock.', timer: 2500, showConfirmButton: false });
                    }
                } else {
                    throw new Error(result && result.error ? result.error : 'Release failed');
                }
            } catch (e) {
                console.error(e);
                if (typeof Swal !== 'undefined') Swal.fire('Error', e.message || 'Failed to release batch', 'error');
            }
        },

        archiveBatch: (batchId) => {
            const scope = _growerIntakeGrid;
            if (!batchId) return;
            if (typeof dataFunctions === 'undefined' || !dataFunctions.deactivateKernelBatch) {
                if (typeof Swal !== 'undefined') Swal.fire('Error', 'Archive is not available. Please refresh.', 'error');
                return;
            }
            const batch = scope.intakeBatches.find((b) => String(b.id) === String(batchId));
            const batchLabel = batch ? macBatchNo.format(batch.batch_number || 'this batch') : 'this batch';
            Swal.fire({
                title: 'Archive kernel batch?',
                html: 'Send <strong>' + batchLabel + '</strong> to the archive? It will be removed from intake and production lists. Restore later from Stock → <strong>View archive</strong>.',
                icon: 'warning',
                showCancelButton: true,
                confirmButtonColor: '#6c757d',
                confirmButtonText: 'Yes, archive',
                cancelButtonText: 'Cancel'
            }).then((res) => {
                if (!res.isConfirmed) return;
                dataFunctions.deactivateKernelBatch(batchId).then((result) => {
                    var inner = (result && result.deactivate_kernel_batch) ? result.deactivate_kernel_batch : result;
                    if (inner && inner.success === false) throw new Error(inner.error || 'Archive failed');
                    if (typeof Swal !== 'undefined') Swal.fire({ icon: 'success', title: 'Batch archived', text: batchLabel + ' has been sent to the archive.', timer: 2200, showConfirmButton: false });
                    scope.loadIntakeBatches(true);
                }).catch((e) => {
                    console.error(e);
                    if (typeof Swal !== 'undefined') Swal.fire('Error', e.message || 'Failed to archive batch', 'error');
                });
            });
        },

        deleteBatch: (batchId) => {
            _growerIntakeGrid.archiveBatch(batchId);
        },

        showAddSampleModal: () => {
            if (typeof Swal !== 'undefined') Swal.fire('Info', 'Sample submission form coming soon', 'info');
        },

        viewSample: async (sampleId) => {
            const scope = _growerIntakeGrid;
            if (!sampleId) return;
            let sample = (scope.samples || []).find((s) => s.id === sampleId);
            if (!sample) {
                try {
                    await scope.loadSamples(true);
                    sample = (scope.samples || []).find((s) => s.id === sampleId);
                } catch (e) { console.error(e); }
            }
            if (!sample) {
                if (typeof Swal !== 'undefined') Swal.fire('Info', 'Sample not found.', 'info');
                return;
            }
            const html = '<div class="text-start small">' +
                '<p><strong>Submission:</strong> ' + (sample.submission_number || '—') + '</p>' +
                '<p><strong>Grower:</strong> ' + (sample.grower_name || '—') + '</p>' +
                '<p><strong>Delivery date:</strong> ' + ((typeof _common !== 'undefined' && _common.formatDateDDMMYYYY ? _common.formatDateDDMMYYYY(sample.delivery_date) : sample.delivery_date) || 'N/A') + '</p>' +
                '<p><strong>Wet NIS (kg):</strong> ' + (sample.wet_nut_in_shell_kg != null ? sample.wet_nut_in_shell_kg : '—') + '</p>' +
                '<p><strong>Moisture %:</strong> ' + (sample.moisture_content_percentage != null ? sample.moisture_content_percentage : '—') + '</p>' +
                '<p><strong>Status:</strong> ' + (sample.status || '—') + '</p>' +
                '</div>';
            if (typeof Swal !== 'undefined') Swal.fire({ title: 'Sample submission', html, confirmButtonText: 'OK', width: '400px' });
        },

        showError: (message) => {
            if (typeof Swal !== 'undefined') Swal.fire({ icon: 'error', title: 'Error', text: message });
        },

        exportIntakeBatches: () => {
            const scope = _growerIntakeGrid;
            // The deliveries on screen (search, period, column filters and Lab testing applied), in the table's order.
            var list = scope.filteredIntakeBatches || [];
            if (!list.length) {
                if (typeof Swal !== 'undefined') Swal.fire('Info', 'No deliveries to export', 'info');
                return;
            }
            var labText = function (lab) {
                if (!lab) return '';
                if (lab.auto_result === 'none') return 'Awaiting lab';
                return { fail: 'Over spec', reject: 'Rejected', hold: 'On hold' }[lab.outcome] || 'Pass';
            };
            var rows = list.map(function (b) {
                var r = scope._rowInfo(b);
                return {
                    received_date: String(b.received_date || '').slice(0, 10),
                    batch_number: macBatchNo.format(b.batch_number || ''),
                    job: r.job || '',
                    grower_name: b.grower_name || '',
                    declared_kg: b.wet_nis_received_kg != null ? Number(b.wet_nis_received_kg) : '',
                    weighed_kg: b.actual_wet_nis_kg != null ? Number(b.actual_wet_nis_kg) : '',
                    weight_status: r.weight === 'part' ? r.weighed + ' of ' + r.bags + ' bags weighed' : ({ act: 'Actual', est: 'Estimate' }[r.weight] || ''),
                    bags: r.bags != null ? r.bags : '',
                    moisture: r.moist != null ? pct1(r.moist) : '',
                    skr: r.skr != null ? pct1(r.skr) : '',
                    uskr: r.uskr != null ? pct1(r.uskr) : '',
                    pv: r.pv != null ? Number(r.pv).toFixed(2) : '',
                    ffa: r.ffa != null ? Number(r.ffa).toFixed(2) : '',
                    truck_per_kg: r.truck != null ? r.truck.toFixed(2) : '',
                    lab: labText(r.lab),
                    storage: r.st ? (r.st.allCracked ? 'cracked' : (r.st.notPlaced ? 'To place' : r.st.places.join('; '))) : '',
                    stage: stageLabel(r.stage),
                    still_in_stock_kg: Math.round((r.stockKg || 0) * 100) / 100
                };
            });
            const columns = [
                { key: 'received_date', label: 'Received date' },
                { key: 'batch_number', label: 'Batch' },
                { key: 'job', label: 'Job' },
                { key: 'grower_name', label: 'Supplier' },
                { key: 'declared_kg', label: "Supplier's declared (kg)" },
                { key: 'weighed_kg', label: 'Weighed total (kg)' },
                { key: 'weight_status', label: 'Weight' },
                { key: 'bags', label: 'Bags' },
                { key: 'moisture', label: 'Moisture %' },
                { key: 'skr', label: 'SKR %' },
                { key: 'uskr', label: 'USKR %' },
                { key: 'pv', label: 'PV' },
                { key: 'ffa', label: 'FFA %' }
            ].concat(scope.pricesHidden ? [] : [{ key: 'truck_per_kg', label: 'Truck R/kg' }]).concat([
                { key: 'lab', label: 'Lab' },
                { key: 'storage', label: 'Storage' },
                { key: 'stage', label: 'Stage' },
                { key: 'still_in_stock_kg', label: 'Still in stock (kg)' }
            ]);
            if (typeof exportUtils !== 'undefined' && exportUtils.exportToCSV) {
                exportUtils.exportToCSV(rows, 'receiving_deliveries', columns);
            } else if (typeof Swal !== 'undefined') {
                Swal.fire('Error', 'Export utility not available', 'error');
            }
        },

        exportSamples: () => {
            const scope = _growerIntakeGrid;
            if (!scope.samples || scope.samples.length === 0) {
                if (typeof Swal !== 'undefined') Swal.fire('Info', 'No samples to export', 'info');
                return;
            }
            const columns = [
                { key: 'submission_number', label: 'Submission Number' },
                { key: 'grower_name', label: 'Grower' },
                { key: 'delivery_date', label: 'Delivery Date' },
                { key: 'wet_nut_in_shell_kg', label: 'Wet NIS (kg)' },
                { key: 'moisture_content_percentage', label: 'Moisture %' },
                { key: 'status', label: 'Status' }
            ];
            if (typeof exportUtils !== 'undefined' && exportUtils.exportToCSV) {
                exportUtils.exportToCSV(scope.samples, 'sample_submissions', columns);
            } else if (typeof Swal !== 'undefined') {
                Swal.fire('Error', 'Export utility not available', 'error');
            }
        },

        // ================================================================
        // Procurement Calendar methods
        // ================================================================

        _procIsoFromDate: (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'),

        // Intake calendar: what was actually received each day, whatever stage the batch is at now.
        // (The Procurement Calendar above is the plan; this is what happened.)
        initActivityCalendar: () => {
            if (typeof MacActivityCalendar === 'undefined') return;
            var df = typeof _dataFunctions !== 'undefined' && _dataFunctions ? _dataFunctions
                   : typeof dataFunctions !== 'undefined' ? dataFunctions : null;
            var NOW_AT = {
                intake: 'Still at intake', receiving: 'Still at intake',
                production: 'In production', qa: 'Awaiting release', complete: 'In stock'
            };
            MacActivityCalendar.create({
                mountId: 'giActivityCalendarMount',
                idPrefix: 'giActivityCalendar',
                title: 'Intake Calendar',
                icon: 'fa-calendar-check',
                intro: 'Days showing a count had kernel batches received. Click a day to see which batches came in, from which grower, and where each batch is now.',
                emptyDayText: 'No batches were received on this day.',
                emptyMonthText: 'No batches were received in this month.',
                loadMonth: async (fromIso, toIso) => {
                    if (!df || typeof df.getKernelBatchesReceivedBetween !== 'function') throw new Error('Kernel batches are not available right now.');
                    var batches = await df.getKernelBatchesReceivedBetween(fromIso, toIso);
                    return batches.map(function (b) {
                        var kg = (b.actual_wet_nis_kg != null && b.actual_wet_nis_kg !== '') ? b.actual_wet_nis_kg : b.wet_nis_received_kg;
                        var tags = [{ text: 'Received' }];
                        if (kg != null && kg !== '' && Number(kg) > 0) tags.push({ text: MacActivityCalendar.formatKg(kg) + ' wet NIS', tone: 'grey' });
                        var status = String(b.status || '').toLowerCase();
                        if (status) tags.push({ text: NOW_AT[status] || ('Now: ' + status), tone: 'blue' });
                        return {
                            date: String(b.received_date).slice(0, 10),
                            title: macBatchNo.format(b.batch_number || 'Batch'),
                            subtitle: b.grower_name || '',
                            tags: tags
                        };
                    });
                }
            });
        },

        // ---- Expected trucks (from the Procurement plan) ----

        _procEsc: (str) => {
            if (str == null || str === '') return '';
            var div = document.createElement('div');
            div.appendChild(document.createTextNode(String(str)));
            return div.innerHTML.replace(/"/g, '&quot;');
        },

        _procCanBook: () => typeof window.hasAction === 'function' && !!window.hasAction('grower.intake.create'),

        /** Same permission the Procurement plan uses for its Edit truck panel and Cancel this truck. */
        _procCanEditPlan: () => typeof window.hasAction === 'function' && !!window.hasAction('procurement.plan.edit'),

        /** Late truck -> Edit: opens the Procurement plan's own Edit truck panel on that truck. */
        editTruck: (procurementId) => {
            if (typeof _appRouter !== 'undefined' && _appRouter.openWith) {
                _appRouter.openWith('procurement-plan', { editProcurementId: procurementId });
            }
        },

        /** Late truck -> Cancel: same call and wording as the Procurement plan's Cancel this truck. */
        cancelTruck: async (procurementId) => {
            const scope = _growerIntakeGrid;
            var truck = (scope.procurementItems || []).filter(function (p) { return String(p.id) === String(procurementId); })[0];
            var who = truck ? (truck.grower || 'this grower') : 'this grower';
            var yes;
            if (typeof Swal !== 'undefined') {
                var r = await Swal.fire({
                    title: 'Cancel this truck?',
                    text: 'The truck from ' + who + ' comes off the plan.',
                    icon: 'warning', showCancelButton: true,
                    confirmButtonText: 'Cancel truck', cancelButtonText: 'Keep it'
                });
                yes = !!r.isConfirmed;
            } else {
                yes = window.confirm('Cancel this truck? It comes off the plan.');
            }
            if (!yes) return;
            var df = typeof _dataFunctions !== 'undefined' && _dataFunctions ? _dataFunctions
                   : typeof dataFunctions !== 'undefined' ? dataFunctions : null;
            var res = null;
            try {
                res = df && df.cancelProcurementDelivery ? await df.cancelProcurementDelivery(procurementId) : null;
            } catch (e) {
                console.error('[Expected trucks] Cancel failed:', e);
            }
            if (!res || res.success === false) {
                if (typeof _common !== 'undefined' && _common.showErrorToast) _common.showErrorToast((res && res.error) || 'Could not cancel. Please try again.');
                return;
            }
            if (typeof _common !== 'undefined' && _common.showSuccessToast) _common.showSuccessToast('Truck cancelled.');
            scope.loadProcurements(true);
        },

        // ---------- POD received on WhatsApp (whatsapp-inbound/pod-intake.ts, migration 20261118130000) ----------

        _onPodInboxChanged: () => {
            _growerIntakeGrid.loadPodInbox();
            _growerIntakeGrid.loadProcurements(true);
        },

        /** Waiting PODs. Hidden when there are none, the user can't book in, or the migration isn't applied. */
        loadPodInbox: async () => {
            const scope = _growerIntakeGrid;
            var df = typeof dataFunctions !== 'undefined' ? dataFunctions : null;
            scope.podInbox = [];
            if (df && typeof df.getIntakePodInbox === 'function' && scope._procCanBook()) {
                try { scope.podInbox = (await df.getIntakePodInbox(20)) || []; }
                catch (e) { console.warn('[POD inbox] Could not load:', e); }
            }
            scope.renderPodInbox();
        },

        _podVal: (reading, key) => {
            var f = reading && reading[key];
            return f && f.value != null ? String(f.value).trim() : '';
        },

        /** The Late / Today Expected truck for this supplier, if one is planned, so Book in also closes it. */
        _podMatchTruck: (item) => {
            const scope = _growerIntakeGrid;
            if (!item || !item.supplier_id) return null;
            var today = scope.procurementToday || scope._procIsoFromDate(new Date());
            var hits = (scope.procurementItems || []).filter(function (p) {
                return String(p.supplier_id || '') === String(item.supplier_id) && String(p.scheduled_date || '').slice(0, 10) <= today;
            }).sort(function (a, b) { return String(b.scheduled_date).localeCompare(String(a.scheduled_date)); });
            return hits[0] || null;
        },

        renderPodInbox: () => {
            const scope = _growerIntakeGrid;
            var host = document.getElementById('giPodInbox');
            if (!host) return;
            var items = scope.podInbox || [];
            if (!items.length) { host.hidden = true; host.innerHTML = ''; return; }
            var esc = scope._procEsc;
            var kg = function (raw) {
                var n = Number(String(raw || '').replace(/[\s,]/g, ''));
                if (!(n > 0)) return '';
                return (typeof _common !== 'undefined' && _common.formatKg ? _common.formatKg(n) : n.toFixed(2)) + ' kg';
            };
            var when = function (iso) {
                var d = new Date(iso);
                if (isNaN(d.getTime())) return '';
                var hm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
                var day = scope._procIsoFromDate(d);
                return (day === scope._procIsoFromDate(new Date()) ? 'Today' : scope._procFmtDate(day)) + ' ' + hm;
            };
            var html = '<div class="gi-trucks-line"><strong><i class="fab fa-whatsapp me-1" aria-hidden="true"></i>POD received on WhatsApp</strong><span>' +
                items.length + ' waiting to be booked in</span></div><div class="gi-trucks-list">';
            items.forEach(function (it) {
                var r = it.reading || {};
                var sender = scope._podVal(r, 'sender_name');
                var supplier = it.supplier_name
                    ? it.supplier_name + (it.supplier_number != null ? ' (' + it.supplier_number + ')' : '')
                    : (sender ? sender + ' – not matched' : 'Supplier not read');
                var doc = scope._podVal(r, 'document_number');
                var bags = scope._podVal(r, 'bag_count');
                var truck = scope._podMatchTruck(it);
                var sub = [kg(scope._podVal(r, 'declared_kg')), bags ? bags + ' bags' : '', doc ? 'POD ' + doc : ''].filter(Boolean).join(' · ');
                var photo = it.file_link && /^https?:\/\//i.test(it.file_link)
                    ? '<a class="small" href="' + esc(it.file_link) + '" target="_blank" rel="noopener">View photo ↗</a>' : '';
                html += '<div class="gi-truck-card gi-pod-card" data-pod-id="' + esc(it.id) + '">' +
                    '<div class="gi-truck-card-top"><span class="gi-truck-when">' + esc(when(it.received_at)) + (it.sent_by_name ? ' · ' + esc(it.sent_by_name) : '') + '</span></div>' +
                    '<div class="gi-truck-title">' + esc(supplier) + '</div>' +
                    '<div class="gi-truck-sub">' + esc(sub) + '</div>' +
                    (truck ? '<div class="gi-truck-sub gi-pod-planned">Planned truck ' + esc(scope._procFmtDate(truck.scheduled_date)) + '</div>' : '') +
                    photo +
                    '<div class="gi-truck-actions">' +
                    '<button type="button" class="btn btn-sm btn-primary js-pod-book" data-pod-id="' + esc(it.id) + '">Book in</button>' +
                    '<button type="button" class="btn btn-sm btn-outline-secondary js-pod-dismiss" data-pod-id="' + esc(it.id) + '">Dismiss</button>' +
                    '</div></div>';
            });
            host.innerHTML = html + '</div>';
            host.hidden = false;
        },

        bookInPod: (podId) => {
            const scope = _growerIntakeGrid;
            var item = (scope.podInbox || []).filter(function (x) { return String(x.id) === String(podId); })[0];
            if (!item) return;
            if (typeof _modal_grower_create_kernel_batch === 'undefined' || !_modal_grower_create_kernel_batch.showFromPodInbox) {
                console.warn('[POD inbox] showFromPodInbox not available on the Book in modal');
                return;
            }
            _modal_grower_create_kernel_batch.showFromPodInbox(item, scope._podMatchTruck(item), scope.procurementAreas);
        },

        dismissPod: async (podId) => {
            const scope = _growerIntakeGrid;
            if (typeof Swal !== 'undefined') {
                var ok = await Swal.fire({
                    icon: 'question', title: 'Dismiss this POD?',
                    text: 'It comes off this list and is not booked in. Use this for a duplicate or a photo sent by mistake.',
                    showCancelButton: true, confirmButtonText: 'Dismiss', cancelButtonText: 'Keep it'
                });
                if (!ok.isConfirmed) return;
            }
            var res = await dataFunctions.closeIntakePodInbox(podId, 'dismissed', null);
            if (!res || res.success === false) {
                if (typeof _common !== 'undefined' && _common.showErrorToast) _common.showErrorToast((res && res.error) || 'Could not dismiss it. Please try again.');
            }
            scope.loadPodInbox();
        },

        _procFmtDate: (iso) => {
            if (!iso) return '';
            var p = String(iso).slice(0, 10).split('-');
            var d = new Date(parseInt(p[0], 10), parseInt(p[1], 10) - 1, parseInt(p[2], 10));
            var days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
            var months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
            return days[d.getDay()] + ' ' + d.getDate() + ' ' + months[d.getMonth()];
        },

        _procFmtTonnes: (kg) => {
            var n = Number(kg);
            if (!isFinite(n) || n <= 0) return '';
            return n >= 1000 ? '~' + (Math.round(n / 100) / 10) + ' t' : '~' + Math.round(n) + ' kg';
        },

        _procAreaLabel: (code) => {
            var scope = _growerIntakeGrid;
            if (!code) return '';
            var a = (scope.procurementAreas || []).filter(function (x) { return x.code === code; })[0];
            return a ? a.label : '';
        },

        /** Loads the plan for today-14 .. today+7 and draws the Expected trucks list. */
        loadProcurements: async (forceRefresh) => {
            const scope = _growerIntakeGrid;
            var df = typeof _dataFunctions !== 'undefined' && _dataFunctions ? _dataFunctions
                   : typeof dataFunctions !== 'undefined' ? dataFunctions : null;
            var now = new Date();
            var from = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 14);
            var to = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 7);
            scope.procurementLoadFailed = false;
            try {
                if (!df || typeof df.getProcurementPlan !== 'function') throw new Error('Procurement plan is not available.');
                var plan = await df.getProcurementPlan(scope._procIsoFromDate(from), scope._procIsoFromDate(to));
                if (!plan) throw new Error('Could not load the plan.');
                scope.procurementToday = plan.today ? String(plan.today).slice(0, 10) : scope._procIsoFromDate(now);
                scope.procurementAreas = Array.isArray(plan.areas) ? plan.areas : [];
                scope.procurementItems = (plan.deliveries || []).filter(function (p) { return p && p.status !== 'received'; });
                scope.procurementReceived = (plan.deliveries || []).filter(function (p) { return p && p.status === 'received' && p.batch_number; })
                    .sort(function (a, b) { return String(b.received_date || b.scheduled_date || '').localeCompare(String(a.received_date || a.scheduled_date || '')); });
                scope.procurementMeta = {
                    poolKg: Number(plan.system_pool_kg) || 0,
                    ratePerDay: Number(plan.settings && plan.settings.planned_kg_per_day) || 0,
                    dayTypes: Array.isArray(plan.day_types) ? plan.day_types : []
                };
            } catch (e) {
                console.error('[Expected trucks] Failed to load:', e);
                scope.procurementItems = [];
                scope.procurementLoadFailed = true;
            }
            scope.renderExpectedTrucks();
        },

        /** Expected deliveries: MacView's fold-out card. Every open truck on the plan (overdue up to two
         *  weeks back, today and the week ahead) with Receive ▸ (our Book in) and Edit (the Procurement
         *  plan's own Edit truck panel, which also cancels). Folded or open is remembered on this device. */
        renderExpectedTrucks: () => {
            const scope = _growerIntakeGrid;
            var host = document.getElementById('giExpectedTrucks');
            if (!host) return;
            var canEditPlan = scope._procCanEditPlan();
            var canBook = scope._procCanBook();
            var addBtn = canEditPlan ? '<button type="button" class="btn btn-sm btn-outline-secondary gi-gold-btn" id="giAddTruckBtn">+ Expected delivery</button>' : '';
            if (scope.procurementLoadFailed) {
                host.innerHTML = '<div class="exphead"><b class="gi-exp-title">Expected deliveries</b><span class="text-muted">Could not load them. Refresh the page to try again.</span></div>';
                scope._renderProcurementButton();
                return;
            }
            var esc = scope._procEsc;
            var today = scope.procurementToday || scope._procIsoFromDate(new Date());
            var open = (scope.procurementItems || []).slice().sort(function (x, y) {
                return String(x.scheduled_date || '9999').localeCompare(String(y.scheduled_date || '9999')) ||
                    ((x.sort_index != null ? x.sort_index : 9999) - (y.sort_index != null ? y.sort_index : 9999));
            });
            var kgSum = open.reduce(function (s, p) { return s + (Number(p.predicted_weight_kg) || 0); }, 0);
            var late = open.filter(function (p) { return p.scheduled_date && String(p.scheduled_date).slice(0, 10) < today; }).length;
            var shut = !scope.trucksOpen;
            var html = '<div class="exphead"><button type="button" class="exptog" id="giTrucksToggle" aria-expanded="' + !shut + '">' + (shut ? '▸' : '▾') +
                ' <b class="gi-exp-title">Expected deliveries</b></button><span class="text-muted">' + open.length + ' planned · ' + escHtml(_common.formatKg(kgSum)) + ' kg' +
                (late ? ' · <span class="gi-bad">' + late + ' overdue</span>' : '') + '</span><span class="gi-exp-spacer"></span>' + addBtn + '</div>';
            if (!shut) {
                if (open.length) {
                    html += '<div class="table-responsive"><table class="table align-middle mb-0 exptable"><thead><tr><th>Expected</th><th>Supplier</th><th class="text-end">Est. kg</th>' +
                        '<th class="text-end">Bags</th><th>Transporter</th><th>Truck</th><th>Notes</th><th></th></tr></thead><tbody class="gi-trucks-list">' +
                        open.map(function (p) {
                            var d = String(p.scheduled_date || '').slice(0, 10);
                            var due = !d ? '' : d < today ? ' <span class="badge mac-pill-danger">Overdue</span>' : d === today ? ' <span class="badge mac-pill-warning">Today</span>' : '';
                            var booked = !!(p.transporter_id || p.transporter_name);
                            var acts = (canBook ? '<button type="button" class="btn btn-sm btn-primary js-book-in-btn" data-procurement-id="' + esc(p.id) + '">Receive &#9656;</button> ' : '') +
                                (canEditPlan ? '<button type="button" class="btn btn-sm btn-outline-secondary js-truck-edit" data-procurement-id="' + esc(p.id) + '">Edit</button>' : '');
                            return '<tr class="gi-exp-row" data-procurement-id="' + esc(p.id) + '"><td>' + (d ? esc(scope._procFmtDate(d)) : '<span class="text-muted">No date</span>') + due + '</td>' +
                                '<td>' + esc(p.grower || 'Grower') + '</td>' +
                                '<td class="text-end">' + esc(p.predicted_weight_kg != null ? _common.formatKg(p.predicted_weight_kg) : '–') + '</td>' +
                                '<td class="text-end">' + esc(p.bags != null && p.bags !== '' ? p.bags : '–') + '</td>' +
                                '<td>' + esc(p.transporter_name || p.truck_label || '–') + (p.collection_date ? '<div class="gi-truck-sub">Collect ' + esc(scope._procFmtDate(p.collection_date)) + '</div>' : '') + '</td>' +
                                '<td>' + (booked ? '<span class="badge mac-pill-success">Truck booked</span>' : '<span class="badge mac-pill-neutral">No truck yet</span>') + '</td>' +
                                '<td class="gi-exp-note">' + esc(p.note || '') + '</td>' +
                                '<td class="text-end gi-exp-acts">' + acts + '</td></tr>';
                        }).join('') + '</tbody></table></div>';
                } else {
                    html += '<div class="text-muted gi-exp-empty">No deliveries planned. Add the loads you are expecting so the team can see what is coming.</div>';
                }
                var recd = (scope.procurementReceived || []).slice(0, 8);
                if (recd.length) {
                    html += '<div class="exprec text-muted">Recently received: ' + recd.map(function (p) {
                        return esc(p.grower || '') + ' → <span class="mac-codelink">' + esc(macBatchNo.format(p.batch_number || '')) + '</span>';
                    }).join(' · ') + '</div>';
                }
            }
            host.innerHTML = html;
            scope._bindTruckDrag();
            scope._renderProcurementButton();
        },

        /** Header button: "Procurement plan · N trucks this week", with an amber dot when the next 7 days
         *  of the plan take stock under 100 t (same day rules as the plan: weekends off unless set). */
        _renderProcurementButton: () => {
            const scope = _growerIntakeGrid;
            var btn = document.getElementById('giOpenProcurementPlanBtn');
            if (!btn) return;
            var today = scope.procurementToday || scope._procIsoFromDate(new Date());
            var p = today.split('-');
            var day0 = new Date(parseInt(p[0], 10), parseInt(p[1], 10) - 1, parseInt(p[2], 10));
            var keys = [];
            for (var i = 0; i < 7; i++) keys.push(scope._procIsoFromDate(new Date(day0.getFullYear(), day0.getMonth(), day0.getDate() + i)));
            var week = (scope.procurementItems || []).filter(function (x) {
                var d = String(x.scheduled_date || '').slice(0, 10);
                return d >= keys[0] && d <= keys[6];
            });
            var low = null, meta = scope.procurementMeta;
            if (meta && meta.ratePerDay > 0) {
                var types = {};
                meta.dayTypes.forEach(function (r) { types[String(r.day).slice(0, 10)] = r; });
                var stock = meta.poolKg;
                keys.forEach(function (k) {
                    if (low) return;
                    week.forEach(function (x) { if (String(x.scheduled_date).slice(0, 10) === k) stock += Number(x.predicted_weight_kg) || 0; });
                    var wd = new Date(parseInt(k.slice(0, 4), 10), parseInt(k.slice(5, 7), 10) - 1, parseInt(k.slice(8, 10), 10)).getDay();
                    var row = types[k];
                    var type = row ? row.day_type : ((wd === 0 || wd === 6) ? 'off' : 'work');
                    var ov = row && row.kg_override != null ? Number(row.kg_override) : null;
                    if (type === 'work') stock -= ov != null ? ov : meta.ratePerDay;
                    else if (type === 'half') stock -= ov != null ? ov : meta.ratePerDay / 2;
                    if (stock < 100000) low = k;
                });
            }
            btn.innerHTML = '<i class="fas fa-calendar-days me-1"></i>Procurement plan · ' + week.length + (week.length === 1 ? ' truck' : ' trucks') + ' this week' +
                (low ? '<span class="gi-proc-dot" aria-hidden="true"></span>' : '');
            btn.title = low ? 'Stock drops below 100 t around ' + scope._procFmtDate(low) + '. Open the procurement plan.' : 'Open the procurement plan';
        },

        /** Late and Today rows can be dragged into the Receiving column (copy; the drop handler opens Book in). */
        _bindTruckDrag: () => {
            const scope = _growerIntakeGrid;
            (scope._truckSortables || []).forEach(function (s) { if (s && s.destroy) s.destroy(); });
            scope._truckSortables = [];
            if (typeof Sortable === 'undefined' || !scope._procCanBook()) return;
            document.querySelectorAll('#giExpectedTrucks .gi-trucks-list').forEach(function (el) {
                scope._truckSortables.push(Sortable.create(el, {
                    group: { name: 'gi-procurement-pills', pull: 'clone', put: false },
                    sort: false,
                    handle: '.gi-truck-handle',
                    animation: 150,
                    ghostClass: 'sortable-ghost'
                }));
            });
        },

        bookIn: (procurementId) => {
            const scope = _growerIntakeGrid;
            var truck = (scope.procurementItems || []).filter(function (p) { return String(p.id) === String(procurementId); })[0];
            if (!truck) {
                if (typeof Swal !== 'undefined') Swal.fire({ icon: 'info', title: 'Already booked in', text: 'That truck has already been booked in or cancelled.' });
                return false;
            }
            if (typeof _modal_grower_create_kernel_batch !== 'undefined' && _modal_grower_create_kernel_batch.showFromProcurement) {
                _modal_grower_create_kernel_batch.showFromProcurement(truck, scope.procurementAreas);
                return true;
            }
            if (typeof Swal !== 'undefined') Swal.fire('Error', 'Create batch modal not loaded. Please refresh the page.', 'error');
            return false;
        },

        _bindProcurementReceivingDrop: () => {
            const scope = _growerIntakeGrid;
            if (typeof Sortable === 'undefined') return;

            // Destroy previous receiving sortable
            if (scope._procurementReceivingSortable && scope._procurementReceivingSortable.destroy) {
                scope._procurementReceivingSortable.destroy();
                scope._procurementReceivingSortable = null;
            }

            var boardEl = document.getElementById('giKanbanBoard');
            if (!boardEl) return;
            var receivingBody = boardEl.querySelector('.kanban-column-body[data-column-key="receiving"]');
            if (!receivingBody) return;

            scope._procurementReceivingSortable = Sortable.create(receivingBody, {
                group: { name: 'gi-procurement-pills', put: true, pull: false },
                animation: 150,
                onAdd: function (evt) {
                    var pill = evt.item;
                    var procurementId = pill.getAttribute('data-procurement-id');
                    // Always revert — procurement pills should never live in the Kanban
                    receivingBody.removeChild(pill);
                    if (!procurementId) return;

                    // Find the procurement data
                    var procurement = null;
                    (scope.procurementItems || []).forEach(function (p) { if (p.id === procurementId) procurement = p; });
                    if (!procurement) return;

                    if (typeof actionAccess !== 'undefined' && actionAccess.denyUnless &&
                        !actionAccess.denyUnless('grower.intake.create', 'You do not have permission to create kernel intake batches from procurement.')) {
                        return;
                    }

                    // Open create-batch modal pre-filled
                    if (typeof _modal_grower_create_kernel_batch !== 'undefined' && _modal_grower_create_kernel_batch.showFromProcurement) {
                        _modal_grower_create_kernel_batch.showFromProcurement(procurement, scope.procurementAreas);
                    } else {
                        console.warn('[Procurement] showFromProcurement not available on create-batch modal');
                    }
                }
            });

            // Add visual drop-target hint while dragging
            receivingBody.addEventListener('dragenter', function () {
                receivingBody.classList.add('gi-receiving-drop-target');
            });
            receivingBody.addEventListener('dragleave', function (e) {
                if (!receivingBody.contains(e.relatedTarget)) {
                    receivingBody.classList.remove('gi-receiving-drop-target');
                }
            });
            receivingBody.addEventListener('drop', function () {
                receivingBody.classList.remove('gi-receiving-drop-target');
            });
        }

    };
}();
if (typeof window !== 'undefined') {
    window.growerIntakeGrid = _growerIntakeGrid;
}
