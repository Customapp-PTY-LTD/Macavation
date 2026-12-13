/**
 * Modal: New Delivery (Grower Intake). Was "Create kernel batch".
 * Parent calls show(); modal owns init, show, clearForm, save.
 * Uses container id: createKernelBatchModal
 */
var _modal_grower_create_kernel_batch = (function () {
    'use strict';

    var CONTAINER_ID = 'createKernelBatchModal';
    var CREATE_ACTION_KEY = 'grower.intake.create';

    function canCreateIntakeBatch() {
        if (typeof actionAccess !== 'undefined' && actionAccess.denyUnless) {
            return actionAccess.denyUnless(CREATE_ACTION_KEY, 'You do not have permission to create kernel intake batches.');
        }
        if (typeof hasAction === 'function' && !hasAction(CREATE_ACTION_KEY)) {
            if (typeof Swal !== 'undefined') {
                Swal.fire('Not permitted', 'You do not have permission to create kernel intake batches.', 'warning');
            }
            return false;
        }
        return true;
    }

    function applyCreateBatchActionGates() {
        if (typeof actionAccess !== 'undefined' && actionAccess.apply) {
            var modalEl = document.getElementById(CONTAINER_ID);
            if (modalEl) actionAccess.apply(modalEl);
        }
    }

    var SUPPLIER_TYPES = ['nis_supplier', 'supplier', 'both'];
    /** True after user edits batch number; date-only changes won't overwrite until grower changes or Refresh. */
    var _batchNumberUserCustom = false;
    /** Set when modal is opened from the procurement calendar; cleared on close or save. */
    var _pendingProcurementId = null;
    var _pendingGrowerNameOverride = null;
    /** The planned truck being booked in (from the plan payload), its storage area choices, and the radio pick. */
    var _planTruck = null;
    var _planAreas = [];
    var _chosenArea = '';
    /** Book-in split: the last _splitBags bags went to _splitArea instead (tagged after save). */
    var _splitOn = false;

    var EDIT_BATCH_NUMBER_KEY = 'grower_intake.edit_batch_number';
    var DOC_FOLDER = 'Macavation/Deliveries';

    // ---- New Delivery state (reset on every show) ----
    /** [{no, desc, kg}] kg is the raw input string; saved values are parsed to plain numbers. */
    var _bags = [];
    var _nextBagNo = 1;
    /** 'stable' (a deleted number is never reused) or 'renumber' (1..N on delete). */
    var _bagNumbering = 'stable';
    // Where bags are weighed (Kernel Pipeline Settings 'bag_weighing'): 'silo' lets bags be estimated here.
    var _bagWhere = 'silo';
    var _transporters = [];
    var _transportTypes = [];
    /** False when get_kernel_pipeline_config failed: transporter / type are then optional so saving still works. */
    var _configLoaded = false;
    var _collectionAddresses = [];
    var _selectedCollection = [];
    var _supplierLoadSeq = 0;
    var _docs = [];
    var _uploadsInFlight = 0;
    /** Read the proof of delivery: one read at a time; _podSeq drops a reply that arrives after the modal reopened. */
    var _podBusy = false;
    var _podSeq = 0;
    /** Opened from "POD received on WhatsApp": that inbox row is closed as booked when the delivery saves. */
    var _pendingPodInboxId = null;
    /** The WhatsApp POD the form was opened from ({item, truck, areas}), for Start again. */
    var _podItem = null;
    /** The pipeline config load started by show(), so a WhatsApp POD can wait for the transporter lists. */
    var _configReady = Promise.resolve();
    /**
     * Half-typed delivery (Speedy, 11 Dec 2026): kept on this device per person, one for a plain New
     * delivery and one per planned truck, so closing the form to look at something else loses nothing.
     * Cleared on Save, Discard delivery or Start again. Older than DRAFT_DAYS is dropped.
     */
    var DRAFT_DAYS = 7;
    var _draftKey = null;
    var _draftTimer = null;
    /** True while show() resets or restores the form, so those changes are not saved as typing. */
    var _draftPaused = false;
    /** The form as the WhatsApp POD filled it: not worth keeping until something is changed. */
    var _draftBaseline = null;
    /** Supplier search: matching options and the highlighted one. */
    var _comboItems = [];
    var _comboActive = -1;
    /** Load references used in the last 3 weeks (get_recent_load_refs), for the suggestions and the hint. */
    var _recentLoads = [];
    /** The transporter's invoice attached here (usually later, from My Day): [{file_id, file_link, name}]. */
    var _invoiceDocs = [];
    /** The load cost box is typed into by hand (a suggested cost from the load is not "typed"). */
    var _loadCostTyped = false;

    function esc(v) {
        if (typeof _common !== 'undefined' && _common.escapeHtml) return _common.escapeHtml(v == null ? '' : String(v));
        return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function fmtKg(v) {
        if (typeof _common !== 'undefined' && _common.formatKg) return _common.formatKg(v);
        var n = Number(v);
        return isFinite(n) ? n.toFixed(2) : '';
    }

    function numOrNull(raw) {
        if (typeof _common !== 'undefined' && _common.parseKg) return _common.parseKg(raw);
        var t = String(raw == null ? '' : raw).replace(/,/g, '').trim();
        if (t === '') return null;
        var n = parseFloat(t);
        return isFinite(n) ? n : null;
    }

    function byId(id) { return document.getElementById(id); }

    function canEditBatchNumber() {
        return typeof window.hasAction === 'function' && window.hasAction(EDIT_BATCH_NUMBER_KEY);
    }

    function bagTotal() {
        return _bags.reduce(function (sum, b) {
            var n = numOrNull(b.kg);
            return sum + (n != null && n > 0 ? n : 0);
        }, 0);
    }

    /** A bag the user gave its own estimate (typed, then tagged est.): it keeps its figure. */
    function isOwnEstimate(b) {
        return !!(b && b.est && b.own && numOrNull(b.kg) != null && numOrNull(b.kg) > 0);
    }

    /**
     * Mike's rule: supplier's weight / number of bags. Bags with their own estimate (Mike 16 Nov)
     * keep it, and the remaining bags share what is left. null when nothing is left to share.
     */
    function spreadKg(bags, n) {
        var declared = numOrNull(byId('intakeBatchWetNis') && byId('intakeBatchWetNis').value);
        if (declared == null || declared <= 0 || !(n > 0)) return null;
        var own = bags.filter(isOwnEstimate);
        var left = declared - own.reduce(function (s, b) { return s + numOrNull(b.kg); }, 0);
        var share = n - own.length;
        if (share <= 0 || left <= 0) return null;
        return Math.round(left / share * 100) / 100;
    }

    function averageBagKg() {
        return spreadKg(_bags, _bags.length);
    }

    function estimatesAllowed() { return _bagWhere === 'silo'; }

    function setText(id, text) {
        var el = byId(id);
        if (el) el.textContent = text;
    }

    function showInline(id, text) {
        var el = byId(id);
        if (!el) return;
        if (text) { el.textContent = text; el.style.display = ''; }
        else { el.textContent = ''; el.style.display = 'none'; }
    }

    var api = {
        init: function () {
            // init() runs at script load AND again from the Grower Intake grid after the modal HTML
            // is inserted. Bind once per inserted modal DOM, or every listener fires twice (two bags
            // deleted per click, two saves per Save).
            var bindMarker = document.getElementById(CONTAINER_ID);
            if (bindMarker && bindMarker.getAttribute('data-kp-bound') === '1') return;
            if (bindMarker) bindMarker.setAttribute('data-kp-bound', '1');
            applyCreateBatchActionGates();
            var saveBtn = document.getElementById('saveCreateKernelBatchBtn');
            if (saveBtn) saveBtn.addEventListener('click', function (e) { e.preventDefault(); api.save(); });
            // Clear pending procurement on cancel / close
            var modalEl = document.getElementById(CONTAINER_ID);
            if (modalEl) {
                // Keep what was typed before anything below resets it.
                modalEl.addEventListener('hide.bs.modal', function () { api._draftFlush(); api._comboClose(); });
                modalEl.addEventListener('hidden.bs.modal', function () {
                    _pendingProcurementId = null;
                    _pendingGrowerNameOverride = null;
                    _pendingPodInboxId = null;
                    _podItem = null;
                    api._resetBookInUi();
                });
                var splitAdd = document.getElementById('intakeSplitAddBtn');
                if (splitAdd) splitAdd.addEventListener('click', function (e) { e.preventDefault(); api._openSplit(); });
                var splitBags = document.getElementById('intakeSplitBags');
                if (splitBags) splitBags.addEventListener('input', function () { api._updatePlaced(); });
                var splitArea = document.getElementById('intakeSplitArea');
                if (splitArea) splitArea.addEventListener('change', function () { api._updatePlaced(); });
                var areaOpts = document.getElementById('intakeBookInAreaOptions');
                if (areaOpts) areaOpts.addEventListener('change', function (e) {
                    if (e.target && e.target.name === 'intakeBookInArea') api._setChosenArea(e.target.value);
                });
            }
            api._bindSupplierCombo();
            api._bindDraft();
            var loadRefEl = byId('intakeLoadRef');
            if (loadRefEl) loadRefEl.addEventListener('input', function () { api._updateLoadRefHint(); api._suggestLoadCost(); api._updateLoadCostHint(); });
            var loadCostEl = byId('intakeLoadCost');
            if (loadCostEl) loadCostEl.addEventListener('input', function () { _loadCostTyped = loadCostEl.value.trim() !== ''; api._updateLoadCostHint(); });
            var invFile = byId('intakeInvoiceFile');
            if (invFile) invFile.addEventListener('change', function () { api._uploadInvoice(invFile); });
            var invList = byId('intakeInvoiceList');
            if (invList) invList.addEventListener('click', function (e) {
                var b = e.target && e.target.closest ? e.target.closest('[data-inv-del]') : null;
                if (!b) return;
                e.preventDefault();
                _invoiceDocs.splice(parseInt(b.getAttribute('data-inv-del'), 10), 1);
                api._renderInvoiceDocs();
                api._draftSoon();
            });
            var notTested = byId('intakeQualityNotTested');
            if (notTested) notTested.addEventListener('change', function () { api._syncQuality(); });
            var addSupplierBtn = document.getElementById('intakeAddSupplierBtn');
            if (addSupplierBtn) addSupplierBtn.addEventListener('click', function (e) { e.preventDefault(); api.showAddSupplierForm(); });
            var newSupplierSubmit = document.getElementById('intakeNewSupplierSubmitBtn');
            if (newSupplierSubmit) newSupplierSubmit.addEventListener('click', function (e) { e.preventDefault(); api.submitNewSupplierForm(); });
            var newSupplierCancel = document.getElementById('intakeNewSupplierCancelBtn');
            if (newSupplierCancel) newSupplierCancel.addEventListener('click', function (e) { e.preventDefault(); api.hideAddSupplierForm(); });
            var refreshBatchBtn = document.getElementById('intakeRefreshBatchNumberBtn');
            if (refreshBatchBtn) refreshBatchBtn.addEventListener('click', function (e) { e.preventDefault(); api._refreshSuggestedBatchNumber(true); });
            var batchNumInput = document.getElementById('intakeBatchNumber');
            if (batchNumInput) {
                batchNumInput.addEventListener('input', function () { _batchNumberUserCustom = true; });
            }
            var dateEl = document.getElementById('intakeBatchReceivedDate');
            if (dateEl) {
                dateEl.removeEventListener('change', api._onReceivedDateChange);
                dateEl.addEventListener('change', api._onReceivedDateChange);
            }
            var declEl = byId('intakeBatchWetNis');
            if (declEl) declEl.addEventListener('input', function () { api._syncEstimates(); api._updateCalcs(); api._updateSpread(); });
            var spreadCount = byId('intakeSpreadCount');
            if (spreadCount) {
                spreadCount.addEventListener('input', api._updateSpread);
                spreadCount.addEventListener('keydown', function (e) {
                    if (e.key !== 'Enter') return;
                    e.preventDefault();
                    api._spreadBags();
                });
            }
            var spreadBtn = byId('intakeSpreadBtn');
            if (spreadBtn) spreadBtn.addEventListener('click', function (e) { e.preventDefault(); api._spreadBags(); });
            var addBagBtn = byId('intakeAddBagBtn');
            if (addBagBtn) addBagBtn.addEventListener('click', function (e) { e.preventDefault(); api._addBag(api._readAddCount()); });
            var addCountEl = byId('intakeAddBagCount');
            if (addCountEl) addCountEl.addEventListener('keydown', function (e) {
                if (e.key !== 'Enter') return;
                e.preventDefault();
                api._addBag(api._readAddCount());
            });
            var bagsBody = byId('intakeBagsBody');
            if (bagsBody) {
                bagsBody.addEventListener('input', function (e) {
                    var t = e.target;
                    if (!t || !t.getAttribute) return;
                    var idx = parseInt(t.getAttribute('data-bag-idx'), 10);
                    if (isNaN(idx) || !_bags[idx]) return;
                    if (t.getAttribute('data-bag-field') === 'kg') {
                        // Typing a weight means this bag was weighed - unless it is already the user's own estimate.
                        var tb = _bags[idx];
                        tb.kg = t.value;
                        if (tb.est && !tb.own) { tb.est = false; api._paintBagRow(idx); }
                        else if (tb.est && tb.own) { api._paintBagRow(idx); api._syncEstimates(); }
                        api._updateCalcs();
                    }
                });
                bagsBody.addEventListener('focusout', function (e) {
                    var t = e.target;
                    if (!t || !t.getAttribute || t.getAttribute('data-bag-field') !== 'kg') return;
                    var idx = parseInt(t.getAttribute('data-bag-idx'), 10);
                    if (isNaN(idx) || !_bags[idx]) return;
                    // Cleared again: back to the average (only where estimates are allowed).
                    if (String(t.value || '').trim() === '' && estimatesAllowed() &&
                        numOrNull(byId('intakeBatchWetNis') && byId('intakeBatchWetNis').value) > 0) {
                        _bags[idx].est = true;
                        _bags[idx].own = false;
                        api._syncEstimates();
                        api._paintBagRow(idx);
                        api._updateCalcs();
                    }
                });
                bagsBody.addEventListener('change', function (e) {
                    var t = e.target;
                    if (!t || !t.getAttribute) return;
                    var idx = parseInt(t.getAttribute('data-bag-idx'), 10);
                    if (isNaN(idx) || !_bags[idx]) return;
                    if (t.getAttribute('data-bag-field') === 'desc') _bags[idx].desc = t.value;
                });
                bagsBody.addEventListener('click', function (e) {
                    var tog = e.target && e.target.closest ? e.target.closest('[data-bag-toggle]') : null;
                    if (tog) {
                        e.preventDefault();
                        api._toggleBagEstimate(parseInt(tog.getAttribute('data-bag-toggle'), 10));
                        return;
                    }
                    var btn = e.target && e.target.closest ? e.target.closest('[data-bag-del]') : null;
                    if (!btn) return;
                    e.preventDefault();
                    api._deleteBag(parseInt(btn.getAttribute('data-bag-del'), 10));
                });
            }
            var addTrBtn = byId('intakeAddTransporterBtn');
            if (addTrBtn) addTrBtn.addEventListener('click', function (e) { e.preventDefault(); api._toggleTransporterForm(true); });
            var trCancel = byId('intakeNewTransporterCancelBtn');
            if (trCancel) trCancel.addEventListener('click', function (e) { e.preventDefault(); api._toggleTransporterForm(false); });
            var trSave = byId('intakeNewTransporterSaveBtn');
            if (trSave) trSave.addEventListener('click', function (e) { e.preventDefault(); api._saveNewTransporter(); });
            var cpWrap = byId('intakeCollectionPoints');
            if (cpWrap) cpWrap.addEventListener('change', function (e) {
                var t = e.target;
                if (!t || !t.getAttribute || t.getAttribute('data-cp-idx') == null) return;
                var addr = _collectionAddresses[parseInt(t.getAttribute('data-cp-idx'), 10)];
                if (addr == null) return;
                var at = _selectedCollection.indexOf(addr);
                if (t.checked && at < 0) _selectedCollection.push(addr);
                if (!t.checked && at >= 0) _selectedCollection.splice(at, 1);
            });
            var docsToggle = byId('intakeDocsToggleBtn');
            if (docsToggle) docsToggle.addEventListener('click', function (e) {
                e.preventDefault();
                var body = byId('intakeDocsBody');
                if (!body) return;
                var open = body.style.display === 'none';
                body.style.display = open ? '' : 'none';
                docsToggle.textContent = open ? 'Minimise \u25B4' : 'Maximise \u25BE';
                docsToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
            });
            var docsInput = byId('intakeDeliveryDocs');
            if (docsInput) docsInput.addEventListener('change', function () { api._uploadDocs(docsInput); });
            // Read the proof of delivery (AI): the button opens the camera / file picker.
            var podBtn = byId('intakePodBtn');
            var podFile = byId('intakePodFile');
            if (podBtn && podFile) {
                podBtn.addEventListener('click', function (e) { e.preventDefault(); if (!_podBusy) podFile.click(); });
                podFile.addEventListener('change', function () { api._readPod(podFile); });
            }
            // A yellow "check this" box goes back to normal once the person has touched it.
            var podForm = byId('createKernelBatchForm');
            if (podForm) ['input', 'change'].forEach(function (ev) {
                podForm.addEventListener(ev, function (e) {
                    if (e.isTrusted && e.target && e.target.classList) e.target.classList.remove('nd-pod-check');
                });
            });
        },

        // ---------- Read the proof of delivery (AI) ----------

        /** Clears the POD card and every highlight (every show()). */
        _resetPod: function () {
            _podBusy = false;
            _podSeq += 1;
            api._podBusyUi(false);
            var res = byId('intakePodResult');
            if (res) { res.innerHTML = ''; res.style.display = 'none'; }
            document.querySelectorAll('#createKernelBatchForm .nd-pod-check, #createKernelBatchForm .nd-pod-filled').forEach(function (el) {
                el.classList.remove('nd-pod-check');
                el.classList.remove('nd-pod-filled');
            });
        },

        /**
         * Book in from a POD sent on WhatsApp (Grower Intake "POD received on WhatsApp").
         * item = a get_intake_pod_inbox row. truck/areas = a matching Expected truck, when there is one.
         * The form opens as usual, then fills from the reading the WhatsApp line already made, with
         * the photo already in Supporting Documents. Nothing is read again (no second AI call).
         */
        showFromPodInbox: async function (item, truck, areas, extra) {
            if (!item) return;
            // Opens clean, then this POD's own kept copy (if it was half typed before) or its reading.
            // Its own key, so it never overwrites a half-typed plain delivery or planned truck.
            if (truck) api.showFromProcurement(truck, areas, { noDraft: true });
            else await api.show({ noDraft: true });
            if (!byId('intakePodResult')) return;
            _pendingPodInboxId = item.id || null;
            _podItem = { item: item, truck: truck, areas: areas };
            _draftPaused = true;
            _draftKey = api._draftStoreKey(truck && truck.id ? truck.id : null) + '.pod.' + (item.id || 'none');
            var kept = extra && extra.noDraft ? null : api._draftRead(_draftKey);
            var seq = _podSeq;
            var who = item.sent_by_name ? ' by ' + esc(item.sent_by_name) : '';
            var res = byId('intakePodResult');
            if (kept) {
                api._showDraftBar(kept);
                _draftPaused = false;
                if (res) {
                    res.innerHTML = '<div class="text-muted"><i class="fab fa-whatsapp me-1" aria-hidden="true"></i>Sent on WhatsApp' + who + '. Your changes to it were kept.</div>';
                    res.style.display = '';
                }
                await api._draftApply(kept);
                return;
            }
            await _configReady;
            await api._podSupplierNames();
            _draftPaused = false;
            if (seq !== _podSeq) return; // closed / reopened meanwhile
            if (item.file_link && /^https?:\/\//i.test(item.file_link)) {
                _docs.push({ file_id: item.file_id || item.file_link, file_link: item.file_link, name: item.file_name || 'POD from WhatsApp' });
                api._renderDocs();
            }
            _draftPaused = true;
            var html = api._applyPod(item.reading || {});
            _draftBaseline = api._draftSig(api._draftSnapshot());
            _draftPaused = false;
            api._draftButtons();
            if (res) {
                res.innerHTML = '<div class="text-muted mb-1"><i class="fab fa-whatsapp me-1" aria-hidden="true"></i>Sent on WhatsApp' + who + '.</div>' + html;
                res.style.display = '';
            }
        },

        _podBusyUi: function (busy) {
            var btn = byId('intakePodBtn');
            if (btn) btn.disabled = !!busy;
            setText('intakePodBtnText', busy ? 'Reading the POD…' : 'Read the proof of delivery');
            var icon = btn && btn.querySelector('i');
            if (icon) icon.className = busy ? 'fas fa-spinner fa-spin me-1' : 'fas fa-camera me-1';
        },

        /** A photo is shrunk to 2000px JPEG (phone photos are too big to send); a PDF goes as it is. */
        _podPayload: function (file) {
            return new Promise(function (resolve, reject) {
                var type = String(file.type || '').toLowerCase();
                if (type === 'application/pdf' || /\.pdf$/i.test(file.name || '')) {
                    if (file.size > 8 * 1024 * 1024) { reject(new Error('That PDF is too big to read. Take a photo of the POD instead.')); return; }
                    var fr = new FileReader();
                    fr.onload = function () { resolve({ media_type: 'application/pdf', data: String(fr.result).split(',')[1] || '' }); };
                    fr.onerror = function () { reject(new Error('The file could not be opened.')); };
                    fr.readAsDataURL(file);
                    return;
                }
                var url = URL.createObjectURL(file);
                var img = new Image();
                img.onload = function () {
                    var w = img.naturalWidth, h = img.naturalHeight;
                    var s = Math.min(1, 2000 / Math.max(w, h));
                    var c = document.createElement('canvas');
                    c.width = Math.max(1, Math.round(w * s));
                    c.height = Math.max(1, Math.round(h * s));
                    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
                    URL.revokeObjectURL(url);
                    resolve({ media_type: 'image/jpeg', data: c.toDataURL('image/jpeg', 0.85).split(',')[1] || '' });
                };
                img.onerror = function () {
                    URL.revokeObjectURL(url);
                    reject(new Error('That photo could not be opened. Use a JPG or PNG photo, or a PDF.'));
                };
                img.src = url;
            });
        },

        /** Supplier names exactly as the dropdown shows them; waits up to 5 s for the list to load. */
        _podSupplierNames: async function () {
            for (var i = 0; i < 25; i++) {
                var sel = byId('intakeBatchGrower');
                if (sel && sel.options.length > 1) break;
                await new Promise(function (r) { setTimeout(r, 200); });
            }
            var s = byId('intakeBatchGrower');
            return s ? Array.prototype.slice.call(s.options, 1).map(function (o) { return o.textContent; }) : [];
        },

        _readPod: async function (input) {
            var file = input && input.files && input.files[0];
            if (input) input.value = '';
            if (!file || _podBusy) return;
            var res = byId('intakePodResult');
            var showResult = function (html) { if (res) { res.innerHTML = html; res.style.display = html ? '' : 'none'; } };
            if (typeof dataFunctions === 'undefined' || !dataFunctions.readImportFile) {
                showResult('<span class="text-danger">Reading a POD is not available on this page.</span>');
                return;
            }
            var seq = ++_podSeq;
            _podBusy = true;
            api._podBusyUi(true);
            showResult('<span class="text-muted">Reading the POD. This takes about 15 seconds…</span>');
            // The POD is also kept as a supporting document (the original file, not the shrunk copy).
            api._uploadFiles([file]);
            var out;
            try {
                var payload = await api._podPayload(file);
                out = await dataFunctions.readImportFile({
                    action: 'read_pod',
                    media_type: payload.media_type,
                    data_base64: payload.data,
                    suppliers: await api._podSupplierNames(),
                    transporters: _transporters.map(function (t) { return t.name; }),
                    transport_types: _transportTypes.map(function (t) { return t.name; })
                });
            } catch (err) {
                out = { ok: false, error: err && err.message ? err.message : 'The POD could not be read.' };
            }
            if (seq !== _podSeq) return; // the modal was closed / reopened meanwhile
            _podBusy = false;
            api._podBusyUi(false);
            if (!out || !out.ok || !out.data) {
                showResult('<span class="text-danger">' + esc((out && out.error) || 'The POD could not be read.') + '</span> You can still fill the form in by hand.');
                return;
            }
            showResult(api._applyPod(out.data));
        },

        /** Fills the form from the AI's reading. Returns the summary HTML for the POD card. */
        _applyPod: function (d) {
            var CHECK_BELOW = 0.8;
            var filled = [], check = [], info = [];
            var f = function (k) {
                var v = d && d[k];
                return { value: v && v.value != null ? String(v.value).trim() : '', conf: v && typeof v.confidence === 'number' ? v.confidence : 0 };
            };
            var mark = function (el, conf, label, shown) {
                if (!el) return;
                el.classList.add('nd-pod-filled');
                if (conf < CHECK_BELOW) { el.classList.add('nd-pod-check'); check.push(label + ': ' + shown + ' (hard to read)'); }
                else filled.push(label + ': ' + shown);
            };

            // Date Received: only the offloading date. A truck loaded yesterday arrives today.
            var off = f('offloading_date'), loaded = f('loading_date');
            var dateEl = byId('intakeBatchReceivedDate');
            if (/^\d{4}-\d{2}-\d{2}$/.test(off.value) && dateEl) {
                if (dateEl.value !== off.value) { dateEl.value = off.value; api._onReceivedDateChange(); }
                mark(dateEl, off.conf, 'Date received', off.value);
            }
            if (loaded.value) info.push('Loaded on ' + loaded.value);

            // Supplier: only a name from our own list; never replace one already chosen (e.g. from the plan).
            var sender = f('sender_name'), sm = f('supplier_match');
            var sel = byId('intakeBatchGrower');
            var opt = sel && sm.value ? Array.prototype.filter.call(sel.options, function (o) { return o.value && o.textContent === sm.value; })[0] : null;
            if (sel && opt) {
                if (!sel.value) {
                    sel.value = opt.value;
                    api._onGrowerChange();
                    mark(sel, sm.conf, 'Supplier', opt.textContent);
                    api._syncSupplierBox();
                } else if (sel.value !== opt.value) {
                    sel.classList.add('nd-pod-check');
                    api._syncSupplierBox();
                    check.push('Supplier: the POD says ' + (sender.value || opt.textContent) + ', the form has ' + (sel.options[sel.selectedIndex] || {}).textContent + '. Left as it was.');
                } else {
                    filled.push('Supplier: ' + opt.textContent + ' (matches)');
                }
            } else if (sender.value && sel) {
                if (!sel.value) { sel.classList.add('nd-pod-check'); api._syncSupplierBox(); }
                check.push('Sender on the POD: ' + sender.value + ' – not found in the supplier list. ' + (sel.value ? 'Check the supplier.' : 'Pick the supplier, or add them with +.'));
            }

            // Supplier's declared weight, then the bags.
            var kg = f('declared_kg');
            var kgNum = numOrNull(String(kg.value).replace(/\s/g, ''));
            var wetEl = byId('intakeBatchWetNis');
            if (wetEl && kgNum != null && kgNum > 0) {
                wetEl.value = fmtKg(kgNum);
                api._syncEstimates(); api._updateCalcs(); api._updateSpread();
                mark(wetEl, kg.conf, "Supplier's weight", fmtKg(kgNum) + ' kg');
            }
            var bags = f('bag_count');
            var bagDigits = String(bags.value).match(/\d+/);
            var n = bagDigits ? parseInt(bagDigits[0], 10) : NaN;
            var product = f('product').value;
            if (n > 0 && n <= 500) {
                var anyWeighed = _bags.some(function (b) { return !b.est && numOrNull(b.kg) > 0; });
                if (estimatesAllowed() && kgNum > 0) {
                    var cnt = byId('intakeSpreadCount');
                    if (cnt) cnt.value = String(n);
                    api._spreadBags();
                    mark(cnt, bags.conf, 'Bags', n + ' at the average weight (est.)');
                } else if (!anyWeighed) {
                    var desc0 = product === 'Kernel' ? 'Kernel' : 'NIS';
                    _bags = [];
                    for (var i = 1; i <= n; i++) _bags.push({ no: i, desc: desc0, kg: '' });
                    _nextBagNo = n + 1;
                    api._renderBags();
                    api._updatePlaced();
                    (bags.conf < CHECK_BELOW ? check : filled).push('Bags: ' + n + ' rows ready for their weights');
                } else {
                    check.push('Bags: the POD says ' + n + '. Bag weights were already typed in, so the rows were left alone.');
                }
            }
            if (product === 'NIS' || product === 'Kernel') {
                var changed = false;
                _bags.forEach(function (b) { if (b.desc !== product) { b.desc = product; changed = true; } });
                if (changed) api._renderBags();
            }

            // Transport.
            var trName = f('transporter_name'), tm = f('transporter_match');
            var trSel = byId('intakeTransporter');
            var tr = tm.value ? _transporters.filter(function (t) { return t.name === tm.value; })[0] : null;
            if (trSel && tr) {
                trSel.value = tr.id;
                mark(trSel, tm.conf, 'Transporter', tr.name);
            } else if (trName.value) {
                if (trSel && !trSel.value) trSel.classList.add('nd-pod-check');
                api._toggleTransporterForm(true);
                var nm = byId('intakeNewTransporterName');
                if (nm) nm.value = trName.value;
                check.push('Transporter: ' + trName.value + ' is not in the list yet. Press Save under Transporter to add it.');
            }
            var tt = f('transport_type_match');
            var ttRow = tt.value ? _transportTypes.filter(function (t) { return t.name === tt.value; })[0] : null;
            var ttSel = byId('intakeTransportType');
            if (ttSel && ttRow && !ttSel.value) {
                ttSel.value = ttRow.id;
                // The type is always a guess from the paper (truck + trailer, tonnes): always ask to check it.
                ttSel.classList.add('nd-pod-filled', 'nd-pod-check');
                check.push('Transport type: ' + ttRow.name + ' (a guess)');
            }
            var doc = f('document_number');
            var dnEl = byId('intakeDeliveryNoteRef');
            if (dnEl && doc.value && !dnEl.value.trim()) { dnEl.value = doc.value; mark(dnEl, doc.conf, 'Delivery Note Reference', doc.value); }
            var load = f('load_number');
            var cnEl = byId('intakeConsignmentRef');
            if (cnEl && load.value && !cnEl.value.trim()) { cnEl.value = load.value; mark(cnEl, load.conf, 'Consignment Reference', load.value); }

            var truck = [f('truck_reg').value && 'truck ' + f('truck_reg').value, f('trailer_reg').value && 'trailer ' + f('trailer_reg').value,
                f('driver_name').value && 'driver ' + f('driver_name').value].filter(Boolean);
            if (truck.length) info.push(truck.join(' · '));

            var list = function (items) { return '<ul class="nd-pod-list">' + items.map(function (t) { return '<li>' + esc(t) + '</li>'; }).join('') + '</ul>'; };
            var html = '<div><i class="fas fa-circle-check text-success me-1" aria-hidden="true"></i><strong>Read.</strong> ' + esc(d.note || '') + '</div>';
            if (filled.length) html += '<div class="mt-1">Filled in:</div>' + list(filled);
            if (check.length) html += '<div class="mt-1 nd-pod-warn">Please check (yellow boxes):</div>' + list(check);
            if (!filled.length && !check.length) html += '<div class="mt-1 nd-pod-warn">Nothing on this page could be matched to the form. Fill it in by hand.</div>';
            if (info.length) html += '<div class="text-muted mt-1">' + esc(info.join(' · ')) + '</div>';
            html += '<div class="text-muted mt-1">The photo was added to Supporting Documents. Nothing is saved until you press Save.</div>';
            return html;
        },

        // ---------- Book in a planned truck ----------

        _areaLabel: function (code) {
            var a = _planAreas.filter(function (x) { return x.code === code; })[0];
            return a ? a.label : '';
        },

        _resetBookInUi: function () {
            _planTruck = null;
            _planAreas = [];
            _chosenArea = '';
            api._resetSplit();
            ['intakeBookInSub', 'intakeBookInArea', 'intakeBookInSummary'].forEach(function (id) {
                var el = byId(id);
                if (el) el.style.display = 'none';
            });
            setText('createKernelBatchModalLabel', 'New Delivery');
            setText('saveCreateKernelBatchLabel', 'Save delivery');
        },

        _renderBookIn: function () {
            if (!_planTruck) return;
            var t = _planTruck;
            var todayIso = new Date().toISOString().split('T')[0];
            var d = String(t.scheduled_date || '').slice(0, 10);
            var dateTxt = d === todayIso ? 'today' : (function () {
                var p = d.split('-');
                var dt = new Date(parseInt(p[0], 10), parseInt(p[1], 10) - 1, parseInt(p[2], 10));
                var days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
                var months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
                return isNaN(dt.getTime()) ? d : days[dt.getDay()] + ' ' + dt.getDate() + ' ' + months[dt.getMonth()];
            })();
            setText('createKernelBatchModalLabel', 'Book in ' + (t.grower || t.grower_name || 'grower') + (t.truck_label ? ' \u00B7 ' + t.truck_label : ''));
            setText('intakeBookInSub', 'Planned for ' + dateTxt + ' \u00B7 filled in from the procurement plan');
            setText('saveCreateKernelBatchLabel', 'Create batch');
            api._renderAreaRadios();
            var planned = t.storage_area_code ? api._areaLabel(t.storage_area_code) : '';
            setText('intakeBookInAreaHint', planned
                ? 'Mike chose ' + planned + ' on the plan. Change it if the truck went somewhere else.'
                : 'Choose where it went.');
            api._updateBookInSummary();
            ['intakeBookInSub', 'intakeBookInArea', 'intakeBookInSummary'].forEach(function (id) {
                var el = byId(id);
                if (el) el.style.display = '';
            });
        },

        _renderAreaRadios: function () {
            var html = '';
            // A truck planned to a place no longer used (Silo floor, retired 13 Dec 2026) starts with no pick.
            if (_chosenArea && _planAreas.length && !_planAreas.some(function (a) { return a.code === _chosenArea; })) _chosenArea = '';
            _planAreas.forEach(function (a) {
                var on = a.code === _chosenArea;
                html += '<div class="col-12 col-sm-6"><label class="d-flex align-items-center gap-2 border rounded px-3 py-2 w-100' + (on ? ' border-success bg-success-subtle' : '') + '" style="min-height:44px">' +
                    '<input type="radio" class="form-check-input mt-0" name="intakeBookInArea" value="' + esc(a.code) + '"' + (on ? ' checked' : '') + '>' +
                    '<span>' + esc(a.label) + '</span></label></div>';
            });
            var opts = byId('intakeBookInAreaOptions');
            if (opts) opts.innerHTML = html;
            var sel = byId('intakeSplitArea');
            if (sel) {
                var keep = sel.value;
                sel.innerHTML = _planAreas.map(function (a) { return '<option value="' + esc(a.code) + '">' + esc(a.label) + '</option>'; }).join('');
                if (keep) sel.value = keep;
            }
            api._updatePlaced();
        },

        /** Plain New Delivery: the same "Where did the bags go?" picker, optional, no plan box. */
        _showAreaPicker: function () {
            var box = byId('intakeBookInArea');
            if (!box) return;
            setText('intakeBookInAreaHint', 'Optional. Bags without an area show as Not placed yet on Receiving, and can be moved there later.');
            box.style.display = '';
            if (_planAreas.length) { api._renderAreaRadios(); return; }
            if (typeof dataFunctions === 'undefined' || !dataFunctions.getProcurementPlan) return;
            var t0 = new Date().toISOString().split('T')[0];
            dataFunctions.getProcurementPlan(t0, t0).then(function (plan) {
                if (plan && Array.isArray(plan.areas) && !_planTruck) {
                    _planAreas = plan.areas;
                    api._renderAreaRadios();
                }
            }).catch(function () {});
        },

        _openSplit: function () {
            _splitOn = true;
            var wrap = byId('intakeSplitWrap'), add = byId('intakeSplitAddBtn'), sel = byId('intakeSplitArea');
            if (wrap) wrap.hidden = false;
            if (add) add.hidden = true;
            if (sel && sel.value === _chosenArea) {
                var other = _planAreas.filter(function (a) { return a.code !== _chosenArea; })[0];
                if (other) sel.value = other.code;
            }
            var n = byId('intakeSplitBags');
            if (n) n.focus();
            api._updatePlaced();
        },

        _resetSplit: function () {
            _splitOn = false;
            var wrap = byId('intakeSplitWrap'), add = byId('intakeSplitAddBtn'), n = byId('intakeSplitBags');
            if (wrap) wrap.hidden = true;
            if (add) add.hidden = false;
            if (n) n.value = '0';
            setText('intakePlacedLine', '');
        },

        /** { total, firstN, splitN, splitArea } for the bags on the form right now. */
        _splitPlan: function () {
            var total = _bags.length;
            var n = _splitOn ? parseInt((byId('intakeSplitBags') || {}).value, 10) : 0;
            n = isNaN(n) || n < 0 ? 0 : Math.min(n, total);
            var area = _splitOn && byId('intakeSplitArea') ? byId('intakeSplitArea').value : '';
            return { total: total, firstN: total - n, splitN: n, splitArea: area };
        },

        _updatePlaced: function () {
            api._draftSoon();
            var line = byId('intakePlacedLine');
            if (!line) return;
            var p = api._splitPlan();
            if (!_chosenArea) {
                line.textContent = p.total ? 'No area chosen: the bags will show as Not placed yet.' : '';
                line.className = 'small fw-semibold text-muted';
                return;
            }
            var parts = [p.firstN + ' to ' + api._areaLabel(_chosenArea)];
            if (p.splitN) parts.push(p.splitN + ' to ' + api._areaLabel(p.splitArea));
            var ok = p.splitN === 0 || p.splitArea !== _chosenArea;
            line.textContent = parts.join(' \u00B7 ') + ' \u00B7 ' + p.total + ' of ' + p.total + ' bags placed' + (ok ? ' \u2713' : '');
            line.className = 'small fw-semibold ' + (ok ? 'text-success' : 'text-danger');
        },

        _setChosenArea: function (code) {
            _chosenArea = code || '';
            var opts = byId('intakeBookInAreaOptions');
            if (opts) {
                Array.prototype.forEach.call(opts.querySelectorAll('label'), function (lab) {
                    var inp = lab.querySelector('input');
                    var on = !!(inp && inp.checked);
                    lab.classList.toggle('border-success', on);
                    lab.classList.toggle('bg-success-subtle', on);
                });
            }
            api._updateBookInSummary();
            api._updatePlaced();
        },

        _updateBookInSummary: function () {
            var name = _chosenArea ? api._areaLabel(_chosenArea) : '';
            setText('intakeBookInSummaryArea', name
                ? '\u00B7 The nut in shell is added to ' + name + '.'
                : '\u00B7 The nut in shell is added to a storage area once you choose one.');
        },

        // ---------- New Delivery: bags ----------

        _renderBags: function () {
            var body = byId('intakeBagsBody');
            if (!body) return;
            var html = '';
            _bags.forEach(function (b, i) {
                html += '<tr data-bag-row="' + i + '">' +
                    '<td><strong>' + esc(b.no) + '</strong></td>' +
                    '<td><select class="form-select form-select-sm" data-bag-idx="' + i + '" data-bag-field="desc" aria-label="Description bag ' + esc(b.no) + '">' +
                    '<option value="NIS"' + (b.desc === 'NIS' ? ' selected' : '') + '>NIS</option>' +
                    '<option value="Kernel"' + (b.desc === 'Kernel' ? ' selected' : '') + '>Kernel</option></select></td>' +
                    '<td><input type="text" inputmode="decimal" class="form-control form-control-sm text-end js-kg-input' + (b.est ? ' nd-est' : '') + '" data-bag-idx="' + i + '" data-bag-field="kg" value="' + esc(numOrNull(b.kg) != null ? fmtKg(b.kg) : b.kg) + '" aria-label="Weight bag ' + esc(b.no) + '"></td>' +
                    '<td class="nd-est-col"' + (estimatesAllowed() ? '' : ' style="display:none"') + '><span class="nd-tag" data-bag-tag="' + i + '">' + api._tagHtml(b) + '</span></td>' +
                    '<td><button type="button" class="btn btn-sm btn-outline-secondary" data-bag-del="' + i + '" aria-label="Remove bag ' + esc(b.no) + '">\u2715</button></td>' +
                    '</tr>';
            });
            body.innerHTML = html;
            api._updateCalcs();
            api._draftSoon();
        },

        _tagHtml: function (b) {
            var i = _bags.indexOf(b);
            var hasKg = numOrNull(b.kg) != null && numOrNull(b.kg) > 0;
            // Own estimate or weighed: the tag is a button that switches between the two (Mike 16 Nov).
            // Both ways: any est. bag (own or average) can be marked Weighed, and any Weighed bag est.
            var canToggle = hasKg && i >= 0 && estimatesAllowed();
            var label = b.est ? 'est.' : 'Weighed';
            var cls = b.est ? 'nd-badge-est' : 'nd-badge-weighed';
            if (!b.est && !hasKg) return '';
            if (!canToggle) return '<span class="badge ' + cls + '">' + label + '</span>';
            var tip = b.est ? 'Estimate. Click to mark this bag as weighed at this figure.' : 'Click to mark this weight as an estimate.';
            return '<button type="button" class="badge border-0 nd-tag-toggle ' + cls + '" data-bag-toggle="' + i + '" title="' + tip + '">' + label + '</button>';
        },

        /** Weighed <-> own estimate for one bag; the average bags re-share what is left. */
        _toggleBagEstimate: function (idx) {
            var b = _bags[idx];
            if (!b || !estimatesAllowed() || !(numOrNull(b.kg) > 0)) return;
            // est. (own or average) -> Weighed at the figure shown; Weighed -> the bag's own estimate.
            if (b.est) { b.est = false; b.own = false; }
            else { b.est = true; b.own = true; }
            api._paintBagRow(idx);
            api._syncEstimates();
            api._updateCalcs();
            api._updateSpread();
        },

        /** One row's estimate styling and tag, without re-rendering (keeps focus while typing). */
        _paintBagRow: function (idx) {
            var b = _bags[idx];
            if (!b) return;
            var input = document.querySelector('#intakeBagsBody input[data-bag-idx="' + idx + '"][data-bag-field="kg"]');
            if (input) {
                input.classList.toggle('nd-est', !!b.est);
                // Only the average is written back; an own estimate keeps what the user is typing.
                if (b.est && !b.own) input.value = numOrNull(b.kg) != null ? fmtKg(b.kg) : '';
            }
            var tag = document.querySelector('#intakeBagsBody [data-bag-tag="' + idx + '"]');
            if (tag) tag.innerHTML = api._tagHtml(b);
        },

        /** Estimated bags always carry the current average (it moves with the supplier's weight and the bag count). */
        _syncEstimates: function () {
            var avg = averageBagKg();
            _bags.forEach(function (b, i) {
                // Own estimates are left alone (even mid-retype); clearing one hands it back to the average on blur.
                if (!b.est || b.own) return;
                b.kg = avg != null ? String(avg) : '';
                api._paintBagRow(i);
            });
        },

        /** Setting: show the Number of bags row and the "Weight is" column only where estimates are allowed. */
        _applyBagWhere: function () {
            var on = estimatesAllowed();
            var wrap = byId('intakeSpreadWrap');
            if (wrap) wrap.style.display = on ? '' : 'none';
            document.querySelectorAll('#intakeBagsTable .nd-est-col').forEach(function (el) { el.style.display = on ? '' : 'none'; });
            if (!on) {
                // Weighed at New delivery: no estimates; their boxes empty so each bag gets typed in.
                _bags.forEach(function (b) { if (b.est) { b.est = false; b.kg = ''; } });
            }
            api._updateSpread();
        },

        _updateSpread: function () {
            var n = parseInt((byId('intakeSpreadCount') && byId('intakeSpreadCount').value) || '', 10);
            var declared = numOrNull(byId('intakeBatchWetNis') && byId('intakeBatchWetNis').value);
            var btn = byId('intakeSpreadBtn');
            var ok = n > 0 && n <= 500 && declared != null && declared > 0;
            if (btn) btn.disabled = !ok;
            var kept = ok ? _bags.slice(0, n) : [];
            var ownBags = kept.filter(isOwnEstimate);
            var ownN = ownBags.length;
            var ownKg = ownBags.reduce(function (s, b) { return s + numOrNull(b.kg); }, 0);
            setText('intakeSpreadBtnText', ok
                ? (_bags.some(function (b) { return numOrNull(b.kg) != null || b.est; }) ? 'Make it ' : 'Add ') + n + ' bags at ' + fmtKg(spreadKg(kept, n) || 0) + ' kg each'
                : 'Add bags at the average weight');
            var note = byId('intakeSpreadNote');
            if (note) {
                note.innerHTML = ok
                    ? (ownN
                        ? 'Average bag weight: <strong>supplier\'s weight ' + esc(fmtKg(declared)) + ' kg, less ' + ownN + ' bag(s) with your own estimate (' + esc(fmtKg(ownKg)) + ' kg), \u00f7 ' + (n - ownN) + ' bags = ' + esc(fmtKg(spreadKg(kept, n) || 0)) + ' kg</strong>.'
                        : 'Average bag weight: <strong>supplier\'s weight ' + esc(fmtKg(declared)) + ' kg \u00f7 ' + n + ' bags = ' + esc(fmtKg(Math.round(declared / n * 100) / 100)) + ' kg</strong>.') +
                      ' Every bag not weighed gets the average, marked <strong>est.</strong>, and is weighed at the silo. To give one bag its own estimate, type its weight, then click its <strong>Weighed</strong> tag to change it to <strong>est.</strong>'
                    : 'Bags are weighed at the silo. Enter the supplier\'s weight and the number of bags: every bag not weighed gets the average, marked <strong>est.</strong>';
            }
        },

        /** "Add 32 bags at 937.50 kg each": exactly n bags; weighed bags and own estimates keep their weight, the rest get the average. */
        _spreadBags: function () {
            var n = parseInt((byId('intakeSpreadCount') && byId('intakeSpreadCount').value) || '', 10);
            if (!(n > 0 && n <= 500) || averageBagKg() == null && !(numOrNull(byId('intakeBatchWetNis') && byId('intakeBatchWetNis').value) > 0)) return;
            var desc = _bags.length ? _bags[0].desc : 'NIS';
            var next = [];
            for (var i = 0; i < n; i++) {
                var old = _bags[i];
                var weighed = old && !old.est && numOrNull(old.kg) != null && numOrNull(old.kg) > 0;
                next.push(weighed || isOwnEstimate(old) ? old :{ no: old ? old.no : null, desc: old ? old.desc : desc, kg: '', est: true });
            }
            var maxNo = next.reduce(function (m, b) { return b.no != null && b.no > m ? b.no : m; }, 0);
            next.forEach(function (b) { if (b.no == null) { maxNo += 1; b.no = maxNo; } });
            _bags = next;
            _nextBagNo = Math.max(_nextBagNo, maxNo + 1);
            api._syncEstimates();
            api._renderBags();
            api._updatePlaced();
            api._updateSpread();
        },

        /** Typed "Add [n] bag(s)" count; anything odd falls back to 1, capped at 500. */
        _readAddCount: function () {
            var el = byId('intakeAddBagCount');
            var n = parseInt(el && el.value, 10);
            if (isNaN(n) || n <= 0) n = 1;
            if (n > 500) n = 500;
            if (el) el.value = '1';
            return n;
        },

        _addBag: function (count) {
            count = count > 0 ? count : 1;
            var firstNew = _bags.length;
            var prev = _bags.length ? _bags[_bags.length - 1].desc : 'NIS';
            var est = estimatesAllowed() && numOrNull(byId('intakeBatchWetNis') && byId('intakeBatchWetNis').value) > 0;
            for (var i = 0; i < count; i++) {
                _bags.push({ no: _nextBagNo, desc: prev, kg: '', est: est });
                _nextBagNo += 1;
            }
            if (est) api._syncEstimates();
            api._renderBags();
            api._updatePlaced();
            var inputs = document.querySelectorAll('#intakeBagsBody input[data-bag-field="kg"]');
            if (inputs[firstNew]) inputs[firstNew].focus();
        },

        _deleteBag: function (idx) {
            if (isNaN(idx) || !_bags[idx]) return;
            _bags.splice(idx, 1);
            if (_bagNumbering === 'renumber') {
                _bags.forEach(function (b, i) { b.no = i + 1; });
                _nextBagNo = _bags.length + 1;
            }
            api._syncEstimates();
            api._renderBags();
            api._updatePlaced();
        },

        /** Weighed total, bag count and the declared-vs-weighed warning. */
        _updateCalcs: function () {
            var total = bagTotal();
            // One bag per pallet; a blank row the user hasn't filled in yet is not a bag.
            var count = _bags.filter(function (b) { var n = numOrNull(b.kg); return n != null && n > 0; }).length;
            setText('intakeBagCount', String(count));
            setText('intakeBagTotal', fmtKg(total) || '0.00');
            setText('intakePallets', String(count));
            var nEst = _bags.filter(function (b) { return b.est && numOrNull(b.kg) != null; }).length;
            var split = byId('intakeBagSplit');
            if (split) split.innerHTML = nEst ? '<span class="text-success">' + (count - nEst) + ' weighed</span> · <span class="nd-est-text">' + nEst + ' est.</span>' : '';

            var declared = numOrNull(byId('intakeBatchWetNis') && byId('intakeBatchWetNis').value);
            var warn = '';
            if (declared != null && declared > 0 && total > 0 && Math.abs(total - declared) >= 0.005 &&
                !(nEst && nEst === count)) {
                var diff = Math.abs(total - declared);
                warn = 'Weighed total is ' + fmtKg(diff) + ' kg ' + (total < declared ? 'less' : 'more') +
                    " than the supplier's declared weight. Both figures are kept.";
            }
            showInline('intakeDeclDiffWarning', warn);
            api._updateLoadCostHint();
        },

        // ---------- New Delivery: transport ----------

        _fillTransportSelects: function (selectTransporterId) {
            var tr = byId('intakeTransporter');
            var tt = byId('intakeTransportType');
            if (tr) {
                var html = '<option value="">Select transporter</option>';
                _transporters.forEach(function (t) { html += '<option value="' + esc(t.id) + '">' + esc(t.name) + '</option>'; });
                tr.innerHTML = html;
                if (selectTransporterId) tr.value = selectTransporterId;
            }
            if (tt) {
                var html2 = '<option value="">Select transport type</option>';
                _transportTypes.forEach(function (t) { html2 += '<option value="' + esc(t.id) + '">' + esc(t.name) + '</option>'; });
                tt.innerHTML = html2;
            }
        },

        /** Loads transporters, transport types and the bag numbering mode. Failure degrades, never blocks. */
        _loadConfig: async function () {
            _configLoaded = false;
            _transporters = [];
            _transportTypes = [];
            _bagNumbering = 'stable';
            showInline('intakeTransportNotice', '');
            try {
                var cfg = (typeof dataFunctions !== 'undefined' && dataFunctions.getKernelPipelineConfig)
                    ? await dataFunctions.getKernelPipelineConfig() : null;
                if (!cfg || cfg.success === false) throw new Error((cfg && cfg.error) || 'config unavailable');
                _configLoaded = true;
                _transporters = (cfg.transporters || []).filter(function (t) { return t && t.is_active !== false; });
                _transportTypes = (cfg.transport_types || []).filter(function (t) { return t && t.is_active !== false; });
                if (cfg.settings && cfg.settings.bag_numbering === 'renumber') _bagNumbering = 'renumber';
                var bw = cfg.settings && cfg.settings.bag_weighing;
                _bagWhere = bw && bw.where === 'intake' ? 'intake' : 'silo';
            } catch (err) {
                console.warn('[New Delivery] Pipeline config not available:', err);
                showInline('intakeTransportNotice', 'The transporter list could not be loaded, so it is optional for now. The delivery can still be saved.');
            }
            api._fillTransportSelects();
            api._applyBagWhere();
        },

        _toggleTransporterForm: function (show) {
            var form = byId('intakeNewTransporterForm');
            if (!form) return;
            form.style.display = show ? '' : 'none';
            showInline('intakeNewTransporterError', '');
            var nameEl = byId('intakeNewTransporterName');
            if (nameEl) { nameEl.value = ''; if (show) setTimeout(function () { nameEl.focus(); }, 50); }
        },

        _saveNewTransporter: async function () {
            var nameEl = byId('intakeNewTransporterName');
            var name = nameEl && nameEl.value ? nameEl.value.trim() : '';
            if (!name) { showInline('intakeNewTransporterError', 'Transport company name is required.'); return; }
            try {
                var res = await dataFunctions.upsertTransporter(name);
                if (!res || res.success === false || !res.id) throw new Error((res && res.error) || 'Could not save the transport company');
                if (!_transporters.some(function (t) { return String(t.id) === String(res.id); })) {
                    _transporters.push({ id: res.id, name: res.name || name, is_active: true });
                }
                api._fillTransportSelects(res.id);
                api._toggleTransporterForm(false);
            } catch (err) {
                showInline('intakeNewTransporterError', err.message || 'Could not save the transport company');
            }
        },

        // ---------- New Delivery: collection points ----------

        _renderCollectionPoints: function () {
            var wrap = byId('intakeCollectionPoints');
            if (!wrap) return;
            if (!_collectionAddresses.length) {
                var hint = byId('intakeBatchGrower') && byId('intakeBatchGrower').value
                    ? 'This supplier has no addresses in CRM yet.'
                    : 'Select a supplier to see their CRM addresses.';
                wrap.innerHTML = '<span class="small text-muted">' + esc(hint) + '</span>';
                return;
            }
            var html = '';
            _collectionAddresses.forEach(function (a, i) {
                var checked = _selectedCollection.indexOf(a) >= 0;
                html += '<label class="border rounded px-2 py-1 d-inline-flex align-items-center gap-2">' +
                    '<input type="checkbox" class="form-check-input mt-0" data-cp-idx="' + i + '"' + (checked ? ' checked' : '') + '>' +
                    '<span>' + esc(a) + '</span>' +
                    '<a href="https://www.google.com/maps?q=' + encodeURIComponent(a) + '" target="_blank" rel="noopener">Map \u2197</a>' +
                    '</label>';
            });
            wrap.innerHTML = html;
        },

        /** Builds the supplier's CRM address (line 1, area, city) and offers it as a collection point. */
        _loadCollectionPoints: async function (supplierId) {
            var seq = ++_supplierLoadSeq;
            _collectionAddresses = [];
            _selectedCollection = [];
            api._renderCollectionPoints();
            if (!supplierId || typeof dataFunctions === 'undefined' || !dataFunctions.getContactById) return;
            try {
                var raw = await dataFunctions.getContactById(supplierId);
                if (seq !== _supplierLoadSeq) return;
                var c = Array.isArray(raw) ? raw[0] : raw;
                if (c && !c.id && Array.isArray(c.get_contact_by_id)) c = c.get_contact_by_id[0];
                if (c) {
                    var addr = [c.physical_address_line1, c.physical_area, c.physical_city]
                        .map(function (p) { return p == null ? '' : String(p).trim(); })
                        .filter(function (p) { return p; }).join(', ');
                    if (addr) _collectionAddresses = [addr];
                }
            } catch (err) {
                console.warn('[New Delivery] Could not load supplier address:', err);
            }
            if (seq === _supplierLoadSeq) api._renderCollectionPoints();
        },

        // ---------- New Delivery: supporting documents ----------

        _renderDocs: function () {
            var ul = byId('intakeDocsList');
            if (!ul) return;
            ul.innerHTML = '';
            // Preview tiles (photo / PDF page 1 / icon) - Mike 16 Nov 2026.
            if (typeof FilePreview !== 'undefined' && typeof $ !== 'undefined') {
                if (!_docs.length) return;
                var li0 = document.createElement('li');
                ul.appendChild(li0);
                FilePreview.render($(li0), _docs.map(function (d) {
                    return { name: d.name, file_link: d.file_link && /^https?:\/\//i.test(d.file_link) ? d.file_link : '' };
                }));
                return;
            }
            _docs.forEach(function (d) {
                var li = document.createElement('li');
                if (d.file_link && /^https?:\/\//i.test(d.file_link)) {
                    var a = document.createElement('a');
                    a.href = d.file_link; a.target = '_blank'; a.rel = 'noopener';
                    a.textContent = d.name;
                    li.appendChild(a);
                } else {
                    li.textContent = d.name;
                }
                ul.appendChild(li);
            });
        },

        _uploadDocs: async function (input) {
            var files = input && input.files ? Array.prototype.slice.call(input.files) : [];
            if (input) input.value = '';
            await api._uploadFiles(files);
        },

        /** Uploads files to Supporting Documents (also used for the POD photo). */
        _uploadFiles: async function (files) {
            if (!files || !files.length) return;
            if (typeof _common === 'undefined' || !_common.uploadFile) { showInline('intakeDocsError', 'Upload is not available.'); return; }
            showInline('intakeDocsError', '');
            var errors = [];
            for (var i = 0; i < files.length; i++) {
                var file = files[i];
                _uploadsInFlight += 1;
                try {
                    var safeName = (file.name || 'file').replace(/[^\w.-]/g, '_');
                    var fileId = 'del_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6) + '_' + safeName;
                    var res = await _common.uploadFile({ file: file, resourceFolder: DOC_FOLDER, fileId: fileId });
                    if (!res || !res.Success) {
                        errors.push(file.name + ': ' + ((res && res.LastErrorDescription) || 'Upload failed'));
                    } else {
                        var data = res.Data;
                        var storedId = (data && data[0] && (data[0].fileId || data[0].key)) || (data && data.fileId) || fileId;
                        var link = (data && data[0] && data[0].fileLink) || (data && data.fileLink) || null;
                        _docs.push({ file_id: storedId, file_link: link, name: file.name });
                    }
                } catch (err) {
                    errors.push(file.name + ': ' + (err.message || 'Upload failed'));
                } finally {
                    _uploadsInFlight -= 1;
                }
            }
            api._renderDocs();
            api._draftSoon();
            if (errors.length) showInline('intakeDocsError', errors.join(' | '));
        },

        // ---------- Supplier search (type to narrow the list) ----------

        _bindSupplierCombo: function () {
            var input = byId('intakeSupplierSearch');
            var list = byId('intakeSupplierList');
            if (!input || !list) return;
            input.addEventListener('focus', function () { input.select(); api._comboOpen(''); });
            input.addEventListener('click', function () { if (list.hidden) api._comboOpen(''); });
            input.addEventListener('input', function () { api._comboOpen(input.value); });
            input.addEventListener('keydown', function (e) {
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                    e.preventDefault();
                    if (list.hidden) { api._comboOpen(input.value); return; }
                    var n = _comboItems.length;
                    if (!n) return;
                    _comboActive = e.key === 'ArrowDown' ? (_comboActive + 1) % n : (_comboActive <= 0 ? n - 1 : _comboActive - 1);
                    api._comboPaintActive();
                } else if (e.key === 'Enter') {
                    if (list.hidden) return;
                    e.preventDefault();
                    if (_comboActive >= 0 && _comboItems[_comboActive]) api._comboPick(_comboItems[_comboActive]);
                    else if (_comboItems.length === 1) api._comboPick(_comboItems[0]);
                } else if (e.key === 'Escape') {
                    if (!list.hidden) { e.preventDefault(); e.stopPropagation(); api._comboClose(); api._syncSupplierBox(); }
                } else if (e.key === 'Tab') {
                    if (!list.hidden && input.value.trim() && _comboItems.length === 1) api._comboPick(_comboItems[0]);
                }
            });
            input.addEventListener('blur', function () {
                // A click on the list is handled on mousedown, before this blur.
                setTimeout(function () {
                    if (document.activeElement === input) return;
                    api._comboClose();
                    var sel = byId('intakeBatchGrower');
                    if (!input.value.trim() && sel && sel.value) {
                        sel.value = '';
                        sel.dispatchEvent(new Event('change'));
                    }
                    api._syncSupplierBox();
                }, 0);
            });
            list.addEventListener('mousedown', function (e) {
                var li = e.target && e.target.closest ? e.target.closest('li[data-idx], li[data-add]') : null;
                e.preventDefault();
                if (!li) return;
                if (li.hasAttribute('data-add')) { api._comboClose(); api.showAddSupplierForm(input.value.trim()); return; }
                var item = _comboItems[parseInt(li.getAttribute('data-idx'), 10)];
                if (item) api._comboPick(item);
            });
        },

        /** Suppliers whose name or code contains every typed word; names starting with it first. */
        _comboMatches: function (query) {
            var sel = byId('intakeBatchGrower');
            if (!sel) return [];
            var words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
            var out = [];
            Array.prototype.forEach.call(sel.options, function (o) {
                if (!o.value) return;
                var text = o.textContent || '';
                var low = text.toLowerCase();
                if (words.some(function (w) { return low.indexOf(w) < 0; })) return;
                var first = words[0] || '';
                var rank = !first ? 2 : low.indexOf(first) === 0 ? 0 : new RegExp('(^|[^a-z0-9])' + first.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).test(low) ? 1 : 2;
                out.push({ value: o.value, text: text, rank: rank });
            });
            out.sort(function (a, b) { return a.rank - b.rank || a.text.localeCompare(b.text); });
            return out;
        },

        /** The name with the typed words marked; the "(code)" on the end shown quieter. */
        _comboLabel: function (text, query) {
            var words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
            var m = /^(.*?)(\s\(\d+\))$/.exec(text);
            var parts = m ? [m[1], m[2]] : [text, ''];
            var mark = function (s) {
                if (!words.length) return esc(s);
                var low = s.toLowerCase(), hits = [];
                words.forEach(function (w) { var at = low.indexOf(w); if (at >= 0) hits.push([at, at + w.length]); });
                hits.sort(function (a, b) { return a[0] - b[0]; });
                var html = '', pos = 0;
                hits.forEach(function (h) {
                    if (h[0] < pos) return;
                    html += esc(s.slice(pos, h[0])) + '<mark>' + esc(s.slice(h[0], h[1])) + '</mark>';
                    pos = h[1];
                });
                return html + esc(s.slice(pos));
            };
            return '<span>' + mark(parts[0]) + '</span>' + (parts[1] ? '<span class="nd-combo-code">' + mark(parts[1].trim()) + '</span>' : '');
        },

        _comboOpen: function (query) {
            var input = byId('intakeSupplierSearch');
            var list = byId('intakeSupplierList');
            var sel = byId('intakeBatchGrower');
            if (!input || !list || !sel) return;
            var current = sel.options[sel.selectedIndex];
            // Focus on a chosen supplier shows the whole list; typing narrows it.
            var q = current && current.value && query === current.textContent ? '' : query;
            _comboItems = api._comboMatches(q).slice(0, 80);
            _comboActive = q && _comboItems.length ? 0 : -1;
            var html = '';
            if (sel.options.length <= 1) {
                html = '<li class="nd-combo-empty">Loading suppliers…</li>';
            } else if (!_comboItems.length) {
                html = '<li class="nd-combo-empty">No supplier matches “' + esc(q.trim()) + '”.</li>' +
                    '<li class="nd-combo-add" data-add="1" role="option"><i class="fas fa-plus me-1" aria-hidden="true"></i>Add “' + esc(q.trim()) + '” as a new supplier</li>';
            } else {
                _comboItems.forEach(function (it, i) {
                    html += '<li id="intakeSupOpt' + i + '" role="option" data-idx="' + i + '" aria-selected="false"' +
                        (current && current.value === it.value ? ' class="nd-combo-current"' : '') + '>' + api._comboLabel(it.text, q) + '</li>';
                });
            }
            list.innerHTML = html;
            list.hidden = false;
            input.setAttribute('aria-expanded', 'true');
            api._comboPaintActive();
        },

        _comboPaintActive: function () {
            var list = byId('intakeSupplierList');
            var input = byId('intakeSupplierSearch');
            if (!list || !input) return;
            Array.prototype.forEach.call(list.querySelectorAll('li[data-idx]'), function (li) {
                var on = parseInt(li.getAttribute('data-idx'), 10) === _comboActive;
                li.setAttribute('aria-selected', on ? 'true' : 'false');
                if (on && li.scrollIntoView) li.scrollIntoView({ block: 'nearest' });
            });
            if (_comboActive >= 0) input.setAttribute('aria-activedescendant', 'intakeSupOpt' + _comboActive);
            else input.removeAttribute('aria-activedescendant');
        },

        _comboClose: function () {
            var list = byId('intakeSupplierList');
            var input = byId('intakeSupplierSearch');
            if (list) { list.hidden = true; list.innerHTML = ''; }
            if (input) { input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); }
            _comboItems = [];
            _comboActive = -1;
        },

        _comboPick: function (item) {
            var sel = byId('intakeBatchGrower');
            var input = byId('intakeSupplierSearch');
            api._comboClose();
            if (!sel || !item) return;
            if (input) input.classList.remove('nd-pod-check');
            sel.classList.remove('nd-pod-check');
            if (sel.value !== item.value) {
                sel.value = item.value;
                sel.dispatchEvent(new Event('change'));
            }
            api._syncSupplierBox();
        },

        /** The search box shows the chosen supplier (after any code sets the hidden select), and its POD colours. */
        _syncSupplierBox: function () {
            var sel = byId('intakeBatchGrower');
            var input = byId('intakeSupplierSearch');
            if (!sel || !input) return;
            var opt = sel.value ? sel.options[sel.selectedIndex] : null;
            input.value = opt ? opt.textContent : '';
            ['nd-pod-check', 'nd-pod-filled'].forEach(function (c) { input.classList.toggle(c, sel.classList.contains(c)); });
        },

        // ---------- Load reference ----------

        _loadRecentLoads: function () {
            _recentLoads = [];
            api._renderLoadRefOptions();
            if (typeof dataFunctions === 'undefined' || !dataFunctions.getRecentLoadRefs) return;
            dataFunctions.getRecentLoadRefs(21).then(function (loads) {
                _recentLoads = Array.isArray(loads) ? loads : [];
                api._renderLoadRefOptions();
                api._updateLoadRefHint();
                api._suggestLoadCost();
                api._updateLoadCostHint();
            }).catch(function () { /* suggestions only */ });
        },

        _loadSummary: function (l) {
            var names = [];
            (l.deliveries || []).forEach(function (d) { if (d.supplier && names.indexOf(d.supplier) < 0) names.push(d.supplier); });
            var n = (l.deliveries || []).length;
            return n + (n === 1 ? ' delivery' : ' deliveries') + ': ' + names.join(', ');
        },

        _renderLoadRefOptions: function () {
            var dl = byId('intakeLoadRefList');
            if (!dl) return;
            dl.innerHTML = _recentLoads.map(function (l) {
                return '<option value="' + esc(l.load_ref) + '" label="' + esc(api._loadSummary(l)) + '"></option>';
            }).join('');
        },

        /** Under the box: which deliveries are already on this load, or that it is a new one. */
        _updateLoadRefHint: function () {
            var el = byId('intakeLoadRef');
            var hint = byId('intakeLoadRefHint');
            if (!el || !hint) return;
            var v = el.value.trim();
            hint.classList.remove('nd-load-match');
            if (!v) {
                hint.textContent = 'One truck collecting from several growers: give each of their deliveries the same load reference.';
                return;
            }
            var hit = _recentLoads.filter(function (l) { return String(l.load_ref || '').trim().toUpperCase() === v.toUpperCase(); })[0];
            if (hit) {
                hint.classList.add('nd-load-match');
                hint.textContent = 'Same truck as ' + (hit.deliveries || []).map(function (d) {
                    return macBatchNo.format(d.batch) + ' ' + (d.supplier || '') + (d.kg ? ' (' + fmtKg(d.kg) + ' kg)' : '');
                }).join(', ') + '. The load cost is split between them by kg.';
            } else {
                hint.textContent = 'New load. Use the same reference on the other growers’ deliveries from this truck.';
            }
        },

        // ---------- Load cost (Speedy, 11 Dec 2026) ----------

        /** The load picked in Load Reference, from the recent loads (null for a new one). */
        _currentLoad: function () {
            var v = (byId('intakeLoadRef') && byId('intakeLoadRef').value || '').trim().toUpperCase();
            if (!v) return null;
            return _recentLoads.filter(function (l) { return String(l.load_ref || '').trim().toUpperCase() === v; })[0] || null;
        },

        /** A load that already has a cost: put it in the box (unless the person typed their own). */
        _suggestLoadCost: function () {
            var el = byId('intakeLoadCost');
            if (!el || _loadCostTyped) return;
            var l = api._currentLoad();
            el.value = l && l.load_cost_zar != null ? fmtKg(l.load_cost_zar) : '';
        },

        /** Under the box: the R/kg it comes to, over this delivery plus the others on the same load. */
        _updateLoadCostHint: function () {
            var hint = byId('intakeLoadCostHint');
            var el = byId('intakeLoadCost');
            if (!hint || !el) return;
            var cost = numOrNull(el.value);
            var l = api._currentLoad();
            var others = l ? (l.deliveries || []) : [];
            var kg = bagTotal() + others.reduce(function (s, d) { return s + (Number(d.kg) || 0); }, 0);
            if (cost == null) {
                hint.textContent = 'What the whole truck cost. Blank: the rate is entered later in My Day.';
                return;
            }
            if (cost < 0) { hint.textContent = 'The cost cannot be negative.'; return; }
            var perKg = kg > 0 ? 'R ' + (cost / kg).toFixed(2) + ' per kg' : 'R per kg once the bags are in';
            hint.textContent = others.length
                ? perKg + ' over ' + fmtKg(kg) + ' kg: split by kg with ' + others.length + (others.length === 1 ? ' other delivery' : ' other deliveries') + ' on this load (their cost is updated too).'
                : perKg + (kg > 0 ? ' (' + fmtKg(kg) + ' kg on this truck).' : '.');
        },

        // ---------- Transport invoice ----------

        _uploadInvoice: async function (input) {
            var files = input && input.files ? Array.prototype.slice.call(input.files) : [];
            if (input) input.value = '';
            if (!files.length) return;
            if (typeof _common === 'undefined' || !_common.uploadFile) { showInline('intakeInvoiceError', 'Upload is not available.'); return; }
            showInline('intakeInvoiceError', '');
            var file = files[0];
            _uploadsInFlight += 1;
            try {
                var safeName = (file.name || 'invoice').replace(/[^\w.-]/g, '_');
                var fileId = 'inv_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6) + '_' + safeName;
                var res = await _common.uploadFile({ file: file, resourceFolder: DOC_FOLDER, fileId: fileId });
                if (!res || !res.Success) throw new Error((res && res.LastErrorDescription) || 'Upload failed');
                var data = res.Data;
                var storedId = (data && data[0] && (data[0].fileId || data[0].key)) || (data && data.fileId) || fileId;
                var link = (data && data[0] && data[0].fileLink) || (data && data.fileLink) || null;
                _invoiceDocs.push({ file_id: storedId, file_link: link, name: file.name });
            } catch (err) {
                showInline('intakeInvoiceError', file.name + ': ' + (err.message || 'Upload failed'));
            } finally {
                _uploadsInFlight -= 1;
            }
            api._renderInvoiceDocs();
            api._draftSoon();
        },

        _renderInvoiceDocs: function () {
            var ul = byId('intakeInvoiceList');
            if (!ul) return;
            ul.innerHTML = _invoiceDocs.map(function (d, i) {
                var safe = d.file_link && /^https:\/\//i.test(d.file_link) ? d.file_link : '';
                return '<li class="d-flex align-items-center gap-2"><i class="fas fa-file-invoice" aria-hidden="true"></i>' +
                    (safe ? '<a href="' + esc(safe) + '" target="_blank" rel="noopener noreferrer">' + esc(d.name) + '</a>' : esc(d.name)) +
                    '<button type="button" class="btn btn-link btn-sm p-0 ms-auto text-danger" data-inv-del="' + i + '" aria-label="Remove ' + esc(d.name) + '">Remove</button></li>';
            }).join('');
        },

        // ---------- Quality on receipt ----------

        _syncQuality: function () {
            var off = !!(byId('intakeQualityNotTested') && byId('intakeQualityNotTested').checked);
            ['intakeQualityPv', 'intakeQualityFfa'].forEach(function (id) {
                var e = byId(id);
                if (!e) return;
                if (off) e.value = '';
                e.disabled = off;
            });
        },

        // ---------- Half-typed delivery (kept on this device) ----------

        _bindDraft: function () {
            var form = byId('createKernelBatchForm');
            if (form) ['input', 'change'].forEach(function (ev) { form.addEventListener(ev, function () { api._draftSoon(); }); });
            var restart = byId('intakeDraftRestartBtn');
            if (restart) restart.addEventListener('click', function () { api._draftConfirmUi(true); });
            var no = byId('intakeDraftRestartNo');
            if (no) no.addEventListener('click', function () { api._draftConfirmUi(false); });
            var yes = byId('intakeDraftRestartYes');
            if (yes) yes.addEventListener('click', function () { api._startAgain(); });
            var discard = byId('intakeDiscardBtn');
            if (discard) discard.addEventListener('click', function (e) { e.preventDefault(); api._discard(); });
        },

        _draftStoreKey: function (procurementId) {
            var uid = (typeof Session !== 'undefined' && Session.getUserId && Session.getUserId()) || 'me';
            return 'newDelivery.draft.' + uid + '.' + (procurementId ? 'truck.' + procurementId : 'plain');
        },

        _draftRead: function (key) {
            if (!key || typeof MacRemember === 'undefined') return null;
            var d = MacRemember.get(key, null);
            if (!d || d.v !== 1 || !d.saved_at || Date.now() - d.saved_at > DRAFT_DAYS * 864e5) {
                if (d) MacRemember.set(key, null);
                return null;
            }
            return d;
        },

        _draftSoon: function () {
            if (_draftPaused || !_draftKey) return;
            clearTimeout(_draftTimer);
            _draftTimer = setTimeout(api._draftFlush, 400);
            api._draftButtons();
        },

        /** Everything typed so far; null when nothing worth keeping has been entered. */
        _draftSnapshot: function () {
            var val = function (id) { var e = byId(id); return e ? e.value : ''; };
            var d = {
                v: 1,
                saved_at: Date.now(),
                date: val('intakeBatchReceivedDate'),
                supplier_id: val('intakeBatchGrower'),
                batch_number: val('intakeBatchNumber'),
                batch_custom: !!_batchNumberUserCustom,
                wet_nis: val('intakeBatchWetNis'),
                spread_count: val('intakeSpreadCount'),
                bags: _bags.map(function (b) { return { no: b.no, desc: b.desc, kg: b.kg, est: !!b.est, own: !!b.own }; }),
                next_bag_no: _nextBagNo,
                transporter_id: val('intakeTransporter'),
                consignment_ref: val('intakeConsignmentRef'),
                delivery_note_ref: val('intakeDeliveryNoteRef'),
                load_ref: val('intakeLoadRef'),
                collection: _selectedCollection.slice(),
                docs: _docs.slice(),
                area: _chosenArea,
                split_on: _splitOn,
                split_bags: val('intakeSplitBags'),
                split_area: val('intakeSplitArea'),
                nut_price: val('intakeNutPrice'),
                nut_final: !!(byId('intakeNutPriceFinal') && byId('intakeNutPriceFinal').checked),
                load_cost: _loadCostTyped ? val('intakeLoadCost') : '',
                invoice_ref: val('intakeInvoiceRef'),
                invoice_docs: _invoiceDocs.slice(),
                q_pv: val('intakeQualityPv'),
                q_ffa: val('intakeQualityFfa'),
                q_not_tested: !!(byId('intakeQualityNotTested') && byId('intakeQualityNotTested').checked)
            };
            var typed = (d.supplier_id && !_planTruck) || d.wet_nis && !_planTruck || d.consignment_ref.trim() || d.delivery_note_ref.trim() ||
                d.load_ref.trim() || d.transporter_id || d.docs.length || d.nut_price.trim() || d.batch_custom ||
                d.load_cost.trim() || d.invoice_ref.trim() || d.invoice_docs.length || d.q_pv.trim() || d.q_ffa.trim() || d.q_not_tested ||
                d.bags.some(function (b) { return !b.est && String(b.kg || '').trim(); }) || (d.bags.length > 1 && !_planTruck);
            return typed ? d : null;
        },

        /** Compares two snapshots, leaving out when it was typed and a batch number nobody typed. */
        _draftSig: function (d) {
            if (!d) return '';
            var c = Object.assign({}, d, { saved_at: 0 });
            if (!c.batch_custom) c.batch_number = '';
            return JSON.stringify(c);
        },

        _draftFlush: function () {
            clearTimeout(_draftTimer);
            if (_draftPaused || !_draftKey || typeof MacRemember === 'undefined') return;
            var snap = api._draftSnapshot();
            if (snap && _draftBaseline && api._draftSig(snap) === _draftBaseline) snap = null;
            MacRemember.set(_draftKey, snap);
            api._draftButtons();
        },

        _draftClear: function () {
            clearTimeout(_draftTimer);
            if (_draftKey && typeof MacRemember !== 'undefined') MacRemember.set(_draftKey, null);
        },

        /** "Discard delivery" and the "Closing keeps what you typed" note show once something is typed. */
        _draftButtons: function () {
            var has = !_draftPaused && !!api._draftSnapshot();
            var dis = byId('intakeDiscardBtn'), note = byId('intakeKeptNote');
            if (dis) dis.hidden = !has;
            if (note) note.hidden = !has;
        },

        _draftConfirmUi: function (ask) {
            var a = byId('intakeDraftActions'), c = byId('intakeDraftConfirm');
            if (a) a.hidden = !!ask;
            if (c) c.hidden = !ask;
            var f = ask ? byId('intakeDraftRestartNo') : byId('intakeDraftRestartBtn');
            if (f) f.focus();
        },

        _showDraftBar: function (d) {
            var bar = byId('intakeDraftBar');
            if (!bar) return;
            if (!d) { bar.hidden = true; return; }
            var t = new Date(d.saved_at);
            var today = new Date().toDateString() === t.toDateString();
            var when = (today ? 'today ' : t.toLocaleDateString('en-ZA', { day: 'numeric', month: 'short' }) + ' ') +
                t.toLocaleTimeString('en-ZA', { hour: '2-digit', minute: '2-digit' });
            setText('intakeDraftText', 'Carrying on where you left off (last typed ' + when + ').');
            api._draftConfirmUi(false);
            bar.hidden = false;
        },

        /** Start again: forget the kept delivery and open a clean form (same planned truck, if any). */
        _startAgain: function () {
            api._draftClear();
            var truck = _planTruck, areas = _planAreas.slice();
            if (_podItem && _pendingPodInboxId) api.showFromPodInbox(_podItem.item, _podItem.truck, _podItem.areas, { noDraft: true });
            else if (truck) api.showFromProcurement(truck, areas, { noDraft: true });
            else api.show({ noDraft: true });
        },

        _discard: async function () {
            if (typeof Swal !== 'undefined') {
                var r = await Swal.fire({
                    icon: 'warning', title: 'Discard this delivery?',
                    text: 'Everything typed on this form is cleared. Nothing has been saved yet.',
                    showCancelButton: true, confirmButtonText: 'Discard', cancelButtonText: 'Keep it',
                    confirmButtonColor: 'var(--mac-danger)'
                });
                if (!r.isConfirmed) return;
            }
            api._draftClear();
            _draftKey = null; // so closing does not keep it again
            var modalEl = document.getElementById(CONTAINER_ID);
            var inst = modalEl && typeof bootstrap !== 'undefined' ? bootstrap.Modal.getInstance(modalEl) : null;
            if (inst) inst.hide();
        },

        /** Puts a kept delivery back on the form (after show() has reset it). */
        _draftApply: async function (d) {
            _draftPaused = true;
            try {
                var set = function (id, v) { var e = byId(id); if (e && v != null) e.value = v; };
                set('intakeBatchReceivedDate', d.date);
                set('intakeBatchWetNis', d.wet_nis);
                set('intakeSpreadCount', d.spread_count);
                set('intakeConsignmentRef', d.consignment_ref);
                set('intakeDeliveryNoteRef', d.delivery_note_ref);
                set('intakeLoadRef', d.load_ref);
                set('intakeNutPrice', d.nut_price);
                if (byId('intakeNutPriceFinal')) byId('intakeNutPriceFinal').checked = !!d.nut_final;
                set('intakeInvoiceRef', d.invoice_ref);
                set('intakeQualityPv', d.q_pv);
                set('intakeQualityFfa', d.q_ffa);
                if (byId('intakeQualityNotTested')) byId('intakeQualityNotTested').checked = !!d.q_not_tested;
                api._syncQuality();
                _invoiceDocs = Array.isArray(d.invoice_docs) ? d.invoice_docs.filter(function (x) { return x && x.name && x.file_id; }) : [];
                api._renderInvoiceDocs();
                if (d.load_cost) { set('intakeLoadCost', d.load_cost); _loadCostTyped = true; }
                if (Array.isArray(d.bags) && d.bags.length) {
                    _bags = d.bags.map(function (b) { return { no: b.no, desc: b.desc || 'NIS', kg: b.kg == null ? '' : b.kg, est: !!b.est, own: !!b.own }; });
                    _nextBagNo = Math.max(d.next_bag_no || 1, _bags.reduce(function (m, b) { return Math.max(m, Number(b.no) || 0); }, 0) + 1);
                }
                _docs = Array.isArray(d.docs) ? d.docs.filter(function (x) { return x && x.name; }) : [];
                api._renderDocs();
                api._renderBags();
                api._updateLoadRefHint();
                if (d.area) {
                    _chosenArea = d.area;
                    api._renderAreaRadios();
                    api._updateBookInSummary();
                }
                if (d.split_on) {
                    api._openSplit();
                    set('intakeSplitArea', d.split_area);
                    set('intakeSplitBags', d.split_bags);
                    api._updatePlaced();
                }
                // Transport lists come from the pipeline config.
                await _configReady;
                set('intakeTransporter', d.transporter_id);
                api._syncEstimates(); api._renderBags(); api._updateSpread(); api._updatePlaced();
                // Supplier last: it refreshes the batch number and the collection points.
                if (d.supplier_id) {
                    await api._supplierListReady;
                    var sel = byId('intakeBatchGrower');
                    if (sel && Array.prototype.some.call(sel.options, function (o) { return o.value === d.supplier_id; })) {
                        sel.value = d.supplier_id;
                        api._syncSupplierBox();
                        await api._loadCollectionPoints(d.supplier_id);
                        _selectedCollection = (d.collection || []).filter(function (a) { return _collectionAddresses.indexOf(a) >= 0; });
                        api._renderCollectionPoints();
                    }
                }
                if (d.batch_custom && d.batch_number) {
                    set('intakeBatchNumber', d.batch_number);
                    _batchNumberUserCustom = true;
                } else if (d.supplier_id) {
                    // Not typed by hand: ask again, the next job number may have moved on.
                    api._refreshSuggestedBatchNumber(true);
                }
            } finally {
                _draftPaused = false;
                api._draftButtons();
            }
        },

        _applyBatchNumberLock: function () {
            var numberEl = byId('intakeBatchNumber');
            var locked = !canEditBatchNumber();
            if (numberEl) { if (locked) numberEl.setAttribute('readonly', 'readonly'); else numberEl.removeAttribute('readonly'); }
            setText('intakeBatchNumberHint', locked
                ? '\uD83D\uDD12 Auto-generated. Your role cannot change it.'
                : 'Auto-generated. Your role is allowed to change it.');
        },

        populateSupplierDropdown: function (preselectSupplierId) {
            var sel = document.getElementById('intakeBatchGrower');
            if (!sel) return;
            sel.innerHTML = '<option value="">Select supplier</option>';
            api._syncSupplierBox();
            if (typeof dataFunctions === 'undefined' || !dataFunctions.getContacts) { api._supplierListReady = Promise.resolve(); return api._supplierListReady; }
            api._supplierListReady = dataFunctions.getContacts(null, true).then(function (raw) {
                var contacts = Array.isArray(raw) ? raw : (raw && raw.get_contacts ? raw.get_contacts : (raw && raw.data ? raw.data : []));
                if (!Array.isArray(contacts)) return;
                var suppliers = contacts.filter(function (c) {
                    var t = (c.contact_type || '').trim();
                    return SUPPLIER_TYPES.indexOf(t) >= 0;
                });
                var opts = '<option value="">Select supplier</option>';
                suppliers.forEach(function (c) {
                    var name = c.company_name || c.trading_name || c.primary_contact_name || 'Unknown';
                    var code = c.supplier_number != null ? ' (' + c.supplier_number + ')' : '';
                    opts += '<option value="' + esc(c.id) + '">' + esc(name + code) + '</option>';
                });
                sel.innerHTML = opts;
                // Pre-select supplier if provided (e.g. from procurement calendar)
                if (preselectSupplierId) {
                    sel.value = preselectSupplierId;
                }
                api._syncSupplierBox();
                // Typing while the list loaded: show the matches now.
                var box = byId('intakeSupplierSearch');
                if (box && document.activeElement === box) api._comboOpen(box.value);
                sel.removeEventListener('change', api._onGrowerChange);
                sel.addEventListener('change', api._onGrowerChange);
                // Trigger batch number suggestion if we pre-selected a supplier
                if (preselectSupplierId && sel.value === preselectSupplierId) {
                    api._onGrowerChange();
                }
            }).catch(function (e) { console.error('Error loading suppliers:', e); });
            return api._supplierListReady;
        },

        showAddSupplierForm: function (prefillName) {
            var formEl = document.getElementById('intakeNewSupplierForm');
            var nameEl = document.getElementById('intakeNewSupplierName');
            var errEl = document.getElementById('intakeNewSupplierError');
            ['intakeNewSupplierName', 'intakeNewSupplierCode', 'intakeNewSupplierProvince', 'intakeNewSupplierArea', 'intakeNewSupplierContact', 'intakeNewSupplierNotes'].forEach(function (id) {
                var el = document.getElementById(id);
                if (el) el.value = '';
            });
            if (nameEl && typeof prefillName === 'string') nameEl.value = prefillName;
            if (formEl) formEl.style.display = '';
            if (errEl) { errEl.style.display = 'none'; errEl.textContent = ''; }
            if (nameEl) setTimeout(function () { nameEl.focus(); }, 50);
        },

        hideAddSupplierForm: function () {
            var formEl = document.getElementById('intakeNewSupplierForm');
            var errEl = document.getElementById('intakeNewSupplierError');
            if (formEl) formEl.style.display = 'none';
            if (errEl) { errEl.style.display = 'none'; errEl.textContent = ''; }
        },

        submitNewSupplierForm: function () {
            var nameEl = document.getElementById('intakeNewSupplierName');
            var codeEl = document.getElementById('intakeNewSupplierCode');
            var errEl = document.getElementById('intakeNewSupplierError');
            var companyName = nameEl && nameEl.value ? nameEl.value.trim() : '';
            var codeVal = codeEl && codeEl.value !== '' ? parseInt(codeEl.value, 10) : NaN;
            if (!companyName) {
                if (errEl) { errEl.textContent = 'Company name is required.'; errEl.style.display = 'block'; }
                if (nameEl) nameEl.focus();
                return;
            }
            if (isNaN(codeVal) || codeVal < 0) {
                if (errEl) { errEl.textContent = 'Supplier code must be a number (0–99) used for batch naming.'; errEl.style.display = 'block'; }
                if (codeEl) codeEl.focus();
                return;
            }
            if (errEl) { errEl.style.display = 'none'; errEl.textContent = ''; }
            var data = {
                company_name: companyName,
                supplier_number: codeVal,
                physical_province: (document.getElementById('intakeNewSupplierProvince') && document.getElementById('intakeNewSupplierProvince').value) ? document.getElementById('intakeNewSupplierProvince').value.trim() : null,
                physical_city: (document.getElementById('intakeNewSupplierArea') && document.getElementById('intakeNewSupplierArea').value) ? document.getElementById('intakeNewSupplierArea').value.trim() : null,
                primary_contact_name: (document.getElementById('intakeNewSupplierContact') && document.getElementById('intakeNewSupplierContact').value) ? document.getElementById('intakeNewSupplierContact').value.trim() : null,
                notes: (document.getElementById('intakeNewSupplierNotes') && document.getElementById('intakeNewSupplierNotes').value) ? document.getElementById('intakeNewSupplierNotes').value.trim() : null
            };
            api.doCreateSupplier(data);
        },

        doCreateSupplier: function (data) {
            if (typeof dataFunctions === 'undefined' || !dataFunctions.createContact) {
                if (typeof Swal !== 'undefined') Swal.fire('Error', 'Create contact not available.', 'error');
                return;
            }
            var payload = {
                contact_type: 'nis_supplier',
                company_name: data.company_name,
                supplier_number: data.supplier_number,
                physical_province: data.physical_province || null,
                physical_city: data.physical_city || null,
                primary_contact_name: data.primary_contact_name || null,
                notes: data.notes || null,
                status: 'active'
            };
            dataFunctions.createContact(payload).then(function (res) {
                var id = (res && res.id) || (res && res.data && res.data.id);
                if (id) {
                    api.hideAddSupplierForm();
                    // Reloads the list and selects the new supplier once it is in it (batch number, addresses).
                    api.populateSupplierDropdown(id);
                    if (typeof Swal !== 'undefined') Swal.fire({ icon: 'success', title: 'Supplier added', timer: 1500, showConfirmButton: false });
                } else {
                    if (typeof Swal !== 'undefined') Swal.fire('Error', (res && res.error) || 'Failed to add supplier', 'error');
                }
            }).catch(function (e) {
                if (typeof Swal !== 'undefined') Swal.fire('Error', e.message || 'Failed to add supplier', 'error');
            });
        },

        show: async function (options) {
            if (!canCreateIntakeBatch()) return;
            var opts = options || {};
            var today = new Date().toISOString().split('T')[0];
            // Reopened while open (Start again): keep nothing from the form being replaced.
            clearTimeout(_draftTimer);
            _draftPaused = true;
            _draftBaseline = null;
            _draftKey = api._draftStoreKey(opts.fromProcurement ? _pendingProcurementId : null);
            var draft = opts.noDraft ? null : api._draftRead(_draftKey);
            api._comboClose();
            var supBox = byId('intakeSupplierSearch');
            if (supBox) supBox.classList.remove('nd-pod-check', 'nd-pod-filled');
            var supSel = byId('intakeBatchGrower');
            if (supSel) supSel.classList.remove('nd-pod-check', 'nd-pod-filled');

            // Use prefilled received date if provided, else today
            var receivedDate = (opts.receivedDate && String(opts.receivedDate).split('T')[0]) || today;
            var dateEl = document.getElementById('intakeBatchReceivedDate');
            if (dateEl) {
                dateEl.value = receivedDate;
                dateEl.removeEventListener('change', api._onReceivedDateChange);
                dateEl.addEventListener('change', api._onReceivedDateChange);
            }

            _batchNumberUserCustom = false;
            var numberEl = document.getElementById('intakeBatchNumber');
            if (numberEl) numberEl.value = '';
            numberEl && numberEl.setAttribute('placeholder', 'BN suggestion');

            var wetEl = document.getElementById('intakeBatchWetNis');
            if (wetEl) wetEl.value = opts.wetNisKg != null ? fmtKg(opts.wetNisKg) : '';

            _pendingGrowerNameOverride = opts.growerNameOverride || null;

            // New Delivery state: one empty bag row, no transport / documents yet.
            _bags = [{ no: 1, desc: 'NIS', kg: '' }];
            _nextBagNo = 2;
            var spreadEl = byId('intakeSpreadCount');
            if (spreadEl) spreadEl.value = '';
            _docs = [];
            _uploadsInFlight = 0;
            _collectionAddresses = [];
            _selectedCollection = [];
            ['intakeDeliveryNoteRef', 'intakeConsignmentRef', 'intakeLoadRef', 'intakeNutPrice', 'intakeLoadCost', 'intakeInvoiceRef',
                'intakeQualityPv', 'intakeQualityFfa'].forEach(function (id) { var e = byId(id); if (e) e.value = ''; });
            if (byId('intakeQualityNotTested')) byId('intakeQualityNotTested').checked = false;
            api._syncQuality();
            _invoiceDocs = [];
            _loadCostTyped = false;
            showInline('intakeInvoiceError', '');
            api._renderInvoiceDocs();
            // Load cost: only for roles that see costs (the server checks the same).
            if (byId('intakeLoadCostBox')) byId('intakeLoadCostBox').hidden = !(typeof MacPriceAccess === 'undefined' || MacPriceAccess.canSee());
            if (byId('intakeNutPriceFinal')) byId('intakeNutPriceFinal').checked = false;
            // The nut price box shows only for "See costs and margins" (checked on the server).
            if (byId('intakeNutPriceBox') && dataFunctions.costsCall) {
                byId('intakeNutPriceBox').classList.add('d-none');
                dataFunctions.costsCall('portal_actor_sees_margins', {}).then(function (ok) {
                    // Typing a price also needs costs.edit (Procurement / admins); set_delivery_nut_price checks it too.
                    var canEditCosts = typeof hasAction === 'function' && hasAction('costs.edit');
                    if (ok === true && canEditCosts && byId('intakeNutPriceBox')) byId('intakeNutPriceBox').classList.remove('d-none');
                });
            }
            api._toggleTransporterForm(false);
            api._resetPod();
            showInline('intakeDocsError', '');
            api._renderDocs();
            api._renderBags();
            api._renderCollectionPoints();
            api._applyBatchNumberLock();
            _configReady = api._loadConfig().then(function () { api._renderBags(); });
            api._loadRecentLoads();
            api._updateLoadRefHint();

            // With a kept delivery the supplier is put back by _draftApply (no batch-number fetch twice).
            api.populateSupplierDropdown(draft && draft.supplier_id ? null : opts.supplierId);

            // Planned truck: title, storage area choice and "When you save" box. Plain New Delivery hides them.
            if (opts.fromProcurement && _planTruck) api._renderBookIn();
            else { api._resetBookInUi(); api._showAreaPicker(); }

            api._showDraftBar(draft);
            _draftPaused = false;
            api._draftButtons();
            if (draft) api._draftApply(draft);

            var modalEl = document.getElementById(CONTAINER_ID);
            if (modalEl && typeof bootstrap !== 'undefined') bootstrap.Modal.getOrCreateInstance(modalEl).show();
            else if (typeof $ !== 'undefined' && $.fn.modal) $('#' + CONTAINER_ID).modal('show');
            var body = modalEl && modalEl.querySelector('.modal-body');
            if (body) body.scrollTop = 0;
        },

        /** Book in a planned truck (from the Expected trucks list). areas = [{code,label}] from the plan payload. */
        showFromProcurement: function (procurement, areas, extra) {
            if (!procurement) return;
            if (!canCreateIntakeBatch()) return;
            _pendingProcurementId = procurement.id || null;
            _planTruck = procurement;
            _planAreas = Array.isArray(areas) ? areas : [];
            _chosenArea = procurement.storage_area_code || '';
            if (!_planAreas.length && typeof dataFunctions !== 'undefined' && dataFunctions.getProcurementPlan) {
                var t0 = new Date().toISOString().split('T')[0];
                dataFunctions.getProcurementPlan(t0, t0).then(function (plan) {
                    if (plan && Array.isArray(plan.areas) && _planTruck === procurement) {
                        _planAreas = plan.areas;
                        api._renderBookIn();
                    }
                }).catch(function () {});
            }
            api.show({
                supplierId:        procurement.supplier_id || null,
                growerNameOverride: procurement.grower_name || null,
                receivedDate:      procurement.scheduled_date || null,
                wetNisKg:          procurement.predicted_weight_kg || null,
                fromProcurement:   true,
                noDraft:           !!(extra && extra.noDraft)
            });
        },

        _onGrowerChange: function () {
            _batchNumberUserCustom = false;
            api._refreshSuggestedBatchNumber(true);
            var sel = byId('intakeBatchGrower');
            api._loadCollectionPoints(sel && sel.value ? sel.value : null);
        },

        _onReceivedDateChange: function () {
            if (_batchNumberUserCustom) return;
            api._refreshSuggestedBatchNumber(true);
        },

        /** @param {boolean} force - false only used internally when date changes and !custom; grower/refresh always pass true */
        _refreshSuggestedBatchNumber: function (force) {
            var sel = document.getElementById('intakeBatchGrower');
            var numberEl = document.getElementById('intakeBatchNumber');
            if (!sel || !numberEl || typeof dataFunctions === 'undefined' || !dataFunctions.getNextBatchNumber) return;
            var supplierId = (sel.value || '').trim() || null;
            if (!supplierId) {
                if (force) {
                    numberEl.value = '';
                    numberEl.setAttribute('placeholder', 'Suggested Bn… or type any batch number');
                    api._applyBatchNumberLock();
                }
                return;
            }
            if (!force && _batchNumberUserCustom) return;
            numberEl.value = '';
            numberEl.setAttribute('placeholder', 'Loading…');
            var dateEl = document.getElementById('intakeBatchReceivedDate');
            var year = dateEl && dateEl.value ? new Date(dateEl.value + 'T12:00:00').getFullYear() : new Date().getFullYear();
            dataFunctions.getNextBatchNumber(supplierId, year).then(function (nextId) {
                var val = (nextId != null && typeof nextId === 'string') ? nextId : (nextId != null ? String(nextId) : '');
                numberEl.value = macBatchNo.format(val);
                numberEl.setAttribute('placeholder', val ? '' : 'Will assign on save');
                api._applyBatchNumberLock();
                _batchNumberUserCustom = false;
            }).catch(function (err) {
                console.error('getNextBatchNumber failed:', err);
                numberEl.value = '';
                numberEl.setAttribute('placeholder', 'Suggested Bn… or type any batch number');
                api._applyBatchNumberLock();
            });
        },

        save: async function () {
            if (!canCreateIntakeBatch()) return;
            // Captured now: hiding the modal (below) clears it on hidden.bs.modal.
            var podInboxId = _pendingPodInboxId;
            var batchNumber = macBatchNo.toStored((byId('intakeBatchNumber') && byId('intakeBatchNumber').value || '').trim());
            var receivedDate = byId('intakeBatchReceivedDate') && byId('intakeBatchReceivedDate').value;
            var wetNis = numOrNull(byId('intakeBatchWetNis') && byId('intakeBatchWetNis').value);
            var supplierEl = byId('intakeBatchGrower');
            var supplierId = supplierEl && supplierEl.value ? supplierEl.value : null;
            var growerName = null;
            if (supplierEl && supplierEl.selectedIndex >= 0) {
                var opt = supplierEl.options[supplierEl.selectedIndex];
                if (opt && opt.text) growerName = opt.text.trim();
            }
            if (growerName === '' || growerName === 'Select supplier') growerName = null;
            // Fall back to procurement grower name override when no supplier selected
            if (!growerName && _pendingGrowerNameOverride) growerName = _pendingGrowerNameOverride;

            var transporterId = byId('intakeTransporter') && byId('intakeTransporter').value || '';
            var deliveryNoteRef = (byId('intakeDeliveryNoteRef') && byId('intakeDeliveryNoteRef').value || '').trim();
            var consignmentRef = (byId('intakeConsignmentRef') && byId('intakeConsignmentRef').value || '').trim();
            var loadRef = (byId('intakeLoadRef') && byId('intakeLoadRef').value || '').trim().replace(/\s+/g, ' ');
            var weighedBags = _bags.map(function (b) {
                var row = { no: b.no, description: b.desc, weight_kg: numOrNull(b.kg) };
                if (b.est && estimatesAllowed()) row.estimated = true;
                return row;
            }).filter(function (b) { return b.weight_kg != null && b.weight_kg > 0; });

            var problems = [];
            if (!receivedDate) problems.push('Date Received is required.');
            if (!supplierId && !growerName) problems.push('Supplier is required.');
            if (!batchNumber) problems.push('Batch Number is required.');
            if (wetNis != null && wetNis < 0) problems.push("Supplier's declared weight cannot be negative.");
            if (!weighedBags.length) problems.push('Add at least one bag with a weight greater than 0.');
            if (!deliveryNoteRef) problems.push('Delivery Note Reference is required.');
            // When the pipeline config could not be loaded the lists are empty, so these stay optional.
            if (_configLoaded && !transporterId) problems.push('Select a Transporter.');
            // Quality on receipt: PV (FFA optional), or Not tested yet.
            var qNotTested = !!(byId('intakeQualityNotTested') && byId('intakeQualityNotTested').checked);
            var qPvRaw = (byId('intakeQualityPv') && byId('intakeQualityPv').value || '').trim();
            var qFfaRaw = (byId('intakeQualityFfa') && byId('intakeQualityFfa').value || '').trim();
            var qPv = qPvRaw === '' ? null : numOrNull(qPvRaw.replace(',', '.'));
            var qFfa = qFfaRaw === '' ? null : numOrNull(qFfaRaw.replace(',', '.'));
            if (!qNotTested) {
                if (qPvRaw === '') problems.push('Quality on receipt: type the PV, or tick Not tested yet.');
                else if (qPv == null || qPv < 0 || qPv > 100) problems.push('Quality on receipt: the PV must be a number from 0 to 100.');
                if (qFfaRaw !== '' && (qFfa == null || qFfa < 0 || qFfa > 100)) problems.push('Quality on receipt: the FFA must be a number from 0 to 100.');
            }
            var loadCostBox = byId('intakeLoadCostBox');
            var loadCostRaw = loadCostBox && !loadCostBox.hidden ? (byId('intakeLoadCost').value || '').trim() : '';
            var loadCost = loadCostRaw === '' ? null : numOrNull(loadCostRaw);
            if (loadCostRaw !== '' && (loadCost == null || loadCost < 0)) problems.push('Load cost must be a rand amount (0 or more).');
            var invoiceRef = (byId('intakeInvoiceRef') && byId('intakeInvoiceRef').value || '').trim().replace(/\s+/g, ' ');
            if (_invoiceDocs.length && !invoiceRef) problems.push('Type the transport invoice reference for the attached invoice.');
            if (_uploadsInFlight > 0) problems.push('Documents are still uploading. Wait a moment and save again.');
            var split = api._splitPlan();
            if (split.splitN && !_chosenArea) problems.push('Choose where the first bags went.');
            if (split.splitN && split.splitArea === _chosenArea) problems.push('The second area must be different from the first.');
            // Captured now: closing the modal resets the area picker before the bags are tagged below.
            var tagArea = _chosenArea;
            if (problems.length) {
                if (typeof Swal !== 'undefined') {
                    Swal.fire({
                        icon: 'error',
                        title: 'Please check the delivery',
                        html: '<ul class="text-start mb-0">' + problems.map(function (p) { return '<li>' + esc(p) + '</li>'; }).join('') + '</ul>'
                    });
                }
                return;
            }

            try {
                // Planned truck: if the area was changed, record it on the truck first so the DB
                // puts the stock into that area when the truck converts below.
                if (_pendingProcurementId && _planTruck && _chosenArea && _chosenArea !== (_planTruck.storage_area_code || '')) {
                    var areaRes = (typeof dataFunctions !== 'undefined' && dataFunctions._rpcWrite)
                        ? await dataFunctions._rpcWrite('set_procurement_storage_area', { p_id: _pendingProcurementId, p_storage_area_code: _chosenArea })
                        : { success: false, error: 'Storage area could not be saved.' };
                    if (!areaRes || areaRes.success === false) {
                        throw new Error((areaRes && areaRes.error) || 'Could not save the storage area.');
                    }
                }

                // Step 1: create row in batches (uses form batch number as human-readable id)
                var batchResult = await dataFunctions.upsertBatch({
                    batch_id:   batchNumber,
                    batch_type: 'kernel'
                });
                if (!batchResult || !batchResult.success || !batchResult.id) {
                    throw new Error(batchResult && batchResult.error ? batchResult.error : 'Failed to create batch record');
                }

                var batchUuid = batchResult.id;
                if (typeof dataFunctions.clearCachePattern === 'function') {
                    dataFunctions.clearCachePattern('kernel_batches');
                }
                var existingRows = await dataFunctions.getKernelBatches(null, true, { search: batchNumber, limit: 200 });
                var sameBatch = (existingRows || []).filter(function (r) {
                    return String(r.batch_number || '').trim() === batchNumber;
                }).find(function (r) {
                    return String(r.batch_id) === String(batchUuid);
                });
                if (sameBatch) {
                    var st = String(sameBatch.status || '').toLowerCase();
                    if (st !== 'intake' && st !== 'receiving') {
                        throw new Error('This batch number is already used (status: ' + (sameBatch.status || 'unknown') + '). It will not appear in Receiving. Use a **new, unique** batch number for a new intake batch.');
                    }
                }

                // Step 2: create row in kernel (status = intake)
                var kernelResult = await dataFunctions.initializeKernelForBatch({
                    batch_uuid:           batchUuid,
                    supplier_id:          supplierId   || null,
                    grower_name:          growerName   || null,
                    received_date:        receivedDate || null,
                    wet_nis_received_kg:  wetNis
                });
                var krOk = kernelResult && (kernelResult.success === true || kernelResult.success === 'true' ||
                    (kernelResult.id && kernelResult.success !== false));
                if (!krOk) {
                    throw new Error(kernelResult && kernelResult.error ? kernelResult.error : 'Failed to initialize kernel record');
                }

                // Step 3: bags, transport and documents. The batch already exists, so a failure here is a warning, not an abort.
                var deliveryProblem = null;
                try {
                    if (!kernelResult.id) throw new Error('the new kernel record id was not returned');
                    var transporterRow = _transporters.filter(function (t) { return String(t.id) === String(transporterId); })[0];
                    var deliveryRes = await dataFunctions.saveKernelDelivery({
                        kernel_id: kernelResult.id,
                        bags: weighedBags,
                        transport: {
                            transporter_id: transporterId || null,
                            transporter_name: transporterRow ? transporterRow.name : null,
                            delivery_note_ref: deliveryNoteRef,
                            consignment_ref: consignmentRef || null,
                            load_ref: loadRef || null,
                            collection_points: _selectedCollection.slice(),
                            // Transport type dropped from New delivery (Speedy, 11 Dec 2026): the load cost says more.
                            // Blank on purpose: the load cost (if typed) is set below; otherwise a My Day task.
                            rate_zar: null,
                            // An "Attach transport invoice" task waits in My Day until invoice_ref is in.
                            invoice_due: true,
                            invoice_ref: invoiceRef || null,
                            invoice_documents: invoiceRef ? _invoiceDocs.slice() : []
                        },
                        documents: _docs.slice()
                    });
                    if (!deliveryRes || deliveryRes.success === false) {
                        throw new Error((deliveryRes && deliveryRes.error) || 'the delivery details were rejected');
                    }
                    // Optional nut price (round 5). A failure here is reported but does not undo the delivery.
                    var nutRaw = String((byId('intakeNutPrice') && byId('intakeNutPrice').value) || '').replace(/\s/g, '').replace(',', '.');
                    if (nutRaw !== '' && !byId('intakeNutPriceBox').classList.contains('d-none')) {
                        var nutVal = parseFloat(nutRaw);
                        var nutRes = isFinite(nutVal) && nutVal >= 0
                            ? await dataFunctions.costsCall('set_delivery_nut_price', { p_kernel_id: kernelResult.id, p_price_per_kg: nutVal, p_is_final: !!(byId('intakeNutPriceFinal') && byId('intakeNutPriceFinal').checked), p_notes: null })
                            : { success: false, error: 'the nut price is not a number' };
                        if (!nutRes || nutRes.success === false) {
                            _common.showToastMessage('Delivery saved, but the nut price was not: ' + ((nutRes && nutRes.error) || 'unknown error') + '. Add it on the batch page.', 'warning');
                        }
                    }
                    // Quality on receipt and load cost. A failure here is reported, the delivery stays.
                    var qRes = dataFunctions.setKernelReceiptQuality
                        ? await dataFunctions.setKernelReceiptQuality(kernelResult.id, qPv, qFfa, qNotTested)
                        : { success: false, error: 'refresh the page' };
                    if (!qRes || qRes.success === false) {
                        _common.showToastMessage('Delivery saved, but the PV / FFA were not: ' + ((qRes && qRes.error) || 'unknown error') + '. Add them on the batch page (Samples).', 'warning');
                    }
                    if (loadCost != null) {
                        var lcRes = dataFunctions.setDeliveryLoadCost
                            ? await dataFunctions.setDeliveryLoadCost(kernelResult.id, loadCost)
                            : { success: false, error: 'refresh the page' };
                        if (!lcRes || lcRes.success === false) {
                            _common.showToastMessage('Delivery saved, but the load cost was not: ' + ((lcRes && lcRes.error) || 'unknown error') + '. It is waiting in My Day.', 'warning');
                        }
                    }
                } catch (delErr) {
                    console.warn('[New Delivery] saveKernelDelivery failed:', delErr);
                    deliveryProblem = (delErr && delErr.message) || 'unknown error';
                }

                // Saved: the kept half-typed copy is done with (and closing must not keep it again).
                api._draftClear();
                _draftKey = null;
                var modalEl = document.getElementById(CONTAINER_ID);
                if (modalEl && typeof bootstrap !== 'undefined') {
                    var inst = bootstrap.Modal.getInstance(modalEl);
                    if (inst) inst.hide();
                } else if (typeof $ !== 'undefined' && $.fn.modal) {
                    $('#' + CONTAINER_ID).modal('hide');
                }

                // Booked from a POD sent on WhatsApp: take it off the "POD received on WhatsApp" list.
                if (podInboxId && typeof dataFunctions.closeIntakePodInbox === 'function') {
                    _pendingPodInboxId = null;
                    try { await dataFunctions.closeIntakePodInbox(podInboxId, 'booked', batchUuid); }
                    catch (podErr) { console.warn('[New Delivery] Could not close the WhatsApp POD:', podErr); }
                    document.dispatchEvent(new CustomEvent('mac:pod-inbox-changed'));
                }

                // If booked in from a planned truck, mark the procurement as converted
                if (_pendingProcurementId) {
                    var pendingId = _pendingProcurementId;
                    _pendingProcurementId = null;
                    _pendingGrowerNameOverride = null;
                    var dfConvert = (typeof _dataFunctions !== 'undefined' && _dataFunctions) ? _dataFunctions
                        : (typeof dataFunctions !== 'undefined' ? dataFunctions : null);
                    if (dfConvert && typeof dfConvert.convertKernelIntakeProcurement === 'function') {
                        // Awaited so the Expected trucks refresh below no longer shows this truck.
                        try {
                            await dfConvert.convertKernelIntakeProcurement(pendingId, batchUuid);
                        } catch (err) {
                            console.warn('[New Delivery] Failed to convert procurement:', err);
                        }
                    }
                }

                // Bag tags: a planned truck's bags were tagged with its area by the database on convert.
                // Here: a plain delivery's area, and the split. A failure only leaves bags "Not placed yet".
                if (!deliveryProblem && kernelResult.id && tagArea && typeof dataFunctions.moveNisBags === 'function') {
                    try {
                        var bagNos = weighedBags.map(function (b) { return b.no; });
                        var nSplit = Math.min(split.splitN, bagNos.length);
                        var firstNos = bagNos.slice(0, bagNos.length - nSplit);
                        var restNos = bagNos.slice(bagNos.length - nSplit);
                        if (firstNos.length) await dataFunctions.moveNisBags(kernelResult.id, firstNos, tagArea);
                        if (restNos.length && split.splitArea) await dataFunctions.moveNisBags(kernelResult.id, restNos, split.splitArea);
                    } catch (tagErr) {
                        console.warn('[New Delivery] Tagging bags failed:', tagErr);
                    }
                }

                if (typeof Swal !== 'undefined') {
                    if (deliveryProblem) {
                        Swal.fire({
                            icon: 'warning',
                            title: 'Batch created, delivery details not saved',
                            text: 'Batch ' + macBatchNo.format(batchNumber) + ' was created, but its bag weights, transport details, collection points and documents were NOT saved (' + deliveryProblem + '). Open the batch to add them again.'
                        });
                    } else {
                        Swal.fire({
                            icon: 'success',
                            title: 'Delivery saved',
                            text: 'Kernel batch is in intake. Complete Stage 1 steps then move to raw stock when ready.',
                            timer: 2500,
                            showConfirmButton: false
                        });
                    }
                }

                if (typeof dataFunctions.clearCachePattern === 'function') {
                    dataFunctions.clearCachePattern('kernel_batches');
                }
                var grid = (typeof _growerIntakeGrid !== 'undefined' && _growerIntakeGrid.loadIntakeBatches) ? _growerIntakeGrid
                    : (typeof window.growerIntakeGrid !== 'undefined' && window.growerIntakeGrid.loadIntakeBatches ? window.growerIntakeGrid : null);
                if (grid) {
                    await grid.loadIntakeBatches(true);
                    // Refresh Expected trucks to remove the booked-in truck
                    if (typeof grid.loadProcurements === 'function') grid.loadProcurements(true);
                } else {
                    console.warn('[New Delivery] Grower Intake grid not found; refresh the page to see the new batch.');
                }
            } catch (e) {
                console.error(e);
                var msg = e.message || '';
                var isRbacDenied = msg.indexOf('operation EXECUTE is not allowed') >= 0 || msg.indexOf('Access denied') >= 0;
                if (typeof Swal !== 'undefined') {
                    if (isRbacDenied) {
                        Swal.fire({
                            icon: 'error',
                            title: 'Permission denied',
                            html: 'Creating a batch was blocked by the server. <strong>Ask an admin</strong> to either set the Lambda env <code>SUPABASE_URL</code> to the project where permissions were granted, or run the EXECUTE grants on the database the server uses. See <strong>BluePrint/RBAC_GUIDE.md</strong> or <strong>LAMBDA_ENV_REQUIRED.md</strong>.'
                        });
                    } else {
                        Swal.fire('Error', msg || 'Failed to save delivery', 'error');
                    }
                }
            }
        }
    };
    return api;
})();
_modal_grower_create_kernel_batch.init();
