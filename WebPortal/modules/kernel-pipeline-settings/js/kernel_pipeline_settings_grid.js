/**
 * Kernel Pipeline Settings — one screen for everything Macavation asked to be adjustable.
 *
 * Everything loads from getKernelPipelineConfig(). Each card saves on its own Save button and
 * only sends the rows that changed. Role access for "Edit batch number" reuses the existing
 * admin role-action functions (getRoles / getActions / getRoleActions / createRoleAction /
 * deleteRoleActionForRole); it saves per checkbox, like the Customize screen does.
 *
 * Security invariant: every DB-sourced or typed string goes into the DOM via esc();
 * keys (test_key, crate_type, ids) are only ever read from the RPC rows, never typed.
 */
var _kernelPipelineSettingsGrid = (function () {
    'use strict';

    var NS = '.kps';
    var EDIT_BATCH_ACTION = 'grower_intake.edit_batch_number';
    var SILO_COUNT = 12;
    var STAGE_LABELS = { washing: 'Washing', sorting: 'Sorting' };

    var TAB_LABELS = { intake: 'Intake & quality', plant: 'Plant', prices: 'Prices', alerts: 'Stock alerts' };
    var PANES = { intake: '#kpsPaneIntake', plant: '#kpsPanePlant', prices: '#kpsPanePrices', alerts: '#kpsPaneAlerts' };

    var state = { cfg: null, roles: null, actions: null, roleActions: null, roleAccessOk: false, tab: null, tabs: [], pricesInit: false, alertsInit: false };

    function esc(v) {
        return (typeof _common !== 'undefined' && _common.escapeHtml)
            ? _common.escapeHtml(v)
            : String(v == null ? '' : v);
    }

    function canEdit() {
        return typeof window.hasAction === 'function' && window.hasAction('kernel_settings.edit');
    }

    // Intake & quality and Plant: only people who can edit settings (hasAction passes for super_user/admin).
    function canSettings() { return canEdit(); }

    function canPrices() {
        return typeof window.hasAction === 'function' && window.hasAction('kernel_prices.view');
    }

    // Stock alerts keeps the access it had as its own menu item (the stock-alert-rules-grid feature).
    function canAlerts() {
        return typeof roleMenuConfig !== 'undefined' && roleMenuConfig.hasAccess('stock-alert-rules-grid');
    }

    function visibleTabs() {
        var t = [];
        if (canSettings()) { t.push('intake'); t.push('plant'); }
        if (canPrices()) t.push('prices');
        if (canAlerts()) t.push('alerts');
        return t;
    }

    function toast(msg, type) {
        if (typeof _common !== 'undefined' && _common.showToastMessage) {
            _common.showToastMessage(msg, type || 'info');
        }
    }

    function errText(res, fallback) {
        return (res && res.error) ? String(res.error) : fallback;
    }

    // Blank -> null; otherwise a plain number (NaN when not numeric).
    function numOrNull(s) {
        var t = String(s == null ? '' : s).trim();
        if (t === '') return null;
        return Number(t);
    }

    // Weight box: blank -> null; "1,000.00" / "12,5" -> number; unreadable text -> NaN (caller's invalid check).
    function kgOrNull(s) {
        var t = String(s == null ? '' : s).trim();
        if (t === '') return null;
        var n = _common.parseKg(t);
        return n == null ? NaN : n;
    }

    function kgAttr(v) {
        return esc(_common.formatKg(v));
    }

    function same(a, b) {
        return (a == null && b == null) || (a != null && b != null && Number(a) === Number(b));
    }

    function numAttr(v) {
        return v == null ? '' : esc(String(v));
    }

    function dis() { return canEdit() ? '' : ' disabled'; }

    function saveBtn(id, label) {
        return canEdit()
            ? '<button type="button" class="btn btn-primary btn-sm" id="' + id + '"><i class="fas fa-save me-1"></i>' + esc(label || 'Save') + '</button>'
            : '';
    }

    function card(title, bodyHtml, footHtml) {
        return '<div class="card mb-3"><div class="card-header"><strong>' + esc(title) + '</strong></div>' +
            '<div class="card-body">' + bodyHtml + '</div>' +
            (footHtml ? '<div class="card-footer text-end">' + footHtml + '</div>' : '') + '</div>';
    }

    // ------------------------------------------------------------------
    // Cards.
    // ------------------------------------------------------------------

    function specCard(cfg) {
        var rows = (cfg.spec_thresholds || []).map(function (t) {
            return '<tr data-test="' + esc(t.test_key) + '">' +
                '<td>' + esc(t.label || t.test_key) + '</td>' +
                '<td><select class="form-select form-select-sm kps-select kps-dir"' + dis() + '>' +
                '<option value="max"' + (t.direction !== 'min' ? ' selected' : '') + '>Lower</option>' +
                '<option value="min"' + (t.direction === 'min' ? ' selected' : '') + '>Higher</option>' +
                '</select></td>' +
                '<td><input type="number" step="any" min="0" class="form-control form-control-sm kps-num kps-green" value="' + numAttr(t.green_limit) + '"' + dis() + '></td>' +
                '<td><input type="number" step="any" min="0" class="form-control form-control-sm kps-num kps-yellow" value="' + numAttr(t.yellow_limit) + '"' + dis() + '></td>' +
                '<td><span class="badge bg-danger">Red</span></td></tr>';
        }).join('');
        var body = '<div class="table-responsive"><table class="table align-middle mb-2 kps-table"><thead><tr>' +
            '<th>Test</th><th>Better when</th><th>Green up to</th><th>Yellow up to</th><th>Above that</th></tr></thead><tbody>' +
            rows + '</tbody></table></div>' +
            '<div class="kps-hint">When \'Better when\' is Higher, the limits read as \'green from\' and \'yellow from\'. ' +
            'Leave a test\'s limits blank and it shows no colour.</div>';
        return card('Sample spec limits', body, saveBtn('kpsSaveSpec'));
    }

    function crateCard(cfg) {
        var list = cfg.crate_weights || [];
        var rows = '';
        ['washing', 'sorting'].forEach(function (stage) {
            list.filter(function (c) { return c.stage === stage; }).forEach(function (c) {
                rows += '<tr data-stage="' + esc(c.stage) + '" data-crate="' + esc(c.crate_type) + '">' +
                    '<td>' + esc(STAGE_LABELS[stage] || stage) + ' &middot; ' + esc(c.label || c.crate_type) + '</td>' +
                    '<td><input type="text" inputmode="decimal" class="form-control form-control-sm kps-num kps-kg js-kg-input" value="' + kgAttr(c.kg_per_crate) + '" placeholder="Manual"' + dis() + '></td></tr>';
            });
        });
        var body = '<div class="table-responsive"><table class="table align-middle mb-2 kps-table"><thead><tr>' +
            '<th>Stage &middot; crate</th><th>Kg per crate</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
            '<div class="kps-hint">Washing and Sorting kg fill in as crates &times; kg per crate. Leave blank to keep that kg field a manual entry.</div>';
        return card('Kg per crate', body, saveBtn('kpsSaveCrates'));
    }

    function roleAccessFallback() {
        return '<p class="mb-2">Turn \'Edit Batch Number\' on or off per role in Administration &rarr; Role permissions.</p>' +
            '<button type="button" class="btn btn-outline-secondary btn-sm" id="kpsGoRolePerms">Open Role permissions</button>';
    }

    function roleAccessHtml() {
        if (!state.roleAccessOk) return roleAccessFallback();
        var action = (state.actions || []).filter(function (a) { return a.key === EDIT_BATCH_ACTION; })[0];
        if (!action) return roleAccessFallback();
        var granted = {};
        (state.roleActions || []).forEach(function (ra) {
            if (ra.action_key === EDIT_BATCH_ACTION && ra.value === 'true') granted[String(ra.role_id)] = true;
        });
        var rows = (state.roles || []).map(function (r) {
            var name = r.role_name || r.name || '';
            var always = /^(super_user|admin)$/i.test(String(name));
            var rid = r.id != null ? r.id : r.role_id;
            var on = always || !!granted[String(rid)];
            return '<tr><td>' + esc(name) + '</td><td>' +
                '<input type="checkbox" class="form-check-input kps-role-chk" data-role-id="' + esc(rid) + '" data-action-id="' + esc(action.id) + '"' +
                (on ? ' checked' : '') + ((always || !canEdit()) ? ' disabled' : '') +
                ' aria-label="Edit batch number for ' + esc(name) + '">' +
                (always ? ' <span class="kps-hint ms-1">always</span>' : '') + '</td></tr>';
        }).join('');
        return '<div class="table-responsive"><table class="table align-middle mb-0 kps-table"><thead><tr>' +
            '<th>Role</th><th>Edit batch number</th></tr></thead><tbody>' + rows + '</tbody></table></div>';
    }

    function batchCard(cfg) {
        var v = (cfg.settings && cfg.settings.bag_numbering) === 'renumber' ? 'renumber' : 'stable';
        var body = '<div class="mb-3"><label class="form-label" for="kpsBagNumbering">Bag numbering when a bag is deleted</label>' +
            '<select class="form-select kps-select" id="kpsBagNumbering"' + dis() + '>' +
            '<option value="stable"' + (v === 'stable' ? ' selected' : '') + '>Keep numbers fixed (recommended)</option>' +
            '<option value="renumber"' + (v === 'renumber' ? ' selected' : '') + '>Renumber 1..N</option></select></div>' +
            '<h6 class="mt-3">Who may edit a batch number</h6><div id="kpsRoleAccess">' + roleAccessHtml() + '</div>';
        return card('Batch numbers & bags', body, saveBtn('kpsSaveBatch'));
    }

    // Where nut-in-shell bags are weighed (migration 20261103090000, setting bag_weighing).
    function bagWeighValue(cfg) {
        var v = (cfg && cfg.settings && cfg.settings.bag_weighing) || {};
        return { where: v.where === 'intake' ? 'intake' : 'silo', silo_unweighed: v.silo_unweighed === 'block' ? 'block' : 'allow' };
    }

    function bagWeighCard(cfg) {
        var v = bagWeighValue(cfg);
        var opt = function (name, value, title, text) {
            return '<label class="kps-choice' + (v[name === 'kpsBagWhere' ? 'where' : 'silo_unweighed'] === value ? ' is-on' : '') + '">' +
                '<input class="form-check-input" type="radio" name="' + name + '" value="' + value + '"' +
                (v[name === 'kpsBagWhere' ? 'where' : 'silo_unweighed'] === value ? ' checked' : '') + dis() + '>' +
                '<span><strong>' + esc(title) + '</strong>' + (text ? '<span class="d-block small text-muted">' + esc(text) + '</span>' : '') + '</span></label>';
        };
        var body = '<fieldset class="mb-3"><legend class="form-label fw-semibold fs-6">Where are bags weighed?</legend>' +
            opt('kpsBagWhere', 'intake', 'At New delivery', 'Every bag needs a weight before the delivery can be saved. The silo uses that weight. (How it worked before.)') +
            opt('kpsBagWhere', 'silo', 'At the silo (estimate at New delivery)', 'Enter the number of bags. Bags without a weight get the average: supplier’s weight ÷ number of bags, marked est. Bags that are weighed at New delivery keep their weight. Each estimated bag is weighed when it goes into a silo.') +
            '</fieldset><fieldset><legend class="form-label fw-semibold fs-6">An estimated bag that reaches the silo without being weighed</legend>' +
            opt('kpsBagSilo', 'allow', 'Can go in at its estimate, with a warning', '') +
            opt('kpsBagSilo', 'block', 'Must be weighed first', '') +
            '</fieldset><p class="small text-muted mb-0 mt-2">Changing this only affects deliveries booked in from now on. Bags already booked in keep their weights, weighed or estimated.</p>';
        return card('Bag weights', body, saveBtn('kpsSaveBagWeigh'));
    }

    function saveBagWeigh(btn) {
        var v = {
            where: $('#kpsModule input[name="kpsBagWhere"]:checked').val() === 'intake' ? 'intake' : 'silo',
            silo_unweighed: $('#kpsModule input[name="kpsBagSilo"]:checked').val() === 'block' ? 'block' : 'allow'
        };
        var old = bagWeighValue(state.cfg);
        var calls = (old.where === v.where && old.silo_unweighed === v.silo_unweighed) ? [] :
            [function () { return dataFunctions.setKernelPipelineSetting('bag_weighing', v); }];
        runAll(btn, calls, 'Bag weights saved.');
    }

    function shelfValues(cfg) {
        var st = (cfg && cfg.settings) || {};
        var months = parseInt(st.kernel_best_before_months, 10);
        var bands = st.best_before_bands || {};
        var g = parseInt(bands.green, 10), y = parseInt(bands.yellow, 10);
        return {
            months: isNaN(months) ? 24 : months,
            green: isNaN(g) ? 12 : g,
            yellow: isNaN(y) ? 6 : y
        };
    }

    function shelfCard(cfg) {
        var v = shelfValues(cfg);
        var body = '<div class="mb-4"><label class="form-label" for="kpsShelfMonths">Kernel best before (months after packing start)</label>' +
            '<input type="number" step="1" min="1" max="60" class="form-control kps-num" id="kpsShelfMonths" value="' + numAttr(v.months) + '"' + dis() + '>' +
            '<div class="kps-hint">Applies to new batches. Existing best-before dates are not changed.</div></div>' +
            '<h6>Time Left colours on Kernel Stock</h6>' +
            '<div class="d-flex flex-wrap align-items-center gap-2">' +
            '<span class="badge bg-success">Green</span><span>more than</span>' +
            '<input type="number" step="1" min="2" max="120" class="form-control form-control-sm kps-num" id="kpsBandGreen" value="' + numAttr(v.green) + '" aria-label="Green when more than this many months"' + dis() + '>' +
            '<span>months</span></div>' +
            '<div class="d-flex flex-wrap align-items-center gap-2 mt-2">' +
            '<span class="badge bg-warning text-dark">Yellow</span><span>from</span>' +
            '<input type="number" step="1" min="1" max="119" class="form-control form-control-sm kps-num" id="kpsBandYellow" value="' + numAttr(v.yellow) + '" aria-label="Yellow from this many months"' + dis() + '>' +
            '<span>months up to green</span></div>' +
            '<div class="d-flex flex-wrap align-items-center gap-2 mt-2"><span class="badge bg-danger">Red</span><span>under the yellow months, or expired</span></div>';
        return card('Shelf life', body, saveBtn('kpsSaveShelf', 'Save shelf life'));
    }

    // Whole kg, or null when no target has been entered (absent key, or saved blank).
    function dailyTargetValue(cfg) {
        var st = (cfg && cfg.settings) || {};
        var n = parseInt(st.daily_cracking_target_kg, 10);
        return isNaN(n) ? null : n;
    }

    function targetCard(cfg) {
        var v = dailyTargetValue(cfg);
        var body = '<label class="form-label" for="kpsDailyCrackTarget">Kernel cracked per working day (kg of nuts in shell)</label>' +
            '<input type="text" inputmode="decimal" class="form-control kps-num js-kg-input" id="kpsDailyCrackTarget" value="' + kgAttr(v) + '" placeholder="No target"' + dis() + '>' +
            '<div class="kps-hint">Used by the 17:30 WhatsApp production report to show today against target. Leave blank for no target.</div>';
        return card('Daily production target', body, saveBtn('kpsSaveTarget'));
    }

    // Positive release: how long a batch should be at the lab after its End sample (20261111090000).
    function labDaysValue(cfg) {
        var v = (cfg && cfg.settings && cfg.settings.lab_expected_days) || {};
        var d = parseInt(v.days, 10);
        return { days: isNaN(d) ? 10 : d, count: v.count === 'calendar' ? 'calendar' : 'working' };
    }

    function labDaysCard(cfg) {
        var v = labDaysValue(cfg);
        var opt = function (value, title, text) {
            return '<label class="kps-choice' + (v.count === value ? ' is-on' : '') + '">' +
                '<input class="form-check-input" type="radio" name="kpsLabCount" value="' + value + '"' + (v.count === value ? ' checked' : '') + dis() + '>' +
                '<span><strong>' + esc(title) + '</strong><span class="d-block small text-muted">' + esc(text) + '</span></span></label>';
        };
        var body = '<div class="mb-3"><label class="form-label" for="kpsLabDays">Expected days at the lab</label>' +
            '<input type="number" step="1" min="1" max="60" class="form-control kps-num" id="kpsLabDays" value="' + numAttr(v.days) + '"' + dis() + '>' +
            '<div class="kps-hint">How long a batch should take at the lab after its End sample is sent. Past this it shows as late on Production and Stock on Hand. Changing it applies to every batch still at the lab.</div></div>' +
            '<fieldset><legend class="form-label fw-semibold fs-6">Count the days as</legend>' +
            opt('working', 'Working days', 'Working days on the company Calendar: public holidays and shutdowns are taken out.') +
            opt('calendar', 'Calendar days', 'Every day, weekends included.') +
            '</fieldset>';
        return card('Positive release (lab)', body, saveBtn('kpsSaveLabDays'));
    }

    function saveLabDays(btn) {
        var days = numOrNull($('#kpsLabDays').val());
        if (days == null || !Number.isInteger(days) || days < 1 || days > 60) { toast('Expected days at the lab must be a whole number from 1 to 60.', 'error'); return; }
        var v = { days: days, count: $('#kpsModule input[name="kpsLabCount"]:checked').val() === 'calendar' ? 'calendar' : 'working' };
        var old = labDaysValue(state.cfg);
        var calls = (old.days === v.days && old.count === v.count) ? [] :
            [function () { return dataFunctions.setKernelPipelineSetting('lab_expected_days', v); }];
        runAll(btn, calls, 'Lab days saved.');
    }

    function listHtml(kind, items) {
        var rows = (items || []).map(function (it) {
            var active = it.is_active !== false;
            return '<div class="kps-list-item' + (active ? '' : ' kps-inactive') + '" data-id="' + esc(it.id) + '">' +
                '<span class="kps-list-name">' + esc(it.name) + (active ? '' : ' (inactive)') + '</span>' +
                (canEdit()
                    ? '<button type="button" class="btn btn-outline-secondary btn-sm kps-rename" data-kind="' + kind + '">Rename</button>' +
                      '<button type="button" class="btn btn-outline-secondary btn-sm kps-toggle" data-kind="' + kind + '">' + (active ? 'Deactivate' : 'Reactivate') + '</button>'
                    : '') + '</div>';
        }).join('');
        if (!rows) rows = '<div class="text-muted py-2">None yet.</div>';
        var add = canEdit()
            ? '<div class="input-group input-group-sm mt-3"><input type="text" class="form-control kps-add-name" maxlength="120" placeholder="Name" aria-label="New name">' +
              '<button type="button" class="btn btn-primary kps-add" data-kind="' + kind + '"><i class="fas fa-plus me-1"></i>Add</button></div>'
            : '';
        return rows + add;
    }

    function transportCard(cfg) {
        var body = '<div class="row g-4"><div class="col-md-6"><h6>Transport companies</h6>' +
            '<p class="kps-hint mb-2">Contacts, documents, routes and rates per load are on the <strong>Transporters</strong> page (Kernel menu).</p>' +
            '<div id="kpsTransporters">' +
            listHtml('transporter', cfg.transporters) + '</div></div>' +
            '<div class="col-md-6"><h6>Transport types</h6><div id="kpsTransportTypes">' +
            listHtml('type', cfg.transport_types) + '</div></div></div>';
        return card('Transport', body, '');
    }

    function siloCard(cfg) {
        var cap = {}, ideal = {};
        (cfg.silos || []).forEach(function (s) { cap[s.silo_number] = s.capacity_kg; ideal[s.silo_number] = s.ideal_kg; });
        var cells = '';
        for (var n = 1; n <= SILO_COUNT; n++) {
            cells += '<div class="col-6 col-md-3"><label class="form-label" for="kpsSilo' + n + '">Silo ' + n + ' (kg)</label>' +
                '<input type="text" inputmode="decimal" class="form-control form-control-sm kps-num kps-silo js-kg-input" id="kpsSilo' + n + '" data-silo="' + n + '" value="' + kgAttr(cap[n]) + '"' + dis() + '>' +
                '<label class="form-label small text-muted mt-1 mb-0" for="kpsSiloIdeal' + n + '">Ideal fill (kg)</label>' +
                '<input type="text" inputmode="decimal" class="form-control form-control-sm kps-num kps-silo-ideal js-kg-input" id="kpsSiloIdeal' + n + '" data-silo="' + n + '" placeholder="No ideal" value="' + (ideal[n] != null ? kgAttr(ideal[n]) : '') + '"' + dis() + '></div>';
        }
        return card('Silo capacity', '<p class="small text-muted mb-2">Ideal fill is the level a silo should reach before it is ready to crack. The Silos page shows <strong>Ready</strong> between the ideal and the capacity, and how many kg are still needed below it. Leave it blank for no ideal.</p>' +
            '<div class="row g-3 kps-silo-grid">' + cells + '</div>', saveBtn('kpsSaveSilos'));
    }

    // Nut-in-shell storage areas (Grower Intake fill bars). Blank = no capacity, no bar.
    function storageCard(cfg) {
        var cells = (cfg.storage_areas || []).map(function (a) {
            var id = 'kpsArea_' + String(a.code).replace(/[^a-z0-9_]/gi, '');
            return '<div class="col-6 col-md-3"><label class="form-label" for="' + id + '">' + esc(a.label) + ' (kg)</label>' +
                '<input type="text" inputmode="decimal" class="form-control form-control-sm kps-num kps-area js-kg-input" id="' + id + '" data-code="' + esc(a.code) + '"' +
                ' placeholder="No limit" value="' + (a.capacity_kg != null ? kgAttr(a.capacity_kg) : '') + '"' + dis() + '></div>';
        }).join('');
        if (!cells) return '';
        return card('Storage area capacity',
            '<p class="text-muted small mb-2">How much nut in shell each area holds. Receiving shows how full each one is. Leave blank for no limit.</p>' +
            '<div class="row g-3">' + cells + '</div>', saveBtn('kpsSaveAreas'));
    }

    function render() {
        var cfg = state.cfg;
        $('#kpsNotice').html('');
        $('#kpsPaneIntake').html(specCard(cfg) + crateCard(cfg) + batchCard(cfg) + bagWeighCard(cfg) + shelfCard(cfg));
        $('#kpsPanePlant').html(targetCard(cfg) + labDaysCard(cfg) + transportCard(cfg) + siloCard(cfg) + storageCard(cfg));
    }

    function renderTabs() {
        var $ul = $('#kpsTabs').empty();
        state.tabs.forEach(function (k) {
            var on = k === state.tab;
            $ul.append($('<li class="nav-item" role="presentation">').append(
                $('<button type="button" class="nav-link kps-tab" role="tab">')
                    .toggleClass('active', on)
                    .attr({ 'data-tab': k, 'aria-selected': on ? 'true' : 'false' })
                    .text(TAB_LABELS[k])));
        });
        Object.keys(PANES).forEach(function (k) { $(PANES[k]).toggleClass('d-none', k !== state.tab); });
    }

    function showTab(k) {
        if (state.tabs.indexOf(k) < 0) return;
        state.tab = k;
        renderTabs();
        if (k === 'prices' && !state.pricesInit) {
            state.pricesInit = true;
            if (typeof _kernelStylePrices !== 'undefined' && _kernelStylePrices.init) {
                _kernelStylePrices.init();
            } else {
                $('#ksp-body').html('<div class="alert alert-warning">Prices could not be loaded. Please refresh the page.</div>');
            }
        }
        if (k === 'alerts' && !state.alertsInit) {
            state.alertsInit = true;
            if (typeof _stockAlertRulesGrid !== 'undefined' && _stockAlertRulesGrid.init) {
                _stockAlertRulesGrid.init();
            } else {
                $('#stockAlertRulesTableBody').html('<tr><td colspan="7" class="text-center text-warning py-4">Stock alerts could not be loaded. Please refresh the page.</td></tr>');
            }
        }
    }

    // ------------------------------------------------------------------
    // Loading.
    // ------------------------------------------------------------------

    async function loadRoleAccess() {
        state.roleAccessOk = false;
        try {
            var out = await Promise.all([dataFunctions.getRoles(), dataFunctions.getActions(), dataFunctions.getRoleActions()]);
            state.roles = Array.isArray(out[0]) ? out[0] : [];
            state.actions = Array.isArray(out[1]) ? out[1] : [];
            state.roleActions = Array.isArray(out[2]) ? out[2] : [];
            state.roleAccessOk = state.roles.length > 0;
        } catch (e) {
            state.roleAccessOk = false;
        }
    }

    // Silo ideal fill (get_silo_ideals, 20261129130000) merged onto cfg.silos; absent on an older DB.
    async function attachIdeals(cfg) {
        if (!dataFunctions.getSiloIdeals) return;
        var r = await dataFunctions.getSiloIdeals();
        if (!r || r.success === false || !Array.isArray(r.silos)) return;
        var map = {};
        r.silos.forEach(function (x) { map[x.silo_number] = x.ideal_kg; });
        (cfg.silos || []).forEach(function (s) { s.ideal_kg = map[s.silo_number] != null ? Number(map[s.silo_number]) : null; });
    }

    async function load() {
        var res;
        try { res = await dataFunctions.getKernelPipelineConfig(); } catch (e) { res = { success: false, error: e && e.message }; }
        if (!res || res.success === false) {
            $('#kpsPaneIntake, #kpsPanePlant').html('<div class="alert alert-warning">Kernel Pipeline Settings are not set up on this database yet.</div>');
            return;
        }
        state.cfg = res;
        await attachIdeals(state.cfg);
        await loadRoleAccess();
        render();
    }

    async function reloadConfig() {
        var res = await dataFunctions.getKernelPipelineConfig();
        if (res && res.success !== false) { state.cfg = res; await attachIdeals(state.cfg); render(); }
    }

    // ------------------------------------------------------------------
    // Saving. Each runs its calls in turn and reports the first failure.
    // ------------------------------------------------------------------

    async function runAll(btn, calls, okMsg) {
        if (!calls.length) { toast('Nothing to save.', 'info'); return; }
        $(btn).prop('disabled', true);
        try {
            for (var i = 0; i < calls.length; i++) {
                var res = await calls[i]();
                if (!res || res.success === false) {
                    toast(errText(res, 'Could not save.'), 'error');
                    return;
                }
            }
            toast(okMsg, 'success');
            await reloadConfig();
        } catch (e) {
            toast((e && e.message) || 'Could not save.', 'error');
        } finally {
            $(btn).prop('disabled', false);
        }
    }

    function saveSpec(btn) {
        var calls = [], bad = false;
        $('#kpsModule tr[data-test]').each(function () {
            var $r = $(this), key = $r.attr('data-test');
            var g = numOrNull($r.find('.kps-green').val()), y = numOrNull($r.find('.kps-yellow').val());
            var dir = $r.find('.kps-dir').val() === 'min' ? 'min' : 'max';
            if ((g != null && (isNaN(g) || g < 0)) || (y != null && (isNaN(y) || y < 0))) { bad = true; return false; }
            var old = (state.cfg.spec_thresholds || []).filter(function (t) { return t.test_key === key; })[0] || {};
            if (old.direction === dir && same(old.green_limit, g) && same(old.yellow_limit, y)) return;
            calls.push(function () { return dataFunctions.upsertSampleSpecThreshold(key, dir, g, y); });
        });
        if (bad) { toast('Limits must be numbers of 0 or more.', 'error'); return; }
        runAll(btn, calls, 'Sample spec limits saved.');
    }

    function saveCrates(btn) {
        var calls = [], bad = false;
        $('#kpsModule tr[data-crate]').each(function () {
            var $r = $(this), stage = $r.attr('data-stage'), type = $r.attr('data-crate');
            var kg = kgOrNull($r.find('.kps-kg').val());
            if (kg != null && (isNaN(kg) || kg <= 0)) { bad = true; return false; }
            var old = (state.cfg.crate_weights || []).filter(function (c) { return c.stage === stage && c.crate_type === type; })[0] || {};
            if (same(old.kg_per_crate, kg)) return;
            calls.push(function () { return dataFunctions.upsertCrateWeight(stage, type, kg); });
        });
        if (bad) { toast('Kg per crate must be more than 0, or blank for manual entry.', 'error'); return; }
        runAll(btn, calls, 'Kg per crate saved.');
    }

    function saveBatch(btn) {
        var v = $('#kpsBagNumbering').val() === 'renumber' ? 'renumber' : 'stable';
        runAll(btn, [function () { return dataFunctions.setKernelPipelineSetting('bag_numbering', v); }], 'Batch number settings saved.');
    }

    function saveShelf(btn) {
        var old = shelfValues(state.cfg);
        var months = numOrNull($('#kpsShelfMonths').val());
        var g = numOrNull($('#kpsBandGreen').val()), y = numOrNull($('#kpsBandYellow').val());
        if (months == null || !Number.isInteger(months) || months < 1 || months > 60) { toast('Best before months must be a whole number from 1 to 60.', 'error'); return; }
        if (g == null || y == null || !Number.isInteger(g) || !Number.isInteger(y) || y < 1 || g <= y || g > 120) {
            toast('Time Left colours: use whole months, yellow at least 1, green more than yellow, green at most 120.', 'error');
            return;
        }
        var calls = [];
        if (months !== old.months) calls.push(function () { return dataFunctions.setKernelPipelineSetting('kernel_best_before_months', months); });
        if (g !== old.green || y !== old.yellow) calls.push(function () { return dataFunctions.setKernelPipelineSetting('best_before_bands', { green: g, yellow: y }); });
        if (calls.length && typeof _common !== 'undefined' && _common.loadKernelPipelineConfig) {
            // Refresh the shared cache so the grid, job card and stages pick up the new values without a reload.
            calls.push(function () { return _common.loadKernelPipelineConfig(true).then(function () { return { success: true }; }); });
        }
        runAll(btn, calls, 'Shelf life settings saved.');
    }

    function saveTarget(btn) {
        var v = kgOrNull($('#kpsDailyCrackTarget').val());
        if (v != null && (!Number.isInteger(v) || v < 1 || v > 100000)) {
            toast('Daily cracking target must be a whole number of kg from 1 to 100 000, or blank for no target.', 'error');
            return;
        }
        var calls = same(v, dailyTargetValue(state.cfg)) ? [] :
            [function () { return dataFunctions.setKernelPipelineSetting('daily_cracking_target_kg', v); }];
        runAll(btn, calls, v == null ? 'Daily target cleared.' : 'Daily target saved.');
    }

    function saveSilos(btn) {
        var calls = [], bad = false;
        $('#kpsModule .kps-silo').each(function () {
            var n = Number($(this).attr('data-silo')), kg = kgOrNull($(this).val());
            var old = (state.cfg.silos || []).filter(function (s) { return Number(s.silo_number) === n; })[0] || {};
            if (kg == null) return;
            if (isNaN(kg) || kg <= 0) { bad = true; return false; }
            if (same(old.capacity_kg, kg)) return;
            calls.push(function () { return dataFunctions.upsertSiloCapacity(n, kg); });
        });
        if (bad) { toast('Silo capacity must be more than 0.', 'error'); return; }
        // Ideal fill (MacView round 4). Blank clears it.
        $('#kpsModule .kps-silo-ideal').each(function () {
            var n = Number($(this).attr('data-silo')), raw = String($(this).val() || '').trim();
            var v = raw === '' ? null : kgOrNull(raw);
            var old = (state.cfg.silos || []).filter(function (s) { return Number(s.silo_number) === n; })[0] || {};
            if (v != null && (isNaN(v) || v <= 0)) { bad = true; return false; }
            if (same(old.ideal_kg == null ? null : old.ideal_kg, v)) return;
            if (old.silo_number == null) return;   // the silo row is created by saving its capacity first
            calls.push(function () { return dataFunctions.setSiloIdeal(n, v); });
        });
        if (bad) { toast('Ideal fill must be more than 0, or blank.', 'error'); return; }
        runAll(btn, calls, 'Silo capacity saved.');
    }

    function saveAreas(btn) {
        var calls = [], bad = false;
        $('#kpsModule .kps-area').each(function () {
            var code = $(this).attr('data-code'), kg = kgOrNull($(this).val());
            var old = (state.cfg.storage_areas || []).filter(function (a) { return a.code === code; })[0] || {};
            if (kg != null && (isNaN(kg) || kg <= 0)) { bad = true; return false; }
            if (same(old.capacity_kg, kg)) return;
            calls.push(function () { return dataFunctions.setNisStorageAreaCapacity(code, kg); });
        });
        if (bad) { toast('Storage area capacity must be more than 0, or blank.', 'error'); return; }
        runAll(btn, calls, 'Storage area capacity saved.');
    }

    async function transportSave(kind, name, id, isActive, okMsg) {
        var fn = kind === 'transporter' ? 'upsertTransporter' : 'upsertTransportType';
        try {
            var res = await dataFunctions[fn](name, id, isActive);
            if (!res || res.success === false) { toast(errText(res, 'Could not save.'), 'error'); return; }
            toast(okMsg, 'success');
            await reloadConfig();
        } catch (e) {
            toast((e && e.message) || 'Could not save.', 'error');
        }
    }

    function findItem(kind, id) {
        var list = (kind === 'transporter' ? state.cfg.transporters : state.cfg.transport_types) || [];
        return list.filter(function (x) { return String(x.id) === String(id); })[0];
    }

    async function toggleRole(chk) {
        var $c = $(chk), on = $c.prop('checked'), roleId = $c.attr('data-role-id'), actionId = $c.attr('data-action-id');
        $c.prop('disabled', true);
        try {
            if (on) await dataFunctions.createRoleAction({ role_id: roleId, action_id: actionId, value: 'true' });
            else await dataFunctions.deleteRoleActionForRole(roleId, actionId);
            toast('Role access updated.', 'success');
        } catch (e) {
            $c.prop('checked', !on);
            toast((e && e.message) || 'Could not update role access.', 'error');
        } finally {
            $c.prop('disabled', false);
        }
    }

    // ------------------------------------------------------------------
    // Events.
    // ------------------------------------------------------------------

    function bind() {
        var $d = $(document);
        $d.on('click' + NS, '#kpsModule .kps-tab', function () { showTab($(this).attr('data-tab')); });
        $d.on('click' + NS, '#kpsSaveSpec', function () { saveSpec(this); });
        $d.on('click' + NS, '#kpsSaveCrates', function () { saveCrates(this); });
        $d.on('click' + NS, '#kpsSaveBatch', function () { saveBatch(this); });
        $d.on('click' + NS, '#kpsSaveShelf', function () { saveShelf(this); });
        $d.on('click' + NS, '#kpsSaveBagWeigh', function () { saveBagWeigh(this); });
        $d.on('change' + NS, '#kpsModule .kps-choice input', function () {
            $('#kpsModule input[name="' + this.name + '"]').each(function () { $(this).closest('.kps-choice').toggleClass('is-on', this.checked); });
        });
        $d.on('click' + NS, '#kpsSaveTarget', function () { saveTarget(this); });
        $d.on('click' + NS, '#kpsSaveLabDays', function () { saveLabDays(this); });
        $d.on('click' + NS, '#kpsSaveSilos', function () { saveSilos(this); });
        $d.on('click' + NS, '#kpsSaveAreas', function () { saveAreas(this); });
        $d.on('click' + NS, '#kpsGoRolePerms', function () {
            if (typeof _appRouter !== 'undefined' && _appRouter.routeTo) _appRouter.routeTo('role-permissions-grid');
        });
        $d.on('change' + NS, '#kpsModule .kps-role-chk', function () { toggleRole(this); });
        $d.on('click' + NS, '#kpsModule .kps-add', function () {
            var kind = $(this).attr('data-kind');
            var name = $.trim($(this).closest('.input-group').find('.kps-add-name').val());
            if (!name) { toast('Enter a name first.', 'error'); return; }
            transportSave(kind, name, null, true, 'Added.');
        });
        $d.on('keydown' + NS, '#kpsModule .kps-add-name', function (e) {
            if (e.key === 'Enter') { e.preventDefault(); $(this).closest('.input-group').find('.kps-add').trigger('click'); }
        });
        $d.on('click' + NS, '#kpsModule .kps-rename', async function () {
            var kind = $(this).attr('data-kind'), id = $(this).closest('.kps-list-item').attr('data-id');
            var it = findItem(kind, id);
            if (!it || typeof Swal === 'undefined') return;
            var r = await Swal.fire({ title: 'Rename', input: 'text', inputValue: it.name, showCancelButton: true, confirmButtonText: 'Save' });
            var name = r && r.isConfirmed ? $.trim(r.value || '') : '';
            if (!name || name === it.name) return;
            transportSave(kind, name, it.id, it.is_active !== false, 'Renamed.');
        });
        $d.on('click' + NS, '#kpsModule .kps-toggle', function () {
            var kind = $(this).attr('data-kind'), id = $(this).closest('.kps-list-item').attr('data-id');
            var it = findItem(kind, id);
            if (!it) return;
            var nowActive = it.is_active !== false;
            transportSave(kind, it.name, it.id, !nowActive, nowActive ? 'Deactivated.' : 'Reactivated.');
        });
    }

    return {
        init: function () {
            _kernelPipelineSettingsGrid.destroy();
            bind();
            state.pricesInit = false;
            state.alertsInit = false;
            state.tabs = visibleTabs();
            if (!state.tabs.length) {
                $('#kpsTabs').empty();
                $('#kpsNone').removeClass('d-none');
                $('.kps-pane').addClass('d-none');
                return;
            }
            // Handoff { tab }: open that tab when this person can see it; otherwise the first visible one.
            var h = (typeof _appRouter !== 'undefined' && _appRouter.takeHandoff) ? _appRouter.takeHandoff('kernel-pipeline-settings') : null;
            var want = h && h.tab;
            state.tab = state.tabs.indexOf(want) >= 0 ? want : state.tabs[0];
            showTab(state.tab);
            if (canSettings()) load();
        },
        destroy: function () {
            $(document).off(NS);
        }
    };
}());

window._kernelPipelineSettingsGrid = _kernelPipelineSettingsGrid;
