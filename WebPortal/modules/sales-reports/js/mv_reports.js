/**
 * Reports, exactly like MacView's (Henry, 13 Dec 2026).
 *
 * MacView (Insight > Reports) draws a live, branded A4 report for a report type (Director's, Intake,
 * Stock, Production, Sales, Quality) and a period (day, week, month, quarter, financial year, custom).
 * Comments are drafted from the figures; each must be approved before the PDF can be downloaded, and
 * "Download PDF" saves exactly the pages on screen. This file is MacView's report code, ported as
 * closely as possible: the report builders (repData, sec*, oilBlocks, monthly management report,
 * repDrafts, repDraw pagination, repPdf) are MacView's own, line for line where they can be.
 *
 * What changes is only where the figures come from. MacView reads its own collections; here one RPC,
 * get_macview_report_data (migration 20261213150000), hands over the same rows in MacView's shapes,
 * built on the Home dashboard's get_macview_dashboard_data so the two always agree:
 *   - stock by location comes from Macavation's bag locations (get_intake_bag_overview), not MacView's
 *     receipts; for a period that ended in the past, NIS on hand is worked back from today
 *     (on hand now - received since + cracked since), because Macavation keeps no stock history by place;
 *   - oil raws on hand come from Macavation's oil raw materials count (get_oil_raw_materials, as of the
 *     period end for a past period);
 *   - comments are kept in macview_report_notes (get/save_macview_report_notes).
 *
 * Security: report HTML is built from strings, as in MacView; every database or user value is passed
 * through esc() before it is placed in markup. Comments are plain text (innerText / textarea value).
 * Events are bound on the host element and removed by destroy().
 */
var _mvReports = (function () {
    'use strict';

    /* ---------------------------------------------------------------- base helpers (MacView) */
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const num = v => { const n = typeof v === 'number' ? v : parseFloat(String(v ?? '').replace(/[,\sR]/g, '')); return isNaN(n) ? 0 : n; };
    const has = v => v !== null && v !== undefined && v !== '' && !(typeof v === 'number' && isNaN(v));
    const fmt = (n, d = 0) => (!has(n) || isNaN(n)) ? '–' : Number(n).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
    const sum = (a, k) => a.reduce((s, x) => s + num(typeof k === 'function' ? k(x) : x[k]), 0);
    const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    const addDays = (s, n) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
    const addMonths = (s, n) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 10); };
    const dDiff = (a, b) => Math.round((new Date(b + 'T00:00:00Z') - new Date(a + 'T00:00:00Z')) / 864e5);
    const fdate = s => { if (!s) return '–'; const d = new Date(s + 'T00:00:00Z'); return d.toLocaleDateString('en-ZA', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }); };
    const isoD = d => d.toISOString().slice(0, 10);
    function isoWeekOf(s) { const d = new Date(s + 'T00:00:00Z'), day = (d.getUTCDay() + 6) % 7; d.setUTCDate(d.getUTCDate() - day + 3); const y = d.getUTCFullYear(), j4 = new Date(Date.UTC(y, 0, 4)); return { y, w: 1 + Math.round(((d - j4) / 864e5 - 3 + ((j4.getUTCDay() + 6) % 7)) / 7) }; }
    function weekRange(y, w) { const j4 = new Date(Date.UTC(y, 0, 4)), mon = new Date(j4); mon.setUTCDate(j4.getUTCDate() - ((j4.getUTCDay() + 6) % 7) + (w - 1) * 7); const a = isoD(mon); return [a, addDays(a, 6)]; }
    const fyOf = s => { const [y, m] = s.split('-').map(Number); return m >= 4 ? y + 1 : y; };
    const fyRange = ye => [`${ye - 1}-04-01`, `${ye}-03-31`];
    const fqOf = s => { const m = +s.slice(5, 7); return { ye: fyOf(s), q: m >= 4 ? Math.floor((m - 4) / 3) + 1 : 4 }; };
    const quarterRange = (ye, q) => { const sm = [4, 7, 10, 1][q - 1], y = q === 4 ? ye : ye - 1, a = `${y}-${String(sm).padStart(2, '0')}-01`; return [a, addDays(addMonths(a, 3), -1)]; };
    const fmon = s => new Date(s + 'T00:00:00Z').toLocaleDateString('en-ZA', { month: 'short', timeZone: 'UTC' });
    const qLabel = (ye, q) => { const [a, b] = quarterRange(ye, q); return `YE${ye} Q${q} · ${fmon(a)}–${fmon(b)} ${b.slice(0, 4)}`; };
    const mEnd = s => addDays(addMonths(s.slice(0, 8) + '01', 1), -1);
    const shiftM = (s, n) => { const ms = addMonths(s.slice(0, 8) + '01', n), me = mEnd(ms); return s === mEnd(s) ? me : (ms.slice(0, 8) + s.slice(8) > me ? me : ms.slice(0, 8) + s.slice(8)); };
    function prevOf(a, b, mode) { const t = today(), e = b > t && a <= t ? t : b, mm = { mtd: 1, month: 1, quarter: 3, fy: 12, year: 12 }[mode], sd = { today: 1, day: 1, week: 7, '7d': 7, '30d': 30 }[mode] || dDiff(a, b) + 1;
        return mm ? [shiftM(a, -mm), shiftM(e, -mm), e] : [addDays(a, -sd), addDays(e, -sd), e]; }
    const prevWord = (mode, part) => ({ today: 'yesterday', day: 'the day before', '7d': 'previous 7 days', '30d': 'previous 30 days', mtd: 'same days last month', month: part ? 'same days last month' : 'last month', week: part ? 'same days last week' : 'last week', quarter: part ? 'same point last quarter' : 'last quarter', fy: part ? 'same point last year' : 'last financial year', year: part ? 'same point last year' : 'last year' }[mode] || 'previous period');
    function trendH(cur, prev, o = {}) {
        if (!has(prev) || !isFinite(prev) || !has(cur) || !isFinite(cur) || (!cur && !prev)) return '';
        const pv = o.f ? o.f(prev) : fmt(prev, 2); let d, txt;
        if (o.pts) { d = cur - prev; txt = fmt(Math.abs(d), 1) + ' pts'; } else { if (!prev) return `<div class="trd-r"><span class="trd up">▲ new</span><span>vs nil ${esc(o.word)}</span></div>`; d = (cur - prev) / Math.abs(prev) * 100; txt = fmt(Math.abs(d), 1) + '%'; }
        const c = Math.abs(d) < .05 ? 'flat' : d > 0 ? 'up' : 'down', cc = o.inv ? ({ up: 'down', down: 'up' }[c] || c) : c;
        return `<div class="trd-r" title="${esc(o.word)}: ${esc(pv)}"><span class="trd ${cc}">${c === 'up' ? '▲' : c === 'down' ? '▼' : '▬'} ${txt}</span><span>vs ${esc(o.word)} (${esc(pv)})</span></div>`; }
    const wavg = (rows, k) => { const x = rows.filter(r => has(r[k]) && num(r.net) > 0); const w = sum(x, 'net'); return w ? x.reduce((s, r) => s + num(r[k]) * num(r.net), 0) / w : null; };

    /* ---------------------------------------------------------------- data: one RPC, MacView shapes */
    let R = null, LOADING = null, HOST = null, ERR = '';
    const OILAT = {}, OILAT_BUSY = {};
    const arr = k => (R && Array.isArray(R[k])) ? R[k] : [];
    const SALE_PRODUCTS = [['ZRNMBGH', 'Kernel', 'Butter Grade – High Oil'], ['ZRNMBGL', 'Kernel', 'Butter Grade – Low Oil'], ['ZRNMS0', 'Kernel', 'Style 0'], ['ZRNMS1', 'Kernel', 'Style 1'], ['ZRNMS1S', 'Kernel', 'Style 1S'], ['ZRNMS4', 'Kernel', 'Style 4'], ['ZRNMS4S', 'Kernel', 'Style 4S'], ['ZRNMS5', 'Kernel', 'Style 5'], ['ZRNMS5M', 'Kernel', 'Style 5M'], ['ZRNMS6', 'Kernel', 'Style 6'], ['ZRNMSF', 'Kernel', 'Style Fines'], ['ZRNMSSP', 'Kernel', 'Style SP 75%W'], ['ZRNMNIS', 'Kernel', 'Nut in Shell (Crush)'], ['ZRFOM1', 'Oil', 'Food grade oil'], ['ZRCOM1', 'Oil', 'Crude grade oil'], ['ZRFPM1', 'Oil', 'Protein powder'], ['OILCAKE', 'Oil', 'Oil cake']];
    const saleName = c => (SALE_PRODUCTS.find(p => p[0] === c) || [c, '', c || 'Oil (kg not recorded)'])[2];
    const OIL_RAWS = [['ZRNMKC', 'Crude Grade Oil Kernel', 0.03], ['ZRNMKF', 'Food Grade Oil Kernel', 0.015], ['ZRNMKD', 'Kernel Dust', 0.03], ['ZRNMOSP', 'Cracker Dust', 0.05], ['OILCAKE', 'Oil Cake', null]];
    const oilName = c => (OIL_RAWS.find(p => p[0] === c) || [c, c || '–'])[1];
    let DC = null;
    /** The collections MacView's report reads, built once per load. */
    function D() {
        if (DC) return DC;
        const saleRow = k => x => { const kg = num(x.kg), v = has(x.value) ? num(x.value) : null; return { _k: k, date: x.date, customer: x.customer, code: x.code, invoice: x.invoice, cartons: num(x.cartons), kg, valueR: v, price: has(x.price) ? num(x.price) : (v != null && kg ? v / kg : null) }; };
        const oilrec = []; arr('oil_raws').forEach(r => [['crude', 'ZRNMKC'], ['fgk', 'ZRNMKF'], ['kdust', 'ZRNMKD'], ['cracker', 'ZRNMOSP']].forEach(([k, c]) => { if (num(r[k]) > 0) oilrec.push({ date: r.date, supplier: r.supplier, code: c, kg: num(r[k]) }); }));
        DC = {
            receipts: arr('receipts').filter(r => r.date), production: [], fg: [], packing: arr('packing').filter(p => p.date),
            dailyprod: arr('dailyprod').filter(x => x.date).map(x => ({ id: x.date, cracked: x.cracked, packed: x.packed })),
            sales: arr('kernel_sales').map(saleRow('Kernel')).concat(arr('oil_sales').map(saleRow('Oil'))).filter(x => x.date),
            oilrec, oilprod: arr('oilprod').filter(x => x.date), calendar: arr('calendar'), expected: arr('expected'), routes: arr('routes')
        };
        return DC;
    }
    const cfg = () => Object.assign({ locations: ['Drying Storage', 'Container Shelter', 'Engo Depot'], pvMarg: 2.5, pvOver: 3.5, ffaMarg: 0.5, ffaOver: 0.75 }, (R && R.mv_config) || {}, (R && R.mv_settings) || {});
    const SALES = (k = 'Kernel') => D().sales.filter(x => x._k === k);
    const saleVal = x => !num(x.kg) && has(x.valueR) ? Math.round(num(x.valueR) * 100) / 100 : Math.round(num(x.kg) * num(x.price) * 100) / 100;
    const OILP = () => D().oilprod;
    const OIL_DENS = 0.92;
    const prYield = (L, inp) => inp ? L * OIL_DENS / inp * 100 : null;
    const prIn = x => num(x.inKernel) + num(x.inFood) + num(x.inDust) + num(x.inCracker) * .5 + num(x.inShell);

    /* PV / FFA spec bands and missing lab results (MacView) */
    function band(k, v) { if (!has(v)) return null; const c = cfg(), m = c[k + 'Marg'], o = c[k + 'Over']; v = num(v); if (has(o) && v >= o) return 'over'; if (has(m) && v >= m) return 'marg'; return 'ok'; }
    const labMissing = r => [['moisture', 'Moisture'], ['pv', 'PV'], ['ffa', 'FFA']].filter(([k]) => !has(r[k])).map(x => x[1]);
    const qaOf = r => r.qa || 'Awaiting release';
    const loadGroup = r => has(r.loadId) && String(r.loadId).trim() ? [r, ...D().receipts.filter(x => x !== r && String(x.loadId || '').trim().toLowerCase() === String(r.loadId).trim().toLowerCase())] : [r];
    function transportOf(r) { const g = loadGroup(r), rate = g.reduce((a, x) => a + num(x.truckRate), 0), kg = sum(g, 'net'); if (!rate || !(num(r.net) > 0) || !kg) return null; return { rate, kg, n: g.length, share: rate * num(r.net) / kg, perKg: rate / kg }; }

    /* ---- MacView's working-day calendar: SA public holidays, then shutdowns / extra working days (as the Home dashboard) ---- */
    const easter = y => { const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451), mo = Math.floor((h + l - 7 * m + 114) / 31), da = (h + l - 7 * m + 114) % 31 + 1; return `${y}-${String(mo).padStart(2, '0')}-${String(da).padStart(2, '0')}`; };
    const HOL_CACHE = {};
    function saHolidays(y) {
        if (HOL_CACHE[y]) return HOL_CACHE[y];
        const e = easter(y), out = {};
        out[addDays(e, -2)] = 1; out[addDays(e, 1)] = 1;
        ['01-01', '03-21', '04-27', '05-01', '06-16', '08-09', '09-24', '12-16', '12-25', '12-26'].forEach(md => { const d = y + '-' + md; out[d] = 1; if (new Date(d + 'T00:00:00Z').getUTCDay() === 0) { let m = addDays(d, 1); while (out[m]) m = addDays(m, 1); out[m] = 1; } });
        return (HOL_CACHE[y] = out);
    }
    const CAL_W = { shutdown: 'off', holiday: 'off', working: 'on', half: 'half', event: 'none' };
    const calW = k => { const c = (cfg().calCats || []).find(x => x && x.k === k); return c ? c.w : (CAL_W[k] || 'none'); };
    function calOccs(e, from, to) {
        const len = e.endDate && e.endDate > e.date ? dDiff(e.date, e.endDate) : 0, rep = e.repeat || 'none', out = [], lim = e.until && e.until < to ? e.until : to;
        const add = s => { const en = addDays(s, len); if (s >= e.date && s <= lim && en >= from && s <= to && !(e.skip || []).includes(s)) out.push(s); };
        if (rep === 'none') add(e.date);
        else if (rep === 'weekly' || rep === 'fortnight') { const sp = rep === 'weekly' ? 7 : 14; let k = Math.max(0, Math.floor((dDiff(e.date, from) - len) / sp)); for (let n = 0; n < 400; n++, k++) { const s = addDays(e.date, k * sp); if (s > lim) break; add(s); } }
        else if (rep === 'monthly' || rep === 'yearly') { const sp = rep === 'yearly' ? 12 : 1; for (let k = 0; k < 600; k++) { const s = addMonths(e.date, k * sp); if (s > lim) break; add(s); } }
        else if (rep === 'lastfri') { for (let m = from.slice(0, 7) + '-01'; m <= to; m = addMonths(m, 1)) { let d = addDays(addMonths(m, 1), -1); while (new Date(d + 'T00:00:00Z').getUTCDay() !== 5) d = addDays(d, -1); add(d); } }
        return out;
    }
    const DW = {};
    function dayWork(d, line = 'kernel') {
        const key = d + line; if (key in DW) return DW[key];
        const ws = D().calendar.filter(e => e && e.date && (!e.scope || e.scope === 'all' || e.scope === line) && calOccs(e, d, d).length).map(e => calW(e.kind));
        const w = new Date(d + 'T00:00:00Z').getUTCDay(); let v = w > 0 && w < 6 ? 1 : 0;
        if (saHolidays(+d.slice(0, 4))[d]) v = 0; if (ws.includes('off')) v = 0; if (ws.includes('on')) v = 1; if (ws.includes('half')) v = 0.5;
        return (DW[key] = v);
    }
    const workDays = (a, b) => { let n = 0; for (let x = a; x <= b; x = addDays(x, 1)) n += dayWork(x); return n; };

    /* ---- cracking, packing and budgets (MacView) ---- */
    const crackTarget = () => num(cfg().crackTarget) || 5000;
    const wkCrackBudget = () => num((cfg().wkBudget || {}).nisCrack) || crackTarget() * 5;
    /** Cracked kg by day: MacView's cracking log, Macavation's closed silo runs after it, then the daily summary on days neither covers. */
    const crackRows = () => { const log = arr('cracking').concat(arr('silo_cracking')).filter(x => x && x.end && has(x.crackedKg)), have = new Set(log.map(x => String(x.end).slice(0, 10)));
        return log.map(x => ({ date: String(x.end).slice(0, 10), nisKg: num(x.crackedKg) })).concat(D().dailyprod.filter(x => num(x.cracked) > 0 && !have.has(x.id)).map(x => ({ date: x.id, nisKg: num(x.cracked) }))); };
    const nisCover = (nis, asAt) => { const from = asAt || today(), tg = crackTarget(), dd = tg ? nis / tg : 0; let x = from, left = dd, guard = 0; while (left > 0 && guard++ < 3000) { x = addDays(x, 1); left -= dayWork(x); } return { tg, dd, until: x, wk: dd > 0 ? dDiff(from, x) / 7 : 0 }; };
    const PK = () => D().packing;
    const pkCtnKg = p => num(p.cartonKg) || num(cfg().cartonKg) || 11.34;
    const pkStyleKg = (p, s) => num((p.styles || {})[s]) * pkCtnKg(p);
    const dpPackRows = () => { const hv = new Set(PK().map(x => x.date)); return D().dailyprod.filter(x => x.id && num(x.packed) > 0 && !hv.has(x.id)).map(x => ({ id: 'dp-' + x.id, synth: true, date: x.id, batch: '', styles: {}, sumKg: num(x.packed) })); };
    const pkMonthBudget = () => num(cfg().packMonth);
    const pkDayTarget = d => { const m = pkMonthBudget(); if (!m) return num(cfg().packTarget); const a = d.slice(0, 8) + '01', b = addDays(addMonths(a, 1), -1), n = workDays(a, b); return n ? m / n : 0; };
    const pkBudget = (a, b) => { let t = 0; for (let x = a; x <= b; x = addDays(x, 1)) t += dayWork(x) * pkDayTarget(x); return Math.round(t * 100) / 100; };

    /* ---- oil: recipe usage, cover and budget (MacView); on hand from Macavation's oil raws count ---- */
    const OIL_GROUPS = [['kernel', 'Oil kernel (crude + food grade)', ['ZRNMKC', 'ZRNMKF'], 3500], ['dust', 'Kernel dust', ['ZRNMKD'], 3000], ['cracker', 'Cracker dust', ['ZRNMOSP'], 10000]];
    const OIL_MAT = { ZRNMKC: 'crude_kernel', ZRNMKF: 'food_grade_kernel', ZRNMKD: 'kernel_dust', ZRNMOSP: 'cracker_dust' };
    const oilUse = () => Object.assign({ days: 4 }, cfg().oilUse || {});
    const oilDayWork = d => { const w = new Date(d + 'T00:00:00Z').getUTCDay(), n = num(oilUse().days) || 4; return w >= 1 && w <= n ? dayWork(d, 'oil') : 0; };
    /** Oil raws on hand by Macavation material, today or at the end of a past day (fetched once per day, then the report redraws). */
    function oilMats(asAt) {
        const o = asAt && asAt < today() ? OILAT[asAt] : (R && R.oil_now);
        if (asAt && asAt < today() && !OILAT[asAt] && !OILAT_BUSY[asAt] && typeof dataFunctions !== 'undefined' && dataFunctions.getOilRawMaterials) {
            OILAT_BUSY[asAt] = true;
            Promise.resolve(dataFunctions.getOilRawMaterials(asAt)).then(x => { OILAT[asAt] = x || { materials: [] }; if (HOST) repDraw(); }).catch(() => { OILAT[asAt] = { materials: [] }; });
        }
        const m = {}; ((o && o.materials) || []).forEach(x => { m[x.material] = num(x.on_hand_kg); }); return m;
    }
    const oilGroupKg = (g, asAt) => { const m = oilMats(asAt); return g[2].reduce((a, c) => a + num(m[OIL_MAT[c]]), 0); };
    const oilTotal = asAt => OIL_GROUPS.reduce((a, g) => a + oilGroupKg(g, asAt), 0);
    const oilCover = (g, extra = 0, asAt) => { const from = asAt || today(), per = num(oilUse()[g[0]] ?? g[3]), kg = oilGroupKg(g, asAt), dd = per ? (kg + (extra || 0)) / per : 0; let x = from, left = dd, guard = 0; while (left > 0 && guard++ < 3000) { x = addDays(x, 1); left -= oilDayWork(x); } return { g, kg, per, dd, until: x, wk: dd > 0 ? dDiff(from, x) / 7 : 0 }; };
    const OIL_MW = {};
    const oilMonthWork = ms => { if (!(ms in OIL_MW)) { let n = 0; for (let y = ms, me = mEnd(ms); y <= me; y = addDays(y, 1)) n += oilDayWork(y); OIL_MW[ms] = n; } return OIL_MW[ms]; };
    const oilBud = (k, a, b) => { const mo = Object.assign({ crude: 60000, food: 10000 }, cfg().oilMonth || {}), m = num(mo[k]); if (!m) return 0; let t = 0; for (let x = a; x <= b; x = addDays(x, 1)) { if (!oilDayWork(x)) continue; const n = oilMonthWork(x.slice(0, 8) + '01'); t += n ? m / n : 0; } return Math.round(t * 100) / 100; };

    /* ---- NIS stock by place: Macavation's bag locations, in MacView's shape {place: [{r, bags, kg}]} ---- */
    const DRY = () => { const d = cfg().drySilo || {}; return { n: Math.max(1, Math.round(num(d.n)) || 12), ideal: num(d.ideal) || 3500, cap: num(d.cap) || 4500 }; };
    const drySilos = () => Array.from({ length: DRY().n }, (_, i) => `Drying Silo ${i + 1}`);
    const isDryLoc = l => /^drying silo( \d+)?$/i.test(String(l || '').trim());
    const notKernel = l => /oil warehouse/i.test(String(l || ''));
    let SBL = null;
    function stockNow() {
        if (SBL) return SBL;
        const S = (R && R.stock_now) || {}, areas = S.areas || [], lab = c => { const a = areas.find(x => x.code === c); return a ? a.label : c; }, by = {}; let wait = 0;
        (S.batches || []).forEach(b => {
            const r = D().receipts.find(x => x.code === b.batch_number) || { code: b.batch_number, grower: b.grower_name, date: b.received_date, net: num(b.actual_wet_nis_kg) || num(b.wet_nis_received_kg) };
            const bags = b.bags || [];
            if (!bags.length) { wait += num(b.actual_wet_nis_kg) || num(b.wet_nis_received_kg); return; }
            const g = {};
            bags.forEach(bg => { if (bg.loc === 'cracked') return; const kg = has(bg.kg) ? num(bg.kg) : num(bg.est_kg); if (!bg.loc) { wait += kg; return; } const l = /^silo:/.test(bg.loc) ? 'Drying Silo ' + bg.loc.slice(5) : lab(bg.loc); (g[l] = g[l] || { bags: [], kg: 0 }); g[l].bags.push(bg.no); g[l].kg += kg; });
            Object.entries(g).forEach(([l, x]) => (by[l] = by[l] || []).push({ r, bags: x.bags, kg: x.kg, loc: l }));
        });
        return (SBL = { by, wait, labels: areas.filter(a => !a.retired).map(a => a.label) });
    }
    const stockByLoc = () => stockNow().by;
    const stockLocs = by => { const l = (stockNow().labels.length ? stockNow().labels : cfg().locations).filter(x => !notKernel(x) && !isDryLoc(x)); Object.keys(by || {}).forEach(x => { if (!l.includes(x) && !isDryLoc(x) && (by[x] || []).length) l.push(x); });
        const ORD = ['drying storage', 'container shelter', 'engo depot'], o = x => { const i = ORD.indexOf(String(x).toLowerCase()); return i < 0 ? 99 : i; };
        return l.map((x, i) => [x, i]).sort((a, b) => o(a[0]) - o(b[0]) || a[1] - b[1]).map(x => x[0]); };
    /** Past period: NIS on hand at its end, worked back from today (Macavation keeps no stock history by place). */
    function stockAt(asAt) {
        const n = stockNow(), now = Object.values(n.by).flat().reduce((a, x) => a + x.kg, 0) + n.wait, t = today();
        const recv = sum(D().receipts.filter(r => r.date > asAt && r.date <= t), 'net'), crk = sum(crackRows().filter(r => r.date > asAt && r.date <= t), 'nisKg');
        return { by: { 'All stores (worked back from today)': [{ r: {}, bags: [], kg: Math.max(0, now - recv + crk) }] }, wait: 0 };
    }

    /* ---------------------------------------------------------------- permissions, people, messages */
    const perm = k => { try { return typeof window.hasAction === 'function' && !!window.hasAction(k); } catch (e) { return false; } };
    const repCanApprove = () => perm('reports.report.publish');
    const canWrite = () => repCanApprove() || perm('reports.report.edit');
    // WhatsApp: the Director's report for a whole week or month (the WhatsApp templates are weekly and monthly).
    const repCanSend = () => perm('reports.report.send') && RP.type === 'directors' && (RP.span === 'week' || RP.span === 'month') && typeof window.ReportWhatsappSend !== 'undefined';
    const meName = () => { try { const u = Session.get('user') || {}; return String(u.full_name || u.name || ((u.first_name || '') + ' ' + (u.last_name || '')).trim() || u.email || ''); } catch (e) { return ''; } };
    const meId = () => { try { return dataFunctions.getCurrentUserId(); } catch (e) { return null; } };
    const toast = t => { if (typeof Swal !== 'undefined' && Swal.fire) Swal.fire({ toast: true, position: 'bottom-end', timer: 2600, showConfirmButton: false, icon: 'info', title: t }); };
    const $ = s => HOST ? HOST.querySelector(s) : null;

    /* ---------- Reports: a live, branded A4 report you shape by type and period, saved as PDF (MacView) ---------- */
    const REP_TYPES = [['directors', "Director's"], ['intake', 'Intake'], ['stock', 'Stock'], ['production', 'Production'], ['sales', 'Sales'], ['quality', 'Quality']];
    const REP_SPANS = [['day', 'Day'], ['week', 'Week'], ['month', 'Month'], ['quarter', 'Quarter'], ['year', 'Financial year'], ['custom', 'Custom']];
    const RP = { type: 'directors', span: 'week', anchor: null, from: null, to: null, notes: {}, busy: false, memo: {} };
    const missOpen = {};
    const fdS = d => new Date(d + 'T00:00:00').toLocaleDateString('en-ZA', { day: 'numeric', month: 'short' });
    const fRr = v => has(v) && isFinite(v) && v ? 'R ' + fmt(v, 2) : '–';
    const fKk = v => has(v) && isFinite(v) && v ? fmt(v, 2) + ' kg' : '–';
    function repRange(span, a) {
        if (span === 'day') return [a, a];
        if (span === 'week') { const w = isoWeekOf(a); return weekRange(w.y, w.w); }
        if (span === 'month') { const f = a.slice(0, 8) + '01'; return [f, addDays(addMonths(f, 1), -1)]; }
        if (span === 'quarter') { const q = fqOf(a); return quarterRange(q.ye, q.q); }
        if (span === 'year') return fyRange(fyOf(a));
        return [RP.from || a, RP.to || a];
    }
    function repSet(span, anchor) { RP.span = span; if (span !== 'custom') { RP.anchor = anchor || RP.anchor || addDays(today(), -7); [RP.from, RP.to] = repRange(span, RP.anchor); } }
    function repStep(dir) { const a = RP.anchor || RP.from, n = { day: [1, 0], week: [7, 0], month: [0, 1], quarter: [0, 3], year: [0, 12] }[RP.span]; if (!n) return; RP.anchor = n[0] ? addDays(a, n[0] * dir) : addMonths(a, n[1] * dir); repSet(RP.span, RP.anchor); }
    function repLabel() { const { from: f, to: t, span } = RP;
        if (span === 'day') return fdate(f); if (span === 'week') { const w = isoWeekOf(f); return `Week ${w.w} · ${fdS(f)} – ${fdS(t)} ${t.slice(0, 4)}`; }
        if (span === 'month') return new Date(f + 'T00:00:00').toLocaleDateString('en-ZA', { month: 'long', year: 'numeric' });
        if (span === 'quarter') { const q = fqOf(f); return qLabel(q.ye, q.q); } if (span === 'year') return `YE${fyOf(f)} · ${fmon(f)} ${f.slice(0, 4)} – ${fmon(t)} ${t.slice(0, 4)}`;
        return `${fdS(f)} ${f.slice(0, 4)} – ${fdS(t)} ${t.slice(0, 4)}`; }
    const repDays = () => Math.round((new Date(RP.to + 'T00:00:00Z') - new Date(RP.from + 'T00:00:00Z')) / 864e5) + 1;
    function repBuckets() { const { from: f, to: t } = RP, d = repDays(), out = [];
        if (d <= 1) return []; if (d <= 14) { for (let x = f; x <= t; x = addDays(x, 1)) out.push({ l: new Date(x + 'T00:00:00').toLocaleDateString('en-ZA', { weekday: 'short', day: 'numeric' }), a: x, b: x }); return out; }
        if (d <= 100) { let w = isoWeekOf(f), [a] = weekRange(w.y, w.w); for (; a <= t; a = addDays(a, 7)) { const b = addDays(a, 6); out.push({ l: 'W' + isoWeekOf(a).w, a: a < f ? f : a, b: b > t ? t : b }); } return out; }
        for (let a = f.slice(0, 8) + '01'; a <= t; a = addMonths(a, 1)) { const b = addDays(addMonths(a, 1), -1); out.push({ l: fmon(a), a: a < f ? f : a, b: b > t ? t : b }); } return out; }
    const inP = d => d && d >= RP.from && d <= RP.to;
    const budget = () => cfg().wkBudget || {};
    /* monthly budget for a period: whole calendar months count in full; other days at (month ÷ 4) per 7 days */
    const mScale = (m, a, b) => { if (!has(m) || !num(m)) return null; m = num(m); let t = 0, x = a; while (x <= b) { const ms = x.slice(0, 8) + '01', me = addDays(addMonths(ms, 1), -1); if (x === ms && me <= b) { t += m; x = addDays(me, 1); } else { t += m / 4 / 7; x = addDays(x, 1); } } return Math.round(t * 100) / 100; };
    const moBud = () => cfg().moBudget || {};
    /* weekly budget for a period: production budgets (line = 'kernel' | 'oil') follow the working days on the company calendar, so shutdowns, stops and public holidays shrink the budget; sales budgets stay on calendar days */
    const bScale = (wk, a, b, line) => { if (!has(wk) || !num(wk)) return null; if (line) { let n = 0; for (let x = a; x <= b; x = addDays(x, 1)) n += line === 'oil' ? oilDayWork(x) : dayWork(x); return num(wk) * n / (line === 'oil' ? (num(oilUse().days) || 4) : 5); } return num(wk) * ((new Date(b + 'T00:00:00Z') - new Date(a + 'T00:00:00Z')) / 864e5 + 1) / 7; };
    function repData() {
        const Dd = D(), recv = Dd.receipts.filter(r => inP(r.date)).sort((a, b) => (a.date || '').localeCompare(b.date || '') || num(a.jobNo) - num(b.jobNo));
        const prod = (Dd.production || []).filter(r => inP(r.date)).sort((a, b) => (a.date || '').localeCompare(b.date || '')), packed = (Dd.fg || []).filter(r => inP(r.datePacked)).concat((Dd.packing || []).filter(p => inP(p.date)).flatMap(p => Object.keys(p.styles || {}).filter(k => num(p.styles[k])).map(k => ({ style: k, grade: '', cartons: num(p.styles[k]), totalKg: pkStyleKg(p, k), datePacked: p.date, batch: p.batch })))).concat(((fgd) => dpPackRows().filter(x => inP(x.date) && !fgd.has(x.date)).map(x => ({ style: 'Daily summary sheet', grade: '', cartons: 0, totalKg: x.sumKg, datePacked: x.date, batch: '', sheet: true })))(new Set((Dd.fg || []).map(r => r.datePacked).filter(Boolean)))), sold = (Dd.fg || []).filter(r => inP(r.dispatchDate)).concat(SALES().filter(x => inP(x.date)).map(x => ({ dispatchDate: x.date, customer: x.customer, style: saleName(x.code), cartons: num(x.cartons), totalKg: num(x.kg), price: x.price, invoice: x.invoice }))).sort((a, b) => (a.dispatchDate || '').localeCompare(b.dispatchDate || ''));
        const asAt = RP.to && RP.to < today() ? RP.to : today(), past = asAt < today(), sat = past ? stockAt(asAt) : null, by = past ? sat.by : stockByLoc(), dryL = [...drySilos(), 'Drying Silo'], dry = dryL.flatMap(l => by[l] || []).reduce((a, x) => a + x.kg, 0);
        const stores = past ? Object.entries(by).map(([l, xs]) => [l, xs.reduce((a, x) => a + x.kg, 0)]) : [['Drying Silos', dry], ...stockLocs(by).map(l => [l, (by[l] || []).reduce((a, x) => a + x.kg, 0)])], wait = past ? sat.wait : stockNow().wait, allKg = Object.values(by).flat().reduce((a, x) => a + x.kg, 0), other = allKg - stores.reduce((a, x) => a + x[1], 0), onHand0 = allKg + wait;
        if (other > 0.5) stores.push(['Other locations', other]);
        const b = budget(), last4 = [1, 2, 3, 4].map(i => { const t = addDays(today(), -7 * (i - 1)), f = addDays(t, -6); return crackRows().filter(r => r.date >= f && r.date <= t).reduce((a, r) => a + num(r.nisKg), 0); }), avg = last4.reduce((a, x) => a + x, 0) / 4;
        const rate = wkCrackBudget() || (avg > 0 ? avg : 0), rateBasis = num(b.nisCrack) ? 'weekly cracking budget' : wkCrackBudget() ? 'daily cracking target × 5 days' : avg > 0 ? 'average cracked over the last 4 weeks' : '';
        const val = r => num(r.totalKg) * num(r.price);
        const onHand = onHand0;
        const cv = nisCover(onHand, asAt);
        return { asAt, past, recv, prod, packed, sold, by, dryL, stores, wait, onHand, rate, rateBasis, cover: cv.tg && onHand > 0 ? cv.wk : null, coverUntil: cv.until, coverDays: cv.dd, b, val,
            nisIn: sum(recv, 'net'), nisCr: sum(crackRows().filter(x => inP(x.date)), 'nisKg'), kMade: sum(prod, 'kernelKg'), skPk: sum(packed, 'totalKg'), sKg: sum(sold, 'totalKg'), sR: sold.reduce((a, r) => a + val(r), 0) };
    }
    /* ---- building blocks ---- */
    const rSec = (n, t, body) => `<section class="wk-sec rb"><h3>${n ? `<em>${String(n).padStart(2, '0')}</em>` : ''}<span>${t}</span></h3>${body}</section>`;
    const rNone = t => `<div class="wk-none">${t}</div>`;
    const rSmall = t => `<p class="wk-small">${t}</p>`;
    function rVs(label, actual, bud, unit, pk) { const pw = RP.pv && pk ? RP.pv[pk] : null, tr = has(pw) ? trendH(actual, pw, { word: RP.pv.word, f: unit === 'R' ? (v => 'R ' + fmt(v, 2)) : (v => fmt(v, 2) + ' kg') }) : ''; const ok = has(bud) && num(bud) > 0, p = ok ? actual / num(bud) * 100 : null, c = !ok ? '' : p >= 100 ? 'up' : p >= 90 ? 'mid' : 'down', f = unit === 'R' ? fRr : unit === '%' ? (v => has(v) ? fmt(v, 1) + '%' : '–') : fKk;
        return `<div class="wk-vs"><div class="wk-vs-l">${label}</div><div class="wk-vs-a">${f(actual)}</div><div class="wk-vs-b">${ok ? 'Budget ' + f(num(bud)) : unit === '%' ? '' : has(bud) && num(bud) === 0 ? 'No budget · no working days' : 'No budget set'}</div><div class="wk-bar"><i class="${c}" style="width:${ok ? Math.min(100, p) : 0}%"></i></div><div class="wk-vs-p ${c}">${ok ? (p >= 100 ? '+' : '') + fmt(p - 100, 1) + '% vs budget' : ''}</div>${tr}</div>`; }
    const rKpis = items => `<div class="r-kpis">${items.map(([l, v, sub]) => `<div class="r-kpi"><span>${l}</span><b>${v}</b>${sub ? `<small>${sub}</small>` : ''}</div>`).join('')}</div>`;
    function rTable(cols, rows, foot, opts = {}) { const per = opts.per || 26, head = `<thead><tr>${cols.map(c => `<th class="${c[1] || ''}">${c[0]}</th>`).join('')}</tr></thead>`, ch = [];
        for (let i = 0; i < Math.max(1, rows.length); i += per) ch.push(rows.slice(i, i + per));
        return ch.map((part, i) => `<div class="rb rt">${i && opts.title ? `<div class="wk-cont">${opts.title} (continued)</div>` : ''}<table class="wk-t${opts.cls ? ' ' + opts.cls : ''}">${head}<tbody>${part.map(r => r.sec ? `<tr class="wk-grp"><td class="g" colspan="${cols.length}">${r.sec}</td></tr>` : `<tr>${r.map((v, j) => `<td class="${cols[j][1] || ''}">${v}</td>`).join('')}</tr>`).join('')}</tbody>${foot && i === ch.length - 1 ? `<tfoot><tr>${foot.map((v, j) => `<td class="${cols[j] ? cols[j][1] || '' : ''}">${v}</td>`).join('')}</tr></tfoot>` : ''}</table></div>`); }
    function rChart(title, vals, buds, unit, keep) {
        if (RP.compact && !keep) return '';
        const bk = repBuckets(); if (bk.length < 2 || (RP.compact && repDays() <= 7)) return '';
        const W = 726, H = RP.compact ? 84 : 150, L = 46, B = 22, T = (726 - 54) / bk.length < 24 ? 30 : 16, max = Math.max(1, ...vals, ...(buds || []).filter(has)), bw = (W - L - 8) / bk.length, f = v => unit === 'R' ? (v >= 1e6 ? 'R ' + fmt(v / 1e6, 1) + 'm' : v >= 1e3 ? 'R ' + fmt(v / 1e3, 0) + 'k' : 'R ' + fmt(v, 0)) : v >= 1e3 ? fmt(v / 1e3, v >= 1e4 ? 0 : 1) + 't' : fmt(v, 0) + 'kg';
        const y = v => T + (H - T - B) * (1 - v / max), ticks = [0, .5, 1].map(k => max * k);
        return `<div class="rb r-chart"><div class="r-ct">${title}${buds && buds.some(has) ? '<span><i class="lg-b lg-up"></i>On budget <i class="lg-b lg-mid"></i>Close <i class="lg-b lg-down"></i>Below <i class="lg-bud"></i>Budget</span>' : ''}</div><svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" font-family="Manrope,Helvetica,Arial,sans-serif">
        ${ticks.map(t => `<line x1="${L}" x2="${W}" y1="${y(t)}" y2="${y(t)}" stroke="#EEE3E7"/><text x="${L - 6}" y="${y(t) + 3}" text-anchor="end" font-size="9" fill="#8A7580">${f(t)}</text>`).join('')}
        ${bk.map((x, i) => { const v = vals[i] || 0, X = L + 4 + i * bw, bwi = Math.max(3, bw * .62), bud = buds && buds[i];
            return `<rect x="${X + (bw - bwi) / 2 - 4}" y="${y(v)}" width="${bwi}" height="${Math.max(0, H - B - y(v))}" rx="2" fill="${has(bud) && num(bud) > 0 ? (v / num(bud) >= 1 ? '#3FA35B' : v / num(bud) >= .9 ? '#E8A33B' : '#E5484D') : '#8FA3B8'}"/>${has(bud) ? `<line x1="${X + (bw - bwi) / 2 - 7}" x2="${X + (bw + bwi) / 2 - 1}" y1="${y(bud)}" y2="${y(bud)}" stroke="#C9A227" stroke-width="2" stroke-dasharray="3 2"/>` : ''}${v > 0 ? (bw < 24 ? `<text transform="translate(${X + bw / 2 - 1},${y(v) - 3}) rotate(-90)" font-size="7" font-weight="700" fill="#4A3540">${f(v)}</text>` : `<text x="${X + bw / 2 - 4}" y="${y(v) - 3}" text-anchor="middle" font-size="${bw < 40 ? 7.5 : 9}" font-weight="700" fill="#4A3540">${f(v)}</text>`) : ''}<text x="${X + bw / 2 - 4}" y="${H - 7}" text-anchor="middle" font-size="9" fill="#6B4A57">${esc(x.l)}</text>`; }).join('')}</svg></div>`;
    }
    const per = (rows, dk, vk) => repBuckets().map(x => rows.filter(r => r[dk] >= x.a && r[dk] <= x.b).reduce((a, r) => a + (typeof vk === 'function' ? vk(r) : num(r[vk])), 0));
    const budPer = (wk, line) => repBuckets().map(x => bScale(wk, x.a, x.b, line));
    /* ---- comments: drafted from the figures, approved before download ---- */
    const rnPct = (a, b) => b > 0 ? a / b * 100 : null;
    const rnVs = (a, b) => { const p = rnPct(a, b); if (p == null) return ''; const d = a - b; return ` against a budget of ${fKk(b)} (${fmt(p, 0)}%${Math.abs(d) >= 1 ? `, ${d >= 0 ? 'ahead' : 'behind'} by ${fKk(Math.abs(d))}` : ''})`; };
    const rnVsR = (a, b) => { const p = rnPct(a, b); if (p == null) return ''; const d = a - b; return ` against a budget of ${fRr(b)} (${fmt(p, 0)}%${Math.abs(d) >= 1 ? `, ${d >= 0 ? 'ahead' : 'behind'} by ${fRr(Math.abs(d))}` : ''})`; };
    function groupBy(rows, key, fn) { const m = new Map(); rows.forEach(r => { const k = typeof key === 'function' ? key(r) : r[key] || '–'; m.set(k, (m.get(k) || []).concat([r])); }); return [...m.entries()].map(([k, rs]) => fn(k, rs)); }
    function repDrafts(d) {
        const w = { day: 'today', week: 'this week', month: 'this month', quarter: 'this quarter', year: 'this year' }[RP.span] || 'in this period', L = {};
        const top = (rows, key, val) => groupBy(rows, key, (k, rs) => [k, rs.reduce((a, r) => a + val(r), 0)]).sort((a, b) => b[1] - a[1])[0];
        // kernel lines
        const r = d.recv, sup = new Set(r.map(x => x.grower).filter(Boolean)).size, tS = r.length ? top(r, 'grower', x => num(x.net)) : null;
        const lIn = r.length ? `• ${fKk(d.nisIn)} NIS received ${w} over ${r.length} batch${r.length === 1 ? '' : 'es'} from ${sup} supplier${sup === 1 ? '' : 's'}${tS && sup > 1 ? `; ${tS[0]} delivered the most (${fmt(tS[1] / d.nisIn * 100, 0)}%)` : ''}.` : `• No nut-in-shell was received ${w}.`;
        const lSt = d.onHand > 0 ? `• ${fKk(d.onHand)} NIS on hand${d.cover != null ? `, about ${fmt(d.cover, 1)} weeks of cracking (to around ${fdS(d.coverUntil)})` : ''}.${d.cover != null && d.cover < 4 ? ' Cover is getting short, so intake needs to pick up.' : ''}` : '• No NIS on hand.';
        const cb = bScale(wkCrackBudget(), RP.from, RP.to, 'kernel'), pb = pkMonthBudget() ? pkBudget(RP.from, RP.to) : bScale(d.b.skPack, RP.from, RP.to, 'kernel'), rec = d.nisCr > 0 && d.kMade > 0 ? d.kMade / d.nisCr * 100 : null;
        const lCr = d.nisCr > 0 ? `• Cracked ${fKk(d.nisCr)}${rnVs(d.nisCr, num(cb))}.${rec != null ? ` Recovery ${fmt(rec, 1)}%.` : ''}` : `• No cracking captured ${w}${num(cb) ? ` against a budget of ${fKk(cb)}` : ''}.`;
        const lPk = d.skPk > 0 ? `• Packed ${fKk(d.skPk)} sound kernel${rnVs(d.skPk, num(pb))}.` : `• No sound kernel packed ${w}${num(pb) ? ` against a budget of ${fKk(pb)}` : ''}.`;
        const sb = moBud().kSalesR ? mScale(moBud().kSalesR, RP.from, RP.to) : bScale(d.b.kSalesR, RP.from, RP.to), tC = d.sold.length ? top(d.sold, 'customer', d.val) : null;
        const lSl = d.sold.length ? `• Kernel sales of ${fRr(d.sR)} on ${fKk(d.sKg)}${(pk => pk && d.sR ? ` (average R ${fmt(d.sR / pk, 2)}/kg)` : '')(d.sold.filter(x => has(x.price) && num(x.price)).reduce((a, x) => a + num(x.totalKg), 0))}${rnVsR(d.sR, num(sb))}.${tC && tC[1] ? ` Largest customer: ${tC[0]} (${fRr(tC[1])}).` : ''}` : `• No kernel sold ${w}${num(sb) ? ` against a budget of ${fRr(sb)}` : ''}.`;
        const V = RP.pv, cmp = (n, c, pv) => { if (!V || !has(pv) || (!c && !pv)) return ''; if (!pv) return `${n} up from nil`; const p = (c - pv) / Math.abs(pv) * 100; return `${n} ${Math.abs(p) < .05 ? 'flat' : (p > 0 ? 'up ' : 'down ') + fmt(Math.abs(p), 0) + '%'}`; }, cl2 = (xs) => { const t = xs.filter(Boolean); return t.length ? `• Compared with ${V.word}: ${t.join(', ')}.` : ''; };
        L.kernel = [lIn, lSt, lCr, lPk, lSl, V ? cl2([cmp('NIS received', d.nisIn, V.nisIn), cmp('cracked', d.nisCr, V.nisCr), cmp('packed', d.skPk, V.skPk), cmp('sales value', d.sR, V.sR)]) : ''].filter(Boolean).join('\n');
        // oil lines
        const asAtO = RP.to && RP.to < today() ? RP.to : null, orr = D().oilrec.filter(x => x.date && inP(x.date)), cv = OIL_GROUPS.map(g => oilCover(g, 0, asAtO)), lim = cv.filter(c => c.kg > 0 || c.per > 0).sort((a, b) => a.wk - b.wk)[0];
        const lOr = `• ${orr.length ? `${fKk(sum(orr, 'kg'))} oil raws received ${w}.` : `No oil raws received ${w}.`} ${fKk(oilTotal(asAtO))} on hand${lim ? `; cover is ${fmt(lim.wk, 1)} weeks, limited by ${lim.g[1].toLowerCase()}${lim.wk < 2 ? ', so more is needed soon' : ''}` : ''}.`;
        const pr = OILP().filter(x => inP(x.date)), cl = sum(pr, 'crudeL') * OIL_DENS, fl = sum(pr, 'foodL') * OIL_DENS, ck = sum(pr, 'cake'), inp = pr.reduce((a, x) => a + prIn(x), 0), days = new Set(pr.map(x => x.date)).size, cs = SALES('Oil').filter(x => x.code === 'OILCAKE' && inP(x.date));
        const lPr = pr.length ? `• ${days} production day${days === 1 ? '' : 's'}: crude oil ${fKk(cl)}${rnVs(cl, oilBud('crude', RP.from, RP.to))}${inp ? `, oil yield ${fmt(prYield(sum(pr, 'crudeL'), inp), 1)}%` : ''}.` : `• No oil pressing captured ${w}.`;
        const lFo = pr.length ? `• ${fl > 0 ? `Food grade oil ${fKk(fl)}${rnVs(fl, oilBud('food', RP.from, RP.to))}` : `No food grade oil pressed${oilBud('food', RP.from, RP.to) ? ` against a budget of ${fKk(oilBud('food', RP.from, RP.to))}` : ''}`}. Oil cake produced ${fKk(ck)}, ${cs.length ? `${fKk(sum(cs, 'kg'))} sold` : 'none sold'}.` : '';
        const os = SALES('Oil').filter(x => inP(x.date)), ov = os.reduce((a, x) => a + saleVal(x), 0), PR = [['Food grade oil', 'evmoR', 'ZRFOM1'], ['Crude grade oil', 'crudeR', 'ZRCOM1'], ['Protein powder', 'protR', 'ZRFPM1'], ['Oil cake', 'cakeR', 'OILCAKE']].map(([n, k, c]) => { const v = os.filter(x => x.code === c).reduce((a, x) => a + saleVal(x), 0), b = mScale(moBud()[k], RP.from, RP.to); return [n, v, b, rnPct(v, b)]; }), tb = PR.reduce((a, x) => a + (x[2] || 0), 0);
        const ah = PR.filter(x => x[3] != null && x[3] >= 100), be = PR.filter(x => x[3] != null && x[3] < 80);
        const lOs = `• Oil, protein & oil cake sales ${ov ? fRr(ov) : 'nil'}${rnVsR(ov, tb)}.${ah.length ? ` Ahead: ${ah.map(x => `${x[0].toLowerCase()} (${fmt(x[3], 0)}%)`).join(', ')}.` : ''}${be.length ? ` Behind: ${be.map(x => `${x[0].toLowerCase()} (${fmt(x[3], 0)}%)`).join(', ')}.` : ''}`;
        L.oil = [lOr, lPr, lFo, lOs, V ? cl2([cmp('crude oil', cl, V.crude), cmp('food grade oil', fl, V.food), cmp('oil cake', ck, V.cake), cmp('sales value', ov, V.oR)]) : ''].filter(Boolean).join('\n');
        // directors' weekly: short highlights and concerns per division
        const pcb = (a, b) => b > 0 ? ` (${fmt(a / b * 100, 0)}% of budget)` : '', ovs = r.filter(x => ['moisture', 'pv', 'ffa'].some(k => band(k, x[k]) === 'over')), wlab = r.filter(x => labMissing(x).filter(m => m !== 'Moisture').length);
        L.kernelHl = [r.length ? `• ${fKk(d.nisIn)} NIS received (${r.length} batch${r.length === 1 ? '' : 'es'}).` : `• No NIS received ${w}.`, d.nisCr > 0 ? `• ${fKk(d.nisCr)} cracked${pcb(d.nisCr, num(cb))}.` : '', d.skPk > 0 ? `• ${fKk(d.skPk)} sound kernel packed${pcb(d.skPk, num(pb))}.` : '', d.sold.length ? (d.sR > 0 ? `• Kernel sales ${fRr(d.sR)}${pcb(d.sR, num(sb))}.` : `• ${fKk(d.sKg)} kernel sold (no prices captured).`) : ''].filter(Boolean).join('\n');
        L.kernelRisk = [d.cover != null && d.cover < 4 ? `• NIS on hand covers only ${fmt(d.cover, 1)} weeks of cracking, so intake needs to pick up.` : d.cover != null && d.cover > 16 ? `• NIS on hand is ${fmt(d.cover, 1)} weeks of cracking, which is a lot to hold in storage.` : '', num(cb) > 0 && d.nisCr / num(cb) < .9 ? `• Cracking is behind budget (${fmt(d.nisCr / num(cb) * 100, 0)}%).` : '', ovs.length ? `• ${ovs.length} batch${ovs.length === 1 ? '' : 'es'} over spec: ${ovs.slice(0, 4).map(x => x.code).join(', ')}${ovs.length > 4 ? '…' : ''}.` : '', wlab.length ? `• ${wlab.length} batch${wlab.length === 1 ? '' : 'es'} still waiting for PV and FFA results.` : ''].filter(Boolean).join('\n');
        const cbO = oilBud('crude', RP.from, RP.to), fbO = oilBud('food', RP.from, RP.to);
        L.oilHl = [pr.length ? `• Crude oil ${fKk(cl)}${pcb(cl, cbO)}${fl > 0 ? `, food grade oil ${fKk(fl)}${pcb(fl, fbO)}` : ''}.` : `• No oil pressing captured ${w}.`, ov ? `• Oil, protein & oil cake sales ${fRr(ov)}${pcb(ov, tb)}.` : ''].filter(Boolean).join('\n');
        L.oilRisk = [lim && lim.wk < 2 ? `• Oil raw material cover is ${fmt(lim.wk, 1)} weeks, limited by ${lim.g[1].toLowerCase()}.` : '', pr.length && cbO > 0 && cl / cbO < .9 ? `• Crude oil is behind budget (${fmt(cl / cbO * 100, 0)}%).` : '', pr.length && fbO > 0 && fl / fbO < .9 ? `• Food grade oil is behind budget (${fmt(fl / fbO * 100, 0)}%).` : ''].filter(Boolean).join('\n');
        // single-topic reports
        const tr = r.filter(x => num(x.truckRate) > 0), trk = sum(tr, 'net'), miss = r.filter(x => labMissing(x).filter(m => m !== 'Moisture').length);
        L.intake = [lIn, tr.length ? `• Transport ${fRr(sum(tr, 'truckRate'))} on ${tr.length} load${tr.length === 1 ? '' : 's'}${trk ? ` (R ${fmt(sum(tr, 'truckRate') / trk, 2)}/kg)` : ''}.` : '', r.length ? (miss.length ? `• ${miss.length} batch${miss.length === 1 ? ' is' : 'es are'} still waiting for PV and FFA results.` : '• Every batch received has its PV and FFA.') : ''].filter(Boolean).join('\n');
        L.stock = [lSt, `• ${fKk(d.nisIn) === '–' ? 'No NIS' : fKk(d.nisIn)} received and ${fKk(d.nisCr) === '–' ? 'nothing' : fKk(d.nisCr)} cracked ${w}${d.nisIn || d.nisCr ? `, a net ${d.nisIn - d.nisCr >= 0 ? 'increase' : 'decrease'} of ${fKk(Math.abs(d.nisIn - d.nisCr))}` : ''}.`].join('\n');
        L.production = [lCr, lPk, sum(d.prod, 'downtime') ? `• Downtime of ${fmt(sum(d.prod, 'downtime'), 1)} hours over ${d.prod.length} run${d.prod.length === 1 ? '' : 's'}.` : ''].filter(Boolean).join('\n');
        L.sales = lSl;
        const over = r.filter(x => ['moisture', 'pv', 'ffa'].some(k => band(k, x[k]) === 'over')), done = r.filter(x => !labMissing(x).length);
        L.quality = r.length ? [`• ${done.length} of ${r.length} batches fully tested ${w}.`, over.length ? `• ${over.length} batch${over.length === 1 ? ' is' : 'es are'} over spec: ${over.slice(0, 5).map(x => x.code).join(', ')}${over.length > 5 ? '…' : ''}.` : '• No batches over spec.', has(wavg(r, 'moisture')) ? `• Weighted moisture ${fmt(wavg(r, 'moisture'), 2)}%${has(wavg(r, 'pv')) ? `, PV ${fmt(wavg(r, 'pv'), 2)}` : ''}${has(wavg(r, 'ffa')) ? `, FFA ${fmt(wavg(r, 'ffa'), 2)}%` : ''}.` : ''].filter(Boolean).join('\n') : `• No batches received ${w}.`;
        return L;
    }
    const rnSaved = k => Object.prototype.hasOwnProperty.call(RP.notes || {}, k);
    const repNoteText = k => rnSaved(k) ? RP.notes[k] : ((RP.drafts || {})[k] || '');
    const repNoteOk = k => { const a = ((RP.notes || {}).ok || {})[k]; return a && a.at ? a : null; };
    function repNoteState(k) { const a = repNoteOk(k); return a ? { c: 'ok', t: `Approved${a.name ? ' by ' + a.name : ''} · ${fdS(new Date(a.at).toISOString().slice(0, 10))}` } : rnSaved(k) ? { c: 'ed', t: 'Edited · awaiting your approval' } : { c: 'dr', t: 'Drafted from the figures · awaiting your approval' }; }
    const RN_HEAD = { kernelHl: 'Highlights', kernelRisk: 'Concerns & risks', oilHl: 'Highlights', oilRisk: 'Concerns & risks', monthly: 'Highlights', monthlyRisk: 'Concerns & risks', monthlyAct: 'Actions & decisions required' };
    const RN_TITLE = { kernelHl: 'Kernel highlights', kernelRisk: 'Kernel concerns & risks', oilHl: 'Oil highlights', oilRisk: 'Oil concerns & risks', monthly: 'Highlights', monthlyRisk: 'Concerns & risks', monthlyAct: 'Actions & decisions required', kernel: 'Kernel comments', oil: 'Oil comments', intake: 'Intake comments', stock: 'Stock comments', production: 'Production comments', sales: 'Sales comments', quality: 'Quality comments' };
    const rNotes = k => { const s = repNoteState(k), ap = repCanApprove();
        return `<div class="wk-notes rb rnote"${/^(monthly|kernelHl|kernelRisk|oilHl|oilRisk)/.test(k) ? ' style="margin-top:10px"' : ''}><div class="rn-h"><b>${RN_HEAD[k] || 'Comments'}</b><span class="rn-st ${s.c}">${esc(s.t)}</span>${ap ? `<span class="rn-act"><button type="button" class="rn-b" data-rnact="redraft" data-k="${k}" title="Replace with a fresh draft from the current figures">Redraft</button>${s.c !== 'ok' ? `<button type="button" class="rn-b ok" data-rnact="approve" data-k="${k}">Approve</button>` : ''}</span>` : ''}</div><div class="wk-note" data-rnote="${k}" ${canWrite() ? 'contenteditable="true"' : ''} data-ph="Add a short comment for the readers of this report…">${esc(repNoteText(k))}</div></div>`; };
    const repPending = () => [...HOST.querySelectorAll('[data-rnote]')].map(n => n.dataset.rnote).filter(k => !repNoteOk(k));
    function repNoteBar() { const el = $('#rcCm'); if (!el) return; const all = [...HOST.querySelectorAll('[data-rnote]')].map(n => n.dataset.rnote), p = repPending();
        el.innerHTML = !all.length ? '' : p.length ? `<span class="rc-cmst dr">Comments: ${all.length - p.length} of ${all.length} approved</span>${repCanApprove() ? '<button type="button" class="btn btn-sm btn-outline-secondary" data-ract="review">Review comments</button>' : ''}` : '<span class="rc-cmst ok">✓ Comments approved</span>'; }
    async function repStoreNotes() { const id = repKey(); RP.notes = { ...RP.notes, updatedAt: Date.now(), updatedBy: meId() };
        try { const v = await dataFunctions.saveMacviewReportNotes(id, RP.notes); if (!v || v.success === false) toast((v && v.error) || 'The comments could not be saved.'); }
        catch (e) { toast('The comments could not be saved. Check your connection and try again.'); } }
    async function repApprove(texts) { const nm = meName(), ok = { ...(RP.notes.ok || {}) };
        Object.entries(texts).forEach(([k, v]) => { RP.notes[k] = v; ok[k] = { by: meId(), name: nm, at: Date.now() }; }); RP.notes.ok = ok; await repStoreNotes(); repDraw(); }
    function closeModal() { const m = HOST && HOST.querySelector('.mvr-modal'); if (m) m.remove(); }
    function repReview(thenPdf) { const ks = [...HOST.querySelectorAll('[data-rnote]')].map(n => n.dataset.rnote);
        closeModal();
        HOST.insertAdjacentHTML('beforeend', `<div class="mvr-modal" role="dialog" aria-modal="true" aria-labelledby="mvrRvTitle"><div class="mvr-sheet"><header><h2 id="mvrRvTitle">Review report comments</h2><button type="button" class="btn btn-sm btn-link" data-mvr-close aria-label="Close">✕</button></header>
        <div class="mvr-body"><p class="text-muted" style="margin:0 0 12px;font-size:13px">These were drafted from the figures on the report. Change anything you like, then approve. Only approved comments go out on the PDF.</p>
        ${ks.map(k => { const s = repNoteState(k); return `<label class="mvr-fl"><span>${RN_TITLE[k] || 'Comments'} <i class="rn-st ${s.c}" style="font-style:normal;margin-left:6px">${esc(s.t)}</i></span><textarea class="form-control" data-rv="${k}" rows="${Math.min(12, Math.max(4, repNoteText(k).split('\n').length * 2))}">${esc(repNoteText(k))}</textarea></label>`; }).join('')}</div>
        <footer><button type="button" class="btn btn-outline-secondary" data-mvr-close>Cancel</button><button type="button" class="btn btn-outline-secondary" id="rvOk">Approve</button><button type="button" class="btn btn-primary" id="rvPdf">${thenPdf === 'send' ? 'Approve &amp; send' : 'Approve &amp; download PDF'}</button></footer></div></div>`);
        const go = async pdf => { const t = {}; HOST.querySelectorAll('[data-rv]').forEach(a => { t[a.dataset.rv] = a.value.trim(); }); closeModal(); await repApprove(t); toast('Comments approved'); if (pdf) setTimeout(thenPdf === 'send' ? repSend : repPdf, 60); };
        $('#rvOk').onclick = () => go(false); $('#rvPdf').onclick = () => go(true); const f = HOST.querySelector('.mvr-modal textarea'); if (f) f.focus(); }
    const mthly = () => RP.type === 'directors' && RP.span === 'month';
    const long = () => repDays() > 31 || mthly();
    const topN = (rows, other, n = 6) => !RP.compact || rows.length <= n ? rows : rows.slice(0, n - 1).concat([other(rows.slice(n - 1))]);
    /* ---- sections shared by report types ---- */
    function secIntake(d, n) {
        const r = d.recv, out = [];
        if (!r.length) return [rSec(n, 'Nut-in-shell received', rNone('No nut-in-shell received in this period.'))];
        out.push(rSec(n, 'Nut-in-shell received', rKpis([['NIS received', fKk(d.nisIn), RP.pv ? trendH(d.nisIn, RP.pv.nisIn, { word: RP.pv.word, f: v => fmt(v, 2) + ' kg' }) : ''], ['Batches', fmt(r.length)], ['Bags', sum(r, 'bags') ? fmt(sum(r, 'bags')) : '–']])));
        out.push(rChart('NIS received', per(r, 'date', 'net')));
        if (long() || (RP.compact && r.length > 10)) out.push(...rTable([['Supplier'], ['Batches', 'n'], ['Bags', 'n'], ['NIS kg', 'n'], ['Share', 'n']], topN(groupBy(r, 'grower', (k, rs) => [esc(k), fmt(rs.length), sum(rs, 'bags') ? fmt(sum(rs, 'bags')) : '–', fmt(sum(rs, 'net'), 2), fmt(sum(rs, 'net') / d.nisIn * 100, 1) + '%', sum(rs, 'net'), rs]).sort((a, b) => b[5] - a[5]), rest => ['Other suppliers (' + rest.length + ')', fmt(rest.reduce((a, x) => a + x[6].length, 0)), '', fmt(rest.reduce((a, x) => a + x[5], 0), 2), fmt(rest.reduce((a, x) => a + x[5], 0) / d.nisIn * 100, 1) + '%']).map(x => x.slice(0, 5)), ['Total', fmt(r.length), sum(r, 'bags') ? fmt(sum(r, 'bags')) : '–', fmt(d.nisIn, 2), '100%'], { title: 'Suppliers' }));
        else out.push(...rTable([['Date'], ['Batch', 'mono'], ['Supplier'], ['Bags', 'n'], ['NIS kg', 'n']], r.map(x => [fdS(x.date), esc(x.code), esc(x.grower || ''), has(x.bags) ? fmt(x.bags) : '–', fmt(x.net, 2)]), [`${r.length} batch${r.length === 1 ? '' : 'es'}`, '', '', sum(r, 'bags') ? fmt(sum(r, 'bags')) : '–', fmt(d.nisIn, 2)], { title: 'Batches received' }));
        return out;
    }
    function secStock(d, n, detail) {
        const tiles = d.stores.map(([l, v]) => `<div class="wk-tile"><span>${esc(l)}</span><b>${fKk(v)}</b></div>`).join('') + (d.wait ? `<div class="wk-tile"><span>Waiting to be placed</span><b>${fKk(d.wait)}</b></div>` : '');
        const body = `<div class="wk-stock"><div class="wk-tiles">${tiles}</div>
        <div class="wk-cover"><span>NIS on hand</span><b>${fKk(d.onHand)}</b><span>Weekly coverage</span><b class="big">${d.cover != null ? fmt(d.cover, 1) + ' weeks' : '–'}</b><small>${d.cover != null ? `lasts until about ${fdS(d.coverUntil)} · ${fmt(d.coverDays, 1)} working days at ${fKk(crackTarget())} per day (company calendar)` : 'Set a daily cracking target to show coverage'}</small></div></div>` + rSmall(d.past ? `Stock position as at ${fdate(d.asAt)} (end of the period), worked back from today's stock. Coverage counts forward from that date.` : `Stock position as at ${fdate(today())}.`);
        const out = [rSec(n, 'Stock holding & weekly coverage', body)];
        if (detail && !d.past) {
            const dc = DRY(), sil = drySilos().map((l, i) => { const v = (d.by[l] || []).reduce((a, x) => a + x.kg, 0); return [`Silo ${i + 1}`, v ? fmt(v, 2) : '–', v ? fmt(v / dc.cap * 100, 0) + '%' : '–', !v ? 'Empty' : v > dc.cap ? 'Over capacity' : v >= dc.ideal ? 'Ready' : fmt(dc.ideal - v, 2) + ' kg to ideal', (d.by[l] || []).map(x => esc(x.r.code)).join(', ') || '–']; });
            out.push(...rTable([['Drying silo'], ['kg', 'n'], ['% cap', 'n'], ['Status'], ['Batches']], sil, null, { title: 'Drying silos', per: 14 }));
            const items = Object.entries(d.by).flatMap(([l, xs]) => xs.map(x => ({ ...x, l }))).sort((a, b) => (a.r.date || '').localeCompare(b.r.date || ''));
            out.push(...rTable([['Batch', 'mono'], ['Supplier'], ['Location'], ['Bags', 'n'], ['kg', 'n'], ['Days', 'n'], ['Stage']], items.map(x => [esc(x.r.code), esc(x.r.grower || ''), esc(String(x.l).replace('Drying Silo ', 'Silo ')), x.bags.length ? fmt(x.bags.length) : '–', fmt(x.kg, 2), x.r.date ? fmt(dDiff(x.r.date, today())) : '–', isDryLoc(x.l) ? 'Drying Silo' : 'Storage']), ['Total', '', '', '', fmt(items.reduce((a, x) => a + x.kg, 0), 2), '', ''], { title: 'Batches in stock' }));
        }
        return out;
    }
    function secCrack(d, n) {
        const b = d.b, rec = d.nisCr > 0 ? d.kMade / d.nisCr * 100 : null;
        return [rSec(n, 'Cracking & packing vs budget', `<div class="wk-vsrow">${rVs('NIS cracked', d.nisCr, bScale(wkCrackBudget(), RP.from, RP.to, 'kernel'), '', 'nisCr')}${rVs('Sound kernel packed', d.skPk, pkMonthBudget() ? pkBudget(RP.from, RP.to) : bScale(b.skPack, RP.from, RP.to, 'kernel'), '', 'skPk')}</div>` + rSmall(d.prod.length ? `${d.prod.length} production run${d.prod.length === 1 ? '' : 's'} · kernel produced ${fKk(d.kMade)}${rec != null ? ' · recovery ' + fmt(rec, 1) + '%' : ''}` : 'No production runs captured for this period.')), rChart('NIS cracked', per(crackRows(), 'date', 'nisKg'), budPer(wkCrackBudget(), 'kernel'), '', true)];
    }
    function secSales(d, n, full) {
        const s = d.sold, b = d.b, out = [rSec(n, 'Kernel sales', `<div class="wk-vsrow">${rVs('Kernel sold', d.sKg, bScale(b.kSalesKg, RP.from, RP.to), '', 'sKg')}${rVs('Sales value', d.sR, moBud().kSalesR ? mScale(moBud().kSalesR, RP.from, RP.to) : bScale(b.kSalesR, RP.from, RP.to), 'R', 'sR')}</div>` + (s.length ? '' : rNone('No kernel dispatched in this period.')))];
        if (!s.length) return out;
        out.push(rChart('Sales value', per(s, 'dispatchDate', d.val), budPer(b.kSalesR), 'R'));
        if (long() || full || (RP.compact && s.length > 5)) out.push(...rTable([['Customer'], ['Dispatches', 'n'], ['kg', 'n'], ['Avg R/kg', 'n'], ['Value', 'n']], topN(groupBy(s, 'customer', (k, rs) => { const kg = sum(rs, 'totalKg'), v = rs.reduce((a, r) => a + d.val(r), 0); return [esc(k), fmt(rs.length), fmt(kg, 2), kg && v ? 'R ' + fmt(v / kg, 2) : '–', v ? 'R ' + fmt(v, 2) : '–', v, kg, rs.length]; }).sort((a, b2) => b2[5] - a[5]), rest => ['Other customers (' + rest.length + ')', fmt(rest.reduce((a, x) => a + x[7], 0)), fmt(rest.reduce((a, x) => a + x[6], 0), 2), '', 'R ' + fmt(rest.reduce((a, x) => a + x[5], 0), 2)]).map(x => x.slice(0, 5)), ['Total', fmt(s.length), fmt(d.sKg, 2), d.sKg && d.sR ? 'R ' + fmt(d.sR / d.sKg, 2) : '', d.sR ? 'R ' + fmt(d.sR, 2) : '–'], { title: 'Sales by customer' }));
        if (full && long()) out.push(...rTable([['Product'], ['Dispatches', 'n'], ['kg', 'n'], ['Avg R/kg', 'n'], ['Value', 'n']], groupBy(s, r => [r.style, r.grade].filter(Boolean).join(' · ') || 'Kernel', (k, rs) => { const kg = sum(rs, 'totalKg'), v = rs.reduce((a, r) => a + d.val(r), 0); return [esc(k), fmt(rs.length), fmt(kg, 2), kg && v ? 'R ' + fmt(v / kg, 2) : '–', v ? 'R ' + fmt(v, 2) : '–']; }), ['Total', fmt(s.length), fmt(d.sKg, 2), d.sKg && d.sR ? 'R ' + fmt(d.sR / d.sKg, 2) : '', d.sR ? 'R ' + fmt(d.sR, 2) : '–'], { title: 'Sales by product' }));
        if (!long() && (!(RP.compact && s.length > 5) || full)) out.push(...rTable([['Date'], ['Customer'], ['Product'], ['Invoice'], ['kg', 'n'], ['R/kg', 'n'], ['Value', 'n']], s.map(x => [fdS(x.dispatchDate), esc(x.customer || '–'), esc([x.style, x.grade].filter(Boolean).join(' · ') || 'Kernel'), esc(x.invoice || '–'), fmt(x.totalKg, 2), has(x.price) ? 'R ' + fmt(x.price, 2) : '–', has(x.price) ? 'R ' + fmt(d.val(x), 2) : '–']), ['Total', '', '', '', fmt(d.sKg, 2), d.sKg && d.sR ? 'R ' + fmt(d.sR / d.sKg, 2) : '', d.sR ? 'R ' + fmt(d.sR, 2) : '–'], { title: 'Dispatches' }));
        return out;
    }
    function oilBlocks() {
        const b = budget();
        const asAt = RP.to && RP.to < today() ? RP.to : null, orr = D().oilrec.filter(x => x.date && inP(x.date)), totOn = oilTotal(asAt);
        const recBody = orr.length ? rTable([['Raw material'], ['Suppliers'], ['Batches', 'n'], ['kg', 'n']], groupBy(orr, 'code', (k, rs) => [esc(oilName(k)), esc([...new Set(rs.map(x => x.supplier))].join(', ')), fmt(rs.length), fmt(sum(rs, 'kg'), 2)]), ['Total', '', fmt(orr.length), fmt(sum(orr, 'kg'), 2)], { title: 'Oil raws received' }) : null;
        return [...(recBody ? [rSec(1, 'Oil raws received', ''), ...recBody] : [rSec(1, 'Oil raws received', rNone('No oil raws received in this period.'))]),
            rSec(2, 'Stock holding & weekly coverage', (() => { const cv = OIL_GROUPS.map(g => oilCover(g, 0, asAt)), lim = cv.filter(c => c.kg > 0 || c.per > 0).sort((a, b2) => a.wk - b2.wk)[0];
                return `<div class="wk-stock"><div class="wk-tiles">${cv.map(c => `<div class="wk-tile"><span>${esc(c.g[1])}</span><b>${fKk(c.kg)}</b><small style="display:block;font-size:8.5px" class="wk-tsub">${fmt(c.wk, 1)} weeks · ${fmt(c.per)} kg/day</small></div>`).join('')}</div><div class="wk-cover"><span>Oil raws on hand</span><b>${fKk(totOn)}</b><span>Weekly coverage</span><b class="big">${lim ? fmt(lim.wk, 1) + ' weeks' : '–'}</b><small>${lim ? `limited by ${esc(lim.g[1].toLowerCase())} · until about ${fdS(lim.until)} · ${oilUse().days} production days a week (company calendar)` : ''}</small></div></div>` + rSmall(`Stock position as at ${fdate(asAt || today())}${asAt ? ' (end of the period)' : ''}. Coverage uses the recipe usage per production day.`); })()),
            (() => { const pr = OILP().filter(x => inP(x.date)), cl = sum(pr, 'crudeL'), ck = sum(pr, 'cake'), inp = pr.reduce((a, x) => a + prIn(x), 0), fl = sum(pr, 'foodL'), sold = SALES('Oil').filter(x => x.code === 'OILCAKE' && inP(x.date));
                return rSec(3, 'Oil & oil cake pressed', `<div class="wk-vsrow">${rVs('Crude oil pressed', cl * OIL_DENS, oilBud('crude', RP.from, RP.to) || null, '', 'crude')}${rVs('Food grade oil pressed', fl * OIL_DENS, oilBud('food', RP.from, RP.to) || null, '', 'food')}${rVs('Oil cake produced', ck, bScale(b.cakePress, RP.from, RP.to, 'oil'), '', 'cake')}</div>` + rSmall(pr.length ? `${fmt(new Set(pr.map(x => x.date)).size)} production days · ${fmt(cl)} L crude oil (${fKk(cl * OIL_DENS)} at 0.92 kg/L)${inp ? ' · oil yield ' + fmt(prYield(cl, inp), 1) + '% (kg oil ÷ kg raws in, cracker dust at 50%)' : ''} · oil cake sold ${fKk(sum(sold, 'kg'))}` : 'No oil pressing captured for this period.')); })(),
            ...(() => { const os = SALES('Oil').filter(x => inP(x.date)).sort((a, b2) => (a.date || '').localeCompare(b2.date || '')), kg = sum(os, 'kg'), v = os.reduce((a, x) => a + saleVal(x), 0), tb = ['evmoR', 'crudeR', 'protR', 'cakeR'].reduce((a, k) => a + (mScale(moBud()[k], RP.from, RP.to) || 0), 0);
                const out = [rSec(4, 'Oil, protein & oil cake sales', `<div class="wk-vsrow">${rVs('Sold', kg, null, '', 'oKg')}${rVs('Sales value', v, tb || null, 'R', 'oR')}</div>` + (os.length ? '' : rNone('No oil, protein or oil cake sold in this period.')))];
                if (os.length && mthly()) out.push(...rTable([['Customer'], ['kg', 'n'], ['Value', 'n'], ['Share', 'n']], groupBy(os, 'customer', (k, rs) => [esc(k), sum(rs, 'kg'), rs.reduce((q, x) => q + saleVal(x), 0)]).sort((x, y2) => y2[2] - x[2]).map(x => [x[0], fmt(x[1], 2), x[2] ? 'R ' + fmt(x[2], 2) : '–', v ? fmt(x[2] / v * 100, 1) + '%' : '–']), ['Total', fmt(kg, 2), v ? 'R ' + fmt(v, 2) : '–', '100%'], { title: 'Oil sales by customer' }));
                else if (os.length) out.push(...rTable([['Date'], ['Customer'], ['Product'], ['Invoice'], ['kg', 'n'], ['R/kg', 'n'], ['Value', 'n']], os.map(x => [fdS(x.date), esc(x.customer || '–'), esc(saleName(x.code)), esc(x.invoice || '–'), fmt(num(x.kg), 2), has(x.price) ? 'R ' + fmt(x.price, 2) : '–', has(x.price) ? 'R ' + fmt(saleVal(x), 2) : '–']), ['Total', '', '', '', fmt(kg, 2), kg && v ? 'R ' + fmt(v / kg, 2) : '', v ? 'R ' + fmt(v, 2) : '–'], { title: 'Dispatches' }));
                const pr = [['Food grade oil', 'evmoR', ['ZRFOM1']], ['Crude grade oil', 'crudeR', ['ZRCOM1']], ['Protein powder', 'protR', ['ZRFPM1']], ['Oil cake', 'cakeR', ['OILCAKE']]].map(([p, k, cs]) => { const r = os.filter(x => cs.includes(x.code)), pv = r.reduce((a, x) => a + saleVal(x), 0), bv = mScale(moBud()[k], RP.from, RP.to), pc = bv ? pv / bv * 100 : null; return [esc(p), r.length ? fmt(sum(r, 'kg'), 2) : '–', pv ? 'R ' + fmt(pv, 2) : '–', bv ? 'R ' + fmt(bv, 2) : '–', pc != null ? `<span class="${pc >= 100 ? 'q-ok' : pc >= 80 ? 'q-marg' : 'q-over'}">${fmt(pc, 0)}%</span>` : '–']; });
                if (tb) out.push(...rTable([['Product'], ['kg', 'n'], ['Value', 'n'], ['Budget', 'n'], ['vs budget', 'n']], pr, ['Total', fmt(kg, 2), v ? 'R ' + fmt(v, 2) : '–', 'R ' + fmt(tb, 2), `${fmt(v / tb * 100, 0)}%`], { title: 'Against budget by product' }));
                return out; })()];
    }
    /* ---- report types: a list of blocks; {page:'Title'} starts a new page ---- */
    function repPrevVals() { const P = prevOf(RP.from, RP.to, RP.span), f0 = RP.from, t0 = RP.to; RP.from = P[0]; RP.to = P[1];
        try { const d = repData(), pr = OILP().filter(x => inP(x.date)), os = SALES('Oil').filter(x => inP(x.date));
            return { word: prevWord(RP.span, P[2] < t0), a: P[0], b: P[1], nisIn: d.nisIn, nisCr: d.nisCr, skPk: d.skPk, sKg: d.sKg, sR: d.sR, crude: sum(pr, 'crudeL') * OIL_DENS, food: sum(pr, 'foodL') * OIL_DENS, cake: sum(pr, 'cake'), oKg: sum(os, 'kg'), oR: os.reduce((a, x) => a + saleVal(x), 0) }; }
        catch (e) { return null; } finally { RP.from = f0; RP.to = t0; } }
    /* ---------- Monthly management report: wider than the weekly, summaries only (no individual sales or batches) ---------- */
    function mrSnap(a, b) {
        const f0 = RP.from, t0 = RP.to; RP.from = a; RP.to = b;
        try { const d = repData(), pr = OILP().filter(x => inP(x.date)), os = SALES('Oil').filter(x => inP(x.date));
            return { nisIn: d.nisIn, nisCr: d.nisCr, skPk: d.skPk, sKg: d.sKg, sR: d.sR, crude: sum(pr, 'crudeL') * OIL_DENS, food: sum(pr, 'foodL') * OIL_DENS, cake: sum(pr, 'cake'), oR: os.reduce((x, y) => x + saleVal(y), 0) }; }
        catch (e) { return null; } finally { RP.from = f0; RP.to = t0; } }
    const mrBud = (a, b) => { const k = budget(), m = moBud();
        return { nisCr: bScale(wkCrackBudget(), a, b, 'kernel'), skPk: pkMonthBudget() ? pkBudget(a, b) : bScale(k.skPack, a, b, 'kernel'), sKg: bScale(k.kSalesKg, a, b), sR: m.kSalesR ? mScale(m.kSalesR, a, b) : bScale(k.kSalesR, a, b),
            crude: oilBud('crude', a, b) || null, food: oilBud('food', a, b) || null, cake: bScale(k.cakePress, a, b, 'oil'), oR: ['evmoR', 'crudeR', 'protR', 'cakeR'].reduce((x, y) => x + (mScale(m[y], a, b) || 0), 0) || null }; };
    const MR_ROWS = [['NIS received', 'nisIn', ''], ['NIS cracked', 'nisCr', ''], ['Sound kernel packed', 'skPk', ''], ['Kernel sold', 'sKg', ''], ['Kernel sales value', 'sR', 'R'], ['Crude grade oil pressed', 'crude', ''], ['Food grade oil pressed', 'food', ''], ['Oil cake produced', 'cake', ''], ['Oil, protein & oil cake sales', 'oR', 'R']];
    const mrF = (u, v) => !has(v) || !isFinite(v) || !v ? '–' : u === 'R' ? 'R ' + fmt(v, 2) : fmt(v, 2) + ' kg';
    /* ---- financial-year series behind the Monthly report: this year, last year and targets, month by month ---- */
    let MR_MEMO = { k: '', v: null };
    function mrSeries() {
        const key = RP.from + '|' + (R ? R.today : '');
        if (MR_MEMO.k === key) return MR_MEMO.v;
        const fy = fyRange(fyOf(RP.from)), mi = x => +x.slice(0, 4) * 12 + +x.slice(5, 7) - 1, sel = Math.max(0, Math.min(11, mi(RP.from) - mi(fy[0])));
        const months = []; for (let i = 0; i < 12; i++) { const a = addMonths(fy[0], i), b = addDays(addMonths(a, 1), -1), la = addMonths(a, -12), lb = addDays(addMonths(la, 1), -1);
            months.push({ a, b, l: fmon(a) + ' ' + a.slice(0, 4), ty: i <= sel ? mrSnap(a, b) : null, ly: i <= sel ? mrSnap(la, lb) : null, bud: mrBud(a, b) }); }
        const tot = (k, w) => months.slice(0, sel + 1).reduce((q, m) => q + num(m[w] && m[w][k]), 0), ytd = {}, lyy = {};
        MR_ROWS.forEach(([l, k]) => { ytd[k] = tot(k, 'ty'); lyy[k] = tot(k, 'ly'); });
        const V = { fy, sel, months, ytd, lyy }; MR_MEMO = { k: key, v: V }; return V; }
    const mrMon = (S, i) => S.months[i].l.split(' ')[0];
    function mrGaps(S) {
        const sel = S.sel, noLY = [], noTY = [], noBud = [];
        MR_ROWS.forEach(([l, k]) => { const my = [], mt = [];
            for (let i = 0; i <= sel; i++) { if (!num(S.months[i].ly[k])) my.push(mrMon(S, i)); if (!num(S.months[i].ty[k])) mt.push(mrMon(S, i)); }
            if (my.length) noLY.push(`${l}: ${my.length === sel + 1 ? 'all months' : my.join(', ')}`);
            if (mt.length) noTY.push(`${l}: ${mt.length === sel + 1 ? 'all months' : mt.join(', ')}`);
            if (!num(S.months[sel].bud[k])) noBud.push(l); });
        return [{ label: 'No figures for the same months last year (cannot compare)', items: noLY }, { label: 'Nothing recorded this year (check this is right)', items: noTY }, { label: 'No target set for this month', items: noBud }].filter(x => x.items.length); }
    function mrMissBar() {
        if (RP.type !== 'directors' || RP.span !== 'month' || !R) return '';
        const S = mrSeries(), g = mrGaps(S), n = g.reduce((q, x) => q + x.items.length, 0); if (!n) return '';
        return `<details class="mvr-miss" data-mk="monthly"${missOpen.monthly ? ' open' : ''}><summary>⚠ <b>Missing information</b> <span class="text-muted">(comparisons for ${esc(S.months[S.sel].l)})</span><span class="mvr-miss-tot"><b>${fmt(n)}</b> comparison${n === 1 ? '' : 's'} cannot be made in full</span></summary>
        ${g.map(x => `<details class="mvr-miss-m"><summary><span><b>${x.label}</b></span><span class="text-muted">${fmt(x.items.length)}</span></summary><div class="mvr-miss-t">${x.items.map(i => `<span class="mvr-chip">${esc(i)}</span>`).join('')}</div></details>`).join('')}
        <p class="text-muted" style="margin:6px 0 0;font-size:12px">Last year's figures for kernel receiving and kernel sales still have to be loaded from the old sheets. Targets come from MacView's budgets.</p></details>`; }
    function mrLine(title, series, unit) {
        const S = mrSeries(), n = 12, W = 726, H = 200, L = 52, Rr = 10, T = 34, B = 24, all = series.flatMap(q => q.v).filter(v => v != null && isFinite(v)), max = Math.max(1, ...all) * 1.1, cols = ['#E8803A', '#4A90D9', '#C9A227', '#7CB342'];
        if (!all.some(v => v)) return '';
        const f = v => unit === 'R' ? (v >= 1e6 ? 'R' + fmt(v / 1e6, 1) + 'M' : v >= 1e3 ? 'R' + fmt(v / 1e3, 0) + 'k' : 'R' + fmt(v, 0)) : unit === 'R/kg' ? 'R' + fmt(v, 0) : v >= 1e3 ? fmt(v / 1e3, v >= 1e5 ? 0 : 1) + 't' : fmt(v, 0);
        const x = i => L + (W - L - Rr) * (i + .5) / n, y = v => T + (H - T - B) * (1 - v / max);
        const line = (q, ci) => { const c = q.c || cols[ci % 4]; let d = '', pen = false; q.v.forEach((v, i) => { if (v == null || !isFinite(v) || (v === 0 && !q.dash)) { pen = false; return; } d += (pen ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(v).toFixed(1); pen = true; });
            const dots = q.dash ? '' : q.v.map((v, i) => v == null || !isFinite(v) || v === 0 ? '' : `<circle cx="${x(i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="2.6" fill="${c}"/><text x="${x(i).toFixed(1)}" y="${(y(v) - 6).toFixed(1)}" text-anchor="middle" font-size="8" fill="${c}">${f(v)}</text>`).join('');
            return `<path d="${d}" fill="none" stroke="${c}" stroke-width="2"${q.dash ? ' stroke-dasharray="5 3"' : ''}/>${dots}`; };
        const leg = series.map((q, i) => { const c = q.c || cols[i % 4], X = L + i * 150; return `<line x1="${X}" x2="${X + 18}" y1="14" y2="14" stroke="${c}" stroke-width="2"${q.dash ? ' stroke-dasharray="5 3"' : ''}/><text x="${X + 23}" y="17" font-size="9" fill="#5C4A53">${esc(q.n)}</text>`; }).join('');
        return `<div class="rb r-chart"><div class="r-ct">${esc(title)}</div><svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" font-family="Manrope,Helvetica,Arial,sans-serif">${leg}${[0, .5, 1].map(k => `<line x1="${L}" x2="${W - Rr}" y1="${y(max / 1.1 * k)}" y2="${y(max / 1.1 * k)}" stroke="#EEE3E7"/><text x="${L - 6}" y="${y(max / 1.1 * k) + 3}" text-anchor="end" font-size="9" fill="#8A7580">${f(max / 1.1 * k)}</text>`).join('')}${S.months.map((m, i) => `<text x="${x(i)}" y="${H - 8}" text-anchor="middle" font-size="9" fill="#5C4A53">${fmon(m.a)}</text>`).join('')}${series.map(line).join('')}</svg></div>`; }
    const mrVs = (a, b) => { if (!has(b) || !num(b) || !has(a)) return '–'; const p = (a - b) / Math.abs(b) * 100; return `<span class="${p >= 0 ? 'q-ok' : 'q-over'}">${p >= 0 ? '+' : ''}${fmt(p, 1)}%</span>`; };
    const mrC = (v, u) => v == null ? '' : mrF(u || '', v);
    const mrCum = (a, upTo) => { let c = 0; return a.map((v, i) => i <= upTo ? (c += num(v)) : null); };
    function monthlyBlocks(d, dn) {
        const S = mrSeries(), sel = S.sel, M = S.months, cur = M[sel].ty, bud = M[sel].bud, fy = S.fy, cn = M[sel].l;
        const W = k => M.map(m => m.ty ? m.ty[k] : null), Wl = k => M.map(m => m.ly ? m.ly[k] : null), Bd = k => M.map(m => num(m.bud[k]) || null), sumTo = a => a.slice(0, sel + 1).reduce((q, v) => q + num(v), 0);
        const r = d.recv, nSup = new Set(r.map(x => x.grower).filter(Boolean)).size, rec = d.nisCr > 0 ? d.kMade / d.nisCr * 100 : null;
        /* summary page: the headline table */
        const ap = (a2, b2) => b2 ? a2 / b2 : null, rows = MR_ROWS.map(([l, k, u]) => { const v = cur[k], bv = bud[k], y = S.ytd[k], ly = S.lyy[k]; return [l, mrF(u, v), bv ? mrF(u, bv) : '–', bv ? mrVs(v, bv) : '–', mrF(u, y), ly ? mrF(u, ly) : '–', ly ? mrVs(y, ly) : '–']; });
        const apC = ap(cur.sR, cur.sKg), apY = ap(S.ytd.sR, S.ytd.sKg), apL = ap(S.lyy.sR, S.lyy.sKg);
        rows.splice(5, 0, ['Average kernel price (R/kg)', apC ? 'R ' + fmt(apC, 2) : '–', '–', '–', apY ? 'R ' + fmt(apY, 2) : '–', apL ? 'R ' + fmt(apL, 2) : '–', apL && apY ? mrVs(apY, apL) : '–']);
        rows.splice(0, 0, { sec: 'Kernel' }); rows.splice(7, 0, { sec: 'Oil, protein & oil cake' });
        const gaps = mrGaps(S), noLY = (gaps.find(x => /last year/.test(x.label)) || { items: [] }).items.length;
        const out = [{ page: dn + ' · Summary' }, rSec(1, 'Executive summary · ' + esc(cn), ''), ...rTable([['Measure'], ['This month', 'n'], ['Target', 'n'], ['vs target', 'n'], [`Year to date (YE${fyOf(fy[0])})`, 'n'], ['YTD last year', 'n'], ['YTD vs last year', 'n']], rows, null, { title: 'Executive summary', cls: 'roomy' }),
            rSmall(`Green is on or above target or last year, red is below. A dash means no target or no figures for last year.${noLY ? ` ${noLY} comparison${noLY === 1 ? '' : 's'} could not be made (see Missing information on the Reports page).` : ''}`)];
        const sumEnd = out.length;
        /* kernel division: the same sections as the weekly, then the month-by-month view */
        const expKg = sum(D().expected.filter(e => !e.receivedCode && e.kind !== 'oil'), 'kg'), cv2 = nisCover(d.onHand + (d.past ? 0 : expKg), d.asAt);
        out.push({ page: dn + ' · Kernel' }, ...secIntake(d, 1), ...secStock(d, 2), rKpis([['NIS in storage', fKk(d.onHand)], ...(d.past ? [] : [['NIS still expected', fKk(expKg)], ['Total NIS available', fKk(d.onHand + expKg)]]), ['Run-out date', d.onHand + expKg > 0 && cv2.tg ? fdate(cv2.until) : '–', cv2.tg && d.onHand + expKg > 0 ? fmt(cv2.wk, 1) + ' weeks of cracking' : '']]), ...secCrack(d, 3), ...secSales(d, 4));
        const cumTy = mrCum(W('nisIn'), sel), cumLy = mrCum(Wl('nisIn'), sel);
        out.push(rSec(5, 'Nut-in-shell received by month', ''), ...rTable([['Month'], ['Last year', 'n'], ['This year', 'n'], ['Target', 'n'], ['vs target', 'n'], ['Cumulative this year', 'n'], ['Cumulative last year', 'n']], M.map((m, i) => [m.l, i <= sel ? mrC(m.ly.nisIn) : '', i <= sel ? mrC(m.ty.nisIn) : '', m.bud.nisIn ? mrC(m.bud.nisIn) : '', i <= sel && m.bud.nisIn ? mrVs(m.ty.nisIn, m.bud.nisIn) : '', i <= sel ? mrC(cumTy[i]) : '', i <= sel ? mrC(cumLy[i]) : '']), ['Total', mrC(sumTo(Wl('nisIn'))), mrC(sumTo(W('nisIn'))), '', '', '', ''], { title: 'NIS received by month', per: 14 }), mrLine('NIS received: cumulative (kg)', [{ n: 'This year', v: cumTy }, { n: 'Last year', v: cumLy }], ''));
        out.push(rSec(6, 'Cracking & packing by month', ''), ...rTable([['Month'], ['NIS cracked', 'n'], ['Cracking target', 'n'], ['vs target', 'n'], ['SK packed', 'n'], ['Packing target', 'n'], ['vs target', 'n']], M.map((m, i) => [m.l, i <= sel ? mrC(m.ty.nisCr) : '', m.bud.nisCr ? mrC(m.bud.nisCr) : '', i <= sel && m.bud.nisCr ? mrVs(m.ty.nisCr, m.bud.nisCr) : '', i <= sel ? mrC(m.ty.skPk) : '', m.bud.skPk ? mrC(m.bud.skPk) : '', i <= sel && m.bud.skPk ? mrVs(m.ty.skPk, m.bud.skPk) : '']), ['Total', mrC(sumTo(W('nisCr'))), mrC(sumTo(Bd('nisCr'))), mrVs(sumTo(W('nisCr')), sumTo(Bd('nisCr'))), mrC(sumTo(W('skPk'))), mrC(sumTo(Bd('skPk'))), mrVs(sumTo(W('skPk')), sumTo(Bd('skPk')))], { title: 'Cracking and packing by month', per: 14 }), mrLine('Sound kernel packed: cumulative (kg)', [{ n: 'This year', v: mrCum(W('skPk'), sel) }, { n: 'Last year', v: mrCum(Wl('skPk'), sel) }], ''));
        if (d.packed.length) out.push(...rTable([['Style'], ['Grade'], ['Cartons', 'n'], ['kg', 'n']], groupBy(d.packed, x => [x.style, x.grade].join('|'), (k, rs) => [esc(rs[0].style || '–'), esc(rs[0].grade || '–'), fmt(sum(rs, 'cartons')), fmt(sum(rs, 'totalKg'), 2)]), ['Total', '', fmt(sum(d.packed, 'cartons')), fmt(d.skPk, 2)], { title: 'Packed by style' }));
        out.push(rSec(7, 'Kernel sales by month', ''), ...rTable([['Month'], ['Volume last year', 'n'], ['Volume this year', 'n'], ['Value last year', 'n'], ['Value this year', 'n'], ['Target', 'n'], ['Value vs last year', 'n']], M.map((m, i) => [m.l, i <= sel ? mrC(m.ly.sKg) : '', i <= sel ? mrC(m.ty.sKg) : '', i <= sel ? mrC(m.ly.sR, 'R') : '', i <= sel ? mrC(m.ty.sR, 'R') : '', m.bud.sR ? mrC(m.bud.sR, 'R') : '', i <= sel && m.ly.sR ? mrVs(m.ty.sR, m.ly.sR) : '']), ['Total', mrC(sumTo(Wl('sKg'))), mrC(sumTo(W('sKg'))), mrC(sumTo(Wl('sR')), 'R'), mrC(sumTo(W('sR')), 'R'), mrC(sumTo(Bd('sR')), 'R'), mrVs(sumTo(W('sR')), sumTo(Wl('sR')))], { title: 'Kernel sales by month', per: 14 }),
            mrLine('Kernel sales value: cumulative (R)', [{ n: 'This year', v: mrCum(W('sR'), sel) }, { n: 'Last year', v: mrCum(Wl('sR'), sel) }, { n: 'Target', v: mrCum(Bd('sR'), 11), dash: true }], 'R'),
            mrLine('Kernel average price (R/kg)', [{ n: 'This year', v: M.map((m, i) => i <= sel && m.ty.sKg ? m.ty.sR / m.ty.sKg : null) }, { n: 'Last year', v: M.map((m, i) => i <= sel && m.ly.sKg ? m.ly.sR / m.ly.sKg : null) }], 'R/kg'));
        const over = r.filter(x => ['moisture', 'pv', 'ffa'].some(k => band(k, x[k]) === 'over')), done = r.filter(x => !labMissing(x).length), fgm = D().fg.filter(x => inP(x.datePacked)), qn = k => fgm.filter(x => qaOf(x) === k).length;
        out.push(rSec(8, 'Quality & food safety', rKpis([['Batches received', fmt(r.length)], ['Fully tested', r.length ? `${done.length} of ${r.length}` : '–'], ['Over spec', fmt(over.length)], ['Moisture (wtd)', has(wavg(r, 'moisture')) ? fmt(wavg(r, 'moisture'), 2) + '%' : '–'], ['PV (wtd)', has(wavg(r, 'pv')) ? fmt(wavg(r, 'pv'), 2) : '–'], ['FFA (wtd)', has(wavg(r, 'ffa')) ? fmt(wavg(r, 'ffa'), 2) + '%' : '–']]) + rSmall(`Packed this month: ${fmt(fgm.length)} lot${fgm.length === 1 ? '' : 's'}, of which ${fmt(qn('Released'))} released, ${fmt(qn('Awaiting release'))} awaiting lab results and ${fmt(qn('On hold'))} on hold.`)));
        const tl = r.map(x => ({ x, t: transportOf(x) })).filter(y => y.t), tsp = tl.reduce((q, y) => q + y.t.share, 0), tkg = tl.reduce((q, y) => q + num(y.x.net), 0);
        out.push(rSec(9, 'Transport', rKpis([['Truck cost', fRr(tsp)], ['Batches with a cost', `${tl.length} of ${r.length}`], ['Cost per kg', tkg ? 'R ' + fmt(tsp / tkg, 2) : '–']])));
        if (tl.length) out.push(...rTable([['Route'], ['Batches', 'n'], ['kg', 'n'], ['Truck cost', 'n'], ['R/kg', 'n']], groupBy(tl, y => y.x.routeCode || 'Not recorded', (k, ys) => { const rt = D().routes.find(q => q.code === k), kg = ys.reduce((q, y) => q + num(y.x.net), 0), c = ys.reduce((q, y) => q + y.t.share, 0); return [esc(rt ? `${k} · ${rt.origin}` : k), fmt(ys.length), fmt(kg, 2), 'R ' + fmt(c, 2), kg ? 'R ' + fmt(c / kg, 2) : '–', c]; }).sort((x, y2) => y2[5] - x[5]).map(x => x.slice(0, 5)), ['Total', fmt(tl.length), fmt(tkg, 2), 'R ' + fmt(tsp, 2), tkg ? 'R ' + fmt(tsp / tkg, 2) : '–'], { title: 'Truck cost by route' }));
        /* oil division: the same four sections as the weekly, then the month-by-month view */
        out.push({ page: dn + ' · Oil' }, ...oilBlocks());
        out.push(rSec(5, 'Oil recovered by month', ''), ...rTable([['Month'], ['Crude oil', 'n'], ['Crude target', 'n'], ['vs target', 'n'], ['Food grade oil', 'n'], ['Food target', 'n'], ['vs target', 'n']], M.map((m, i) => [m.l, i <= sel ? mrC(m.ty.crude) : '', m.bud.crude ? mrC(m.bud.crude) : '', i <= sel && m.bud.crude ? mrVs(m.ty.crude, m.bud.crude) : '', i <= sel ? mrC(m.ty.food) : '', m.bud.food ? mrC(m.bud.food) : '', i <= sel && m.bud.food ? mrVs(m.ty.food, m.bud.food) : '']), ['Total', mrC(sumTo(W('crude'))), mrC(sumTo(Bd('crude'))), mrVs(sumTo(W('crude')), sumTo(Bd('crude'))), mrC(sumTo(W('food'))), mrC(sumTo(Bd('food'))), mrVs(sumTo(W('food')), sumTo(Bd('food')))], { title: 'Oil recovered by month', per: 14 }),
            mrLine('Oil recovered: cumulative vs target (kg)', [{ n: 'Crude oil', v: mrCum(W('crude'), sel), c: '#FF8A3D' }, { n: 'Crude target', v: mrCum(Bd('crude'), 11), c: '#FF8A3D', dash: true }, { n: 'Food grade oil', v: mrCum(W('food'), sel), c: '#7CB342' }, { n: 'Food target', v: mrCum(Bd('food'), 11), c: '#7CB342', dash: true }], ''));
        /* commentary: highlights and concerns drafted from the figures; actions left for the reader */
        const hl = [], beat = [['NIS cracked', cur.nisCr, bud.nisCr], ['sound kernel packed', cur.skPk, bud.skPk], ['kernel sales value', cur.sR, bud.sR], ['crude grade oil recovered', cur.crude, bud.crude], ['food grade oil recovered', cur.food, bud.food], ['oil, protein and oil cake sales', cur.oR, bud.oR]].filter(x => num(x[2]) > 0);
        const ahead = beat.filter(x => x[1] >= x[2]), behind = beat.filter(x => x[1] < x[2]);
        if (ahead.length) hl.push(`• Ahead of target: ${ahead.map(x => `${x[0]} (+${fmt((x[1] - x[2]) / x[2] * 100, 0)}%)`).join(', ')}.`);
        if (behind.length) hl.push(`• Behind target: ${behind.map(x => `${x[0]} (${fmt((x[1] - x[2]) / x[2] * 100, 0)}%)`).join(', ')}.`);
        hl.push(`• Intake: ${r.length ? `${fKk(d.nisIn)} NIS received over ${r.length} batch${r.length === 1 ? '' : 'es'} from ${nSup} supplier${nSup === 1 ? '' : 's'}` : 'no NIS received'} this month${S.lyy.nisIn ? `; year to date ${fKk(S.ytd.nisIn)} against ${fKk(S.lyy.nisIn)} last year (${S.ytd.nisIn >= S.lyy.nisIn ? '+' : ''}${fmt((S.ytd.nisIn - S.lyy.nisIn) / S.lyy.nisIn * 100, 0)}%)` : ''}.`);
        if (rec != null) hl.push(`• Recovery on cracked NIS was ${fmt(rec, 1)}%.`);
        if (S.lyy.sR) hl.push(`• Kernel sales value year to date is ${fRr(S.ytd.sR)} against ${fRr(S.lyy.sR)} last year (${S.ytd.sR >= S.lyy.sR ? '+' : ''}${fmt((S.ytd.sR - S.lyy.sR) / S.lyy.sR * 100, 0)}%).`);
        const cv = OIL_GROUPS.map(g => oilCover(g, 0, d.past ? d.asAt : null)), lim = cv.filter(c => c.kg > 0 || c.per > 0).sort((x, y) => x.wk - y.wk)[0], rk = [];
        if (d.cover != null && d.cover > 16) rk.push(`• NIS on hand is ${fmt(d.cover, 1)} weeks of cracking, which is a lot to hold in storage. Quality can slip the longer it sits.`); else if (d.cover != null && d.cover < 4) rk.push(`• NIS on hand covers only ${fmt(d.cover, 1)} weeks of cracking, so intake needs to pick up.`);
        if (lim && lim.wk < 2) rk.push(`• Oil raw material cover is ${fmt(lim.wk, 1)} weeks, limited by ${lim.g[1].toLowerCase()}.`);
        if (over.length) rk.push(`• ${over.length} batch${over.length === 1 ? ' is' : 'es are'} over spec: ${over.slice(0, 5).map(x => x.code).join(', ')}${over.length > 5 ? '…' : ''}.`);
        if (qn('On hold')) rk.push(`• ${qn('On hold')} packed lot${qn('On hold') === 1 ? ' is' : 's are'} on hold.`);
        RP.drafts.monthly = hl.join('\n'); RP.drafts.monthlyRisk = rk.join('\n'); RP.drafts.monthlyAct = '';
        out.splice(sumEnd, 0, rSec(2, 'Commentary', ''), rNotes('monthly'), rNotes('monthlyRisk'), rNotes('monthlyAct'));
        return out;
    }
    function repBlocks() {
        const d = repData(), t = RP.type;
        RP.compact = t === 'directors' && RP.span !== 'month'; RP.tight = mthly(); RP.pv = repPrevVals();
        RP.drafts = repDrafts(d);
        const dn = ({ day: 'Daily', week: 'Weekly', month: 'Monthly', quarter: 'Quarterly', year: 'Annual' }[RP.span] ? ({ day: 'Daily', week: 'Weekly', month: 'Monthly', quarter: 'Quarterly', year: 'Annual' }[RP.span] + ' ') : '') + "Director's Report";
        if (t === 'directors' && RP.span === 'month') return monthlyBlocks(d, dn);
        if (t === 'directors') return [{ page: dn + ' · Kernel' }, ...secIntake(d, 1), ...secStock(d, 2), ...secCrack(d, 3), ...secSales(d, 4), rNotes('kernelHl'), rNotes('kernelRisk'), { page: dn + ' · Oil' }, ...oilBlocks(), rNotes('oilHl'), rNotes('oilRisk')];
        if (t === 'intake') { const r = d.recv, tr = r.filter(x => num(x.truckRate) > 0), trk = sum(tr, 'net'), pf = x => labMissing(x).filter(m => m !== 'Moisture'), miss = r.filter(x => pf(x).length);
            return [{ page: 'Intake report' }, ...secIntake(d, 1), rSec(2, 'Transport', rKpis([['Loads with a truck cost', `${tr.length} of ${r.length}`], ['Truck cost', fRr(sum(tr, 'truckRate'))], ['Cost per kg', trk ? 'R ' + fmt(sum(tr, 'truckRate') / trk, 2) : '–']])),
                rSec(3, 'PV & FFA outstanding', miss.length ? '' : rNone('Every batch received in this period has its PV and FFA.')), ...(miss.length ? rTable([['Batch', 'mono'], ['Supplier'], ['Received'], ['Missing']], miss.map(x => [esc(x.code), esc(x.grower || ''), fdS(x.date), pf(x).join(', ')]), null, { title: 'PV & FFA outstanding' }) : []), rNotes('intake')]; }
        if (t === 'stock') return [{ page: 'Stock report' }, ...secStock(d, 1, true), rSec(2, 'Movement in this period', rKpis([['NIS received', fKk(d.nisIn)], ['NIS cracked', fKk(d.nisCr)], ['Net change', d.nisIn || d.nisCr ? (d.nisIn - d.nisCr >= 0 ? '+' : '') + fmt(d.nisIn - d.nisCr, 2) + ' kg' : '–']])), rNotes('stock')];
        if (t === 'production') { const p = d.prod, rec = d.nisCr > 0 ? d.kMade / d.nisCr * 100 : null;
            return [{ page: 'Production report' }, rSec(1, 'Summary', rKpis([['Runs', fmt(p.length)], ['NIS cracked', fKk(d.nisCr)], ['Kernel produced', fKk(d.kMade)], ['Recovery', rec != null ? fmt(rec, 1) + '%' : '–'], ['Shell', fKk(sum(p, 'shellKg'))], ['Reject / oil grade', fKk(sum(p, 'rejectKg'))], ['Downtime', sum(p, 'downtime') ? fmt(sum(p, 'downtime'), 1) + ' h' : '–'], ['SK packed', fKk(d.skPk)]])),
                ...secCrack(d, 2), rSec(3, 'Production runs', p.length ? '' : rNone('No production runs captured for this period.')), ...(p.length && long() ? rTable([['Period'], ['Runs', 'n'], ['NIS kg', 'n'], ['Kernel kg', 'n'], ['Rec %', 'n'], ['Downtime h', 'n']], repBuckets().map(x => { const rs = p.filter(r => r.date >= x.a && r.date <= x.b), n1 = sum(rs, 'nisKg'), k1 = sum(rs, 'kernelKg'); return [x.l, fmt(rs.length), fmt(n1, 2), fmt(k1, 2), n1 ? fmt(k1 / n1 * 100, 1) : '–', sum(rs, 'downtime') ? fmt(sum(rs, 'downtime'), 1) : '–']; }), ['Total', fmt(p.length), fmt(d.nisCr, 2), fmt(d.kMade, 2), rec != null ? fmt(rec, 1) : '', sum(p, 'downtime') ? fmt(sum(p, 'downtime'), 1) : ''], { title: 'Production by period' }) : []),
                rSec(4, 'Packing by style', d.packed.length ? '' : rNone('Nothing packed in this period.')), ...(d.packed.length ? rTable([['Style'], ['Grade'], ['Cartons', 'n'], ['kg', 'n']], groupBy(d.packed, r => [r.style, r.grade].join('|'), (k, rs) => [esc(rs[0].style || '–'), esc(rs[0].grade || '–'), fmt(sum(rs, 'cartons')), fmt(sum(rs, 'totalKg'), 2)]), ['Total', '', fmt(sum(d.packed, 'cartons')), fmt(d.skPk, 2)], { title: 'Packing by style' }) : []), rNotes('production')]; }
        if (t === 'sales') return [{ page: 'Kernel sales report' }, rSec(1, 'Summary', rKpis([['Dispatches', fmt(d.sold.length)], ['Customers', fmt(new Set(d.sold.map(x => x.customer)).size)], ['Kernel sold', fKk(d.sKg)], ['Sales value', fRr(d.sR)], ['Avg price', d.sKg && d.sR ? 'R ' + fmt(d.sR / d.sKg, 2) + '/kg' : '–']])), ...secSales(d, 2, true), rNotes('sales')];
        if (t === 'quality') { const c = cfg(), r = d.recv, bc = (k, v, dd) => has(v) ? `<span class="q-${band(k, v) || 'ok'}">${fmt(v, dd)}</span>` : '–', over = r.filter(x => ['moisture', 'pv', 'ffa'].some(k => band(k, x[k]) === 'over')), done = r.filter(x => !labMissing(x).length);
            return [{ page: 'Quality report' }, rSec(1, 'Summary', rKpis([['Batches received', fmt(r.length)], ['Fully tested', r.length ? `${done.length} of ${r.length}` : '–'], ['Moisture (wtd)', has(wavg(r, 'moisture')) ? fmt(wavg(r, 'moisture'), 2) + '%' : '–'], ['PV (wtd)', has(wavg(r, 'pv')) ? fmt(wavg(r, 'pv'), 2) : '–'], ['FFA (wtd)', has(wavg(r, 'ffa')) ? fmt(wavg(r, 'ffa'), 2) + '%' : '–'], ['Over spec', fmt(over.length)]]) + rSmall(`Spec limits: moisture ${has(c.moistureOver) ? fmt(c.moistureOver, 2) + '%' : '–'} · PV ${has(c.pvOver) ? fmt(c.pvOver, 2) : '–'} · FFA ${has(c.ffaOver) ? fmt(c.ffaOver, 2) + '%' : '–'} (amber = marginal, red = over spec).`)),
                rSec(2, 'Results by batch', r.length ? '' : rNone('No batches received in this period.')), ...(r.length ? rTable([['Date'], ['Batch', 'mono'], ['Supplier'], ['Moist %', 'n'], ['PV', 'n'], ['FFA %', 'n'], ['SKR %', 'n'], ['USKR %', 'n']], r.map(x => [fdS(x.date), esc(x.code), esc(x.grower || ''), bc('moisture', x.moisture, 2), bc('pv', x.pv, 2), bc('ffa', x.ffa, 2), has(x.skr) ? fmt(x.skr, 1) : '–', has(x.uskr) ? fmt(x.uskr, 1) : '–']), null, { title: 'Results by batch' }) : []), rNotes('quality')]; }
        return [];
    }
    /* ---- page shell, live drawing and pagination ---- */
    const LOGO = 'assets/brand/macavation-logo.png';
    const rHead = title => { const [k, m] = title.includes(' · ') ? title.split(' · ') : ['', title]; return `<div class="wk-head"><div class="wk-brand"><img src="${LOGO}" alt="Macavation"><div class="wk-app"><i></i><span>MACVIEW</span><i></i></div></div><div class="wk-title">${k ? `<small>${esc(k)}</small>` : ''}<b>${esc(m)}</b><span>${esc(repLabel())}</span></div></div>`; };
    const rPage = title => `<div class="wpage${RP.compact || RP.tight ? ' compact' : ''}${RP.sq ? ' sq' + RP.sq : ''}" data-title="${esc(title)}">${rHead(title)}<div class="wk-body"></div><div class="wk-foot"><span>Macavation (Pty) Ltd · MacView</span><span>Prepared ${fdate(today())}</span><span class="pgno"></span></div></div>`;
    const pill = (on, attr, label) => `<button type="button" class="mvr-pill${on ? ' on' : ''}" ${attr}>${label}</button>`;
    function viewReports() {
        if (!RP.from) repSet('week', addDays(today(), -7));
        const cust = RP.span === 'custom';
        return `<p class="text-muted mb-3">Choose a report and a period. The report updates as you go, and Download PDF saves exactly what you see.${repCanSend() ? ' Send on WhatsApp sends that same PDF.' : ''}</p>
        ${mrMissBar()}
        <div class="card rep-ctl"><div class="rc-row"><span class="rc-l">Report</span><div class="mvr-pills">${REP_TYPES.map(([k, l]) => pill(RP.type === k, `data-rtype="${k}"`, l)).join('')}</div></div>
          <div class="rc-row"><span class="rc-l">Period</span><div class="mvr-pills">${REP_SPANS.map(([k, l]) => pill(RP.span === k, `data-rspan="${k}"`, l)).join('')}</div></div>
          <div class="rc-row rc-nav">${cust ? `<input type="date" class="form-control form-control-sm" style="width:auto" id="rcFrom" value="${RP.from}"><span class="text-muted">to</span><input type="date" class="form-control form-control-sm" style="width:auto" id="rcTo" value="${RP.to}">` : `<button type="button" class="btn btn-sm btn-outline-secondary" data-rstep="-1" title="Previous" aria-label="Previous period">‹</button><b class="rc-lab">${esc(repLabel())}</b><button type="button" class="btn btn-sm btn-outline-secondary" data-rstep="1" title="Next" aria-label="Next period">›</button><button type="button" class="btn btn-sm btn-link" data-rstep="0">${RP.span === 'day' ? 'Today' : 'Current'}</button>`}
            <span class="grow"></span><span class="rc-cm" id="rcCm"></span>${repCanSend() ? '<button type="button" class="btn btn-sm btn-outline-success" data-ract="send"><i class="fab fa-whatsapp me-1" aria-hidden="true"></i>Send on WhatsApp</button>' : ''}<button type="button" class="btn btn-sm btn-primary" data-ract="pdf"><i class="fas fa-file-pdf me-1" aria-hidden="true"></i>Download PDF</button></div></div>
        ${ERR ? `<div class="alert alert-warning">${esc(ERR)}</div>` : ''}
        <div class="rep-scroll"><div class="rep-pages" id="repPages">${R ? '' : '<div class="text-muted py-5 text-center"><i class="fas fa-spinner fa-spin me-2" aria-hidden="true"></i>Loading the figures…</div>'}</div></div>`;
    }
    function render() { if (!HOST) return; closeModal(); HOST.innerHTML = viewReports(); if (R) repDraw(); }
    function repDraw(sq = 0) {
        const host = $('#repPages'); if (!host || !R) return;
        if (!host.offsetParent) return; // hidden tab: draw when shown (pagination needs real heights)
        const blocks = repBlocks(); RP.sq = sq; host.style.zoom = ''; host.innerHTML = ''; let body = null, title = '', held = null;
        const newPage = t => { host.insertAdjacentHTML('beforeend', rPage(t)); body = host.lastElementChild.querySelector('.wk-body'); };
        for (const b of blocks) {
            if (typeof b === 'object' && b && b.page) { title = b.page; newPage(title); continue; }
            if (!b) continue; if (!body) newPage(title);
            const tmp = document.createElement('div'); tmp.innerHTML = b; const el = tmp.firstElementChild; if (!el) continue;
            if (el.matches('section.wk-sec') && el.children.length === 1) { held = el; continue; }
            if (held) { el.prepend(held); held = null; }
            body.appendChild(el);
            if (body.scrollHeight > body.clientHeight + 1 && el.classList.contains('rnote')) el.classList.add('mini');
            if (body.scrollHeight > body.clientHeight + 1 && body.children.length > 1) { el.remove(); el.classList.remove('mini'); newPage(title); body.appendChild(el); }
        }
        if (RP.compact && sq < 2 && host.querySelectorAll('.wpage').length > 2) return repDraw(sq + 1);
        const pages = [...host.querySelectorAll('.wpage')]; pages.forEach((p, i) => { p.querySelector('.pgno').textContent = `Page ${i + 1} of ${pages.length}`; });
        repFit(); repNoteBar(); repLoadNotes();
    }
    function repFit() { const host = $('#repPages'); if (!host || !host.parentElement) return; const w = host.parentElement.clientWidth - 4, n = host.querySelectorAll('.wpage').length || 1, side = w >= 700 && n > 1, cols = side ? Math.min(n, 2) : 1, full = cols * 794 + (cols - 1) * 20;
        host.classList.toggle('side', side); host.style.width = full + 'px'; const k = Math.min(1, w / full); host.style.zoom = k < 1 ? k : ''; }
    const repKey = () => `${RP.type}_${RP.from}_${RP.to}`;
    async function repLoadNotes() { const k = repKey(); if (RP.notesFor === k) return; RP.notesFor = k; RP.notes = {};
        try { RP.notes = await dataFunctions.getMacviewReportNotes(k); } catch (e) { RP.notes = {}; }
        if (RP.notesFor === k && $('#repPages')) repDraw(); }
    async function repSaveNote(k, v) { if (v === repNoteText(k).trim()) return; const ok = { ...(RP.notes.ok || {}) }; delete ok[k]; RP.notes = { ...RP.notes, [k]: v, ok }; await repStoreNotes(); repDraw(); }
    /* PDF tools, loaded on first use (pinned versions) */
    let LIBS = null;
    const loadScript = src => new Promise((ok, no) => { const sc = document.createElement('script'); sc.src = src; sc.onload = ok; sc.onerror = no; document.head.appendChild(sc); });
    const loadLibs = () => LIBS = LIBS || Promise.all([window.jspdf ? null : loadScript('https://cdn.jsdelivr.net/npm/jspdf@2.5.1/dist/jspdf.umd.min.js'), window.html2canvas ? null : loadScript('https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/dist/html2canvas.min.js')]).catch(e => { LIBS = null; throw e; });
    function saveFile(filename, blob) { const u = URL.createObjectURL(blob), a = document.createElement('a'); a.href = u; a.download = filename; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 4000); return true; }
    const repFileName = () => { const nm = (REP_TYPES.find(x => x[0] === RP.type) || [, 'Report'])[1].replace("'", ''), per2 = RP.span === 'month' ? RP.from.slice(0, 7) : RP.span === 'week' ? (w => `${w.y}-W${String(w.w).padStart(2, '0')}`)(isoWeekOf(RP.from)) : RP.from === RP.to ? RP.from : `${RP.from}_to_${RP.to}`;
        return `Macavation_${nm}_Report_${per2}.pdf`.replace(/\s+/g, '_'); };
    /* the pages exactly as shown, one A4 image each */
    async function repPdfDoc() {
        await loadLibs(); const h2c = window.html2canvas, host = $('#repPages'), z = host.style.zoom; host.style.zoom = ''; host.classList.add('capturing');
        try { const { jsPDF } = window.jspdf, doc = new jsPDF({ unit: 'mm', format: 'a4' }), pages = [...host.querySelectorAll('.wpage')];
            for (let i = 0; i < pages.length; i++) { const c = await h2c(pages[i], { scale: 2, backgroundColor: '#ffffff', useCORS: true, logging: false }); if (i) doc.addPage(); doc.addImage(c.toDataURL('image/jpeg', 0.93), 'JPEG', 0, 0, 210, 297); }
            return doc;
        } finally { host.classList.remove('capturing'); host.style.zoom = z; }
    }
    const repGate = mode => { if (!repPending().length) return true; if (repCanApprove()) repReview(mode || true); else toast('The comments on this report still need to be approved first.'); return false; };
    async function repPdf() {
        if (RP.busy || !repGate()) return;
        RP.busy = true; const btn = HOST.querySelector('[data-ract="pdf"]'), lbl = btn.innerHTML; btn.textContent = 'Preparing…'; btn.disabled = true;
        try { saveFile(repFileName(), (await repPdfDoc()).output('blob')); }
        catch (e) { toast('The PDF could not be made here.'); }
        finally { RP.busy = false; btn.innerHTML = lbl; btn.disabled = false; }
    }
    /* WhatsApp: the existing send dialog (report-whatsapp-send.js) does recipients, sending and results.
       The published record of this report is made only when Send is pressed (prepare), from the
       approved comments, and the PDF is these pages. */
    function repSend() {
        if (RP.busy || !repCanSend() || !repGate('send')) return;
        const W = window.ReportWhatsappSend, key = repKey();
        W.init();
        W.setPdfProvider(async () => (await repPdfDoc()).output('datauristring').split(',')[1]);
        W.open({ filename: repFileName(), periodLabel: repLabel(),
            prepare: async () => { if (repKey() !== key) throw Object.assign(new Error('changed'), { userMessage: 'The report on screen changed. Close this and press Send again.' });
                const r = await dataFunctions.publishMacviewReport(key);
                if (!r || r.success === false || !r.report_instance_id) throw Object.assign(new Error('publish'), { userMessage: (r && r.error) || 'The report could not be published for sending.' });
                return r.report_instance_id; } });
    }

    /* ---------------------------------------------------------------- events (bound on the host, removed by destroy) */
    function onClick(e) {
        const t = e.target.closest && e.target.closest('[data-rtype],[data-rspan],[data-rstep],[data-ract],[data-rnact],[data-mvr-close]'); if (!t || !HOST.contains(t)) return;
        if (t.hasAttribute('data-mvr-close')) return closeModal();
        if (t.dataset.rtype) { RP.type = t.dataset.rtype; return render(); }
        if (t.dataset.rspan) { const sp = t.dataset.rspan; if (sp === 'custom') { RP.span = 'custom'; } else repSet(sp, RP.anchor || RP.from); return render(); }
        if (t.dataset.rstep) { const v = +t.dataset.rstep; if (v) repStep(v); else repSet(RP.span, today()); return render(); }
        if (t.dataset.ract === 'pdf') return repPdf(); if (t.dataset.ract === 'send') return repSend(); if (t.dataset.ract === 'review') return repReview(false);
        if (t.dataset.rnact) { e.preventDefault(); const k = t.dataset.k, n = HOST.querySelector(`[data-rnote="${k}"]`);
            if (t.dataset.rnact === 'approve') { repApprove({ [k]: n ? n.innerText.trim() : repNoteText(k) }); toast('Comment approved'); }
            else { const nt = { ...RP.notes }, ok = { ...(nt.ok || {}) }; delete nt[k]; delete ok[k]; nt.ok = ok; RP.notes = nt; repStoreNotes(); repDraw(); toast('Comment redrafted from the figures'); } }
    }
    function onChange(e) { if (e.target.id === 'rcFrom' || e.target.id === 'rcTo') { const f = $('#rcFrom').value, t = $('#rcTo').value; if (f && t && f <= t) { RP.from = f; RP.to = t; RP.anchor = f; render(); } else toast('Choose a start date before the end date.'); } }
    function onFocusOut(e) { const n = e.target.closest && e.target.closest('[data-rnote]'); if (n && !(e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest('[data-rnact]'))) repSaveNote(n.dataset.rnote, n.innerText.trim()); }
    function onToggle(e) { const d = e.target; if (d && d.matches && d.matches('details.mvr-miss')) missOpen.monthly = d.open; }
    function onKey(e) { if (e.key === 'Escape' && HOST && HOST.querySelector('.mvr-modal')) closeModal(); }

    async function load() {
        if (LOADING) return LOADING;
        LOADING = (async () => {
            try {
                const raw = await dataFunctions.getMacviewReportData();
                if (!raw) throw new Error('no data');
                R = raw; DC = null; SBL = null; MR_MEMO = { k: '', v: null }; ERR = '';
            } catch (e) {
                console.warn('[mvReports] get_macview_report_data failed. Apply migration 20261213150000_macview_reports.sql if needed.', e);
                ERR = 'The report figures could not be loaded. Reload the page to try again.';
            } finally { LOADING = null; }
            render();
        })();
        return LOADING;
    }
    /** Called by reports_page.js each time the Reports tab is shown. */
    function show(host) {
        if (!host) return;
        if (HOST !== host) {
            destroy(); HOST = host;
            HOST.addEventListener('click', onClick); HOST.addEventListener('change', onChange); HOST.addEventListener('focusout', onFocusOut); HOST.addEventListener('toggle', onToggle, true);
            document.addEventListener('keydown', onKey); window.addEventListener('resize', repFit);
        }
        render();
        if (!R) load();
    }
    function destroy() {
        if (HOST) { HOST.removeEventListener('click', onClick); HOST.removeEventListener('change', onChange); HOST.removeEventListener('focusout', onFocusOut); HOST.removeEventListener('toggle', onToggle, true); }
        document.removeEventListener('keydown', onKey); window.removeEventListener('resize', repFit);
        if (window.ReportWhatsappSend && window.ReportWhatsappSend.destroy) window.ReportWhatsappSend.destroy();
        HOST = null; R = null; DC = null; SBL = null; RP.notesFor = null;
    }
    return { show, destroy, _test: { repData: () => repData(), setData: d => { R = d; DC = null; SBL = null; }, RP } };
})();
window._mvReports = _mvReports;
