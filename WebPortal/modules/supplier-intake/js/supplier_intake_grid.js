/**
 * Receiving (oil pipeline step 1) – deliveries and their bags, one compact line per bag.
 * Table is the default view (Board is optional). FFA is typed inline and saved in one go.
 * Modals: Receiver checklist (create batches or edit one batch).
 */
var _supplierIntakeGrid = function () {
    'use strict';

    /** Oil edit right (oil.edit). Without it (Sales Exec, Shareholder) Receiving is look-only. */
    var canEdit = function () { return typeof hasAction === 'function' && hasAction('oil.edit'); };

    var SUPPLIER_INTAKE_KANBAN_COLUMNS = [
        { key: 'awaiting_test', label: 'Awaiting tests' },
        { key: 'release_ready', label: 'Ready for Oil Production' }
    ];

    /**
     * Fixed weekly pivot columns (order matches product-type dropdown + other).
     * Keys must match intake product_type values (snake_case).
     */
    var WEEKLY_INGREDIENT_COLUMN_KEYS = [
        'cracker_dust',
        'kernel_dust',
        'oil_kernel',
        'crush',
        'cake',
        'other'
    ];

    /** Map any product_type from API to a weekly column key. */
    function weeklyIngredientKeyFromBatch(b) {
        var raw = (b && b.product_type && String(b.product_type).trim()) ? String(b.product_type).trim() : '';
        var k = raw.toLowerCase().replace(/\s+/g, '_');
        if (k === 'protein_powder' || k.indexOf('protein') >= 0) return 'other';
        if (WEEKLY_INGREDIENT_COLUMN_KEYS.indexOf(k) >= 0) return k;
        if (!k) return 'other';
        return 'other';
    }

    function getSupplierColumnKey(b) {
        if (!b) return 'awaiting_test';
        var s = (b.status || '').toString().trim();
        if (s === 'release_ready') return 'release_ready';
        // Backwards compatibility: treat legacy 'intake' as "Awaiting tests" (status is now awaiting_test or release_ready only)
        if (!s || s === 'intake' || s === 'awaiting_test') return 'awaiting_test';
        return 'awaiting_test';
    }

    function productTypeLabel(value) {
        var map = {
            oil_kernel: 'Oil Kernel',
            cracker_dust: 'Cracker Dust',
            kernel_dust: 'Kernel Dust',
            crush: 'Crush',
            cake: 'Oil Cake',
            protein_powder: 'Protein powder',
            other: 'Other'
        };
        return map[value] || value || '—';
    }

    /** Product label for one bag: oil kernel carries its grade (crude / food grade), when known. */
    function batchProductLabel(b) {
        var base = productTypeLabel(b && b.product_type);
        if (b && b.product_type === 'oil_kernel' && b.grade) {
            return b.grade === 'food_grade' ? 'Food Grade Oil Kernel' : 'Crude Grade Oil Kernel';
        }
        return base;
    }

    function formatDate(d) {
        if (!d) return '—';
        if (typeof _common !== 'undefined' && _common.formatDateDDMMYYYY) return _common.formatDateDDMMYYYY(d);
        var s = typeof d === 'string' ? d : (d.toISOString ? d.toISOString() : String(d));
        return s.split('T')[0];
    }

    /** Return ISO week key "YYYY-Www" for grouping (e.g. 2026-W10). Accepts YYYY-MM-DD or full ISO datetimes. */
    function getIsoWeekKey(d) {
        if (!d) return '';
        var date;
        if (typeof d === 'string') {
            date = d.indexOf('T') !== -1 ? new Date(d) : new Date(d + 'T12:00:00');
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

    function escapeHtml(s) {
        if (s == null) return '';
        return _common.escapeHtml(s);
    }

    /** True after the one-time supplier-intake sample FFA has been saved (official value on the bag). */
    function hasSupplierIntakeOfficialFfa(b) {
        if (!b) return false;
        if (b.supplier_intake_official_ffa_at != null && String(b.supplier_intake_official_ffa_at).trim() !== '') return true;
        if (b.official_ffa != null && String(b.official_ffa).trim() !== '') return true;
        return false;
    }

    /** Out-of-spec FFA decision on a bag: 'pending' | 'accepted' | 'rejected' | ''. */
    function ffaDecisionStatus(b) {
        return (b && b.ffa_decision && b.ffa_decision.status) ? String(b.ffa_decision.status) : '';
    }

    /** Still in Awaiting tests with no FFA yet: what Record FFA for this delivery fills in. */
    function isWaitingForFfa(b) {
        return !!b && getSupplierColumnKey(b) === 'awaiting_test' && !hasSupplierIntakeOfficialFfa(b);
    }

    /** Status label + badge stage for a bag, decision states included. */
    function bagStatus(b) {
        var dec = ffaDecisionStatus(b);
        if (getSupplierColumnKey(b) === 'awaiting_test') {
            if (dec === 'pending') return { label: 'Awaiting decision', cls: 'badge-stage-alert' };
            if (dec === 'rejected') return { label: 'Rejected', cls: 'badge-stage-alert' };
            return { label: 'Awaiting tests', cls: 'badge-stage-first' };
        }
        return { label: 'Ready for Oil Production', cls: 'badge-stage-last' };
    }

    function ffaCellHtml(b) {
        if (b.official_ffa == null || b.official_ffa === '') return '<span class="text-muted">—</span>';
        var dec = ffaDecisionStatus(b);
        var cls = (dec === 'pending' || dec === 'rejected') ? ' class="supplier-intake-ffa-off"' : '';
        return '<span' + cls + '>' + escapeHtml(String(b.official_ffa)) + '</span>';
    }

    /** FFA box in the delivery FFA list: '' blank, NaN invalid, else the number. */
    function parseFfaInput(v) {
        var raw = (v == null ? '' : String(v)).trim().replace(',', '.');
        if (raw === '') return '';
        if (!/^\d+(\.\d+)?$/.test(raw)) return NaN;
        var n = parseFloat(raw);
        return (n < 0 || n > 100) ? NaN : n;
    }

    return {
        batches: [],
        filteredBatches: [],
        _deliveryGroups: {},
        _deliveryFfa: null,
        weeklyOilRows: [],
        weeklySnapshotLoaded: false,
        siWeeklyMode: 'in',
        currentView: 'table',
        _pendingOilRelease: null,
        _ffaSpec: null,
        _ffaDraft: {},

        init: () => {
            const scope = _supplierIntakeGrid;
            if (typeof BatchStatus !== 'undefined') BatchStatus.applyModuleSubtitle('supplier-intake-grid');
            if (typeof HandoffDialog !== 'undefined') HandoffDialog.applyPendingSearchForRoute('supplier-intake-grid');
            scope.bindEvents();
            // FFA limit for the inline Result column; "Entered" is shown when no limit is set.
            if (_common.loadOilFfaSpec) {
                _common.loadOilFfaSpec().then(function (spec) { scope._ffaSpec = spec; scope.refreshInlineFfa(); }).catch(function () {});
            }
            scope.loadBatches(true);
            const loadPromises = [];
            $('.modal[route-name]').each((index, el) => {
                const routeName = $(el).attr('route-name');
                const elementSelector = '#' + $(el).attr('id');
                if (routeName && elementSelector && typeof _appRouter !== 'undefined' && _appRouter.loadContent) {
                    loadPromises.push(_appRouter.loadContent({ routeName, elementSelector }));
                }
            });
            Promise.all(loadPromises).then(() => {
                if (typeof _modalSupplierOilBatch !== 'undefined' && _modalSupplierOilBatch.init) _modalSupplierOilBatch.init();
                if (typeof _modal_stock_receiving_checklist !== 'undefined' && _modal_stock_receiving_checklist.init) _modal_stock_receiving_checklist.init();
                if (typeof _modal_supplier_receiver_checklist !== 'undefined' && _modal_supplier_receiver_checklist.init) _modal_supplier_receiver_checklist.init();
                if (typeof _modal_supplier_intake_adjust_stock !== 'undefined' && _modal_supplier_intake_adjust_stock.init) _modal_supplier_intake_adjust_stock.init();
                if (typeof _modal_quality_test !== 'undefined' && _modal_quality_test.init) _modal_quality_test.init();
            }).catch((err) => {
                console.error('[Supplier Intake] Error loading modals:', err);
                if (typeof _modalSupplierOilBatch !== 'undefined' && _modalSupplierOilBatch.init) _modalSupplierOilBatch.init();
                if (typeof _modal_stock_receiving_checklist !== 'undefined' && _modal_stock_receiving_checklist.init) _modal_stock_receiving_checklist.init();
                if (typeof _modal_supplier_receiver_checklist !== 'undefined' && _modal_supplier_receiver_checklist.init) _modal_supplier_receiver_checklist.init();
                if (typeof _modal_supplier_intake_adjust_stock !== 'undefined' && _modal_supplier_intake_adjust_stock.init) _modal_supplier_intake_adjust_stock.init();
                if (typeof _modal_quality_test !== 'undefined' && _modal_quality_test.init) _modal_quality_test.init();
            });
        },

        bindEvents: () => {
            const scope = _supplierIntakeGrid;
            // The FFA save bar is d-flex (display !important), so data-action-perm cannot hide it: use d-none.
            $('#siFfaSaveBar').toggleClass('d-none', !canEdit());
            $('#supplierAdjustStockBtn').off('click').on('click', function (e) {
                e.preventDefault();
                scope.openAdjustStockChoice();
            });
            $('#supplierReceiverChecklistBtn').off('click').on('click', function (e) {
                e.preventDefault();
                if (typeof _modal_supplier_receiver_checklist !== 'undefined' && _modal_supplier_receiver_checklist.show) {
                    _modal_supplier_receiver_checklist.show();
                } else if (typeof Swal !== 'undefined') {
                    Swal.fire('Error', 'Receiver checklist modal not loaded. Please refresh the page.', 'error');
                }
            });
            $('#siGoRawMaterialsBtn').off('click').on('click', function (e) {
                e.preventDefault();
                if (typeof _appRouter !== 'undefined' && _appRouter.routeTo) _appRouter.routeTo('oil-raw-materials', true);
            });
            $('#exportSupplierIntakeBtn').off('click').on('click', () => scope.exportBatches());
            $('#siViewKanban, #siViewTable').off('click').on('click', function () {
                scope.toggleView($(this).data('view'));
            });
            $(document).off('click.siMoreView', '.js-si-more-view').on('click.siMoreView', '.js-si-more-view', function () {
                scope.toggleView($(this).data('view'));
            });

            $('#searchSupplierIntakeInput').on('input', () => scope.filterBatches());
            $('#filterSupplierIntakeStatus').on('change', () => scope.filterBatches());
            $('#clearSupplierIntakeFiltersBtn').on('click', () => {
                $('#searchSupplierIntakeInput').val('');
                $('#filterSupplierIntakeStatus').val('');
                scope.filterBatches();
            });

            $('#siWeeklyViewMode').off('change').on('change', function () {
                scope.siWeeklyMode = $(this).val() || 'in';
                if (scope.currentView === 'weekly') scope.renderWeekly();
            });

            $('#siWeightBeforeProdConfirmBtn').off('click').on('click', function (e) {
                e.preventDefault();
                scope.confirmWeightBeforeProductionRelease();
            });

            $(document).on('click', '#supplierIntakeBatchesTableBody tr.js-supplier-intake-row', function (e) {
                if ($(e.target).closest('.dropdown, input').length || $(e.target).closest('button, .btn').length) return;
                const batchId = $(this).data('batch-id');
                if (batchId) scope.showBatchDetail(batchId);
            });
            $(document).on('click', '#supplierIntakeBatchesTableBody .supplier-intake-batch-number-link', function (e) {
                e.preventDefault();
                e.stopPropagation();
                const batchId = $(this).data('batch-id');
                if (batchId) scope.showBatchDetail(batchId);
            });
            $(document).on('click', '#siKanbanBoard .supplier-intake-batch-number-link', function (e) {
                e.preventDefault();
                e.stopPropagation();
                const batchId = $(this).data('batch-id');
                if (batchId) scope.showBatchDetail(batchId);
            });
            $(document).on('click', '#supplierIntakeBatchesTableBody .js-supplier-intake-sample-test-btn', function (e) {
                e.preventDefault();
                e.stopPropagation();
                const batchId = $(this).data('batch-id');
                const batch = batchId ? scope.batches.find((b) => String(b.id) === batchId || String(b.batch_number) === batchId) : null;
                if (batch) {
                    scope.showSampleTest(batch);
                }
            });
            $(document).on('click', '#supplierIntakeBatchesTableBody .js-supplier-intake-view', function (e) {
                e.preventDefault();
                e.stopPropagation();
                const batchId = $(this).data('batch-id');
                if (batchId) scope.showBatchDetail(batchId);
            });
            $(document).on('click', '#supplierIntakeBatchesTableBody .js-supplier-intake-edit', function (e) {
                e.preventDefault();
                e.stopPropagation();
                var batchId = $(this).data('batch-id');
                if (!batchId) return;
                var batch = (scope.batches || []).find(function (b) {
                    return (b.id != null && String(b.id) === String(batchId)) || (b.batch_number != null && String(b.batch_number) === String(batchId));
                });
                if (batch && typeof _modal_supplier_receiver_checklist !== 'undefined' && _modal_supplier_receiver_checklist.show) {
                    _modal_supplier_receiver_checklist.show(batch);
                } else if (typeof Swal !== 'undefined') {
                    Swal.fire('Info', batch ? 'Edit modal not loaded. Please refresh the page.' : 'Batch not found.', 'info');
                }
            });
            $(document).on('click', '#supplierIntakeBatchesTableBody .js-supplier-intake-delete, #siKanbanBoard .js-supplier-intake-delete', function (e) {
                e.preventDefault();
                e.stopPropagation();
                var batchId = $(this).data('batch-id');
                if (!batchId) return;
                scope.deleteSupplierIntakeBatch(String(batchId));
            });
            $(document).on('click', '#supplierIntakeBatchesTableBody .js-supplier-intake-release-oil', function (e) {
                e.preventDefault();
                e.stopPropagation();
                var batchId = $(this).closest('tr.js-supplier-intake-row').data('batch-id');
                if (!batchId) {
                    if (typeof Swal !== 'undefined') Swal.fire('Info', 'Could not determine batch. Please try again.', 'info');
                    return;
                }
                var batch = (scope.batches || []).find(function (b) {
                    return (b.id != null && String(b.id) === String(batchId)) || (b.batch_number != null && String(b.batch_number) === String(batchId));
                });
                scope.releaseBatchToOilProduction(batchId, batch);
            });
            $(document).off('click.siDeliveryFfa').on('click.siDeliveryFfa', '#supplierIntakeBatchesTableBody .js-si-delivery-ffa', function (e) {
                e.preventDefault();
                e.stopPropagation();
                scope.showDeliveryFfa(String($(this).attr('data-group') || ''));
            });
            $(document).off('input.siInlineFfa').on('input.siInlineFfa', '#supplierIntakeBatchesTableBody input[name="siInlineFfa"]', function () {
                var id = String($(this).attr('data-oil-id'));
                var v = $(this).val();
                if (v === '' || v == null) delete scope._ffaDraft[id]; else scope._ffaDraft[id] = String(v);
                scope.refreshInlineFfa();
            });
            $(document).off('keydown.siInlineFfa').on('keydown.siInlineFfa', '#supplierIntakeBatchesTableBody input[name="siInlineFfa"]', function (e) {
                if (e.key !== 'Enter') return;
                e.preventDefault();
                var inputs = $('#supplierIntakeBatchesTableBody input[name="siInlineFfa"]');
                var next = inputs.eq(inputs.index(this) + 1);
                if (next.length) next.trigger('focus').trigger('select');
                else $('#siSaveInlineFfaBtn').trigger('focus');
            });
            $('#siSaveInlineFfaBtn').off('click').on('click', function (e) {
                e.preventDefault();
                scope.saveInlineFfa();
            });
            $('#siDeliveryFfaBody').off('input.siFfa').on('input.siFfa', 'input[name="siBagFfa"]', function () {
                scope.refreshDeliveryFfa();
            });
            $('#siDeliveryFfaBody').off('keydown.siFfa').on('keydown.siFfa', 'input[name="siBagFfa"]', function (e) {
                if (e.key !== 'Enter') return;
                e.preventDefault();
                var inputs = $('#siDeliveryFfaBody input[name="siBagFfa"]');
                var next = inputs.eq(inputs.index(this) + 1);
                if (next.length) next.trigger('focus').trigger('select');
                else $('#siDeliveryFfaSaveBtn').trigger('focus');
            });
            $('#siDeliveryFfaFillAllBtn').off('click').on('click', function (e) {
                e.preventDefault();
                var v = ($('#siDeliveryFfaAll').val() || '').trim();
                if (v === '') { $('#siDeliveryFfaAll').trigger('focus'); return; }
                $('#siDeliveryFfaBody input[name="siBagFfa"]').val(v);
                scope.refreshDeliveryFfa();
            });
            $('#siDeliveryFfaAll').off('keydown').on('keydown', function (e) {
                if (e.key === 'Enter') { e.preventDefault(); $('#siDeliveryFfaFillAllBtn').trigger('click'); }
            });
            $('#siDeliveryFfaSaveBtn').off('click').on('click', function (e) {
                e.preventDefault();
                scope.saveDeliveryFfa();
            });
            $('#siWeightBeforeProductionInput').off('input.siW').on('input.siW', function () {
                scope.refreshWeightNote();
            });
            $(document).on('click', '#siKanbanBoard .js-supplier-intake-sample-test-btn', function (e) {
                e.preventDefault();
                e.stopPropagation();
                var batchId = $(this).data('batch-id');
                var batch = batchId ? scope.batches.find(function (b) { return (b.id != null && String(b.id) === String(batchId)) || (b.batch_number != null && String(b.batch_number) === String(batchId)); }) : null;
                if (batch) scope.showSampleTest(batch);
            });
            $(document).on('click', '#siKanbanBoard .js-supplier-intake-release-oil', function (e) {
                e.preventDefault();
                e.stopPropagation();
                var batchId = $(this).data('batch-id');
                var batch = batchId ? scope.batches.find(function (b) { return (b.id != null && String(b.id) === String(batchId)) || (b.batch_number != null && String(b.batch_number) === String(batchId)); }) : null;
                scope.releaseBatchToOilProduction(batchId, batch);
            });
            $(document).on('click', '#siKanbanBoard .js-supplier-intake-view', function (e) {
                e.preventDefault();
                e.stopPropagation();
                var batchId = $(this).data('batch-id');
                if (batchId) scope.showBatchDetail(batchId);
            });
        },

        openAdjustStockChoice: () => {
            const scope = _supplierIntakeGrid;
            if (typeof Swal === 'undefined') {
                if (typeof _modal_supplier_intake_adjust_stock !== 'undefined' && _modal_supplier_intake_adjust_stock.show) {
                    _modal_supplier_intake_adjust_stock.show();
                }
                return;
            }
            Swal.fire({
                title: 'Quick stock entry',
                html: [
                    '<style>',
                    '.mac-choice-sub{color:var(--mac-text-secondary);font-size:.95rem;margin:0 0 1rem;}',
                    '.mac-choice-cards{display:grid;grid-template-columns:1fr 1fr;gap:.7rem;text-align:left;}',
                    '@media(max-width:480px){.mac-choice-cards{grid-template-columns:1fr;}}',
                    '.mac-choice-card{display:flex;flex-direction:column;gap:.3rem;padding:1rem;border:1.5px solid var(--mac-border);border-radius:var(--mac-radius-md,10px);background:var(--mac-bg-secondary);cursor:pointer;transition:border-color .12s ease,background .12s ease,box-shadow .12s ease;}',
                    '.mac-choice-card:hover{border-color:var(--mac-green);background:var(--mac-green-light);}',
                    '.mac-choice-card:focus{outline:none;box-shadow:none;}',
                    '.mac-choice-card:focus-visible{outline:2px solid var(--mac-green);outline-offset:2px;}',
                    '.mac-choice-card.selected{border-color:var(--mac-green)!important;background:var(--mac-green-light);box-shadow:inset 0 0 0 1px var(--mac-green);}',
                    '.mac-choice-card i{font-size:1.3rem;color:var(--mac-green);}',
                    '.mac-choice-card .t{font-weight:700;color:var(--mac-text);}',
                    '.mac-choice-card .d{font-size:.82rem;color:var(--mac-text-secondary);line-height:1.35;}',
                    '</style>',
                    '<p class="mac-choice-sub">Are you adding new bags or editing an existing batch?</p>',
                    '<div class="mac-choice-cards">',
                    '<button type="button" class="mac-choice-card" data-choice="add"><i class="fas fa-plus-circle"></i><span class="t">Adding</span><span class="d">Quick entry — no receiving checklist</span></button>',
                    '<button type="button" class="mac-choice-card" data-choice="edit"><i class="fas fa-pen-to-square"></i><span class="t">Editing</span><span class="d">Open the full batch form (receiver checklist)</span></button>',
                    '</div>'
                ].join(''),
                showCancelButton: true,
                confirmButtonText: 'Continue',
                cancelButtonText: 'Cancel',
                focusConfirm: false,
                didOpen: function () {
                    var cards = Swal.getPopup().querySelectorAll('.mac-choice-card');
                    cards.forEach(function (card) {
                        card.addEventListener('click', function () {
                            cards.forEach(function (c) { c.classList.remove('selected'); });
                            card.classList.add('selected');
                        });
                        card.addEventListener('dblclick', function () { Swal.clickConfirm(); });
                    });
                },
                preConfirm: function () {
                    var sel = Swal.getPopup().querySelector('.mac-choice-card.selected');
                    if (!sel) { Swal.showValidationMessage('Choose adding or editing'); return false; }
                    return sel.getAttribute('data-choice');
                }
            }).then(function (result) {
                if (!result.isConfirmed) return;
                if (result.value === 'add') {
                    if (typeof _modal_supplier_intake_adjust_stock !== 'undefined' && _modal_supplier_intake_adjust_stock.show) {
                        _modal_supplier_intake_adjust_stock.show();
                    } else {
                        Swal.fire('Error', 'Adjust stock modal not loaded. Please refresh the page.', 'error');
                    }
                } else {
                    scope.openAdjustStockEditPicker();
                }
            });
        },

        openAdjustStockEditPicker: () => {
            const scope = _supplierIntakeGrid;
            var list = (scope.batches && scope.batches.length) ? scope.batches : [];
            if (!list.length) {
                if (typeof Swal !== 'undefined') Swal.fire('Nothing to edit', 'There are no supplier intake batches loaded yet.', 'info');
                return;
            }
            var opts = {};
            list.forEach(function (b) {
                var id = b.id != null ? String(b.id) : '';
                if (!id) return;
                opts[id] = (b.batch_number || id) + ' — ' + (b.supplier_details || 'Supplier');
            });
            var keys = Object.keys(opts);
            if (!keys.length) {
                if (typeof Swal !== 'undefined') Swal.fire('Nothing to edit', 'No batches could be listed for editing.', 'info');
                return;
            }
            if (typeof Swal === 'undefined') return;
            Swal.fire({
                title: 'Edit which batch?',
                input: 'select',
                inputOptions: opts,
                showCancelButton: true,
                confirmButtonText: 'Open',
                cancelButtonText: 'Cancel'
            }).then(function (r) {
                if (!r.isConfirmed || !r.value) return;
                var batch = list.find(function (x) { return String(x.id) === String(r.value); });
                if (batch && typeof _modal_supplier_receiver_checklist !== 'undefined' && _modal_supplier_receiver_checklist.show) {
                    _modal_supplier_receiver_checklist.show(batch);
                } else if (typeof Swal !== 'undefined') {
                    Swal.fire('Error', 'Could not open the editor for that batch.', 'error');
                }
            });
        },

        filterBatches: () => {
            const scope = _supplierIntakeGrid;
            const searchTerm = ($('#searchSupplierIntakeInput').val() || '').toLowerCase();
            const statusFilter = $('#filterSupplierIntakeStatus').val();
            scope.filteredBatches = scope.batches.filter((b) => {
                const matchesSearch = !searchTerm ||
                    (b.batch_number && b.batch_number.toString().toLowerCase().indexOf(searchTerm) >= 0) ||
                    ((b.supplier_details || '').toString().toLowerCase().indexOf(searchTerm) >= 0) ||
                    ((b.delivery_note_ref || '').toString().toLowerCase().indexOf(searchTerm) >= 0) ||
                    ((b.product_type || '').toString().toLowerCase().indexOf(searchTerm) >= 0);
                const colKey = getSupplierColumnKey(b);
                const matchesStatus = !statusFilter || colKey === statusFilter;
                return matchesSearch && matchesStatus;
            });
            if (scope.currentView === 'kanban') {
                scope.renderKanbanIntake();
            } else {
                scope.renderBatches();
            }
            if (scope.currentView === 'weekly') scope.renderWeekly();
            if (scope.currentView === 'overview') scope.renderOverview();
        },

        toggleView: (view) => {
            const scope = _supplierIntakeGrid;
            scope.currentView = view;
            var board = document.getElementById('siKanbanBoard');
            var table = document.getElementById('siTableCard');
            var weekly = document.getElementById('siWeeklyCard');
            var overview = document.getElementById('siOverviewCard');
            if (board) board.style.display = (view === 'kanban') ? '' : 'none';
            if (table) table.style.display = (view === 'table') ? '' : 'none';
            if (weekly) weekly.style.display = (view === 'weekly') ? '' : 'none';
            if (overview) overview.style.display = (view === 'overview') ? '' : 'none';
            if (view === 'kanban') scope.renderKanbanIntake();
            else if (view === 'table') scope.renderBatches();
            else if (view === 'weekly') scope.loadWeeklySnapshot(false);
            else if (view === 'overview') scope.renderOverview();
            $('#siViewKanban').toggleClass('active', view === 'kanban');
            $('#siViewTable').toggleClass('active', view === 'table');
            $('#siMoreViewsBtn').toggleClass('active', view === 'weekly' || view === 'overview');
        },

        renderKanbanIntake: () => {
            const scope = _supplierIntakeGrid;
            if (typeof KanbanHelper === 'undefined') return;
            var esc = KanbanHelper._esc;
            KanbanHelper.render('siKanbanBoard', SUPPLIER_INTAKE_KANBAN_COLUMNS, scope.filteredBatches, getSupplierColumnKey, function (b) {
                var batchId = (b.id != null ? b.id : b.batch_number || '').toString();
                var batchNum = (b.batch_number || '—').toString();
                var dateStr = formatDate(b.date_received) || '—';
                var qtyStr = (b.quantity_kg != null ? _common.formatKg(b.quantity_kg) + ' kg' : '');
                var productStr = batchProductLabel(b) || '—';
                var supplierStr = (b.supplier_details || '—').toString();
                var colKey = getSupplierColumnKey(b);
                var sampleBtn = '';
                if (colKey === 'release_ready' || hasSupplierIntakeOfficialFfa(b)) {
                    sampleBtn = '';
                } else {
                    sampleBtn = '<button type="button" class="btn btn-sm btn-primary js-supplier-intake-sample-test-btn" data-batch-id="' + esc(batchId) + '" title="Record official bag FFA (one time)"><i class="fas fa-vial me-1"></i>Sample test</button>';
                }
                var releaseBtn = colKey === 'release_ready'
                    ? '<button type="button" class="btn btn-sm btn-primary js-supplier-intake-release-oil" data-batch-id="' + esc(batchId) + '" title="Release to Oil Production"><i class="fas fa-arrow-right me-1"></i>Release to Oil Production</button>'
                    : '';
                var viewBtn = '<button type="button" class="btn btn-sm btn-outline-secondary js-supplier-intake-view" data-batch-id="' + esc(batchId) + '" title="View"><i class="fas fa-eye"></i></button>';
                var deleteBtn = '<button type="button" class="btn btn-sm btn-outline-danger js-supplier-intake-delete" data-batch-id="' + esc(batchId) + '" title="Remove from intake"><i class="fas fa-trash-alt"></i></button>';
                if (!canEdit()) { sampleBtn = ''; releaseBtn = ''; deleteBtn = ''; }
                var html = '<div class="kanban-card js-supplier-intake-card" data-batch-id="' + batchId + '" data-kanban-id="' + esc(batchId) + '">';
                html += '<div class="kanban-card-title">' + esc(batchNum) + '</div>';
                if (typeof BatchStatus !== 'undefined') {
                    html += '<div class="kanban-card-status-row">' + BatchStatus.statusBadgeHtml(BatchStatus.getOilDisplayStatus(b)) + '</div>';
                }
                html += '<div class="kanban-card-meta">';
                if (productStr !== '—') html += '<div class="kanban-card-meta-item"><i class="fas fa-box"></i> ' + esc(productStr) + '</div>';
                if (supplierStr !== '—') html += '<div class="kanban-card-meta-item"><i class="fas fa-truck"></i> ' + esc(supplierStr) + '</div>';
                if (dateStr !== '—') html += '<div class="kanban-card-meta-item"><i class="fas fa-calendar"></i> ' + esc(dateStr) + '</div>';
                if (qtyStr) html += '<div class="kanban-card-meta-item"><i class="fas fa-weight-hanging"></i> ' + esc(qtyStr) + '</div>';
                if (b.official_ffa != null && b.official_ffa !== '') html += '<div class="kanban-card-meta-item"><i class="fas fa-vial"></i> FFA ' + ffaCellHtml(b) + '%</div>';
                var dec = ffaDecisionStatus(b);
                if (dec === 'pending' || dec === 'rejected') html += '<div class="kanban-card-meta-item"><span class="badge badge-stage-alert">' + esc(bagStatus(b).label) + '</span></div>';
                html += '</div>';
                html += '<div class="kanban-card-actions">' + sampleBtn + releaseBtn + viewBtn + deleteBtn + '</div>';
                html += '</div>';
                return html;
            });
        },

        loadBatches: async (forceRefresh) => {
            const scope = _supplierIntakeGrid;
            const tbody = $('#supplierIntakeBatchesTableBody');
            if (!tbody.length) return;
            tbody.html('<tr><td colspan="7" class="text-center text-muted py-4"><i class="fas fa-info-circle me-2"></i>Loading…</td></tr>');
            try {
                if (typeof dataFunctions === 'undefined' || !dataFunctions.getSupplierIntakeBatches) {
                    tbody.html('<tr><td colspan="7" class="text-center text-muted py-4"><i class="fas fa-info-circle me-2"></i>Data functions not available.</td></tr>');
                    return;
                }
                const all = await dataFunctions.getSupplierIntakeBatches('supplier_intake', null, forceRefresh);
                scope.batches = Array.isArray(all) ? all : [];
                scope.filterBatches();
                if (scope.currentView === 'kanban') scope.renderKanbanIntake();
                else scope.renderBatches();
                scope.loadWeeklySnapshot(forceRefresh).catch(function (err) {
                    console.warn('[Supplier Intake] loadWeeklySnapshot:', err);
                });
            } catch (e) {
                console.error('[Supplier Intake] loadBatches failed:', e);
                scope.batches = [];
                tbody.html('<tr><td colspan="7" class="text-center text-danger py-4">Failed to load batches.</td></tr>');
            }
        },

        renderBatches: () => {
            const scope = _supplierIntakeGrid;
            const tbody = $('#supplierIntakeBatchesTableBody');
            if (!tbody.length) return;
            tbody.empty();
            if (scope.filteredBatches.length === 0) {
                if (scope.batches.length === 0) {
                    tbody.html('<tr><td colspan="7" class="text-center text-muted py-4"><i class="fas fa-info-circle me-2"></i>No deliveries yet. Click New delivery to add bags.</td></tr>');
                } else {
                    tbody.html('<tr><td colspan="7" class="text-center text-muted py-4"><i class="fas fa-filter me-2"></i>No batches match your search.</td></tr>');
                }
                scope.refreshInlineFfa();
                return;
            }
            function groupKey(b) {
                var s = (b && b.supplier_details) ? String(b.supplier_details) : '—';
                var d = b && b.delivery_note_ref ? String(b.delivery_note_ref) : '—';
                var dt = formatDate(b && b.date_received) || '—';
                return (s + '|' + d + '|' + dt).toLowerCase();
            }
            var list = scope.filteredBatches.slice().sort(function (a, b) {
                var ga = groupKey(a);
                var gb = groupKey(b);
                if (ga < gb) return -1;
                if (ga > gb) return 1;
                var an = (a && a.batch_number) ? String(a.batch_number) : '';
                var bn = (b && b.batch_number) ? String(b.batch_number) : '';
                return an.localeCompare(bn, undefined, { numeric: true });
            });
            var lastGroup = null;
            var noInGroup = 0;
            scope._deliveryGroups = {};
            list.forEach(function (b) {
                var k = groupKey(b);
                (scope._deliveryGroups[k] = scope._deliveryGroups[k] || []).push(b);
            });
            var html = [];
            list.forEach((b) => {
                const batchId = (b.id != null ? b.id : b.batch_number || '').toString();
                const supplier = (b.supplier_details != null ? b.supplier_details : '—');
                var colKey = getSupplierColumnKey(b);
                var dec = ffaDecisionStatus(b);

                var gk = groupKey(b);
                if (gk !== lastGroup) {
                    lastGroup = gk;
                    noInGroup = 0;
                    var bags = scope._deliveryGroups[gk] || [];
                    var totalKg = 0;
                    bags.forEach(function (x) { var q = parseFloat(x.quantity_kg); if (!isNaN(q)) totalKg += q; });
                    var docsKnown = bags.some(function (x) { return Array.isArray(x.documents); });
                    var docCount = docsKnown ? Math.max.apply(null, bags.map(function (x) { return Array.isArray(x.documents) ? x.documents.length : 0; })) : null;
                    var waiting = bags.filter(isWaitingForFfa).length;
                    html.push('<tr class="supplier-intake-group-row">' +
                        '<td colspan="7" class="supplier-intake-group-cell">' +
                        '<span class="supplier-intake-group-title">' + escapeHtml(supplier || '—') + '</span>' +
                        '<span class="supplier-intake-group-meta">' + escapeHtml([
                            'Delivery note ' + (b.delivery_note_ref || '—'),
                            formatDate(b.date_received) || '—',
                            bags.length + (bags.length === 1 ? ' bag' : ' bags'),
                            _common.formatKg(totalKg) + ' kg',
                            'Documents: ' + (docCount == null ? '—' : docCount)
                        ].join(' · ')) + '</span>' +
                        (waiting && canEdit() ? '<button type="button" class="btn btn-sm btn-outline-primary si-delivery-ffa-btn js-si-delivery-ffa" data-group="' + escapeHtml(gk) + '">' +
                            '<i class="fas fa-vial me-1" aria-hidden="true"></i>FFA for this delivery · ' + waiting + ' waiting</button>' : '') +
                        '</td></tr>');
                }
                noInGroup++;

                var batchNumberCell = '<a href="#" class="supplier-intake-batch-number-link" role="button" data-batch-id="' + escapeHtml(batchId) + '">' + escapeHtml(b.batch_number || '—') + '</a>';
                var canType = canEdit() && isWaitingForFfa(b) && dec !== 'pending' && dec !== 'rejected';
                var ffaCell;
                var resultCell;
                if (canType) {
                    var draft = scope._ffaDraft[String(b.id)] || '';
                    ffaCell = '<input type="text" inputmode="decimal" class="form-control form-control-sm text-end si-ffa-inline" name="siInlineFfa" autocomplete="off" placeholder="—" data-oil-id="' + escapeHtml(b.id) + '" value="' + escapeHtml(draft) + '" aria-label="FFA percent for ' + escapeHtml(b.batch_number || 'bag') + '">';
                    resultCell = '<span class="si-ffa-result is-waiting">Waiting</span>';
                } else {
                    ffaCell = ffaCellHtml(b);
                    if (dec === 'pending') resultCell = '<span class="si-ffa-result is-decision">Out of spec · needs a decision</span>';
                    else if (dec === 'rejected') resultCell = '<span class="si-ffa-result is-decision">Rejected</span>';
                    else if (colKey === 'release_ready') resultCell = '<span class="si-ffa-result is-ready">In spec · Ready</span>';
                    else resultCell = '<span class="si-ffa-result is-waiting">' + escapeHtml(bagStatus(b).label) + '</span>';
                }

                var items = [];
                var mayEdit = canEdit();
                if (mayEdit && colKey === 'release_ready') items.push('<a class="dropdown-item js-supplier-intake-release-oil" href="#"><i class="fas fa-arrow-right me-2"></i>Release to Oil Production</a>');
                if (mayEdit && colKey !== 'release_ready' && !hasSupplierIntakeOfficialFfa(b)) items.push('<a class="dropdown-item js-supplier-intake-sample-test-btn" href="#" data-batch-id="' + escapeHtml(batchId) + '"><i class="fas fa-vial me-2"></i>Sample test</a>');
                items.push('<a class="dropdown-item js-supplier-intake-view" href="#" data-batch-id="' + escapeHtml(batchId) + '"><i class="fas fa-eye me-2"></i>View</a>');
                if (mayEdit) items.push('<a class="dropdown-item js-supplier-intake-edit" href="#" data-batch-id="' + escapeHtml(batchId) + '"><i class="fas fa-edit me-2"></i>Edit</a>');
                if (mayEdit) items.push('<a class="dropdown-item text-danger js-supplier-intake-delete" href="#" data-batch-id="' + escapeHtml(batchId) + '"><i class="fas fa-trash-alt me-2"></i>Delete</a>');
                const actionsCell = MacTableActions.render({ id: 'supplierIntakeActions' + batchId, items: items });

                html.push('<tr class="js-supplier-intake-row" data-batch-id="' + escapeHtml(batchId) + '">' +
                    '<td class="supplier-intake-col-no text-muted">' + noInGroup + '</td>' +
                    '<td class="supplier-intake-col-batch">' + batchNumberCell + '</td>' +
                    '<td class="supplier-intake-col-product">' + escapeHtml(batchProductLabel(b) || '—') + '</td>' +
                    '<td class="supplier-intake-col-qty text-end">' + (b.quantity_kg != null ? escapeHtml(_common.formatKg(b.quantity_kg)) : '—') + '</td>' +
                    '<td class="supplier-intake-col-ffa text-end">' + ffaCell + '</td>' +
                    '<td class="supplier-intake-col-result">' + resultCell + '</td>' +
                    '<td class="supplier-intake-col-actions mac-table-actions-col">' + actionsCell + '</td></tr>');
            });
            tbody.html(html.join(''));
            MacTableActions.init(document.getElementById('supplierIntakeBatchesTable'));
            scope.refreshInlineFfa();
        },

        /** Result column and the "Save N FFA results" button, from what is typed in the FFA boxes. */
        refreshInlineFfa: function () {
            const scope = _supplierIntakeGrid;
            var specOk = !!(scope._ffaSpec && scope._ffaSpec.green_limit != null);
            var n = 0, bad = 0;
            $('#supplierIntakeBatchesTableBody input[name="siInlineFfa"]').each(function () {
                var $in = $(this);
                var v = parseFfaInput($in.val());
                var $res = $in.closest('tr').find('.si-ffa-result');
                $res.removeClass('is-ready is-decision is-waiting');
                $in.removeClass('is-invalid is-valid');
                if (v === '') { $res.addClass('is-waiting').text('Waiting'); return; }
                if (isNaN(v)) { bad++; $in.addClass('is-invalid'); $res.addClass('is-decision').text('Enter 0 to 100'); return; }
                n++;
                if (!specOk) { $res.addClass('is-waiting').text('Entered'); return; }
                if (_common.oilFfaOutcome(scope._ffaSpec, v) === 'decision') {
                    $in.addClass('is-invalid');
                    $res.addClass('is-decision').text('Out of spec · needs a decision');
                } else {
                    $in.addClass('is-valid');
                    $res.addClass('is-ready').text('In spec · Ready');
                }
            });
            var btn = document.getElementById('siSaveInlineFfaBtn');
            if (btn) {
                btn.disabled = n === 0 || bad > 0;
                btn.innerHTML = '<i class="fas fa-save me-1"></i>Save ' + n + ' FFA result' + (n === 1 ? '' : 's');
            }
        },

        saveInlineFfa: async function () {
            const scope = _supplierIntakeGrid;
            var items = [];
            $('#supplierIntakeBatchesTableBody input[name="siInlineFfa"]').each(function () {
                var v = parseFfaInput($(this).val());
                if (v !== '' && !isNaN(v)) items.push({ oil_id: String($(this).attr('data-oil-id')), ffa: v });
            });
            if (!items.length) return;
            var btn = document.getElementById('siSaveInlineFfaBtn');
            if (btn) btn.disabled = true;
            try {
                if (typeof dataFunctions === 'undefined' || !dataFunctions.recordSupplierIntakeFfaBulk) throw new Error('Save not available. Refresh the page.');
                var res = await dataFunctions.recordSupplierIntakeFfaBulk(items);
                if (!res || res.success === false) throw new Error((res && res.error) || 'Could not save the FFA results');
                var failed = Array.isArray(res.failed) ? res.failed : [];
                var failedIds = {};
                failed.forEach(function (f) { if (f && f.oil_id != null) failedIds[String(f.oil_id)] = true; });
                // Saved bags drop their draft; failed ones keep what was typed.
                items.forEach(function (it) { if (!failedIds[it.oil_id]) delete scope._ffaDraft[it.oil_id]; });
                var parts = [];
                if (res.ready) parts.push(res.ready + ' ready for Oil Production');
                if (res.held) parts.push(res.held + ' waiting for an exec decision');
                if (typeof Swal !== 'undefined') {
                    if (failed.length) {
                        Swal.fire({ icon: 'warning', title: 'Some results were not saved', text: (parts.length ? 'Saved: ' + parts.join(', ') + '. ' : '') +
                            failed.length + ' not saved: ' + failed.map(function (f) { return f.error; }).filter(Boolean).join('; ') });
                    } else {
                        Swal.fire({ icon: 'success', title: 'FFA saved', text: parts.join(', ') + '.', timer: res.held ? 4000 : 2500, showConfirmButton: false });
                    }
                }
                await scope.loadBatches(true);
            } catch (e) {
                console.error('[Receiving] inline FFA save failed:', e);
                if (typeof Swal !== 'undefined') Swal.fire('Error', e.message || 'Failed to save the FFA results.', 'error');
                scope.refreshInlineFfa();
            }
        },

        loadWeeklySnapshot: function (forceRefresh) {
            const scope = _supplierIntakeGrid;
            if (typeof dataFunctions === 'undefined' || !dataFunctions.getSupplierIntakeWeeklyOilRows) {
                scope.weeklySnapshotLoaded = true;
                scope.weeklyOilRows = [];
                if (scope.currentView === 'weekly') scope.renderWeekly();
                return Promise.resolve();
            }
            return dataFunctions.getSupplierIntakeWeeklyOilRows(null, !!forceRefresh).then(function (rows) {
                scope.weeklyOilRows = Array.isArray(rows) ? rows : [];
                scope.weeklySnapshotLoaded = true;
                if (scope.currentView === 'weekly') scope.renderWeekly();
            }).catch(function (e) {
                console.error('[Supplier Intake] loadWeeklySnapshot:', e);
                scope.weeklyOilRows = [];
                scope.weeklySnapshotLoaded = true;
                if (scope.currentView === 'weekly') scope.renderWeekly();
            });
        },

        renderWeekly: () => {
            const scope = _supplierIntakeGrid;
            var tbody = document.getElementById('siWeeklyTableBody');
            var thead = document.getElementById('siWeeklyTableHead');
            var modeEl = document.getElementById('siWeeklyViewMode');
            var mode = (modeEl && modeEl.value) || scope.siWeeklyMode || 'in';
            scope.siWeeklyMode = mode;
            if (modeEl) modeEl.value = mode;
            var helpEl = document.getElementById('siWeeklyHelpText');
            if (helpEl) {
                helpEl.textContent = mode === 'out'
                    ? 'One row per week. Columns are ingredient types released to Oil Production (kg); Total is the row sum.'
                    : 'One row per week. Columns are ingredient types received (kg); Total is the row sum.';
            }
            if (!tbody) return;
            var weeklyColSpan = 1 + WEEKLY_INGREDIENT_COLUMN_KEYS.length + 1;
            if (!scope.weeklySnapshotLoaded) {
                if (thead) thead.innerHTML = '<tr><th class="si-weekly-th-week">Week</th><th class="text-end text-muted small" colspan="' + (WEEKLY_INGREDIENT_COLUMN_KEYS.length + 1) + '">…</th></tr>';
                tbody.innerHTML = '<tr><td colspan="' + weeklyColSpan + '" class="text-center text-muted py-4"><i class="fas fa-info-circle me-2"></i>Loading…</td></tr>';
                return;
            }
            var list = scope.weeklyOilRows || [];
            if (list.length === 0) {
                if (thead) {
                    var emptyHead = '<tr><th class="si-weekly-th-week">Week</th>';
                    WEEKLY_INGREDIENT_COLUMN_KEYS.forEach(function (k) {
                        emptyHead += '<th class="text-end si-weekly-th-ing">' + escapeHtml(productTypeLabel(k)) + '</th>';
                    });
                    emptyHead += '<th class="text-end fw-semibold si-weekly-th-total">Total</th></tr>';
                    thead.innerHTML = emptyHead;
                }
                tbody.innerHTML = '<tr><td colspan="' + weeklyColSpan + '" class="text-center text-muted py-4">No supplier intake rows for weekly breakdown.</td></tr>';
                return;
            }
            var searchTerm = ($('#searchSupplierIntakeInput').val() || '').toLowerCase();
            var filtered = list.filter(function (b) {
                if (!searchTerm) return true;
                var bn = (b.batch_number && b.batch_number.toString().toLowerCase()) || '';
                var pt = (b.product_type && b.product_type.toString().toLowerCase()) || '';
                return bn.indexOf(searchTerm) >= 0 || pt.indexOf(searchTerm) >= 0;
            });
            var byWeek = {};
            function ensureCell(wk, ing) {
                if (!byWeek[wk]) byWeek[wk] = {};
                if (!byWeek[wk][ing]) byWeek[wk][ing] = { stockIn: 0, stockOut: 0 };
            }
            filtered.forEach(function (b) {
                var ing = weeklyIngredientKeyFromBatch(b);
                if (b.date_received) {
                    var wkIn = getIsoWeekKey(b.date_received);
                    if (wkIn) {
                        ensureCell(wkIn, ing);
                        var qIn = parseFloat(b.receiving_kg != null ? b.receiving_kg : b.quantity_kg);
                        if (!isNaN(qIn)) byWeek[wkIn][ing].stockIn += qIn;
                    }
                }
                var st = (b.status || '').toLowerCase();
                if (st === 'production') {
                    var rel = b.weight_before_production_recorded_at || b.production_completed_at || b.created_at;
                    var wkOut = getIsoWeekKey(rel);
                    if (wkOut) {
                        ensureCell(wkOut, ing);
                        var qOut = b.weight_before_production_kg != null ? parseFloat(b.weight_before_production_kg) : parseFloat(b.quantity_kg);
                        if (!isNaN(qOut)) byWeek[wkOut][ing].stockOut += qOut;
                    }
                }
            });
            var weeks = Object.keys(byWeek).sort();
            var colKeys = WEEKLY_INGREDIENT_COLUMN_KEYS.slice();
            var numCols = 1 + colKeys.length + 1;
            function fmtKg(n) {
                if (n == null || isNaN(n) || n <= 0.0001) return '—';
                return _common.formatKg(n);
            }
            if (thead) {
                var headCells = '<tr><th class="si-weekly-th-week">Week</th>';
                colKeys.forEach(function (k) {
                    headCells += '<th class="text-end si-weekly-th-ing">' + escapeHtml(productTypeLabel(k)) + '</th>';
                });
                headCells += '<th class="text-end fw-semibold si-weekly-th-total">Total</th></tr>';
                thead.innerHTML = headCells;
            }
            if (weeks.length === 0) {
                tbody.innerHTML = '<tr><td colspan="' + numCols + '" class="text-center text-muted py-4">No data for the current search.</td></tr>';
                return;
            }
            var rowsHtml = [];
            weeks.forEach(function (week) {
                var ingMap = byWeek[week] || {};
                var rowTotal = 0;
                var tds = '<td class="si-weekly-td-week">' + escapeHtml(week) + '</td>';
                colKeys.forEach(function (ingKey) {
                    var v = ingMap[ingKey];
                    var raw = mode === 'out'
                        ? (v && v.stockOut != null ? v.stockOut : 0)
                        : (v && v.stockIn != null ? v.stockIn : 0);
                    var n = parseFloat(raw);
                    if (!isNaN(n) && n > 0.0001) rowTotal += n;
                    tds += '<td class="text-end si-weekly-td-num">' + escapeHtml(fmtKg(isNaN(n) ? 0 : n)) + '</td>';
                });
                tds += '<td class="text-end fw-semibold si-weekly-td-total">' + escapeHtml(fmtKg(rowTotal)) + '</td>';
                rowsHtml.push('<tr>' + tds + '</tr>');
            });
            tbody.innerHTML = rowsHtml.join('');
        },

        renderOverview: () => {
            const scope = _supplierIntakeGrid;
            var tbody = document.getElementById('siOverviewTableBody');
            if (!tbody) return;
            var list = scope.filteredBatches && scope.filteredBatches.length > 0 ? scope.filteredBatches : (scope.batches || []);
            var byIngredient = {};
            list.forEach(function (b) {
                var key = b.product_type || 'other';
                if (!byIngredient[key]) byIngredient[key] = 0;
                var qty = parseFloat(b.quantity_kg);
                if (!isNaN(qty)) byIngredient[key] += qty;
            });
            var keys = Object.keys(byIngredient).sort();
            var rows = keys.length === 0
                ? '<tr><td colspan="2" class="text-center text-muted py-4">No data for the selected filters.</td></tr>'
                : keys.map(function (key) {
                    var total = byIngredient[key];
                    var label = productTypeLabel(key);
                    var amount = (total != null && !isNaN(total)) ? _common.formatKg(total) : '—';
                    return '<tr><td>' + escapeHtml(label) + '</td><td class="text-end">' + escapeHtml(String(amount)) + '</td></tr>';
                }).join('');
            tbody.innerHTML = rows;
        },

        showSampleTest: (batch) => {
            const scope = _supplierIntakeGrid;
            if (!batch) return;
            if (hasSupplierIntakeOfficialFfa(batch)) {
                if (typeof Swal !== 'undefined') {
                    Swal.fire('Already recorded', 'Official FFA for this bag was already saved at supplier intake. Use the Quality Assurance module for any additional tests.', 'info');
                }
                return;
            }
            if (typeof _modal_quality_test === 'undefined' || !_modal_quality_test.show) {
                if (typeof Swal !== 'undefined') Swal.fire('Error', 'Sample test modal not loaded. Please refresh the page.', 'error');
                return;
            }
            var batchNumber = (batch.batch_number || '').toString();
            var context = {
                source: 'supplier-intake',
                oil_id: batch.id,
                batch_number: batchNumber,
                product_type: batch.product_type || null
            };
            _modal_quality_test.show(undefined, context);
        },

        showBatchDetail: (batchId) => {
            const scope = _supplierIntakeGrid;
            const b = (scope.batches || []).find((x) => (x.id != null ? x.id : x.batch_number) === batchId || String(x.id) === batchId || String(x.batch_number) === batchId);
            if (!b) {
                if (typeof Swal !== 'undefined') Swal.fire('Info', 'Batch not found.', 'info');
                return;
            }
            var line = function (label, value) {
                var v = value != null && value !== '' ? String(value) : '—';
                return '<p><strong>' + escapeHtml(label) + ':</strong> ' + escapeHtml(v) + '</p>';
            };
            var html = '<div class="text-start small">' +
                '<p><strong>Batch #:</strong> ' + escapeHtml(b.batch_number || '—') + '</p>' +
                line('Description', batchProductLabel(b) || b.product_type) +
                line('Date received', formatDate(b.date_received)) +
                line('Delivery note / PO', b.delivery_note_ref) +
                line('Supplier', b.supplier_details) +
                line('Receiving weight (kg)', b.quantity_kg != null ? _common.formatKg(b.quantity_kg) : '') +
                line('Carton / bulk bags', b.carton_bulk_bags) +
                line('Manufactured date', formatDate(b.manufactured_date)) +
                line('Best before date', formatDate(b.best_before_date)) +
                line('Official FFA (bag) %', b.official_ffa != null && b.official_ffa !== '' ? b.official_ffa : '') +
                (function () {
                    var d = b.ffa_decision;
                    if (!d || !d.status) return '';
                    if (d.status === 'pending') return line('FFA decision', 'Not in spec: waiting for Mark, Pete or Mike');
                    return line('FFA decision', (d.status === 'accepted' ? 'Accepted for production' : 'Rejected') +
                        (d.decided_by_name ? ' by ' + d.decided_by_name : '') + (d.decided_at ? ' on ' + formatDate(d.decided_at) : '') +
                        (d.note ? ' (' + d.note + ')' : ''));
                })() +
                // Older batches only: New delivery no longer asks for a per-bag reference.
                (b.reference ? line('Reference / PO', b.reference) : '') +
                (b.description ? line('Notes', b.description) : '') +
                line('Status', (function () {
                    var s = (b.status || '').toLowerCase();
                    if (s === 'intake' || s === 'awaiting_test') return bagStatus(b).label;
                    if (s === 'release_ready') return 'Release ready';
                    if (s === 'production') return 'Production';
                    return b.status || '—';
                })()) +
                line('Created by', b.created_by_name) +
                line('Updated by', b.updated_by_name);
            if (b.vehicle_clean != null || b.vehicle_enclosed != null || b.hazard_substances != null || b.pest_infestations != null || b.pallets_condition != null || b.raw_materials_condition != null) {
                html += '<hr class="my-2"><p class="mb-1"><strong>Receiving checks</strong></p>' +
                    line('Vehicle clean', b.vehicle_clean) +
                    line('Vehicle enclosed', b.vehicle_enclosed) +
                    line('Hazard substances', b.hazard_substances) +
                    line('Pest infestations', b.pest_infestations) +
                    line('Pallets condition', b.pallets_condition) +
                    line('Raw materials condition', b.raw_materials_condition);
                var checkNames = { vehicle_clean: 'Vehicle clean', vehicle_enclosed: 'Vehicle enclosed', hazard_substances: 'Hazard substances', pest_infestations: 'Pest infestations', pallets_condition: 'Pallets condition', raw_materials_condition: 'Raw materials condition' };
                var itemComments = b.item_comments || {};
                var itemPhotos = b.item_photos || {};
                Object.keys(checkNames).forEach(function (k) {
                    if (itemComments[k]) html += line(checkNames[k] + ' — what was wrong / action', itemComments[k]);
                    var photos = Array.isArray(itemPhotos[k]) ? itemPhotos[k].filter(function (p) { return p && p.file_link; }) : [];
                    if (photos.length && typeof FilePreview !== 'undefined') {
                        html += '<div class="mb-2">' + FilePreview.html(photos.map(function (p, i) {
                            var ext = (String(p.name || p.file_link).match(/\.[a-z0-9]{2,5}$/i) || [''])[0];
                            return { name: checkNames[k] + ' photo ' + (i + 1) + ext, file_link: p.file_link };
                        }), { size: 'sm' }) + '</div>';
                    } else if (photos.length) {
                        html += '<p>' + photos.map(function (p, i) {
                            return '<a target="_blank" rel="noopener noreferrer" href="' + escapeHtml(p.file_link) + '">' + escapeHtml(checkNames[k] + ' photo ' + (i + 1)) + '</a>';
                        }).join(' · ') + '</p>';
                    }
                });
            }
            if (b.receiving_comments != null && String(b.receiving_comments).trim() !== '') {
                html += line('Receiving comments', b.receiving_comments);
            }
            html += '</div>';
            if (typeof Swal !== 'undefined') Swal.fire({ title: 'Batch details', html, confirmButtonText: 'OK', width: '420px' });
        },

        releaseBatchToOilProduction: (batchId, batch) => {
            const scope = _supplierIntakeGrid;
            if (!batchId || !batch || typeof dataFunctions === 'undefined' || !dataFunctions.releaseSupplierIntakeToProductionWithWeights) {
                if (typeof Swal !== 'undefined') Swal.fire('Error', 'Unable to release batch. Please try again.', 'error');
                return;
            }
            scope._pendingOilRelease = { batchId: String(batchId), batch: batch };
            var first = batch.quantity_kg != null && batch.quantity_kg !== '' ? Number(batch.quantity_kg) : NaN;
            var elFirst = document.getElementById('siFirstWeightDisplay');
            var elInput = document.getElementById('siWeightBeforeProductionInput');
            if (elFirst) elFirst.textContent = !isNaN(first) ? (_common.formatKg(first) + ' kg') : '— (not recorded — still enter weight before production)';
            // Pre-filled with the intake weight: a bag that has not changed is one press of Release.
            if (elInput) elInput.value = !isNaN(first) ? _common.formatKg(first) : '';
            scope.refreshWeightNote();
            var modalEl = document.getElementById('supplierIntakeWeightBeforeProductionModal');
            if (modalEl && typeof bootstrap !== 'undefined') {
                bootstrap.Modal.getOrCreateInstance(modalEl).show();
                setTimeout(function () { if (elInput) { elInput.focus(); elInput.select(); } }, 300);
            } else if (typeof Swal !== 'undefined') {
                Swal.fire({
                    title: 'Weight before production (kg)',
                    html: '<p class="text-start small text-muted mb-2">Intake reference: ' + (!isNaN(first) ? _common.formatKg(first) + ' kg' : '—') + '</p><input type="text" inputmode="decimal" id="swalSiWeightBeforeProd" class="form-control js-kg-input" placeholder="kg">',
                    showCancelButton: true,
                    confirmButtonText: 'Release to Oil Production',
                    preConfirm: function () {
                        var v = document.getElementById('swalSiWeightBeforeProd');
                        var n = v ? _common.parseKg(v.value) : null;
                        if (n == null || isNaN(n) || n < 0) {
                            Swal.showValidationMessage('Enter a valid weight (kg)');
                            return false;
                        }
                        return n;
                    }
                }).then(function (res) {
                    if (res.isConfirmed && res.value != null) scope._runOilProductionRelease(res.value);
                });
            }
        },

        /** Under the weight box: same as intake, or how far below it (more than 50 kg warns the dashboard). */
        refreshWeightNote: function () {
            var note = document.getElementById('siWeightBeforeProdNote');
            var input = document.getElementById('siWeightBeforeProductionInput');
            var p = _supplierIntakeGrid._pendingOilRelease;
            if (!note || !input) return;
            var first = p && p.batch && p.batch.quantity_kg != null && p.batch.quantity_kg !== '' ? Number(p.batch.quantity_kg) : NaN;
            var w = _common.parseKg(input.value);
            note.classList.remove('is-ok', 'is-warn');
            if (w == null || isNaN(w) || w < 0) { note.classList.add('d-none'); note.textContent = ''; return; }
            note.classList.remove('d-none');
            var drop = !isNaN(first) ? first - w : 0;
            if (!isNaN(first) && Math.abs(drop) < 0.005) {
                note.classList.add('is-ok');
                note.textContent = 'Same as intake. ' + _common.formatKg(w) + ' kg comes off raw stock.';
            } else if (drop > 50) {
                note.classList.add('is-warn');
                note.textContent = _common.formatKg(drop) + ' kg less than at intake. Releasing will add a warning to the dashboard so someone can check for spillage or a short delivery.';
            } else {
                note.classList.add('is-ok');
                note.textContent = _common.formatKg(w) + ' kg comes off raw stock.';
            }
        },

        // ---- Record FFA for this delivery (every bag still waiting for a result) ----
        showDeliveryFfa: async function (groupKey) {
            const scope = _supplierIntakeGrid;
            var bags = (scope._deliveryGroups[groupKey] || []).filter(isWaitingForFfa);
            if (!bags.length) {
                if (typeof Swal !== 'undefined') Swal.fire('Nothing waiting', 'Every bag on this delivery already has an FFA result.', 'info');
                return;
            }
            scope._deliveryFfa = { bags: bags, spec: null };
            var b0 = bags[0];
            var limitText = '';
            $('#siDeliveryFfaSub').text([b0.supplier_details || '—', b0.delivery_note_ref || '—',
                bags.length + (bags.length === 1 ? ' bag waiting' : ' bags waiting')].join(' · '));
            $('#siDeliveryFfaAll').val('');
            $('#siDeliveryFfaBody').html(bags.map(function (b, i) {
                return '<tr data-oil-id="' + escapeHtml(b.id) + '">' +
                    '<td class="text-nowrap">' + escapeHtml(b.batch_number || '—') + '</td>' +
                    '<td>' + escapeHtml(batchProductLabel(b)) + '</td>' +
                    '<td class="text-end">' + (b.quantity_kg != null ? _common.formatKg(b.quantity_kg) : '—') + '</td>' +
                    '<td><input type="text" inputmode="decimal" class="form-control form-control-sm text-end" name="siBagFfa" autocomplete="off" placeholder="—" aria-label="FFA percent for ' + escapeHtml(b.batch_number || 'bag ' + (i + 1)) + '"></td>' +
                    '<td class="si-ffa-result is-waiting">No result yet, stays waiting</td></tr>';
            }).join(''));
            scope.refreshDeliveryFfa();
            var modalEl = document.getElementById('siDeliveryFfaModal');
            if (modalEl && typeof bootstrap !== 'undefined') {
                bootstrap.Modal.getOrCreateInstance(modalEl).show();
                setTimeout(function () { $('#siDeliveryFfaBody input[name="siBagFfa"]').first().trigger('focus'); }, 300);
            }
            var spec = await _common.loadOilFfaSpec();
            if (scope._deliveryFfa) scope._deliveryFfa.spec = spec;
            var g = spec && spec.green_limit != null ? Number(spec.green_limit) : NaN;
            limitText = isNaN(g) ? 'No FFA limit set' : 'In spec: FFA ' + g + '% or less';
            $('#siDeliveryFfaSub').text($('#siDeliveryFfaSub').text() + ' · ' + limitText);
            scope.refreshDeliveryFfa();
        },

        refreshDeliveryFfa: function () {
            var st = _supplierIntakeGrid._deliveryFfa;
            if (!st) return;
            var n = { ready: 0, decision: 0, blank: 0, bad: 0 };
            var heldNames = [];
            $('#siDeliveryFfaBody tr').each(function () {
                var $tr = $(this);
                var $in = $tr.find('input[name="siBagFfa"]');
                var v = parseFfaInput($in.val());
                var $res = $tr.find('.si-ffa-result');
                $res.removeClass('is-ready is-decision is-waiting');
                $in.removeClass('is-invalid is-valid');
                if (v === '') { n.blank++; $res.addClass('is-waiting').text('No result yet, stays waiting'); return; }
                if (isNaN(v)) { n.bad++; $in.addClass('is-invalid'); $res.addClass('is-decision').text('Enter 0 to 100'); return; }
                if (_common.oilFfaOutcome(st.spec, v) === 'decision') {
                    n.decision++;
                    $in.addClass('is-invalid');
                    $res.addClass('is-decision').html('<i class="fas fa-triangle-exclamation me-1" aria-hidden="true"></i>Not in spec, needs an exec decision');
                    heldNames.push($tr.children('td').first().text());
                } else {
                    n.ready++;
                    $in.addClass('is-valid');
                    $res.addClass('is-ready').html('<i class="fas fa-check me-1" aria-hidden="true"></i>Passes, goes to Ready');
                }
            });
            var parts = [];
            if (n.ready) parts.push('<strong class="text-success">' + n.ready + ' ready</strong>');
            if (n.decision) parts.push('<strong class="text-danger">' + n.decision + ' not in spec</strong>');
            if (n.blank) parts.push('<strong class="text-muted">' + n.blank + ' left blank</strong>');
            $('#siDeliveryFfaSummary').html(parts.join(' · '));
            var note = document.getElementById('siDeliveryFfaHeldNote');
            if (note) {
                note.classList.toggle('d-none', !heldNames.length);
                note.textContent = heldNames.length
                    ? heldNames.join(', ') + (heldNames.length === 1 ? ' is' : ' are') + ' not in spec, so ' + (heldNames.length === 1 ? 'it stays' : 'they stay') +
                      ' in Awaiting tests and Mark, Pete and Mike each get a task to accept or reject ' + (heldNames.length === 1 ? 'it' : 'them') + '. Not released.'
                    : '';
            }
            var toSave = n.ready + n.decision;
            var btn = document.getElementById('siDeliveryFfaSaveBtn');
            if (btn) {
                btn.disabled = toSave === 0 || n.bad > 0;
                btn.innerHTML = '<i class="fas fa-save me-1"></i>Save ' + (toSave ? toSave + ' result' + (toSave === 1 ? '' : 's') : 'results');
            }
        },

        saveDeliveryFfa: async function () {
            const scope = _supplierIntakeGrid;
            var items = [];
            $('#siDeliveryFfaBody tr').each(function () {
                var v = parseFfaInput($(this).find('input[name="siBagFfa"]').val());
                if (v !== '' && !isNaN(v)) items.push({ oil_id: String($(this).attr('data-oil-id')), ffa: v });
            });
            if (!items.length) return;
            var btn = document.getElementById('siDeliveryFfaSaveBtn');
            if (btn) btn.disabled = true;
            try {
                if (typeof dataFunctions === 'undefined' || !dataFunctions.recordSupplierIntakeFfaBulk) throw new Error('Save not available. Refresh the page.');
                var res = await dataFunctions.recordSupplierIntakeFfaBulk(items);
                if (!res || res.success === false) throw new Error((res && res.error) || 'Could not save the FFA results');
                var modalEl = document.getElementById('siDeliveryFfaModal');
                if (modalEl && typeof bootstrap !== 'undefined') { var m = bootstrap.Modal.getInstance(modalEl); if (m) m.hide(); }
                scope._deliveryFfa = null;
                var parts = [];
                if (res.ready) parts.push(res.ready + ' ready for Oil Production');
                if (res.held) parts.push(res.held + ' waiting for an exec decision');
                var failed = Array.isArray(res.failed) ? res.failed : [];
                if (typeof Swal !== 'undefined') {
                    if (failed.length) {
                        Swal.fire({ icon: 'warning', title: 'Some results were not saved', text: (parts.length ? 'Saved: ' + parts.join(', ') + '. ' : '') +
                            failed.length + ' not saved: ' + failed.map(function (f) { return f.error; }).filter(Boolean).join('; ') });
                    } else {
                        Swal.fire({ icon: 'success', title: 'FFA saved', text: parts.join(', ') + '.', timer: res.held ? 4000 : 2500, showConfirmButton: false });
                    }
                }
                await scope.loadBatches(true);
            } catch (e) {
                console.error('[Supplier Intake] delivery FFA save failed:', e);
                if (typeof Swal !== 'undefined') Swal.fire('Error', e.message || 'Failed to save the FFA results.', 'error');
                if (btn) btn.disabled = false;
            }
        },

        confirmWeightBeforeProductionRelease: async () => {
            const scope = _supplierIntakeGrid;
            var input = document.getElementById('siWeightBeforeProductionInput');
            var raw = input && input.value != null ? String(input.value).trim() : '';
            if (raw === '') {
                if (typeof Swal !== 'undefined') Swal.fire('Error', 'Enter weight before production (kg).', 'error');
                return;
            }
            var w2 = _common.parseKg(raw);
            if (w2 == null || isNaN(w2) || w2 < 0) {
                if (typeof Swal !== 'undefined') Swal.fire('Error', 'Enter a valid weight in kg.', 'error');
                return;
            }
            await scope._runOilProductionRelease(w2);
        },

        _runOilProductionRelease: async (weightBeforeKg) => {
            const scope = _supplierIntakeGrid;
            var p = scope._pendingOilRelease;
            if (!p || !p.batch || typeof dataFunctions === 'undefined' || !dataFunctions.releaseSupplierIntakeToProductionWithWeights) {
                if (typeof Swal !== 'undefined') Swal.fire('Error', 'Release session expired. Please try again.', 'error');
                return;
            }
            var batch = p.batch;
            var first = batch.quantity_kg != null && batch.quantity_kg !== '' ? Number(batch.quantity_kg) : NaN;
            var modalEl = document.getElementById('supplierIntakeWeightBeforeProductionModal');
            try {
                const result = await dataFunctions.releaseSupplierIntakeToProductionWithWeights(batch.id, {
                    weight_before_production_kg: weightBeforeKg,
                    first_weight_kg: !isNaN(first) ? first : null,
                    batch_number: batch.batch_number || null
                });
                var resolved = result && (result.data !== undefined ? result.data : result);
                var success = resolved && resolved.success !== false;
                if (success) {
                    var dropWarn = !isNaN(first) && first - weightBeforeKg > 50;
                    if (modalEl && typeof bootstrap !== 'undefined') {
                        var inst = bootstrap.Modal.getInstance(modalEl);
                        if (inst) inst.hide();
                    }
                    scope._pendingOilRelease = null;
                    if (typeof Swal !== 'undefined') {
                        if (dropWarn) {
                            Swal.fire({
                                icon: 'warning',
                                title: 'Released — dashboard warning',
                                html: 'The weight before production is more than <strong>50 kg</strong> below intake weight. A warning has been added to the <strong>dashboard</strong>.',
                                confirmButtonText: 'Open Oil Production'
                            }).then(function (res) {
                                scope.loadBatches(true);
                                if (res && res.isConfirmed && typeof HandoffDialog !== 'undefined') {
                                    HandoffDialog.showOilReleaseToProduction(batch);
                                } else if (typeof _appRouter !== 'undefined' && _appRouter.routeTo) {
                                    _appRouter.routeTo('oil-production-grid');
                                }
                            });
                        } else {
                            scope.loadBatches(true);
                            if (typeof HandoffDialog !== 'undefined' && HandoffDialog.showOilReleaseToProduction) {
                                HandoffDialog.showOilReleaseToProduction(batch);
                            } else if (typeof _appRouter !== 'undefined' && _appRouter.routeTo) {
                                _appRouter.routeTo('oil-production-grid');
                            }
                        }
                    } else {
                        scope.loadBatches(true);
                    }
                } else {
                    throw new Error(resolved && (resolved.error || resolved.message) ? (resolved.error || resolved.message) : 'Release failed');
                }
            } catch (e) {
                console.error('[Supplier Intake] release to oil production failed:', e);
                if (typeof Swal !== 'undefined') Swal.fire('Error', e.message || 'Failed to release batch to Oil Production.', 'error');
            }
        },

        deleteSupplierIntakeBatch: (batchId) => {
            const scope = _supplierIntakeGrid;
            if (!batchId || typeof dataFunctions === 'undefined' || !dataFunctions.deactivateSupplierIntakeOilBatch) {
                if (typeof Swal !== 'undefined') Swal.fire('Error', 'Remove is not available. Refresh the page.', 'error');
                return;
            }
            var batch = (scope.batches || []).find(function (b) {
                return String(b.id) === String(batchId);
            });
            var label = (batch && batch.batch_number) ? String(batch.batch_number) : String(batchId);
            var run = async function () {
                try {
                    var res = await dataFunctions.deactivateSupplierIntakeOilBatch(batchId, null);
                    var resolved = res && (res.data !== undefined ? res.data : res);
                    var ok = resolved && resolved.success !== false && (resolved.error == null || resolved.error === '');
                    if (!ok) {
                        throw new Error((resolved && (resolved.error || resolved.message)) ? (resolved.error || resolved.message) : 'Remove failed');
                    }
                    if (typeof Swal !== 'undefined') {
                        Swal.fire({ icon: 'success', title: 'Removed', text: label + ' was removed from Supplier Intake.', timer: 2200, showConfirmButton: false });
                    }
                    await scope.loadBatches(true);
                } catch (err) {
                    console.error('[Supplier Intake] delete batch', err);
                    if (typeof Swal !== 'undefined') {
                        Swal.fire('Error', (err && err.message) ? err.message : 'Could not remove this batch.', 'error');
                    }
                }
            };
            if (typeof Swal !== 'undefined') {
                Swal.fire({
                    title: 'Remove batch?',
                    html: '<p class="text-start small mb-0">This removes <strong>' + escapeHtml(label) + '</strong> from Supplier Intake. Batches already sent to Oil Production cannot be removed here.</p>',
                    icon: 'warning',
                    showCancelButton: true,
                    confirmButtonText: 'Remove',
                    confirmButtonColor: '#dc3545',
                    cancelButtonText: 'Cancel'
                }).then(function (r) {
                    if (r.isConfirmed) run();
                });
            } else if (window.confirm('Remove batch ' + label + ' from Supplier Intake?')) {
                run();
            }
        },

        exportBatches: () => {
            const scope = _supplierIntakeGrid;
            const list = scope.filteredBatches.length > 0 ? scope.filteredBatches : scope.batches;
            if (!list || list.length === 0) {
                if (typeof Swal !== 'undefined') Swal.fire('Info', 'No batches to export', 'info');
                return;
            }
            const columns = [
                { key: 'batch_number', label: 'Batch #' },
                { key: 'product_type', label: 'Description' },
                { key: 'date_received', label: 'Date received' },
                { key: 'delivery_note_ref', label: 'Delivery note / PO' },
                { key: 'supplier_details', label: 'Supplier' },
                { key: 'quantity_kg', label: 'Weight (kg)' },
                { key: 'adjust_stock_ffa', label: 'Recorded FFA (adjust stock) %' },
                { key: 'official_ffa', label: 'Official FFA (bag) %' },
                { key: 'status', label: 'Status' }
            ];
            if (typeof exportUtils !== 'undefined' && exportUtils.exportToCSV) {
                exportUtils.exportToCSV(list, 'supplier_intake_batches', columns);
            } else if (typeof Swal !== 'undefined') {
                Swal.fire('Error', 'Export utility not available', 'error');
            }
        }
    };
}();

window.initializeSupplierIntakeGrid = function () {
    if (typeof _supplierIntakeGrid !== 'undefined' && _supplierIntakeGrid.init) {
        _supplierIntakeGrid.init();
    }
};
