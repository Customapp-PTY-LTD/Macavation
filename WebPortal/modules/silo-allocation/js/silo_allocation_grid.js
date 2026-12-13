/**
 * Silo Allocation — put the bags of a released delivery into silos, open a silo to start
 * cracking, close it to log the run (volume, time, kg/hour).
 *
 * Data comes from the kernel-pipeline RPC wrappers in data-functions.js:
 *   getSiloOverview / getSiloAllocationBatches / getSiloRuns / getPresizerTally,
 *   allocateBagsToSilo / unallocateSiloBag / openSilo / closeSilo / updateSiloRunTimes.
 * Each returns the RPC jsonb, or { success:false, error } on failure. If an RPC is missing
 * (database not migrated yet) the affected card shows an inline notice and the rest of the page
 * keeps working.
 *
 * The open-silo timers tick on one interval. There is no route-leave hook in appRouter.js, so the
 * interval stops itself as soon as the module's root element is no longer in the document, and
 * init() clears any interval left by a previous visit.
 *
 * Times typed into the dialogs are local (South African) time. They are sent as ISO strings that
 * carry the browser's UTC offset, and only when the person actually changed them.
 *
 * Security invariant: every DB-supplied or user-supplied string is written with .text() or passed
 * through esc() before it reaches markup.
 */
var _siloAllocationGrid = (function () {
    'use strict';

    var state = {
        overview: null,   // array of silos, or null when the RPC failed
        batches: null,    // array of batches, or null when the RPC failed
        runs: null,       // array of runs, or null when the RPC failed
        period: { mode: 'week', anchor: null }, // Cracking log pick: 'day' | 'week' | 'month', any date in it
        periodRuns: null, // closed runs in the picked day / week / month, or null when unavailable
        chartRuns: null,  // closed runs in the chart range (the week of a picked day, else the period)
        crackTarget: null, // daily cracking target kg (Kernel Pipeline Settings), null when not set
        calDays: null,    // company calendar days for the chart range (get_company_calendar), null = Mon-Fri fallback
        calKey: null,
        tally: null,      // pre-sizer tally of the selected batch, or null when unavailable
        batchId: null,
        pickedKernel: null, // "Show a batch" on the Silos card: kernel_id, or null for all silos
        allocOpen: false,   // Allocate bags unfolded; remembered on this device
        tallyOpen: false,   // Pre-sizer tally unfolded (folded each visit)
        allocatedOpen: false, // "Allocated" bag list under Allocate bags unfolded (folded each visit)
        siloUnweighed: 'allow', // Kernel Pipeline Settings bag_weighing: an estimated bag may go in unweighed?
        realKg: {},         // real weights typed on the bag tiles, keyed kernel_id + ':' + bag no; prefill the weigh dialog
        cover: null,        // get_nis_cover result (NIS on hand, weeks of cracking), or null
        timer: null
    };

    var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    var DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

    // A run longer than this is almost always a stop time saved on the wrong day.
    var LONG_RUN_MINUTES = 16 * 60;
    var ALLOC_OPEN_KEY = 'mac.siloAllocation.allocOpen';

    // ------------------------------------------------------------------
    // Helpers.
    // ------------------------------------------------------------------

    function esc(v) {
        return (typeof _common !== 'undefined' && _common.escapeHtml)
            ? _common.escapeHtml(v)
            : String(v == null ? '' : v);
    }

    function kg(v, dp) {
        var n = Number(v);
        if (!isFinite(n)) { n = 0; }
        return _common.formatKg(n, dp === undefined ? 2 : dp);
    }

    function pad2(n) { return (n < 10 ? '0' : '') + n; }

    function isOk(r) {
        return !!r && r.success !== false && !r.error;
    }

    function errText(r, fallback) {
        return (r && (r.error || r.message)) ? String(r.error || r.message) : fallback;
    }

    function fmtDuration(minutes) {
        var m = Math.max(0, Math.round(Number(minutes) || 0));
        return Math.floor(m / 60) + 'h ' + pad2(m % 60) + 'm';
    }

    function localDate(iso) {
        var d = new Date(iso);
        if (isNaN(d.getTime())) { return ''; }
        return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
    }

    function localTime(iso) {
        var d = new Date(iso);
        if (isNaN(d.getTime())) { return ''; }
        return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
    }

    function todayStr() { return localDate(new Date().toISOString()); }

    function nowTimeStr() { return localTime(new Date().toISOString()); }

    // "07 Oct 14:10"
    function fmtWhen(iso) {
        var d = new Date(iso);
        if (isNaN(d.getTime())) { return ''; }
        return pad2(d.getDate()) + ' ' + MONTHS[d.getMonth()] + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
    }

    // ISO string for a local date ('YYYY-MM-DD') and time ('HH:MM'), carrying the browser's UTC offset.
    function toIso(dateStr, timeStr) {
        var dp = String(dateStr || '').split('-');
        var tp = String(timeStr || '').split(':');
        if (dp.length !== 3 || tp.length < 2) { return null; }
        var y = Number(dp[0]), mo = Number(dp[1]), da = Number(dp[2]), h = Number(tp[0]), mi = Number(tp[1]);
        var d = new Date(y, mo - 1, da, h, mi, 0, 0);
        if (isNaN(d.getTime())) { return null; }
        var off = -d.getTimezoneOffset();
        var sign = off >= 0 ? '+' : '-';
        off = Math.abs(off);
        return dp[0] + '-' + pad2(mo) + '-' + pad2(da) + 'T' + pad2(h) + ':' + pad2(mi) + ':00' +
            sign + pad2(Math.floor(off / 60)) + ':' + pad2(off % 60);
    }

    function isoToMs(iso) {
        return iso ? new Date(iso).getTime() : NaN;
    }

    // 'YYYY-MM-DD' -> "Mon 26 Oct"
    // 'YYYY-MM-DD' -> local Date (midnight).
    function parseDateStr(dateStr) {
        var p = String(dateStr || '').split('-');
        return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
    }

    function fmtDay(dateStr) {
        var p = String(dateStr || '').split('-');
        if (p.length !== 3) { return String(dateStr || ''); }
        var d = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
        if (isNaN(d.getTime())) { return String(dateStr); }
        return DAYS[d.getDay()] + ' ' + pad2(d.getDate()) + ' ' + MONTHS[d.getMonth()];
    }

    // 'YYYY-MM-DD' plus n days, in local calendar days.
    function addDaysStr(dateStr, n) {
        var p = String(dateStr || '').split('-');
        var d = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]) + n);
        return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
    }

    // Monday of the week holding dateStr (weeks run Monday to Sunday).
    function mondayOf(dateStr) {
        var p = String(dateStr || '').split('-');
        var d = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
        return addDaysStr(dateStr, -((d.getDay() + 6) % 7));
    }

    // The picked day, week or month as { from, to } ('YYYY-MM-DD', inclusive).
    function periodRange() {
        var a = state.period.anchor || todayStr();
        if (state.period.mode === 'day') { return { from: a, to: a }; }
        if (state.period.mode === 'month') { return MacTargetChart.monthOf(a); }
        var from = mondayOf(a);
        return { from: from, to: addDaysStr(from, 6) };
    }

    // Range the target chart shows: the week of a picked day, otherwise the period itself.
    function chartRange() {
        return state.period.mode === 'day' ? MacTargetChart.weekOf(state.period.anchor || todayStr()) : periodRange();
    }

    // Supplier of a batch in a silo: from the overview (migration 20261027090000), else from the
    // batch list, which has always carried grower_name.
    function supplierOf(c) {
        if (c && c.grower_name) { return String(c.grower_name); }
        var list = state.batches || [];
        for (var i = 0; i < list.length; i++) {
            if (String(list[i].kernel_id) === String(c && c.kernel_id)) { return String(list[i].grower_name || ''); }
        }
        return '';
    }

    // Every silo holding bags of each batch: { kernel_id: { batch_number, supplier, silos: [no], kg } }.
    function batchSpread() {
        var out = {};
        (state.overview || []).forEach(function (s) {
            (s.contents || []).forEach(function (c) {
                var k = String(c.kernel_id);
                if (!out[k]) { out[k] = { kernel_id: k, batch_number: c.batch_number, supplier: supplierOf(c), silos: [], kg: 0 }; }
                if (out[k].silos.indexOf(Number(s.silo_number)) === -1) { out[k].silos.push(Number(s.silo_number)); }
                out[k].kg += Number(c.kg) || 0;
            });
        });
        Object.keys(out).forEach(function (k) { out[k].silos.sort(function (a, b) { return a - b; }); });
        return out;
    }

    function readAllocOpen() {
        try { return window.localStorage.getItem(ALLOC_OPEN_KEY) === '1'; } catch (e) { return false; }
    }

    function writeAllocOpen(open) {
        try { window.localStorage.setItem(ALLOC_OPEN_KEY, open ? '1' : '0'); } catch (e) { /* private mode: not remembered */ }
    }

    // [1,2,3,5] -> "1–3, 5"
    function bagRanges(nos) {
        var a = (nos || []).map(Number).filter(function (n) { return isFinite(n); })
            .sort(function (x, y) { return x - y; });
        var out = [], i = 0;
        while (i < a.length) {
            var j = i;
            while (j + 1 < a.length && a[j + 1] === a[j] + 1) { j++; }
            out.push(j > i ? a[i] + '–' + a[j] : String(a[i]));
            i = j + 1;
        }
        return out.join(', ');
    }

    function batchLabel(b) {
        var s = macBatchNo.format(b.batch_number || '');
        if (b.grower_name) { s += ' · ' + b.grower_name; }
        return s;
    }

    function batchHint(b) {
        var parts = [];
        var w = Number(b.waiting_count), s = Number(b.in_silo_count);
        if (w > 0) { parts.push(w + ' waiting'); }
        if (s > 0) { parts.push(s + ' in silo'); }
        // No PV, no silo (Speedy, 11 Dec 2026; migration 20261211170000).
        if (w > 0 && b.pv_missing === true) { parts.push('PV not tested yet'); }
        return parts.join(' · ');
    }

    function unallocated(b) {
        return (b.bags || []).filter(function (x) { return x.silo_number == null; });
    }

    // Oldest batch first (Mike, 13 Nov 2026): by year, then running number - "Bn 55 26 68" before
    // "Bn 44 26 77". The supplier code (first pair) is ignored. Anything unparseable goes last.
    function batchOrderKey(b) {
        var m = /(\d{2})[\s.](\d{2})[\s.](\d+)\s*$/.exec(String(b && b.batch_number || ''));
        return m ? [Number(m[2]), Number(m[3])] : [Infinity, Infinity];
    }

    function sortBatchesOldestFirst(list) {
        return list.slice().sort(function (a, b) {
            var ka = batchOrderKey(a), kb = batchOrderKey(b);
            if (ka[0] !== kb[0]) { return ka[0] < kb[0] ? -1 : 1; }
            if (ka[1] !== kb[1]) { return ka[1] < kb[1] ? -1 : 1; }
            return String(a.batch_number || '').localeCompare(String(b.batch_number || ''));
        });
    }

    function currentBatch() {
        var list = state.batches || [];
        for (var i = 0; i < list.length; i++) {
            if (String(list[i].kernel_id) === String(state.batchId)) { return list[i]; }
        }
        return null;
    }

    function siloByNumber(no) {
        return (state.overview || []).filter(function (s) { return Number(s.silo_number) === Number(no); })[0] || null;
    }

    // Fill tier: >=80% high (green), 40-79% mid (orange), >0 and <40% low (red), 0 empty (grey).
    // Pill wording follows the same bands as the fill colour.
    var SILO_TIER_LABEL = { high: 'Full', mid: 'Part full', low: 'Low', empty: 'Empty' };

    function siloTier(filled, cap) {
        if (!(filled > 0)) { return 'empty'; }
        var pct = cap > 0 ? filled / cap * 100 : 0;
        if (pct >= 80) { return 'high'; }
        if (pct >= 40) { return 'mid'; }
        return 'low';
    }

    function setNotice(html) { $('#siloNotice').html(html || ''); }

    // Weeks of NIS cover (MacView nisCover, round 4): NIS on hand / cracking per working day,
    // counted on the company calendar. Server-side so it matches everywhere (get_nis_cover).
    // ------------------------------------------------------------------
    // MacView Stockholding (30 Nov 2026): tiles, location cards, Waiting to be placed, Drying silos
    // grid and the store records table, drawn like MacView's storage view (stockVisual / dryPanel /
    // waitingPanel). Storage-area bags come from grower_intake_bags.js (get_intake_bag_overview).
    // ------------------------------------------------------------------

    var MON = MONTHS;

    // "22 Apr 2027"
    function fdate(d) {
        var x = parseDateStr(String(d || '').slice(0, 10));
        return isNaN(x.getTime()) ? '' : x.getDate() + ' ' + MON[x.getMonth()] + ' ' + x.getFullYear();
    }

    function daysSince(d) {
        var x = parseDateStr(String(d || '').slice(0, 10));
        if (isNaN(x.getTime())) { return null; }
        return Math.max(0, Math.round((parseDateStr(todayStr()) - x) / 86400000));
    }

    function kshort(v) {
        var n = Number(v) || 0;
        return n >= 1000 ? (Math.round(n / 100) / 10) + 'k' : String(Math.round(n));
    }

    function fkg(v) { return kg(v) + ' kg'; }

    // MacView siloSvg, shared with Production > Cracking (js/mac-silo-view.js).
    function siloSvg(v, ideal, cap, compact) { return MacSiloView.svg(v, ideal, cap, compact); }

    // Bags of every batch by place, from grower_intake_bags.js.
    function bagSnap() {
        return (typeof _giBags !== 'undefined' && _giBags.snapshot) ? _giBags.snapshot() : { loaded: false, areas: [], batches: [], moves: [] };
    }

    // Items per place: { code: [{ b, kg, bags:[no], days }] } (areas by code, '' = not placed yet).
    function itemsByArea(snap) {
        var out = {};
        snap.batches.forEach(function (b) {
            var per = {};
            b.bags.forEach(function (x) {
                var l = x.loc || '';
                if (l === 'cracked' || l.indexOf('silo:') === 0) { return; }
                (per[l] = per[l] || { kg: 0, bags: [] });
                per[l].kg += Number(x.left != null ? x.left : x.kg) || 0;
                per[l].bags.push(x.no);
            });
            Object.keys(per).forEach(function (l) {
                (out[l] = out[l] || []).push({ b: b, kg: per[l].kg, bags: per[l].bags, days: daysSince(b.received_date) });
            });
        });
        Object.keys(out).forEach(function (l) {
            out[l].sort(function (a, c) { return String(a.b.received_date || '').localeCompare(String(c.b.received_date || '')); });
        });
        return out;
    }

    function siloItems() {
        var out = [];
        (state.overview || []).forEach(function (s) {
            (s.contents || []).forEach(function (c) {
                var b = (state.batches || []).filter(function (x) { return String(x.kernel_id) === String(c.kernel_id); })[0];
                out.push({ silo: s.silo_number, kernel_id: c.kernel_id, batch_number: c.batch_number, grower: supplierOf(c), kg: Number(c.kg) || 0,
                    bags: c.bags || [], received_date: b ? b.received_date : null });
            });
        });
        return out;
    }

    function loadCover() {
        if (!dataFunctions.getNisCover) { state.cover = null; renderTiles(); return; }
        safe(dataFunctions.getNisCover()).then(function (c) {
            state.cover = (isOk(c) && c.nis_kg != null) ? c : null;
            renderTiles();
        });
    }

    function chip(lab, val, sub, cls) {
        return '<div class="stchip ' + (cls || '') + '"><span>' + esc(lab) + '</span><b>' + esc(val) + '</b>' + (sub ? '<em>' + esc(sub) + '</em>' : '') + '</div>';
    }

    // MacView stchips: Total on hand, NIS will last, Waiting to be placed, Drying silos in use, Oldest batch.
    function renderTiles() {
        var $t = $('#shTiles');
        if (!$t.length) { return; }
        var snap = bagSnap(), by = itemsByArea(snap), tot = 0, bset = {}, bags = 0, oldest = null;
        Object.keys(by).forEach(function (l) {
            if (l === '') { return; }
            by[l].forEach(function (it) { tot += it.kg; bset[it.b.kernel_id] = 1; bags += it.bags.length; if (it.b.received_date && (!oldest || it.b.received_date < oldest)) { oldest = it.b.received_date; } });
        });
        siloItems().forEach(function (it) { tot += it.kg; bset[it.kernel_id] = 1; bags += it.bags.length; if (it.received_date && (!oldest || it.received_date < oldest)) { oldest = it.received_date; } });
        var nb = Object.keys(bset).length;
        var h = chip('Total on hand', fkg(tot), nb + (nb === 1 ? ' batch' : ' batches') + (bags ? ' · ' + bags + ' bags' : ''), 'grand');
        var c = state.cover;
        if (c && c.weeks != null) {
            var wk = Number(c.weeks);
            h += chip('NIS will last', wk.toFixed(1) + ' weeks', 'until about ' + fdate(c.until) + ' · ' + (c.working_days != null ? Number(c.working_days).toFixed(1) + ' working days at ' : '') + kg(c.kg_per_working_day, 0) + ' kg/day',
                'cover ' + (wk < 2 ? 'badc' : wk < 4 ? 'warnc' : 'goodc'));
        } else {
            h += chip('NIS will last', '–', c ? 'Set a daily cracking target (Kernel Pipeline Settings) or a cracking budget' : 'Not available', 'cover');
        }
        var wait = waitingRows(snap);
        var wKg = wait.reduce(function (s, r) { return s + r.kg; }, 0);
        h += chip('Waiting to be placed', fkg(wKg), wait.length + (wait.length === 1 ? ' batch' : ' batches'), wait.length ? 'warnc' : '');
        var silos = state.overview || [];
        var used = silos.filter(function (s) { return Number(s.filled_kg) > 0; }).length;
        h += chip('Drying silos in use', used + ' of ' + silos.length, '');
        if (oldest) { h += chip('Oldest batch', daysSince(oldest) + ' days', fdate(oldest)); }
        $t.html(h);
    }

    // Who may set a location's ideal and capacity (the cog): same right as Kernel Pipeline Settings.
    function canEditLevels() { return typeof window.hasAction === 'function' && !!window.hasAction('kernel_settings.edit'); }

    // "12,500" / "12 500" -> 12500; blank -> null; anything else -> NaN.
    function kgInput(v) {
        var t = String(v == null ? '' : v).replace(/[\s,]/g, '');
        if (t === '') { return null; }
        return /^\d+(\.\d+)?$/.test(t) ? Number(t) : NaN;
    }

    // The cog (MacView silo-gear): opens the Ideal / Capacity box on the card. code 'silos' = every drying silo.
    function gearBtn(code, name) {
        if (!canEditLevels()) { return ''; }
        return '<button type="button" class="silo-gear sh-levelgear' + (state.gear === code ? ' on' : '') + '" data-code="' + esc(code) + '" aria-expanded="' + (state.gear === code) + '"' +
            ' title="Ideal level and capacity for ' + esc(name) + '" aria-label="Ideal level and capacity for ' + esc(name) + '"><i class="fas fa-gear" aria-hidden="true"></i></button>';
    }

    function levelEditor(code, name, ideal, cap, perSilo) {
        if (state.gear !== code) { return ''; }
        var val = function (n) { return n > 0 ? esc(String(n)) : ''; };
        return '<div class="silo-edit" role="group" aria-label="' + esc(name) + ' levels"><div class="se-t">' + esc(name) + (perSilo ? ' <span class="muted">(each silo)</span>' : '') + '</div>' +
            '<label class="se-row"><span>Ideal (kg)</span><input type="text" inputmode="decimal" class="form-control form-control-sm" id="shLvIdeal" value="' + val(ideal) + '" placeholder="none"></label>' +
            '<label class="se-row"><span>Capacity (kg)</span><input type="text" inputmode="decimal" class="form-control form-control-sm" id="shLvCap" value="' + val(cap) + '" placeholder="' + (perSilo ? 'required' : 'none') + '"></label>' +
            '<div class="se-btns"><button type="button" class="btn btn-sm btn-primary sh-levelsave" data-code="' + esc(code) + '">Save</button>' +
            '<button type="button" class="btn btn-sm btn-outline-secondary sh-levelcancel">Cancel</button></div></div>';
    }

    // One location card (MacView stockVisual card()). Status follows MacSiloView.level:
    // green between ideal and capacity, amber just under ideal, red over capacity or well under ideal.
    function locCard(name, items, lv, opts) {
        var v = items.reduce(function (s, x) { return s + x.kg; }, 0), ideal = Number(lv.ideal) || 0, cap = Number(lv.cap) || 0;
        var level = MacSiloView.level(v, ideal, cap);
        var stt = level === 'over' ? '<div class="silo-st bad">Over capacity by ' + esc(fkg(v - cap)) + '</div>'
            : level === 'near' ? '<div class="silo-st warn">' + esc(fkg(ideal - v)) + ' below ideal</div>'
            : level === 'low' ? '<div class="silo-st bad">' + esc(fkg(ideal - v)) + ' below ideal</div>'
            : ideal > 0 ? '<div class="silo-st good">' + (cap > 0 ? 'Between ideal and capacity' : 'At or above ideal') + '</div>' : '';
        if (opts.retired) { stt += '<div class="silo-st warn">No longer used · move these bags out</div>'; }
        var nb = {}, nbags = 0;
        items.forEach(function (x) { nb[x.key] = 1; nbags += x.bagsN || 0; });
        var n = Object.keys(nb).length;
        var list = items.length ? items.map(function (x) {
            return '<li class="sb" data-sh-move="' + esc(opts.code == null ? '' : opts.code) + '" data-kernel="' + esc(x.key) + '" title="' + esc(x.title) + '">' +
                '<div class="sb-top"><b class="mono">' + esc(x.label) + '</b><span class="sb-kg">' + esc(fkg(x.kg)) + '</span></div>' +
                '<div class="sb-sub">' + x.subHtml + '</div></li>';
        }).join('') : '<li class="sb-empty">No batches here' + (opts.canMove ? ' · place one here' : '') + '</li>';
        return '<div class="silo-card' + (opts.retired ? ' is-retired' : '') + '"><div class="silo-head"><span class="silo-name">' + esc(name) + '</span>' + (opts.gear || '') + '</div>' +
            '<div class="silo-unit">' + siloSvg(v, ideal, cap, false) + '<div class="silo-det"><div class="silo-val">' + esc(fkg(v)) + '</div>' +
            '<div class="silo-sub">' + n + (n === 1 ? ' batch' : ' batches') + (nbags ? ' · ' + nbags + ' bags' : '') + '</div>' + stt + '</div></div>' +
            (opts.editor || '') +
            '<ul class="silo-batches">' + list + '</ul></div>';
    }

    function renderLocations() {
        var $l = $('#shLocations');
        if (!$l.length) { return; }
        var snap = bagSnap(), by = itemsByArea(snap), mv = typeof _giBags !== 'undefined' && _giBags.canMove && _giBags.canMove();
        var silos = state.overview || [], cap = 0, ideal = 0;
        silos.forEach(function (s) { cap += Number(s.capacity_kg) || 0; ideal += Number(s.ideal_kg) || 0; });
        var sitems = siloItems().sort(function (a, b) { return Number(a.silo) - Number(b.silo); }).map(function (x) {
            var d = daysSince(x.received_date);
            return { key: x.kernel_id, label: macBatchNo.format(x.batch_number || ''), kg: x.kg, bagsN: x.bags.length,
                title: macBatchNo.format(x.batch_number || '') + ' · ' + (x.grower || ''),
                subHtml: '<b class="sb-silo">Silo ' + esc(x.silo) + '</b> · ' + esc(x.grower || '') + (x.bags.length ? ' · ' + x.bags.length + (x.bags.length === 1 ? ' bag' : ' bags') : '') + (d != null ? ' · ' + d + 'd' : '') };
        });
        // The cog on Drying Silos sets every silo's ideal and capacity (the card shows their totals).
        var idealEach = silos.length ? Number(silos[0].ideal_kg) || 0 : 0, capEach = silos.length ? Number(silos[0].capacity_kg) || 0 : 0;
        var same = silos.every(function (s) { return (Number(s.ideal_kg) || 0) === idealEach && (Number(s.capacity_kg) || 0) === capEach; });
        var h = locCard('Drying Silos', sitems, { ideal: ideal, cap: cap }, { code: 'silos',
            gear: '<span class="sh-gears"><button type="button" class="silo-gear sh-dryjump" title="See each silo below">&darr;</button>' + (silos.length ? gearBtn('silos', 'Drying Silos') : '') + '</span>',
            editor: levelEditor('silos', 'Drying Silos', same ? idealEach : 0, same ? capEach : 0, true) });
        snap.areas.forEach(function (a) {
            var its = (by[a.code] || []).map(function (x) {
                var total = x.b.bags.length;
                return { key: x.b.kernel_id, label: macBatchNo.format(x.b.batch_number || ''), kg: x.kg, bagsN: x.bags.length,
                    title: macBatchNo.format(x.b.batch_number || '') + ' · ' + (x.b.grower_name || '') + (mv ? '\nClick to move it' : ''),
                    subHtml: esc(x.b.grower_name || '') + ' · ' + x.bags.length + (x.bags.length === 1 ? ' bag' : ' bags') + (x.bags.length < total ? ' of ' + total : '') + (x.days != null ? ' · ' + x.days + 'd' : '') };
            });
            if (a.retired) {
                // A retired place (Silo floor, 13 Dec 2026) shows only while bags are still tagged there.
                if (!its.length) { return; }
                h += locCard(a.label, its, { ideal: 0, cap: 0 }, { code: a.code, canMove: mv, retired: true });
                return;
            }
            var aIdeal = Number(a.ideal_kg) || 0, aCap = Number(a.capacity_kg) || 0;
            h += locCard(a.label, its, { ideal: aIdeal, cap: aCap }, { code: a.code, canMove: mv,
                gear: gearBtn(a.code, a.label), editor: levelEditor(a.code, a.label, aIdeal, aCap, false) });
        });
        $l.html(h);
    }

    // Save the cog's Ideal / Capacity: one storage area, or every drying silo ('silos').
    async function saveLevels(code, $btn) {
        var ideal = kgInput($('#shLvIdeal').val()), cap = kgInput($('#shLvCap').val());
        var fail = function (msg) { _common.showErrorToast(msg); };
        if ((ideal !== null && !(ideal > 0)) || (cap !== null && !(cap > 0))) { return fail('Type a number of kg more than 0, or leave it blank.'); }
        if (ideal !== null && cap !== null && ideal > cap) { return fail('The ideal level cannot be more than the capacity.'); }
        $btn.prop('disabled', true);
        var res;
        if (code === 'silos') {
            if (cap === null) { $btn.prop('disabled', false); return fail('Each drying silo needs a capacity.'); }
            res = { success: true };
            var silos = state.overview || [];
            for (var i = 0; i < silos.length && res.success !== false; i++) {
                var n = Number(silos[i].silo_number);
                res = await safe(dataFunctions.upsertSiloCapacity(n, cap)) || { success: false };
                if (res.success !== false) { res = await safe(dataFunctions.setSiloIdeal(n, ideal)) || { success: false }; }
            }
        } else {
            res = await dataFunctions.setNisStorageAreaLevels(code, ideal, cap);
        }
        if (!res || res.success === false) {
            $btn.prop('disabled', false);
            return fail((res && res.error) || 'Could not save the levels. Please try again.');
        }
        state.gear = null;
        _common.showSuccessToast('Levels saved');
        if (code === 'silos') { load(); } else if (typeof _giBags !== 'undefined') { _giBags.load(); }
    }

    // Batches with bags not placed anywhere yet, oldest first (MacView waitingPanel).
    function waitingRows(snap) {
        var by = itemsByArea(snap || bagSnap());
        return (by[''] || []).map(function (x) {
            return { b: x.b, kg: x.kg, bags: x.bags.length, days: x.days };
        });
    }

    function renderWaiting() {
        var $w = $('#shWaitCard');
        if (!$w.length) { return; }
        var snap = bagSnap(), rows = waitingRows(snap), shut = !!state.waitShut;
        var mv = typeof _giBags !== 'undefined' && _giBags.canMove && _giBags.canMove();
        var bags = rows.reduce(function (s, r) { return s + r.bags; }, 0), tkg = rows.reduce(function (s, r) { return s + r.kg; }, 0);
        var h = '<div class="exphead"><button type="button" class="exptog" id="shWaitToggle" aria-expanded="' + !shut + '">' + (shut ? '&#9656;' : '&#9662;') + ' <b>Waiting to be placed</b></button>' +
            '<span class="muted">' + (rows.length ? rows.length + (rows.length > 1 ? ' batches' : ' batch') + ' · ' + bags + ' bags · ' + esc(fkg(tkg)) : 'Nothing waiting') + '</span></div>';
        if (!shut) {
            if (rows.length) {
                h += '<div class="tablewrap"><table class="table exptable mb-0"><thead><tr><th>Batch #</th><th>Job</th><th>Supplier</th><th>Received</th><th class="text-end">Bags</th><th class="text-end">kg</th><th></th></tr></thead><tbody>' +
                    rows.map(function (r) {
                        return '<tr><td><span class="mac-codelink">' + esc(macBatchNo.format(r.b.batch_number || '')) + '</span></td><td>–</td><td>' + esc(r.b.grower_name || '') + '</td>' +
                            '<td>' + esc(fdate(r.b.received_date)) + (r.days >= 2 ? ' <span class="mac-pill mac-pill-warning">' + r.days + ' days</span>' : '') + '</td>' +
                            '<td class="text-end">' + esc(r.bags) + '</td><td class="text-end">' + esc(kg(r.kg)) + '</td>' +
                            '<td class="text-end">' + (mv ? '<button type="button" class="btn btn-sm btn-primary sh-place" data-kernel="' + esc(r.b.kernel_id) + '">Place &#9656;</button>' : '') + '</td></tr>';
                    }).join('') + '</tbody></table></div>';
            } else {
                h += '<div class="muted sh-pad">New deliveries appear here until their bags are placed in a silo, bin or store.</div>';
            }
        }
        $w.html(h);
    }

    // Open silo / Stop / + Add bags (Allocate bags) / Place: all go through our existing flows.
    function openAllocate(kernelId, siloNo) {
        if (kernelId && String(kernelId) !== String(state.batchId)) {
            state.batchId = kernelId;
            state.tally = null;
            loadTally().then(renderTally);
        }
        state.allocOpen = true;
        renderAllocate();
        applyAllocOpen();
        if (siloNo != null) {
            var $s = $('#siloAllocSilo');
            if ($s.find('option[value="' + Number(siloNo) + '"]:not(:disabled)').length) { $s.val(String(Number(siloNo))); }
        }
        showModal('shAllocModal');
    }

    function showModal(id) {
        var el = document.getElementById(id);
        if (!el || typeof bootstrap === 'undefined' || !bootstrap.Modal) { return; }
        bootstrap.Modal.getOrCreateInstance(el).show();
    }

    // ---- store records table (MacView "storage" table): one row per batch per place ----

    // Financial year runs April to March: Nov 2026 is YE2027 Q3.
    function fyLabel(ym) {
        var y = Number(ym.slice(0, 4)), m = Number(ym.slice(5, 7));
        var ye = m >= 4 ? y + 1 : y, q = Math.floor(((m + 8) % 12) / 3) + 1;
        return 'YE' + ye + ' Q' + q;
    }

    function recordRows() {
        var snap = bagSnap(), rows = [];
        var moistById = state.moistById || {};
        snap.batches.forEach(function (b) {
            var per = {};
            b.bags.forEach(function (x) {
                var l = x.loc || '';
                if (!l) { return; }
                var key = l === 'cracked' ? 'cracked' : l;
                (per[key] = per[key] || { kg: 0, n: 0 });
                per[key].kg += Number(x.left != null ? x.left : x.kg) || 0;
                per[key].n++;
            });
            Object.keys(per).forEach(function (l) {
                var place = l === 'cracked' ? 'Cracked' : l.indexOf('silo:') === 0 ? 'Silo ' + l.slice(5) : (_giBags.areaLabel ? _giBags.areaLabel(l) : l);
                rows.push({ kernel_id: b.kernel_id, code: l, lot: b.batch_number || '', grower: b.grower_name || '', location: place, kg: per[l].kg, bags: per[l].n,
                    date: String(b.received_date || '').slice(0, 10), moist: moistById[b.kernel_id] != null ? moistById[b.kernel_id] : null,
                    released: l === 'cracked', days: daysSince(b.received_date) });
            });
        });
        return rows;
    }

    function renderRecords() {
        var $b = $('#shRecBody');
        if (!$b.length) { return; }
        var yr = String($('#shRecYear').val() || 'all'), q = String($('#shRecSearch').val() || '').trim().toLowerCase();
        var all = recordRows();
        var years = {};
        all.forEach(function (r) { if (r.date) { years[r.date.slice(0, 4)] = 1; } });
        var $y = $('#shRecYear');
        var want = ['all'].concat(Object.keys(years).sort().reverse());
        if ($y.find('option').length !== want.length) {
            $y.html(want.map(function (y) { return '<option value="' + esc(y) + '"' + (y === yr ? ' selected' : '') + '>' + (y === 'all' ? 'All years' : esc(y)) + '</option>'; }).join(''));
        }
        var rows = all.filter(function (r) {
            if (yr !== 'all' && r.date.slice(0, 4) !== yr) { return false; }
            if (!q) { return true; }
            return (r.lot + ' ' + macBatchNo.format(r.lot) + ' ' + r.grower + ' ' + r.location).toLowerCase().indexOf(q) >= 0;
        });
        var dir = state.recAsc ? 1 : -1;
        rows.sort(function (a, b) { return (a.date < b.date ? -1 : a.date > b.date ? 1 : a.lot.localeCompare(b.lot)) * dir; });
        var inStore = rows.filter(function (r) { return !r.released; });
        var locs = {};
        inStore.forEach(function (r) { locs[r.location] = 1; });
        $('#shRecTot').html('<span>Lots in store: <b>' + esc(Object.keys(inStore.reduce(function (o, r) { o[r.kernel_id] = 1; return o; }, {})).length) + '</b></span>' +
            '<span>kg in store: <b>' + esc(fkg(inStore.reduce(function (s, r) { return s + r.kg; }, 0))) + '</b></span>' +
            '<span>Locations in use: <b>' + esc(Object.keys(locs).length) + '</b></span>');
        $('#shRecSortArrow').html(state.recAsc ? '&#9652;' : '&#9662;');
        if (!rows.length) { $b.html('<tr><td colspan="11" class="text-muted text-center">Nothing in store matches.</td></tr>'); return; }
        var mv = typeof _giBags !== 'undefined' && _giBags.canMove && _giBags.canMove();
        var h = '', cur = null;
        rows.forEach(function (r) {
            var ym = r.date ? r.date.slice(0, 7) : '';
            if (ym !== cur) {
                cur = ym;
                var g = rows.filter(function (x) { return (x.date ? x.date.slice(0, 7) : '') === ym; });
                var label = ym ? parseDateStr(ym + '-01').toLocaleDateString('en-ZA', { month: 'long', year: 'numeric' }) : 'No date';
                h += '<tr class="mrow"><td><b>' + esc(label) + '</b>' + (ym ? '<span>' + esc(fyLabel(ym)) + '</span>' : '') + '</td><td></td><td></td>' +
                    '<td class="text-end">' + esc(kg(g.reduce(function (s, x) { return s + x.kg; }, 0))) + '</td><td colspan="7"></td></tr>';
            }
            var editable = mv && !r.released && r.code.indexOf('silo:') !== 0;
            h += '<tr><td class="mono">–</td><td><span class="mac-codelink">' + esc(macBatchNo.format(r.lot)) + '</span></td><td>' + esc(r.location) + '</td>' +
                '<td class="text-end">' + esc(kg(r.kg)) + '</td><td>' + esc(fdate(r.date)) + '</td>' +
                '<td class="text-end">' + (r.moist == null ? '–' : esc(Number(r.moist).toFixed(2))) + '</td>' +
                '<td>–</td><td class="text-end">–</td><td class="text-end">' + (r.days == null ? '–' : esc(r.days)) + '</td>' +
                '<td>' + (r.released ? '<span class="mac-pill mac-pill-neutral">Released</span>' : '<span class="mac-pill mac-pill-success">In store</span>') + '</td>' +
                '<td class="text-end">' + (editable ? '<button type="button" class="btn btn-link btn-sm sh-rec-edit" data-code="' + esc(r.code) + '" data-kernel="' + esc(r.kernel_id) + '">Edit</button>' : '') + '</td></tr>';
        });
        $b.html(h);
    }

    // Moisture in, per batch: the intake moisture result (get_supplier_performance), loaded once.
    function loadMoisture() {
        if (state.moistLoaded || !dataFunctions.getSupplierPerformance) { return; }
        state.moistLoaded = true;
        var snap = bagSnap(), from = null;
        snap.batches.forEach(function (b) { var d = String(b.received_date || '').slice(0, 10); if (d && (!from || d < from)) { from = d; } });
        if (!from) { state.moistLoaded = false; return; }
        dataFunctions.getSupplierPerformance(from, todayStr()).then(function (r) {
            var byBatch = {};
            (r && Array.isArray(r.deliveries) ? r.deliveries : []).forEach(function (d) {
                var k = String(d.batch || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
                if (k && d.moisture != null && byBatch[k] == null) { byBatch[k] = Number(d.moisture); }
            });
            var m = {};
            bagSnap().batches.forEach(function (b) {
                var k = String(b.batch_number || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
                if (byBatch[k] != null) { m[b.kernel_id] = byBatch[k]; }
            });
            state.moistById = m;
            renderRecords();
        }, function () { /* moisture stays a dash */ });
    }

    // Stores, waiting list and records after the bags (re)load.
    function renderBags() {
        renderTiles();
        renderLocations();
        renderWaiting();
        renderRecords();
        if (typeof _giBags !== 'undefined' && _giBags.renderMoves) { _giBags.renderMoves(); }
        loadMoisture();
    }

    // CSV: the store records shown (MacView Download CSV), then the silos.
    function exportCsv() {
        var rows = recordRows().map(function (r) {
            return { lot: macBatchNo.format(r.lot), grower: r.grower, location: r.location, kg: Math.round(r.kg * 100) / 100, bags: r.bags,
                date: r.date, moist: r.moist == null ? '' : r.moist, days: r.days == null ? '' : r.days, status: r.released ? 'Released' : 'In store' };
        });
        if (typeof exportUtils === 'undefined' || !exportUtils.exportToCSV) { Swal.fire('Error', 'Export utility not available', 'error'); return; }
        exportUtils.exportToCSV(rows, 'stockholding', [
            { key: 'lot', label: 'Lot' }, { key: 'grower', label: 'Supplier' }, { key: 'location', label: 'Location' }, { key: 'kg', label: 'kg' },
            { key: 'bags', label: 'Bags' }, { key: 'date', label: 'Date in' }, { key: 'moist', label: 'Moist. in %' }, { key: 'days', label: 'Days' }, { key: 'status', label: 'Status' }
        ]);
    }

    // Ideal level (MacView DRY().ideal, round 4): Ready between ideal and capacity.
    function idealStatus(filled, ideal, cap) {
        if (!(ideal > 0)) return null;
        if (!(filled > 0)) return { cls: 'empty', text: 'Empty' };
        if (cap > 0 && filled > cap) return { cls: 'over', text: 'Over by ' + kg(filled - cap, 0) + ' kg' };
        if (filled < ideal) return { cls: 'short', text: kg(ideal - filled, 0) + ' kg to ideal' };
        return { cls: 'ready', text: 'Ready' };
    }

    function notSetUpHtml() {
        return '<div class="alert alert-warning">Silo Allocation isn\'t set up on this database yet.</div>';
    }

    // ------------------------------------------------------------------
    // Loading.
    // ------------------------------------------------------------------

    function safe(p) {
        return p.catch(function (e) { return { success: false, error: (e && e.message) ? String(e.message) : String(e) }; });
    }

    function load() {
        return Promise.all([
            safe(dataFunctions.getSiloOverview()),
            safe(dataFunctions.getSiloAllocationBatches()),
            safe(dataFunctions.getSiloRuns(50)),
            loadPeriodRuns(),
            safe(dataFunctions.getKernelPipelineConfig())
        ]).then(function (res) {
            // Daily cracking target (Kernel Pipeline Settings, migration 20261013110000); whole kg or not set.
            var st = res[4] && res[4].settings ? res[4].settings : {};
            var tg = parseFloat(st.daily_cracking_target_kg);
            state.crackTarget = isFinite(tg) && tg > 0 ? tg : null;
            state.overview = (isOk(res[0]) && Array.isArray(res[0].silos)) ? res[0].silos : null;
            state.batches = (isOk(res[1]) && Array.isArray(res[1].batches)) ? sortBatchesOldestFirst(res[1].batches) : null;
            state.runs = (isOk(res[2]) && Array.isArray(res[2].runs)) ? res[2].runs : null;
            if (state.overview === null || state.batches === null || state.runs === null) {
                setNotice(notSetUpHtml());
            } else {
                setNotice('');
            }
            pickBatch();
            loadCover();
            return loadTally();
        }).then(render);
    }

    // Runs in the picked day / week. Database without migration 20261029090000: the last 500 runs,
    // filtered here, so recent weeks still work.
    function loadPeriodRuns() {
        var period = periodRange();
        var range = chartRange();
        var key = state.period.mode + ':' + period.from;
        function keep(runs) {
            // Ignore a late answer for a period that is no longer picked.
            var now = periodRange();
            if (state.period.mode + ':' + now.from !== key) { return; }
            state.chartRuns = runs;
            state.periodRuns = runs === null ? null : runs.filter(function (run) {
                var d = localDate(run.closed_at || run.opened_at);
                return d >= period.from && d <= period.to;
            });
        }
        // Company calendar for the chart range (best-effort: without it, Monday-Friday count as working days).
        var calKey = range.from + ':' + range.to;
        var cal = state.calKey === calKey ? Promise.resolve() : safe(dataFunctions.getCompanyCalendar(range.from, range.to)).then(function (c) {
            state.calDays = c && Array.isArray(c.days) ? c.days : null;
            state.calKey = c && Array.isArray(c.days) ? calKey : null;
        });
        return cal.then(function () { return safe(dataFunctions.getSiloRunsBetween(range.from, range.to)); }).then(function (r) {
            if (isOk(r) && Array.isArray(r.runs)) { keep(r.runs); return; }
            console.warn('[Silo Allocation] get_silo_runs_between unavailable, filtering recent runs:', errText(r, ''));
            return safe(dataFunctions.getSiloRuns(500)).then(function (r2) {
                if (!isOk(r2) || !Array.isArray(r2.runs)) { keep(null); return; }
                keep(r2.runs.filter(function (run) {
                    var d = run.closed_at ? localDate(run.closed_at) : '';
                    return d && d >= range.from && d <= range.to;
                }));
            });
        });
    }

    function reloadPeriod() {
        syncPeriodControls();
        return loadPeriodRuns().then(renderRuns);
    }

    function loadTally() {
        var batch = currentBatch();
        if (!batch) { state.tally = null; return Promise.resolve(); }
        var wanted = batch.kernel_id;
        return safe(dataFunctions.getPresizerTally(wanted)).then(function (r) {
            // Ignore a late answer for a batch that is no longer selected.
            if (String(state.batchId) !== String(wanted)) { return; }
            state.tally = (isOk(r) && Array.isArray(r.groups)) ? r : null;
        });
    }

    // Keep the chosen batch if it is still listed; otherwise the first batch with bags to allocate.
    function pickBatch() {
        var list = state.batches || [];
        if (currentBatch()) { return; }
        state.batchId = null;
        for (var i = 0; i < list.length; i++) {
            if (unallocated(list[i]).length) { state.batchId = list[i].kernel_id; return; }
        }
        if (list.length) { state.batchId = list[0].kernel_id; }
    }

    // ------------------------------------------------------------------
    // Rendering.
    // ------------------------------------------------------------------

    function render() {
        renderTiles();
        renderLocations();
        renderAllocate();
        renderTally();
        renderSilos();
        renderRuns();
        startTicker();
    }

    // Folded: Allocate bags shows only its one-line summary, and the pre-sizer tally (part of
    // allocating) folds away with it.
    function applyAllocOpen() {
        var open = !!state.allocOpen;
        $('#siloAllocToggle').closest('.card').toggleClass('is-open', open);
        $('#siloAllocToggle').attr('aria-expanded', open ? 'true' : 'false');
        $('#siloAllocToggleLabel').text(open ? 'Hide' : 'Show');
        $('#siloAllocBody').toggleClass('d-none', !open);
        renderTally();
    }

    // Silo choices for the selected batch: empty or already holding THIS batch are selectable,
    // silos holding another batch are listed but disabled. Selectable ones come first.
    function siloOptions(batch) {
        var opts = (state.overview || []).map(function (s) {
            var cap = Number(s.capacity_kg || 0), filled = Number(s.filled_kg || 0);
            var free = Math.max(0, cap - filled);
            // A silo may be filled past capacity (migration 20261027120000): say how far over.
            var room = (cap > 0 && filled > cap) ? 'full, ' + kg(filled - cap, 0) + ' kg over' : kg(free, 0) + ' kg free';
            var contents = s.contents || [];
            var mine = contents.filter(function (c) { return String(c.kernel_id) === String(batch.kernel_id); })[0];
            var other = contents.filter(function (c) { return String(c.kernel_id) !== String(batch.kernel_id); })[0];
            var label, ok = true;
            if (other) {
                ok = false;
                label = 'Silo ' + s.silo_number + ' · holds ' + macBatchNo.format(other.batch_number) + ' — other batch, can’t mix';
            } else if (mine) {
                label = 'Silo ' + s.silo_number + ' · already holds ' + macBatchNo.format(mine.batch_number) + ' · ' + room;
            } else {
                label = 'Silo ' + s.silo_number + ' · empty · ' + kg(free, 0) + ' kg free';
            }
            return { no: s.silo_number, label: label, ok: ok, free: free };
        });
        // Array.prototype.sort is stable in current browsers; selectable first, then by silo number.
        opts.sort(function (a, b) {
            if (a.ok !== b.ok) { return a.ok ? -1 : 1; }
            return Number(a.no) - Number(b.no);
        });
        return opts;
    }

    function renderAllocate() {
        var $body = $('#siloAllocBody');
        var $count = $('#siloAllocCount').text('');
        if (state.batches === null) {
            $body.html('<div class="text-muted">Unavailable until Silo Allocation is set up.</div>');
            return;
        }
        if (!state.batches.length) {
            $count.text('No bags waiting to allocate');
            $body.html('<div class="text-muted">No released deliveries are waiting. Bags appear here after a New Delivery is released to production.</div>');
            return;
        }
        var batch = currentBatch();
        var un = unallocated(batch);
        $count.text(batchLabel(batch) + ' — ' + (un.length
            ? un.length + ' of ' + (batch.bags || []).length + ' bags still to allocate'
            : 'all bags allocated'));

        var h = '<div class="mb-3"><label for="siloBatchSel" class="form-label">Batch</label>' +
            '<select class="form-select" id="siloBatchSel">';
        // Two groups: batches with bags still to allocate, then batches already all in a silo.
        function opt(b) {
            var hint = batchHint(b);
            return '<option value="' + esc(b.kernel_id) + '"' +
                (String(b.kernel_id) === String(state.batchId) ? ' selected' : '') + '>' +
                esc(batchLabel(b) + (hint ? ' — ' + hint : '')) + '</option>';
        }
        var waiting = state.batches.filter(function (b) { return unallocated(b).length > 0; });
        var done = state.batches.filter(function (b) { return unallocated(b).length === 0; });
        if (waiting.length) { h += '<optgroup label="Still to allocate">' + waiting.map(opt).join('') + '</optgroup>'; }
        if (done.length) { h += '<optgroup label="All bags in a silo">' + done.map(opt).join('') + '</optgroup>'; }
        h += '</select></div>';

        var where = batchSpread()[String(batch.kernel_id)];
        if (where && where.silos.length) {
            h += '<div class="silo-where-strip mb-3"><span class="small fw-semibold">This batch is already in</span>';
            where.silos.forEach(function (no) { h += '<span class="silo-where-chip">Silo ' + esc(no) + '</span>'; });
            h += '<span class="small text-muted">· ' + esc(kg(where.kg, 0)) + ' kg</span></div>';
        }

        var pvMissing = un.length > 0 && batch.pv_missing === true;
        if (pvMissing) {
            h += '<div class="alert alert-warning py-2 mb-3" role="status"><i class="fas fa-flask me-1" aria-hidden="true"></i>' +
                '<strong>PV not tested yet.</strong> This batch cannot go into a silo until its PV is entered ' +
                '(Find a batch &gt; Samples, or Lab results on Receiving).</div>';
        }
        if (un.length) {
            // Bags as tiles in columns, so a whole delivery fits on one screen. An estimated bag gets a
            // "Real kg" box: typing a weight ticks the bag and prefills the weigh dialog.
            h += '<div class="silo-bag-head"><div class="form-check mb-0">' +
                '<input type="checkbox" class="form-check-input" id="siloSelAll">' +
                '<label class="form-check-label" for="siloSelAll">Select all ' + esc(un.length) + ' bags</label></div></div>';
            h += '<div class="silo-bag-grid mb-3">';
            un.forEach(function (b) {
                var id = 'siloBag' + esc(b.no);
                var real = state.realKg[realKey(batch, b.no)];
                h += '<div class="silo-bag-tile' + (b.estimated ? ' is-est' : '') + '">' +
                    '<div class="silo-bag-tile-top"><input type="checkbox" class="form-check-input silo-bag-sel" id="' + id +
                    '" value="' + esc(b.no) + '" data-kg="' + esc(Number(b.weight_kg) || 0) + '">' +
                    '<label for="' + id + '" class="silo-bag-no">Bag ' + esc(b.no) + '</label>' +
                    (b.estimated
                        ? '<span class="silo-est ms-auto" title="Estimated at New delivery: weigh it as it goes in">' + esc(kg(b.weight_kg)) + ' <span class="badge silo-est-badge">est.</span></span>'
                        : '<span class="ms-auto">' + esc(kg(b.weight_kg)) + '</span>') + '</div>' +
                    // Every bag can be weighed as it goes in. A bag "weighed at intake" may really carry the
                    // supplier's figure (booked before estimates existed), so it can be re-weighed too.
                    '<input type="text" inputmode="decimal" class="form-control form-control-sm text-end js-kg-input silo-bag-real' +
                        (b.estimated ? '' : ' is-reweigh') + '" data-no="' + esc(b.no) + '" placeholder="' + (b.estimated ? 'Real kg' : 'Re-weigh kg') +
                        '" aria-label="' + (b.estimated ? 'Real weight' : 'New weight') + ', bag ' + esc(b.no) + '"' +
                        (b.estimated ? '' : ' title="Weighed at intake. Only type a weight if you weighed this bag again."') +
                        ' value="' + (real ? esc(kg(real)) : '') + '">' +
                    '</div>';
            });
            h += '</div>';
            var opts = siloOptions(batch);
            var firstOk = opts.filter(function (o) { return o.ok; })[0];
            h += '<div class="silo-alloc-row"><label for="siloAllocSilo" class="form-label mb-0">Into silo</label>' +
                '<select class="form-select" id="siloAllocSilo">';
            opts.forEach(function (o) {
                h += '<option value="' + esc(o.no) + '"' + (o.ok ? '' : ' disabled') +
                    (firstOk && firstOk.no === o.no ? ' selected' : '') + '>' + esc(o.label) + '</option>';
            });
            h += '</select><button type="button" class="btn btn-primary" id="siloAllocBtn"' + (pvMissing ? ' disabled data-pv-missing="1"' : '') + '>Allocate selected</button></div>';
            h += '<div class="small text-muted mt-2">A silo only takes one batch. Silos holding a different batch are greyed out until they are cracked empty.</div>';
            h += '<div id="siloAllocMsg" class="mt-2"></div>';
        } else {
            h += '<div class="alert alert-success mb-0">All bags allocated.</div>';
        }

        var allocated = (batch.bags || []).filter(function (b) { return b.silo_number != null; });
        if (allocated.length) {
            var allocKg = allocated.reduce(function (s, b) { return s + (Number(b.weight_kg) || 0); }, 0);
            h += '<details class="mt-3 silo-allocated"' + (state.allocatedOpen ? ' open' : '') + '><summary class="small text-muted">' +
                'Allocated: ' + esc(allocated.length) + ' bag' + (allocated.length === 1 ? '' : 's') + ' · ' + esc(kg(allocKg)) + ' kg' +
                '</summary><ul class="list-unstyled mb-0 mt-1 small">';
            allocated.forEach(function (b) {
                // Only bags still sitting in a silo can be undone; cracked ones are history.
                var undo = (b.status === 'in_silo')
                    ? ' <a href="#" class="silo-undo ms-2" data-no="' + esc(b.no) + '">Undo</a>' : '';
                h += '<li>bag ' + esc(b.no) + ' → silo ' + esc(b.silo_number) + ' · ' +
                    esc(kg(b.weight_kg)) + ' kg' + undo + '</li>';
            });
            h += '</ul></details>';
        }
        $body.html(h);
        updateAllocBtn();
    }

    function realKey(batch, no) {
        return String(batch && batch.kernel_id) + ':' + String(no);
    }

    // Typing a real weight on a tile remembers it and ticks the bag; clearing it forgets it.
    function onRealKgInput() {
        var batch = currentBatch(), $in = $(this), no = $in.attr('data-no');
        var raw = String($in.val() || '').trim(), v = _common.parseKg(raw);
        $in.toggleClass('is-invalid', raw !== '' && !(v > 0));
        if (v > 0) {
            state.realKg[realKey(batch, no)] = v;
            $in.closest('.silo-bag-tile').find('.silo-bag-sel').prop('checked', true);
        } else {
            delete state.realKg[realKey(batch, no)];
        }
        updateAllocBtn();
    }

    // "Allocate selected (4 bags · 98.60 kg)"
    function updateAllocBtn() {
        var $btn = $('#siloAllocBtn');
        if (!$btn.length) { return; }
        var n = 0, total = 0, batch = currentBatch();
        $('#siloAllocBody .silo-bag-sel:checked').each(function () {
            n++;
            total += state.realKg[realKey(batch, this.value)] || Number($(this).attr('data-kg')) || 0;
        });
        if ($btn.attr('data-pv-missing') === '1') { $btn.text('PV not tested yet'); return; }
        $btn.text(n ? 'Allocate selected (' + n + ' bag' + (n === 1 ? '' : 's') + ' · ' + kg(total) + ' kg)' : 'Allocate selected');
    }

    function renderTally() {
        var $card = $('#siloTallyCard');
        var batch = currentBatch();
        if (state.batches === null || !batch || !state.allocOpen) { $card.addClass('d-none'); return; }
        $card.removeClass('d-none');
        $('#siloTallyTitle').text('Pre-sizer tally · ' + macBatchNo.format(batch.batch_number || ''));
        var open = !!state.tallyOpen;
        $card.toggleClass('is-open', open);
        $('#siloTallyToggle').attr('aria-expanded', open ? 'true' : 'false');
        $('#siloTallyToggleLabel').text(open ? 'Hide' : 'Show');
        var $body = $('#siloTallyBody').toggleClass('d-none', !open);
        var t = state.tally;
        $('#siloTallySummary').text(t
            ? kg(Number(t.total_removed_kg) || 0) + ' kg removed so far' +
                ((t.waiting_bag_nos || []).length ? ' · ' + t.waiting_bag_nos.length + ' bag' + (t.waiting_bag_nos.length === 1 ? '' : 's') + ' still waiting' : '')
            : '');
        if (!t) {
            $body.html('<div class="text-muted">Unavailable until Silo Allocation is set up.</div>');
            return;
        }
        var groups = t.groups || [];
        var waiting = t.waiting_bag_nos || [];
        var h = '<div class="table-responsive"><table class="table align-middle mb-0"><thead><tr>' +
            '<th class="silo-col">When</th><th class="silo-col">Silo</th><th class="silo-col">Bags</th>' +
            '<th class="silo-col text-end">Bag kg</th><th class="silo-col text-end">Removed kg</th></tr></thead><tbody>';
        groups.forEach(function (g) {
            h += '<tr><td class="silo-col">' + esc(fmtWhen(g.allocated_at)) + '</td><td class="silo-col">Silo ' +
                esc(g.silo_number) + '</td><td>' + esc(bagRanges(g.bag_nos)) + '</td><td class="text-end">' +
                esc(kg(g.bag_kg)) + '</td><td class="text-end">' + esc(kg(g.removed_kg)) + '</td></tr>';
        });
        if (!groups.length) {
            h += '<tr><td colspan="5" class="text-muted">Nothing allocated yet.</td></tr>';
        }
        if (waiting.length) {
            h += '<tr><td colspan="5" class="text-muted small">' + (waiting.length === 1 ? 'Bag ' : 'Bags ') +
                esc(bagRanges(waiting)) + ' still waiting</td></tr>';
        }
        var totalBag = Number(t.total_bag_kg) || 0, totalRem = Number(t.total_removed_kg) || 0;
        var pct = totalBag > 0 ? ' <span class="text-muted fw-normal">(' + (totalRem / totalBag * 100).toFixed(1) + '%)</span>' : '';
        h += '<tr class="fw-bold"><td colspan="3">Batch total so far</td><td class="text-end">' + esc(kg(totalBag)) +
            '</td><td class="text-end">' + esc(kg(totalRem)) + pct + '</td></tr>';
        h += '</tbody></table></div>';
        h += '<div class="small text-muted mt-2">“Release to production” no longer asks for pre-sizer. ' +
            'Once the last bag is in, this total is the batch’s removed pre-sizer figure on the job card and batch history.</div>';
        $body.html(h);
    }

    // Drying silos card (MacView dryPanel): totals line, then one cell per silo with its tank,
    // Open silo / Cracking timer + Stop + Opened by mistake, + Add bags and the batches in it.
    // Clicking a batch in a silo highlights every silo that batch is in (our "Show a batch").
    function renderSilos() {
        var $grid = $('#siloGrid');
        if (state.overview === null) {
            $grid.html('<div class="text-muted">Unavailable until Silo Allocation is set up.</div>');
            $('#shDrySub, #shDryTot').empty();
            return;
        }
        var spread = batchSpread();
        if (state.pickedKernel && !spread[state.pickedKernel]) { state.pickedKernel = null; }
        var picked = state.pickedKernel;
        var silos = state.overview, n = silos.length, capEach = n ? Number(silos[0].capacity_kg || 0) : 0, idealEach = n ? Number(silos[0].ideal_kg || 0) : 0;
        var same = silos.every(function (s) { return Number(s.capacity_kg || 0) === capEach && Number(s.ideal_kg || 0) === idealEach; });
        $('#shDrySub').text(n + ' silos' + (same ? (idealEach ? ' · ideal ' + fkg(idealEach) : '') + ' · capacity ' + fkg(capEach) + ' each' : ' · ideal and capacity per silo'));
        $('#shDryTot').html(MacSiloView.totalsHtml(silos) +
            (picked ? '<span class="sh-picked">Showing ' + esc(macBatchNo.format(spread[picked].batch_number)) + ' · in ' + spread[picked].silos.length +
                (spread[picked].silos.length === 1 ? ' silo' : ' silos') + ' <button type="button" class="btn btn-link btn-sm p-0 silo-batch-chip" data-kernel="">Show all</button></span>' : ''));
        var h = silos.map(function (s) { return MacSiloView.cell(s, { picked: picked, addBags: true, supplierOf: supplierOf }); }).join('');
        $grid.html(h || '<div class="text-muted">No silos configured.</div>');
    }

    // Reflect state.period in the picker controls.
    function syncPeriodControls() {
        var week = state.period.mode === 'week';
        var month = state.period.mode === 'month';
        var range = periodRange(), today = todayStr();
        $('.silo-period-mode').each(function () {
            var on = $(this).attr('data-mode') === state.period.mode;
            $(this).toggleClass('active', on).attr('aria-pressed', on ? 'true' : 'false');
        });
        $('#siloPeriodDate').attr('max', today).val(state.period.anchor || today);
        $('#siloPeriodToday').text(month ? 'This month' : week ? 'This week' : 'Today');
        $('#siloPeriodNext').prop('disabled', range.to >= today);
        $('#siloPeriodLabel').text(month
            ? parseDateStr(range.from).toLocaleDateString('en-ZA', { month: 'long', year: 'numeric' })
            : week
            ? 'Week of ' + fmtDay(range.from) + ' – ' + fmtDay(range.to)
            : fmtDay(range.from) + (range.from === today ? ' (today)' : ''));
    }

    function runTotals(runs) {
        var t = { kg: 0, min: 0, runs: 0, emptied: 0, down: 0 };
        (runs || []).forEach(function (r) {
            t.kg += Number(r.volume_kg) || 0;
            t.down += Number(r.downtime_minutes) || 0;
            t.min += Number(r.minutes) || 0;
            t.runs += 1;
            if (r.left_kg == null || Number(r.left_kg) === 0) { t.emptied += 1; }
        });
        t.kgh = t.min > 0 ? t.kg / (t.min / 60) : null;
        return t;
    }

    // Downtime cell for the Cracking log: "45 min" with the reason as a tooltip, or a dash.
    function downCell(minutes, reason) {
        var m = Number(minutes) || 0;
        if (m <= 0) { return '<span class="text-muted">&mdash;</span>'; }
        return '<span' + (reason ? ' title="' + esc(reason) + '"' : '') + '>' + esc(fmtDuration(m)) +
            (reason ? ' <i class="fas fa-circle-info text-muted" aria-hidden="true"></i>' : '') + '</span>';
    }

    // Two optional fields shared by Stop cracking and Edit times. Ids get a prefix per dialog.
    function downtimeFieldsHtml(prefix, minutes, reason) {
        return '<div class="row g-3 text-start mt-1">' +
            '<div class="col-5"><label for="' + prefix + 'DownMin" class="form-label fw-semibold">Downtime (minutes)</label>' +
            '<input type="number" min="0" max="1440" step="1" inputmode="numeric" id="' + prefix + 'DownMin" class="form-control"' +
            ' placeholder="0" value="' + (Number(minutes) > 0 ? esc(String(minutes)) : '') + '"></div>' +
            '<div class="col-7"><label for="' + prefix + 'DownWhy" class="form-label fw-semibold">Reason <span class="text-muted fw-normal">(optional)</span></label>' +
            '<input type="text" maxlength="200" id="' + prefix + 'DownWhy" class="form-control" placeholder="e.g. Blocked chute, power cut"' +
            ' value="' + esc(reason || '') + '"></div></div>';
    }

    // Reads the two fields: { minutes, reason } or { error }.
    function readDowntime(prefix, ranMinutes) {
        var raw = String($('#' + prefix + 'DownMin').val() || '').trim();
        var m = raw === '' ? 0 : Number(raw);
        if (!isFinite(m) || m < 0 || Math.round(m) !== m) { return { error: 'Downtime must be whole minutes, 0 or more.' }; }
        if (isFinite(ranMinutes) && ranMinutes > 0 && m > Math.ceil(ranMinutes)) {
            return { error: 'Downtime can\u2019t be longer than the run (' + fmtDuration(ranMinutes) + ').' };
        }
        return { minutes: m, reason: String($('#' + prefix + 'DownWhy').val() || '').trim() };
    }

    // kg cracked per day (closed runs, SA day of the stop time).
    function kgByDay(runs) {
        var out = {};
        (runs || []).forEach(function (r) {
            if (!r.closed_at) { return; }
            var d = localDate(r.closed_at);
            out[d] = (out[d] || 0) + (Number(r.volume_kg) || 0);
        });
        return out;
    }

    // Target per day over the chart range: daily target x the day's working value (company calendar;
    // "no cracking" days count 0). Empty when no daily target is set.
    function targetByDay() {
        var range = chartRange(), out = {};
        if (!state.crackTarget) { return out; }
        var work = MacTargetChart.workMap(state.calDays, range.from, range.to, { noCrackingIsOff: true });
        Object.keys(work).forEach(function (d) { out[d] = state.crackTarget * work[d]; });
        return out;
    }

    // MacView's Cracking card: three tiles against the target, our run totals, then daily bars with a target line.
    function renderPeriodTotals() {
        var $tot = $('#siloPeriodTotals'), $days = $('#siloPeriodDays');
        if (state.periodRuns === null) {
            $tot.html('');
            $days.addClass('d-none').html('');
            return;
        }
        var M = MacTargetChart;
        var t = runTotals(state.periodRuns);
        var period = periodRange(), range = chartRange(), today = todayStr();
        var tgDay = targetByDay();
        var byDay = kgByDay(state.chartRuns);
        var work = M.workMap(state.calDays, range.from, range.to, { noCrackingIsOff: true });
        var end = period.to > today ? today : period.to;
        var wdSoFar = period.from <= end ? M.sumWork(work, period.from, end) : 0;
        var wdAll = M.sumWork(work, period.from, period.to);
        var periodTarget = 0, d;
        for (d = period.from; d <= period.to; d = addDaysStr(d, 1)) { periodTarget += tgDay[d] || 0; }
        var hit = M.daysOnTarget(byDay, tgDay, period.from, period.to, today);
        var tiles;
        if (state.crackTarget) {
            var pct = periodTarget > 0 ? t.kg / periodTarget * 100 : null;
            tiles = [
                { label: 'Cracked in period', value: kg(t.kg) + ' kg', pct: pct,
                    subHtml: periodTarget > 0
                        ? 'Target ' + esc(kg(periodTarget)) + ' kg · <b class="' + M.pctClass(pct) + '">' + esc(Math.round(pct)) + '%</b> · ' + esc(wdAll) + ' working day' + (wdAll === 1 ? '' : 's')
                        : 'No working days in this period' },
                { label: 'Average per working day', value: kg(wdSoFar ? t.kg / wdSoFar : 0) + ' kg', sub: 'Target ' + kg(state.crackTarget) + ' kg per day' },
                { label: 'Days on target', value: hit.hit + ' of ' + hit.of, sub: 'working days at or above the daily target' }
            ];
        } else {
            tiles = [
                { label: 'Cracked in period', value: kg(t.kg) + ' kg', sub: 'No daily target set (Kernel Pipeline Settings)' },
                { label: 'Average per working day', value: kg(wdSoFar ? t.kg / wdSoFar : 0) + ' kg', sub: wdSoFar + ' working day(s) so far' }
            ];
        }
        $tot.html(M.tilesHtml(tiles) +
            '<div class="silo-period-totals-row">' +
            '<div class="silo-period-total"><span>Cracking time</span><strong>' + esc(fmtDuration(t.min)) + '</strong></div>' +
            '<div class="silo-period-total"><span>Average kg / hour</span><strong>' + (t.kgh == null ? '&mdash;' : esc(kg(t.kgh))) + '</strong></div>' +
            '<div class="silo-period-total"><span>Silo runs</span><strong>' + esc(t.runs) + '</strong><small>' + esc(t.emptied) + ' emptied</small></div>' +
            '<div class="silo-period-total"><span>Downtime</span><strong>' + (t.down > 0 ? esc(fmtDuration(t.down)) : 'None') + '</strong></div></div>');
        // Daily bars over the chart range (a picked day shows its week); click a bar to see that day.
        var bars = M.buckets(range.from, range.to, today).map(function (bk) {
            var v = byDay[bk.from] || 0, tg = tgDay[bk.from] || 0;
            var label = state.period.mode === 'month' ? String(parseDateStr(bk.from).getDate()) : fmtDay(bk.from).split(' ').slice(0, 2).join(' ');
            return {
                from: bk.from, to: bk.to, daily: true,
                today: state.period.mode === 'day' ? bk.from === period.from : bk.today,
                value: bk.from > today ? 0 : v, target: tg, label: label, dayAttr: bk.from,
                title: fmtDay(bk.from) + ': ' + kg(v) + ' kg' + (tg ? ' · target ' + kg(tg) + ' kg' : ' · no target (not a cracking day)')
            };
        });
        $days.removeClass('d-none').html(M.chartHtml(bars, {
            title: state.period.mode === 'month' ? 'Each day this month' : 'Each day this week',
            legend: state.crackTarget
                ? 'Target ' + kg(state.crackTarget) + ' kg per working day' + (state.calDays ? ' (company calendar)' : ' (Mon–Fri: calendar unavailable)')
                : 'No daily target set',
            fmt: function (v) { return kg(v, 0); }, barClass: 'silo-chart-day'
        }));
    }

    function renderRuns() {
        var $body = $('#siloRunsBody');
        var $sum = $('#siloTodaySummary').text('');
        syncPeriodControls();
        renderPeriodTotals();
        if (state.runs === null) {
            $body.html('<tr><td colspan="10" class="text-muted">Unavailable until Silo Allocation is set up.</td></tr>');
            return;
        }
        var today = todayStr(), totalKg = 0, totalMin = 0, any = false;
        state.runs.forEach(function (r) {
            if (r.closed_at && localDate(r.closed_at) === today) {
                any = true;
                totalKg += Number(r.volume_kg) || 0;
                totalMin += Number(r.minutes) || 0;
            }
        });
        if (any) {
            var avg = totalMin > 0 ? totalKg / (totalMin / 60) : null;
            $sum.text('Today: ' + kg(totalKg) + ' kg cracked' + (avg == null ? '' : ' · average ' + kg(avg) + ' kg/hour'));
        } else {
            $sum.text('Today: nothing cracked yet');
        }
        if (state.periodRuns === null) {
            $body.html('<tr><td colspan="10" class="text-muted">Could not load the cracking log for this period.</td></tr>');
            return;
        }
        // grower_names comes with migration 20261027090000; until then, match on batch number.
        var growerByBatch = {};
        (state.batches || []).forEach(function (b) { if (b.grower_name) { growerByBatch[String(b.batch_number)] = String(b.grower_name); } });
        (state.overview || []).forEach(function (s) {
            (s.contents || []).forEach(function (c) { var g = supplierOf(c); if (g) { growerByBatch[String(c.batch_number)] = g; } });
        });
        var tgDay = targetByDay();
        var h = '';
        // Grouped by day like MacView: a day row (date, kg against that day's target, time, kg/h, downtime), then its runs.
        function dayHeader(day) {
            var runs = state.periodRuns.filter(function (x) { return localDate(x.closed_at || x.opened_at) === day; });
            var t = runTotals(runs), tg = tgDay[day] || 0;
            var vs = tg ? ' <span class="silo-day-target ' + MacTargetChart.pctClass(t.kg / tg * 100) + '">' + esc(Math.round(t.kg / tg * 100)) + '% of ' + esc(kg(tg, 0)) + ' kg</span>' : '';
            return '<tr class="silo-run-day"><td colspan="4">' + esc(parseDateStr(day).toLocaleDateString('en-ZA', { weekday: 'long', day: 'numeric', month: 'long' })) + vs +
                '</td><td class="text-end">' + esc(kg(t.kg)) + '</td><td></td><td class="text-end silo-col">' + esc(fmtDuration(t.min)) + '</td><td class="text-end">' +
                (t.kgh == null ? '&mdash;' : esc(kg(t.kgh))) + '</td><td class="text-end">' + downCell(t.down, null) + '</td><td></td></tr>';
        }
        var lastDay = null;
        state.periodRuns.forEach(function (r) {
            var when = r.closed_at || r.opened_at;
            var day = localDate(when);
            if (day !== lastDay) { h += dayHeader(day); }
            lastDay = day;
            var batches = Array.isArray(r.batch_numbers) ? r.batch_numbers.join(', ') : (r.batch_numbers || '');
            var growers = r.grower_names;
            if (growers == null) {
                growers = String(batches).split(',').map(function (x) { return growerByBatch[x.trim()] || ''; })
                    .filter(function (g, i, a) { return g && a.indexOf(g) === i; }).join(', ');
            }
            var edited = r.times_edited ? ' <span class="silo-edited-pill">time changed</span>' : '';
            var long = Number(r.minutes) > LONG_RUN_MINUTES;
            var check = long ? ' <span class="silo-check-pill">Check times</span>' : '';
            h += '<tr' + (long ? ' class="silo-run-long"' : '') + '><td class="silo-col">' + esc(localDate(when)) + '</td><td>' +
                esc(r.silo_number) + '</td><td>' + esc(String(batches).split(',').map(function (x) { return macBatchNo.format(x.trim()); }).join(', ')) + '</td><td>' + (growers ? esc(growers) : '&mdash;') +
                '</td><td class="text-end">' + esc(kg(r.volume_kg)) + '</td><td class="text-end">' +
                (r.left_kg == null || Number(r.left_kg) === 0 ? 'Empty' : esc(kg(r.left_kg))) + '</td><td class="text-end silo-col">' +
                esc(localTime(r.opened_at)) + '–' + esc(localTime(r.closed_at)) + ' <span class="' + (long ? 'fw-bold' : 'text-muted small') + '">(' +
                esc(fmtDuration(r.minutes)) + ')</span>' + check + edited + '</td><td class="text-end">' +
                (r.kg_per_hour == null ? '&mdash;' : esc(kg(r.kg_per_hour))) + '</td><td class="text-end">' +
                downCell(r.downtime_minutes, r.downtime_reason) + '</td><td class="silo-col">' +
                '<a href="#" class="silo-edit-times" data-run="' + esc(r.id) + '">Edit times</a></td></tr>';
        });
        $body.html(h || '<tr><td colspan="10" class="text-muted">Nothing cracked ' + (state.period.mode === 'day' ? 'on this day' : 'in this ' + state.period.mode) + '.</td></tr>');
    }

    // ------------------------------------------------------------------
    // Timers.
    // ------------------------------------------------------------------

    // Who reloads after a silo is opened, stopped or a run edited: Production > Cracking sets its
    // own reload through actions.use(); Stockholding reloads itself.
    function refresh() { return state.afterChange ? state.afterChange() : load(); }

    function stopTicker() {
        if (state.timer) { clearInterval(state.timer); state.timer = null; }
    }

    function tick() {
        // The router replaces the module markup on navigation; once ours is gone, stop.
        if (!document.getElementById('siloAllocationModule')) { stopTicker(); return; }
        var now = Date.now();
        $('#siloGrid .silo-timer').each(function () {
            var t = new Date($(this).attr('data-opened')).getTime();
            if (isNaN(t)) { return; }
            var s = Math.max(0, Math.floor((now - t) / 1000));
            $(this).text(pad2(Math.floor(s / 3600)) + ':' + pad2(Math.floor(s / 60) % 60) + ':' + pad2(s % 60));
        });
    }

    function startTicker() {
        stopTicker();
        if (!$('#siloGrid .silo-timer').length) { return; }
        tick();
        state.timer = setInterval(tick, 1000);
    }

    // ------------------------------------------------------------------
    // Actions.
    // ------------------------------------------------------------------

    // Clicking "Allocate selected" first asks how many kg were taken out at the pre-sizer for these bags.
    function allocate() {
        var batch = currentBatch();
        var nos = $('#siloAllocBody .silo-bag-sel:checked').map(function () { return Number(this.value); }).get();
        var $msg = $('#siloAllocMsg');
        if (!nos.length) {
            $msg.html('<div class="alert alert-warning mb-0">Tick at least one bag.</div>');
            return;
        }
        var silo = Number($('#siloAllocSilo').val());
        if (!isFinite(silo)) {
            $msg.html('<div class="alert alert-warning mb-0">No silo is available for this batch.</div>');
            return;
        }
        var totalKg = 0;
        (batch.bags || []).forEach(function (b) {
            if (nos.indexOf(Number(b.no)) !== -1) { totalKg += Number(b.weight_kg) || 0; }
        });
        $msg.html('');
        // Weigh dialog: estimated bags, plus any bag given a new weight on its tile.
        var weighBags = (batch.bags || []).filter(function (b) {
            return nos.indexOf(Number(b.no)) !== -1 && (b.estimated || state.realKg[realKey(batch, b.no)] > 0);
        });
        if (weighBags.length) { allocateWeighed(batch, nos, silo, weighBags, totalKg); return; }

        var $in;
        Swal.fire({
            title: 'Removed pre-sizer',
            html: '<p class="text-start mb-3">You put <strong>' + esc(nos.length + ' bag' + (nos.length === 1 ? '' : 's') +
                ' (' + kg(totalKg) + ' kg)') + '</strong> of ' + esc(macBatchNo.format(batch.batch_number)) + ' into <strong>Silo ' + esc(silo) +
                '</strong>. How many kg were taken out at the pre-sizer for these bags?</p>' +
                '<div class="text-start"><label for="siloPresizerKg" class="form-label fw-semibold">Removed pre-sizer (kg)</label>' +
                '<input type="text" inputmode="decimal" id="siloPresizerKg" class="form-control js-kg-input" style="max-width:180px">' +
                '<div class="form-text">Enter 0 if none.</div></div>' +
                '<div class="silo-summary-strip mt-3"><span>Going into Silo ' + esc(silo) + '</span>' +
                '<strong id="siloPresizerInto">' + esc(kg(totalKg)) + ' kg</strong></div>',
            showCancelButton: true,
            confirmButtonText: 'Save',
            cancelButtonText: 'Back',
            focusConfirm: false,
            didOpen: function () {
                $in = $('#siloPresizerKg');
                $in.trigger('focus');
                $in.on('input', function () {
                    var v = _common.parseKg($in.val());
                    var into = v !== null && v >= 0 ? totalKg - v : totalKg;
                    $('#siloPresizerInto').text(kg(into) + ' kg');
                });
            },
            preConfirm: function () {
                var v = _common.parseKg($in.val());
                if (v === null || v < 0) {
                    Swal.showValidationMessage('Enter the kg removed at the pre-sizer. Use 0 if none.');
                    return false;
                }
                if (v > totalKg + 0.005) {
                    Swal.showValidationMessage('That is more than the selected bags weigh (' + kg(totalKg) + ' kg).');
                    return false;
                }
                return v;
            }
        }).then(function (c) {
            if (!c.isConfirmed) { return; }
            $('#siloAllocBtn').prop('disabled', true);
            return safe(dataFunctions.allocateBagsToSilo(batch.kernel_id, nos, silo, c.value)).then(function (r) {
                if (isOk(r)) { return load(); }
                $('#siloAllocBtn').prop('disabled', false);
                $('#siloAllocMsg').html('<div class="alert alert-danger mb-0">' +
                    esc(errText(r, 'Could not allocate those bags.')) + '</div>');
            });
        }).catch(function (e) {
            $('#siloAllocBtn').prop('disabled', false);
            $('#siloAllocMsg').html('<div class="alert alert-danger mb-0">' + esc(String(e)) + '</div>');
        });
    }

    // Bags to weigh now: estimated ones (type each real weight, Enter moves on) and bags re-weighed on their
    // tile, then the pre-sizer kg. A re-weighed bag left blank keeps its weight; the block setting only
    // applies to estimated bags (allocate_bags_to_silo_weighed, 20261103090000).
    function allocateWeighed(batch, nos, silo, weighBags, totalKg) {
        var block = state.siloUnweighed === 'block';
        var nEst = weighBags.filter(function (b) { return b.estimated; }).length;
        var nRe = weighBags.length - nEst;
        var recKg = weighBags.reduce(function (s, b) { return s + (Number(b.weight_kg) || 0); }, 0);
        var rows = weighBags.map(function (b) {
            var real = state.realKg[realKey(batch, b.no)];
            return '<tr data-no="' + esc(b.no) + '" data-est="' + esc(Number(b.weight_kg) || 0) + '" data-isest="' + (b.estimated ? '1' : '0') + '"><td><strong>' + esc(b.no) + '</strong></td>' +
                '<td class="text-end' + (b.estimated ? ' silo-est' : '') + '">' + esc(kg(b.weight_kg)) + (b.estimated ? ' <span class="badge silo-est-badge">est.</span>' : '') + '</td>' +
                '<td><input type="text" inputmode="decimal" class="form-control form-control-sm text-end js-kg-input silo-weigh-in" placeholder="' + (b.estimated ? 'Not weighed' : 'Keep ' + esc(kg(b.weight_kg))) + '" aria-label="Weighed now, bag ' + esc(b.no) + '"' +
                    (real ? ' value="' + esc(kg(real)) + '"' : '') + '></td>' +
                '<td class="small silo-weigh-diff"></td></tr>';
        }).join('');
        var others = nos.length - weighBags.length;
        var note = [];
        if (nEst) note.push((nEst === 1 ? '1 bag was' : nEst + ' bags were') + ' <strong>estimated</strong> at intake: weigh ' + (nEst === 1 ? 'it' : 'each one') + ' now.');
        if (nRe) note.push((nRe === 1 ? '1 bag is' : nRe + ' bags are') + ' being <strong>re-weighed</strong>: the new weight replaces the one on record.');
        Swal.fire({
            title: 'Allocate ' + nos.length + ' bag' + (nos.length === 1 ? '' : 's') + ' to Silo ' + silo,
            width: 760,
            html: '<div class="text-start">' +
                '<div class="small text-muted mb-2">' + esc(macBatchNo.format(batch.batch_number)) + (batch.grower_name ? ' · ' + esc(batch.grower_name) : '') + '</div>' +
                '<div class="silo-weigh-note mb-2">' + note.join(' ') + ' Enter jumps to the next bag.' +
                    (others ? ' The other ' + others + ' ' + (others === 1 ? 'bag goes' : 'bags go') + ' in at the weight on record.' : '') + '</div>' +
                '<div class="table-responsive"><table class="table table-sm align-middle mb-2"><thead><tr><th>Bag</th><th class="text-end">On record</th>' +
                    '<th class="text-end" style="width:170px">Weighed now (kg)</th><th>Difference</th></tr></thead><tbody id="siloWeighBody">' + rows + '</tbody></table></div>' +
                '<div class="alert alert-warning small py-2 mb-2 d-none" id="siloWeighWarn"></div>' +
                '<div class="silo-weigh-cards mb-3">' +
                    '<div><span>On record (' + weighBags.length + ' bag' + (weighBags.length === 1 ? '' : 's') + ')</span><strong' + (nRe ? '' : ' class="silo-est"') + '>' + esc(kg(recKg)) + ' kg</strong></div>' +
                    '<div><span>Into the silo</span><strong id="siloWeighInto">' + esc(kg(totalKg)) + ' kg</strong><small id="siloWeighIntoSub"></small></div>' +
                    '<div><span>Weighed vs on record</span><strong id="siloWeighDiff">—</strong><small id="siloWeighDiffSub"></small></div>' +
                '</div>' +
                '<label for="siloPresizerKg" class="form-label fw-semibold">Taken out at the pre-sizer for these bags (kg)</label>' +
                '<input type="text" inputmode="decimal" id="siloPresizerKg" class="form-control js-kg-input" style="max-width:180px">' +
                '<div class="form-text">Enter 0 if none.</div></div>',
            showCancelButton: true,
            confirmButtonText: 'Allocate to Silo ' + silo,
            cancelButtonText: 'Back',
            focusConfirm: false,
            didOpen: function () {
                var $ins = $('#siloWeighBody .silo-weigh-in');
                var refresh = function () {
                    var weighed = 0, estOfWeighed = 0, n = 0, missing = [], kept = 0;
                    $('#siloWeighBody tr').each(function () {
                        var $tr = $(this), est = Number($tr.attr('data-est')) || 0, isEst = $tr.attr('data-isest') === '1';
                        var v = _common.parseKg($tr.find('.silo-weigh-in').val());
                        var $d = $tr.find('.silo-weigh-diff').removeClass('text-danger text-success text-warning text-muted');
                        if (v === null || !(v > 0)) {
                            if (!isEst) { kept++; $d.addClass('text-muted').text('Keeps ' + kg(est) + ' kg'); return; }
                            missing.push($tr.attr('data-no'));
                            $d.addClass('text-warning').text(block ? 'Weigh it first' : 'Goes in at the estimate');
                            return;
                        }
                        n++; weighed += v; estOfWeighed += est;
                        var d = v - est;
                        $d.addClass(d < 0 ? 'text-danger' : 'text-success').text(Math.abs(d) < 0.005 ? 'Same as on record' : kg(Math.abs(d)) + ' kg ' + (d < 0 ? 'less' : 'more'));
                    });
                    var pre = _common.parseKg($('#siloPresizerKg').val());
                    var into = totalKg - estOfWeighed + weighed - (pre !== null && pre >= 0 ? pre : 0);
                    $('#siloWeighInto').text(kg(into) + ' kg');
                    var unchanged = others + kept;
                    $('#siloWeighIntoSub').text(n + ' weighed' + (missing.length ? ' + ' + missing.length + ' est.' : '') + (unchanged ? ' + ' + unchanged + ' as on record' : ''));
                    var diff = weighed - estOfWeighed;
                    $('#siloWeighDiff').toggleClass('text-danger', diff < 0).toggleClass('text-success', diff > 0)
                        .text(n ? (Math.abs(diff) < 0.005 ? 'Same' : kg(Math.abs(diff)) + ' kg ' + (diff < 0 ? 'less' : 'more')) : '—');
                    $('#siloWeighDiffSub').text(n ? 'on the ' + n + ' weighed bag' + (n === 1 ? '' : 's') : '');
                    var $w = $('#siloWeighWarn');
                    if (missing.length && n) {
                        $w.removeClass('d-none').text((missing.length === 1 ? 'Bag ' + missing[0] + ' has' : 'Bags ' + missing.join(', ') + ' have') + ' no weight yet. ' +
                            (block ? 'Weigh ' + (missing.length === 1 ? 'it' : 'them') + ' before ' + (missing.length === 1 ? 'it goes' : 'they go') + ' into the silo (Kernel Pipeline Settings).'
                                   : (missing.length === 1 ? 'It' : 'They') + ' can still go in at the estimate and stay' + (missing.length === 1 ? 's' : '') + ' marked est.'));
                    } else { $w.addClass('d-none').text(''); }
                };
                $ins.on('input', refresh);
                $('#siloPresizerKg').on('input', refresh);
                $ins.on('keydown', function (e) {
                    if (e.key !== 'Enter') return;
                    e.preventDefault();
                    var next = $ins.eq($ins.index(this) + 1);
                    (next.length ? next : $('#siloPresizerKg')).trigger('focus');
                });
                // Weights typed on the tiles are already in: start at the first bag still blank.
                var $blank = $ins.filter(function () { return !String(this.value || '').trim(); });
                ($blank.length ? $blank.first() : $('#siloPresizerKg')).trigger('focus');
                refresh();
            },
            preConfirm: function () {
                var weights = {}, bad = null, missing = [];
                $('#siloWeighBody tr').each(function () {
                    var raw = $(this).find('.silo-weigh-in').val();
                    var v = _common.parseKg(raw);
                    if (String(raw || '').trim() === '') { if ($(this).attr('data-isest') === '1') missing.push($(this).attr('data-no')); return; }
                    if (v === null || !(v > 0)) { bad = $(this).attr('data-no'); return false; }
                    weights[$(this).attr('data-no')] = v;
                });
                if (bad) { Swal.showValidationMessage('Check the weight of bag ' + bad + '.'); return false; }
                if (block && missing.length) { Swal.showValidationMessage('Weigh bag ' + missing.join(', ') + ' before it goes into the silo.'); return false; }
                var pre = _common.parseKg($('#siloPresizerKg').val());
                if (pre === null || pre < 0) { Swal.showValidationMessage('Enter the kg removed at the pre-sizer. Use 0 if none.'); return false; }
                if (pre > totalKg + 0.005) { Swal.showValidationMessage('That is more than the selected bags weigh (' + kg(totalKg) + ' kg).'); return false; }
                return { weights: weights, pre: pre };
            }
        }).then(function (c) {
            if (!c.isConfirmed) { return; }
            $('#siloAllocBtn').prop('disabled', true);
            return safe(dataFunctions.allocateBagsToSiloWeighed(batch.kernel_id, nos, silo, c.value.pre, c.value.weights)).then(function (r) {
                if (isOk(r)) { return load(); }
                $('#siloAllocBtn').prop('disabled', false);
                $('#siloAllocMsg').html('<div class="alert alert-danger mb-0">' + esc(errText(r, 'Could not allocate those bags.')) + '</div>');
            });
        }).catch(function (e) {
            $('#siloAllocBtn').prop('disabled', false);
            $('#siloAllocMsg').html('<div class="alert alert-danger mb-0">' + esc(String(e)) + '</div>');
        });
    }

    function undo(no) {
        var batch = currentBatch();
        safe(dataFunctions.unallocateSiloBag(batch.kernel_id, no)).then(function (r) {
            if (!isOk(r)) {
                Swal.fire({ icon: 'error', text: errText(r, 'Could not undo that allocation.') });
            }
            return load();
        });
    }

    // Open dialog: date + "Started at" prefilled with now. The start time is only sent when changed.
    function openSiloNow(no) {
        var silo = siloByNumber(no);
        var held = silo ? Number(silo.filled_kg) || 0 : 0;
        var batches = silo ? (silo.contents || []).map(function (c) { return macBatchNo.format(c.batch_number); }).join(', ') : '';
        var d0 = todayStr(), t0 = nowTimeStr();
        Swal.fire({
            title: 'Open silo ' + no,
            html: '<p class="text-start mb-3">Silo ' + esc(no) + ' holds <strong>' + esc(kg(held)) + ' kg</strong>' +
                (batches ? ' of ' + esc(batches) : '') + '.</p>' +
                '<div class="row g-3 text-start"><div class="col-6"><label for="siloOpenDate" class="form-label fw-semibold">Date</label>' +
                '<input type="date" id="siloOpenDate" class="form-control" value="' + esc(d0) + '"></div>' +
                '<div class="col-6"><label for="siloOpenTime" class="form-label fw-semibold">Started at</label>' +
                '<input type="time" id="siloOpenTime" class="form-control" value="' + esc(t0) + '"></div></div>' +
                '<div class="form-text text-start mt-2">Fills in with the time now. Change it if the silo was actually opened earlier. ' +
                '<a href="#" id="siloOpenUseNow">Use now</a></div>',
            showCancelButton: true,
            confirmButtonText: 'Open silo',
            cancelButtonText: 'Cancel',
            focusConfirm: false,
            didOpen: function () {
                $('#siloOpenUseNow').on('click', function (e) {
                    e.preventDefault();
                    $('#siloOpenDate').val(todayStr());
                    $('#siloOpenTime').val(nowTimeStr());
                });
            },
            preConfirm: function () {
                var d = $('#siloOpenDate').val(), t = $('#siloOpenTime').val();
                if (!d || !t) {
                    Swal.showValidationMessage('Enter the date and the time the silo was opened.');
                    return false;
                }
                var changed = (d !== d0 || t !== t0);
                var iso = toIso(d, t);
                if (changed && (!iso || isoToMs(iso) > Date.now() + 5 * 60000)) {
                    Swal.showValidationMessage('Times can’t be in the future.');
                    return false;
                }
                return changed ? iso : null;
            }
        }).then(function (c) {
            if (!c.isConfirmed) { return; }
            return safe(dataFunctions.openSilo(no, c.value)).then(function (r) {
                if (!isOk(r)) { Swal.fire({ icon: 'error', text: errText(r, 'Could not open the silo.') }); }
                return refresh();
            });
        });
    }

    // "Did it stop on the day it started?" check for the stop / edit-times dialogs. A run over
    // LONG_RUN_MINUTES is nearly always a stop time saved against the wrong day (e.g. entered the
    // next morning), so the dialog asks, offers a one-tap move to the start day, and won't save
    // until the person either moves it or says the run really was that long.
    //   cfg.box        selector of the (empty) warning container inside the dialog
    //   cfg.times()    -> { startDate, stopDate, startMs, endMs }
    //   cfg.setStopDate(dateStr), cfg.onChange()
    function longRunCheck(cfg) {
        var acceptedLong = false, movedTo = null;

        function minutes() {
            var t = cfg.times();
            return (t.endMs - t.startMs) / 60000;
        }

        function isLong() {
            var m = minutes();
            return isFinite(m) && m > LONG_RUN_MINUTES;
        }

        function refresh() {
            var $box = $(cfg.box);
            var t = cfg.times();
            if (isLong() && !acceptedLong) {
                var sameDay = t.startDate === t.stopDate;
                $box.html('<div class="silo-long-warn text-start mt-3"><div class="mb-2">' +
                    '<i class="fas fa-triangle-exclamation me-2" aria-hidden="true"></i>That is <strong>' +
                    esc(fmtDuration(minutes())) + '</strong> of cracking — longer than one shift. ' +
                    (sameDay ? 'Check the start and stop times.'
                        : 'Did it stop on <strong>' + esc(fmtDay(t.startDate)) + '</strong>, the day it started?') +
                    '</div><div class="d-flex flex-wrap gap-2">' +
                    (sameDay ? '' : '<button type="button" class="btn btn-primary silo-long-same">Yes, it stopped on ' +
                        esc(fmtDay(t.startDate)) + '</button>') +
                    '<button type="button" class="btn btn-outline-secondary silo-long-ok">No, it really ran that long</button>' +
                    '</div></div>');
            } else if (movedTo && !isLong()) {
                $box.html('<div class="silo-long-ok text-start mt-3"><i class="fas fa-check me-2" aria-hidden="true"></i>' +
                    'Stop date set to ' + esc(fmtDay(movedTo)) + '.</div>');
            } else {
                $box.empty();
            }
        }

        $(cfg.box)
            .on('click', '.silo-long-same', function () {
                movedTo = cfg.times().startDate;
                cfg.setStopDate(movedTo);
                cfg.onChange();
            })
            .on('click', '.silo-long-ok', function () {
                acceptedLong = true;
                cfg.onChange();
            });

        return {
            refresh: refresh,
            error: function () {
                return (isLong() && !acceptedLong)
                    ? 'This run would be ' + fmtDuration(minutes()) + ' long. Check the stop date, or press “No, it really ran that long”.'
                    : null;
            }
        };
    }

    // Stop cracking from a silo. Staff enter the kg still in the silo (estimated until a sensor
    // is fitted; the rest stays in the silo for the next run) or press "Silo is empty". The start
    // and stop times can be corrected; they are sent only when changed.
    function closeSiloNow(no) {
        var silo = siloByNumber(no);
        var inSilo = silo ? Number(silo.filled_kg) || 0 : 0;
        var openedIso = silo && silo.open_run ? silo.open_run.opened_at : null;
        var startD0 = openedIso ? localDate(openedIso) : todayStr();
        var startT0 = openedIso ? localTime(openedIso) : nowTimeStr();
        var stopD0 = todayStr(), stopT0 = nowTimeStr();
        var who = silo ? (silo.contents || []).map(function (c) {
            var g = supplierOf(c);
            return macBatchNo.format(c.batch_number) + (g ? ' · ' + g : '');
        }).join(', ') : '';
        var check;

        // Started / stopped as Date objects: the exact stored start while untouched, and "now"
        // while the stop date and time are untouched. The stop has its own date because a run is
        // often stopped on the system the morning after it actually stopped (27 Oct 2026: a run
        // started 07:10 and stopped 15:49 the same day was saved as 32 hours).
        function times() {
            var sd = $('#siloStopStartD').val(), st = $('#siloStopStart').val();
            var ed = $('#siloStopEndD').val(), en = $('#siloStopEnd').val();
            var startChanged = sd !== startD0 || st !== startT0;
            var endChanged = ed !== stopD0 || en !== stopT0;
            var startMs = (!startChanged && openedIso) ? isoToMs(openedIso) : isoToMs(toIso(sd, st));
            var endMs = !endChanged ? Date.now() : isoToMs(toIso(ed, en));
            return {
                sd: sd, st: st, ed: ed, en: en, startDate: sd, stopDate: ed,
                startChanged: startChanged, endChanged: endChanged, startMs: startMs, endMs: endMs
            };
        }

        function refreshSummary() {
            var t = times();
            if (check) { check.refresh(); }
            var left = _common.parseKg($('#siloStopLeft').val());
            var ranMs = t.endMs - t.startMs;
            var okRan = isFinite(ranMs) && ranMs > 0;
            $('#siloSumRan').text(okRan ? fmtDuration(ranMs / 60000) : '—');
            var okLeft = left !== null && left >= 0 && left <= inSilo + 0.005;
            var cracked = okLeft ? inSilo - left : NaN;
            $('#siloSumCracked').text(okLeft ? kg(cracked) + ' kg' : '—');
            $('#siloSumRate').text(okRan && okLeft ? kg(cracked / (ranMs / 3600000)) + ' kg/hour' : '—');
        }

        // Returns an error message, or null when the two times are acceptable.
        function timeError() {
            var t = times();
            if (!t.sd || !t.st || !t.ed || !t.en || !isFinite(t.startMs) || !isFinite(t.endMs)) {
                return 'Enter the date and time for both the start and the stop.';
            }
            if (t.endMs <= t.startMs) { return 'The stop time must be after the start time.'; }
            if (t.endMs > Date.now() + 5 * 60000) { return 'Times can’t be in the future.'; }
            return check ? check.error() : null;
        }

        function pick(left) {
            var t = times();
            var dt = readDowntime('siloStop', (t.endMs - t.startMs) / 60000);
            if (dt.error) { Swal.showValidationMessage(dt.error); return false; }
            return {
                down: dt,
                left: left,
                openedAt: t.startChanged ? toIso(t.sd, t.st) : null,
                closedAt: t.endChanged ? toIso(t.ed, t.en) : null
            };
        }

        Swal.fire({
            title: 'Stop cracking silo ' + no,
            html: '<p class="text-start mb-3">Silo ' + esc(no) + (who ? ' (' + esc(who) + ')' : '') + ' held <strong>' +
                esc(kg(inSilo)) + ' kg</strong> when this run started. How many kg are still in the silo?</p>' +
                '<div class="row g-3 text-start">' +
                '<div class="col-6"><label for="siloStopStartD" class="form-label fw-semibold">Started — date</label>' +
                '<input type="date" id="siloStopStartD" class="form-control" value="' + esc(startD0) + '"></div>' +
                '<div class="col-6"><label for="siloStopStart" class="form-label fw-semibold">Started — time</label>' +
                '<input type="time" id="siloStopStart" class="form-control" value="' + esc(startT0) + '"></div>' +
                '<div class="col-6"><label for="siloStopEndD" class="form-label fw-semibold">Stopped — date</label>' +
                '<input type="date" id="siloStopEndD" class="form-control" value="' + esc(stopD0) + '"></div>' +
                '<div class="col-6"><label for="siloStopEnd" class="form-label fw-semibold">Stopped — time</label>' +
                '<input type="time" id="siloStopEnd" class="form-control" value="' + esc(stopT0) + '"></div>' +
                '<div class="col-6"><label for="siloStopLeft" class="form-label fw-semibold">Kg left in silo</label>' +
                '<input type="text" inputmode="decimal" id="siloStopLeft" class="form-control js-kg-input"' +
                ' placeholder="Estimate is fine"></div></div>' +
                downtimeFieldsHtml('siloStop', null, '') +
                '<div id="siloStopLong"></div>' +
                '<div class="silo-summary-grid mt-3 text-start">' +
                '<div><span>Ran for</span><strong id="siloSumRan">—</strong></div>' +
                '<div><span>Cracked</span><strong id="siloSumCracked">—</strong></div>' +
                '<div><span>Rate</span><strong id="siloSumRate">—</strong></div></div>',
            showCancelButton: true,
            showDenyButton: true,
            confirmButtonText: 'Save',
            denyButtonText: 'Silo is empty',
            cancelButtonText: 'Cancel',
            focusConfirm: false,
            didOpen: function () {
                check = longRunCheck({
                    box: '#siloStopLong',
                    times: times,
                    setStopDate: function (d) { $('#siloStopEndD').val(d); },
                    onChange: refreshSummary
                });
                $('#siloStopStartD, #siloStopStart, #siloStopEndD, #siloStopEnd, #siloStopLeft').on('input change', refreshSummary);
                refreshSummary();
                $('#siloStopLeft').trigger('focus');
            },
            preConfirm: function () {
                var n = _common.parseKg($('#siloStopLeft').val());
                if (n === null) {
                    Swal.showValidationMessage('Enter the kg left in the silo, or press "Silo is empty".');
                    return false;
                }
                if (n < 0) { Swal.showValidationMessage('Enter 0 or more.'); return false; }
                if (n > inSilo + 0.005) {
                    Swal.showValidationMessage('That is more than the silo held (' + kg(inSilo) + ' kg).');
                    return false;
                }
                var te = timeError();
                if (te) { Swal.showValidationMessage(te); return false; }
                return pick(n);
            },
            preDeny: function () {
                var te = timeError();
                if (te) { Swal.showValidationMessage(te); return false; }
                return pick(0);
            }
        }).then(function (c) {
            if (!(c.isConfirmed || c.isDenied) || !c.value) { return; }
            var p = c.value;
            safe(dataFunctions.closeSilo(no, p.left, p.openedAt, p.closedAt)).then(function (r) {
                // Downtime is saved on the run once it is closed (close_silo returns run_id).
                if (isOk(r) && r.run_id && p.down && p.down.minutes > 0) {
                    return dataFunctions.setSiloRunDowntime(r.run_id, p.down.minutes, p.down.reason).then(function (d) {
                        if (!isOk(d)) { r.downtimeError = errText(d, 'The downtime was not saved; add it with Edit times.'); }
                        return r;
                    }, function () { r.downtimeError = 'The downtime was not saved; add it with Edit times.'; return r; });
                }
                return r;
            }).then(function (r) {
                if (!isOk(r)) {
                    Swal.fire({ icon: 'error', text: errText(r, 'Could not stop the silo.') });
                } else {
                    var rate = r.kg_per_hour == null ? '' : ' = ' + kg(r.kg_per_hour) + ' kg/hour';
                    var line = r.emptied
                        ? 'Silo ' + no + ' empty: ' + kg(r.volume_kg) + ' kg cracked in ' + fmtDuration(r.minutes) + rate + '.'
                        : 'Silo ' + no + ' stopped: ' + kg(r.volume_kg) + ' kg cracked in ' + fmtDuration(r.minutes) + rate +
                          '. ' + kg(r.left_kg) + ' kg left in the silo.';
                    if (p.down && p.down.minutes > 0 && !r.downtimeError) { line += ' Downtime ' + fmtDuration(p.down.minutes) + '.'; }
                    if (r.downtimeError) { line += ' ' + r.downtimeError; }
                    Swal.fire({ icon: r.downtimeError ? 'warning' : 'success', text: line });
                }
                return refresh();
            });
        });
    }

    // Undo an opening made by mistake: the run is removed as if it never started; bags stay put.
    function cancelOpen(no) {
        Swal.fire({
            icon: 'warning',
            title: 'Silo ' + no + ' opened by mistake?',
            html: '<p class="text-start mb-0">This removes the run as if the silo was never opened. ' +
                'The bags stay in silo ' + esc(no) + ' and nothing is counted as cracked.</p>',
            showCancelButton: true,
            confirmButtonText: 'Yes, cancel the opening',
            cancelButtonText: 'Keep it open'
        }).then(function (c) {
            if (!c.isConfirmed) { return; }
            return safe(dataFunctions.cancelSiloOpen(no)).then(function (r) {
                if (!isOk(r)) {
                    Swal.fire({ icon: 'error', text: errText(r, 'Could not cancel the opening.') });
                } else {
                    Swal.fire({ icon: 'success', text: 'Silo ' + no + ' is closed again. Nothing was recorded.' });
                }
                return refresh();
            });
        }).catch(function (e) {
            Swal.fire({ icon: 'error', text: 'Could not cancel the opening: ' + String(e) });
        });
    }

    // Undo a finished run logged by mistake: its kg go back into the bags it cracked.
    function undoRun(run) {
        Swal.fire({
            icon: 'warning',
            title: 'Undo this run on silo ' + run.silo_number + '?',
            html: '<p class="text-start mb-0">The ' + esc(kg(run.volume_kg)) + ' kg cracked' +
                (run.batch_numbers ? ' (' + esc(run.batch_numbers) + ')' : '') +
                ' go back into silo ' + esc(run.silo_number) + ' and come off the cracking log and the batch ' +
                'cracking sheet, as if the silo was never opened.</p>',
            showCancelButton: true,
            confirmButtonText: 'Yes, undo the run',
            cancelButtonText: 'Keep it'
        }).then(function (c) {
            if (!c.isConfirmed) { return; }
            return safe(dataFunctions.undoSiloRun(run.id)).then(function (r) {
                if (!isOk(r)) {
                    Swal.fire({ icon: 'error', text: errText(r, 'Could not undo the run.') });
                } else {
                    Swal.fire({ icon: 'success', text: 'Run undone. ' + kg(run.volume_kg) + ' kg are back in silo ' + run.silo_number + '.' });
                }
                return refresh();
            });
        }).catch(function (e) {
            Swal.fire({ icon: 'error', text: 'Could not undo the run: ' + String(e) });
        });
    }

    // Correct the start / stop time of a finished run.
    function editTimes(runId) {
        var run = (state.periodRuns || []).concat(state.runs || [], state.extRuns || []).filter(function (r) { return String(r.id) === String(runId); })[0];
        if (!run) { return; }
        var check;
        function times() {
            var sd = $('#siloEtStartD').val(), ed = $('#siloEtStopD').val();
            return {
                startDate: sd, stopDate: ed,
                startMs: isoToMs(toIso(sd, $('#siloEtStartT').val())),
                endMs: isoToMs(toIso(ed, $('#siloEtStopT').val()))
            };
        }
        function refresh() {
            var t = times(), ms = t.endMs - t.startMs;
            $('#siloEtRan').text(isFinite(ms) && ms > 0 ? fmtDuration(ms / 60000) : '—');
            if (check) { check.refresh(); }
        }
        Swal.fire({
            title: 'Edit times · Silo ' + run.silo_number,
            html: '<div class="row g-3 text-start">' +
                '<div class="col-6"><label for="siloEtStartD" class="form-label fw-semibold">Started — date</label>' +
                '<input type="date" id="siloEtStartD" class="form-control" value="' + esc(localDate(run.opened_at)) + '"></div>' +
                '<div class="col-6"><label for="siloEtStartT" class="form-label fw-semibold">Started — time</label>' +
                '<input type="time" id="siloEtStartT" class="form-control" value="' + esc(localTime(run.opened_at)) + '"></div>' +
                '<div class="col-6"><label for="siloEtStopD" class="form-label fw-semibold">Stopped — date</label>' +
                '<input type="date" id="siloEtStopD" class="form-control" value="' + esc(localDate(run.closed_at)) + '"></div>' +
                '<div class="col-6"><label for="siloEtStopT" class="form-label fw-semibold">Stopped — time</label>' +
                '<input type="time" id="siloEtStopT" class="form-control" value="' + esc(localTime(run.closed_at)) + '"></div></div>' +
                downtimeFieldsHtml('siloEt', run.downtime_minutes, run.downtime_reason) +
                '<div id="siloEtLong"></div>' +
                '<div class="silo-summary-strip mt-3"><span>Ran for</span><strong id="siloEtRan">—</strong></div>',
            showCancelButton: true,
            showDenyButton: true,
            confirmButtonText: 'Save',
            denyButtonText: 'Undo this run',
            cancelButtonText: 'Cancel',
            focusConfirm: false,
            didOpen: function () {
                check = longRunCheck({
                    box: '#siloEtLong',
                    times: times,
                    setStopDate: function (d) { $('#siloEtStopD').val(d); },
                    onChange: refresh
                });
                $('#siloEtStartD, #siloEtStartT, #siloEtStopD, #siloEtStopT').on('input change', refresh);
                refresh();
            },
            preConfirm: function () {
                var s = toIso($('#siloEtStartD').val(), $('#siloEtStartT').val());
                var e = toIso($('#siloEtStopD').val(), $('#siloEtStopT').val());
                if (!s || !e) { Swal.showValidationMessage('Enter both the start and the stop time.'); return false; }
                if (isoToMs(e) <= isoToMs(s)) {
                    Swal.showValidationMessage('The stop time must be after the start time.');
                    return false;
                }
                if (isoToMs(e) > Date.now() + 5 * 60000 || isoToMs(s) > Date.now() + 5 * 60000) {
                    Swal.showValidationMessage('Times can’t be in the future.');
                    return false;
                }
                var le = check ? check.error() : null;
                if (le) { Swal.showValidationMessage(le); return false; }
                var dt = readDowntime('siloEt', (isoToMs(e) - isoToMs(s)) / 60000);
                if (dt.error) { Swal.showValidationMessage(dt.error); return false; }
                return { s: s, e: e, down: dt };
            }
        }).then(function (c) {
            if (c.isDenied) { return undoRun(run); }
            if (!c.isConfirmed) { return; }
            var v = c.value;
            var downChanged = (Number(run.downtime_minutes) || 0) !== v.down.minutes ||
                (v.down.minutes > 0 && String(run.downtime_reason || '') !== v.down.reason);
            return safe(dataFunctions.updateSiloRunTimes(run.id, v.s, v.e)).then(function (r) {
                if (!isOk(r)) { Swal.fire({ icon: 'error', text: errText(r, 'Could not save the times.') }); return; }
                if (!downChanged) { return; }
                return safe(dataFunctions.setSiloRunDowntime(run.id, v.down.minutes, v.down.reason)).then(function (d) {
                    if (!isOk(d)) { Swal.fire({ icon: 'error', text: errText(d, 'Could not save the downtime.') }); }
                });
            }).then(function () { return refresh(); });
        });
    }

    function bindEvents() {
        // Namespaced on the module root and on the two dialogs (Add bags, Cracking log), which sit
        // outside it. .off() first, so handlers never stack up if a root survives a revisit.
        $('#siloAllocationModule, #shAllocModal, #shCrackModal')
            .off('.siloAlloc')
            .on('change.siloAlloc', '#siloBatchSel', function () {
                state.batchId = $(this).val();
                state.tally = null;
                renderAllocate();
                renderTally();
                loadTally().then(renderTally);
            })
            .on('change.siloAlloc', '#siloSelAll', function () {
                $('#siloAllocBody .silo-bag-sel').prop('checked', this.checked);
                updateAllocBtn();
            })
            .on('change.siloAlloc', '.silo-bag-sel', updateAllocBtn)
            .on('input.siloAlloc', '.silo-bag-real', onRealKgInput)
            .on('click.siloAlloc', '#siloAllocBtn', allocate)
            .on('click.siloAlloc', '.silo-undo', function (e) { e.preventDefault(); undo(Number($(this).data('no'))); })
            .on('click.siloAlloc', '.silo-open-btn', function () { openSiloNow(Number($(this).data('silo'))); })
            .on('click.siloAlloc', '.silo-close', function () { closeSiloNow(Number($(this).data('silo'))); })
            .on('click.siloAlloc', '.silo-cancel-open', function () { cancelOpen(Number($(this).data('silo'))); })
            .on('click.siloAlloc', '.silo-edit-times', function (e) { e.preventDefault(); editTimes($(this).attr('data-run')); })
            .on('click.siloAlloc', '#siloRefreshBtn', function () { load(); if (typeof _giBags !== 'undefined') { _giBags.load(); } })
            .on('click.siloAlloc', '.sh-place', function () { if (_giBags.placeDialog) { _giBags.placeDialog('', $(this).attr('data-kernel')); } })
            .on('click.siloAlloc', '.sh-addbags', function () { openAllocate(null, Number($(this).attr('data-silo'))); })
            .on('click.siloAlloc', '#siloAllocateBtn', function () { openAllocate(null); })
            .on('click.siloAlloc', '#shCrackBtn', function () { showModal('shCrackModal'); })
            .on('click.siloAlloc', '#siloCsvBtn', exportCsv)
            .on('click.siloAlloc', '#shWaitToggle', function () { state.waitShut = !state.waitShut; renderWaiting(); })
            .on('click.siloAlloc', '[data-sh-move]', function () {
                var code = String($(this).attr('data-sh-move') || '');
                if (code === 'silos') { $(this).closest('.silo-card').find('.sh-dryjump').trigger('click'); return; }
                if (_giBags.placeDialog) { _giBags.placeDialog(code, $(this).attr('data-kernel')); }
            })
            .on('click.siloAlloc', '.sh-levelgear', function () {
                var code = String($(this).attr('data-code') || '');
                state.gear = state.gear === code ? null : code;
                renderLocations();
                if (state.gear) { $('#shLvIdeal').trigger('focus'); }
            })
            .on('click.siloAlloc', '.sh-levelcancel', function () { state.gear = null; renderLocations(); })
            .on('keydown.siloAlloc', '#shLvIdeal, #shLvCap', function (e) {
                if (e.key === 'Enter') { e.preventDefault(); $('.sh-levelsave').trigger('click'); }
                else if (e.key === 'Escape') { state.gear = null; renderLocations(); }
            })
            .on('click.siloAlloc', '.sh-levelsave', function () { saveLevels(String($(this).attr('data-code') || ''), $(this)); })
            .on('click.siloAlloc', '.sh-rec-edit', function () { if (_giBags.placeDialog) { _giBags.placeDialog($(this).attr('data-code'), $(this).attr('data-kernel')); } })
            .on('input.siloAlloc change.siloAlloc', '#shRecSearch, #shRecYear', renderRecords)
            .on('click.siloAlloc', '#shRecSort', function () { state.recAsc = !state.recAsc; renderRecords(); })
            .on('click.siloAlloc', '.sh-dryjump', function () {
                var el = document.getElementById('drypanel');
                if (el && el.scrollIntoView) { el.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
            })
            .on('click.siloAlloc', '.silo-period-mode', function () {
                var m = $(this).attr('data-mode');
                state.period.mode = m === 'day' || m === 'month' ? m : 'week';
                reloadPeriod();
            })
            .on('click.siloAlloc', '#siloPeriodPrev, #siloPeriodNext', function () {
                var back = this.id === 'siloPeriodPrev';
                var next;
                if (state.period.mode === 'month') {
                    var cur = MacTargetChart.monthOf(state.period.anchor || todayStr());
                    next = back ? MacTargetChart.monthOf(addDaysStr(cur.from, -1)).from : addDaysStr(cur.to, 1);
                } else {
                    var step = state.period.mode === 'week' ? 7 : 1;
                    next = addDaysStr(state.period.anchor || todayStr(), back ? -step : step);
                }
                state.period.anchor = next > todayStr() ? todayStr() : next;
                reloadPeriod();
            })
            .on('change.siloAlloc', '#siloPeriodDate', function () {
                var v = String($(this).val() || '');
                if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) { return; }
                state.period.anchor = v;
                reloadPeriod();
            })
            .on('click.siloAlloc', '#siloPeriodToday', function () {
                state.period.anchor = todayStr();
                reloadPeriod();
            })
            .on('click.siloAlloc', '.silo-day-bar, .silo-chart-day', function () {
                state.period = { mode: 'day', anchor: String($(this).attr('data-day') || todayStr()) };
                reloadPeriod();
            })
            .on('click.siloAlloc', '#siloAllocToggle', function () {
                state.allocOpen = !state.allocOpen;
                writeAllocOpen(state.allocOpen);
                applyAllocOpen();
            })
            .on('click.siloAlloc', '#siloTallyToggle', function () {
                state.tallyOpen = !state.tallyOpen;
                renderTally();
            })
            // Remember the fold across redraws (allocating or undoing redraws the list).
            .on('click.siloAlloc', '.silo-allocated > summary', function () {
                state.allocatedOpen = !$(this).parent().prop('open');
            })
            // A chip or a silo's batch picks that batch; picking the shown batch again shows all.
            .on('click.siloAlloc', '.silo-batch-chip, .silo-batch-btn', function () {
                var k = String($(this).attr('data-kernel') || '');
                var fromCard = $(this).hasClass('silo-batch-btn');
                state.pickedKernel = (!k || (fromCard && state.pickedKernel === k)) ? null : k;
                renderSilos();
                startTicker();
            });
    }

    // ------------------------------------------------------------------
    // Silo calendar: bags allocated and silos cracked, by day.
    // ------------------------------------------------------------------

    function initActivityCalendar() {
        if (typeof MacActivityCalendar === 'undefined') { return; }
        var fmtKg = MacActivityCalendar.formatKg;
        var runEntry = function (r, date) {
            var tags = [{ text: r.closed_at ? 'Cracked' : 'Cracking now', tone: r.closed_at ? 'green' : 'blue' }];
            if (r.volume_kg != null && Number(r.volume_kg) > 0) { tags.push({ text: fmtKg(r.volume_kg), tone: 'grey' }); }
            tags.push({ text: localTime(r.opened_at) + (r.closed_at ? '–' + localTime(r.closed_at) : ''), tone: 'grey' });
            if (r.closed_at && r.left_kg != null && Number(r.left_kg) > 0) { tags.push({ text: fmtKg(r.left_kg) + ' left', tone: 'amber' }); }
            return { date: date, title: 'Silo ' + r.silo_number, subtitle: String(r.batch_numbers || '').split(',').map(function (x) { return macBatchNo.format(x.trim()); }).join(', '), tags: tags };
        };
        MacActivityCalendar.create({
            mountId: 'siloActivityCalendarMount',
            idPrefix: 'siloActivityCalendar',
            title: 'Silo Calendar',
            icon: 'fa-calendar-check',
            intro: 'Days showing a count had silo activity. Click a day to see which bags went into which silo, and which silos were cracked, how many kg and when.',
            emptyDayText: 'No bags were allocated and no silos were cracked on this day.',
            emptyMonthText: 'No silo activity in this month.',
            loadMonth: function (fromIso, toIso) {
                return safe(dataFunctions.getSiloActivity(fromIso, toIso)).then(function (r) {
                    if (!isOk(r)) { return runsOnly(r); }
                    var entries = [];
                    (r.allocations || []).forEach(function (a) {
                        var bags = a.bag_nos || [];
                        var tags = [{ text: 'Allocated to silo ' + a.silo_number }];
                        tags.push({ text: bags.length + ' bag' + (bags.length === 1 ? '' : 's') + ' · ' + fmtKg(a.bag_kg), tone: 'grey' });
                        if (Number(a.removed_kg) > 0) { tags.push({ text: 'Pre-sizer ' + fmtKg(a.removed_kg), tone: 'amber' }); }
                        entries.push({ date: a.day, title: macBatchNo.format(a.batch_number || 'Batch'), subtitle: a.grower_name || '', tags: tags });
                    });
                    (r.runs || []).forEach(function (run) { entries.push(runEntry(run, run.day)); });
                    return entries;
                });
                // Database without migration 20261016090000: still show cracking runs from the log.
                function runsOnly(failed) {
                    console.warn('[Silo Allocation] get_silo_activity unavailable, showing cracking runs only:', errText(failed, ''));
                    return safe(dataFunctions.getSiloRuns(500)).then(function (r) {
                        if (!isOk(r)) { throw new Error(errText(r, 'Could not load silo activity.')); }
                        return (r.runs || []).map(function (run) {
                            return runEntry(run, MacActivityCalendar.dayOf(run.closed_at || run.opened_at));
                        }).filter(function (e) { return e.date >= fromIso && e.date <= toIso; });
                    });
                }
            }
        });
    }

    return {
        init: function () {
            stopTicker();
            state.batchId = null;
            state.tally = null;
            if (dataFunctions.getKernelPipelineConfig) {
                dataFunctions.getKernelPipelineConfig().then(function (cfg) {
                    var bw = cfg && cfg.settings && cfg.settings.bag_weighing;
                    state.siloUnweighed = bw && bw.silo_unweighed === 'block' ? 'block' : 'allow';
                }).catch(function () { /* server re-checks; the default only shapes the wording */ });
            }
            state.pickedKernel = null;
            state.afterChange = null;
            state.extRuns = [];
            state.period = { mode: 'week', anchor: todayStr() };
            state.periodRuns = null;
            state.allocOpen = true;   // Allocate bags lives in a dialog now (+ Add bags / + New storage record)
            state.moistLoaded = false;
            state.waitShut = false;
            bindEvents();
            applyAllocOpen();
            initActivityCalendar();
            load();
            // Storage areas (moved here from Receiving, 30 Nov 2026): grower_intake_bags.js draws them as tanks.
            var handoff = (typeof _appRouter !== 'undefined' && _appRouter.takeHandoff) ? _appRouter.takeHandoff('silo-allocation-grid') : null;
            if (typeof _giBags !== 'undefined') {
                _giBags.init();
                if (_giBags.setOnLoad) { _giBags.setOnLoad(function () { if (document.getElementById('siloAllocationModule')) { renderBags(); } }); }
                _giBags.load();
                if (handoff && (handoff.placeBags || handoff.storage) && _giBags.openStorage) {
                    _giBags.openStorage({ placeBags: !!handoff.placeBags, storage: true });
                }
            }
        },
        destroy: stopTicker,
        /** The silo dialogs for Production > Cracking: use({ overview, runs, afterChange }) first. */
        actions: {
            use: function (o) {
                o = o || {};
                state.overview = o.overview || state.overview;
                state.extRuns = o.runs || [];
                state.afterChange = typeof o.afterChange === 'function' ? o.afterChange : null;
            },
            open: function (no) { openSiloNow(no); },
            close: function (no) { closeSiloNow(no); },
            cancelOpen: function (no) { cancelOpen(no); },
            editTimes: function (id) { editTimes(id); }
        }
    };
})();
