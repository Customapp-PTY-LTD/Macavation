/**
 * Kernel shift maths: shared by the production-stages pop-up and Kernel Production > Shift entry.
 *
 * Both screens save into the SAME place: one entry per date in kernel.washing_data / sorting_data /
 * packing_data (upsert_kernel_production replaces the entry for that stage + date). This file builds
 * those entries from typed numbers with the same field names and derived totals the pop-up stores,
 * so a day typed on Shift entry opens identically in the pop-up and vice versa.
 *
 * Also MacView's washing checks (Mike's spec, MacView M:1281 and M:1367):
 *  - mass balance: kg out (floaters + sinkers) against kg in; under 2% green, 2-5% amber, over 5% red;
 *  - "more than was cracked": kernel into the bath + waste, all days so far, above 105% of kg cracked.
 *
 * Pure functions, no DOM. Loaded in the browser (window.KernelShiftMaths) and by
 * scripts/verify-kernel-shift-maths.mjs under Node.
 */
(function (root, factory) {
    var api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.KernelShiftMaths = api;
}(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    /** Fixed carton weight (kg). Same value as the pop-up, job card and stock screens; making it changeable is a follow-up. */
    var KG_PER_CARTON = 11.34;

    // crates field -> kg field -> Settings crate factor key (same pairs as the pop-up's crateKgPairs).
    var WASH_PAIRS = [
        { crates: 'crates_in', kg: 'qty_in', key: 'washing.in', label: 'Into the bath' },
        { crates: 'floater_crates', kg: 'floater_qty', key: 'washing.floater', label: 'Floaters out' },
        { crates: 'sinker_crates', kg: 'sinker_qty', key: 'washing.sinker', label: 'Sinkers out' }
    ];
    var WASH_WASTE = [
        { kg: 'waste_shellfines', label: 'Shell fines' },
        { kg: 'waste_compost', label: 'Compost' }
    ];
    var SORT_IN = [
        { crates: 'floater_crates_in', kg: 'floater_qty_in', key: 'sorting.floater_in', label: 'Floaters in' },
        { crates: 'sinker_crates_in', kg: 'sinker_qty_in', key: 'sorting.sinker_in', label: 'Sinkers in' }
    ];
    var SORT_STYLES = [
        { crates: 'style0_crates', kg: 'style0_qty', key: 'sorting.style_0', label: '0', group: 'sk' },
        { crates: 'style1_crates', kg: 'style1_qty', key: 'sorting.style_1', label: '1', group: 'sk' },
        { crates: 'style1s_crates', kg: 'style1s_qty', key: 'sorting.style_1S', label: '1S', group: 'sk' },
        { crates: 'style4l_crates', kg: 'style4l_qty', key: 'sorting.style_4L', label: '4L', group: 'sk' },
        { crates: 'style5_crates', kg: 'style5_qty', key: 'sorting.style_5', label: '5', group: 'sk' },
        { crates: 'style6_crates', kg: 'style6_qty', key: 'sorting.style_6', label: '6', group: 'sk' },
        { crates: 'style78_crates', kg: 'style78_qty', key: 'sorting.style_78', label: '7/8', group: 'sk' },
        { crates: 'butterlow_crates', kg: 'butterlow_qty', key: 'sorting.butterlow', label: 'Butter low oil', group: 'bt' }
    ];
    var SORT_WASTE = [
        { kg: 'oil_qty', label: 'Oil out' },
        { kg: 'compost_qty', label: 'Compost out' }
    ];
    var PACK_STYLES = [
        { id: 'sk_sp', label: 'SP', group: 'sk' },
        { id: 'sk_0', label: '0', group: 'sk' },
        { id: 'sk_1', label: '1', group: 'sk' },
        { id: 'sk_1s', label: '1S', group: 'sk' },
        { id: 'sk_4l', label: '4L', group: 'sk' },
        { id: 'sk_5', label: '5', group: 'sk' },
        { id: 'sk_6', label: '6', group: 'sk' },
        { id: 'bt_78', label: '7/8', group: 'bt' },
        { id: 'bt_high', label: 'Butter high oil', group: 'bt' },
        { id: 'bt_low', label: 'Butter low oil', group: 'bt' }
    ];

    /**
     * Typed number -> number; blank or junk -> null. Same rule as _common.parseKg: "1,000.00" -> 1000,
     * "12,5" / "12,50" (SA decimal comma, 1-2 digits) -> 12.5, "1,000" stays a thousands separator.
     */
    function num(v) {
        if (v == null || v === '') return null;
        if (typeof v === 'number') return isFinite(v) ? v : null;
        var s = String(v).replace(/\s/g, '');
        if (/^-?\d+,\d{1,2}$/.test(s)) s = s.replace(',', '.');
        s = s.replace(/,/g, '');
        if (s === '') return null;
        var n = parseFloat(s);
        return isFinite(n) ? n : null;
    }
    function r2(n) { return Math.round(n * 100) / 100; }
    /** Stored form: plain number string ("1234.5"), '' when blank. Matches the pop-up's _kgPlain. */
    function str(n) { return n == null ? '' : String(r2(n)); }
    function sumOf(vals) {
        var any = false, t = 0;
        vals.forEach(function (v) { if (v != null) { any = true; t += v; } });
        return any ? t : null;
    }

    /** kg for a crates/kg pair: crates x factor when Settings has a factor, else the typed kg. */
    function pairKg(pair, typed, factors) {
        var f = factors && factors[pair.key];
        var crates = num(typed[pair.crates]);
        if (f) return crates == null ? null : crates * f;
        return num(typed[pair.kg]);
    }

    // Totals the pop-up's enrichProductionStageCalculations adds only when > 0. Dropped from a stored entry before
    // rebuilding, so a cleared or lowered figure never leaves an old total behind.
    var DERIVED = {
        wash: ['total_qty', 'floater_total', 'sinker_total', 'total_output', 'total_in', 'qty_diff', 'recovery', 'total_crates', 'crate_diff', 'waste_total'],
        sort: ['total_in', 'total_output', 'recovery', 'sound_crates', 'sound_qty', 'butter_crates', 'butter_qty',
            'style0_weight', 'style1_weight', 'style1s_weight', 'style4l_weight', 'style5_weight', 'style6_weight', 'style78_weight'],
        pack: ['total_sk_kg', 'total_bt_kg', 'total_sk_cartons', 'total_bt_cartons']
    };

    /** Stored entry for the date (fields Shift entry doesn't show are kept, e.g. peracetic tests, signature), minus derived totals. */
    function copyExisting(existing, date, stage) {
        var out = {};
        var drop = DERIVED[stage] || [];
        if (existing && typeof existing === 'object') {
            Object.keys(existing).forEach(function (k) { if (drop.indexOf(k) === -1) out[k] = existing[k]; });
        }
        out.date = date;
        return out;
    }

    /** Same rule as the pop-up's hasMeaningfulStageData: any non-blank text, true tick or number besides the date. */
    function hasData(e) {
        if (!e || typeof e !== 'object') return false;
        return Object.keys(e).some(function (k) {
            if (k === 'date') return false;
            var v = e[k];
            if (typeof v === 'boolean') return v;
            if (v == null) return false;
            if (typeof v === 'string') return v.trim() !== '';
            return true;
        });
    }

    /**
     * Washing entry for one batch-day. existing = the stored entry for that date (kept for fields Shift entry
     * does not show, e.g. peracetic tests); typed = { crates_in, qty_in, ..., waste_shellfines, waste_compost, finished }.
     */
    function buildWashing(existing, date, typed, factors) {
        var e = copyExisting(existing, date, 'wash');
        WASH_PAIRS.forEach(function (p) {
            e[p.crates] = str(num(typed[p.crates]));
            e[p.kg] = str(pairKg(p, typed, factors));
        });
        WASH_WASTE.forEach(function (w) { e[w.kg] = str(num(typed[w.kg])); });
        var cIn = num(e.crates_in), cF = num(e.floater_crates), cS = num(e.sinker_crates);
        var outC = (cF || 0) + (cS || 0);
        e.total_crates = outC ? str(outC) : '';
        e.crate_diff = (cIn != null || cF != null || cS != null) ? str((cIn || 0) - outC) : '';
        var kIn = num(e.qty_in), kF = num(e.floater_qty), kS = num(e.sinker_qty);
        var outK = (kF || 0) + (kS || 0);
        e.total_qty = (kF != null || kS != null) ? str(outK) : '';
        e.qty_diff = (kIn != null || kF != null || kS != null) ? str((kIn || 0) - outK) : '';
        var waste = sumOf([num(e.waste_shellfines), num(e.waste_compost)]);
        e.waste_total = waste ? str(waste) : '';
        e.finished = typed.finished === true;
        // MacView: only a closed washing day sends its crates on to Sorting; finishing the batch closes the day.
        e.closed = typed.closed === true || e.finished;
        if (typed.notes !== undefined) e.notes = String(typed.notes || '').trim();
        return e;
    }

    function buildSorting(existing, date, typed, factors) {
        var e = copyExisting(existing, date, 'sort');
        SORT_IN.concat(SORT_STYLES).forEach(function (p) {
            e[p.crates] = str(num(typed[p.crates]));
            e[p.kg] = str(pairKg(p, typed, factors));
        });
        SORT_WASTE.forEach(function (w) { e[w.kg] = str(num(typed[w.kg])); });
        var skC = 0, skK = 0, btC = 0, btK = 0;
        SORT_STYLES.forEach(function (p) {
            var c = num(e[p.crates]) || 0, k = num(e[p.kg]) || 0;
            if (p.group === 'sk') { skC += c; skK += k; } else { btC += c; btK += k; }
        });
        e.sound_crates = skC ? str(skC) : '';
        e.sound_qty = skK ? str(skK) : '';
        e.butter_crates = btC ? str(btC) : '';
        e.butter_qty = btK ? str(btK) : '';
        e.finished = typed.finished === true;
        // MacView: only a closed sorting day sends the batch on to Packing; finishing the batch closes the day.
        e.closed = typed.closed === true || e.finished;
        if (typed.notes !== undefined) e.notes = String(typed.notes || '').trim();
        return e;
    }

    function buildPacking(existing, date, typed) {
        var e = copyExisting(existing, date, 'pack');
        var sk = 0, bt = 0;
        PACK_STYLES.forEach(function (s) {
            var c = num(typed[s.id + '_cartons']);
            e[s.id + '_cartons'] = str(c);
            e[s.id + '_qty'] = c ? str(c * KG_PER_CARTON) : '';
            if (s.group === 'sk') sk += c || 0; else bt += c || 0;
        });
        e.sk_total_cartons = sk ? str(sk) : '';
        e.sk_total_qty = sk ? str(sk * KG_PER_CARTON) : '';
        e.bt_total_cartons = bt ? str(bt) : '';
        e.bt_total_qty = bt ? str(bt * KG_PER_CARTON) : '';
        e.totals_cartons = (sk + bt) ? str(sk + bt) : '';
        e.totals_qty = (sk + bt) ? str((sk + bt) * KG_PER_CARTON) : '';
        e.finished = typed.finished === true;
        if (typed.notes !== undefined) e.notes = String(typed.notes || '').trim();
        return e;
    }

    /**
     * MacView's day close (washSave / sortSave closed flag, counted as f.closed !== false): a washing or
     * sorting day saved without closing it stays on its step. Entries saved before the flag existed
     * (and entries from the production pop-up) carry no flag and count as closed, as in MacView.
     */
    function isClosed(e) { return !!e && e.closed !== false; }
    /** Washed out of the bath on a closed day (floating / sinking crates or kg): MacView's wash.fcc + wash.scc. */
    function washedOutClosed(e) {
        if (!isClosed(e)) return 0;
        return (num(e.floater_crates) || 0) + (num(e.sinker_crates) || 0) || (num(e.floater_qty) || 0) + (num(e.sinker_qty) || 0);
    }
    /** Sorted on a closed day, every style including butter and rejects (oil out): MacView's sort.cc. */
    function sortedClosed(e) {
        if (!isClosed(e)) return 0;
        return (num(e.sound_crates) || 0) + (num(e.butter_crates) || 0) || (num(e.sound_qty) || 0) + (num(e.butter_qty) || 0) + (num(e.oil_qty) || 0);
    }

    /** The stored entry for a date in a stage array (dates may carry a time part). */
    function entryFor(arr, date) {
        if (!Array.isArray(arr) || !date) return null;
        for (var i = 0; i < arr.length; i++) {
            var d = arr[i] && arr[i].date ? String(arr[i].date).slice(0, 10) : '';
            if (d === date) return arr[i];
        }
        return null;
    }

    /** Key-order-independent equality, used to tell whether a batch-day changed since the screen loaded. */
    function canonical(v) {
        if (v == null) return 'null';
        if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
        if (typeof v === 'object') {
            return '{' + Object.keys(v).sort().map(function (k) { return JSON.stringify(k) + ':' + canonical(v[k]); }).join(',') + '}';
        }
        return JSON.stringify(v);
    }
    function sameEntry(a, b) { return canonical(a || null) === canonical(b || null); }

    /** kg cracked on a cracking entry: volume_cracked, else the legacy end / total quantity (pop-up's crackKgCracked). */
    function crackKg(c) {
        if (!c) return null;
        var keys = ['volume_cracked', 'endqty1', 'totalqty'];
        for (var i = 0; i < keys.length; i++) {
            var n = num(c[keys[i]]);
            if (n != null) return n;
        }
        return null;
    }
    function crackedTotal(crackingArr) {
        return (Array.isArray(crackingArr) ? crackingArr : []).reduce(function (t, c) { return t + (crackKg(c) || 0); }, 0);
    }

    /** MacView's balance colour for |unaccounted| / base: under 2% good, 2-5% warn, over 5% bad. */
    function balanceClass(diff, base) {
        if (!base) return '';
        var p = Math.abs(diff) / base * 100;
        return p < 2 ? 'good' : p <= 5 ? 'warn' : 'bad';
    }

    /** One washing day: kg in vs kg out (floaters + sinkers). Null until both sides are known. */
    function washBalance(entry) {
        var kIn = num(entry && entry.qty_in);
        var kOut = sumOf([num(entry && entry.floater_qty), num(entry && entry.sinker_qty)]);
        if (!kIn || kOut == null) return null;
        var diff = kOut - kIn;
        return { inKg: r2(kIn), outKg: r2(kOut), diffKg: r2(diff), pct: r2(diff / kIn * 100), cls: balanceClass(diff, kIn) };
    }

    /**
     * Kernel into the bath + washing waste over every day so far (this date's entry replaced by `entry`),
     * against kg cracked for the batch. over = more than 105% of cracked (MacView's tolerance).
     */
    function bathCheck(crackingArr, washingArr, date, entry) {
        var cracked = crackedTotal(crackingArr);
        var acc = 0;
        (Array.isArray(washingArr) ? washingArr : []).forEach(function (w) {
            var d = w && w.date ? String(w.date).slice(0, 10) : '';
            if (d === date) return;
            acc += (num(w.qty_in) || 0) + (num(w.waste_shellfines) || 0) + (num(w.waste_compost) || 0);
        });
        if (entry) acc += (num(entry.qty_in) || 0) + (num(entry.waste_shellfines) || 0) + (num(entry.waste_compost) || 0);
        return { crackedKg: r2(cracked), accountedKg: r2(acc), over: cracked > 0 && acc > cracked * 1.05 };
    }

    /** Shell bag kg on a cracking-sheet entry (shell_qty1..N, in bag order); blanks dropped. */
    function shellBags(crackEntry) {
        if (!crackEntry) return [];
        var n = [];
        Object.keys(crackEntry).forEach(function (k) {
            var m = /^shell_qty(\d+)$/.exec(k);
            if (m) n.push(+m[1]);
        });
        n.sort(function (a, b) { return a - b; });
        var out = [];
        n.forEach(function (i) { var v = num(crackEntry['shell_qty' + i]); if (v != null && v > 0) out.push(v); });
        return out;
    }
    function shellKg(crackEntry) { return shellBags(crackEntry).reduce(function (t, v) { return t + v; }, 0); }

    /**
     * Cracking-sheet entry with its shell bags replaced (the pop-up's own fields: shell_bagN label,
     * shell_batchN, shell_qtyN kg, shell_total). Everything else on the sheet is kept as stored.
     */
    function withShellBags(existing, date, bagsKg) {
        var e = {};
        var old = existing && typeof existing === 'object' ? existing : {};
        Object.keys(old).forEach(function (k) { if (!/^shell_(bag|qty|batch)\d+$/.test(k) && k !== 'shell_total') e[k] = old[k]; });
        e.date = date;
        var t = 0;
        (bagsKg || []).forEach(function (v, i) {
            var n = i + 1;
            e['shell_bag' + n] = old['shell_bag' + n] != null && String(old['shell_bag' + n]).trim() !== '' ? old['shell_bag' + n] : String(n);
            e['shell_batch' + n] = old['shell_batch' + n] != null ? old['shell_batch' + n] : '';
            e['shell_qty' + n] = str(v);
            t += v;
        });
        e.shell_total = (bagsKg || []).length ? str(t) : '';
        return e;
    }

    /**
     * MacView's washing mass balance for one batch, all washing to date (this date's washing replaced by
     * `entry`, this date's shell bags by `todayShellKg`): NIS cracked = kernel into the bath + waste
     * (shell bags from the cracking sheet, shell fines, compost). unaccounted = cracked - accounted;
     * cls colours |unaccounted| / cracked; over = accounted above 105% of cracked.
     */
    function washMassBalance(crackingArr, washingArr, date, entry, todayShellKg) {
        var cracked = crackedTotal(crackingArr);
        var inKg = 0, waste = 0;
        (Array.isArray(washingArr) ? washingArr : []).forEach(function (w) {
            var d = w && w.date ? String(w.date).slice(0, 10) : '';
            if (d === date) return;
            inKg += num(w.qty_in) || 0;
            waste += (num(w.waste_shellfines) || 0) + (num(w.waste_compost) || 0);
        });
        (Array.isArray(crackingArr) ? crackingArr : []).forEach(function (c) {
            var d = c && c.date ? String(c.date).slice(0, 10) : '';
            if (d !== date) waste += shellKg(c);
        });
        if (entry) {
            inKg += num(entry.qty_in) || 0;
            waste += (num(entry.waste_shellfines) || 0) + (num(entry.waste_compost) || 0);
        }
        waste += todayShellKg != null ? (num(todayShellKg) || 0) : shellKg(entryFor(crackingArr, date));
        var acc = inKg + waste, un = cracked - acc;
        return {
            crackedKg: r2(cracked), inKg: r2(inKg), wasteKg: r2(waste), accountedKg: r2(acc), unaccountedKg: r2(un),
            pct: cracked ? r2(Math.abs(un) / cracked * 100) : null, cls: balanceClass(un, cracked), over: cracked > 0 && acc > cracked * 1.05
        };
    }

    return {
        KG_PER_CARTON: KG_PER_CARTON,
        WASH_PAIRS: WASH_PAIRS, WASH_WASTE: WASH_WASTE,
        SORT_IN: SORT_IN, SORT_STYLES: SORT_STYLES, SORT_WASTE: SORT_WASTE,
        PACK_STYLES: PACK_STYLES,
        num: num,
        buildWashing: buildWashing, buildSorting: buildSorting, buildPacking: buildPacking,
        entryFor: entryFor, sameEntry: sameEntry, hasData: hasData,
        isClosed: isClosed, washedOutClosed: washedOutClosed, sortedClosed: sortedClosed,
        crackKg: crackKg, crackedTotal: crackedTotal,
        balanceClass: balanceClass, washBalance: washBalance, bathCheck: bathCheck,
        shellBags: shellBags, shellKg: shellKg, withShellBags: withShellBags, washMassBalance: washMassBalance
    };
}));
