/**
 * Modal: Batch History – Grower Intake + Kernel Production timeline + Dispatch.
 * Data source: getKernelProductionHistory (1 call) → intake_data, stage arrays, job_card_data, qa_data, dispatch_orders.
 */
function formatStageDate(isoStr) {
    if (!isoStr || typeof isoStr !== 'string') return '';
    var s = String(isoStr).split('T')[0];
    var parts = s.split('-');
    if (parts.length !== 3) return isoStr;
    return parts[2] + '/' + parts[1] + '/' + parts[0];
}

/** Display string for empty / blank values in batch history (user-facing spelling). */
var BATCH_HISTORY_NIL = 'nill';

function historyEscapeHtml(s) {
    if (s == null || s === '') return '';
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function historyFmt(v, nilStr) {
    nilStr = nilStr == null ? BATCH_HISTORY_NIL : nilStr;
    if (v == null) return nilStr;
    if (typeof v === 'string' && v.trim() === '') return nilStr;
    return historyEscapeHtml(String(v));
}

/** kg display: comma thousands via _common.formatKg when numeric, else escaped text. */
function historyFmtKg(v, nilStr) {
    nilStr = nilStr == null ? BATCH_HISTORY_NIL : nilStr;
    if (v == null || (typeof v === 'string' && v.trim() === '')) return nilStr;
    var n = parseFloat(v);
    if (isNaN(n) || typeof _common === 'undefined' || !_common.formatKg) return historyEscapeHtml(String(v));
    return historyEscapeHtml(_common.formatKg(n));
}

/** Link to an uploaded file; only http(s) links are made clickable, always opening in a new tab. */
function historyFileLinkHtml(f) {
    if (!f || typeof f !== 'object') return '';
    var name = f.name != null && String(f.name).trim() !== '' ? String(f.name) : 'Document';
    var link = f.file_link != null ? String(f.file_link) : '';
    if (/^https?:\/\//i.test(link)) {
        return '<a href="' + historyEscapeHtml(link) + '" target="_blank" rel="noopener noreferrer">' + historyEscapeHtml(name) + '</a>';
    }
    return historyEscapeHtml(name);
}

function historyFileLinksHtml(files) {
    if (!Array.isArray(files) || !files.length) return '';
    // Preview tiles (photo / PDF page 1 / icon) - Mike 16 Nov 2026. Block-level: callers wrap it in a <div>.
    if (typeof FilePreview !== 'undefined') {
        return FilePreview.html(files.filter(function (f) { return f && typeof f === 'object'; }), { size: 'sm' });
    }
    return files.map(historyFileLinkHtml).filter(Boolean).join(', ');
}

function historyFmtProductionDate(raw, nilStr) {
    nilStr = nilStr == null ? BATCH_HISTORY_NIL : nilStr;
    if (raw == null || raw === '') return nilStr;
    var s = String(raw).split('T')[0];
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return formatStageDate(s);
    return historyEscapeHtml(String(raw));
}

function mergeBatchHistoryStageObjects(entries) {
    var o = {};
    (entries || []).forEach(function (e) {
        if (!e || typeof e !== 'object') return;
        for (var k in e) {
            if (Object.prototype.hasOwnProperty.call(e, k)) o[k] = e[k];
        }
    });
    return o;
}

/**
 * Same rules as kernel_production_grid hasMeaningfulStageData: ignore date-only rows / placeholders.
 */
function batchHistoryStageEntryHasMeaningful(data) {
    if (!data || typeof data !== 'object') return false;
    for (var key in data) {
        if (!Object.prototype.hasOwnProperty.call(data, key) || key === 'date') continue;
        var val = data[key];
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
}

function batchHistoryStageArrayHasMeaningful(entries) {
    var arr = entries || [];
    for (var i = 0; i < arr.length; i++) {
        if (batchHistoryStageEntryHasMeaningful(arr[i])) return true;
    }
    return false;
}

function batchHistoryDayGroupHasAnyMeaningfulStage(g) {
    if (!g) return false;
    return batchHistoryStageArrayHasMeaningful(g.cracking) ||
        batchHistoryStageArrayHasMeaningful(g.washing) ||
        batchHistoryStageArrayHasMeaningful(g.sorting) ||
        batchHistoryStageArrayHasMeaningful(g.packing);
}

/**
 * Canonical production stage fields (keys match getProductionStagesSectionData / JSON saved by Production modal).
 */
var BATCH_HISTORY_CRACKING_SCHEMA = [
    { key: 'date', label: 'Date', type: 'date' },
    { key: 'start1', label: 'Start time' },
    { key: 'end1', label: 'End time' },
    { key: 'timespent1', label: 'Time spent' },
    { key: 'startqty1', label: 'Start qty', unit: 'kg' },
    { key: 'endqty1', label: 'End qty (before Oct 2026: kg cracked)', unit: 'kg' },
    { key: 'endqty_left', label: 'End quantity, left in silo', unit: 'kg' },
    { key: 'silo_number', label: 'Silo' },
    { key: 'volume_cracked', label: 'Volume cracked (kg)', unit: 'kg' },
    { key: 'vol_cracked_per_hour', label: 'Volume cracked / hour', unit: 'kg/h' },
    { key: 'vol_cracked_per_min', label: 'Volume cracked / minute', unit: 'kg/min' },
    { key: 'silo1', label: 'Silo qty (legacy)', unit: 'kg' },
    { key: 'totaltime', label: 'Total time' },
    { key: 'totalqty', label: 'Total qty', unit: 'kg' },
    { key: 'wholes_07', label: 'Wholes 07h00', unit: 'kg' },
    { key: 'uncracks_07', label: 'Uncracks 07h00', unit: 'kg' },
    { key: 'total_07', label: 'Total 07h00', unit: 'kg' },
    { key: 'wholes_10', label: 'Wholes 10h00', unit: 'kg' },
    { key: 'uncracks_10', label: 'Uncracks 10h00', unit: 'kg' },
    { key: 'total_10', label: 'Total 10h00', unit: 'kg' },
    { key: 'wholes_13', label: 'Wholes 13h00', unit: 'kg' },
    { key: 'uncracks_13', label: 'Uncracks 13h00', unit: 'kg' },
    { key: 'total_13', label: 'Total 13h00', unit: 'kg' },
    { key: 'avg_wholes', label: 'Average wholes', unit: 'kg' },
    { key: 'avg_uncracks', label: 'Average uncracks', unit: 'kg' },
    { key: 'avg_total', label: 'Average total', unit: 'kg' },
    { key: 'shell_total', label: 'Total shell waste', unit: 'kg' }
];

/**
 * Cracking schema for one merged day object: the fixed rows, plus any minute-test % keys present (pct_wholes_NN / pct_uncracks_NN)
 * and every shell_bagN / shell_batchN / shell_qtyN present (sorted by N; #1 and #2 always shown), inserted before the shell total.
 */
function buildBatchHistoryCrackingSchema(obj) {
    obj = obj || {};
    var keys = Object.keys(obj);
    var pct = [];
    var shellNums = { 1: true, 2: true };
    keys.forEach(function (k) {
        var m = /^pct_(wholes|uncracks)_(\d+)$/.exec(k);
        if (m) pct.push({ key: k, label: (m[1] === 'wholes' ? '% Wholes ' : '% Uncracks ') + m[2] + 'h00', unit: '%', hh: parseInt(m[2], 10), w: m[1] === 'wholes' ? 0 : 1 });
        var s = /^shell_(?:bag|batch|qty)(\d+)$/.exec(k);
        if (s) shellNums[parseInt(s[1], 10)] = true;
    });
    pct.sort(function (a, b) { return a.hh - b.hh || a.w - b.w; });
    var shell = [];
    Object.keys(shellNums).map(Number).sort(function (a, b) { return a - b; }).forEach(function (n) {
        shell.push({ key: 'shell_bag' + n, label: 'Shell bag #' + n });
        shell.push({ key: 'shell_batch' + n, label: 'Shell batch #' + n });
        shell.push({ key: 'shell_qty' + n, label: 'Shell qty #' + n, unit: 'kg' });
    });
    var out = [];
    BATCH_HISTORY_CRACKING_SCHEMA.forEach(function (spec) {
        if (spec.key === 'shell_total') {
            pct.forEach(function (p) { out.push(p); });
            shell.forEach(function (sp) { out.push(sp); });
        }
        out.push(spec);
    });
    return out;
}

var BATCH_HISTORY_WASHING_SCHEMA = [
    { key: 'date', label: 'Date', type: 'date' },
    { key: 'crates_in', label: 'Crates in' },
    { key: 'qty_in', label: 'Quantity in', unit: 'kg' },
    { key: 'floater_crates', label: 'Floater crates out' },
    { key: 'floater_qty', label: 'Floater qty out', unit: 'kg' },
    { key: 'sinker_crates', label: 'Sinker crates out' },
    { key: 'sinker_qty', label: 'Sinker qty out', unit: 'kg' },
    { key: 'total_crates', label: 'Total crates out' },
    { key: 'total_qty', label: 'Total qty out', unit: 'kg' },
    { key: 'crate_diff', label: 'Crate difference' },
    { key: 'qty_diff', label: 'Quantity difference', unit: 'kg' },
    { key: 'test1_time', label: 'Peracetic test 1 time' },
    { key: 'test1_pass', label: 'Peracetic test 1 pass', type: 'bool' },
    { key: 'test2_time', label: 'Peracetic test 2 time' },
    { key: 'test2_pass', label: 'Peracetic test 2 pass', type: 'bool' },
    { key: 'test3_time', label: 'Peracetic test 3 time' },
    { key: 'test3_pass', label: 'Peracetic test 3 pass', type: 'bool' },
    { key: 'waste_shellfines', label: 'Shell fines waste', unit: 'kg' },
    { key: 'waste_compost', label: 'Compost waste', unit: 'kg' },
    { key: 'waste_total', label: 'Waste total', unit: 'kg' }
];

var BATCH_HISTORY_SORTING_SCHEMA = [
    { key: 'date', label: 'Date', type: 'date' },
    { key: 'floater_crates_in', label: 'Floater crates in' },
    { key: 'floater_qty_in', label: 'Floater qty in', unit: 'kg' },
    { key: 'style0_crates', label: 'Style 0 crates out' },
    { key: 'style0_qty', label: 'Style 0 qty out', unit: 'kg' },
    { key: 'style1_crates', label: 'Style 1 crates out' },
    { key: 'style1_qty', label: 'Style 1 qty out', unit: 'kg' },
    { key: 'style1s_crates', label: 'Style 1S crates out' },
    { key: 'style1s_qty', label: 'Style 1S qty out', unit: 'kg' },
    { key: 'style4l_crates', label: 'Style 4L crates out' },
    { key: 'style4l_qty', label: 'Style 4L qty out', unit: 'kg' },
    { key: 'style5_crates', label: 'Style 5 crates out' },
    { key: 'style5_qty', label: 'Style 5 qty out', unit: 'kg' },
    { key: 'style6_crates', label: 'Style 6 crates out' },
    { key: 'style6_qty', label: 'Style 6 qty out', unit: 'kg' },
    { key: 'style78_crates', label: 'Style 7/8 crates out' },
    { key: 'style78_qty', label: 'Style 7/8 qty out', unit: 'kg' },
    { key: 'sound_crates', label: 'Sound kernel total crates' },
    { key: 'sound_qty', label: 'Sound kernel total qty', unit: 'kg' },
    { key: 'sinker_crates_in', label: 'Sinker crates in' },
    { key: 'sinker_qty_in', label: 'Sinker qty in', unit: 'kg' },
    { key: 'butterlow_crates', label: 'Butter low oil crates out' },
    { key: 'butterlow_qty', label: 'Butter low oil qty out', unit: 'kg' },
    { key: 'butter_crates', label: 'Butter kernel total crates' },
    { key: 'butter_qty', label: 'Butter kernel total qty', unit: 'kg' },
    { key: 'oil_qty', label: 'Oil qty out', unit: 'kg' },
    { key: 'compost_qty', label: 'Compost qty out', unit: 'kg' }
];

var BATCH_HISTORY_PACKING_SCHEMA = [
    { key: 'date', label: 'Date', type: 'date' },
    { key: 'sk_sp_cartons', label: 'SP cartons' },
    { key: 'sk_sp_qty', label: 'SP quantity', unit: 'kg' },
    { key: 'sk_0_cartons', label: 'Style 0 cartons' },
    { key: 'sk_0_qty', label: 'Style 0 quantity', unit: 'kg' },
    { key: 'sk_1_cartons', label: 'Style 1 cartons' },
    { key: 'sk_1_qty', label: 'Style 1 quantity', unit: 'kg' },
    { key: 'sk_1s_cartons', label: 'Style 1S cartons' },
    { key: 'sk_1s_qty', label: 'Style 1S quantity', unit: 'kg' },
    { key: 'sk_4l_cartons', label: 'Style 4L cartons' },
    { key: 'sk_4l_qty', label: 'Style 4L quantity', unit: 'kg' },
    { key: 'sk_5_cartons', label: 'Style 5 cartons' },
    { key: 'sk_5_qty', label: 'Style 5 quantity', unit: 'kg' },
    { key: 'sk_6_cartons', label: 'Style 6 cartons' },
    { key: 'sk_6_qty', label: 'Style 6 quantity', unit: 'kg' },
    { key: 'sk_total_cartons', label: 'Sound kernel total cartons' },
    { key: 'sk_total_qty', label: 'Sound kernel total qty', unit: 'kg' },
    { key: 'bt_78_cartons', label: 'Butter 7/8 cartons' },
    { key: 'bt_78_qty', label: 'Butter 7/8 quantity', unit: 'kg' },
    { key: 'bt_high_cartons', label: 'Butter high oil cartons' },
    { key: 'bt_high_qty', label: 'Butter high oil quantity', unit: 'kg' },
    { key: 'bt_low_cartons', label: 'Butter low oil cartons' },
    { key: 'bt_low_qty', label: 'Butter low oil quantity', unit: 'kg' },
    { key: 'bt_total_cartons', label: 'Butter kernel total cartons' },
    { key: 'bt_total_qty', label: 'Butter kernel total qty', unit: 'kg' },
    { key: 'totals_cartons', label: 'Grand total cartons' },
    { key: 'totals_qty', label: 'Grand total qty', unit: 'kg' },
    { key: 'signature', label: 'Packed by (signature)', type: 'signature' }
];

function renderBatchHistoryProductionSchemaTable(schema, obj, nilStr) {
    nilStr = nilStr == null ? BATCH_HISTORY_NIL : nilStr;
    if (!schema || !schema.length) return '';
    obj = obj || {};
    var rows = schema.map(function (spec) {
        var raw = obj[spec.key];
        var cell;
        if (spec.type === 'bool') {
            if (raw === true || raw === 'true' || raw === 1 || raw === '1') cell = 'Yes';
            else if (raw === false || raw === 'false' || raw === 0 || raw === '0') cell = 'No';
            else cell = nilStr;
        } else if (spec.type === 'signature') {
            if (raw && typeof raw === 'string' && raw.indexOf('data:image') === 0) cell = 'On file';
            else if (raw != null && String(raw).trim() !== '') cell = historyEscapeHtml(String(raw).length > 120 ? String(raw).substring(0, 120) + '…' : String(raw));
            else cell = nilStr;
        } else if (spec.type === 'date') {
            cell = historyFmtProductionDate(raw, nilStr);
        } else if (raw != null && raw !== '' && spec.unit) {
            cell = (/^kg/.test(spec.unit) && !isNaN(parseFloat(raw)) ? historyFmtKg(raw, nilStr) : historyEscapeHtml(String(raw))) + ' ' + spec.unit;
        } else {
            cell = raw != null && raw !== '' ? historyEscapeHtml(String(raw)) : nilStr;
        }
        return '<tr><th class="text-nowrap bg-light" style="width:38%">' + historyEscapeHtml(spec.label) + '</th><td>' + cell + '</td></tr>';
    }).join('');
    return '<table class="table align-middle table-bordered mb-3"><tbody>' + rows + '</tbody></table>';
}

function buildProductionDayHistoryBody(dayGroup, nilStr) {
    nilStr = nilStr == null ? BATCH_HISTORY_NIL : nilStr;
    var h = '<div class="small">';
    if (batchHistoryStageArrayHasMeaningful(dayGroup.cracking)) {
        h += '<h6 class="small fw-semibold mb-1">Cracking</h6>';
        h += renderBatchHistoryProductionSchemaTable(buildBatchHistoryCrackingSchema(mergeBatchHistoryStageObjects(dayGroup.cracking)), mergeBatchHistoryStageObjects(dayGroup.cracking), nilStr);
    }
    if (batchHistoryStageArrayHasMeaningful(dayGroup.washing)) {
        h += '<h6 class="small fw-semibold mb-1">Washing</h6>';
        h += renderBatchHistoryProductionSchemaTable(BATCH_HISTORY_WASHING_SCHEMA, mergeBatchHistoryStageObjects(dayGroup.washing), nilStr);
    }
    if (batchHistoryStageArrayHasMeaningful(dayGroup.sorting)) {
        h += '<h6 class="small fw-semibold mb-1">Sorting</h6>';
        h += renderBatchHistoryProductionSchemaTable(BATCH_HISTORY_SORTING_SCHEMA, mergeBatchHistoryStageObjects(dayGroup.sorting), nilStr);
    }
    if (batchHistoryStageArrayHasMeaningful(dayGroup.packing)) {
        h += '<h6 class="small fw-semibold mb-1">Packing</h6>';
        h += renderBatchHistoryProductionSchemaTable(BATCH_HISTORY_PACKING_SCHEMA, mergeBatchHistoryStageObjects(dayGroup.packing), nilStr);
    }
    h += '</div>';
    return h;
}

function getStageSummarySnippets(cracking_data, washing_data, sorting_data, packing_data) {
    var c = cracking_data || {};
    var w = washing_data || {};
    var s = sorting_data || {};
    var p = packing_data || {};
    var n = function (v) { var x = parseFloat(v); return isNaN(x) ? null : x; };
    var parts = [];
    var crackTime = (c.timespent1 || c.totaltime || '').toString().trim();
    var crackQty = n(c.totalqty);
    if (crackTime || crackQty != null) {
        parts.push('Cracking: ' + (crackTime ? crackTime + (crackQty != null ? ', ' : '') : '') + (crackQty != null ? crackQty + ' kg' : ''));
    }
    var washIn = n(w.qty_in);
    var washOut = n(w.total_qty);
    if (washIn != null || washOut != null) {
        parts.push('Washing: ' + (washIn != null ? washIn + ' kg in' : '') + (washIn != null && washOut != null ? ' → ' : '') + (washOut != null ? washOut + ' kg out' : ''));
    }
    var sortSound = n(s.sound_qty);
    var sortButter = n(s.butter_qty);
    if (sortSound != null || sortButter != null) {
        var sp = [];
        if (sortSound != null) sp.push('Sound ' + sortSound + ' kg');
        if (sortButter != null) sp.push('Butter ' + sortButter + ' kg');
        parts.push('Sorting: ' + sp.join(', '));
    }
    var packSk = n(p.sk_total_qty);
    var packBt = n(p.bt_total_qty);
    var packTot = n(p.totals_qty);
    if (packSk != null || packBt != null || packTot != null) {
        var pp = [];
        if (packSk != null) pp.push('SK ' + packSk + ' kg');
        if (packBt != null) pp.push('Butter ' + packBt + ' kg');
        if (packTot != null && (packSk == null && packBt == null)) pp.push(packTot + ' kg');
        if (packTot != null && (packSk != null || packBt != null)) pp.push('Total ' + packTot + ' kg');
        parts.push('Packing: ' + pp.join(', '));
    }
    return parts;
}

function getProductionDayDate(stages) {
    if (!stages) return null;
    var c = stages.cracking_data || {};
    var w = stages.washing_data || {};
    var s = stages.sorting_data || {};
    var p = stages.packing_data || {};
    var raw = c.date || w.date || s.date || p.date;
    if (raw && typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}/.test(raw)) return raw;
    return null;
}

function getProductionDayDateLatest(stages) {
    if (!stages) return null;
    var c = stages.cracking_data || {};
    var w = stages.washing_data || {};
    var s = stages.sorting_data || {};
    var p = stages.packing_data || {};
    var dates = [c.date, w.date, s.date, p.date].filter(function (raw) {
        return raw && typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}/.test(raw);
    });
    if (dates.length === 0) return null;
    dates.sort();
    return dates[dates.length - 1];
}

var BATCH_HISTORY_KG_PER_CARTON = 11.34;

function normalizeBatchNumberForMatch(s) {
    if (s == null || s === '') return '';
    return String(s).toLowerCase().replace(/[.\s\-_/]+/g, '');
}

function dispatchLineMatchesBatch(line, kernelId, batchNumber, batchesPk) {
    if (!line || typeof line !== 'object') return false;
    var kid = line.kernel_id != null ? line.kernel_id : line.KernelId;
    if (kid != null && kid !== '') {
        var kidStr = String(kid);
        if (kernelId != null && kidStr === String(kernelId)) return true;
        if (batchesPk != null && kidStr === String(batchesPk)) return true;
    }
    var bn = line.batch_number != null ? line.batch_number
        : (line.BatchNumber != null ? line.BatchNumber
            : (line.batch_id != null ? line.batch_id : line.BatchId));
    if (batchNumber != null && bn != null && bn !== '') {
        return normalizeBatchNumberForMatch(bn) === normalizeBatchNumberForMatch(batchNumber);
    }
    return false;
}

/** When RPC dispatch_orders is empty, load matching orders via Kernel Dispatch list + order detail. */
function loadDispatchOrdersFallback(detail) {
    if (!detail || typeof detail !== 'object') return Promise.resolve(detail);
    if (parseDispatchOrdersFromDetail(detail).length > 0) return Promise.resolve(detail);
    var batchNumber = detail.batch_number || detail.BatchNumber;
    if (!batchNumber || typeof dataFunctions === 'undefined' ||
        !dataFunctions.getKernelDispatchOrders || !dataFunctions.getKernelDispatchOrder) {
        return Promise.resolve(detail);
    }
    var kernelId = detail.id != null ? detail.id : detail.Id;
    var batchesPk = detail.batch_id != null ? detail.batch_id : detail.BatchId;
    return dataFunctions.getKernelDispatchOrders(null, true, { batchSearch: String(batchNumber) }).then(function (orders) {
        if (!orders || !orders.length) return detail;
        var fetches = orders.map(function (ord) {
            var oid = ord && (ord.id != null ? ord.id : ord.Id);
            if (!oid) return Promise.resolve(null);
            return dataFunctions.getKernelDispatchOrder(oid).then(function (full) {
                if (!full || !full.order) return null;
                var lines = Array.isArray(full.lines) ? full.lines : [];
                var matched = lines.filter(function (ln) {
                    return dispatchLineMatchesBatch(ln, kernelId, batchNumber, batchesPk);
                });
                if (!matched.length) return null;
                var o = full.order;
                return {
                    id: o.id != null ? o.id : o.Id,
                    buyer_name: o.buyer_name != null ? o.buyer_name : (o.BuyerName != null ? o.BuyerName : ''),
                    delivery_date: o.delivery_date != null ? o.delivery_date : o.DeliveryDate,
                    best_before_date: o.best_before_date != null ? o.best_before_date : o.BestBeforeDate,
                    status: o.status != null ? o.status : (o.Status != null ? o.Status : ''),
                    dispatched_at: o.dispatched_at != null ? o.dispatched_at : o.DispatchedAt,
                    created_at: o.created_at != null ? o.created_at : o.CreatedAt,
                    lines: matched
                };
            });
        });
        return Promise.all(fetches).then(function (results) {
            var dispatchOrders = (results || []).filter(Boolean);
            if (!dispatchOrders.length) return detail;
            return Object.assign({}, detail, { dispatch_orders: dispatchOrders });
        });
    }).catch(function () {
        return detail;
    });
}

/** Parse dispatch_orders from get_kernel_production_history (jsonb array or proxy-wrapped). */
function parseDispatchOrdersFromDetail(detail) {
    if (!detail || typeof detail !== 'object') return [];
    var raw = detail.dispatch_orders != null ? detail.dispatch_orders : detail.DispatchOrders;
    if (raw == null) return [];
    if (typeof raw === 'string') {
        try {
            raw = JSON.parse(raw);
        } catch (e) {
            return [];
        }
    }
    if (Array.isArray(raw)) return raw;
    if (raw && typeof raw === 'object') {
        if (Array.isArray(raw.dispatch_orders)) return raw.dispatch_orders;
        if (Array.isArray(raw.DispatchOrders)) return raw.DispatchOrders;
    }
    return [];
}

function batchHistoryDispatchLineKg(line) {
    if (!line || typeof line !== 'object') return null;
    var ct = line.cartons != null ? line.cartons : line.Cartons;
    var nct = ct != null && ct !== '' ? parseFloat(ct) : NaN;
    if (!isNaN(nct) && nct >= 0) return Math.round(nct * BATCH_HISTORY_KG_PER_CARTON * 100) / 100;
    var q = line.quantity_kg != null ? line.quantity_kg : line.QuantityKg;
    var nq = q != null && q !== '' ? parseFloat(q) : NaN;
    return !isNaN(nq) ? Math.round(nq * 100) / 100 : null;
}

function batchHistoryDispatchLineCartons(line) {
    if (!line || typeof line !== 'object') return null;
    var ct = line.cartons != null ? line.cartons : line.Cartons;
    if (ct == null || ct === '') return null;
    var n = parseFloat(ct);
    return isNaN(n) ? null : n;
}

function buildBatchHistoryDispatchPanelHtml(detail) {
    var orders = parseDispatchOrdersFromDetail(detail);
    if (!orders.length) {
        return '<p class="text-muted mb-0">No kernel dispatch orders include this batch on a line yet (cartons or kg).</p>';
    }
    var nil = BATCH_HISTORY_NIL;
    var fmtDate = function (v) {
        return historyFmtProductionDate(v ? String(v).split('T')[0] : null, nil);
    };
    var h = '';
    orders.forEach(function (ord, idx) {
        if (!ord || typeof ord !== 'object') return;
        var oid = ord.id != null ? ord.id : ord.Id;
        var buyer = ord.buyer_name != null ? ord.buyer_name : (ord.BuyerName != null ? ord.BuyerName : '');
        var status = ord.status != null ? ord.status : (ord.Status != null ? ord.Status : '');
        var lines = ord.lines != null ? ord.lines : ord.Lines;
        if (typeof lines === 'string') {
            try {
                lines = JSON.parse(lines);
            } catch (e) {
                lines = [];
            }
        }
        if (!Array.isArray(lines)) lines = [];
        if (idx > 0) h += '<div class="batch-history-dispatch-order"></div>';
        h += '<div class="batch-history-dispatch-order">';
        h += '<div class="d-flex flex-wrap align-items-center gap-2 mb-2">';
        h += '<span class="fw-semibold">' + historyEscapeHtml(buyer || 'Buyer not set') + '</span>';
        if (status) h += '<span class="badge bg-secondary text-uppercase">' + historyEscapeHtml(String(status)) + '</span>';
        if (oid) h += '<span class="text-muted font-monospace small">Order ' + historyEscapeHtml(String(oid).substring(0, 8)) + '…</span>';
        h += '</div>';
        h += '<p class="text-muted mb-2 mb-md-1 small">Delivery ' + fmtDate(ord.delivery_date || ord.DeliveryDate) +
            ' · Best before ' + fmtDate(ord.best_before_date || ord.BestBeforeDate) +
            ' · Dispatched ' + (ord.dispatched_at || ord.DispatchedAt ? historyEscapeHtml(String(ord.dispatched_at || ord.DispatchedAt).replace('T', ' ').substring(0, 16)) : nil) +
            '</p>';
        h += '<div class="table-responsive"><table class="table align-middle table-bordered"><thead><tr><th>Style</th><th class="text-end">Cartons</th><th class="text-end">Weight (kg)</th></tr></thead><tbody>';
        if (lines.length === 0) {
            h += '<tr><td colspan="3">' + nil + '</td></tr>';
        } else {
            lines.forEach(function (ln) {
                var style = (ln && (ln.style != null ? ln.style : ln.Style)) || nil;
                var ct = batchHistoryDispatchLineCartons(ln);
                var kg = batchHistoryDispatchLineKg(ln);
                var ctDisp = ct != null ? historyEscapeHtml(String(ct)) : nil;
                var kgDisp = kg != null ? historyEscapeHtml(String(kg)) : nil;
                h += '<tr><td>' + historyFmt(style, nil) + '</td><td class="text-end">' + ctDisp + '</td><td class="text-end">' + kgDisp + '</td></tr>';
            });
        }
        h += '</tbody></table></div></div>';
    });
    return h;
}

var _modal_batch_history = (function () {
    'use strict';
    function statusToTitleCase(str) {
        if (!str || typeof str !== 'string') return str || '';
        return str.split('_').map(function (part) {
            return part.charAt(0).toUpperCase() + part.slice(1).toLowerCase();
        }).join(' ');
    }

    function hasJsonContent(value) {
        return !!(value && typeof value === 'object' && Object.keys(value).length > 0);
    }

    function getBatchDisplayStatus(batch) {
        if (!batch || typeof batch !== 'object') return '';
        var cracking = Array.isArray(batch.cracking_data) ? batch.cracking_data : [];
        var washing = Array.isArray(batch.washing_data) ? batch.washing_data : [];
        var sorting = Array.isArray(batch.sorting_data) ? batch.sorting_data : [];
        var packing = Array.isArray(batch.packing_data) ? batch.packing_data : [];
        var productionDayCount = parseInt(batch.production_day_count, 10) || 0;
        var hasJobCard = !!batch.has_job_card || hasJsonContent(batch.job_card_data);
        var hasQa = !!batch.has_qa || hasJsonContent(batch.qa_data);
        var hasProductionData = productionDayCount > 0 || hasJobCard || cracking.length > 0 || washing.length > 0 || sorting.length > 0 || packing.length > 0;
        var productionFinished = !!batch.production_finished_at;

        if (productionFinished && hasQa) return 'Ready for stock';
        if (productionFinished) return 'Awaiting lab results';
        if (hasProductionData) return 'In production';
        return batch.status ? statusToTitleCase(batch.status) : 'Ready to crack';
    }

    function getBatchInfoText(batch) {
        if (!batch) return 'Batch: Loading...';
        var batchNumber = macBatchNo.format(batch.batch_number || 'Batch');
        return 'Batch: ' + batchNumber + (batch.grower_name ? ' — ' + batch.grower_name : '');
    }

    function renderBatchHistoryTimelineEntriesHtml(entryList) {
        if (!entryList || !entryList.length) {
            return '';
        }
        var html = '';
        entryList.forEach(function (entry) {
            var bodyHtml = entry.bodyHtml || '';
            var titleHtml = entry.title || '';
            html += '<div class="batch-history-timeline__entry">';
            html += '<div class="batch-history-timeline__node"></div>';
            html += '<div class="batch-history-timeline__block">';
            html += '<h6 class="batch-history-timeline__block-title">' + titleHtml + '</h6>';
            html += '<div class="batch-history-timeline__block-body">' + bodyHtml + '</div>';
            html += '</div></div>';
        });
        return html;
    }

    function partitionBatchHistoryTimelineEntries(entries) {
        var intake = [];
        var production = [];
        var qa = [];
        (entries || []).forEach(function (e) {
            if (!e) return;
            if (e.type === 'checklist' || e.type === 'sample') intake.push(e);
            else if (e.type === 'production' || e.type === 'job_card') production.push(e);
            else if (e.type === 'qa') qa.push(e);
        });
        intake.reverse();
        production.reverse();
        qa.reverse();
        return { intake: intake, production: production, qa: qa };
    }

    function resetBatchHistoryModalTabsBeforeLoad() {
        $('#batchHistoryTabLiIntake, #batchHistoryTabLiProduction, #batchHistoryTabLiQa').removeClass('d-none');
        $('#bh-tab-dispatch-trigger, #bh-tab-intake-trigger, #bh-tab-production-trigger, #bh-tab-qa-trigger')
            .removeClass('active').attr('aria-selected', 'false');
        $('#bh-tab-dispatch-pane, #bh-tab-intake-pane, #bh-tab-production-pane, #bh-tab-qa-pane')
            .removeClass('active show');
        $('#bh-tab-dispatch-trigger').addClass('active').attr('aria-selected', 'true');
        $('#bh-tab-dispatch-pane').addClass('active show');
    }

    function activateBatchHistoryModalTab(triggerId) {
        var el = document.getElementById(triggerId);
        if (!el) return;
        if (typeof bootstrap !== 'undefined' && bootstrap.Tab) {
            try {
                bootstrap.Tab.getOrCreateInstance(el).show();
                return;
            } catch (e) { /* fall through */ }
        }
        var $t = $(el);
        var target = $t.attr('data-bs-target');
        if (!target) return;
        $('#batchHistoryTabNav .nav-link').removeClass('active').attr('aria-selected', 'false');
        $('#batchHistoryTabContent .tab-pane').removeClass('active show');
        $t.addClass('active').attr('aria-selected', 'true');
        $(target).addClass('active show');
    }

    function applyBatchHistoryTabVisibilityAndDefault(detail, parts) {
        var dispatchHasOrders = parseDispatchOrdersFromDetail(detail).length > 0;
        var intakeLen = (parts.intake || []).length;
        var prodLen = (parts.production || []).length;
        var qaLen = (parts.qa || []).length;

        if (!intakeLen) $('#batchHistoryTabLiIntake').addClass('d-none');
        if (!prodLen) $('#batchHistoryTabLiProduction').addClass('d-none');
        if (!qaLen) $('#batchHistoryTabLiQa').addClass('d-none');

        var defaultTrigger = 'bh-tab-dispatch-trigger';
        if (dispatchHasOrders) {
            defaultTrigger = 'bh-tab-dispatch-trigger';
        } else if (intakeLen) {
            defaultTrigger = 'bh-tab-intake-trigger';
        } else if (prodLen) {
            defaultTrigger = 'bh-tab-production-trigger';
        } else if (qaLen) {
            defaultTrigger = 'bh-tab-qa-trigger';
        }

        var $defBtn = $('#' + defaultTrigger);
        if (!$defBtn.length || $defBtn.closest('li').hasClass('d-none')) {
            if (intakeLen && !$('#batchHistoryTabLiIntake').hasClass('d-none')) defaultTrigger = 'bh-tab-intake-trigger';
            else if (prodLen && !$('#batchHistoryTabLiProduction').hasClass('d-none')) defaultTrigger = 'bh-tab-production-trigger';
            else if (qaLen && !$('#batchHistoryTabLiQa').hasClass('d-none')) defaultTrigger = 'bh-tab-qa-trigger';
            else defaultTrigger = 'bh-tab-dispatch-trigger';
        }

        activateBatchHistoryModalTab(defaultTrigger);
    }

    function setBatchHistoryStatusBadge(statusLabel) {
        var $b = $('#batchHistoryStatusBadge');
        if (!$b.length) return;
        if (statusLabel) {
            $b.text(statusLabel).removeClass('d-none');
        } else {
            $b.text('').addClass('d-none');
        }
    }

    return {
        init: () => {
            var modalEl = document.getElementById('batchHistoryModal');
            if (modalEl) {
                modalEl.addEventListener('hide.bs.modal', function () {
                    var active = document.activeElement;
                    if (active && modalEl.contains(active) && typeof active.blur === 'function') {
                        active.blur();
                    }
                });
            }
        },

        show: (batchOrId) => {
            var batch = (batchOrId && typeof batchOrId === 'object') ? batchOrId : null;
            var batchId = batch && batch.id ? batch.id : batchOrId;
            if (!batchId) {
                if (typeof Swal !== 'undefined') Swal.fire('Error', 'Batch ID missing', 'error');
                return;
            }
            $('#batchHistoryModalLabel').text('Batch history');
            if (!batch && typeof _kernelProductionGrid !== 'undefined' && _kernelProductionGrid.getBatch) {
                batch = _kernelProductionGrid.getBatch(batchId);
            }
            $('#batchHistoryBatchInfo').text(getBatchInfoText(batch));
            setBatchHistoryStatusBadge('');
            var $intake = $('#batchHistoryTimelineIntake');
            var $prod = $('#batchHistoryTimelineProduction');
            var $qa = $('#batchHistoryTimelineQa');
            var $dispatchBody = $('#batchHistoryDispatchBody');
            var loadingHtml = '<p class="text-muted mb-0">Loading…</p>';
            $intake.html(loadingHtml);
            $prod.html(loadingHtml);
            $qa.html(loadingHtml);
            if ($dispatchBody.length) $dispatchBody.html(loadingHtml);
            resetBatchHistoryModalTabsBeforeLoad();
            var modalEl = document.getElementById('batchHistoryModal');
            if (modalEl && typeof bootstrap !== 'undefined' && bootstrap.Modal) bootstrap.Modal.getOrCreateInstance(modalEl).show();
            else $('#batchHistoryModal').modal('show');

            var errHtml = '<p class="text-danger mb-0">Cannot load batch history.</p>';
            if (typeof dataFunctions === 'undefined' || !dataFunctions.getKernelProductionHistory) {
                $intake.html(errHtml);
                $prod.html(errHtml);
                $qa.html(errHtml);
                if ($dispatchBody.length) $dispatchBody.html('<p class="text-danger mb-0">Cannot load dispatch data.</p>');
                return;
            }

            dataFunctions.getKernelProductionHistory(batchId, null, true).then(function (detail) {
                if (!detail) {
                    setBatchHistoryStatusBadge('');
                    resetBatchHistoryModalTabsBeforeLoad();
                    applyBatchHistoryTabVisibilityAndDefault({}, { intake: [], production: [], qa: [] });
                    $intake.html('<p class="text-muted mb-0">Batch detail not found.</p>');
                    $prod.html('<p class="text-muted mb-0">Batch detail not found.</p>');
                    $qa.html('<p class="text-muted mb-0">Batch detail not found.</p>');
                    if ($dispatchBody.length) $dispatchBody.html('<p class="text-muted mb-0">No batch detail.</p>');
                    return;
                }
                return loadDispatchOrdersFallback(detail);
            }).then(function (detail) {
                if (!detail) return;
                if ($dispatchBody.length) $dispatchBody.html(buildBatchHistoryDispatchPanelHtml(detail));
                var displayBatch = detail || batch || {};
                $('#batchHistoryBatchInfo').text(getBatchInfoText(displayBatch));

                var entries = [];
                var nil = BATCH_HISTORY_NIL;
                var fmt = function (v) { return historyFmt(v, nil); };

                // --- Intake: receiving checklist ---
                var intake = detail.intake_data || {};
                var cl = intake.receiving_checklist;
                var dlv = intake.delivery && typeof intake.delivery === 'object' ? intake.delivery : null;
                var dlvBags = dlv && Array.isArray(dlv.bags) ? dlv.bags : [];
                var dlvTr = dlv && dlv.transport && typeof dlv.transport === 'object' ? dlv.transport : {};
                if (cl || dlv) {
                    cl = cl || {};
                    var recvDate = detail.received_date || cl.date_received || null;
                    var recvRef = dlvTr.delivery_note_ref != null && String(dlvTr.delivery_note_ref).trim() !== '' ? dlvTr.delivery_note_ref : cl.delivery_note_ref;
                    var html = '<div class="small">';
                    html += '<table class="table align-middle table-bordered mb-2"><tbody>';
                    html += '<tr><th class="text-nowrap bg-light" style="width:35%">Date received</th><td>' + historyFmtProductionDate(recvDate, nil) + '</td></tr>';
                    html += '<tr><th class="text-nowrap bg-light">Delivery note ref</th><td>' + fmt(recvRef) + '</td></tr>';
                    if (dlv) {
                        html += '<tr><th class="text-nowrap bg-light">Consignment ref</th><td>' + fmt(dlvTr.consignment_ref) + '</td></tr>';
                        if (dlvTr.load_ref) html += '<tr><th class="text-nowrap bg-light">Load reference</th><td>' + fmt(dlvTr.load_ref) + '</td></tr>';
                        html += '<tr><th class="text-nowrap bg-light">Transporter</th><td>' + fmt(dlvTr.transporter_name) + '</td></tr>';
                        html += '<tr><th class="text-nowrap bg-light">Transport type</th><td>' + fmt(dlvTr.transport_type_name) + '</td></tr>';
                        html += '<tr><th class="text-nowrap bg-light">Rate</th><td>' + (dlvTr.rate_zar != null && dlvTr.rate_zar !== '' ? 'R ' + historyFmtKg(dlvTr.rate_zar, nil) : nil) + '</td></tr>';
                        var cps = Array.isArray(dlvTr.collection_points) ? dlvTr.collection_points.filter(function (c) { return c != null && String(c).trim() !== ''; }) : [];
                        html += '<tr><th class="text-nowrap bg-light">Collection points</th><td>' + (cps.length ? cps.map(historyEscapeHtml).join(', ') : nil) + '</td></tr>';
                    }
                    var clRows = [
                        ['vehicle_clean', 'Vehicle clean'], ['vehicle_enclosed', 'Enclosed'], ['hazard_substances', 'Hazard substances'],
                        ['pest_infestations', 'Pest infestations'], ['pallets_condition', 'Pallets condition'], ['raw_materials_condition', 'Raw materials condition']
                    ];
                    var clComments = cl.item_comments && typeof cl.item_comments === 'object' ? cl.item_comments : {};
                    var clPhotos = cl.item_photos && typeof cl.item_photos === 'object' ? cl.item_photos : {};
                    clRows.forEach(function (r) {
                        var legacyCore = r[0] === 'vehicle_clean' || r[0] === 'vehicle_enclosed' || r[0] === 'pallets_condition';
                        if (!legacyCore && cl[r[0]] == null) return;
                        var cellHtml = fmt(cl[r[0]]);
                        var cmt = clComments[r[0]];
                        if (cmt != null && String(cmt).trim() !== '') cellHtml += '<div class="text-muted">' + historyEscapeHtml(String(cmt)) + '</div>';
                        var photoHtml = historyFileLinksHtml(clPhotos[r[0]]);
                        if (photoHtml) cellHtml += '<div>Photos: ' + photoHtml + '</div>';
                        html += '<tr><th class="text-nowrap bg-light">' + historyEscapeHtml(r[1]) + '</th><td>' + cellHtml + '</td></tr>';
                    });
                    html += '<tr><th class="text-nowrap bg-light">Comments</th><td>' + fmt(cl.comments) + '</td></tr>';
                    html += '</tbody></table>';
                    if (dlvBags.length) {
                        var bagTotal = 0;
                        html += '<p class="small fw-semibold mb-1">Delivery bags</p>';
                        html += '<table class="table align-middle table-bordered mt-0"><thead><tr><th>No.</th><th>Description</th><th>Weight (kg)</th></tr></thead><tbody>';
                        dlvBags.forEach(function (bag) {
                            bagTotal += parseFloat(bag && bag.weight_kg) || 0;
                            html += '<tr><td>' + fmt(bag && bag.no) + '</td><td>' + fmt(bag && bag.description) + '</td><td>' + historyFmtKg(bag && bag.weight_kg, nil) + '</td></tr>';
                        });
                        html += '<tr><th colspan="2" class="text-end">Weighed total</th><th>' + historyFmtKg(bagTotal, nil) + ' kg</th></tr>';
                        html += '</tbody></table>';
                    } else {
                        var items = Array.isArray(cl.received_items) ? cl.received_items : [];
                        html += '<p class="small fw-semibold mb-1">Received items</p>';
                        html += '<table class="table align-middle table-bordered mt-0"><thead><tr><th>Description</th><th>Qty (kg)</th><th>Manufactured date</th></tr></thead><tbody>';
                        if (items.length === 0) {
                            html += '<tr><td>' + nil + '</td><td>' + nil + '</td><td>' + nil + '</td></tr>';
                        } else {
                            items.forEach(function (it) {
                                html += '<tr><td>' + fmt(it && it.description) + '</td><td>' + historyFmtKg(it && it.quantity_kg, nil) + '</td><td>' + historyFmtProductionDate(it && it.manufactured_date, nil) + '</td></tr>';
                            });
                        }
                        html += '</tbody></table>';
                    }
                    // Bags removed / added after book-in, with their reasons (remove_kernel_bag / add_kernel_bag, 20261112150000).
                    var bagChanges = Array.isArray(intake.bag_changes) ? intake.bag_changes : [];
                    if (bagChanges.length) {
                        html += '<p class="small fw-semibold mb-1">Bag changes</p>';
                        html += '<table class="table align-middle table-bordered mt-0"><thead><tr><th>When</th><th>Bag</th><th>Weight (kg)</th><th>Reason</th><th>By</th></tr></thead><tbody>';
                        bagChanges.forEach(function (c) {
                            if (!c) return;
                            var what = (c.action === 'added' ? 'Added' : 'Removed') + ' ' + (c.no != null ? c.no : '');
                            var why = (c.reason_label || c.reason || '') + (c.note ? ': ' + c.note : '');
                            html += '<tr><td>' + historyFmtProductionDate(c.at ? String(c.at).split('T')[0] : null, nil) + '</td><td>' + fmt(what) +
                                '</td><td>' + historyFmtKg(c.weight_kg, nil) + '</td><td>' + fmt(why) + '</td><td>' + fmt(c.by_name) + '</td></tr>';
                        });
                        html += '</tbody></table>';
                    }
                    var dlvDocs = historyFileLinksHtml(dlv && dlv.documents);
                    if (dlvDocs) html += '<div class="small mb-1"><strong>Documents:</strong> ' + dlvDocs + '</div>';
                    html += '</div>';
                    entries.push({ type: 'checklist', title: Object.keys(cl).length ? 'Receiving checklist' : 'Delivery', bodyHtml: html, date: recvDate });
                }

                // --- Intake: ziplock sample ---
                var zl = intake.ziplock_sample;
                if (zl != null && typeof zl === 'object') {
                    var zlReq = function (v) {
                        if (v === true || v === 'true' || v === 1 || v === '1') return '&#10003;';
                        if (v === false || v === 'false' || v === 0 || v === '0') return historyEscapeHtml('No');
                        return nil;
                    };
                    var zlRes = function (v, suffix) {
                        if (v == null || v === '') return nil;
                        return historyEscapeHtml(String(v)) + (suffix || '');
                    };
                    var html = '<div class="small">';
                    html += '<table class="table align-middle table-bordered mb-0"><tbody>';
                    html += '<tr><th class="text-nowrap bg-light" style="width:35%">Completed</th><td>' + historyFmtProductionDate(zl.completed_at ? String(zl.completed_at).split('T')[0] : null, nil) + '</td></tr>';
                    html += '</tbody></table>';
                    html += '<table class="table align-middle table-bordered mt-2 mb-0"><thead><tr><th>Test</th><th>Required</th><th>Result</th></tr></thead><tbody>';
                    html += '<tr><td>Moisture</td><td>' + zlReq(zl.moisture_required) + '</td><td>' + zlRes(zl.moisture_result, '%') + '</td></tr>';
                    html += '<tr><td>Peroxide value</td><td>' + zlReq(zl.peroxide_required) + '</td><td>' + zlRes(zl.peroxide_result, ' meqO&#8322;/kg') + '</td></tr>';
                    html += '<tr><td>Free fatty acids</td><td>' + zlReq(zl.ffa_required) + '</td><td>' + zlRes(zl.ffa_result, '%') + '</td></tr>';
                    html += '</tbody></table></div>';
                    entries.push({ type: 'sample', title: 'Ziplock sample', bodyHtml: html, date: zl.completed_at ? String(zl.completed_at).split('T')[0] : null });
                }

                // --- Intake: 5kg sample ---
                var kg5 = intake.five_kg_sample;
                if (kg5 != null && typeof kg5 === 'object') {
                    var co = kg5.crack_out && typeof kg5.crack_out === 'object' ? kg5.crack_out : {};
                    var ft = kg5.float_test && typeof kg5.float_test === 'object' ? kg5.float_test : {};
                    var gCell = function (v) {
                        if (v == null || v === '') return nil;
                        return historyEscapeHtml(String(v)) + ' g';
                    };
                    var html = '<div class="small">';
                    html += '<table class="table align-middle table-bordered mb-2"><tbody>';
                    html += '<tr><th class="text-nowrap bg-light" style="width:35%">Completed</th><td>' + historyFmtProductionDate(kg5.completed_at ? String(kg5.completed_at).split('T')[0] : null, nil) + '</td></tr>';
                    html += '<tr><th class="text-nowrap bg-light">Crack out — sound kernel</th><td>' + gCell(co.sound_kernel_g) + '</td></tr>';
                    html += '<tr><th class="text-nowrap bg-light">Crack out — unsound kernel</th><td>' + gCell(co.unsound_kernel_g) + '</td></tr>';
                    html += '<tr><th class="text-nowrap bg-light">Crack out — shell</th><td>' + gCell(co.shell_g) + '</td></tr>';
                    html += '<tr><th class="text-nowrap bg-light">Float test — floating</th><td>' + gCell(ft.floating_g) + '</td></tr>';
                    html += '<tr><th class="text-nowrap bg-light">Float test — sinking</th><td>' + gCell(ft.sinking_g) + '</td></tr>';
                    // Final figures move the sinkers out of sound kernel into unsound (WebPortal/js/five-kg-sample.js).
                    var fr = FiveKgSample.fromSaved(kg5);
                    if (fr.final_sound_kernel_g != null) {
                        html += '<tr><th class="text-nowrap bg-light">Final — sound kernel</th><td>' + gCell(Math.round(fr.final_sound_kernel_g * 100) / 100) + ' (' + fr.final_sound_kernel_pct.toFixed(2) + '%)</td></tr>';
                        html += '<tr><th class="text-nowrap bg-light">Final — unsound kernel</th><td>' + gCell(Math.round(fr.final_unsound_kernel_g * 100) / 100) + ' (' + fr.final_unsound_kernel_pct.toFixed(2) + '%)</td></tr>';
                    }
                    html += '</tbody></table></div>';
                    entries.push({ type: 'sample', title: '5kg sample', bodyHtml: html, date: kg5.completed_at ? String(kg5.completed_at).split('T')[0] : null });
                }

                // --- Production days ---
                var cracking = Array.isArray(detail.cracking_data) ? detail.cracking_data : [];
                var washing  = Array.isArray(detail.washing_data)  ? detail.washing_data  : [];
                var sorting  = Array.isArray(detail.sorting_data)  ? detail.sorting_data  : [];
                var packing  = Array.isArray(detail.packing_data)  ? detail.packing_data  : [];

                // Group all stage entries by date — each array is independent
                var dayMap = {};
                var noDateKey = '__nodate';
                var collectStage = function (arr, stageName) {
                    arr.forEach(function (entry) {
                        var raw = entry && entry.date;
                        var key = (raw && typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}/.test(raw))
                            ? raw.substring(0, 10) : noDateKey;
                        if (!dayMap[key]) dayMap[key] = { cracking: [], washing: [], sorting: [], packing: [] };
                        dayMap[key][stageName].push(entry);
                    });
                };
                collectStage(cracking, 'cracking');
                collectStage(washing,  'washing');
                collectStage(sorting,  'sorting');
                collectStage(packing,  'packing');

                var sortedDates = Object.keys(dayMap).sort(function (a, b) {
                    if (a === noDateKey) return 1;
                    if (b === noDateKey) return -1;
                    return a < b ? -1 : a > b ? 1 : 0;
                });

                var dayNum = 0;
                sortedDates.forEach(function (dateKey) {
                    var g = dayMap[dateKey];
                    if (!batchHistoryDayGroupHasAnyMeaningfulStage(g)) return;
                    dayNum++;
                    var dateLabel = dateKey === noDateKey ? ('Day ' + dayNum) : ('Day ' + dayNum + ' &ndash; ' + formatStageDate(dateKey));
                    var html = buildProductionDayHistoryBody(g, nil);
                    entries.push({ type: 'production', title: dateLabel, bodyHtml: html, date: dateKey === noDateKey ? null : dateKey });
                });

                // --- Job card ---
                // DATA SOURCES (getKernelProductionHistory): detail = kernel row + batches.batch_id.
                //   - detail.job_card_data  → kernel.job_card_data (jsonb, saved by upsert_kernel_job_card; keys without p_)
                //   - detail.grower_name    → kernel.grower_name (varchar)
                //   - detail.actual_wet_nis_kg → kernel.actual_wet_nis_kg (numeric), only if migration adds it to get_kernel_production_history
                //   - detail.received_date  → kernel.received_date (date)
                // Job card jsonb keys (either key or p_key): batch_number, received_date, total_weight_kg, supplier_name,
                //   packing_start_date, packing_completion_date, sound_kernel_total_cartons, sound_kernel_total_kg,
                //   butter_grade_total_cartons, butter_grade_total_kg.
                var jc = (detail.job_card_data && Object.keys(detail.job_card_data).length) ? detail.job_card_data : null;
                if (jc) {
                    var jcVal = function (key) {
                        var v = jc[key];
                        if (v != null && v !== '') return v;
                        var pKey = 'p_' + key;
                        return (jc[pKey] != null && jc[pKey] !== '') ? jc[pKey] : null;
                    };
                    var fmtText = function (v) { return historyFmt(v, nil); };
                    var fmtDate = function (v) {
                        return historyFmtProductionDate(v ? String(v).split('T')[0] : null, nil);
                    };
                    var fmtMeasure = function (v, suffix) {
                        if (v == null || v === '') return nil;
                        var n = parseFloat(v);
                        if (isNaN(n)) return historyEscapeHtml(String(v));
                        var text = suffix === 'kg' ? historyFmtKg(n, nil) : (Number.isInteger(n) ? String(n) : n.toFixed(2));
                        return historyEscapeHtml(suffix ? text + ' ' + suffix : text);
                    };
                    var parseArray = function (value) {
                        if (!value) return null;
                        if (Array.isArray(value)) return value;
                        if (typeof value === 'string') {
                            try { return JSON.parse(value); } catch (e) { return null; }
                        }
                        return null;
                    };
                    var rowHtml = function (label, value) {
                        return '<tr><th class="text-nowrap bg-light" style="width: 35%;">' + label + '</th><td>' + value + '</td></tr>';
                    };
                    var batchNumber = jcVal('batch_number') || detail.batch_number || null;
                    var receivedDate = jcVal('received_date') || detail.received_date || null;
                    var supplierDisplay = jcVal('supplier_name') || detail.grower_name || null;
                    var totalWeightKg = jcVal('total_weight_kg');
                    if (totalWeightKg == null && detail.actual_wet_nis_kg != null && detail.actual_wet_nis_kg !== '') totalWeightKg = detail.actual_wet_nis_kg;
                    var removedPreSizerKg = (intake.removed_pre_sizer_kg != null && intake.removed_pre_sizer_kg !== '') ? intake.removed_pre_sizer_kg
                        : (jcVal('removed_pre_sizer_kg') != null ? jcVal('removed_pre_sizer_kg')
                            : (cl && cl.removed_pre_sizer_kg != null && cl.removed_pre_sizer_kg !== '' ? cl.removed_pre_sizer_kg : null));
                    var balanceKg = jcVal('balance_kg');
                    var receivingMoisture = jcVal('receiving_moisture_percentage');
                    var packingMoisture = jcVal('packing_moisture_percentage');
                    var removedMoisture = jcVal('removed_moisture_percentage');
                    var packingStart = jcVal('packing_start_date');
                    var packingCompletion = jcVal('packing_completion_date');
                    var bestBefore = jcVal('best_before_date');
                    var soundCartons = jcVal('sound_kernel_total_cartons');
                    var soundKg = jcVal('sound_kernel_total_kg');
                    var butterCartons = jcVal('butter_grade_total_cartons');
                    var butterKg = jcVal('butter_grade_total_kg');
                    var wasteOilKernel = jcVal('waste_oil_kernel_kg');
                    var wasteShellFines = jcVal('waste_shell_fines_kg');
                    var wasteCompost = jcVal('waste_compost_kg');
                    var wasteShell = jcVal('waste_shell_kg');
                    var massBalanceIn = jcVal('mass_balance_in_kg');
                    var massBalanceOut = jcVal('mass_balance_out_kg');
                    var massBalancePercentage = jcVal('mass_balance_percentage');
                    var soundKernelStyles = parseArray(jcVal('sound_kernel_styles'));
                    var butterGradeStyles = parseArray(jcVal('butter_grade_styles'));

                    var html = '<div class="small">';
                    html += '<div class="card mb-2 border-0 bg-light"><div class="card-body py-2">';
                    html += '<div class="fw-semibold mb-1">' + fmtText(macBatchNo.format(batchNumber)) + '</div>';
                    html += '<div><strong>Received:</strong> ' + fmtDate(receivedDate) + ' &nbsp; <strong>Supplier:</strong> ' + fmtText(supplierDisplay) + '</div>';
                    html += '<div class="mt-1"><strong>Production batch ID:</strong> ' + fmtText(jcVal('production_batch_id')) + '</div>';
                    html += '</div></div>';

                    html += '<div class="card mb-2"><div class="card-header py-1"><strong>Receiving</strong></div><div class="card-body py-2 p-0">';
                    html += '<table class="table align-middle table-bordered mb-0"><tbody>';
                    html += rowHtml('Total weight', fmtMeasure(totalWeightKg, 'kg'));
                    html += rowHtml('Removed pre-sizer', fmtMeasure(removedPreSizerKg, 'kg'));
                    html += rowHtml('Balance', fmtMeasure(balanceKg, 'kg'));
                    html += '</tbody></table></div></div>';

                    html += '<div class="card mb-2"><div class="card-header py-1"><strong>Moisture</strong></div><div class="card-body py-2 p-0">';
                    html += '<table class="table align-middle table-bordered mb-0"><tbody>';
                    html += rowHtml('Receiving moisture', fmtMeasure(receivingMoisture, '%'));
                    html += rowHtml('Packing moisture', fmtMeasure(packingMoisture, '%'));
                    html += rowHtml('Removed moisture', fmtMeasure(removedMoisture, '%'));
                    html += '</tbody></table></div></div>';

                    html += '<div class="card mb-2"><div class="card-header py-1"><strong>Packing</strong></div><div class="card-body py-2 p-0">';
                    html += '<table class="table align-middle table-bordered mb-0"><tbody>';
                    html += rowHtml('Packing start', fmtDate(packingStart));
                    html += rowHtml('Packing completion', fmtDate(packingCompletion));
                    html += rowHtml('Best before', fmtDate(bestBefore));
                    html += '</tbody></table></div></div>';

                    html += '<div class="card mb-2"><div class="card-header py-1"><strong>Sound kernel</strong></div><div class="card-body py-2">';
                    html += '<table class="table align-middle table-bordered mb-2"><thead><tr><th>Style</th><th>Cartons</th><th>Weight (kg)</th></tr></thead><tbody>';
                    if (soundKernelStyles && soundKernelStyles.length > 0) {
                        soundKernelStyles.forEach(function (row) {
                            html += '<tr><td>' + fmtText(row && row.style) + '</td><td>' + fmtText(row && row.cartons) + '</td><td>' + fmtMeasure(row && row.weight_kg, null) + '</td></tr>';
                        });
                    } else {
                        html += '<tr><td>' + nil + '</td><td>' + nil + '</td><td>' + nil + '</td></tr>';
                    }
                    html += '</tbody></table>';
                    html += '<div><strong>Total cartons:</strong> ' + fmtText(soundCartons) + ' &nbsp; <strong>Total kg:</strong> ' + fmtMeasure(soundKg, null) + '</div>';
                    html += '</div></div>';

                    html += '<div class="card mb-2"><div class="card-header py-1"><strong>Butter grade</strong></div><div class="card-body py-2">';
                    html += '<table class="table align-middle table-bordered mb-2"><thead><tr><th>Style</th><th>Cartons</th><th>Weight (kg)</th></tr></thead><tbody>';
                    if (butterGradeStyles && butterGradeStyles.length > 0) {
                        butterGradeStyles.forEach(function (row) {
                            html += '<tr><td>' + fmtText(row && row.style) + '</td><td>' + fmtText(row && row.cartons) + '</td><td>' + fmtMeasure(row && row.weight_kg, null) + '</td></tr>';
                        });
                    } else {
                        html += '<tr><td>' + nil + '</td><td>' + nil + '</td><td>' + nil + '</td></tr>';
                    }
                    html += '</tbody></table>';
                    html += '<div><strong>Total cartons:</strong> ' + fmtText(butterCartons) + ' &nbsp; <strong>Total kg:</strong> ' + fmtMeasure(butterKg, null) + '</div>';
                    html += '</div></div>';

                    html += '<div class="card mb-2"><div class="card-header py-1"><strong>Waste</strong></div><div class="card-body py-2 p-0">';
                    html += '<table class="table align-middle table-bordered mb-0"><tbody>';
                    html += rowHtml('Oil kernel', fmtMeasure(wasteOilKernel, 'kg'));
                    html += rowHtml('Shell fines', fmtMeasure(wasteShellFines, 'kg'));
                    html += rowHtml('Compost', fmtMeasure(wasteCompost, 'kg'));
                    html += rowHtml('Shell', fmtMeasure(wasteShell, 'kg'));
                    html += '</tbody></table></div></div>';

                    html += '<div class="card mb-0"><div class="card-header py-1"><strong>Mass balance</strong></div><div class="card-body py-2 p-0">';
                    html += '<table class="table align-middle table-bordered mb-0"><tbody>';
                    html += rowHtml('Mass balance in', fmtMeasure(massBalanceIn, 'kg'));
                    html += rowHtml('Mass balance out', fmtMeasure(massBalanceOut, 'kg'));
                    html += rowHtml('Mass balance %', fmtMeasure(massBalancePercentage, '%'));
                    html += '</tbody></table></div></div>';
                    html += '</div>';

                    entries.push({ type: 'job_card', title: 'Job Card', bodyHtml: html, date: packingCompletion || receivedDate || null });
                }

                // --- QA / End sample ---
                var qa = (detail.qa_data && Object.keys(detail.qa_data).length) ? detail.qa_data : null;
                if (qa) {
                    var qaReq = function (v) {
                        if (v === true || v === 'true' || v === 1 || v === '1') return '&#10003;';
                        if (v === false || v === 'false' || v === 0 || v === '0') return historyEscapeHtml('No');
                        return nil;
                    };
                    var fmt2 = function (v) { return historyFmt(v, nil); };
                    var html = '<div class="small">';
                    html += '<table class="table align-middle table-bordered mb-2"><tbody>';
                    html += '<tr><th class="text-nowrap bg-light" style="width:35%">Completed</th><td>' + historyFmtProductionDate(qa.completed_at ? String(qa.completed_at).split('T')[0] : null, nil) + '</td></tr>';
                    html += '</tbody></table>';
                    html += '<table class="table align-middle table-bordered mb-2"><thead><tr><th>Test</th><th>Required</th><th>Result</th></tr></thead><tbody>';
                    html += '<tr><td>Moisture</td><td>' + qaReq(qa.moisture_required) + '</td><td>' + fmt2(qa.moisture_result) + '</td></tr>';
                    html += '<tr><td>Peroxide</td><td>' + qaReq(qa.peroxide_required) + '</td><td>' + fmt2(qa.peroxide_result) + '</td></tr>';
                    html += '<tr><td>FFA</td><td>' + qaReq(qa.ffa_required) + '</td><td>' + fmt2(qa.ffa_result) + '</td></tr>';
                    html += '<tr><td>Internal micro</td><td>' + qaReq(qa.internal_micro_required) + '</td><td>' + fmt2(qa.internal_micro_result) + '</td></tr>';
                    html += '<tr><td>External lab</td><td>' + qaReq(qa.external_lab_required) + '</td><td>' + fmt2(qa.external_lab_result) + '</td></tr>';
                    html += '</tbody></table>';
                    html += '<table class="table align-middle table-bordered mb-0"><tbody>';
                    html += '<tr><th class="text-nowrap bg-light" style="width:35%">Signed (Supervisor)</th><td>' + fmt2(qa.supervisor_signed_by) + '</td></tr>';
                    html += '<tr><th class="text-nowrap bg-light">Signed (Nut Plant Manager)</th><td>' + fmt2(qa.nut_plant_manager_signed_by) + '</td></tr>';
                    html += '</tbody></table></div>';
                    entries.push({ type: 'qa', title: 'End Sample (QA)', bodyHtml: html, date: qa.completed_at ? String(qa.completed_at).split('T')[0] : null });
                }

                var statusLabel = getBatchDisplayStatus(displayBatch);
                setBatchHistoryStatusBadge(statusLabel);

                var parts = partitionBatchHistoryTimelineEntries(entries);

                var intakeHtml = renderBatchHistoryTimelineEntriesHtml(parts.intake);
                $intake.html(intakeHtml || '<p class="text-muted mb-0">No intake data for this batch.</p>');

                var prodHtml = renderBatchHistoryTimelineEntriesHtml(parts.production);
                $prod.html(prodHtml || '<p class="text-muted mb-0">No production or job card data for this batch.</p>');

                var qaHtml = renderBatchHistoryTimelineEntriesHtml(parts.qa);
                $qa.html(qaHtml || '<p class="text-muted mb-0">No end sample (QA) data for this batch.</p>');

                applyBatchHistoryTabVisibilityAndDefault(detail, parts);
            }).catch(function () {
                setBatchHistoryStatusBadge('');
                resetBatchHistoryModalTabsBeforeLoad();
                applyBatchHistoryTabVisibilityAndDefault({}, { intake: [], production: [], qa: [] });
                $intake.html('<p class="text-danger mb-0">Could not load timeline.</p>');
                $prod.html('<p class="text-danger mb-0">Could not load timeline.</p>');
                $qa.html('<p class="text-danger mb-0">Could not load timeline.</p>');
                if ($('#batchHistoryDispatchBody').length) {
                    $('#batchHistoryDispatchBody').html('<p class="text-danger mb-0">Could not load dispatch data.</p>');
                }
            });
        }
    };
}());
_modal_batch_history.init();
