/**
 * Stock Management Grid Module
 * Entry module: loads table, filters, kernel batch journey, oil ledger. Routes to modals (stock take, raw material issued, send to dispatch, oil lot, import).
 * Follows SEPARATING_LARGE_JS_FILES.md and MODAL_PATTERN_INSTRUCTIONS.md.
 */
/**
 * Run `run` once window[globalName] exists, fetching `src` if this page never loaded it.
 *
 * A tab opened before a deploy keeps that build's index.html — and its <script> tags — while the
 * router swaps in fresh module JS like this file. So a button can render in a page where the
 * dialog global was never defined. Duplicated in kernel_production_grid.js and
 * batch_journey_grid.js on purpose: any shared home would itself be an index.html script tag, and
 * so exactly as stale as the thing it is meant to rescue.
 */
function withMacDialog(globalName, src, run) {
    function ready() {
        return typeof window[globalName] !== 'undefined' && window[globalName];
    }
    function fail() {
        if (typeof Swal !== 'undefined') {
            Swal.fire('Error', 'That is not available right now. Please refresh the page and try again.', 'error');
        }
    }
    if (ready()) { run(); return; }

    var existing = document.querySelector('script[data-mac-dialog="' + globalName + '"]');
    if (existing) {
        existing.addEventListener('load', function () { if (ready()) run(); else fail(); });
        existing.addEventListener('error', fail);
        return;
    }
    var el = document.createElement('script');
    el.src = src;
    el.setAttribute('data-mac-dialog', globalName);
    el.onload = function () { if (ready()) run(); else fail(); };
    el.onerror = function () {
        if (el.parentNode) el.parentNode.removeChild(el);
        fail();
    };
    document.head.appendChild(el);
}

function withKernelBatchEditDialog(run) {
    withMacDialog('KernelBatchEdit', 'js/kernel-batch-edit.js', run);
}

function withOilIngredientsModal(run) {
    withMacDialog('OilBatchIngredients', 'js/oil-batch-ingredients.js', run);
}

var _stockManagementGrid = function () {
    'use strict';

    var delay = function (ms) {
        return new Promise(function (resolve) {
            setTimeout(resolve, ms);
        });
    };

    /** Return ISO week key "YYYY-Www" for grouping (e.g. 2026-W10). Same as Supplier Intake / Grower Intake. */
    function getIsoWeekKey(d) {
        if (typeof StockWeeklyShared !== 'undefined' && StockWeeklyShared.getIsoWeekKey) {
            return StockWeeklyShared.getIsoWeekKey(d);
        }
        if (!d) return '';
        var date;
        if (typeof d === 'string') {
            var s = d.trim();
            date = (s.indexOf('T') !== -1) ? new Date(s) : new Date(s + 'T12:00:00');
        } else {
            date = d instanceof Date ? d : new Date(d);
        }
        if (isNaN(date.getTime())) return '';
        var year = date.getFullYear();
        var start = new Date(year, 0, 1);
        var days = Math.floor((date - start) / 86400000);
        var weekNum = Math.floor(days / 7) + 1;
        if (weekNum > 52) {
            var nextJan = new Date(year + 1, 0, 1);
            if (date >= nextJan) { year += 1; weekNum = 1; }
        }
        var pad = weekNum < 10 ? '0' : '';
        return year + '-W' + pad + weekNum;
    }

    /** Sum total kg from yield_by_style object (all style keys). */
    function totalKgFromYield(b) {
        var o = kernelStyleMapFromBatch(b, 'yield_by_style');
        var sum = 0;
        Object.keys(o).forEach(function (k) {
            var v = o[k];
            if (v != null && v !== '') sum += (typeof v === 'number' ? v : parseFloat(v)) || 0;
        });
        return sum;
    }

    /** Sum total kg from remaining_by_style object. */
    function totalKgFromRemaining(b) {
        var o = kernelStyleMapFromBatch(b, 'remaining_by_style');
        var sum = 0;
        Object.keys(o).forEach(function (k) {
            var v = o[k];
            if (v != null && v !== '') sum += (typeof v === 'number' ? v : parseFloat(v)) || 0;
        });
        return sum;
    }

    function escapeHtml(s) {
        if (s == null) return '';
        return _common.escapeHtml(s);
    }

    /** Local-date YYYY-MM-DD from a Date (avoids toISOString UTC shift). */
    function kernelDateToISO(d) {
        return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    }

    function parseNum(val) {
        if (val == null || val === '') return 0;
        var n = typeof val === 'number' ? val : parseFloat(val);
        return isNaN(n) ? 0 : n;
    }

    /** Style maps from API may be plain objects or JSON strings (proxy); normalize for sums and display. */
    function kernelStyleMapFromBatch(batch, prop) {
        var v = batch && batch[prop];
        if (v == null) return {};
        if (typeof v === 'object' && !Array.isArray(v)) return v;
        if (typeof v === 'string') {
            var s = v.trim();
            if (s === '' || s === 'null') return {};
            try {
                var p = JSON.parse(s);
                if (typeof p === 'object' && p !== null && !Array.isArray(p)) return p;
            } catch (e) { /* ignore */ }
        }
        return {};
    }

    /** Kernel row id for RPCs (proxy may send batches.id as Id — server resolves either). */
    function kernelIdFromBatch(b) {
        if (!b) return '';
        if (b.kernel_id != null && b.kernel_id !== '') return String(b.kernel_id);
        if (b.KernelId != null && b.KernelId !== '') return String(b.KernelId);
        if (b.id != null && b.id !== '') return String(b.id);
        if (b.Id != null && b.Id !== '') return String(b.Id);
        return '';
    }

    function batchNumberFromBatch(b) {
        if (!b) return '';
        var n = b.batch_number != null ? b.batch_number : (b.BatchNumber != null ? b.BatchNumber : '');
        return n != null ? String(n).trim() : '';
    }

    function kernelBatchStatusIsFinishedStock(b) {
        if (!b) return false;
        var st = b.status != null ? String(b.status).trim() : '';
        return st === 'complete' || st === 'in_finished_stock';
    }

    /** True when any kernel dispatch order line references this kernel id (from get_kernel_batches). */
    function kernelBatchHasDispatch(b) {
        if (!b) return false;
        if (b.has_dispatch === true || b.HasDispatch === true) return true;
        if (b.has_dispatch === false || b.HasDispatch === false) return false;
        return false;
    }

    var KERNEL_STYLE_OPTIONS = ['SP', '0', '1', '1S', '4L', '5', '6', '7/8', 'Butter High Oil', 'Butter Low Oil'];
    /** Long hover text so users can see which style a column is without scrolling to the header. */
    var KERNEL_STYLE_DESCRIPTION = {
        'SP': 'Sound Kernel SP — premium SP grade',
        '0': 'Sound kernel — style 0',
        '1': 'Sound kernel — style 1',
        '1S': 'Sound kernel — style 1S',
        '4L': 'Sound kernel — style 4L',
        '5': 'Sound kernel — style 5',
        '6': 'Sound kernel — style 6',
        '7/8': 'Butter — style 7/8',
        'Butter High Oil': 'Butter High Oil grade',
        'Butter Low Oil': 'Butter Low Oil grade'
    };

    function kernelStyleStockCellTitle(styleKey, adjustMode) {
        var line = (KERNEL_STYLE_DESCRIPTION[styleKey] || styleKey) + '. Values are remaining cartons (or carton equivalent from kg).';
        if (adjustMode) line += ' Click to adjust stock.';
        return line;
    }

    function kernelStyleWeeklyCellTitle(styleKey) {
        return (KERNEL_STYLE_DESCRIPTION[styleKey] || styleKey) + '. Values are kg for this style in this week.';
    }

    /** Same nominal kg/carton as dispatch / get_kernel_batches (for carton equivalent when only kg is recorded). */
    var KERNEL_KG_PER_CARTON = 11.34;

    /**
     * Per-style on-hand in cartons: use remaining cartons from the API; if none but remaining kg exists, show carton equivalent (kg / 11.34).
     */
    // Delegates to WebPortal/js/kernel-style-tally.js so this page and the Kernel Stock Report
    // section cannot drift apart on what "stock on hand" means. Falls back to the local computation
    // only if that shared file failed to load, so the page still works rather than blanking.
    function getKernelStyleCellsForDisplay(batch) {
        if (w_kernelTally()) return w_kernelTally().cellsForBatch(batch);
        var remKg = kernelStyleMapFromBatch(batch, 'remaining_by_style');
        var remCart = kernelStyleMapFromBatch(batch, 'remaining_by_style_cartons');
        var out = {};
        KERNEL_STYLE_OPTIONS.forEach(function (k) {
            var rk = parseNum(remKg[k]);
            var rc = parseNum(remCart[k]);
            if (rc > 0) {
                out[k] = rc;
            } else if (rk > 0) {
                out[k] = Math.round((rk / KERNEL_KG_PER_CARTON) * 100) / 100;
            } else {
                out[k] = 0;
            }
        });
        return out;
    }

    function w_kernelTally() {
        return (typeof window !== 'undefined' && window.KernelStyleTally) ? window.KernelStyleTally : null;
    }

    /**
     * Kernel by-style grid: only batches with on-hand in at least one style (cartons, or kg equivalent).
     * FFA / best-before / historical yield alone do not keep a batch visible — including in Adjust Stock.
     * To restore a fully empty batch, use Add Batch and search by batch number.
     */
    function kernelBatchVisibleInByStyleGrid(batch) {
        if (!batch) return false;
        var cells = getKernelStyleCellsForDisplay(batch);
        return KERNEL_STYLE_OPTIONS.some(function (k) {
            return parseNum(cells[k]) > 0;
        });
    }

    return {
        stockItems: [],
        filteredStockItems: [],
        oilLots: [],
        oilDispatchOrdersWithLines: null,
        oilCurrentView: 'bystock',
        oilWeeklyMode: 'in',
        kernelRawBatches: [],
        kernelFinishedBatches: [],
        // Alert evaluation / accuracy snapshot only run once the real kernel stock AND the shell lots have loaded (never on placeholder zeros).
        kernelStockLoaded: false,
        shellLotsLoaded: false,
        kernelDispatchOrders: [],
        kernelDispatchOrdersWithLines: null,
        kernelCurrentView: 'bystyle',
        kernelWeeklyMode: 'in',
        kernelAdjustMode: false,
        kernelStockLayout: 'grouped', // 'grouped' = Finished goods (the page), 'grid' = All lines (batch x style grid)
        fgView: { style: '', q: '', soldOut: false }, // Finished goods: style filter, search, show sold-out lines
        kernelPv: null,            // kernel id -> end-product PV (End sample peroxide_result) or null; loaded when Grouped opens
        // Kernel Stock grid: click-to-sort state (kept on the scope so refreshes keep it) and pipeline config for FFA / Time Left colours.
        kernelSort: { key: null, dir: 'asc' },
        kernelPipelineConfig: null,
        // Stock value (latest style price) for roles with "See costs and prices"; null until loaded or when not allowed.
        kernelStockPrices: null,
        shellLots: [],
        oilSearchTimeout: null,
        searchTimeout: null,
        stockHistoryPage: 0,
        stockHistoryTotal: 0,
        stockHistoryOpened: false,
        stockHistorySearchTimeout: null,

        init: function () {
            var scope = _stockManagementGrid;
            console.log('[Stock Management] Initializing grid...');
            scope.kernelStockLoaded = false;
            scope.shellLotsLoaded = false;
            scope.applyStreamFromRoute();
            scope.initActivityCalendar();
            if (typeof BatchStatus !== 'undefined') {
                var route = (typeof _appRouter !== 'undefined' && _appRouter.currentRoute) ? _appRouter.currentRoute : '';
                if (route === 'stock-management-oil') BatchStatus.applyModuleSubtitle('stock-management-oil');
                else if (route === 'stock-management-kernel') BatchStatus.applyModuleSubtitle('stock-management-kernel');
            }
            if (typeof HandoffDialog !== 'undefined') {
                var r = (typeof _appRouter !== 'undefined' && _appRouter.currentRoute) ? _appRouter.currentRoute : 'stock-management-kernel';
                HandoffDialog.applyPendingSearchForRoute(r);
            }

            var loadPromises = [];
            if (typeof $ !== 'undefined' && $('.modal[route-name]').length) {
                $('.modal[route-name]').each(function (index, el) {
                    var routeName = $(el).attr('route-name');
                    var elementSelector = '#' + $(el).attr('id');
                    if (routeName && elementSelector && typeof _appRouter !== 'undefined' && _appRouter.loadContent) {
                        loadPromises.push(_appRouter.loadContent({ routeName: routeName, elementSelector: elementSelector }));
                    }
                });
            }
            Promise.all(loadPromises).then(function () {
                // Move dispatch modals to body so they are outside container-fluid and not affected by aria-hidden
                ['sendToDispatchModal', 'sendToDispatchOilModal', 'oilBulkAddStockModal'].forEach(function (id) {
                    var el = document.getElementById(id);
                    if (el && el.parentNode && el.parentNode !== document.body) {
                        document.body.appendChild(el);
                    }
                });
                if (typeof _modal_stock_stock_take !== 'undefined' && _modal_stock_stock_take.init) _modal_stock_stock_take.init();
                if (typeof _modal_stock_raw_material_issued !== 'undefined' && _modal_stock_raw_material_issued.init) _modal_stock_raw_material_issued.init();
                if (typeof _modal_stock_send_to_dispatch !== 'undefined' && _modal_stock_send_to_dispatch.init) _modal_stock_send_to_dispatch.init();
                if (typeof _modal_stock_oil_lot !== 'undefined' && _modal_stock_oil_lot.init) _modal_stock_oil_lot.init();
                if (typeof _modal_stock_import_oil_lots !== 'undefined' && _modal_stock_import_oil_lots.init) _modal_stock_import_oil_lots.init();
                if (typeof _modal_stock_oil_bulk_add !== 'undefined' && _modal_stock_oil_bulk_add.init) _modal_stock_oil_bulk_add.init();
                return delay(100);
            }).then(function () {
                var stream = document.getElementById('filterStockStream') ? document.getElementById('filterStockStream').value : 'kernel';
                if (document.getElementById('exportStockBtn')) {
                    scope.setupEventListeners();
                    // Kernel / oil stock UIs use get_kernel_batches / oil lots only; skip legacy get_stock_items
                    // (avoids DB error when public.stock_items is not deployed).
                    if (stream !== 'kernel' && stream !== 'oil') {
                        scope.loadStockItems();
                    } else {
                        scope.stockItems = [];
                        scope.filteredStockItems = [];
                    }
                    scope.toggleKernelBatchJourney(stream);
                    if (stream !== 'oil' && document.getElementById('oilStockOilTableBody')) scope.loadOilLotsAndSummary(true);   // stream 'oil' is loaded by toggleKernelBatchJourney
                    if (!stream || stream === '') scope.loadShellLots();   // stream === 'kernel' is loaded by toggleKernelBatchJourney above
                } else {
                    console.warn('[Stock Management] Toolbar not found after modal load');
                }
            }).catch(function (err) {
                console.error('[Stock Management] Error loading modals:', err);
            });
        },

        applyStreamFromRoute: function () {
            var scope = _stockManagementGrid;
            var route = (typeof _appRouter !== 'undefined' && _appRouter.currentRoute) ? _appRouter.currentRoute : '';
            var stream = '';
            var titleEl = document.getElementById('stockManagementTitle');
            var subtitleEl = document.getElementById('stockManagementSubtitle');
            if (route === 'stock-management-kernel') {
                stream = 'kernel';
                if (titleEl) titleEl.textContent = 'Finished goods';
                if (subtitleEl) subtitleEl.textContent = 'Kernel stock on hand by style and batch, with best-before, quality and value.';
            } else if (route === 'stock-management-oil') {
                stream = 'oil';
                if (titleEl) titleEl.textContent = 'Stock (Oil & Protein)';
                if (subtitleEl) subtitleEl.textContent = 'Oil stock on top, protein powder below — add by lot or bulk, send to dispatch.';
            }
            var streamSel = document.getElementById('filterStockStream');
            if (streamSel) {
                if (stream) streamSel.value = stream;
                scope.updateLocationOptionsByStream(streamSel.value || 'kernel');
                scope.toggleKernelBatchJourney(streamSel.value || 'kernel');
            }
        },

        updateLocationOptionsByStream: function (stream) {
            var locSel = document.getElementById('filterStockLocation');
            if (!locSel) return;
            var opts = locSel.querySelectorAll('option');
            opts.forEach(function (opt) {
                var s = opt.getAttribute('data-stream');
                opt.hidden = (s && s !== stream);
            });
            if (locSel.value) {
                var chosen = locSel.querySelector('option[value="' + locSel.value + '"]');
                if (chosen && chosen.hidden) locSel.value = '';
            }
        },

        setupEventListeners: function () {
            var scope = _stockManagementGrid;
            console.log('[Stock Management] Setting up event listeners...');

            if (typeof $ !== 'undefined') {
                $('#rawMaterialIssuedBtn').off('click').on('click', function () {
                    if (typeof _modal_stock_raw_material_issued !== 'undefined' && _modal_stock_raw_material_issued.show) _modal_stock_raw_material_issued.show();
                });
                $('#importHistoricalKernelBtn').off('click').on('click', function () {
                    var modalEl = document.getElementById('importHistoricalKernelModal');
                    if (modalEl && typeof bootstrap !== 'undefined' && bootstrap.Modal) {
                        var modal = bootstrap.Modal.getOrCreateInstance(modalEl);
                        modal.show();
                    } else if (modalEl) modalEl.classList.add('show');
                });
                $('#stockHistoryBtn').off('click').on('click', function () {
                    scope.hideKernelAllLines();
                    scope.openStockHistoryModal();
                });
                $('#stockHistoryStream, #stockHistoryEventType, #stockHistoryDateFrom, #stockHistoryDateTo')
                    .off('change').on('change', function () {
                        scope.stockHistoryPage = 0;
                        scope.loadStockHistory();
                    });
                $('#stockHistorySearch').off('input').on('input', function () {
                    clearTimeout(scope.stockHistorySearchTimeout);
                    scope.stockHistorySearchTimeout = setTimeout(function () {
                        scope.stockHistoryPage = 0;
                        scope.loadStockHistory();
                    }, 300);
                });
                $('#stockHistoryClearBtn').off('click').on('click', function () {
                    ['stockHistorySearch', 'stockHistoryStream', 'stockHistoryEventType',
                     'stockHistoryDateFrom', 'stockHistoryDateTo'].forEach(function (id) {
                        var el = document.getElementById(id);
                        if (el) el.value = '';
                    });
                    scope.stockHistoryPage = 0;
                    scope.loadStockHistory();
                });
                $('#stockHistoryPrevBtn').off('click').on('click', function () {
                    if ((scope.stockHistoryPage || 0) <= 0) return;
                    scope.stockHistoryPage = (scope.stockHistoryPage || 0) - 1;
                    scope.loadStockHistory();
                });
                $('#stockHistoryNextBtn').off('click').on('click', function () {
                    scope.stockHistoryPage = (scope.stockHistoryPage || 0) + 1;
                    scope.loadStockHistory();
                });
                $('#refreshKernelStockBtn').off('click').on('click', function () {
                    scope.loadKernelBatches(true);
                });
                $('#kernelBatchViewArchiveBtn').off('click').on('click', function () {
                    scope.openKernelBatchArchiveModal();
                });
                $('#toggleKernelAdjustModeBtn').off('click').on('click', function () {
                    scope.setKernelAdjustMode(!scope.kernelAdjustMode);
                });
                // Finished goods (MacView viewKStock) is the page; "All lines" swaps in the batch x style grid.
                // "All lines" (and the On lab hold tile's "release" link) open the batch x style grid pop-up.
                $('#kernelAllLinesBtn').off('click.ksLayout').on('click.ksLayout', function () { scope.openKernelAllLines(); });
                $('#fgTiles').off('click.fg').on('click.fg', '.js-fg-open-lines', function (e) { e.preventDefault(); scope.openKernelAllLines(); });
                // Shell is not in the menu (as in MacView): its bags and sales open from the Nut in Shell tile.
                $('#fgTiles').off('click.fgshell').on('click.fgshell', '.js-fg-open-shell', function (e) {
                    e.preventDefault();
                    if (typeof _appRouter !== 'undefined' && _appRouter.routeTo) _appRouter.routeTo('shell', true);
                });
                $('#kernelAllLinesModal').off('hidden.bs.modal.fg').on('hidden.bs.modal.fg', function () {
                    if (scope.kernelAdjustMode) scope.setKernelAdjustMode(false);
                });
                $('#fgSearch').off('input.fg').on('input.fg', function () {
                    scope.fgView.q = (this.value || '').trim();
                    scope.renderFinishedGoods();
                });
                $('#fgShowSoldOut').off('change.fg').on('change.fg', function () {
                    scope.fgView.soldOut = !!this.checked;
                    scope.renderFinishedGoods();
                });
                // Click (or Enter on) a style row: show only that style's batches; again to show all.
                $('#fgStyleTable').off('click.fg keydown.fg').on('click.fg keydown.fg', 'tr[data-fg-style]', function (e) {
                    if (e.type === 'keydown' && e.key !== 'Enter' && e.key !== ' ') return;
                    e.preventDefault();
                    var st = this.getAttribute('data-fg-style');
                    scope.fgView.style = scope.fgView.style === st ? '' : st;
                    scope.renderFinishedGoods();
                });
                $('#fgBatchSub').off('click.fg').on('click.fg', '.js-fg-all-styles', function (e) {
                    e.preventDefault();
                    scope.fgView.style = '';
                    scope.renderFinishedGoods();
                });
                $('#kernelAdjustModeAddBatchBtn').off('click').on('click', function () {
                    scope.promptCreateKernelBatchFromStock();
                });
                $('#addShellLotBtn').off('click').on('click', function () { scope.promptUpsertShellLot(null); });
                $(document).off('click', '.js-edit-shell-lot').on('click', '.js-edit-shell-lot', function () {
                    var id = $(this).data('shell-id');
                    var lot = (scope.shellLots || []).find(function (l) { return String(l.id) === String(id); });
                    scope.promptUpsertShellLot(lot || null);
                });
                $(document).off('click', '.js-dispatch-shell-lot').on('click', '.js-dispatch-shell-lot', function () {
                    var id = $(this).data('shell-id');
                    var lot = (scope.shellLots || []).find(function (l) { return String(l.id) === String(id); });
                    if (!lot || !dataFunctions.dispatchShellStockLot) return;
                    Swal.fire({
                        title: 'Dispatch shell lot',
                        input: 'text',
                        inputLabel: 'Customer / reference',
                        showCancelButton: true
                    }).then(function (r) {
                        if (!r.isConfirmed) return;
                        dataFunctions.dispatchShellStockLot(lot.id, r.value || '', null).then(function () {
                            scope.loadShellStockLots();
                            Swal.fire('Dispatched', 'Shell lot marked as dispatched.', 'success');
                        }).catch(function (e) {
                            Swal.fire('Error', e.message || 'Dispatch failed', 'error');
                        });
                    });
                });
                $(document).off('click', '.js-delete-shell-lot').on('click', '.js-delete-shell-lot', function () {
                    var id = $(this).data('shell-id');
                    if (!id || !dataFunctions.deleteShellStockLot) return;
                    Swal.fire({ title: 'Delete shell lot?', icon: 'warning', showCancelButton: true }).then(function (r) {
                        if (!r.isConfirmed) return;
                        dataFunctions.deleteShellStockLot(id).then(function () { scope.loadShellLots(); });
                    });
                });
                $(document).off('click', '.js-shell-lot-movements').on('click', '.js-shell-lot-movements', function () {
                    var id = $(this).data('shell-id');
                    var lot = (scope.shellLots || []).find(function (l) { return String(l.id) === String(id); });
                    if (!lot || !dataFunctions.getShellStockMovements) return;

                    dataFunctions.getShellStockMovements(lot.id).then(function (movements) {
                        var lotNumber = escapeHtml(lot.lot_number || 'Unknown');
                        var content;

                        if (!movements || movements.length === 0) {
                            content = '<p class="text-muted mb-0">No movements recorded for this lot yet.</p>';
                        } else {
                            var rows = movements.map(function (m) {
                                var createdAt = m.created_at ? new Date(m.created_at) : null;
                                var when = createdAt ?
                                    createdAt.getFullYear() + '-' +
                                    String(createdAt.getMonth() + 1).padStart(2, '0') + '-' +
                                    String(createdAt.getDate()).padStart(2, '0') + ' ' +
                                    String(createdAt.getHours()).padStart(2, '0') + ':' +
                                    String(createdAt.getMinutes()).padStart(2, '0') :
                                    '—';
                                var type = m.movement_type ?
                                    m.movement_type.charAt(0).toUpperCase() + m.movement_type.slice(1).replace(/_/g, ' ') :
                                    '—';
                                var qty = m.quantity_kg != null ? _common.formatKg(m.quantity_kg) : '0.00';
                                var ref = m.reference ? escapeHtml(m.reference) : '—';
                                var notes = m.notes ? escapeHtml(m.notes) : '—';

                                return '<tr>' +
                                    '<td>' + escapeHtml(when) + '</td>' +
                                    '<td>' + escapeHtml(type) + '</td>' +
                                    '<td class="text-end">' + escapeHtml(qty) + '</td>' +
                                    '<td>' + ref + '</td>' +
                                    '<td>' + notes + '</td>' +
                                    '</tr>';
                            }).join('');

                            content = '<table class="table table-sm table-striped mb-0">' +
                                '<thead><tr>' +
                                '<th>When</th>' +
                                '<th>Type</th>' +
                                '<th class="text-end">Quantity (kg)</th>' +
                                '<th>Reference</th>' +
                                '<th>Notes</th>' +
                                '</tr></thead>' +
                                '<tbody>' + rows + '</tbody>' +
                                '</table>';
                        }

                        Swal.fire({
                            title: 'Movement history — ' + lotNumber,
                            html: content,
                            width: '800px',
                            confirmButtonText: 'Close'
                        });
                    }).catch(function (e) {
                        Swal.fire('Error', 'Could not load movement history. ' + (e.message || 'Unknown error'), 'error');
                    });
                });
                $('#importHistoricalKernelRefreshBtn').off('click').on('click', function () {
                    scope.loadKernelBatches(true);
                    var modalEl = document.getElementById('importHistoricalKernelModal');
                    if (modalEl && typeof bootstrap !== 'undefined' && bootstrap.Modal) {
                        var modal = bootstrap.Modal.getInstance(modalEl);
                        if (modal) modal.hide();
                    }
                });
                $('#sendToDispatchOilBtn').off('click').on('click', function () {
                    if (typeof _modal_stock_send_to_dispatch_oil !== 'undefined' && _modal_stock_send_to_dispatch_oil.show) _modal_stock_send_to_dispatch_oil.show();
                });
                $('#refreshOilStockBtn').off('click').on('click', function () {
                    scope.loadOilLotsAndSummary(true);
                });
                $('#oilBulkAddStockBtn').off('click').on('click', function () {
                    if (typeof _modal_stock_oil_bulk_add !== 'undefined' && _modal_stock_oil_bulk_add.show) _modal_stock_oil_bulk_add.show();
                });
                $('#osViewByStock').off('click').on('click', function () {
                    scope.toggleOilView('bystock');
                });
                $(document).off('click.osMoreView', '.js-os-more-view').on('click.osMoreView', '.js-os-more-view', function () {
                    scope.toggleOilView($(this).data('oil-view'));
                });
                $('#osWeeklyViewMode').off('change').on('change', function () {
                    scope.oilWeeklyMode = $(this).val() || 'in';
                    scope.renderOilWeekly();
                });
                $('#exportStockBtn').off('click').on('click', function () { scope.exportStock(); });

                $('#searchStockInput').on('input', function () {
                    clearTimeout(scope.searchTimeout);
                    scope.searchTimeout = setTimeout(function () { scope.filterStockItems(); }, 300);
                });
                $('#filterStockStatus, #filterStockProduct, #filterStockLocation').on('change', function () { scope.filterStockItems(); });
                $('#clearStockFiltersBtn').on('click', function () {
                    $('#searchStockInput').val('');
                    $('#filterStockStatus').val('');
                    $('#filterStockProduct').val('');
                    $('#filterStockLocation').val('');
                    scope.filterStockItems();
                });
                $('#ksViewByStyle').off('click').on('click', function () {
                    scope.toggleKernelView('bystyle');
                });
                // Kernel Stock grid: click a heading to sort (delegated so it survives re-renders)
                $(document).off('click.ksSort', '#kernelStockByStyleTable .js-ks-sort').on('click.ksSort', '#kernelStockByStyleTable .js-ks-sort', function () {
                    var key = $(this).closest('th').attr('data-sort-key');
                    if (key) scope.setKernelSort(key);
                });
                // Card 1 search — filter the by-style batch rows by text (client-side)
                $('#kernelStockSearch').off('input.ksSearch').on('input.ksSearch', function () {
                    var q = ($(this).val() || '').trim();
                    $('#kernelStockByStyleBody tr').each(function () {
                        // Either batch-number form finds the batch (BN 01.26.05 or Bn 01 26 05).
                        this.style.display = (!q || macBatchNo.matches($(this).text() || '', q)) ? '' : 'none';
                    });
                    scope.applyKernelZebra();
                });
                $('#kernelStockClearSearch').off('click.ksSearch').on('click.ksSearch', function () {
                    $('#kernelStockSearch').val('');
                    $('#kernelStockByStyleBody tr').each(function () { this.style.display = ''; });
                    scope.applyKernelZebra();
                });
                // "Counted": the picker's count flag is dealt with, so the batch no longer needs a count.
                $(document).off('click.ksCounted', '.js-ks-counted').on('click.ksCounted', '.js-ks-counted', function () {
                    scope.markKernelBatchCounted($(this).attr('data-kernel-id'));
                });
                $(document).off('click.ksMoreView', '.js-ks-more-view').on('click.ksMoreView', '.js-ks-more-view', function () {
                    scope.toggleKernelView($(this).data('view'));
                });
                $('#ksWeeklyViewMode').off('change').on('change', function () {
                    scope.kernelWeeklyMode = $(this).val() || 'in';
                    scope.renderKernelWeekly();
                });
                $(document).on('click', '.js-release-batch-to-production', function () {
                    var $btn = $(this);
                    var kernelId = $btn.attr('data-kernel-id') || $btn.attr('data-batch-id') || '';
                    var batchNumber = $btn.attr('data-batch-number') || '';
                    if (kernelId || batchNumber) {
                        scope.confirmAndReleaseBatchToProduction(kernelId, batchNumber);
                    }
                });
                $(document).on('click', '[data-view-item]', function () {
                    var id = $(this).attr('data-view-item');
                    if (id) scope.viewItem(id);
                });
            }

            var addOilLotBtn = document.getElementById('addOilLotBtn');
            if (addOilLotBtn) {
                addOilLotBtn.addEventListener('click', function (e) {
                    e.preventDefault();
                    if (typeof _modal_stock_oil_lot !== 'undefined' && _modal_stock_oil_lot.show) _modal_stock_oil_lot.show();
                });
            }
            var importOilLotsBtn = document.getElementById('importOilLotsBtn');
            if (importOilLotsBtn) {
                importOilLotsBtn.addEventListener('click', function (e) {
                    e.preventDefault();
                    if (typeof _modal_stock_import_oil_lots !== 'undefined' && _modal_stock_import_oil_lots.show) _modal_stock_import_oil_lots.show();
                });
            }

            if (typeof $ !== 'undefined') {
                $(document).on('click', '.edit-oil-lot-btn', function () {
                    var id = $(this).data('oil-lot-id');
                    var lot = (scope.oilLots || []).find(function (x) { return x.id === id; });
                    if (lot && typeof _modal_stock_oil_lot !== 'undefined' && _modal_stock_oil_lot.show) _modal_stock_oil_lot.show(lot);
                    else if (typeof Swal !== 'undefined') Swal.fire('Error', 'Oil lot not found. Try refreshing.', 'error');
                });
                $(document).on('click', '.delete-oil-lot-btn', function () {
                    var id = $(this).data('oil-lot-id');
                    if (id) scope.deleteOilLot(id);
                });
                $(document).on('click', '.edit-kernel-batch-btn', function () {
                    var id = $(this).data('kernel-id');
                    if (id) scope.promptEditKernelBatch(id);
                });
                $(document).on('click', '.archive-kernel-batch-btn', function () {
                    var id = $(this).data('kernel-id');
                    var label = $(this).data('batch-label');
                    if (id) scope.archiveKernelBatch(id, label);
                });
                $(document).on('click', '.adjust-oil-lot-btn', function () {
                    if (typeof hasAction === 'function' && !hasAction('stock.adjust_soh')) {
                        if (typeof Swal !== 'undefined') {
                            Swal.fire('Not permitted', 'You do not have permission to adjust stock on hand.', 'warning');
                        }
                        return;
                    }
                    var id = $(this).data('oil-lot-id');
                    var lot = (scope.oilLots || []).find(function (x) { return String(x.id) === String(id); });
                    if (lot) scope.promptAdjustOilLot(lot);
                });
                $(document).on('click', '.oil-batch-ingredients-btn', function () {
                    var bn = $(this).attr('data-oil-batch-number');
                    if (bn) scope.showOilBatchIngredientsModal(String(bn));
                });
            }

            var oilSearchInput = document.getElementById('oilSearchInput');
            if (oilSearchInput) {
                oilSearchInput.addEventListener('input', function () {
                    clearTimeout(scope.oilSearchTimeout);
                    scope.oilSearchTimeout = setTimeout(function () { scope.loadOilLotsAndSummary(); }, 300);
                });
            }

            scope.ensureKernelStockByStyleAdjustListeners();
        },

        /**
         * Delegated handlers on document so clicks work after every re-render (tbody rows are replaced;
         * a listener bound only once on tbody was fragile). Namespaced handlers are refreshed from setupEventListeners.
         */
        ensureKernelStockByStyleAdjustListeners: function () {
            var scope = _stockManagementGrid;
            if (typeof $ === 'undefined') return;
            $(document).off('mousedown.kernelAdjStock').on('mousedown.kernelAdjStock', '#kernelStockByStyleBody td[data-kernel-stock-adjust="1"]', function (e) {
                if (!scope.kernelAdjustMode) return;
                e.preventDefault();
            });
            $(document).off('click.kernelAdjStock').on('click.kernelAdjStock', '#kernelStockByStyleBody td[data-kernel-stock-adjust="1"]', function (e) {
                e.preventDefault();
                e.stopPropagation();
                scope.handleKernelStockAdjustTd(this);
            });
        },

        handleKernelStockAdjustTd: function (td) {
            var scope = _stockManagementGrid;
            if (!td) return;
            if (!scope.kernelAdjustMode) {
                if (typeof Swal !== 'undefined') Swal.fire('Correct stock', 'Press the Correct stock button first, then click the batch/style cell you want to change.', 'info');
                else window.alert('Press Correct stock first, then click a style cell.');
                return;
            }
            var kernelId = (td.getAttribute('data-kernel-id') || '').trim();
            var style = td.getAttribute('data-style') || '';
            var batchNumber = (td.getAttribute('data-batch-number') || '').trim();
            if (!style) return;
            var batch = null;
            if (kernelId) {
                batch = (scope.kernelFinishedBatches || []).find(function (x) { return kernelIdFromBatch(x) === String(kernelId); }) || null;
            }
            if (!batch && batchNumber) {
                batch = (scope.kernelFinishedBatches || []).find(function (x) { return String(x.batch_number) === String(batchNumber); }) || null;
            }
            if (!batch && kernelId) batch = { id: kernelId, batch_number: batchNumber || 'Kernel batch' };
            if (batch) scope.promptAdjustKernelStockCell(batch, style);
            else if (typeof Swal !== 'undefined') Swal.fire('Error', 'Kernel batch not found. Refresh and try again.', 'error');
            else window.alert('Kernel batch not found. Refresh and try again.');
        },

        filterStockItems: function () {
            var scope = _stockManagementGrid;
            var searchTerm = $('#searchStockInput').val().toLowerCase();
            var statusFilter = $('#filterStockStatus').val();
            var productFilter = $('#filterStockProduct').val();
            var locationFilter = $('#filterStockLocation').val();
            var streamSel = document.getElementById('filterStockStream');
            var stream = streamSel ? streamSel.value : '';
            var kernelLocations = ['NIS = R NIL', 'KERNEL R YES'];
            var oilLocations = ['OIL KERNEL R YES', 'OIL PROTEIN R YES'];
            var streamLocations = stream === 'oil' ? oilLocations : (stream === 'kernel' ? kernelLocations : null);

            scope.filteredStockItems = scope.stockItems.filter(function (item) {
                var matchesSearch = !searchTerm ||
                    (item.stock_number && item.stock_number.toLowerCase().includes(searchTerm)) ||
                    (item.batch_number && (item.batch_number.toLowerCase().includes(searchTerm) || macBatchNo.matches(item.batch_number, searchTerm))) ||
                    (item.location && item.location.toLowerCase().includes(searchTerm));
                var matchesStatus = !statusFilter || item.status === statusFilter;
                var matchesProduct = !productFilter || item.product_type === productFilter;
                var matchesLocation = !locationFilter || item.location === locationFilter;
                var matchesStream = !streamLocations || (item.location && streamLocations.indexOf(item.location) !== -1);
                return matchesSearch && matchesStatus && matchesProduct && matchesLocation && matchesStream;
            });
            scope.renderStockItems();
        },

        toggleKernelBatchJourney: function (stream) {
            var scope = _stockManagementGrid;
            var card = document.getElementById('kernelBatchJourneyCard');
            var oilCard = document.getElementById('oilStockLedgerCard');
            var mainFiltersCard = document.getElementById('mainStockFiltersCard');
            var mainTableCard = document.getElementById('mainStockTableCard');
            var headTools = document.getElementById('kernelHeadTools');
            var exportLabel = document.getElementById('exportStockBtnLabel');
            // The wrapper carries .d-flex (display !important), so the route switch needs !important too.
            if (headTools) headTools.style.setProperty('display', stream === 'kernel' ? 'flex' : 'none', 'important');
            if (exportLabel) exportLabel.textContent = stream === 'kernel' ? 'Download CSV' : 'Export';
            $('#exportStockBtn > i').toggleClass('d-none', stream === 'kernel');
            // MacView's head buttons (.btn: second-accent outline, bold; .btn.pri: accent fill).
            $('#exportStockBtn').toggleClass('fg-head-btn', stream === 'kernel');
            if (stream === 'kernel') {
                // MacView's Finished goods head has only Download CSV and + Stock line: Help, the stock calendar and
                // History move into the All lines pop-up (kept, ids and handlers unchanged).
                var tools = document.getElementById('kernelLinesTools');
                var root = document.getElementById('content-area') || document;
                if (tools) {
                    ['stockHistoryBtn', 'stockActivityCalendarMount'].forEach(function (id) {
                        var el = document.getElementById(id);
                        if (el && el.parentNode !== tools) { el.classList.remove('me-2'); tools.insertBefore(el, tools.firstChild); }
                    });
                    var help = root.querySelector('.macavation-help-link');
                    if (help && help.parentNode !== tools) { help.classList.remove('me-2'); tools.insertBefore(help, tools.firstChild); }
                }
            }
            if (stream === 'kernel') {
                if (card) card.style.display = '';
                scope.loadKernelBatches();
                scope.loadShellLots();
                scope.loadKernelStockPrices();
                if (oilCard) oilCard.style.display = 'none';
                if (mainFiltersCard) mainFiltersCard.style.display = 'none';
                if (mainTableCard) mainTableCard.style.display = 'none';
            } else {
                if (card) card.style.display = 'none';
                if (oilCard) oilCard.style.display = '';
                if (mainFiltersCard) mainFiltersCard.style.display = 'none';
                if (mainTableCard) mainTableCard.style.display = 'none';
                if (stream === 'oil' && document.getElementById('oilStockOilTableBody')) scope.loadOilLotsAndSummary(true);
            }
        },

        loadKernelBatches: function (forceRefresh) {
            var scope = _stockManagementGrid;
            var df = (typeof _dataFunctions !== 'undefined' && _dataFunctions && typeof _dataFunctions.getKernelBatches === 'function')
                ? _dataFunctions
                : (typeof dataFunctions !== 'undefined' && dataFunctions ? dataFunctions : null);
            var loadDispatch = (typeof dataFunctions !== 'undefined' && dataFunctions && dataFunctions.getKernelDispatchOrders)
                ? dataFunctions.getKernelDispatchOrders(null, forceRefresh).catch(function () { return []; })
                : Promise.resolve([]);
            if (!df) {
                console.warn('[Stock Management] getKernelBatches not available (_dataFunctions/dataFunctions)');
                scope.kernelFinishedBatches = [];
                scope.kernelDispatchOrders = [];
                scope.renderKernelBatches();
                return Promise.resolve();
            }
            // FFA limits, Time Left bands and shelf-life months. Never blocks the grid: on any failure the grid shows plain values.
            if (typeof _common !== 'undefined' && _common.loadKernelPipelineConfig) {
                _common.loadKernelPipelineConfig(forceRefresh === true).then(function (cfg) {
                    if (cfg && cfg !== scope.kernelPipelineConfig) {
                        scope.kernelPipelineConfig = cfg;
                        if (scope.kernelCurrentView === 'bystyle' && (scope.kernelFinishedBatches || []).length) scope.renderKernelStockByStyle();
                    }
                });
            }
            scope.loadKernelCountFlags();
            scope.loadKernelTransferDiffs();
            scope.loadKernelPositiveRelease();
            scope.loadFgShell();
            return df.getKernelBatches(null, forceRefresh, { status: 'complete' }).then(function (all) {
                all = (all || []).filter(function (b) {
                    var st = b && b.status != null ? String(b.status).trim() : '';
                    return st === 'complete' || st === 'in_finished_stock';
                });
                scope.kernelRawBatches = [];
                scope.kernelFinishedBatches = all;
                scope.kernelStockLoaded = true;
                scope.renderKernelBatches();
                scope.runStockAlertEvaluation('kernel');
                return loadDispatch;
            }).then(function (orders) {
                scope.kernelDispatchOrders = Array.isArray(orders) ? orders : [];
                scope.kernelDispatchOrdersWithLines = null;
                if (scope.kernelCurrentView === 'weekly') scope.renderKernelWeekly();
                if (scope.kernelCurrentView === 'overview') scope.renderKernelOverview();
            }).catch(function (e) {
                console.error('[Stock Management] loadKernelBatches failed:', e);
                scope.kernelRawBatches = [];
                scope.kernelFinishedBatches = [];
                scope.kernelDispatchOrders = [];
                scope.renderKernelBatches();
            });
        },

        /** Load full order details (with lines) for all dispatched orders; cache in kernelDispatchOrdersWithLines. */
        loadKernelDispatchOrdersWithLines: function () {
            var scope = _stockManagementGrid;
            var df = (typeof dataFunctions !== 'undefined' && dataFunctions && dataFunctions.getKernelDispatchOrder) ? dataFunctions : null;
            if (!df) return Promise.resolve();
            var dispatched = (scope.kernelDispatchOrders || []).filter(function (o) { return o.dispatched_at; });
            if (dispatched.length === 0) {
                scope.kernelDispatchOrdersWithLines = [];
                return Promise.resolve();
            }
            return Promise.all(dispatched.map(function (o) { return df.getKernelDispatchOrder(o.id); })).then(function (results) {
                scope.kernelDispatchOrdersWithLines = (results || []).filter(function (r) { return r && r.order && Array.isArray(r.lines); });
            }).catch(function (e) {
                console.error('[Stock Management] loadKernelDispatchOrdersWithLines failed:', e);
                scope.kernelDispatchOrdersWithLines = [];
            });
        },

        renderKernelBatches: function () {
            _stockManagementGrid.renderKernelStockByStyle();
        },

        setKernelAdjustMode: function (enabled) {
            var scope = _stockManagementGrid;
            if (enabled === true && typeof hasAction === 'function' && !hasAction('stock.adjust_soh')) {
                if (typeof Swal !== 'undefined') {
                    Swal.fire('Not permitted', 'You do not have permission to adjust stock on hand.', 'warning');
                }
                return;
            }
            scope.kernelAdjustMode = enabled === true;
            var btn = document.getElementById('toggleKernelAdjustModeBtn');
            var hint = document.getElementById('kernelAdjustModeHint');
            var addBatchRow = document.getElementById('kernelAdjustModeAddBatchRow');
            if (btn) {
                btn.classList.toggle('btn-outline-primary', !scope.kernelAdjustMode);
                btn.classList.toggle('btn-primary', scope.kernelAdjustMode);
                btn.innerHTML = scope.kernelAdjustMode
                    ? '<i class="fas fa-times me-1"></i>Done correcting'
                    : '<i class="fas fa-balance-scale me-1"></i>Correct stock';
            }
            if (hint) hint.style.display = scope.kernelAdjustMode ? '' : 'none';
            if (addBatchRow) addBatchRow.style.display = scope.kernelAdjustMode ? '' : 'none';
            if (scope.kernelCurrentView === 'bystyle') scope.renderKernelStockByStyle();
        },

        // ── Stock on hand history ────────────────────────────────────────────────
        // Reads stock_soh_history through get_stock_edit_history (migration 20260816090000).

        STOCK_HISTORY_PAGE_SIZE: 50,

        // Stock calendar: the same history, grouped by day and batch. The Kernel page also shows
        // shell waste (it is managed there); the Oil page shows oil & protein.
        initActivityCalendar: function () {
            if (typeof MacActivityCalendar === 'undefined') return;
            var EVENT = {
                stock_in: { text: 'Stock in', tone: 'green' },
                dispatch_out: { text: 'Dispatched out', tone: 'blue' },
                adjustment: { text: 'Adjusted', tone: 'amber' }
            };
            var STREAM_LABEL = { kernel: 'Kernel', oil: 'Oil & protein', shell: 'Shell waste' };
            var signedKg = function (n) {
                var r = Math.round(n * 10) / 10;
                return (r > 0 ? '+' : r < 0 ? '−' : '') + _common.formatKg(Math.abs(r), 1) + ' kg';
            };
            MacActivityCalendar.create({
                mountId: 'stockActivityCalendarMount',
                idPrefix: 'stockActivityCalendar',
                title: 'Stock Calendar',
                icon: 'fa-calendar-check',
                intro: 'Days showing a count had stock changes. Click a day to see which batches went into stock, went out on dispatch, or were adjusted, and by how many kg.',
                emptyDayText: 'No stock changes on this day.',
                emptyMonthText: 'No stock changes in this month.',
                loadMonth: async function (fromIso, toIso) {
                    if (typeof dataFunctions === 'undefined' || !dataFunctions.getStockEditHistory) throw new Error('Stock history is not available right now.');
                    var streamEl = document.getElementById('filterStockStream');
                    var streams = streamEl && streamEl.value === 'oil' ? ['oil'] : ['kernel', 'shell'];
                    var PAGE = 200; // get_stock_edit_history caps p_limit at 200
                    var rows = [];
                    for (var offset = 0; offset < 10000; offset += PAGE) {
                        var res = await dataFunctions.getStockEditHistory({ dateFrom: fromIso, dateTo: toIso, limit: PAGE, offset: offset });
                        rows = rows.concat(res.rows || []);
                        if (!res.rows || res.rows.length < PAGE || rows.length >= res.total) break;
                    }
                    // One card per day + stream + batch, with the kg summed per kind of change.
                    var groups = {};
                    rows.forEach(function (r) {
                        if (streams.indexOf(r.stream) === -1) return;
                        var day = MacActivityCalendar.dayOf(r.occurred_at);
                        if (!day) return;
                        var key = day + '|' + r.stream + '|' + (r.batch_number || r.style || '');
                        var g = groups[key];
                        if (!g) {
                            g = groups[key] = { date: day, stream: r.stream, batch: macBatchNo.format(r.batch_number || ''), styles: [], buyers: [], kg: {}, order: [] };
                        }
                        if (r.style && g.styles.indexOf(r.style) === -1) g.styles.push(r.style);
                        var buyer = r.detail && r.detail.buyer_name;
                        if (buyer && g.buyers.indexOf(String(buyer)) === -1) g.buyers.push(String(buyer));
                        var ev = r.event_type || 'adjustment';
                        if (!(ev in g.kg)) { g.kg[ev] = 0; g.order.push(ev); }
                        g.kg[ev] += parseNum(r.qty_kg) || 0;
                    });
                    return Object.keys(groups).map(function (k) {
                        var g = groups[k];
                        var sub = [STREAM_LABEL[g.stream] || g.stream];
                        if (g.styles.length) sub.push(g.styles.join(', '));
                        if (g.buyers.length) sub.push('Buyer: ' + g.buyers.join(', '));
                        return {
                            date: g.date,
                            title: g.batch || (g.styles[0] || 'Stock'),
                            subtitle: sub.join(' · '),
                            tags: g.order.map(function (ev) {
                                var meta = EVENT[ev] || { text: ev, tone: 'grey' };
                                return { text: meta.text + (g.kg[ev] ? ' ' + signedKg(g.kg[ev]) : ''), tone: meta.tone };
                            })
                        };
                    });
                }
            });
        },

        openStockHistoryModal: function () {
            var scope = _stockManagementGrid;
            var modalEl = document.getElementById('stockHistoryModal');
            if (!modalEl) return;
            // Default the Stock type filter to whichever stream the user is looking at.
            var streamSel = document.getElementById('filterStockStream');
            var histStream = document.getElementById('stockHistoryStream');
            if (histStream && streamSel && !scope.stockHistoryOpened) {
                histStream.value = streamSel.value === 'oil' ? 'oil' : (streamSel.value === 'kernel' ? 'kernel' : '');
            }
            scope.stockHistoryOpened = true;
            scope.stockHistoryPage = 0;
            if (typeof bootstrap !== 'undefined' && bootstrap.Modal) {
                bootstrap.Modal.getOrCreateInstance(modalEl).show();
            } else {
                modalEl.classList.add('show');
            }
            scope.loadStockHistory();
        },

        loadStockHistory: async function () {
            var scope = _stockManagementGrid;
            var body = document.getElementById('stockHistoryTableBody');
            if (!body) return;
            if (typeof dataFunctions === 'undefined' || !dataFunctions.getStockEditHistory) {
                body.innerHTML = '<tr><td colspan="9" class="text-center text-muted py-4">Stock history is not available in this build.</td></tr>';
                return;
            }
            var page = scope.stockHistoryPage || 0;
            body.innerHTML = '<tr><td colspan="9" class="text-center text-muted py-4">Loading…</td></tr>';

            var valueOf = function (id) {
                var el = document.getElementById(id);
                return el && el.value ? el.value.trim() : '';
            };

            try {
                var result = await dataFunctions.getStockEditHistory({
                    search: valueOf('stockHistorySearch') || null,
                    stream: valueOf('stockHistoryStream') || null,
                    eventType: valueOf('stockHistoryEventType') || null,
                    dateFrom: valueOf('stockHistoryDateFrom') || null,
                    dateTo: valueOf('stockHistoryDateTo') || null,
                    limit: scope.STOCK_HISTORY_PAGE_SIZE,
                    offset: page * scope.STOCK_HISTORY_PAGE_SIZE
                });
                scope.stockHistoryTotal = result.total || 0;
                scope.renderStockHistory(result.rows || []);
            } catch (err) {
                console.error('[Stock Management] Stock history load failed:', err);
                // The RPC is new: an older database that has not had the migration applied yet
                // answers 404/PGRST202 rather than returning rows. Say so plainly.
                var msg = (err && err.message ? String(err.message) : '');
                var notDeployed = /PGRST202|404|schema cache|does not exist/i.test(msg);
                body.innerHTML = '<tr><td colspan="9" class="text-center text-muted py-4">' +
                    (notDeployed
                        ? 'Stock history is not set up on this environment yet (migration 20260816090000 has not been applied).'
                        : 'Could not load stock history. ' + escapeHtml(msg)) +
                    '</td></tr>';
                scope.updateStockHistoryPager(0);
            }
        },

        renderStockHistory: function (rows) {
            var scope = _stockManagementGrid;
            var body = document.getElementById('stockHistoryTableBody');
            if (!body) return;

            if (!rows.length) {
                body.innerHTML = '<tr><td colspan="9" class="text-center text-muted py-4">No stock changes match these filters.</td></tr>';
                scope.updateStockHistoryPager(0);
                return;
            }

            var EVENT_LABEL = {
                stock_in: { text: 'Stock in', cls: 'bg-success-subtle text-success-emphasis' },
                dispatch_out: { text: 'Dispatched out', cls: 'bg-primary-subtle text-primary-emphasis' },
                adjustment: { text: 'Adjusted', cls: 'bg-warning-subtle text-warning-emphasis' }
            };
            var STREAM_LABEL = { kernel: 'Kernel', oil: 'Oil & protein', shell: 'Shell waste' };
            // action is a stable machine key; these are the human readings shown under Reason.
            var ACTION_LABEL = {
                released_to_stock: 'Batch released to stock',
                packing_recorded: 'Packing recorded',
                manual_adjustment: 'Manual correction',
                dispatch_order_created: 'Dispatch order created',
                dispatch_order_lines_changed: 'Dispatch order changed',
                dispatch_completed: 'Marked dispatched',
                lot_added: 'Lot added',
                lot_reactivated: 'Lot reactivated',
                lot_deactivated: 'Lot removed',
                lot_quantity_changed: 'Lot quantity changed',
                lot_dispatched: 'Lot dispatched',
                lot_deleted: 'Lot deleted'
            };

            var fmtQty = function (v, isKg) {
                if (v == null || v === '') return '<span class="text-muted">—</span>';
                var n = parseNum(v);
                if (!n) return '<span class="text-muted">—</span>';
                var txt = (n > 0 ? '+' : '') + (isKg ? _common.formatKg(n) : (Math.round(n * 100) / 100).toLocaleString());
                return '<span class="' + (n < 0 ? 'text-danger' : 'text-success') + '">' + escapeHtml(txt) + '</span>';
            };
            var fmtWhen = function (iso) {
                if (!iso) return '';
                var d = new Date(iso);
                if (isNaN(d.getTime())) return escapeHtml(String(iso));
                return escapeHtml(d.toLocaleString('en-ZA', {
                    year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit'
                }));
            };

            var html = '';
            rows.forEach(function (r) {
                var ev = EVENT_LABEL[r.event_type] || { text: r.event_type || '', cls: 'bg-secondary-subtle text-secondary-emphasis' };
                var detail = r.detail || {};
                var who = r.user_name
                    ? escapeHtml(r.user_name)
                    : '<span class="text-muted fst-italic">' + (r.backfilled ? 'Unknown (before audit trail)' : 'Unknown') + '</span>';
                var notes = [];
                if (r.reason) notes.push(escapeHtml(r.reason));
                if (ACTION_LABEL[r.action]) notes.push('<span class="text-muted">' + escapeHtml(ACTION_LABEL[r.action]) + '</span>');
                if (detail.buyer_name) notes.push('<span class="text-muted">Buyer: ' + escapeHtml(String(detail.buyer_name)) + '</span>');

                html += '<tr>' +
                    '<td class="text-nowrap small">' + fmtWhen(r.occurred_at) +
                        (r.backfilled ? ' <i class="fas fa-circle-info text-muted" title="Reconstructed from existing records when the audit trail was added — the time is approximate and the person is not recorded."></i>' : '') +
                    '</td>' +
                    '<td class="small">' + who + '</td>' +
                    '<td><span class="badge rounded-pill ' + ev.cls + '">' + escapeHtml(ev.text) + '</span></td>' +
                    '<td class="small">' + escapeHtml(STREAM_LABEL[r.stream] || r.stream || '') + '</td>' +
                    '<td class="small">' + escapeHtml(macBatchNo.format(r.batch_number || '—')) + '</td>' +
                    '<td class="small">' + escapeHtml(r.style || '—') + '</td>' +
                    '<td class="text-end small">' + fmtQty(r.cartons) + '</td>' +
                    '<td class="text-end small">' + fmtQty(r.qty_kg, true) + '</td>' +
                    '<td class="small">' + (notes.length ? notes.join('<br>') : '<span class="text-muted">—</span>') + '</td>' +
                    '</tr>';
            });
            body.innerHTML = html;
            scope.updateStockHistoryPager(rows.length);
        },

        updateStockHistoryPager: function (shown) {
            var scope = _stockManagementGrid;
            var size = scope.STOCK_HISTORY_PAGE_SIZE;
            var page = scope.stockHistoryPage || 0;
            var total = scope.stockHistoryTotal || 0;
            var first = total === 0 ? 0 : (page * size) + 1;
            var last = (page * size) + shown;
            var countEl = document.getElementById('stockHistoryCount');
            if (countEl) {
                countEl.textContent = total === 0
                    ? 'No changes'
                    : ('Showing ' + first + '–' + last + ' of ' + total + ' change' + (total === 1 ? '' : 's'));
            }
            var prev = document.getElementById('stockHistoryPrevBtn');
            var next = document.getElementById('stockHistoryNextBtn');
            if (prev) prev.disabled = page <= 0;
            if (next) next.disabled = last >= total;
        },

        promptCreateKernelBatchFromStock: async function () {
            var scope = _stockManagementGrid;
            if (typeof dataFunctions === 'undefined' || !dataFunctions.importHistoricalKernelBatch || typeof Swal === 'undefined') {
                if (typeof Swal !== 'undefined') Swal.fire('Error', 'Create batch is not available right now.', 'error');
                return;
            }
            if (!dataFunctions.getKernelBatches) {
                if (typeof Swal !== 'undefined') Swal.fire('Error', 'Kernel batch list is not available.', 'error');
                return;
            }
            try {
                await scope.loadKernelBatches(true);
            } catch (e1) {
                console.warn('[Stock Management] loadKernelBatches before Add Batch:', e1);
            }
            var contacts = [];
            try {
                contacts = await ((dataFunctions.getContacts && dataFunctions.getContacts()) || Promise.resolve([]));
            } catch (e) {
                contacts = [];
            }
            var supplierOptions = ['<option value="">Select supplier</option>'];
            (contacts || []).forEach(function (contact) {
                var name = contact.company_name || contact.trading_name || contact.primary_contact_name || 'Unknown';
                supplierOptions.push('<option value="' + escapeHtml(String(contact.id || '')) + '">' + escapeHtml(String(name)) + '</option>');
            });
            var today = new Date().toISOString().split('T')[0];
            var styleFieldDefs = [
                { key: 'sk_sp_qty', label: 'SP' },
                { key: 'sk_0_qty', label: '0' },
                { key: 'sk_1_qty', label: '1' },
                { key: 'sk_1s_qty', label: '1S' },
                { key: 'sk_4l_qty', label: '4L' },
                { key: 'sk_5_qty', label: '5' },
                { key: 'sk_6_qty', label: '6' },
                { key: 'bt_78_qty', label: '7/8' },
                { key: 'bt_high_qty', label: 'Butter High Oil' },
                { key: 'bt_low_qty', label: 'Butter Low Oil' }
            ];
            var restorePickKernelId = null;
            var addBatchMatchDebounce = null;
            function renderAddBatchCompletedMatches() {
                var listEl = document.getElementById('swalStockBatchMatchList');
                var batchNumberEl = document.getElementById('swalStockBatchNumber');
                if (!listEl || !batchNumberEl) return;
                var q = (batchNumberEl.value || '').trim().toLowerCase();
                var qKey = macBatchNo.searchKey(q);
                if (!q) {
                    listEl.innerHTML = '';
                    listEl.style.display = 'none';
                    return;
                }
                var matches = (scope.kernelFinishedBatches || []).filter(function (b) {
                    if (!kernelBatchStatusIsFinishedStock(b)) return false;
                    var bn = batchNumberFromBatch(b).toLowerCase();
                    return bn && (bn.indexOf(q) !== -1 || macBatchNo.matches(bn, q));
                });
                matches.sort(function (a, b) {
                    var an = batchNumberFromBatch(a);
                    var bn = batchNumberFromBatch(b);
                    var ae = macBatchNo.searchKey(an) === qKey ? 0 : 1;
                    var be = macBatchNo.searchKey(bn) === qKey ? 0 : 1;
                    if (ae !== be) return ae - be;
                    return String(an).localeCompare(String(bn), undefined, { numeric: true, sensitivity: 'base' });
                });
                if (matches.length === 0) {
                    listEl.innerHTML = '<div class="stock-addbatch-match-empty p-2 small text-muted">No completed batches match. Continue below to create a new historical batch with this number.</div>';
                    listEl.style.display = '';
                    return;
                }
                var maxRows = 40;
                var slice = matches.slice(0, maxRows);
                var more = matches.length > maxRows ? '<div class="p-2 small text-muted border-top">Showing first ' + maxRows + ' of ' + matches.length + ' matches — type more characters to narrow.</div>' : '';
                listEl.innerHTML = slice.map(function (b) {
                    var id = kernelIdFromBatch(b);
                    var bn = batchNumberFromBatch(b);
                    var g = ((b.grower_name != null ? b.grower_name : b.GrowerName) || '').toString().trim();
                    var disp = kernelBatchHasDispatch(b);
                    var badge = disp
                        ? '<span class="badge bg-secondary ms-1">Dispatch</span>'
                        : '<span class="badge bg-success ms-1">No dispatch</span>';
                    var vis = kernelBatchVisibleInByStyleGrid(b)
                        ? '<span class="text-muted small ms-1">On By style</span>'
                        : '<span class="text-muted small ms-1">Not on By style — click to restore</span>';
                    return '<button type="button" class="stock-addbatch-match-row js-stock-addbatch-pick list-group-item list-group-item-action py-2 px-3 text-start w-100 border-0 border-bottom"' +
                        ' data-kernel-id="' + escapeHtml(id) + '"' +
                        (id ? '' : ' disabled') + '>' +
                        '<span class="fw-semibold">' + escapeHtml(macBatchNo.format(bn) || '—') + '</span>' +
                        (g ? '<span class="text-muted"> · ' + escapeHtml(g) + '</span>' : '') +
                        badge + vis +
                        '</button>';
                }).join('') + more;
                listEl.style.display = '';
            }
            var refreshSuggestedBatchNumber = async function () {
                var supplierEl = document.getElementById('swalStockBatchSupplier');
                var dateEl = document.getElementById('swalStockBatchReceivedDate');
                var batchNumberEl = document.getElementById('swalStockBatchNumber');
                if (!supplierEl || !dateEl || !batchNumberEl) return;
                var supplierId = supplierEl.value || null;
                var year = dateEl.value && dateEl.value.length >= 4 ? parseInt(dateEl.value.slice(0, 4), 10) : new Date().getFullYear();
                if (!supplierId) {
                    batchNumberEl.placeholder = 'Type to search completed batches, or select supplier for a suggested new number';
                    return;
                }
                if ((batchNumberEl.value || '').trim() !== '') {
                    return;
                }
                try {
                    var nextId = await ((dataFunctions.getNextBatchNumber && dataFunctions.getNextBatchNumber(supplierId, year)) || Promise.resolve(null));
                    batchNumberEl.value = nextId ? macBatchNo.format(nextId) : '';
                    batchNumberEl.placeholder = nextId ? '' : 'Will assign on save';
                } catch (e2) {
                    batchNumberEl.value = '';
                    batchNumberEl.placeholder = 'Will assign on save';
                }
            };
            var result = await Swal.fire({
                title: 'Add Batch',
                width: 760,
                showCancelButton: true,
                confirmButtonText: 'Continue',
                html:
                    '<div class="text-start">' +
                    '<label class="form-label">Batch number</label>' +
                    '<input id="swalStockBatchNumber" class="form-control mb-1" placeholder="Type to search completed batches, or enter a new number" autocomplete="off">' +
                    '<p class="small text-muted mb-2">Matching <strong>completed</strong> batches appear below. Click one to bring it back into the By style stock view (turns on Adjust Stock and refreshes). Otherwise fill in supplier and styles and press Continue to create a <strong>new</strong> historical batch.</p>' +
                    '<div id="swalStockBatchMatchList" class="stock-addbatch-match-list list-group mb-3" style="display:none;"></div>' +
                    '<hr class="my-3">' +
                    '<p class="small fw-semibold mb-2">Create a new batch (historical)</p>' +
                    '<label class="form-label">Supplier <span class="text-danger">*</span> <span class="text-muted fw-normal">(new batch only)</span></label>' +
                    '<select id="swalStockBatchSupplier" class="form-select mb-3" required>' + supplierOptions.join('') + '</select>' +
                    '<label class="form-label">Received date <span class="text-danger">*</span></label>' +
                    '<input id="swalStockBatchReceivedDate" type="date" class="form-control mb-3" value="' + escapeHtml(today) + '">' +
                    '<label class="form-label">Wet NIS received (kg)</label>' +
                    '<input id="swalStockBatchWetNis" type="text" inputmode="decimal" class="form-control mb-3 js-kg-input">' +
                    '<label class="form-label">FFA</label>' +
                    '<input id="swalStockBatchFfa" type="number" step="0.01" min="0" class="form-control mb-3">' +
                    '<label class="form-label">Best Before Date</label>' +
                    '<input id="swalStockBatchBestBeforeDate" type="date" class="form-control mb-3">' +
                    '<label class="form-label">Styles (kg)</label>' +
                    '<div class="row g-2 mb-1">' +
                        styleFieldDefs.map(function (field) {
                            return '<div class="col-md-4">' +
                                '<label class="form-label small mb-1">' + escapeHtml(field.label) + '</label>' +
                                '<input id="swalStockBatch_' + escapeHtml(field.key) + '" type="text" inputmode="decimal" class="form-control form-control-sm js-kg-input">' +
                            '</div>';
                        }).join('') +
                    '</div>' +
                    '</div>',
                didOpen: function () {
                    var supplierEl = document.getElementById('swalStockBatchSupplier');
                    var dateEl = document.getElementById('swalStockBatchReceivedDate');
                    var batchNumberEl = document.getElementById('swalStockBatchNumber');
                    var matchList = document.getElementById('swalStockBatchMatchList');
                    if (supplierEl) supplierEl.addEventListener('change', refreshSuggestedBatchNumber);
                    if (dateEl) dateEl.addEventListener('change', refreshSuggestedBatchNumber);
                    if (batchNumberEl) {
                        batchNumberEl.addEventListener('input', function () {
                            if (addBatchMatchDebounce) clearTimeout(addBatchMatchDebounce);
                            addBatchMatchDebounce = setTimeout(function () {
                                renderAddBatchCompletedMatches();
                            }, 200);
                        });
                    }
                    if (matchList) {
                        matchList.addEventListener('click', function (ev) {
                            var btn = ev.target && ev.target.closest ? ev.target.closest('.js-stock-addbatch-pick') : null;
                            if (!btn || btn.disabled) return;
                            ev.preventDefault();
                            var kid = btn.getAttribute('data-kernel-id');
                            if (!kid) return;
                            restorePickKernelId = String(kid).trim();
                            if (typeof Swal !== 'undefined' && Swal.clickConfirm) Swal.clickConfirm();
                        });
                    }
                },
                preConfirm: function () {
                    var rid = restorePickKernelId ? String(restorePickKernelId).trim() : '';
                    if (rid) {
                        return { mode: 'restore', kernel_id: rid };
                    }
                    var supplierId = (document.getElementById('swalStockBatchSupplier') || {}).value || '';
                    var batchNumber = macBatchNo.toStored(((document.getElementById('swalStockBatchNumber') || {}).value || '').trim());
                    var receivedDate = (document.getElementById('swalStockBatchReceivedDate') || {}).value || '';
                    var wetNisRaw = (document.getElementById('swalStockBatchWetNis') || {}).value || '';
                    var ffaRaw = (document.getElementById('swalStockBatchFfa') || {}).value || '';
                    var bestBeforeDate = (document.getElementById('swalStockBatchBestBeforeDate') || {}).value || '';
                    var styleValues = {};
                    var totalStyles = 0;
                    if (!supplierId) {
                        Swal.showValidationMessage('Select a supplier for a new batch, or click a completed batch in the list above');
                        return false;
                    }
                    if (!receivedDate) {
                        Swal.showValidationMessage('Enter a received date');
                        return false;
                    }
                    styleFieldDefs.forEach(function (field) {
                        var raw = (document.getElementById('swalStockBatch_' + field.key) || {}).value || '';
                        var num = _common.parseKg(raw);
                        if (num == null || num < 0) num = 0;
                        styleValues[field.key] = num;
                        totalStyles += num;
                    });
                    if (totalStyles <= 0) {
                        Swal.showValidationMessage('Enter at least one style quantity for a new batch, or click a completed batch in the list above');
                        return false;
                    }
                    return {
                        mode: 'create',
                        supplier_id: supplierId,
                        batch_number: batchNumber || null,
                        received_date: receivedDate,
                        wet_nis_received_kg: _common.parseKg(wetNisRaw),
                        production_finished_at: receivedDate,
                        ffa: ffaRaw === '' ? null : parseFloat(ffaRaw),
                        best_before_date: bestBeforeDate || null,
                        style_values: styleValues
                    };
                }
            });
            if (!result || !result.isConfirmed || !result.value) return;
            try {
                if (result.value.mode === 'restore') {
                    scope.setKernelAdjustMode(true);
                    await scope.loadKernelBatches(true);
                    var pickedBn = '';
                    try {
                        var pid = String(result.value.kernel_id || '');
                        var pb = (scope.kernelFinishedBatches || []).find(function (x) { return kernelIdFromBatch(x) === pid; });
                        pickedBn = pb ? batchNumberFromBatch(pb) : '';
                    } catch (ePick) { /* ignore */ }
                    await Swal.fire({
                        icon: 'success',
                        title: 'Batch linked to stock',
                        text: pickedBn
                            ? ('Batch ' + macBatchNo.format(pickedBn) + ' is available in By style with Correct stock on. Edit quantities or send to dispatch as needed.')
                            : ('Correct stock is on and the batch list was refreshed. Edit quantities or send to dispatch as needed.'),
                        timer: 5200,
                        showConfirmButton: true,
                        confirmButtonText: 'OK'
                    });
                    return;
                }
                styleFieldDefs.forEach(function (field) {
                    result.value[field.key] = result.value.style_values && result.value.style_values[field.key] != null
                        ? result.value.style_values[field.key]
                        : 0;
                });
                delete result.value.style_values;
                delete result.value.mode;
                var payload = result.value;
                var df = (typeof _dataFunctions !== 'undefined' && _dataFunctions && _dataFunctions.importHistoricalKernelBatch)
                    ? _dataFunctions
                    : dataFunctions;
                if (!df || !df.importHistoricalKernelBatch) throw new Error('importHistoricalKernelBatch is not available');
                var bn = (payload.batch_number && String(payload.batch_number).trim()) ? String(payload.batch_number).trim() : '';
                if (!bn) {
                    var y = payload.received_date && String(payload.received_date).length >= 4
                        ? parseInt(String(payload.received_date).slice(0, 4), 10)
                        : new Date().getFullYear();
                    var nextBn = await ((df.getNextBatchNumber && df.getNextBatchNumber(payload.supplier_id, y)) || Promise.resolve(null));
                    if (!nextBn) throw new Error('Batch number is required, or supplier/date could not suggest one.');
                    payload.batch_number = nextBn;
                } else {
                    payload.batch_number = bn;
                }
                var rd = payload.received_date || '';
                if (rd && (!payload.production_finished_at || String(payload.production_finished_at).length <= 10)) {
                    payload.production_finished_at = String(rd).indexOf('T') === -1 ? (rd + 'T12:00:00') : payload.production_finished_at;
                }
                var createResult = await df.importHistoricalKernelBatch(payload);
                var inner = createResult;
                if (inner && inner.import_historical_kernel_batch !== undefined) {
                    inner = inner.import_historical_kernel_batch;
                    if (typeof inner === 'string') {
                        try { inner = JSON.parse(inner); } catch (e2) { inner = createResult; }
                    }
                }
                if (inner && inner.create_kernel_batch) inner = inner.create_kernel_batch;
                var ok = inner && (inner.success === true || inner.Success === true);
                var kid = inner && (
                    inner.kernel_id != null ? inner.kernel_id :
                        (inner.KernelId != null ? inner.KernelId :
                            (inner.id != null ? inner.id : inner.Id))
                );
                if (!ok) throw new Error((inner && (inner.error || inner.Error)) || 'Failed to create batch');
                if (kid == null) throw new Error('Server did not return a kernel id — batch may not be linked. Check proxy logs.');
                if (inner.batch_id != null && String(kid) === String(inner.batch_id) && inner.kernel_id == null) {
                    console.warn('[Stock Management] Create batch returned batches.id as id; send-back will resolve by batch_number.');
                }
                await Swal.fire({ icon: 'success', title: 'Batch created', text: 'New kernel batch added to the database.', timer: 2000, showConfirmButton: false });
                scope.loadKernelBatches(true);
            } catch (e) {
                console.error('[Stock Management] promptCreateKernelBatchFromStock failed:', e);
                Swal.fire('Error', e.message || 'Failed to create batch', 'error');
            }
        },

        /** First click: style/FFA = highest first, dates = soonest first, Batch = A-Z. Second click reverses. */
        setKernelSort: function (key) {
            var scope = _stockManagementGrid;
            if (scope.kernelSort.key === key) {
                scope.kernelSort.dir = scope.kernelSort.dir === 'asc' ? 'desc' : 'asc';
            } else {
                var highFirst = key === 'ffa' || key.indexOf('style:') === 0;
                scope.kernelSort = { key: key, dir: highFirst ? 'desc' : 'asc' };
            }
            scope.renderKernelStockByStyle();
        },

        /** Returns a sorted COPY of batches by scope.kernelSort. Empty values always go last, in either direction. */
        sortKernelBatches: function (batches) {
            var scope = _stockManagementGrid;
            var key = scope.kernelSort && scope.kernelSort.key;
            if (!key) return batches;
            var mul = scope.kernelSort.dir === 'desc' ? -1 : 1;
            var rows = batches.map(function (b, i) {
                var v = null;
                if (key === 'batch') {
                    v = (b.batch_number || '').toString().trim();
                    if (v === '') v = null;
                } else if (key === 'ffa') {
                    var f = (b.ffa != null && b.ffa !== '') ? parseFloat(b.ffa) : NaN;
                    v = isNaN(f) ? null : f;
                } else if (key === 'bestbefore' || key === 'timeleft') {
                    var t = b.best_before_date ? new Date(b.best_before_date).getTime() : NaN;
                    v = isNaN(t) ? null : t;
                } else if (key.indexOf('style:') === 0) {
                    var n = parseNum(getKernelStyleCellsForDisplay(b)[key.slice(6)]);
                    v = n > 0 ? n : null;
                }
                return { b: b, i: i, v: v };
            });
            rows.sort(function (x, y) {
                if (x.v == null && y.v == null) return x.i - y.i;
                if (x.v == null) return 1;
                if (y.v == null) return -1;
                var c = key === 'batch' ? x.v.localeCompare(y.v, undefined, { numeric: true, sensitivity: 'base' }) : (x.v - y.v);
                return c !== 0 ? c * mul : x.i - y.i;
            });
            return rows.map(function (r) { return r.b; });
        },

        /** Sets aria-sort and the arrow on the first thead row headings. */
        updateKernelSortHeaders: function () {
            var scope = _stockManagementGrid;
            var active = scope.kernelSort && scope.kernelSort.key;
            $('#kernelStockByStyleTable thead tr:first th[data-sort-key]').each(function () {
                var $th = $(this);
                var on = active && $th.attr('data-sort-key') === active;
                $th.attr('aria-sort', on ? (scope.kernelSort.dir === 'desc' ? 'descending' : 'ascending') : 'none');
                $th.find('.ks-sort-ind').text(on ? (scope.kernelSort.dir === 'desc' ? '\u25BC' : '\u25B2') : '');
            });
        },

        /** "Sorted by SP, highest first - click a heading to sort" line above the grid. */
        renderKernelSortInfo: function () {
            var scope = _stockManagementGrid;
            var $el = $('#kernelStockSortInfo');
            if (!$el.length) return;
            var k = scope.kernelSort && scope.kernelSort.key;
            if (!k) { $el.text('Click a heading to sort'); return; }
            var desc = scope.kernelSort.dir === 'desc';
            var name, dirText;
            if (k === 'batch') { name = 'Batch'; dirText = desc ? 'Z–A' : 'A–Z'; }
            else if (k === 'ffa') { name = 'FFA'; dirText = desc ? 'highest first' : 'lowest first'; }
            else if (k === 'bestbefore') { name = 'Best Before Date'; dirText = desc ? 'latest first' : 'soonest first'; }
            else if (k === 'timeleft') { name = 'Time Left'; dirText = desc ? 'most time first' : 'least time first'; }
            else { name = k.slice(6); dirText = desc ? 'highest first' : 'lowest first'; }
            $el.empty().append(document.createTextNode('Sorted by ')).append($('<strong>').text(name + ', ' + dirText)).append(document.createTextNode(' — click a heading to sort'));
        },

        /** FFA + Time Left colour legend under the grid, using the configured limits / bands (defaults 2 / 6 and 12 / 6). */
        renderKernelLegend: function (ffaSpec, bands) {
            var $el = $('#kernelStockLegend');
            if (!$el.length) return;
            var g = ffaSpec && ffaSpec.green_limit != null ? Number(ffaSpec.green_limit) : NaN;
            var y = ffaSpec && ffaSpec.yellow_limit != null ? Number(ffaSpec.yellow_limit) : NaN;
            if (isNaN(g) || isNaN(y)) { g = 2; y = 6; }
            var op = ffaSpec && ffaSpec.direction === 'min' ? '≥' : '≤';
            var gm = parseInt(bands && bands.green, 10), ym = parseInt(bands && bands.yellow, 10);
            if (isNaN(gm) || isNaN(ym) || gm <= ym) { gm = 12; ym = 6; }
            var gmText = gm % 12 === 0 ? '> ' + (gm / 12) + (gm === 12 ? ' year' : ' years') : '> ' + gm + ' months';
            function item(cls, sample, text) {
                return $('<span>').append($('<span>').addClass('badge ' + cls).text(sample)).append(document.createTextNode(' ' + text));
            }
            $el.empty()
                .append($('<span>').addClass('fw-semibold').text('FFA'))
                .append(item('bg-success', '0.8', 'within spec (' + op + ' ' + g + '%)'))
                .append(item('bg-warning text-dark', '3.4', 'borderline (' + op + ' ' + y + '%)'))
                .append(item('bg-danger', '6.8', 'out of spec'))
                .append($('<span>').addClass('fw-semibold ms-3').text('Time Left'))
                .append(item('bg-success', '1y 3m', gmText))
                .append(item('bg-warning text-dark', '9m 20d', ym + '–' + gm + ' months'))
                .append(item('bg-danger', '3m 28d', '< ' + ym + ' months'));
        },

        renderKernelStockByStyle: function () {
            var scope = _stockManagementGrid;
            var body = $('#kernelStockByStyleBody');
            var totalsRow = $('#kernelStockByStyleTotalsRow');
            if (!body.length || !totalsRow.length) return;
            body.empty();
            var batches = (scope.kernelFinishedBatches || []).filter(function (b) {
                return kernelBatchVisibleInByStyleGrid(b);
            });
            // Sort a COPY: scope.kernelFinishedBatches is replaced on refresh and read directly by the Send to Dispatch modal.
            batches = scope.sortKernelBatches(batches);
            scope.updateKernelSortHeaders();
            scope.renderKernelSortInfo();
            var cfg = scope.kernelPipelineConfig;
            var ffaSpec = null;
            if (cfg && Array.isArray(cfg.spec_thresholds)) {
                ffaSpec = cfg.spec_thresholds.find(function (t) { return t && t.test_key === 'ffa'; }) || null;
            }
            var bands = (cfg && cfg.settings && cfg.settings.best_before_bands) ? cfg.settings.best_before_bands : { green: 12, yellow: 6 };
            var shelfMonths = _common.KERNEL_BEST_BEFORE_MONTHS;
            scope.renderKernelLegend(ffaSpec, bands);
            $('#kernelStockBestBeforeTh').attr('title', 'Best Before Date (from Job Card, or packing start + ' + shelfMonths + ' months)');
            var totals = { 'SP': 0, '0': 0, '1': 0, '1S': 0, '4L': 0, '5': 0, '6': 0, '7/8': 0, 'Butter High Oil': 0, 'Butter Low Oil': 0 };
            var styleKeys = KERNEL_STYLE_OPTIONS.slice();
            batches.forEach(function (b) {
                var cells = getKernelStyleCellsForDisplay(b);
                var batchNum = (b.batch_number || '').toString();
                var growerName = ((b.grower_name != null ? b.grower_name : b.GrowerName) || '').toString().trim();
                var batchCell = '<div class="ks-batch-no">' + escapeHtml(macBatchNo.format(batchNum)) + '</div>';
                if (growerName) batchCell += '<div class="ks-batch-supplier">' + escapeHtml(growerName) + '</div>';
                batchCell += scope.kernelCountFlagHtml(kernelIdFromBatch(b));
                batchCell += scope.kernelTransferDiffHtml(kernelIdFromBatch(b));
                var row = '<tr><td class="ks-batch-td">' + batchCell + '</td>';
                styleKeys.forEach(function (k) {
                    var val = cells[k] != null ? cells[k] : 0;
                    totals[k] += parseNum(val);
                    var displayVal = (val !== 0 && val !== '' && val != null) ? val : '—';
                    var stTitle = escapeHtml(kernelStyleStockCellTitle(k, scope.kernelAdjustMode)).replace(/"/g, '&quot;');
                    if (scope.kernelAdjustMode) {
                        row += '<td class="text-center table-warning kernel-stock-adjust-cell kernel-style-col" data-kernel-stock-adjust="1" data-kernel-id="' + escapeHtml(kernelIdFromBatch(b)) + '" data-batch-number="' + escapeHtml(batchNum) + '" data-style="' + escapeHtml(k) + '" title="' + stTitle + '">' +
                            '<span class="kernel-stock-adjust-value d-block w-100 text-center">' + displayVal + '</span>' +
                            '</td>';
                    } else {
                        row += '<td class="text-center kernel-style-col" title="' + stTitle + '">' + displayVal + '</td>';
                    }
                });
                var ffaVal = (b.ffa != null && b.ffa !== '') ? (typeof b.ffa === 'number' ? b.ffa : parseFloat(b.ffa)) : null;
                var ffaDisplay = (ffaVal != null && !isNaN(ffaVal)) ? ffaVal : '—';
                if (ffaVal != null && !isNaN(ffaVal)) {
                    var ffaState = _common.classifySpec(ffaSpec, ffaVal);
                    var ffaCls = ffaState === 'ok' ? 'bg-success' : (ffaState === 'warn' ? 'bg-warning text-dark' : (ffaState === 'bad' ? 'bg-danger' : ''));
                    if (ffaCls) ffaDisplay = '<span class="badge ' + ffaCls + '">' + escapeHtml(String(ffaVal)) + '</span>';
                }
                var bbVal = b.best_before_date;
                var bbDisplay = '—';
                var tlDisplay = '—';
                if (bbVal) {
                    var d = typeof bbVal === 'string' ? new Date(bbVal) : bbVal;
                    if (!isNaN(d.getTime())) bbDisplay = d.getDate() + '/' + String(d.getMonth() + 1).padStart(2, '0') + '/' + d.getFullYear();
                    var tu = _common.timeUntil(typeof bbVal === 'string' ? bbVal : kernelDateToISO(d));
                    if (tu) {
                        var tlCls = _common.bestBeforeBandClass(tu, bands);
                        tlDisplay = tlCls
                            ? '<span class="badge bg-' + tlCls + (tlCls === 'warning' ? ' text-dark' : '') + '">' + escapeHtml(tu.label) + '</span>'
                            : escapeHtml(tu.label);
                    }
                }
                var ffaTitle = 'Free Fatty Acids (from QA)';
                var bbTitle = bbDisplay !== '—' ? 'Best Before Date' : 'Best Before Date (from Job Card, or packing start + ' + shelfMonths + ' months)';
                row += '<td class="text-end" title="' + ffaTitle.replace(/"/g, '&quot;') + '">' + ffaDisplay + '</td><td class="text-end" title="' + bbTitle.replace(/"/g, '&quot;') + '">' + bbDisplay + '</td><td class="text-end" title="Time from today until the Best Before Date">' + tlDisplay + '</td>';
                var kid = kernelIdFromBatch(b);
                var kernelActionItems = [
                    { label: 'Send back to production', className: 'js-release-batch-to-production', icon: 'fas fa-undo', dataAttrs: { 'kernel-id': kid, 'batch-number': batchNum } }
                ];
                if (kid) {
                    kernelActionItems.push(
                        { label: 'Edit', className: 'edit-kernel-batch-btn', icon: 'fas fa-edit', dataAttrs: { 'kernel-id': kid } }
                    );
                    if (typeof hasAction === 'function' && hasAction('kernel.batch.archive')) {
                        kernelActionItems.push({ label: 'Archive', className: 'archive-kernel-batch-btn', icon: 'fas fa-archive', dataAttrs: { 'kernel-id': kid, 'batch-label': batchNum } });
                    }
                }
                row += '<td class="mac-table-actions-col">' + MacTableActions.render({ id: 'ksActions' + kid, items: kernelActionItems }) + '</td>';
                row += '</tr>';
                body.append(row);
            });
            MacTableActions.init(document.getElementById('kernelStockByStyleTable'));
            scope.applyKernelZebra();
            totalsRow.find('td[data-style]').each(function () {
                var k = $(this).data('style');
                $(this).text(totals[k] != null ? totals[k] : 0);
            });
            scope.renderKernelPositiveRelease(totals);
            scope._kernelGroupedArgs = { bands: bands, ffaSpec: ffaSpec };
            try { scope.renderFinishedGoods(); } catch (e) { console.warn("[Stock Management] finished goods view failed:", e && e.message); }
            // Re-renders (sort, late config) rebuild every row; keep the search filter applied.
            if (($('#kernelStockSearch').val() || '').trim()) $('#kernelStockSearch').trigger('input.ksSearch');
        },

        // ── Finished goods (MacView viewKStock, Mike's spec; mockup 30 Nov 2026) ─────────────────────
        // The page: one "Kernel stock on hand" card - tiles, By style (with a best-before mix bar), and
        // Stock by batch grouped by style. It is a layout of the grid's OWN carton figures
        // (getKernelStyleCellsForDisplay: release minus dispatch lines plus adjustments), never a second
        // stock calculation. Best-before bands are MacView's: expired, under 3, 3-8, 8-12, over 12 months.
        // PV is the end sample's peroxide value (qa_data.peroxide_result) where one was entered. Rand
        // values only when the server returned style prices (it strips them for roles without the
        // price switch). The batch x style grid (Correct stock etc.) is behind "All lines".

        FG_BANDS: [
            ['exp', 'Expired'], ['m3', 'Under 3 months'], ['m8', '3–8 months'],
            ['m12', '8–12 months'], ['ok', 'Over 12 months'], ['none', 'No best-before']
        ],

        /** All lines: the batch x style grid (Correct stock, archive, positive release rows) in a pop-up. */
        openKernelAllLines: function () {
            var el = document.getElementById('kernelAllLinesModal');
            if (!el || typeof bootstrap === 'undefined') return;
            _stockManagementGrid.renderKernelStockByStyle();
            bootstrap.Modal.getOrCreateInstance(el).show();
        },

        hideKernelAllLines: function () {
            var el = document.getElementById('kernelAllLinesModal');
            if (!el || typeof bootstrap === 'undefined') return;
            var m = bootstrap.Modal.getInstance(el);
            if (m) m.hide();
        },

        /** End-product PV per batch from the end sample (qa_data.peroxide_result), read once per batch shown. */
        loadKernelPv: function (kids) {
            var scope = _stockManagementGrid;
            var df = (typeof dataFunctions !== 'undefined' && dataFunctions && typeof dataFunctions.getKernelBatchDetail === 'function') ? dataFunctions : null;
            if (!df) return Promise.resolve();
            scope.kernelPv = scope.kernelPv || {};
            var need = (kids || []).filter(function (kid, i, a) {
                return kid && a.indexOf(kid) === i && !Object.prototype.hasOwnProperty.call(scope.kernelPv, kid);
            });
            if (!need.length || scope._kernelPvLoading) return Promise.resolve();
            scope._kernelPvLoading = true;
            return Promise.all(need.map(function (kid) {
                return Promise.resolve(df.getKernelBatchDetail(kid)).then(function (d) {
                    var v = d && d.qa_data ? parseFloat(d.qa_data.peroxide_result) : NaN;
                    scope.kernelPv[kid] = isFinite(v) ? v : null;
                }).catch(function () { scope.kernelPv[kid] = null; });
            })).then(function () {
                scope._kernelPvLoading = false;
                if (scope.kernelStockLayout === 'grouped') scope.renderFinishedGoods();
            });
        },

        /** Cartons ever packed for one style of a batch (for "Show sold-out lines"). */
        kernelPackedCartons: function (b, k) {
            var c = parseNum(kernelStyleMapFromBatch(b, 'yield_by_style_cartons')[k]);
            if (c > 0) return c;
            var kg = parseNum(kernelStyleMapFromBatch(b, 'yield_by_style')[k]);
            return kg > 0 ? kg / KERNEL_KG_PER_CARTON : 0;
        },

        /** MacView's best-before band for a YYYY-MM-DD date. */
        fgBand: function (bb, todayIso) {
            if (!bb) return 'none';
            function addM(iso, n) {
                var p = iso.split('-'), y = +p[0], m = +p[1] - 1 + n, d = +p[2];
                y += Math.floor(m / 12); m = ((m % 12) + 12) % 12;
                var last = new Date(y, m + 1, 0).getDate();
                return y + '-' + String(m + 1).padStart(2, '0') + '-' + String(Math.min(d, last)).padStart(2, '0');
            }
            if (bb < todayIso) return 'exp';
            if (bb < addM(todayIso, 3)) return 'm3';
            if (bb < addM(todayIso, 8)) return 'm8';
            if (bb < addM(todayIso, 12)) return 'm12';
            return 'ok';
        },

        /**
         * Style groups of batch lines (the page and the CSV): { groups: [{ style, rows, lines, ctn, kg, value,
         * price, pr, bands, next }], showValue }. Totals count lines on hand only; sold-out rows (opts.soldOut)
         * are listed with 0 cartons.
         */
        buildKernelStockGroups: function (batches, opts) {
            var scope = _stockManagementGrid;
            opts = opts || {};
            var KG = KERNEL_KG_PER_CARTON;
            var CODE = { 'Butter High Oil': 'BHO', 'Butter Low Oil': 'BLO' };
            var P = scope.kernelStockPrices, priceOf = {};
            var showValue = !!P && (typeof MacPriceAccess === 'undefined' || MacPriceAccess.canSee());
            if (showValue) (P.styles || []).forEach(function (x) { priceOf[x.style_code] = x; });
            var todayIso = kernelDateToISO(new Date());
            var groups = [];
            KERNEL_STYLE_OPTIONS.forEach(function (k) {
                var pr = priceOf[CODE[k] || k];
                var price = showValue && pr && pr.price != null ? Number(pr.price) : null;
                var g = { style: k, rows: [], lines: 0, ctn: 0, kg: 0, value: price == null ? null : 0, price: price, pr: pr || null, bands: {}, next: null };
                (batches || []).forEach(function (b) {
                    var ctn = parseNum(getKernelStyleCellsForDisplay(b)[k]);
                    var sold = false;
                    if (ctn <= 0) {
                        if (!opts.soldOut || !(scope.kernelPackedCartons(b, k) > 0)) return;
                        ctn = 0; sold = true;
                    }
                    var kid = kernelIdFromBatch(b);
                    var bb = b.best_before_date ? String(b.best_before_date).slice(0, 10) : '';
                    var tu = bb ? _common.timeUntil(bb) : null;
                    var ffa = (b.ffa != null && b.ffa !== '') ? parseFloat(b.ffa) : null;
                    var row = {
                        kid: kid, batch: (b.batch_number || '').toString(), supplier: ((b.grower_name != null ? b.grower_name : b.GrowerName) || '').toString().trim(),
                        bestBefore: bb, tu: tu, band: scope.fgBand(bb, todayIso), sold: sold,
                        ffa: ffa != null && !isNaN(ffa) ? ffa : null,
                        pv: scope.kernelPv && Object.prototype.hasOwnProperty.call(scope.kernelPv, kid) ? scope.kernelPv[kid] : undefined,
                        ctn: ctn, kg: ctn * KG, value: price == null ? null : ctn * KG * price
                    };
                    g.rows.push(row);
                    if (sold) return;
                    g.lines += 1; g.ctn += ctn; g.kg += row.kg;
                    if (g.value != null) g.value += row.value;
                    g.bands[row.band] = (g.bands[row.band] || 0) + row.kg;
                    if (bb && (!g.next || bb < g.next.bestBefore)) g.next = row;
                });
                // Oldest best-before first: the batch to sell next sits at the top of its style.
                g.rows.sort(function (a, c) { return (a.bestBefore || '9999') < (c.bestBefore || '9999') ? -1 : (a.bestBefore || '9999') > (c.bestBefore || '9999') ? 1 : a.batch.localeCompare(c.batch); });
                if (g.rows.length) groups.push(g);
            });
            return { groups: groups, showValue: showValue };
        },

        /** "Style 1" for the short codes, the grade name as it is for the butter grades. */
        fgStyleName: function (k) {
            return /^(SP|\d[\w/]*)$/.test(k) ? 'Style ' + k : k;
        },

        /** The Finished goods card, built like MacView's viewKStock (same sections, words, columns). All text escaped. */
        renderFinishedGoods: function () {
            var scope = _stockManagementGrid;
            var $card = $('#fgStockCard');
            if (!$card.length) return;
            var args = scope._kernelGroupedArgs || {};
            var ffaSpec = args.ffaSpec || null;
            var V = scope.fgView;
            var KG = KERNEL_KG_PER_CARTON;
            var all = scope.kernelFinishedBatches || [];
            var built = scope.buildKernelStockGroups(all, { soldOut: V.soldOut });
            var showValue = built.showValue;
            var onHand = built.groups.filter(function (g) { return g.lines > 0; });
            var fmtC = scope.formatKernelCartons;
            function fkg(v) { return _common.formatKg(v) + ' kg'; }
            function rand(v) { return 'R ' + _common.formatKg(v); }
            function fdate(iso) {
                var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '');
                return m ? m[3] + ' ' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][+m[2] - 1] + ' ' + m[1] : '';
            }
            var dash = '–';

            // ---- totals over the lines on hand ----
            var T = { lines: 0, ctn: 0, kg: 0, value: 0, bands: {}, next: null, nextStyle: '', soonKg: 0, soonLines: 0, expKg: 0 };
            var wFfa = { s: 0, kg: 0 }, wPv = { s: 0, kg: 0 };
            onHand.forEach(function (g) {
                T.lines += g.lines; T.ctn += g.ctn; T.kg += g.kg;
                if (g.value != null) T.value += g.value;
                Object.keys(g.bands).forEach(function (b) { T.bands[b] = (T.bands[b] || 0) + g.bands[b]; });
                g.rows.forEach(function (r) {
                    if (r.sold) return;
                    if (['exp', 'm3', 'm8', 'm12'].indexOf(r.band) !== -1) { T.soonKg += r.kg; T.soonLines += 1; }
                    if (r.band === 'exp') T.expKg += r.kg;
                    if (r.bestBefore && (!T.next || r.bestBefore < T.next.bestBefore)) { T.next = r; T.nextStyle = g.style; }
                    if (r.ffa != null) { wFfa.s += r.ffa * r.kg; wFfa.kg += r.kg; }
                    if (r.pv != null) { wPv.s += r.pv * r.kg; wPv.kg += r.kg; }
                });
            });

            $('#fgHeadSub').text(fmtC(T.lines) + ' batch lines · ' + fmtC(T.ctn) + ' cartons of ' + fkg(KG));

            // ---- tiles (MacView crk-tile) ----
            function tile(label, valHtml, subHtml, cls) {
                return '<div class="fg-tile' + (cls ? ' ' + cls : '') + '"><span>' + escapeHtml(label) + '</span><b>' + valHtml + '</b><small>' + (subHtml || '') + '</small></div>';
            }
            var h = tile('Kernel on hand', escapeHtml(fkg(T.kg)), escapeHtml(fmtC(T.ctn) + ' cartons'));
            // Rand value only when the server returned style prices (price gate: see-costs-prices).
            if (showValue) h += tile('Stock value', T.value ? escapeHtml(rand(T.value)) : dash, 'at the latest list price, excl. VAT');
            h += tile('Expiring within 12 months', escapeHtml(fkg(T.soonKg)),
                escapeHtml(fmtC(T.soonLines) + ' batch lines') + (T.expKg ? ' · <b class="down">' + escapeHtml(fkg(T.expKg) + ' expired') + '</b>' : ''));
            h += tile('Next to expire', T.next ? escapeHtml(fdate(T.next.bestBefore)) : dash,
                T.next ? escapeHtml(scope.fgStyleName(T.nextStyle) + ' · ' + macBatchNo.format(T.next.batch) + ' · ' + fmtC(T.next.ctn) + ' cartons') : '');
            // Nut in Shell (MacView: "Nut in Shell on hand" tile; shell bags and shell sales open from it).
            var nisAll = scope.fgShell || [];
            var nisBags = nisAll.reduce(function (a, o) { return a + o.bags; }, 0), nisKg = nisAll.reduce(function (a, o) { return a + o.kg; }, 0);
            if (nisAll.length) {
                h += tile('Nut in Shell on hand', escapeHtml(fkg(nisKg)),
                    escapeHtml(fmtC(nisBags) + ' bags · shell yard · sold as ZRNMNIS') + ' · <a href="#" class="js-fg-open-shell">bags &amp; sales</a>');
            }
            // Positive release = MacView's "On lab hold" tile: only while packed kernel is at the lab.
            var prList = scope.kernelPositiveReleaseBatches();
            if (prList.length) {
                var prCtn = 0;
                prList.forEach(function (b) {
                    var c = b.cartons_by_style || {};
                    KERNEL_STYLE_OPTIONS.forEach(function (k) { prCtn += parseNum(c[k]); });
                });
                h += tile('On lab hold', escapeHtml(fkg(prCtn * KG)),
                    escapeHtml(fmtC(prCtn) + ' cartons · ' + prList.length + ' batch' + (prList.length === 1 ? '' : 'es') + ' waiting for results') +
                    ' · <a href="#" class="js-fg-open-lines">release</a>', 'warn');
            }
            h += tile('Quality (weighted)', 'PV ' + (wPv.kg ? escapeHtml((wPv.s / wPv.kg).toFixed(2)) : dash),
                'FFA ' + (wFfa.kg ? escapeHtml((wFfa.s / wFfa.kg).toFixed(2)) + '%' : dash));
            $('#fgTiles').html(h);

            // ---- legend + By style ----
            var BANDS = scope.FG_BANDS.filter(function (B) { return B[0] !== 'none' || T.bands.none; });
            $('#fgLegend').html(BANDS.map(function (B) { return '<i class="fg-bb-' + B[0] + '"></i>' + escapeHtml(B[1]); }).join(''));
            function bar(bands, total) {
                return '<div class="fg-bar">' + scope.FG_BANDS.map(function (B) {
                    var v = bands[B[0]] || 0;
                    return v ? '<i class="fg-bb-' + B[0] + '" style="width:' + (v / (total || 1) * 100).toFixed(2) + '%" title="' + escapeHtml(B[1] + ': ' + fkg(v)) + '"></i>' : '';
                }).join('') + '</div>';
            }
            var sh = '<thead><tr><th>Style</th><th class="num">Batches</th><th class="num">Cartons</th><th class="num">kg</th>' +
                (showValue ? '<th class="num">Avg R/kg</th><th class="num">Value</th>' : '') + '<th>Best-before mix</th><th>Next expiry</th></tr></thead><tbody>';
            onHand.forEach(function (g) {
                var on = V.style === g.style;
                sh += '<tr class="fg-srow' + (on ? ' on' : '') + '" data-fg-style="' + escapeHtml(g.style) + '" tabindex="0" role="button" aria-pressed="' + (on ? 'true' : 'false') + '">' +
                    '<td><b>' + escapeHtml(scope.fgStyleName(g.style)) + '</b></td><td class="num">' + escapeHtml(fmtC(g.lines)) + '</td>' +
                    '<td class="num">' + escapeHtml(fmtC(g.ctn)) + '</td><td class="num">' + escapeHtml(_common.formatKg(g.kg)) + '</td>' +
                    (showValue ? '<td class="num">' + (g.price != null ? escapeHtml(rand(g.price)) : dash) + '</td>' +
                        '<td class="num">' + (g.value ? escapeHtml(rand(g.value)) : dash) + '</td>' : '') +
                    '<td class="fg-mix">' + bar(g.bands, g.kg) + '</td><td>' + (g.next ? escapeHtml(fdate(g.next.bestBefore)) : dash) + '</td></tr>';
            });
            var sCols = showValue ? 8 : 6;
            if (nisAll.length) {
                var nOn = V.style === 'ZRNMNIS';
                sh += '<tr class="fg-srow' + (nOn ? ' on' : '') + '" data-fg-style="ZRNMNIS" tabindex="0" role="button" aria-pressed="' + (nOn ? 'true' : 'false') + '">' +
                    '<td><b>Nut in Shell (Crush)</b> <span class="fg-muted fg-nis-code">ZRNMNIS · shell yard</span></td><td class="num">' + escapeHtml(fmtC(nisAll.length)) + '</td>' +
                    '<td class="num">' + escapeHtml(fmtC(nisBags)) + ' <span class="fg-muted fg-nis-code">bags</span></td><td class="num">' + escapeHtml(_common.formatKg(nisKg)) + '</td>' +
                    (showValue ? '<td class="num">' + dash + '</td><td class="num">' + dash + '</td>' : '') +
                    '<td class="fg-muted">no best-before</td><td>' + dash + '</td></tr>';
            }
            if (!onHand.length && !nisAll.length) sh += '<tr><td colspan="' + sCols + '" class="fg-empty">No kernel stock on hand.</td></tr>';
            sh += '</tbody>';
            if (onHand.length) {
                sh += '<tfoot><tr><td>Total kernel <span class="fg-muted fg-nis-code">(excl. nut in shell)</span></td><td class="num">' + escapeHtml(fmtC(T.lines)) + '</td><td class="num">' + escapeHtml(fmtC(T.ctn)) + '</td>' +
                    '<td class="num">' + escapeHtml(_common.formatKg(T.kg)) + '</td>' +
                    (showValue ? '<td></td><td class="num">' + (T.value ? escapeHtml(rand(T.value)) : '') + '</td>' : '') +
                    '<td class="fg-mix">' + bar(T.bands, T.kg) + '</td><td>' + (T.next ? escapeHtml(fdate(T.next.bestBefore)) : '') + '</td></tr></tfoot>';
            }
            $('#fgStyleTable').html(sh);

            // ---- Stock by batch, grouped by style ----
            if (V.style && V.style !== 'ZRNMNIS' && !built.groups.some(function (g) { return g.style === V.style; })) V.style = '';
            if (V.style === 'ZRNMNIS' && !nisAll.length) V.style = '';
            $('#fgBatchSub').html(V.style
                ? escapeHtml((V.style === 'ZRNMNIS' ? 'Nut in Shell (Crush)' : scope.fgStyleName(V.style)) + ' only') + ' · <a href="#" class="js-fg-all-styles">show all styles</a>'
                : 'Grouped by style · oldest best-before first');
            var q = V.q;
            var cols = 9 + (showValue ? 1 : 0);
            var bh = '<thead><tr><th>Batch</th><th>Supplier</th><th>Best before</th><th>Shelf life left</th>' +
                '<th class="num">PV</th><th class="num">FFA %</th><th class="num">Cartons</th><th class="num">kg</th>' +
                (showValue ? '<th class="num">Value</th>' : '') + '<th></th></tr></thead><tbody>';
            var bandName = {};
            scope.FG_BANDS.forEach(function (B) { bandName[B[0]] = B[1]; });
            var todayIso = kernelDateToISO(new Date());
            function dayNum(iso) { var p = iso.split('-'); return Math.round(Date.UTC(+p[0], +p[1] - 1, +p[2]) / 86400000); }
            var shown = 0, pvKids = [], first = true;
            built.groups.forEach(function (g) {
                if (V.style && g.style !== V.style) return;
                var rows = g.rows.filter(function (r) {
                    return !q || macBatchNo.matches(r.batch, q) || r.supplier.toLowerCase().indexOf(q.toLowerCase()) !== -1;
                });
                if (!rows.length) return;
                var gCtn = 0, gKg = 0, gVal = 0;
                rows.forEach(function (r) { if (r.sold) return; gCtn += r.ctn; gKg += r.kg; if (r.value != null) gVal += r.value; });
                if (!first) bh += '<tr class="fg-gap"><td class="fg-gap-td" colspan="' + cols + '"></td></tr>';
                first = false;
                bh += '<tr class="fg-day"><td colspan="6">' + escapeHtml(scope.fgStyleName(g.style) + ' · ' + rows.length + ' batch' + (rows.length === 1 ? '' : 'es')) + '</td>' +
                    '<td class="num">' + escapeHtml(fmtC(gCtn)) + '</td><td class="num">' + escapeHtml(_common.formatKg(gKg)) + '</td>' +
                    (showValue ? '<td class="num">' + (gVal ? escapeHtml(rand(gVal)) : '') + '</td>' : '') + '<td></td></tr>';
                rows.forEach(function (r) {
                    shown++;
                    if (r.pv === undefined) pvKids.push(r.kid);
                    var days = r.bestBefore ? dayNum(r.bestBefore) - dayNum(todayIso) : null;
                    var ffaCls = '';
                    if (r.ffa != null) {
                        var st = _common.classifySpec(ffaSpec, r.ffa);
                        ffaCls = st === 'bad' ? ' fg-bad' : (st === 'warn' ? ' fg-warn' : '');
                    }
                    bh += '<tr class="' + (r.sold ? 'fg-zero' : '') + '"><td><span class="fg-code">' + escapeHtml(macBatchNo.format(r.batch)) + '</span>' +
                        (r.kid ? scope.kernelCountFlagHtml(r.kid) + scope.kernelTransferDiffHtml(r.kid) : '') + '</td>' +
                        '<td>' + escapeHtml(r.supplier || dash) + '</td>' +
                        '<td>' + (r.bestBefore ? escapeHtml(fdate(r.bestBefore)) : dash) + '</td>' +
                        '<td><span class="fg-band fg-c-' + escapeHtml(r.band) + '">' + escapeHtml(bandName[r.band] || '') + '</span>' +
                        (days != null ? '<span class="fg-days">' + escapeHtml(days < 0 ? fmtC(-days) + ' days ago' : fmtC(days) + ' days') + '</span>' : '') + '</td>' +
                        '<td class="num">' + (r.pv === undefined ? '…' : (r.pv == null ? dash : escapeHtml(Number(r.pv).toFixed(2)))) + '</td>' +
                        '<td class="num' + ffaCls + '">' + (r.ffa != null ? escapeHtml(r.ffa.toFixed(2)) : dash) + '</td>' +
                        '<td class="num"><b>' + escapeHtml(fmtC(r.ctn)) + '</b></td><td class="num">' + escapeHtml(_common.formatKg(r.kg)) + '</td>' +
                        (showValue ? '<td class="num">' + (r.value && !r.sold ? escapeHtml(rand(r.value)) : dash) + '</td>' : '') +
                        '<td>' + (r.kid && !r.sold ? '<button type="button" class="btn btn-sm btn-outline-secondary fg-edit edit-kernel-batch-btn" data-kernel-id="' + escapeHtml(r.kid) + '">Edit</button>' : '') + '</td></tr>';
                });
            });
            // Nut in Shell batches (MacView: their own group after the kernel styles, bags instead of cartons).
            if (!V.style || V.style === 'ZRNMNIS') {
                var supOf = {};
                built.groups.forEach(function (g) { g.rows.forEach(function (r) { if (r.kid && r.supplier) supOf[r.kid] = r.supplier; }); });
                var nis = nisAll.filter(function (o) { return !q || macBatchNo.matches(o.batch, q) || String(supOf[o.kid] || '').toLowerCase().indexOf(q.toLowerCase()) !== -1 || 'nut in shell zrnmnis'.indexOf(q.toLowerCase()) !== -1; });
                if (nis.length) {
                    if (!first) bh += '<tr class="fg-gap"><td class="fg-gap-td" colspan="' + cols + '"></td></tr>';
                    first = false;
                    bh += '<tr class="fg-day"><td colspan="6">' + escapeHtml('Nut in Shell (Crush) · ' + nis.length + ' batch' + (nis.length === 1 ? '' : 'es')) + '</td>' +
                        '<td class="num">' + escapeHtml(fmtC(nis.reduce(function (a, o) { return a + o.bags; }, 0))) + ' bags</td>' +
                        '<td class="num">' + escapeHtml(_common.formatKg(nis.reduce(function (a, o) { return a + o.kg; }, 0))) + '</td>' +
                        (showValue ? '<td></td>' : '') + '<td></td></tr>';
                    nis.forEach(function (o) {
                        shown++;
                        bh += '<tr><td><span class="fg-code">' + escapeHtml(macBatchNo.format(o.batch)) + '</span></td><td>' + escapeHtml(supOf[o.kid] || dash) + '</td>' +
                            '<td class="fg-muted">' + dash + '</td><td class="fg-muted">no best-before</td><td class="num">' + dash + '</td><td class="num">' + dash + '</td>' +
                            '<td class="num"><b>' + escapeHtml(fmtC(o.bags)) + '</b> <span class="fg-muted fg-nis-code">bags</span></td><td class="num">' + escapeHtml(_common.formatKg(o.kg)) + '</td>' +
                            (showValue ? '<td class="num">' + dash + '</td>' : '') + '<td></td></tr>';
                    });
                }
            }
            if (!shown) bh += '<tr><td colspan="' + cols + '" class="fg-empty">Nothing matches.</td></tr>';
            bh += '</tbody>';
            $('#fgBatchTable').html(bh);
            // PV for the rows on show that have not been read yet.
            if (pvKids.length) scope.loadKernelPv(pvKids);
        },

        exportKernelGroupedCsv: function () {
            var scope = _stockManagementGrid;
            if (typeof exportUtils === 'undefined') return;
            var built = scope.buildKernelStockGroups(scope.kernelFinishedBatches || [], { soldOut: false });
            var bandName = {};
            scope.FG_BANDS.forEach(function (B) { bandName[B[0]] = B[1]; });
            var data = [];
            built.groups.forEach(function (g) {
                g.rows.forEach(function (r) {
                    var row = {
                        style: g.style, batch: macBatchNo.format(r.batch), supplier: r.supplier, best_before: r.bestBefore,
                        shelf_life_left: r.tu ? r.tu.label : '', band: bandName[r.band] || '', pv: r.pv == null ? '' : r.pv,
                        ffa: r.ffa == null ? '' : r.ffa, cartons: Math.round(r.ctn * 100) / 100, kg: Math.round(r.kg * 100) / 100
                    };
                    if (built.showValue) {
                        row.price_zar_kg = g.price == null ? '' : g.price;
                        row.value_zar = r.value == null ? '' : Math.round(r.value * 100) / 100;
                    }
                    data.push(row);
                });
            });
            if (!data.length) {
                if (typeof Swal !== 'undefined') Swal.fire('Info', 'No kernel stock on hand to download', 'info');
                return;
            }
            var cols = [{ key: 'style', label: 'Style' }, { key: 'batch', label: 'Batch' }, { key: 'supplier', label: 'Supplier' },
                { key: 'best_before', label: 'Best before' }, { key: 'shelf_life_left', label: 'Shelf life left' }, { key: 'band', label: 'Best-before band' },
                { key: 'pv', label: 'PV' }, { key: 'ffa', label: 'FFA %' }, { key: 'cartons', label: 'Cartons' }, { key: 'kg', label: 'kg' }];
            if (built.showValue) cols.push({ key: 'price_zar_kg', label: 'R/kg (excl. VAT)' }, { key: 'value_zar', label: 'Value (R, excl. VAT)' });
            exportUtils.exportToCSV(data, 'kernel-stock-by-style', cols);
        },

        /** Latest style prices for the stock value (MacView round 3). The server returns none for roles without "See costs and prices". */
        loadKernelStockPrices: function () {
            var scope = _stockManagementGrid;
            scope.kernelStockPrices = null;
            if (typeof MacPriceAccess !== 'undefined' && !MacPriceAccess.canSee()) return Promise.resolve();
            if (typeof dataFunctions === 'undefined' || typeof dataFunctions.getKernelStockPrices !== 'function') return Promise.resolve();
            return dataFunctions.getKernelStockPrices().then(function (r) {
                scope.kernelStockPrices = r && r.sees_prices ? r : null;
                if (scope.kernelFinishedBatches) scope.renderKernelStockByStyle();
            }).catch(function () { scope.kernelStockPrices = null; });
        },

        /**
         * Shell on Finished goods, as in MacView (its Shell page was folded into Finished goods: shell from washing
         * is kept here as Nut in Shell, ZRNMNIS, counted in bags). Bags on hand per batch from get_shell_overview;
         * failure or no access leaves fgShell null and nothing renders.
         */
        loadFgShell: function () {
            var scope = _stockManagementGrid;
            if (typeof dataFunctions === 'undefined' || !dataFunctions || typeof dataFunctions.getShellOverview !== 'function') return Promise.resolve();
            return dataFunctions.getShellOverview().then(function (d) {
                var by = {};
                ((d && d.batches) || []).forEach(function (x) {
                    if (x.gone || !(Number(x.left) > 0)) return;
                    var k = String(x.kernel_id || x.batch || '');
                    var o = by[k] = by[k] || { kid: x.kernel_id || null, batch: x.batch || '', bags: 0, kg: 0, day: x.day || '' };
                    o.bags += Number(x.left) || 0;
                    o.kg += Number(x.left_kg) || 0;
                    if (x.day && (!o.day || x.day < o.day)) o.day = x.day;
                });
                scope.fgShell = Object.keys(by).map(function (k) { return by[k]; }).sort(function (a, b) { return String(a.day).localeCompare(String(b.day)); });
                try { scope.renderFinishedGoods(); } catch (e) { console.warn('[Stock Management] finished goods view failed:', e && e.message); }
            }).catch(function (e) {
                console.warn('[Stock Management] shell overview unavailable:', e && e.message);
                scope.fgShell = null;
            });
        },

        /** Positive release (packed kernel still at the lab). Failure or missing RPC leaves kernelPositiveRelease null and nothing new renders. */
        loadKernelPositiveRelease: function () {
            var scope = _stockManagementGrid;
            if (typeof dataFunctions === 'undefined' || !dataFunctions || typeof dataFunctions.getKernelPositiveRelease !== 'function') return Promise.resolve();
            return dataFunctions.getKernelPositiveRelease().then(function (r) {
                scope.kernelPositiveRelease = r || null;
                if (scope.kernelPositiveRelease) scope.renderKernelStockByStyle();
            }).catch(function (e) {
                console.warn('[Stock Management] positive release unavailable:', e && e.message);
                scope.kernelPositiveRelease = null;
            });
        },

        /** Batches in positive release: at the lab, passed (waiting for release), failed or needs a decision. */
        kernelPositiveReleaseBatches: function () {
            var pr = _stockManagementGrid.kernelPositiveRelease;
            if (!pr || !Array.isArray(pr.batches)) return [];
            return pr.batches.filter(function (b) {
                return b && ['at_lab', 'passed', 'failed', 'needs_decision'].indexOf(b.state) !== -1;
            });
        },

        /** Whole cartons as "1,234", otherwise up to 2 dp as "1,234.5". */
        formatKernelCartons: function (n) {
            n = Number(n);
            if (!isFinite(n)) return '0';
            var r = Math.round(n * 100) / 100;
            var parts = String(r).split('.');
            parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
            return parts.join('.');
        },

        /** "Fri 20 Nov" from YYYY-MM-DD. */
        formatKernelShortDate: function (iso) {
            var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '');
            if (!m) return '';
            var d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
            return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getUTCDay()] + ' ' + d.getUTCDate() + ' ' +
                ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()];
        },

        /** Plain-English lab status for one positive-release batch: { text, late }. */
        kernelPositiveReleaseStatus: function (b) {
            var scope = _stockManagementGrid;
            var pr = scope.kernelPositiveRelease || {};
            var exp = pr.expected_days;
            if (b.state === 'passed') return { text: 'Lab passed \u00b7 waiting to be counted into stock', late: false };
            if (b.state === 'failed') return { text: 'Failed a lab test \u00b7 retest due', late: false };
            if (b.state === 'needs_decision') return { text: 'Failed the retest \u00b7 needs a decision', late: false };
            var text = (Number(b.test_number) > 1 ? 'Test ' + b.test_number + ' \u00b7 ' : '') + 'Day ' + (b.days_at_lab != null ? b.days_at_lab : '?') + ' of ' + (exp != null ? exp : '?');
            var late = b.is_late === true;
            if (late) {
                var n = (b.days_at_lab != null && exp != null) ? Number(b.days_at_lab) - Number(exp) : null;
                if (n != null && n > 0) text += ' \u00b7 ' + n + (n === 1 ? ' day late' : ' days late');
            } else if (b.due_on) {
                text += ' \u00b7 due ' + scope.formatKernelShortDate(b.due_on);
            }
            return { text: text, late: late };
        },

        /** Renders the summary strip and the grey Positive release rows (own tbody, so search/sort/zebra/adjust never touch them). */
        renderKernelPositiveRelease: function (onHandTotals) {
            var scope = _stockManagementGrid;
            var $body = $('#kernelStockPosRelBody');
            var $sum = $('#kernelStockPosRelSummary');
            $body.empty();
            $sum.empty().addClass('d-none');
            var list = scope.kernelPositiveReleaseBatches();
            if (!$body.length || !scope.kernelPositiveRelease || !list.length) return;
            var KG = 11.34;
            var styleKeys = KERNEL_STYLE_OPTIONS.slice();
            var prTotals = {};
            styleKeys.forEach(function (k) { prTotals[k] = 0; });
            list.forEach(function (b) {
                var c = b.cartons_by_style || {};
                styleKeys.forEach(function (k) { prTotals[k] += parseNum(c[k]); });
            });
            function sum(o) { return styleKeys.reduce(function (a, k) { return a + (Number(o[k]) || 0); }, 0); }
            var onHandCtn = sum(onHandTotals || {});
            var prCtn = sum(prTotals);
            var lateN = list.filter(function (b) { return b.state === 'at_lab' && b.is_late === true; }).length;
            var fmt = scope.formatKernelCartons;
            function tile(label, ctn, extraHtml) {
                return '<div class="ks-pr-tile"><div class="ks-pr-tile-label">' + escapeHtml(label) + '</div>' +
                    '<div class="ks-pr-tile-value">' + escapeHtml(fmt(ctn)) + ' ctn</div>' +
                    '<div class="ks-pr-tile-sub">' + escapeHtml(_common.formatKg(ctn * KG)) + ' kg' + (extraHtml || '') + '</div></div>';
            }
            var prExtra = ' \u00b7 ' + escapeHtml(list.length + (list.length === 1 ? ' batch' : ' batches')) +
                (lateN ? ' \u00b7 <span class="text-danger fw-semibold">' + escapeHtml(lateN + ' late') + '</span>' : '');
            $sum.html(tile('On hand now', onHandCtn) + tile('Positive release', prCtn, prExtra) + tile('Total available', onHandCtn + prCtn)).removeClass('d-none');

            function styleCells(vals, blank) {
                return styleKeys.map(function (k) {
                    var v = Number(vals[k]) || 0;
                    return '<td class="text-center kernel-style-col">' + (v ? escapeHtml(fmt(v)) : blank) + '</td>';
                }).join('');
            }
            var h = '<tr class="ks-pr-section"><td colspan="15">Positive release: at the lab or waiting to be counted into stock. Counted from the packing sheet; can\'t be sent to dispatch yet.</td></tr>';
            list.forEach(function (b) {
                var st = scope.kernelPositiveReleaseStatus(b);
                var grower = (b.grower_name || '').toString().trim();
                var cell = '<div class="ks-batch-no">' + escapeHtml(macBatchNo.format((b.batch_number || '').toString())) + '</div>' +
                    (grower ? '<div class="ks-batch-supplier">' + escapeHtml(grower) + '</div>' : '');
                h += '<tr class="ks-pr-row"><td class="ks-batch-td">' + cell + '</td>' + styleCells(b.cartons_by_style || {}, '\u2014') +
                    '<td colspan="4" class="small' + (st.late ? ' text-danger fw-semibold' : '') + '">' + escapeHtml(st.text) + '</td></tr>';
            });
            h += '<tr class="ks-pr-total"><td>Positive release total</td>' + styleCells(prTotals, '0') + '<td colspan="4" class="small fw-normal">At the lab or waiting to be counted</td></tr>';
            var avail = {};
            styleKeys.forEach(function (k) { avail[k] = (Number(onHandTotals && onHandTotals[k]) || 0) + prTotals[k]; });
            h += '<tr class="ks-pr-available"><td>Total available</td>' + styleCells(avail, '0') + '<td colspan="4" class="small fw-normal">On hand + positive release</td></tr>';
            $body.html(h);
        },

        /** Odd visible batch rows (first, third, ...) get the light grey band; re-run after the search hides rows. */
        applyKernelZebra: function () {
            var n = 0;
            $('#kernelStockByStyleBody tr').each(function () {
                var visible = this.style.display !== 'none';
                $(this).toggleClass('ks-zebra', visible && (n % 2 === 0));
                if (visible) n++;
            });
        },

        /**
         * "Count differed" pill: the boxes counted at transfer to stock were not what production packed
         * (migration 20261119090000). Stock already uses the counted numbers; this is the record of it.
         */
        kernelTransferDiffHtml: function (kernelId) {
            var scope = _stockManagementGrid;
            var d = scope.kernelTransferDiffs && scope.kernelTransferDiffs[String(kernelId)];
            if (!d || !Array.isArray(d.lines) || !d.lines.length) return '';
            var fmt = scope.formatKernelCartons;
            var tip = d.lines.map(function (l) {
                return 'Style ' + l.style + ': production packed ' + fmt(l.expected_cartons) + ', counted ' + fmt(l.counted_cartons) +
                    (l.note ? ' (' + l.note + ')' : '');
            });
            var who = [d.checked_by_name, d.checked_at ? String(d.checked_at).slice(0, 10) : null].filter(Boolean).join(', ');
            if (who) tip.push('Counted by ' + who);
            if (d.note) tip.push('Note: ' + d.note);
            return '<div class="ks-count-flag">' +
                '<span class="badge bg-info-subtle text-dark border" title="' + escapeHtml(tip.join('\n')).replace(/"/g, '&quot;') + '">' +
                '<i class="fas fa-clipboard-check me-1"></i>Count differed at transfer</span></div>';
        },

        /** Load the batches whose transfer count differed. Never breaks the grid: on failure the pills are absent. */
        loadKernelTransferDiffs: function () {
            var scope = _stockManagementGrid;
            if (typeof dataFunctions === 'undefined' || !dataFunctions || typeof dataFunctions.getKernelTransferDifferences !== 'function') {
                return Promise.resolve();
            }
            return dataFunctions.getKernelTransferDifferences().then(function (res) {
                var map = {};
                ((res && res.batches) || []).forEach(function (b) { map[String(b.kernel_id)] = b; });
                scope.kernelTransferDiffs = map;
                if (scope.kernelCurrentView === 'bystyle' && (scope.kernelFinishedBatches || []).length) scope.renderKernelStockByStyle();
            }).catch(function (e) { console.warn('[Stock Management] getKernelTransferDifferences failed:', e); });
        },

        /** "Count needed" pill (+ "Counted" button for people who may clear it) under a batch number. */
        kernelCountFlagHtml: function (kernelId) {
            var scope = _stockManagementGrid;
            var flags = (scope.kernelCountFlags && scope.kernelCountFlags[String(kernelId)]) || [];
            if (!flags.length) return '';
            var tip = flags.map(function (f) {
                var buyer = f.buyer_name ? ' (' + f.buyer_name + ')' : '';
                return (f.style || 'Style') + ': ' + (f.asked_cartons != null ? f.asked_cartons : '?') + ' asked, ' +
                    (f.found_cartons != null ? f.found_cartons : '?') + ' found' + buyer;
            }).join('\n');
            var canClear = typeof hasAction === 'function' && (hasAction('stock.adjust_soh') || hasAction('kernel_dispatch.pick'));
            return '<div class="ks-count-flag">' +
                '<span class="badge bg-warning text-dark" title="' + escapeHtml(tip).replace(/"/g, '&quot;') + '"><i class="fas fa-exclamation-triangle me-1"></i>Count needed</span>' +
                (canClear ? ' <button type="button" class="btn btn-outline-secondary btn-sm ks-counted-btn js-ks-counted" data-kernel-id="' + escapeHtml(String(kernelId)) + '">Counted</button>' : '') +
                '</div>';
        },

        /** Load the open "count needed" flags. Never breaks the grid: on any failure the pills are simply absent. */
        loadKernelCountFlags: function () {
            var scope = _stockManagementGrid;
            try {
                if (typeof dataFunctions === 'undefined' || !dataFunctions || typeof dataFunctions.getKernelStockCountFlags !== 'function') {
                    return Promise.resolve();
                }
                return Promise.resolve(dataFunctions.getKernelStockCountFlags()).then(function (res) {
                    var map = {};
                    if (res && res.success && Array.isArray(res.flags)) {
                        res.flags.forEach(function (f) {
                            var k = String(f.kernel_id);
                            (map[k] = map[k] || []).push(f);
                        });
                    }
                    scope.kernelCountFlags = map;
                    if (scope.kernelCurrentView === 'bystyle' && (scope.kernelFinishedBatches || []).length) scope.renderKernelStockByStyle();
                }).catch(function (e) { console.warn('[Stock Management] getKernelStockCountFlags failed:', e); });
            } catch (e) {
                console.warn('[Stock Management] getKernelStockCountFlags failed:', e);
                return Promise.resolve();
            }
        },

        markKernelBatchCounted: function (kernelId) {
            var scope = _stockManagementGrid;
            try {
                if (!kernelId || typeof dataFunctions === 'undefined' || !dataFunctions || typeof dataFunctions.clearKernelStockCountFlags !== 'function') return;
                Promise.resolve(dataFunctions.clearKernelStockCountFlags(kernelId, null, null)).then(function () {
                    return scope.loadKernelCountFlags();
                }).catch(function (e) { console.warn('[Stock Management] clearKernelStockCountFlags failed:', e); });
            } catch (e) {
                console.warn('[Stock Management] clearKernelStockCountFlags failed:', e);
            }
        },

        toggleKernelView: function (view) {
            var scope = _stockManagementGrid;
            scope.kernelCurrentView = view;
            var byStylePanel = document.getElementById('ksByStylePanel');
            var weeklyPanel = document.getElementById('ksWeeklyPanel');
            var overviewPanel = document.getElementById('ksOverviewPanel');
            if (byStylePanel) byStylePanel.style.display = (view === 'bystyle') ? '' : 'none';
            if (weeklyPanel) weeklyPanel.style.display = (view === 'weekly') ? '' : 'none';
            if (overviewPanel) overviewPanel.style.display = (view === 'overview') ? '' : 'none';
            $('#ksViewByStyle').toggleClass('active', view === 'bystyle');
            $('#ksMoreViewsBtn').toggleClass('active', view === 'weekly' || view === 'overview');
            if (view === 'weekly') scope.renderKernelWeekly();
            if (view === 'overview') scope.renderKernelOverview();
        },

        renderKernelWeekly: function () {
            var scope = _stockManagementGrid;
            var tbody = document.getElementById('ksWeeklyTableBody');
            var totalHeader = document.getElementById('ksWeeklyTotalHeader');
            if (!tbody) return;
            var modeEl = document.getElementById('ksWeeklyViewMode');
            var mode = (modeEl && modeEl.value) || scope.kernelWeeklyMode || 'in';
            scope.kernelWeeklyMode = mode;
            if (totalHeader) totalHeader.textContent = mode === 'out' ? 'Total out (kg)' : 'Total in (kg)';

            var styleKeys = ['SP', '0', '1', '1S', '4L', '5', '6', '7/8', 'Butter High Oil', 'Butter Low Oil'];
            var colspan = styleKeys.length + 2;

            if (mode === 'out') {
                if (scope.kernelDispatchOrdersWithLines === null) {
                    tbody.innerHTML = '<tr><td colspan="' + colspan + '" class="text-center text-muted py-4">Loading…</td></tr>';
                    scope.loadKernelDispatchOrdersWithLines().then(function () { scope.renderKernelWeekly(); });
                    return;
                }
                var byWeek = {};
                function ensureWeekOut(key) {
                    if (!byWeek[key]) {
                        byWeek[key] = { stockOut: 0, byStyleOut: {} };
                        styleKeys.forEach(function (k) { byWeek[key].byStyleOut[k] = 0; });
                    }
                }
                (scope.kernelDispatchOrdersWithLines || []).forEach(function (item) {
                    var order = item.order;
                    var lines = item.lines || [];
                    var dt = order && order.dispatched_at;
                    if (!dt) return;
                    var key = getIsoWeekKey(dt);
                    if (!key) return;
                    ensureWeekOut(key);
                    lines.forEach(function (line) {
                        var style = line.style != null ? String(line.style) : '';
                        var kg = (line.quantity_kg != null) ? (typeof line.quantity_kg === 'number' ? line.quantity_kg : parseFloat(line.quantity_kg)) : 0;
                        if (isNaN(kg)) kg = 0;
                        if (!byWeek[key].byStyleOut[style]) byWeek[key].byStyleOut[style] = 0;
                        byWeek[key].byStyleOut[style] += kg;
                        byWeek[key].stockOut += kg;
                    });
                });
                var weeks = Object.keys(byWeek).sort();
                var rows = weeks.length === 0
                    ? '<tr><td colspan="' + colspan + '" class="text-center text-muted py-4">No data. Dispatch orders (with dispatched date) show weekly out by style.</td></tr>'
                    : weeks.map(function (key) {
                        var v = byWeek[key];
                        var cells = ['<td>' + escapeHtml(key) + '</td>'];
                        styleKeys.forEach(function (sk) {
                            var val = (v.byStyleOut && v.byStyleOut[sk] != null && v.byStyleOut[sk] > 0)
                                ? _common.formatKg(v.byStyleOut[sk])
                                : '—';
                            var wkTitle = escapeHtml(kernelStyleWeeklyCellTitle(sk)).replace(/"/g, '&quot;');
                            cells.push('<td class="text-end kernel-style-col" title="' + wkTitle + '">' + escapeHtml(String(val)) + '</td>');
                        });
                        var totalOut = (v.stockOut != null && !isNaN(v.stockOut)) ? _common.formatKg(v.stockOut) : '—';
                        cells.push('<td class="text-end fw-bold">' + escapeHtml(String(totalOut)) + '</td>');
                        return '<tr>' + cells.join('') + '</tr>';
                    }).join('');
                tbody.innerHTML = rows;
                return;
            }

            var byWeek = {};
            function ensureWeek(key) {
                if (!byWeek[key]) {
                    byWeek[key] = { stockIn: 0, byStyleIn: {} };
                    styleKeys.forEach(function (k) { byWeek[key].byStyleIn[k] = 0; });
                }
            }
            (scope.kernelFinishedBatches || []).forEach(function (b) {
                var dt = b.production_finished_at || b.updated_at || b.created_at;
                if (!dt) return;
                var key = getIsoWeekKey(dt);
                if (!key) return;
                ensureWeek(key);
                var yieldObj = kernelStyleMapFromBatch(b, 'yield_by_style');
                styleKeys.forEach(function (styleKey) {
                    var v = yieldObj[styleKey];
                    var kg = (v != null && v !== '') ? (typeof v === 'number' ? v : parseFloat(v)) : 0;
                    if (!isNaN(kg)) {
                        byWeek[key].byStyleIn[styleKey] += kg;
                        byWeek[key].stockIn += kg;
                    }
                });
            });
            var weeks = Object.keys(byWeek).sort();
            var rows = weeks.length === 0
                ? '<tr><td colspan="' + colspan + '" class="text-center text-muted py-4">No data. Release batches to stock from Production to see weekly in by style.</td></tr>'
                : weeks.map(function (key) {
                    var v = byWeek[key];
                    var cells = ['<td>' + escapeHtml(key) + '</td>'];
                    styleKeys.forEach(function (sk) {
                        var val = (v.byStyleIn && v.byStyleIn[sk] != null && v.byStyleIn[sk] > 0)
                            ? _common.formatKg(v.byStyleIn[sk])
                            : '—';
                        var wkTitle = escapeHtml(kernelStyleWeeklyCellTitle(sk)).replace(/"/g, '&quot;');
                        cells.push('<td class="text-end kernel-style-col" title="' + wkTitle + '">' + escapeHtml(String(val)) + '</td>');
                    });
                    var totalIn = (v.stockIn != null && !isNaN(v.stockIn)) ? _common.formatKg(v.stockIn) : '—';
                    cells.push('<td class="text-end fw-bold">' + escapeHtml(String(totalIn)) + '</td>');
                    return '<tr>' + cells.join('') + '</tr>';
                }).join('');
            tbody.innerHTML = rows;
        },

        renderKernelOverview: function () {
            var scope = _stockManagementGrid;
            var tbody = document.getElementById('ksOverviewTableBody');
            if (!tbody) return;
            var styleKeys = ['SP', '0', '1', '1S', '4L', '5', '6', '7/8', 'Butter High Oil', 'Butter Low Oil'];
            var byStyle = {};
            styleKeys.forEach(function (k) { byStyle[k] = 0; });
            (scope.kernelFinishedBatches || []).forEach(function (b) {
                var cells = getKernelStyleCellsForDisplay(b);
                styleKeys.forEach(function (k) {
                    var v = cells[k];
                    if (v != null && v !== '') byStyle[k] += (typeof v === 'number' ? v : parseFloat(v)) || 0;
                });
            });
            var rows = styleKeys.map(function (k) {
                var total = byStyle[k];
                var amount = (total != null && !isNaN(total)) ? _common.formatKg(total) : '—';
                var ovTitle = escapeHtml((KERNEL_STYLE_DESCRIPTION[k] || k) + '. Total remaining cartons (all batches).').replace(/"/g, '&quot;');
                return '<tr><td class="kernel-style-col" title="' + ovTitle + '">' + escapeHtml(k) + '</td><td class="text-end">' + escapeHtml(String(amount)) + '</td></tr>';
            }).join('');
            tbody.innerHTML = rows || '<tr><td colspan="2" class="text-center text-muted py-4">No data.</td></tr>';
        },

        confirmAndReleaseBatchToProduction: function (kernelId, batchNumber) {
            var scope = _stockManagementGrid;
            kernelId = kernelId != null ? String(kernelId).trim() : '';
            batchNumber = batchNumber != null ? String(batchNumber).trim() : '';
            if (!kernelId && !batchNumber) return;
            if (typeof Swal === 'undefined') {
                scope.releaseBatchToProduction(kernelId, batchNumber);
                return;
            }
            Swal.fire({
                title: 'Send back to Production?',
                text: 'This batch will reappear in the Production queue. You can then correct or update production data.',
                icon: 'question',
                showCancelButton: true,
                confirmButtonText: 'Yes, send back',
                cancelButtonText: 'Cancel'
            }).then(function (result) {
                if (result && result.isConfirmed) scope.releaseBatchToProduction(kernelId, batchNumber);
            });
        },

        promptAdjustKernelStockCell: function (batch, style) {
            var scope = _stockManagementGrid;
            if (!batch || !kernelIdFromBatch(batch)) {
                if (typeof Swal !== 'undefined') Swal.fire('Error', 'Kernel batch not found. Refresh and try again.', 'error');
                else window.alert('Kernel batch not found. Refresh and try again.');
                return;
            }
            if (typeof Swal === 'undefined') {
                scope.promptAdjustKernelStockCellWithNativePrompt(batch, style);
                return;
            }
            var titleBatch = escapeHtml(macBatchNo.format(batch.batch_number || 'Kernel batch'));
            Swal.fire({
                title: 'Adjust Stock',
                html:
                    '<div class="text-start">' +
                    '<div class="small text-muted mb-2">Batch: <strong>' + titleBatch + '</strong></div>' +
                    '<div class="small text-muted mb-2">Style: <strong>' + escapeHtml(style) + '</strong></div>' +
                    '<label class="form-label">Type <code>+</code> or <code>-</code></label>' +
                    '<input id="swalAdjustKernelSign" type="text" class="form-control mb-2" maxlength="1" placeholder="+ or -">' +
                    '<label class="form-label">Value captured</label>' +
                    '<input id="swalAdjustKernelValue" type="number" class="form-control mb-2" step="0.01" min="0" value="0">' +
                    '<label class="form-label">Unit</label>' +
                    '<select id="swalAdjustKernelUnit" class="form-select mb-2">' +
                    '<option value="cartons">Boxes (cartons)</option>' +
                    '<option value="kg">Kg</option>' +
                    '</select>' +
                    '<div id="swalAdjustKernelCalc" class="small text-muted mb-2">Calculated boxes: 0.00 ct (kg: 0.00)</div>' +
                    '<label class="form-label">Reason</label>' +
                    '<input id="swalAdjustKernelReason" type="text" class="form-control" maxlength="250" placeholder="Optional note">' +
                    '</div>',
                focusConfirm: false,
                showCancelButton: true,
                confirmButtonText: 'Save adjustment',
                didOpen: function () {
                    var signEl = document.getElementById('swalAdjustKernelSign');
                    var valueEl = document.getElementById('swalAdjustKernelValue');
                    var unitEl = document.getElementById('swalAdjustKernelUnit');
                    var calcEl = document.getElementById('swalAdjustKernelCalc');
                    var refreshCalc = function () {
                        if (!calcEl || !valueEl || !unitEl) return;
                        var v = parseNum(valueEl.value);
                        var unit = unitEl.value || 'cartons';
                        var sign = (signEl && signEl.value === '-') ? -1 : 1;
                        var cartons = unit === 'kg'
                            ? (v / KERNEL_KG_PER_CARTON)
                            : v;
                        var kg = unit === 'kg'
                            ? v
                            : (v * KERNEL_KG_PER_CARTON);
                        cartons = Math.round(cartons * 100) / 100;
                        kg = Math.round(kg * 100) / 100;
                        var prefix = sign < 0 ? '-' : '+';
                        calcEl.textContent = 'Calculated boxes: ' + prefix + cartons.toFixed(2) + ' ct (kg: ' + prefix + kg.toFixed(2) + ')';
                    };
                    if (signEl) signEl.addEventListener('input', refreshCalc);
                    if (valueEl) valueEl.addEventListener('input', refreshCalc);
                    if (unitEl) unitEl.addEventListener('change', refreshCalc);
                    refreshCalc();
                },
                preConfirm: function () {
                    var signInput = (document.getElementById('swalAdjustKernelSign').value || '').trim();
                    var valueAbs = parseNum(document.getElementById('swalAdjustKernelValue').value);
                    var unit = (document.getElementById('swalAdjustKernelUnit').value || 'cartons').trim().toLowerCase();
                    var reason = document.getElementById('swalAdjustKernelReason').value || null;
                    if (signInput !== '+' && signInput !== '-') {
                        Swal.showValidationMessage('Type + or - to show whether stock must increase or decrease.');
                        return false;
                    }
                    if (unit !== 'cartons' && unit !== 'kg') {
                        Swal.showValidationMessage('Choose a valid unit.');
                        return false;
                    }
                    if (valueAbs === 0) {
                        Swal.showValidationMessage('Enter a non-zero adjustment value.');
                        return false;
                    }
                    var sign = signInput === '-' ? -1 : 1;
                    var cartonsAbs = unit === 'kg'
                        ? (valueAbs / KERNEL_KG_PER_CARTON)
                        : valueAbs;
                    var qtyAbs = unit === 'kg'
                        ? valueAbs
                        : (valueAbs * KERNEL_KG_PER_CARTON);
                    cartonsAbs = Math.round(cartonsAbs * 100) / 100;
                    qtyAbs = Math.round(qtyAbs * 100) / 100;
                    return {
                        style: style,
                        qtyDelta: sign * qtyAbs,
                        cartonsDelta: sign * cartonsAbs,
                        reason: reason
                    };
                }
            }).then(function (result) {
                if (!result || !result.isConfirmed || !result.value) return;
                scope.saveKernelStockAdjustment(batch, result.value);
            });
        },

        promptAdjustKernelStockCellWithNativePrompt: function (batch, style) {
            var scope = _stockManagementGrid;
            var bn = macBatchNo.format(batch.batch_number || 'batch');
            var sign = (window.prompt('Batch ' + bn + ', style ' + style + ' — type + or -', '+') || '').trim();
            if (sign !== '+' && sign !== '-') return;
            var unit = (window.prompt('Unit? Type cartons or kg', 'cartons') || 'cartons').trim().toLowerCase();
            if (unit !== 'cartons' && unit !== 'kg') return;
            var valueStr = window.prompt('Value to change (number only)', '0');
            var valueAbs = valueStr === '' || valueStr == null ? 0 : parseFloat(valueStr);
            if (isNaN(valueAbs) || valueAbs < 0) {
                window.alert('Invalid adjustment value');
                return;
            }
            if (valueAbs === 0) {
                window.alert('Enter a non-zero adjustment value');
                return;
            }
            var mult = sign === '-' ? -1 : 1;
            var cartonsAbs = unit === 'kg' ? (valueAbs / KERNEL_KG_PER_CARTON) : valueAbs;
            var qtyAbs = unit === 'kg' ? valueAbs : (valueAbs * KERNEL_KG_PER_CARTON);
            cartonsAbs = Math.round(cartonsAbs * 100) / 100;
            qtyAbs = Math.round(qtyAbs * 100) / 100;
            scope.saveKernelStockAdjustment(batch, {
                style: style,
                qtyDelta: mult * qtyAbs,
                cartonsDelta: mult * cartonsAbs,
                reason: null
            });
        },

        saveKernelStockAdjustment: function (batch, adjustment) {
            var scope = _stockManagementGrid;
            var kernelId = kernelIdFromBatch(batch);
            if (!kernelId) {
                if (typeof Swal !== 'undefined') Swal.fire('Error', 'Missing kernel id for this batch. Refresh and try again.', 'error');
                else window.alert('Missing kernel id for this batch. Refresh and try again.');
                return;
            }
            var df = (typeof _dataFunctions !== 'undefined' && _dataFunctions && _dataFunctions.adjustKernelStockOnHand)
                ? _dataFunctions
                : (typeof dataFunctions !== 'undefined' && dataFunctions ? dataFunctions : null);
            if (!df || !df.adjustKernelStockOnHand) {
                if (typeof Swal !== 'undefined') Swal.fire('Error', 'Kernel stock adjustment is not available. Please refresh.', 'error');
                else window.alert('Kernel stock adjustment is not available. Please refresh.');
                return;
            }
            df.adjustKernelStockOnHand(kernelId, adjustment).then(function (result) {
                var r = result;
                if (r && r.data !== undefined) r = r.data;
                if (typeof r === 'string') {
                    try { r = JSON.parse(r); } catch (e) { r = result; }
                }
                if (!r || typeof r !== 'object') throw new Error('No response from server');
                if (r.success === false || r.Success === false) throw new Error(r.error || r.Error || 'Failed to adjust stock');
                if (r.success !== true && r.Success !== true) {
                    throw new Error(r.error || r.Error || 'Stock adjustment did not succeed');
                }
                if (typeof Swal !== 'undefined') {
                    Swal.fire({
                        icon: 'success',
                        title: 'Stock adjusted',
                        text: macBatchNo.format(batch.batch_number || 'Batch') + ' was updated.',
                        timer: 1800,
                        showConfirmButton: false
                    });
                } else window.alert('Stock adjusted for ' + macBatchNo.format(batch.batch_number || 'batch'));
                // The adjustment is the count: clear any "count needed" flag for this batch and style.
                try {
                    var cdf = (typeof dataFunctions !== 'undefined' && dataFunctions) ? dataFunctions : df;
                    if (cdf && typeof cdf.clearKernelStockCountFlags === 'function' && adjustment && adjustment.style) {
                        Promise.resolve(cdf.clearKernelStockCountFlags(kernelId, adjustment.style)).then(function () {
                            scope.loadKernelCountFlags();
            scope.loadKernelTransferDiffs();
                        }).catch(function (ec) { console.warn('[Stock Management] clearKernelStockCountFlags failed:', ec); });
                    }
                } catch (ecf) { console.warn('[Stock Management] clearKernelStockCountFlags failed:', ecf); }
                scope.loadKernelBatches(true);
            }).catch(function (e) {
                console.error('[Stock Management] saveKernelStockAdjustment failed:', e);
                if (typeof Swal !== 'undefined') Swal.fire('Error', e.message || 'Failed to adjust stock', 'error');
                else window.alert(e.message || 'Failed to adjust stock');
            });
        },

        releaseBatchToProduction: function (kernelId, batchNumber) {
            var scope = _stockManagementGrid;
            kernelId = kernelId != null ? String(kernelId).trim() : '';
            batchNumber = batchNumber != null ? String(batchNumber).trim() : '';
            if (!kernelId && !batchNumber) return;
            var row = null;
            if (kernelId || batchNumber) {
                row = (scope.kernelFinishedBatches || []).find(function (b) {
                    return (kernelId && kernelIdFromBatch(b) === kernelId) ||
                        (batchNumber && batchNumberFromBatch(b) === batchNumber);
                }) || null;
            }
            if (row) {
                if (!kernelId) kernelId = kernelIdFromBatch(row);
                if (!batchNumber) batchNumber = batchNumberFromBatch(row);
            }
            var df = (typeof _dataFunctions !== 'undefined' && _dataFunctions) ? _dataFunctions : dataFunctions;
            var call = df && df.returnKernelFromStockToProduction
                ? df.returnKernelFromStockToProduction(kernelId || null, null, {
                    batchNumber: batchNumber || null,
                    gridRow: row || null
                })
                : Promise.reject(new Error('returnKernelFromStockToProduction is not available — apply migration return_kernel_from_stock_to_production.'));
            call.then(function (result) {
                if (result && result.success !== false) {
                    var already = result.already_in_production === true;
                    scope.kernelFinishedBatches = (scope.kernelFinishedBatches || []).filter(function (b) {
                        if (kernelId && kernelIdFromBatch(b) === kernelId) return false;
                        if (batchNumber && batchNumberFromBatch(b) === batchNumber) return false;
                        return true;
                    });
                    scope.renderKernelBatches();
                    if (typeof Swal !== 'undefined') {
                        Swal.fire({
                            icon: 'success',
                            title: already ? 'Already on production board' : 'Sent back to production',
                            text: already
                                ? 'This batch is already in the Production queue. Open the job card there and press Jobcard approved when ready.'
                                : 'Batch is on Production (QA). Open the job card, confirm style quantities, then press Jobcard approved.',
                            timer: 3200,
                            showConfirmButton: false
                        });
                    }
                    scope.loadKernelBatches(true);
                } else {
                    throw new Error((result && result.error) ? result.error : 'Update failed');
                }
            }).catch(function (e) {
                console.error('[Stock Management] releaseBatchToProduction failed:', e);
                var msg = (e && e.message) ? String(e.message) : 'Failed to send batch back to production';
                if (msg.indexOf('not found or inactive') >= 0) {
                    msg = 'This batch could not be found in kernel stock (it may be inactive or removed). Press Ctrl+F5 to refresh, then try again. Batch: '
                        + (batchNumber || kernelId || '?');
                }
                if (typeof Swal !== 'undefined') Swal.fire('Error', msg, 'error');
            });
        },

        loadStockItems: function (forceRefresh) {
            var scope = _stockManagementGrid;
            if (typeof dataFunctions === 'undefined' || !dataFunctions || typeof dataFunctions.getStockItems !== 'function') {
                console.warn('[Stock Management] dataFunctions not available, skipping load');
                return;
            }
            dataFunctions.getStockItems(null, forceRefresh).catch(function (error) {
                var msg = (error && error.message) ? String(error.message) : String(error || '');
                if (msg.indexOf('stock_items') !== -1 || msg.toLowerCase().indexOf('does not exist') !== -1) {
                    console.warn('[Stock Management] Generic stock list unavailable (stock_items not in database). Using empty list.');
                } else {
                    console.error('[Stock Management] Error loading stock items:', error);
                }
                return [];
            }).then(function (items) {
                scope.stockItems = items || [];
                scope.filteredStockItems = scope.stockItems;
                scope.renderStockItems();
            });
        },

        renderStockItems: function () {
            var scope = _stockManagementGrid;
            var tbody = $('#stockTableBody');
            tbody.empty();
            if (scope.filteredStockItems.length === 0) {
                if (scope.stockItems.length === 0) {
                    tbody.html('<tr><td colspan="8" class="text-center text-muted py-4"><i class="fas fa-info-circle me-2"></i>No stock items found. Click "New Stock Item" to create one.</td></tr>');
                } else {
                    tbody.html('<tr><td colspan="8" class="text-center text-muted py-4"><i class="fas fa-filter me-2"></i>No stock items match your search criteria. Try adjusting your filters.</td></tr>');
                }
                return;
            }
            scope.filteredStockItems.forEach(function (item) {
                var statusClass = item.status === 'available' ? 'bg-success' : item.status === 'reserved' ? 'bg-warning' : 'bg-secondary';
                var row = '<tr><td>' + (item.stock_number || 'N/A') + '</td><td>' + (item.product_type || 'N/A') + '</td><td>' + (item.style || 'N/A') + '</td><td>' + (macBatchNo.format(item.batch_number) || 'N/A') + '</td><td>' + (_common.formatKg(item.quantity_kg) || '0.00') + '</td><td>' + (item.location || 'N/A') + '</td><td><span class="badge ' + statusClass + '">' + (item.status || 'N/A') + '</span></td><td class="mac-table-actions-col">' + MacTableActions.render({
                    items: [{ label: 'View', className: '', icon: 'fas fa-eye', attrs: { 'data-view-item': item.id || '' } }]
                }) + '</td></tr>';
                tbody.append(row);
            });
            MacTableActions.init(document.getElementById('stockTable'));
        },

        viewItem: function (itemId) {
            if (typeof Swal !== 'undefined') Swal.fire('Info', 'Stock item details coming soon', 'info');
        },

        getOilFilters: function () {
            var el = function (id) { return document.getElementById(id); };
            return {
                location_code: null,
                stock_category: null,
                status: null,
                search: el('oilSearchInput') ? el('oilSearchInput').value || null : null,
                limit: 2000,
                offset: 0
            };
        },

        /** Split ledger rows: protein powder vs everything else (oil). Prefer grade + batch prefix so long ingredient text does not mis-route oil lots. */
        isProteinPowderLot: function (l) {
            if (!l) return false;
            var bn = (l.batch_number && String(l.batch_number)) || '';
            if (bn.indexOf('PP-') === 0) return true;
            var g = (l.grade && String(l.grade).toLowerCase().trim()) || '';
            if (g === 'protein powder' || g.indexOf('protein powder') === 0) return true;
            return false;
        },

        loadOilLotsAndSummary: function (forceRefresh) {
            var scope = _stockManagementGrid;
            if (typeof dataFunctions === 'undefined' || !dataFunctions || typeof dataFunctions.getOilStockLots !== 'function') {
                console.warn('[Stock Management] Oil stock functions not available yet');
                return;
            }
            var filters = scope.getOilFilters();
            dataFunctions.getOilStockLots(filters, null, forceRefresh).catch(function (e) {
                console.error('[Stock Management] getOilStockLots error:', e);
                return [];
            }).then(function (lots) {
                scope.oilLots = Array.isArray(lots) ? lots : (lots && lots.data ? lots.data : []);
                if (scope.oilCurrentView === 'weekly') scope.renderOilWeekly();
                if (scope.oilCurrentView === 'overview') scope.renderOilOverview();
                scope.renderOilStockTables();
                // Oil / protein alerts belong to the oil page; the kernel page keeps this table hidden and must not evaluate them.
                var st = document.getElementById('filterStockStream');
                if (!st || st.value !== 'kernel') scope.runStockAlertEvaluation('oil');
            });
        },

        runStockAlertEvaluation: function (stream) {
            if (typeof StockAlertsShared === 'undefined') return;
            var scope = _stockManagementGrid;
            // Kernel page: wait until the real kernel stock and the shell lots are both in, so one evaluation (and one
            // snapshot) goes out with real quantities instead of one per load with placeholder zeros.
            if (stream === 'kernel' && !(scope.kernelStockLoaded && scope.shellLotsLoaded)) return;
            var obs = [];
            if (stream === 'kernel' || !stream) {
                obs = obs.concat(StockAlertsShared.collectFromKernelBatches(scope.kernelFinishedBatches, KERNEL_STYLE_OPTIONS));
            }
            if (stream === 'oil' || !stream) {
                obs = obs.concat(StockAlertsShared.collectFromOilLots(scope.oilLots));
            }
            // Shell lots belong to the kernel page only; the oil page must not send them.
            if (stream === 'kernel' && scope.shellLots && scope.shellLots.length) {
                obs = obs.concat(StockAlertsShared.collectFromShellLots(scope.shellLots));
            }
            StockAlertsShared.evaluateObservations(obs).then(function (res) {
                if (res && res.raised > 0 && typeof window.refreshNotificationsBadge === 'function') {
                    window.refreshNotificationsBadge();
                }
            });
            if (stream === 'kernel' && scope.kernelFinishedBatches) {
                var totalSoh = 0;
                (scope.kernelFinishedBatches || []).forEach(function (b) { totalSoh += totalKgFromRemaining(b); });
                StockAlertsShared.captureAccuracySnapshot(totalSoh, 0, 0, 'kernel');
            }
        },

        loadShellLots: function () {
            var scope = _stockManagementGrid;
            if (!dataFunctions || !dataFunctions.getShellStockLots) return Promise.resolve();
            return dataFunctions.getShellStockLots().then(function (lots) {
                scope.shellLots = Array.isArray(lots) ? lots : [];
                scope.shellLotsLoaded = true;
                scope.renderShellLots();
                scope.runStockAlertEvaluation('kernel');
            }).catch(function (e) {
                console.warn('[Stock Management] loadShellLots failed:', e);
                scope.shellLots = [];
                scope.shellLotsLoaded = true;
                scope.renderShellLots();
                scope.runStockAlertEvaluation('kernel');
            });
        },

        renderShellLots: function () {
            var tbody = document.getElementById('shellStockLotsBody');
            if (!tbody) return;
            var lots = _stockManagementGrid.shellLots || [];
            if (!lots.length) {
                tbody.innerHTML = '<tr><td colspan="5" class="text-center text-muted py-3">No shell waste lots yet.</td></tr>';
                return;
            }
            tbody.innerHTML = lots.map(function (l) {
                var shellId = l.id || '';
                return '<tr data-shell-id="' + escapeHtml(shellId) + '">' +
                    '<td>' + escapeHtml(l.lot_number || '') + '</td>' +
                    '<td>' + escapeHtml(macBatchNo.format(l.source_batch_number || '')) + '</td>' +
                    '<td class="text-end">' + (l.quantity_kg != null ? _common.formatKg(l.quantity_kg) : '0.00') + '</td>' +
                    '<td>' + escapeHtml(l.status || '') + '</td>' +
                    '<td class="mac-table-actions-col">' + MacTableActions.render({
                        id: 'shellActions' + shellId,
                        items: [
                            { label: 'Movement history', className: 'js-shell-lot-movements', icon: 'fas fa-clock-rotate-left', dataAttrs: { 'shell-id': shellId } },
                            { label: 'Dispatch', className: 'js-dispatch-shell-lot', icon: 'fas fa-truck', dataAttrs: { 'shell-id': shellId, 'action-perm': 'stock.shell.manage' } },
                            { label: 'Edit', className: 'js-edit-shell-lot', icon: 'fas fa-edit', dataAttrs: { 'shell-id': shellId, 'action-perm': 'stock.shell.manage' } },
                            { label: 'Delete', className: 'js-delete-shell-lot', danger: true, icon: 'fas fa-trash', dataAttrs: { 'shell-id': shellId, 'action-perm': 'stock.shell.manage' } }
                        ]
                    }) + '</td></tr>';
            }).join('');
            MacTableActions.init(document.getElementById('shellWasteStockCard'));
        },

        promptUpsertShellLot: function (existing) {
            var scope = _stockManagementGrid;
            if (typeof hasAction === 'function' && !hasAction('stock.shell.manage')) {
                Swal.fire('Not permitted', 'You do not have permission to manage shell waste stock.', 'warning');
                return;
            }
            if (!dataFunctions || !dataFunctions.upsertShellStockLot) return;
            Swal.fire({
                title: existing ? 'Edit shell lot' : 'Add shell lot',
                width: 480,
                html: [
                    '<style>',
                    '.mac-form{text-align:left;display:grid;gap:.85rem;margin:.35rem 0 0;}',
                    '.mac-form .row2{display:grid;grid-template-columns:1fr 1fr;gap:.85rem;}',
                    '@media(max-width:420px){.mac-form .row2{grid-template-columns:1fr;}}',
                    '.mac-form label{display:block;font-size:.78rem;font-weight:600;color:var(--mac-text);margin:0 0 .3rem;}',
                    '.mac-form .mac-input,.mac-form .mac-select{width:100%;box-sizing:border-box;padding:.5rem .7rem;border:1px solid var(--mac-border);border-radius:var(--mac-radius-md,8px);font-size:.95rem;background:var(--mac-bg-secondary);color:var(--mac-text);}',
                    '.mac-form .mac-input:focus,.mac-form .mac-select:focus{outline:none;border-color:var(--mac-green);box-shadow:0 0 0 3px var(--mac-green-light);}',
                    '.mac-form .hint{font-size:.74rem;color:var(--mac-text-tertiary);margin:.28rem 0 0;}',
                    '</style>',
                    '<div class="mac-form">',
                    '<div>',
                    '<label for="swalShellLotNumber">Lot number</label>',
                    '<input id="swalShellLotNumber" class="mac-input" placeholder="Leave blank to auto-generate" value="' + escapeHtml(existing && existing.lot_number ? existing.lot_number : '') + '">',
                    '<div class="hint">A lot number is generated automatically if you leave this blank.</div>',
                    '</div>',
                    '<div>',
                    '<label for="swalShellSourceBatch">Source kernel batch</label>',
                    '<input id="swalShellSourceBatch" class="mac-input" placeholder="e.g. BN 63.26.20" value="' + escapeHtml(existing && existing.source_batch_number ? macBatchNo.format(existing.source_batch_number) : '') + '">',
                    '</div>',
                    '<div class="row2">',
                    '<div>',
                    '<label for="swalShellQty">Quantity (kg)</label>',
                    '<input id="swalShellQty" type="text" inputmode="decimal" class="mac-input js-kg-input" placeholder="0" value="' + (existing && existing.quantity_kg != null ? _common.formatKg(existing.quantity_kg) : '') + '">',
                    '</div>',
                    '<div>',
                    '<label for="swalShellStatus">Status</label>',
                    '<select id="swalShellStatus" class="mac-select"><option value="in_stock">In stock</option><option value="dispatched">Dispatched</option><option value="written_off">Written off</option></select>',
                    '</div>',
                    '</div>',
                    '</div>'
                ].join(''),
                didOpen: function () {
                    if (existing && existing.status) {
                        var sel = document.getElementById('swalShellStatus');
                        if (sel) sel.value = existing.status;
                    }
                },
                showCancelButton: true,
                confirmButtonText: 'Save',
                preConfirm: function () {
                    return {
                        id: existing ? existing.id : null,
                        lot_number: (document.getElementById('swalShellLotNumber').value || '').trim(),
                        source_batch_number: macBatchNo.toStored((document.getElementById('swalShellSourceBatch').value || '').trim()),
                        quantity_kg: _common.parseKg(document.getElementById('swalShellQty').value) || 0,
                        status: document.getElementById('swalShellStatus').value || 'in_stock'
                    };
                }
            }).then(function (result) {
                if (!result.isConfirmed) return;
                dataFunctions.upsertShellStockLot(result.value).then(function () {
                    scope.loadShellLots();
                    Swal.fire('Saved', 'Shell lot updated.', 'success');
                }).catch(function (e) {
                    Swal.fire('Error', e.message || 'Save failed', 'error');
                });
            });
        },

        toggleOilView: function (view) {
            var scope = _stockManagementGrid;
            scope.oilCurrentView = view;
            var byStock = document.getElementById('osByStockPanel');
            var weekly = document.getElementById('osWeeklyPanel');
            var overview = document.getElementById('osOverviewPanel');
            if (byStock) byStock.style.display = (view === 'bystock') ? '' : 'none';
            if (weekly) weekly.style.display = (view === 'weekly') ? '' : 'none';
            if (overview) overview.style.display = (view === 'overview') ? '' : 'none';
            $('#osViewByStock').toggleClass('active', view === 'bystock');
            $('#osMoreViewsBtn').toggleClass('active', view === 'weekly' || view === 'overview');
            if (view === 'weekly') scope.renderOilWeekly();
            if (view === 'overview') scope.renderOilOverview();
            if (view === 'bystock') scope.renderOilStockTables();
        },

        loadOilDispatchOrdersWithLines: function () {
            var scope = _stockManagementGrid;
            var df = (typeof dataFunctions !== 'undefined' && dataFunctions && dataFunctions.getOilDispatchOrders) ? dataFunctions : null;
            if (!df) return Promise.resolve();
            return df.getOilDispatchOrders(null, true, 500).then(function (orders) {
                var dispatched = (orders || []).filter(function (o) { return o.dispatched_at; });
                if (dispatched.length === 0) {
                    scope.oilDispatchOrdersWithLines = [];
                    return;
                }
                return Promise.all(dispatched.map(function (o) { return df.getOilDispatchOrder(o.id); })).then(function (results) {
                    scope.oilDispatchOrdersWithLines = (results || []).filter(function (r) {
                        return r && r.order && Array.isArray(r.lines);
                    });
                });
            }).catch(function (e) {
                console.error('[Stock Management] loadOilDispatchOrdersWithLines failed:', e);
                scope.oilDispatchOrdersWithLines = [];
            });
        },

        /** Dispatch line: classify as protein (powder) vs oil for weekly out. */
        _oilDispatchLineIsProtein: function (line) {
            var st = (line.style && String(line.style).toLowerCase()) || '';
            var bn = (line.batch_number && String(line.batch_number)) || '';
            if (st.indexOf('protein') !== -1) return true;
            if (bn.indexOf('PP-') === 0) return true;
            return false;
        },

        renderOilWeekly: function () {
            var scope = _stockManagementGrid;
            var tbody = document.getElementById('osWeeklyTableBody');
            var totalHeader = document.getElementById('osWeeklyTotalHeader');
            if (!tbody) return;
            var modeEl = document.getElementById('osWeeklyViewMode');
            var mode = (modeEl && modeEl.value) || scope.oilWeeklyMode || 'in';
            scope.oilWeeklyMode = mode;
            if (totalHeader) totalHeader.textContent = mode === 'out' ? 'Total out (kg)' : 'Total in (kg)';

            if (mode === 'out') {
                if (scope.oilDispatchOrdersWithLines === null) {
                    tbody.innerHTML = '<tr><td colspan="4" class="text-center text-muted py-4">Loading…</td></tr>';
                    scope.loadOilDispatchOrdersWithLines().then(function () { scope.renderOilWeekly(); });
                    return;
                }
                var byWeek = {};
                function ensureWeek(key) {
                    if (!byWeek[key]) byWeek[key] = { oil: 0, protein: 0 };
                }
                (scope.oilDispatchOrdersWithLines || []).forEach(function (item) {
                    var order = item.order;
                    var lines = item.lines || [];
                    var dt = order && order.dispatched_at;
                    if (!dt) return;
                    var key = getIsoWeekKey(dt);
                    if (!key) return;
                    ensureWeek(key);
                    lines.forEach(function (line) {
                        var kg = (line.quantity_kg != null) ? (typeof line.quantity_kg === 'number' ? line.quantity_kg : parseFloat(line.quantity_kg)) : 0;
                        if (isNaN(kg)) kg = 0;
                        if (scope._oilDispatchLineIsProtein(line)) byWeek[key].protein += kg;
                        else byWeek[key].oil += kg;
                    });
                });
                var weeks = Object.keys(byWeek).sort();
                var rows = weeks.length === 0
                    ? '<tr><td colspan="4" class="text-center text-muted py-4">No dispatch data with a dispatch date yet.</td></tr>'
                    : weeks.map(function (key) {
                        var v = byWeek[key];
                        var tot = (v.oil || 0) + (v.protein || 0);
                        return '<tr><td>' + escapeHtml(key) + '</td><td class="text-end">' + escapeHtml(_common.formatKg(v.oil || 0)) + '</td>' +
                            '<td class="text-end">' + escapeHtml(_common.formatKg(v.protein || 0)) + '</td>' +
                            '<td class="text-end fw-bold">' + escapeHtml(_common.formatKg(tot)) + '</td></tr>';
                    }).join('');
                tbody.innerHTML = rows;
                return;
            }

            var byWeek = {};
            function ensureWeekIn(key) {
                if (!byWeek[key]) byWeek[key] = { oil: 0, protein: 0 };
            }
            (scope.oilLots || []).forEach(function (l) {
                var dt = l.created_at;
                if (!dt) return;
                var key = getIsoWeekKey(dt);
                if (!key) return;
                ensureWeekIn(key);
                var kg = (l.kilograms != null) ? (typeof l.kilograms === 'number' ? l.kilograms : parseFloat(l.kilograms)) : 0;
                if (isNaN(kg)) kg = 0;
                if (scope.isProteinPowderLot(l)) byWeek[key].protein += kg;
                else byWeek[key].oil += kg;
            });
            var weeks = Object.keys(byWeek).sort();
            var rows = weeks.length === 0
                ? '<tr><td colspan="4" class="text-center text-muted py-4">No ledger rows. Load stock or add lots.</td></tr>'
                : weeks.map(function (key) {
                    var v = byWeek[key];
                    var tot = (v.oil || 0) + (v.protein || 0);
                    return '<tr><td>' + escapeHtml(key) + '</td><td class="text-end">' + escapeHtml(_common.formatKg(v.oil || 0)) + '</td>' +
                        '<td class="text-end">' + escapeHtml(_common.formatKg(v.protein || 0)) + '</td>' +
                        '<td class="text-end fw-bold">' + escapeHtml(_common.formatKg(tot)) + '</td></tr>';
                }).join('');
            tbody.innerHTML = rows;
        },

        renderOilOverview: function () {
            var scope = _stockManagementGrid;
            var tbody = document.getElementById('osOverviewTableBody');
            if (!tbody) return;
            var oilKg = 0;
            var protKg = 0;
            (scope.oilLots || []).forEach(function (l) {
                if (l.status !== 'on_hand') return;
                var kg = (l.kilograms != null) ? (typeof l.kilograms === 'number' ? l.kilograms : parseFloat(l.kilograms)) : 0;
                if (isNaN(kg)) kg = 0;
                if (scope.isProteinPowderLot(l)) protKg += kg;
                else oilKg += kg;
            });
            tbody.innerHTML =
                '<tr><td>Oil</td><td class="text-end">' + escapeHtml(_common.formatKg(oilKg)) + '</td></tr>' +
                '<tr><td>Protein powder</td><td class="text-end">' + escapeHtml(_common.formatKg(protKg)) + '</td></tr>' +
                '<tr class="table-light fw-bold"><td>Total</td><td class="text-end">' + escapeHtml(_common.formatKg(oilKg + protKg)) + '</td></tr>';
        },

        /** Lots available in warehouse (excludes dispatched/sold). */
        oilLotsAvailableForStockView: function () {
            var scope = _stockManagementGrid;
            return (scope.oilLots || []).filter(function (l) {
                var s = (l.status && String(l.status).toLowerCase()) || '';
                return s === 'on_hand' || s === 'hold';
            });
        },

        renderOilStockTables: function () {
            var scope = _stockManagementGrid;
            var bodyOil = document.getElementById('oilStockOilTableBody');
            var bodyProt = document.getElementById('oilStockProteinTableBody');
            if (!bodyOil || !bodyProt) return;
            bodyOil.innerHTML = '';
            bodyProt.innerHTML = '';
            var rows = scope.oilLotsAvailableForStockView();
            var oilRows = rows.filter(function (l) { return !scope.isProteinPowderLot(l); });
            var protRows = rows.filter(function (l) { return scope.isProteinPowderLot(l); });
            var formatDate = (typeof _common !== 'undefined' && _common.formatDateDDMMYYYY) ? _common.formatDateDDMMYYYY : function (v) { return v || ''; };

            /** Normalize grade for display: Food grade | Cosmetic | Protein powder | legacy snake_case. */
            function displayOilLotGrade(lot) {
                if (!lot) return '';
                var g = (lot.grade != null && String(lot.grade).trim()) ? String(lot.grade).trim() : '';
                if (!g) return '';
                var low = g.toLowerCase().replace(/_/g, ' ');
                if (low === 'food grade') return 'Food grade';
                if (low === 'cosmetic') return 'Cosmetic';
                return g;
            }

            var oilEdit = typeof hasAction === 'function' && hasAction('oil.edit');
            function renderRow(l, tbody) {
                var days = scope.daysRemainingFromBbDate(l.bb_date);
                var daysClass = (days !== '' && days < 0) ? 'text-danger fw-bold' : (days !== '' && days < 30) ? 'text-warning fw-bold' : '';
                var bbDisplay = formatDate(l.bb_date) || l.bb_date || '';
                var tr = document.createElement('tr');
                tr.innerHTML = '<td>' + (l.location_code || '') + '</td>' +
                    '<td>' + (l.stock_category || '') + '</td>' +
                    '<td>' + (l.batch_number || '') + '</td>' +
                    '<td>' + escapeHtml(displayOilLotGrade(l)) + '</td>' +
                    '<td class="text-end">' + (l.ffa !== null && l.ffa !== undefined ? Number(l.ffa).toFixed(2) : '') + '</td>' +
                    '<td class="text-end">' + (l.kilograms !== null && l.kilograms !== undefined ? _common.formatKg(l.kilograms) : '') + '</td>' +
                    '<td>' + bbDisplay + '</td>' +
                    '<td class="text-end ' + daysClass + '">' + (days !== '' ? days : '') + '</td>' +
                    '<td>' + (l.status || '') + '</td>' +
                    '<td class="mac-table-actions-col">' + MacTableActions.render({
                        id: 'oilLotActions' + l.id,
                        items: [
                            { label: 'Ingredients', className: 'oil-batch-ingredients-btn', icon: 'fas fa-carrot', dataAttrs: { 'oil-batch-number': String(l.batch_number || '') } }
                        ].concat(!oilEdit ? [] : [   // oil.edit: oil finished goods changes (not Sales Exec / Shareholder)
                            { label: 'Adjust stock', className: 'adjust-oil-lot-btn', icon: 'fas fa-balance-scale', dataAttrs: { 'oil-lot-id': l.id } },
                            { label: 'Edit', className: 'edit-oil-lot-btn', icon: 'fas fa-edit', dataAttrs: { 'oil-lot-id': l.id } },
                            { label: 'Delete', className: 'delete-oil-lot-btn', danger: true, icon: 'fas fa-trash', dataAttrs: { 'oil-lot-id': l.id } }
                        ])
                    }) + '</td>';
                tbody.appendChild(tr);
            }

            if (!oilRows.length) {
                bodyOil.innerHTML = '<tr><td colspan="10" class="text-center text-muted py-4">No oil stock lines match your search.</td></tr>';
            } else oilRows.forEach(function (l) { renderRow(l, bodyOil); });

            if (!protRows.length) {
                bodyProt.innerHTML = '<tr><td colspan="10" class="text-center text-muted py-4">No protein powder stock lines match your search.</td></tr>';
            } else protRows.forEach(function (l) { renderRow(l, bodyProt); });
            MacTableActions.init(document.getElementById('oilStockOilTable'));
            MacTableActions.init(document.getElementById('oilStockProteinTable'));
        },

        daysRemainingFromBbDate: function (bbDate) {
            if (!bbDate) return '';
            var d = new Date(bbDate);
            if (isNaN(d.getTime())) return '';
            var today = new Date();
            var start = new Date(today.getFullYear(), today.getMonth(), today.getDate());
            var end = new Date(d.getFullYear(), d.getMonth(), d.getDate());
            return Math.round((end - start) / (1000 * 60 * 60 * 24));
        },

        /** Build HTML for get_oil_batch_ingredients_detail JSON (SweetAlert2). */
        /**
         * Ingredients modal now lives in WebPortal/js/oil-batch-ingredients.js so Find a batch and
         * this grid render the same thing from one place. Kept as a thin delegate because callers
         * across this file already reference scope.showOilBatchIngredientsModal.
         */
        showOilBatchIngredientsModal: function (batchNumber) {
            withOilIngredientsModal(function () { OilBatchIngredients.show(batchNumber); });
        },

        deleteOilLot: function (lotId) {
            var scope = _stockManagementGrid;
            Swal.fire({ title: 'Delete oil lot?', text: 'This will hide the lot from the ledger (soft delete).', icon: 'warning', showCancelButton: true, confirmButtonText: 'Yes, delete', cancelButtonText: 'Cancel' }).then(function (confirm) {
                if (!confirm.isConfirmed) return;
                dataFunctions.deactivateOilStockLot(lotId).then(function (result) {
                    if (result && result.success !== false) {
                        Swal.fire('Deleted', 'Oil lot removed from stock view.', 'success');
                        scope.loadOilLotsAndSummary(true);
                    } else Swal.fire('Error', (result && (result.error || result.message)) || 'Failed to delete oil lot', 'error');
                }).catch(function (e) {
                    console.error('[Stock Management] deleteOilLot failed:', e);
                    Swal.fire('Error', e.message || 'Failed to delete oil lot', 'error');
                });
            });
        },

        /** Delegates to the shared dialog (WebPortal/js/kernel-batch-edit.js), shared with Kernel Production. */
        promptEditKernelBatch: function (kernelId) {
            var scope = _stockManagementGrid;
            if (!kernelId || typeof Swal === 'undefined') return;
            var b = (scope.kernelFinishedBatches || []).find(function (x) { return kernelIdFromBatch(x) === String(kernelId); });
            if (!b) {
                Swal.fire('Error', 'Batch not found. Refresh and try again.', 'error');
                return;
            }
            // Fetch the dialog if this page predates it — see withKernelBatchEditDialog below.
            withKernelBatchEditDialog(function () {
                KernelBatchEdit.prompt(b, {
                    onSaved: function () { scope.loadKernelBatches(true); }
                });
            });
        },

        archiveKernelBatch: function (kernelId, batchLabel) {
            var scope = _stockManagementGrid;
            if (!kernelId) return;
            if (typeof dataFunctions === 'undefined' || !dataFunctions.deactivateKernelBatch) {
                if (typeof Swal !== 'undefined') Swal.fire('Error', 'Archive is not available. Please refresh.', 'error');
                return;
            }
            var label = (batchLabel && String(batchLabel).trim()) ? macBatchNo.format(String(batchLabel).trim()) : 'this batch';
            Swal.fire({
                title: 'Archive kernel batch?',
                html: 'Send <strong>' + escapeHtml(label) + '</strong> to the archive? It will be removed from active lists. You can restore it later from <strong>View archive</strong>.',
                icon: 'warning',
                showCancelButton: true,
                confirmButtonColor: '#6c757d',
                confirmButtonText: 'Yes, archive',
                cancelButtonText: 'Cancel'
            }).then(function (res) {
                if (!res.isConfirmed) return;
                dataFunctions.deactivateKernelBatch(kernelId).then(function (result) {
                    var inner = (result && result.deactivate_kernel_batch) ? result.deactivate_kernel_batch : result;
                    if (inner && inner.success === false) throw new Error(inner.error || 'Archive failed');
                    if (typeof Swal !== 'undefined') Swal.fire({ icon: 'success', title: 'Batch archived', text: label + ' has been sent to the archive.', timer: 2200, showConfirmButton: false });
                    scope.loadKernelBatches(true);
                }).catch(function (e) {
                    console.error('[Stock Management] archiveKernelBatch failed:', e);
                    if (typeof Swal !== 'undefined') Swal.fire('Error', e.message || 'Failed to archive batch', 'error');
                });
            });
        },

        openKernelBatchArchiveModal: function () {
            var scope = _stockManagementGrid;
            if (typeof Swal === 'undefined') return;
            var df = (typeof _dataFunctions !== 'undefined' && _dataFunctions) ? _dataFunctions : dataFunctions;
            if (!df || !df.getKernelBatchArchive) {
                Swal.fire('Error', 'View archive is not available. Apply migration kernel_batch_archive_restore_ui.', 'error');
                return;
            }
            scope._kernelArchiveRows = [];
            scope._kernelArchiveSearch = '';
            Swal.fire({
                title: 'Archived kernel batches',
                width: '52rem',
                html:
                    '<p class="small text-muted text-start mb-2">Batches removed via <strong>Archive</strong> on stock, grower intake, or production. Restore brings them back; enter a new batch number if the original is already in use.</p>' +
                    '<input type="search" id="swalKernelArchiveSearch" class="form-control form-control-sm mb-2" placeholder="Search batch, grower, or archived by…">' +
                    '<div id="swalKernelArchiveList" class="text-start border rounded" style="max-height:22rem;overflow:auto;"><div class="p-3 text-muted small">Loading…</div></div>',
                showConfirmButton: false,
                showCloseButton: true,
                didOpen: function () {
                    var searchEl = document.getElementById('swalKernelArchiveSearch');
                    var debounce = null;
                    var load = function (q) {
                        scope._kernelArchiveSearch = q || '';
                        var listEl = document.getElementById('swalKernelArchiveList');
                        if (listEl) listEl.innerHTML = '<div class="p-3 text-muted small">Loading…</div>';
                        df.getKernelBatchArchive(q || null, null, { limit: 200 }).then(function (rows) {
                            scope._kernelArchiveRows = Array.isArray(rows) ? rows : [];
                            scope.renderKernelArchiveList();
                        }).catch(function (e) {
                            if (listEl) listEl.innerHTML = '<div class="p-3 text-danger small">' + escapeHtml(e.message || 'Failed to load archive') + '</div>';
                        });
                    };
                    if (searchEl) {
                        searchEl.addEventListener('input', function () {
                            if (debounce) clearTimeout(debounce);
                            debounce = setTimeout(function () { load((searchEl.value || '').trim()); }, 280);
                        });
                    }
                    $(document).off('click.kernelArchiveRestore').on('click.kernelArchiveRestore', '.js-kernel-archive-restore', function (ev) {
                        ev.preventDefault();
                        var aid = $(this).data('archive-id');
                        var bn = $(this).data('batch-number') || '';
                        var inUse = $(this).data('number-in-use') === true || $(this).data('number-in-use') === 'true';
                        if (aid) scope.restoreKernelBatchFromArchiveEntry(aid, bn, inUse);
                    });
                    load('');
                },
                willClose: function () {
                    $(document).off('click.kernelArchiveRestore');
                }
            });
        },

        renderKernelArchiveList: function () {
            var listEl = document.getElementById('swalKernelArchiveList');
            if (!listEl) return;
            var rows = (_stockManagementGrid._kernelArchiveRows || []);
            if (!rows.length) {
                listEl.innerHTML = '<div class="p-3 text-muted small">No archived batches match your search.</div>';
                return;
            }
            var html = '<table class="table table-sm table-hover mb-0"><thead class="table-light sticky-top"><tr>' +
                '<th>Batch</th><th>Grower</th><th>Archived</th><th>Archived by</th><th>Type</th><th></th></tr></thead><tbody>';
            rows.forEach(function (r) {
                var bn = r.batch_number != null ? String(r.batch_number) : '—';
                var grower = r.grower_name != null ? String(r.grower_name) : '—';
                var at = r.deactivated_at ? String(r.deactivated_at).slice(0, 16).replace('T', ' ') : '—';
                var by = r.deactivated_by_name != null ? String(r.deactivated_by_name) : '—';
                var dtype = r.deactivation_type === 'permanent_delete' ? 'Permanent' : 'Soft';
                var canRestore = r.can_restore === true;
                var inUse = r.number_in_use === true;
                var action = '';
                if (canRestore) {
                    action = '<button type="button" class="btn btn-sm btn-outline-primary js-kernel-archive-restore" data-archive-id="' + escapeHtml(String(r.id)) + '" data-batch-number="' + escapeHtml(bn) + '" data-number-in-use="' + (inUse ? 'true' : 'false') + '">Restore</button>';
                    if (inUse) action += ' <span class="badge bg-warning text-dark ms-1" title="Original number in use"># in use</span>';
                } else {
                    action = '<span class="text-muted small">Cannot restore</span>';
                }
                html += '<tr><td class="fw-semibold">' + escapeHtml(macBatchNo.format(bn)) + '</td><td>' + escapeHtml(grower) + '</td><td class="small text-muted">' + escapeHtml(at) + '</td><td class="small">' + escapeHtml(by) + '</td><td class="small">' + escapeHtml(dtype) + '</td><td>' + action + '</td></tr>';
            });
            html += '</tbody></table>';
            listEl.innerHTML = html;
        },

        restoreKernelBatchFromArchiveEntry: function (archiveId, originalBatchNumber, numberInUse) {
            var scope = _stockManagementGrid;
            var df = (typeof _dataFunctions !== 'undefined' && _dataFunctions) ? _dataFunctions : dataFunctions;
            if (!df || !df.restoreKernelBatchFromArchive) return;

            var attemptRestore = function (newNumber) {
                return df.restoreKernelBatchFromArchive(archiveId, newNumber).then(function (result) {
                    if (result && result.needs_new_number) {
                        return scope.promptNewBatchNumberForRestore(originalBatchNumber).then(function (entered) {
                            if (!entered) return null;
                            return df.restoreKernelBatchFromArchive(archiveId, macBatchNo.toStored(entered));
                        });
                    }
                    return result;
                });
            };

            var start = numberInUse
                ? scope.promptNewBatchNumberForRestore(originalBatchNumber)
                : Promise.resolve(null);

            start.then(function (preEntered) {
                if (numberInUse && !preEntered) return null;
                return attemptRestore(preEntered ? macBatchNo.toStored(preEntered) : null);
            }).then(function (result) {
                if (!result) return;
                if (result.success === false) throw new Error(result.error || 'Restore failed');
                var bn = result.batch_number || originalBatchNumber || 'batch';
                Swal.fire({ icon: 'success', title: 'Batch restored', text: macBatchNo.format(bn) + ' is active again.', timer: 2200, showConfirmButton: false });
                scope.loadKernelBatches(true);
                return df.getKernelBatchArchive(scope._kernelArchiveSearch || null, null, { limit: 200 });
            }).then(function (rows) {
                if (rows) {
                    scope._kernelArchiveRows = rows;
                    scope.renderKernelArchiveList();
                }
            }).catch(function (e) {
                console.error('[Stock Management] restoreKernelBatchFromArchiveEntry failed:', e);
                Swal.fire('Error', e.message || 'Failed to restore batch', 'error');
            });
        },

        promptNewBatchNumberForRestore: function (originalBatchNumber) {
            var orig = originalBatchNumber != null ? String(originalBatchNumber) : '';
            return Swal.fire({
                title: 'New batch number required',
                html: 'Batch number <strong>' + escapeHtml(macBatchNo.format(orig)) + '</strong> is already in use by another active batch. Enter a new number for the restored batch.',
                input: 'text',
                inputPlaceholder: 'e.g. BN 01.26.05',
                showCancelButton: true,
                confirmButtonText: 'Restore with new number',
                inputValidator: function (value) {
                    if (!value || !String(value).trim()) return 'Enter a batch number';
                }
            }).then(function (res) {
                return (res.isConfirmed && res.value) ? String(res.value).trim() : null;
            });
        },

        deleteKernelBatch: function (kernelId, batchLabel) {
            return _stockManagementGrid.archiveKernelBatch(kernelId, batchLabel);
        },

        promptAdjustOilLot: function (lot) {
            var scope = _stockManagementGrid;
            if (!lot || !lot.id || typeof Swal === 'undefined') return;
            Swal.fire({
                title: 'Adjust Stock',
                html:
                    '<div class="text-start">' +
                    '<div class="small text-muted mb-2">Lot: <strong>' + escapeHtml(lot.batch_number || lot.location_code || 'Oil lot') + '</strong></div>' +
                    '<label class="form-label">Direction</label>' +
                    '<select id="swalAdjustOilDirection" class="form-select mb-2">' +
                    '<option value="plus">Plus to stock</option>' +
                    '<option value="minus">Minus from stock</option>' +
                    '</select>' +
                    '<label class="form-label">Kg</label>' +
                    '<input id="swalAdjustOilKg" type="text" inputmode="decimal" class="form-control mb-2 js-kg-input" value="0.00">' +
                    '<label class="form-label">Reason</label>' +
                    '<input id="swalAdjustOilReason" type="text" class="form-control" maxlength="250" placeholder="Optional note">' +
                    '</div>',
                focusConfirm: false,
                showCancelButton: true,
                confirmButtonText: 'Save adjustment',
                preConfirm: function () {
                    var kgAbs = _common.parseKg(document.getElementById('swalAdjustOilKg').value) || 0;
                    var direction = document.getElementById('swalAdjustOilDirection').value;
                    var reason = document.getElementById('swalAdjustOilReason').value || null;
                    if (kgAbs <= 0) {
                        Swal.showValidationMessage('Enter an adjustment greater than zero.');
                        return false;
                    }
                    var currentKg = parseNum(lot.kilograms);
                    var nextKg = direction === 'minus' ? currentKg - kgAbs : currentKg + kgAbs;
                    if (nextKg < 0) {
                        Swal.showValidationMessage('Adjustment would make stock on hand negative.');
                        return false;
                    }
                    return {
                        p_kilograms: nextKg,
                        p_notes: reason ? ((lot.notes ? String(lot.notes) + '\n' : '') + '[Stock adjustment] ' + reason) : lot.notes
                    };
                }
            }).then(function (result) {
                if (!result || !result.isConfirmed || !result.value) return;
                scope.saveOilLotAdjustment(lot, result.value);
            });
        },

        saveOilLotAdjustment: function (lot, updatePayload) {
            var scope = _stockManagementGrid;
            if (typeof dataFunctions === 'undefined' || !dataFunctions.updateOilStockLot) {
                if (typeof Swal !== 'undefined') Swal.fire('Error', 'Oil stock adjustment is not available. Please refresh.', 'error');
                return;
            }
            dataFunctions.updateOilStockLot(lot.id, updatePayload).then(function (result) {
                if (result && result.success === false) throw new Error(result.error || result.message || 'Failed to adjust stock');
                if (typeof Swal !== 'undefined') {
                    Swal.fire({
                        icon: 'success',
                        title: 'Stock adjusted',
                        text: (lot.batch_number || 'Lot') + ' was updated.',
                        timer: 1800,
                        showConfirmButton: false
                    });
                }
                scope.loadOilLotsAndSummary(true);
            }).catch(function (e) {
                console.error('[Stock Management] saveOilLotAdjustment failed:', e);
                if (typeof Swal !== 'undefined') Swal.fire('Error', e.message || 'Failed to adjust stock', 'error');
            });
        },

        exportStock: function () {
            var scope = _stockManagementGrid;
            var streamEl = document.getElementById('filterStockStream');
            var stream = streamEl ? streamEl.value : 'kernel';
            if (stream === 'kernel') {
                scope.exportKernelGroupedCsv();
                return;
            }
            if (stream === 'oil') {
                if (!scope.oilLots || scope.oilLots.length === 0) {
                    if (typeof Swal !== 'undefined') Swal.fire('Info', 'No oil lots to export', 'info');
                    return;
                }
                var columns = [
                    { key: 'location_code', label: 'Location' },
                    { key: 'stock_category', label: 'Category' },
                    { key: 'counterparty_name', label: 'Supplier/Customer' },
                    { key: 'po_reference', label: 'PO Ref' },
                    { key: 'batch_number', label: 'Batch #' },
                    { key: 'grade', label: 'Grade' },
                    { key: 'ffa', label: 'FFA' },
                    { key: 'units', label: 'Units' },
                    { key: 'kilograms', label: 'Kg' },
                    { key: 'manufacture_date', label: 'Mfg Date' },
                    { key: 'bb_date', label: 'BB Date' },
                    { key: 'status', label: 'Status' }
                ];
                if (typeof exportUtils !== 'undefined' && exportUtils.exportToCSV) {
                    exportUtils.exportToCSV(scope.oilLots, 'oil_stock_lots', columns);
                } else {
                    if (typeof Swal !== 'undefined') Swal.fire('Error', 'Export utility not available', 'error');
                }
                return;
            }
            if (!scope.stockItems || scope.stockItems.length === 0) {
                if (typeof Swal !== 'undefined') Swal.fire('Info', 'No stock items to export', 'info');
                return;
            }
            var columns = [
                { key: 'stock_number', label: 'Stock Number' },
                { key: 'product_type', label: 'Product Type' },
                { key: 'style', label: 'Style' },
                { key: 'batch_number', label: 'Batch Number' },
                { key: 'quantity_kg', label: 'Quantity (kg)' },
                { key: 'location', label: 'Location' },
                { key: 'status', label: 'Status' },
                { key: 'quality_status', label: 'Quality Status' }
            ];
            if (typeof exportUtils !== 'undefined' && exportUtils.exportToCSV) {
                exportUtils.exportToCSV(scope.stockItems, 'stock_items', columns);
            } else {
                if (typeof Swal !== 'undefined') Swal.fire('Error', 'Export utility not available', 'error');
            }
        }
    };
}();

function initializeStockManagementGrid() {
    if (typeof _stockManagementGrid !== 'undefined' && _stockManagementGrid.init) {
        _stockManagementGrid.init();
    } else {
        console.error('[Stock Management] _stockManagementGrid not defined');
    }
}
