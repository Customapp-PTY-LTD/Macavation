/**
 * Home dashboard: a copy of MacView's dashboard (7 Dec 2026).
 *
 * Tabs (as in MacView): Overview, Procurement, Kernel production, Quality, Kernel stock & sales, Oil.
 * Every tab follows the period buttons (Today / 7 days / 30 days / This month / Week / Quarter /
 * Financial year / Custom) and compares with the previous period. Line graphs compare each month
 * with the same month last financial year (Apr-Mar, YE2027 = 1 Apr 2026 to 31 Mar 2027).
 *
 * The only part of the old dashboard kept is the raw material runway forecast, which now sits on
 * the Procurement tab (js/runway_forecast.js).
 *
 * Data: one read, get_macview_dashboard_data (migrations 20261207120000 and 20261207170000), returns the rows already
 * shaped like MacView's own collections; the sums below are MacView's own, ported.
 *
 * Security: every database value reaches the page through esc() (text and attributes) or
 * textContent. Rand values arrive NULL when the role may not see prices; the page then shows "–".
 */
var _dashboard = function () {
    'use strict';

    /* ---------------------------------------------------------------- helpers (MacView) */
    const C = k => 'var(--mac-mv-' + k + ')';
    const PAL = ['1', '2', '3', '4', '5', '6', '7', '8'].map(C);
    const TY = C('ty'), LY = C('ly'), TG = C('target'), OILC = C('oil'), BLUE = C('7'), UP = C('up'), WARN = C('4');
    const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const num = v => { const n = typeof v === 'number' ? v : parseFloat(String(v == null ? '' : v).replace(/[,\sR]/g, '')); return isNaN(n) ? 0 : n; };
    const has = v => v !== null && v !== undefined && v !== '' && !(typeof v === 'number' && isNaN(v));
    const fmt = (n, d = 0) => (!has(n) || isNaN(n)) ? '–' : Number(n).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
    const fkg = n => fmt(n, 2) + ' kg';
    const fk0 = n => fmt(n, 0) + ' kg';
    const sum = (a, k) => a.reduce((s, x) => s + num(typeof k === 'function' ? k(x) : x[k]), 0);
    const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    const addDays = (s, n) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
    const addMonths = (s, n) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 10); };
    const dDiff = (a, b) => Math.round((new Date(b + 'T00:00:00Z') - new Date(a + 'T00:00:00Z')) / 864e5);
    const fdate = s => s ? new Date(s + 'T00:00:00Z').toLocaleDateString('en-ZA', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '–';
    const fday = s => new Date(s + 'T00:00:00Z').toLocaleDateString('en-ZA', { day: '2-digit', month: 'short', timeZone: 'UTC' });
    const wavg = (rows, k) => { const x = rows.filter(r => has(r[k]) && num(r.net) > 0); const w = sum(x, 'net'); return w ? x.reduce((s, r) => s + num(r[k]) * num(r.net), 0) / w : null; };
    const niceStep = r => { if (!(r > 0)) return 1; const p = Math.pow(10, Math.floor(Math.log10(r))), m = r / p; return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * p; };
    const by2 = (arr, f, v) => { const o = {}; arr.forEach(x => { const k = (f(x) || '').slice(0, 7); o[k] = (o[k] || 0) + v(x); }); return o; };

    /* ---- ISO weeks and the Apr-Mar financial year ---- */
    function isoWeekOf(s) { const d = new Date(s + 'T00:00:00Z'), day = (d.getUTCDay() + 6) % 7; d.setUTCDate(d.getUTCDate() - day + 3); const y = d.getUTCFullYear(), j4 = new Date(Date.UTC(y, 0, 4)); return { y, w: 1 + Math.round(((d - j4) / 864e5 - 3 + ((j4.getUTCDay() + 6) % 7)) / 7) }; }
    function weekRange(y, w) { const j4 = new Date(Date.UTC(y, 0, 4)), mon = new Date(j4); mon.setUTCDate(j4.getUTCDate() - ((j4.getUTCDay() + 6) % 7) + (w - 1) * 7); const a = mon.toISOString().slice(0, 10); return [a, addDays(a, 6)]; }
    const fyOf = s => { const p = s.split('-').map(Number); return p[1] >= 4 ? p[0] + 1 : p[0]; };
    const fyRange = ye => [(ye - 1) + '-04-01', ye + '-03-31'];
    const fqOf = s => { const m = +s.slice(5, 7); return { ye: fyOf(s), q: m >= 4 ? Math.floor((m - 4) / 3) + 1 : 4 }; };
    const quarterRange = (ye, q) => { const sm = [4, 7, 10, 1][q - 1], y = q === 4 ? ye : ye - 1, a = y + '-' + String(sm).padStart(2, '0') + '-01'; return [a, addDays(addMonths(a, 3), -1)]; };
    const fmon = s => new Date(s + 'T00:00:00Z').toLocaleDateString('en-ZA', { month: 'short', timeZone: 'UTC' });
    const qLabel = (ye, q) => { const r = quarterRange(ye, q); return 'YE' + ye + ' Q' + q + ' · ' + fmon(r[0]) + '–' + fmon(r[1]) + ' ' + r[1].slice(0, 4); };
    const mEnd = s => addDays(addMonths(s.slice(0, 8) + '01', 1), -1);
    const MN = m => new Date(m + '-01T00:00:00').toLocaleDateString('en-ZA', { month: 'short' });
    const MF = m => new Date(m + '-01T00:00:00').toLocaleDateString('en-ZA', { month: 'long', year: 'numeric' });

    /* ---------------------------------------------------------------- state */
    const TABS = [['overview', 'Overview'], ['procurement', 'Procurement'], ['production', 'Kernel production'], ['quality', 'Quality'], ['stock', 'Kernel stock & sales'], ['oil', 'Oil']];
    const PRESETS = [['today', 'Today'], ['7d', '7 days'], ['30d', '30 days'], ['mtd', 'This month'], ['week', 'Week'], ['quarter', 'Quarter'], ['fy', 'Financial year'], ['custom', 'Custom']];
    const STATE_KEY = 'mac_home_dashboard_state';
    let st = { tab: 'overview', preset: '7d', week: null, quarter: null, fy: null, from: '', to: '', mode: 'mon' };
    let D = null;            // the data bundle
    let runwayNode = null;   // the runway card, kept between renders so its chart is not rebuilt
    let runwayMounted = false;

    const saveState = () => { try { localStorage.setItem(STATE_KEY, JSON.stringify({ tab: st.tab, preset: st.preset, mode: st.mode })); } catch (e) { /* private mode */ } };
    const loadState = () => { try { const s = JSON.parse(localStorage.getItem(STATE_KEY) || 'null'); if (s) { if (TABS.some(t => t[0] === s.tab)) st.tab = s.tab; if (PRESETS.some(p => p[0] === s.preset)) st.preset = s.preset; st.mode = s.mode === 'cum' ? 'cum' : 'mon'; } } catch (e) { /* ignore */ } };

    /* ---------------------------------------------------------------- data accessors (MacView names) */
    const CODE_NAME = { ZRNMBGH: 'Butter Grade – High Oil', ZRNMBGL: 'Butter Grade – Low Oil', ZRNMS0: 'Style 0', ZRNMS1: 'Style 1', ZRNMS1S: 'Style 1S', ZRNMS4: 'Style 4', ZRNMS4S: 'Style 4S', ZRNMS5: 'Style 5', ZRNMS5M: 'Style 5M', ZRNMS6: 'Style 6', ZRNMSF: 'Style Fines', ZRNMSSP: 'Style SP 75%W', ZRNMNIS: 'Nut in Shell (Crush)', ZRFOM1: 'Food grade oil', ZRCOM1: 'Crude grade oil', ZRFPM1: 'Protein powder', OILCAKE: 'Oil cake' };
    const OIL_CODES = ['ZRFOM1', 'ZRCOM1', 'ZRFPM1', 'OILCAKE', 'ZRNMCR'];
    const PK2CODE = { 'Style SP': 'ZRNMSSP', 'Style 0': 'ZRNMS0', 'Style 1': 'ZRNMS1', 'Style 1S': 'ZRNMS1S', 'Style 4L': 'ZRNMS4', 'Style 5': 'ZRNMS5', 'Style 6': 'ZRNMS6' };
    const KS_NAME = { ZRNMSSP: 'Style SP', ZRNMS0: 'Style 0', ZRNMS1: 'Style 1', ZRNMS1S: 'Style 1S', ZRNMS4: 'Style 4L', ZRNMS5: 'Style 5', ZRNMS6: 'Style 6', ZRNMSF: 'Fines', ZRNMBGH: 'Butter grade – high oil', ZRNMBGL: 'Butter grade – low oil', ZRNMNIS: 'Nut in Shell (Crush)' };
    const CTN_KG = 11.34;
    const OIL_DENS = 0.92;   // kg per litre
    const PROC_T = [['cracker', 'Cracker dust', C('3')], ['kdust', 'Kernel dust', C('5')], ['fgk', 'Food grade kernel', C('2')], ['crude', 'Crude grade kernel', C('1')]];

    const arr = k => (D && Array.isArray(D[k])) ? D[k] : [];
    const SALES = kind => arr('kernel_sales').concat(arr('oil_sales')).filter(x => x.date && (OIL_CODES.indexOf(x.code) >= 0 ? 'Oil' : 'Kernel') === kind);
    const saleVal = x => num(x.value);
    const saleName = c => CODE_NAME[c] || c || 'Unknown';
    const seesPrices = () => !!(D && D.sees_prices);
    const OILP = () => arr('oilprod').filter(x => x.date);
    const prIn = x => num(x.inKernel) + num(x.inFood) + num(x.inDust) + num(x.inCracker) * 0.5 + num(x.inShell);
    const prYield = (L, inp) => inp ? L * OIL_DENS / inp * 100 : null;
    const normSup = n => { n = String(n || '–').trim(); return /golden/i.test(n) && /mc\s?nut/i.test(n) ? 'Golden Macadamias Processing + Mcnut' : /^golden/i.test(n) ? 'Golden Macadamias Processing' : n; };
    const procRows = () => arr('oil_raws').filter(r => r.date).map(r => ({ date: r.date, supplier: normSup(r.supplier), cracker: num(r.cracker), kdust: num(r.kdust), fgk: num(r.fgk), crude: num(r.crude) }));
    const procTot = r => PROC_T.reduce((q, t) => q + r[t[0]], 0);
    /* MacView's own settings (budgets, carton weight, oil working days), from the archive. Null on a database without it. */
    const ST = () => (D && D.mv_settings) || null;
    const ctnKg = () => num((ST() || {}).cartonKg) || CTN_KG;
    const pkCtn = p => Object.values(p.styles || {}).reduce((q, n) => q + num(n), 0);
    const pkKg = p => Math.round(pkCtn(p) * (num(p.cartonKg) || ctnKg()) * 100) / 100;
    const bnKey = b => String(b || '').replace(/^BN\s*/i, '').split('.').map(x => /^\d+$/.test(x.trim()) ? String(+x) : x.trim()).join('.');

    /** Cracked kg by day, as MacView counts it: the cracking log, then the daily summary on days the log does not cover. */
    function crackRows() {
        const log = arr('cracking').filter(x => x.end || x.start), have = new Set(log.filter(x => x.end).map(x => String(x.end).slice(0, 10)));
        return log.map(x => ({ date: String(x.end || x.start).slice(0, 10), kg: num(x.crackedKg) }))
            .concat(arr('dailyprod').filter(x => x.date && num(x.cracked) > 0 && !have.has(x.date)).map(x => ({ date: x.date, kg: num(x.cracked) })));
    }
    /** Packed kg by day, as MacView counts it: the packing log, then the daily summary on days the log does not cover. */
    function packRows() {
        const log = arr('packing').filter(p => p.date), have = new Set(log.map(p => p.date));
        return log.map(p => ({ date: p.date, kg: pkKg(p), ctn: pkCtn(p) }))
            .concat(arr('dailyprod').filter(x => x.date && num(x.packed) > 0 && !have.has(x.date)).map(x => ({ date: x.date, kg: num(x.packed), ctn: Math.round(num(x.packed) / CTN_KG * 10) / 10 })));
    }

    /** Monthly target for a metric, pro-rated by calendar days over [a, b]. */
    function tgtFor(metric, a, b) {
        const t = {}; arr('targets').filter(x => x.metric === metric).forEach(x => { t[x.month] = num(x.value); });
        let tot = 0;
        for (let m = a.slice(0, 7); m <= b.slice(0, 7); m = addMonths(m + '-01', 1).slice(0, 7)) {
            if (!t[m]) continue;
            const ms = m + '-01', me = mEnd(ms), lo = a > ms ? a : ms, hi = b < me ? b : me;
            tot += t[m] * (dDiff(lo, hi) + 1) / (dDiff(ms, me) + 1);
        }
        return tot;
    }
    const tgtMonth = (metric, m) => { const x = arr('targets').find(t => t.metric === metric && t.month === m); return x ? num(x.value) : null; };

    /* ---- MacView's working-day calendar: SA public holidays, then shutdowns / extra working days ---- */
    const easter = y => { const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451), mo = Math.floor((h + l - 7 * m + 114) / 31), da = (h + l - 7 * m + 114) % 31 + 1; return y + '-' + String(mo).padStart(2, '0') + '-' + String(da).padStart(2, '0'); };
    const HOL_CACHE = {};
    function saHolidays(y) {
        if (HOL_CACHE[y]) return HOL_CACHE[y];
        const e = easter(y), out = {};
        out[addDays(e, -2)] = 1; out[addDays(e, 1)] = 1;
        ['01-01', '03-21', '04-27', '05-01', '06-16', '08-09', '09-24', '12-16', '12-25', '12-26'].forEach(md => { const d = y + '-' + md; out[d] = 1; if (new Date(d + 'T00:00:00Z').getUTCDay() === 0) { let m = addDays(d, 1); while (out[m]) m = addDays(m, 1); out[m] = 1; } });
        return (HOL_CACHE[y] = out);
    }
    const CAL_W = { shutdown: 'off', holiday: 'off', working: 'on', half: 'half', event: 'none' };
    const calW = k => { const c = ((ST() || {}).calCats || []).find(x => x && x.k === k); return c ? c.w : (CAL_W[k] || 'none'); };
    function calOccs(e, from, to) {
        const len = e.endDate && e.endDate > e.date ? dDiff(e.date, e.endDate) : 0, rep = e.repeat || 'none', out = [], lim = e.until && e.until < to ? e.until : to;
        const add = s => { const en = addDays(s, len); if (s >= e.date && s <= lim && en >= from && s <= to && !(e.skip || []).includes(s)) out.push(s); };
        if (rep === 'none') add(e.date);
        else if (rep === 'weekly' || rep === 'fortnight') { const sp = rep === 'weekly' ? 7 : 14; let k = Math.max(0, Math.floor((dDiff(e.date, from) - len) / sp)); for (let n = 0; n < 400; n++, k++) { const s = addDays(e.date, k * sp); if (s > lim) break; add(s); } }
        else if (rep === 'monthly' || rep === 'yearly') { const sp = rep === 'yearly' ? 12 : 1; for (let k = 0; k < 600; k++) { const s = addMonths(e.date, k * sp); if (s > lim) break; add(s); } }
        else if (rep === 'lastfri') { for (let m = from.slice(0, 7) + '-01'; m <= to; m = addMonths(m, 1)) { let d = addDays(addMonths(m, 1), -1); while (new Date(d + 'T00:00:00Z').getUTCDay() !== 5) d = addDays(d, -1); add(d); } }
        return out;
    }
    function dayWork(d, line) {
        const ws = arr('calendar').filter(e => e.date && (!e.scope || e.scope === 'all' || e.scope === line) && calOccs(e, d, d).length).map(e => calW(e.kind));
        const w = new Date(d + 'T00:00:00Z').getUTCDay(); let v = w > 0 && w < 6 ? 1 : 0;
        if (saHolidays(+d.slice(0, 4))[d]) v = 0; if (ws.includes('off')) v = 0; if (ws.includes('on')) v = 1; if (ws.includes('half')) v = 0.5;
        return v;
    }
    const oilDayWork = d => { const w = new Date(d + 'T00:00:00Z').getUTCDay(), n = num(((ST() || {}).oilUse || {}).days) || 4; return w >= 1 && w <= n ? dayWork(d, 'oil') : 0; };
    const OIL_MW = {};
    const oilMonthWork = ms => { if (!(ms in OIL_MW)) { let n = 0; for (let y = ms, me = mEnd(ms); y <= me; y = addDays(y, 1)) n += oilDayWork(y); OIL_MW[ms] = n; } return OIL_MW[ms]; };
    /** MacView's oil target over [a, b]: each month's budget spread over its oil working days. */
    function oilBud(k, a, b) {
        const mo = Object.assign({ crude: 60000, food: 10000 }, (ST() || {}).oilMonth || {}), m = num(mo[k]);
        if (!m) return 0;
        let t = 0;
        for (let x = a; x <= b; x = addDays(x, 1)) { if (!oilDayWork(x)) continue; const n = oilMonthWork(x.slice(0, 8) + '01'); t += n ? m / n : 0; }
        return Math.round(t * 100) / 100;
    }
    /** Oil pressed target: MacView's budget when its settings are loaded, otherwise Macavation's monthly targets. */
    const oilTarget = (a, b) => ST() ? oilBud('crude', a, b) + oilBud('food', a, b) : tgtFor('oil_produced_kg', a, b);
    /** Monthly targets for the year-on-year lines, as MacView sets them (its budgets), or Macavation's when they are not loaded. */
    function monthTargets(m) {
        const s = ST();
        if (!s) return { tB: tgtMonth('nis_procured_kg', m), tC: tgtMonth('kernel_nis_cracking_kg', m), tP: tgtMonth('kernel_sk_packing_kg', m), oilT: tgtMonth('oil_produced_kg', m) || 0 };
        const wk = num((s.wkBudget || {}).nisCrack) || (num(s.crackTarget) || 5000) * 5;
        return { tB: num(s.nisBuyMonth) || null, tC: wk * 4 || null, tP: num(s.packMonth) || null, oilT: oilTarget(m + '-01', mEnd(m + '-01')) };
    }

    /**
     * Kernel in stock, as MacView works it out: each counted batch line, less kernel sales since the count
     * (oldest best-before first), at a flat carton weight. Packing after the count only adds stock once the
     * batch's lab results are cleared; MacView holds every batch packed from 24 Nov 2026 on lab hold and has
     * no cleared results, so that packing is not stock yet.
     */
    const LAB_HOLD_FROM = '2026-11-24';
    function ksLines() {
        const ck = ctnKg(), cnt = arr('kstock').filter(x => x.code);
        if (!cnt.length) return [];
        const gAt = cnt.reduce((a, x) => x.asAt > a ? x.asAt : a, '');
        const lines = cnt.map(x => ({ code: x.code, batch: x.batch, asAt: x.asAt, bestBefore: x.bestBefore, open: num(x.cartons), plus: 0, minus: 0 }));
        arr('packing').forEach(p => Object.entries(p.styles || {}).forEach(([s, n]) => {
            const c = PK2CODE[s]; if (!c || !num(n)) return;
            let l = lines.find(x => x.code === c && bnKey(x.batch) === bnKey(p.batch));
            const at = l ? (l.asAt || gAt) : gAt;
            if (!at || p.date <= at || p.date >= LAB_HOLD_FROM) return;
            if (!l) { l = { code: c, batch: p.batch, asAt: null, bestBefore: addMonths(p.date, 24), open: 0, plus: 0, minus: 0 }; lines.push(l); }
            l.plus += num(n);
        }));
        SALES('Kernel').filter(x => gAt && x.date > gAt).sort((a, b) => a.date.localeCompare(b.date)).forEach(x => {
            let need = num(x.cartons) || Math.round(num(x.kg) / ck);
            const pool = lines.filter(l => l.code === x.code && (!l.asAt || x.date > l.asAt)).sort((a, b) => (a.bestBefore || '').localeCompare(b.bestBefore || ''));
            for (const l of pool) { if (need <= 0) break; const av = l.open + l.plus - l.minus; if (av <= 0) continue; const t = Math.min(av, need); l.minus += t; need -= t; }
        });
        return lines.map(l => { const c = l.open + l.plus - l.minus; return { code: l.code, cartons: c, kg: c * ck }; });
    }

    /* ---------------------------------------------------------------- period */
    function periodRange() {
        const t = today();
        if (st.preset === 'today') return [t, t];
        if (st.preset === '7d') return [addDays(t, -6), t];
        if (st.preset === '30d') return [addDays(t, -29), t];
        if (st.preset === 'mtd') return [t.slice(0, 8) + '01', t];
        if (st.preset === 'week') { const w = st.week || isoWeekOf(t); return weekRange(w.y, w.w); }
        if (st.preset === 'quarter') { const q = st.quarter || fqOf(t); return quarterRange(q.ye, q.q); }
        if (st.preset === 'fy') return fyRange(st.fy || fyOf(t));
        return [st.from || addDays(t, -6), st.to || t];
    }
    function periodLabel(from, to) {
        const fy = fyOf(from), f = fyRange(fy);
        if (from === f[0] && to === f[1]) return 'YE' + fy + ' · full financial year';
        if (from === f[0] && to === today()) return 'YE' + fy + ' · year to date';
        const q = fqOf(from), qr = quarterRange(q.ye, q.q);
        if (from === qr[0] && to === qr[1]) return 'YE' + q.ye + ' Q' + q.q;
        const w = isoWeekOf(from), wr = weekRange(w.y, w.w);
        if (from === wr[0] && to === wr[1]) return 'Week ' + w.w + ' · YE' + fyOf(from);
        return from === to ? fdate(from) : fdate(from) + ' – ' + fdate(to);
    }
    const shiftM = (s, n) => { const ms = addMonths(s.slice(0, 8) + '01', n), me = mEnd(ms); return s === mEnd(s) ? me : (ms.slice(0, 8) + s.slice(8) > me ? me : ms.slice(0, 8) + s.slice(8)); };
    function prevOf(a, b, mode) {
        const t = today(), e = b > t && a <= t ? t : b, mm = { mtd: 1, quarter: 3, fy: 12 }[mode], sd = { today: 1, week: 7, '7d': 7, '30d': 30 }[mode] || dDiff(a, b) + 1;
        return mm ? [shiftM(a, -mm), shiftM(e, -mm), e] : [addDays(a, -sd), addDays(e, -sd), e];
    }
    const prevWord = (mode, part) => ({ today: 'yesterday', '7d': 'previous 7 days', '30d': 'previous 30 days', mtd: 'same days last month', week: part ? 'same days last week' : 'last week', quarter: part ? 'same point last quarter' : 'last quarter', fy: part ? 'same point last year' : 'last financial year' }[mode] || 'previous period');
    const appPrev = () => { const r = periodRange(), P = prevOf(r[0], r[1], st.preset); return { a: P[0], b: P[1], word: prevWord(st.preset, P[2] < r[1]) }; };
    function trendH(cur, prev, o) {
        if (!has(prev) || !isFinite(prev) || !has(cur) || !isFinite(cur) || (!cur && !prev)) return '';
        const pv = o.f ? o.f(prev) : fmt(prev, 2); let d, txt;
        if (o.pts) { d = cur - prev; txt = fmt(Math.abs(d), 1) + ' pts'; } else { if (!prev) return '<div class="trd-r"><span class="trd up">▲ new</span><span>vs nil ' + esc(o.word) + '</span></div>'; d = (cur - prev) / Math.abs(prev) * 100; txt = fmt(Math.abs(d), 1) + '%'; }
        const c = Math.abs(d) < 0.05 ? 'flat' : d > 0 ? 'up' : 'down';
        return '<div class="trd-r" title="' + esc(o.word + ': ' + pv) + '"><span class="trd ' + c + '">' + (c === 'up' ? '▲' : c === 'down' ? '▼' : '▬') + ' ' + txt + '</span><span>vs ' + esc(o.word) + ' (' + esc(pv) + ')</span></div>';
    }
    const trK = (cur, prev, P) => trendH(cur, prev, { word: P.word, f: fkg });
    const trP = (cur, prev, P) => trendH(cur, prev, { word: P.word, pts: true, f: v => fmt(v, 1) + '%' });
    function fyChoices() { const cur = fyOf(today()), out = []; for (let y = cur + 1; y >= cur - 2; y--) out.push(y); return out; }
    function periodPicker() {
        const t = today();
        const nav = '<button type="button" class="btn btn-sm btn-outline-secondary" data-mv-pnav="-1" title="Previous">‹</button><button type="button" class="btn btn-sm btn-outline-secondary" data-mv-pnav="1" title="Next">›</button>';
        if (st.preset === 'week') {
            const cur = st.week || isoWeekOf(t), opts = [], s0 = isoWeekOf(fyRange(fyOf(t) - 1)[0]); let mon = weekRange(s0.y, s0.w)[0]; const end = fyRange(fyOf(t))[1];
            while (mon <= end) { const w = isoWeekOf(mon); opts.push('<option value="' + w.y + '-' + w.w + '"' + (w.y === cur.y && w.w === cur.w ? ' selected' : '') + '>Week ' + w.w + ' · ' + fday(mon) + ' – ' + fday(addDays(mon, 6)) + ' ' + addDays(mon, 6).slice(0, 4) + (mon <= t && t <= addDays(mon, 6) ? ' · now' : '') + '</option>'); mon = addDays(mon, 7); }
            return nav + '<select class="form-select form-select-sm mv-psel" data-mv-pick="week">' + opts.reverse().join('') + '</select>';
        }
        if (st.preset === 'quarter') {
            const cur = st.quarter || fqOf(t);
            return nav + '<select class="form-select form-select-sm mv-psel" data-mv-pick="quarter">' + fyChoices().map(ye => [4, 3, 2, 1].map(q => '<option value="' + ye + '-' + q + '"' + (ye === cur.ye && q === cur.q ? ' selected' : '') + '>' + qLabel(ye, q) + '</option>').join('')).join('') + '</select>';
        }
        if (st.preset === 'fy') { const cur = st.fy || fyOf(t); return nav + '<select class="form-select form-select-sm mv-psel" data-mv-pick="fy">' + fyChoices().map(ye => '<option value="' + ye + '"' + (ye === cur ? ' selected' : '') + '>YE' + ye + ' · Apr ' + (ye - 1) + ' – Mar ' + ye + '</option>').join('') + '</select>'; }
        if (st.preset === 'custom') { const r = periodRange(); return '<input type="date" class="form-control form-control-sm" data-mv-pick="from" value="' + r[0] + '"><span class="text-muted">to</span><input type="date" class="form-control form-control-sm" data-mv-pick="to" value="' + r[1] + '">'; }
        return '';
    }
    function shiftPeriod(n) {
        const from = periodRange()[0];
        if (st.preset === 'week') { const w0 = isoWeekOf(from), a = weekRange(w0.y, w0.w)[0]; st.week = isoWeekOf(addDays(a, 7 * n)); }
        if (st.preset === 'quarter') { const c = st.quarter || fqOf(today()); let q = c.q + n, ye = c.ye; if (q > 4) { q = 1; ye++; } if (q < 1) { q = 4; ye--; } st.quarter = { ye, q }; }
        if (st.preset === 'fy') st.fy = (st.fy || fyOf(today())) + n;
    }
    function periodBar() {
        const r = periodRange();
        const seg = PRESETS.map(p => '<button type="button" class="' + (st.preset === p[0] ? 'on' : '') + '" data-mv-period="' + p[0] + '">' + p[1] + '</button>').join('');
        return '<div class="mv-pbar"><div><span class="mv-pchip">' + esc(periodLabel(r[0], r[1])) + '</span> <span class="text-muted small">' + fdate(r[0]) + (r[0] !== r[1] ? ' – ' + fdate(r[1]) : '') + '</span></div>' +
            '<div class="mv-pfilters"><div class="mv-seg">' + seg + '</div><div class="mv-pfilters">' + periodPicker() + '</div></div></div>';
    }

    /* ---------------------------------------------------------------- period figures */
    function stats(from, to) {
        const inR = x => x && x >= from && x <= to;
        const rec = arr('receipts').filter(r => inR(r.date));
        const dp = crackRows().filter(r => inR(r.date)), pk = packRows().filter(r => inR(r.date));
        const nisKg = sum(dp, 'kg'), packedKg = sum(pk, 'kg');
        const ks = ksLines().filter(x => x.cartons > 0);
        return {
            from, to, rec, dp,
            intakeKg: sum(rec, 'net'),
            avgSKR: wavg(rec, 'skr'), avgUSK: wavg(rec, 'uskr'), avgMoist: wavg(rec, 'moisture'),
            sampled: rec.filter(r => has(r.skr) && num(r.skr) > 0).length,
            nisKg, packedKg, recovery: nisKg ? packedKg / nisKg * 100 : null,
            crackDays: new Set(dp.filter(r => r.kg > 0).map(r => r.date)).size,
            packedUnits: Math.round(sum(pk, 'ctn')),
            stockKg: sum(ks, 'kg'), stockUnits: sum(ks, 'cartons')
        };
    }

    /* ---------------------------------------------------------------- charts */
    function lnChart(o) {
        const mob = window.innerWidth < 760, W = mob ? 440 : o.wide ? 1000 : 640, H = mob ? 270 : o.wide ? 300 : 250, L = 46, R = 22, T = 22, B = 26, P = mob ? 18 : 28, n = o.labels.length, SC = (mob ? 350 : o.wide ? 1100 : 520) / W, FS = 11 / SC;
        const all = o.series.reduce((a, q) => a.concat(q.v), []).filter(v => v != null && isFinite(v));
        const mx0 = Math.max.apply(null, [0.0001].concat(all)), step = niceStep(mx0 * 1.18 / 4), mx = step * 4;
        const X = i => L + P + (W - L - R - 2 * P) * (n === 1 ? 0.5 : i / (n - 1)), Y = v => T + (H - T - B) * (1 - v / mx), sw = (W - L - R - 2 * P) / Math.max(1, n - 1);
        let g = '';
        for (let k = 0; k <= 4; k++) { const v = step * k; g += '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + Y(v) + '" y2="' + Y(v) + '" class="ln-g"/><text x="' + (L - 8) + '" y="' + (Y(v) + 4) + '" text-anchor="end" class="ln-ax">' + (o.axf ? o.axf(v) : (v >= 1e6 ? fmt(v / 1e6, 1) + 'M' : v >= 1000 ? fmt(v / 1000, 0) + 'k' : fmt(v, step < 1 ? 1 : 0))) + '</text>'; }
        g += o.labels.map((l, i) => '<text x="' + X(i) + '" y="' + (H - 8) + '" text-anchor="middle" class="ln-ax">' + esc(l) + '</text>').join('');
        const ok = (q, v) => v != null && isFinite(v) && !(q.skip0 && !v), labs = [];
        const body = o.series.map(q => {
            let d = '', pen = false;
            q.v.forEach((v, i) => { if (!ok(q, v)) { pen = false; return; } d += (pen ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(v).toFixed(1) + ' '; pen = true; });
            if (!q.tgt) q.v.forEach((v, i) => { if (ok(q, v)) labs.push({ i, q, v, y: Y(v) + (q.dn ? 16 : -8) }); });
            const pts = q.tgt ? '' : q.v.map((v, i) => !ok(q, v) ? '' : '<circle cx="' + X(i).toFixed(1) + '" cy="' + Y(v).toFixed(1) + '" r="' + (2.9 / SC).toFixed(1) + '" style="fill:' + q.c + '"/>').join('');
            return (d ? '<path d="' + d + '" fill="none" style="stroke:' + q.c + '" stroke-width="' + ((q.tgt ? 1.3 : 2) / SC).toFixed(1) + '"' + (q.tgt ? ' stroke-dasharray="6 5"' : '') + ' stroke-linejoin="round" stroke-linecap="round"/>' : '') + pts;
        }).join('');
        const GAP = 13, yMin = 11, yMax = H - B - 3, byI = {};
        labs.forEach(l => { (byI[l.i] = byI[l.i] || []).push(l); });
        Object.values(byI).forEach(gr => {
            gr.sort((p1, p2) => p1.y - p2.y); gr.forEach(l => { l.y = Math.min(yMax, Math.max(yMin, l.y)); });
            for (let k = 1; k < gr.length; k++) if (gr[k].y - gr[k - 1].y < GAP) gr[k].y = gr[k - 1].y + GAP;
            for (let k = gr.length - 1; k >= 0; k--) { const lim = k === gr.length - 1 ? yMax + GAP : gr[k + 1].y - GAP; if (gr[k].y > lim) gr[k].y = lim; }
        });
        const lbl = labs.map(l => '<text x="' + X(l.i).toFixed(1) + '" y="' + l.y.toFixed(1) + '" text-anchor="middle" class="ln-lb" style="fill:' + l.q.c + '">' + esc(o.f(l.v)) + '</text>').join('');
        const hov = o.labels.map((l, i) => '<rect x="' + (X(i) - sw / 2).toFixed(1) + '" y="' + (T - 10) + '" width="' + sw.toFixed(1) + '" height="' + (H - T) + '" fill="transparent" data-ctip="' + esc(o.tip(i)) + '"/>').join('');
        const legend = '<div class="mv-lg">' + o.series.map(q => '<span><i style="background:' + q.c + '"' + (q.tgt ? ' class="tg"' : '') + '></i>' + esc(q.n) + '</span>').join('') + '</div>';
        return legend + '<svg viewBox="0 0 ' + W + ' ' + H + '" class="ln-svg" role="img" style="--fs:' + FS.toFixed(1) + 'px">' + g + body + lbl + hov + '</svg>';
    }
    function donut(items, f, emptyMsg) {
        items = items.filter(x => x.v > 0).sort((a, b) => b.v - a.v);
        if (!items.length) return '<div class="text-muted small mv-empty">' + esc(emptyMsg || 'Nothing recorded for this period.') + '</div>';
        if (items.length > 7) { const rest = items.slice(6); items = items.slice(0, 6).concat([{ n: 'Other', v: rest.reduce((q, x) => q + x.v, 0) }]); }
        const tot = items.reduce((q, x) => q + x.v, 0), CC = 2 * Math.PI * 70; let off = 0;
        const arcs = items.map((x, i) => { const len = x.v / tot * CC, el = '<circle cx="100" cy="100" r="70" fill="none" style="stroke:' + PAL[i] + '" stroke-width="30" stroke-dasharray="' + len.toFixed(2) + ' ' + (CC - len).toFixed(2) + '" stroke-dashoffset="' + (-off).toFixed(2) + '" transform="rotate(-90 100 100)" data-ctip="' + esc(x.n + ': ' + f(x.v) + ' · ' + fmt(x.v / tot * 100, 0) + '%') + '"/>'; off += len; return el; }).join('');
        return '<div class="donut"><svg viewBox="0 0 200 200" class="donut-svg"><circle cx="100" cy="100" r="70" fill="none" class="dn-bg" stroke-width="30"/>' + arcs + '<text x="100" y="97" text-anchor="middle" class="dn-t">' + esc(f(tot)) + '</text><text x="100" y="115" text-anchor="middle" class="dn-s">total</text></svg>' +
            '<div class="dn-lg">' + items.map((x, i) => '<div title="' + esc(x.n) + '"><i style="background:' + PAL[i] + '"></i><span>' + esc(x.n) + '</span><b>' + esc(f(x.v)) + '</b><em>' + fmt(x.v / tot * 100, 0) + '%</em></div>').join('') + '</div></div>';
    }
    function hbars(items, f, empty) {
        items = items.filter(x => x.v != null && isFinite(x.v));
        if (!items.length) return '<div class="text-muted small mv-empty">' + esc(empty || 'Nothing recorded for this period.') + '</div>';
        const mx = Math.max.apply(null, [0.0001].concat(items.map(x => x.v)));
        return '<div class="sup-bars dash-hb">' + items.map(x => '<div class="sup-r" title="' + esc(x.n + ': ' + f(x.v)) + '"><span>' + esc(x.n) + '</span><div><i style="width:' + Math.max(1.5, x.v / mx * 100) + '%;background:' + (x.c || BLUE) + '"></i></div><b>' + esc(f(x.v)) + '</b></div>').join('') + '</div>';
    }
    function barChart(o) {
        const mx = Math.max.apply(null, [1].concat(o.items.map(x => x.v)));
        return '<div class="mv-bars">' + o.items.map(x => '<div class="mv-bar" data-ctip="' + esc(x.tip) + '"><div class="mv-col">' + (x.v ? '<i style="height:' + (x.v / mx * 88) + '%;background:' + o.c + '"><b>' + esc(o.f(x.v)) + '</b></i>' : '') + '</div><span>' + esc(x.l) + '</span></div>').join('') + '</div>';
    }
    const dcard = (t, n, b) => '<div class="card mv-card chartcard"><h3>' + t + '</h3>' + (n ? '<div class="note">' + n + '</div>' : '') + b + '</div>';

    /* ---- month by month, this year against last year (MacView "home cards") ---- */
    function homeMonths() {
        const r = periodRange(), t = today(), b = (st.preset === 'fy' || st.preset === 'quarter') ? r[1] : (r[1] > t ? t : r[1]);
        const nx = m => addMonths(m + '-01', 1).slice(0, 7), rng = (x, y) => { const o = []; for (let m = x; m <= y && o.length < 40; m = nx(m)) o.push(m); return o; };
        let ms = rng(r[0].slice(0, 7), b.slice(0, 7));
        if (ms.length < 3) { const q = fqOf(b), qr = quarterRange(q.ye, q.q); ms = rng(qr[0].slice(0, 7), qr[1].slice(0, 7)); }
        return ms;
    }
    function homeData(ms) {
        const hist = {}; arr('fyhist').forEach(h => { hist[h.month] = Object.assign({}, h); });
        arr('fyhist_rec').forEach(h => { if (h.month) hist[h.month] = Object.assign(hist[h.month] || { month: h.month }, { recNis: h.recNis, recSkr: h.recSkr }); });
        const rc = arr('receipts').filter(r => r.date), rcN = by2(rc, r => r.date, r => num(r.net));
        const rs = rc.filter(r => num(r.skr) > 0 && num(r.net) > 0), rcS = by2(rs, r => r.date, r => num(r.net) * num(r.skr) / 100), rcW = by2(rs, r => r.date, r => num(r.net));
        const ck = by2(crackRows(), r => r.date, r => r.kg), pk = by2(packRows(), r => r.date, r => r.kg);
        const oil = by2(OILP(), r => r.date, r => (num(r.crudeL) + num(r.foodL)) * OIL_DENS), pr = by2(procRows(), r => r.date, procTot);
        const prev = m => (+m.slice(0, 4) - 1) + m.slice(4), cm = today().slice(0, 7);
        return ms.map(m => {
            // as MacView: a month in last year's history counts a missing figure as 0
            const h = hist[prev(m)], hv = k => h ? num(h[k]) : null, lc = hv('cracked'), T = monthTargets(m);
            return {
                m, p: prev(m), cur: m >= cm,
                bought: [hv('nis'), rcN[m] || 0], cracked: [lc, ck[m] || 0], packed: [hv('sk'), pk[m] || 0],
                ratio: [lc ? hv('sk') / lc * 100 : null, ck[m] ? (pk[m] || 0) / ck[m] * 100 : null],
                comp: { ratio: [h ? [hv('sk'), lc] : null, [pk[m] || 0, ck[m] || 0]], skr: [h && hv('recNis') ? [hv('recSkr'), hv('recNis')] : null, [rcS[m] || 0, rcW[m] || 0]] },
                skr: [h && hv('recNis') ? hv('recSkr') / hv('recNis') * 100 : null, rcW[m] ? rcS[m] / rcW[m] * 100 : null],
                tB: T.tB, tC: T.tC, tP: T.tP,
                oil: oil[m] || 0, oilL: oil[prev(m)] || null, oilT: T.oilT, proc: pr[m] || 0
            };
        });
    }
    function homeCards() {
        const ms = homeMonths(), rows = homeData(ms), done = rows.filter(r => !r.cur), base = done.length ? done : rows, labels = ms.map(MN);
        const pc = (a, b) => a ? (b - a) / a * 100 : null;
        const head = (a, b, f) => { const ch = a && b != null ? pc(a, b) : null; return '<div class="yoy-nums"><div><small>This year</small><b style="color:' + TY + '">' + (b != null ? esc(f(b)) : '–') + '</b></div>' + (a != null ? '<div><small>Last year, same months</small><b>' + esc(f(a)) + '</b></div>' : '') + '</div>' + (ch == null ? '' : '<span class="yoy-ch ' + (ch >= 0 ? 'up' : 'down') + '">' + (ch >= 0 ? '▲' : '▼') + ' ' + fmt(Math.abs(ch), 0) + '% ' + (ch >= 0 ? 'higher' : 'lower') + ' than last year</span>'); };
        const tt = (m, bits) => MF(m) + ': ' + bits.filter(Boolean).join(' · ');
        const CU = st.mode === 'cum', curM = today().slice(0, 7), futI = i => rows[i].m > curM, cum = a => { let t = 0; return a.map(v => v == null ? null : (t += v)); };
        const runR = (cp, j) => { let n = 0, d = 0; return rows.map((r, i) => { const c = r.comp[cp][j]; if (!c || (j === 1 && futI(i))) return null; n += c[0]; d += c[1]; return d ? n / d * 100 : null; }); };
        const card = (title, what, h, chart, note) => '<div class="card mv-card chartcard"><h3>' + title + '</h3>' + (what ? '<p class="yoy-what">' + what + '</p>' : '') + (note ? '<div class="note">' + note + '</div>' : '') + h + '<div class="lnbox">' + chart + '</div></div>';
        const cmp = (title, what, key, f, ratioKind, tk) => {
            const val = (r, j) => r[key][j] == null ? null : r[key][j];
            const s0 = base.filter(r => val(r, 0) != null && val(r, 1) != null && r[key][1] > 0);
            let a = ratioKind ? null : s0.reduce((q, r) => q + r[key][0], 0), b = ratioKind ? null : s0.reduce((q, r) => q + r[key][1], 0);
            if (ratioKind) { const avg = j => { const v = s0.map(r => r[key][j]).filter(v => v != null); return v.length ? v.reduce((q, y) => q + y, 0) / v.length : null; }; a = avg(0); b = avg(1); }
            let P0 = rows.map(r => val(r, 0)), P1 = rows.map((r, k) => futI(k) || (r.cur && !r[key][1]) ? null : val(r, 1));
            if (CU) { if (ratioKind) { P0 = runR(key, 0); P1 = runR(key, 1); } else { P0 = cum(P0); P1 = cum(P1); } }
            const PT = tk ? (CU ? cum(rows.map(r => r[tk] || 0)) : rows.map(r => r[tk] || null)) : null;
            const series = (PT && PT.some(v => v) ? [{ n: 'Target', c: TG, v: PT, tgt: true }] : []).concat([{ n: 'Last year', c: LY, v: P0, dn: true, skip0: true }, { n: 'This year', c: TY, v: P1, skip0: true }]);
            const ch = lnChart({ labels, f, series, tip: i => { const r = rows[i], x0 = P0[i], x1 = P1[i]; return tt(r.m, [PT && PT[i] ? 'Target = ' + f(PT[i]) : '', (CU ? 'Running total to date. ' : '') + 'Last year = ' + (x0 ? f(x0) : 'not available'), 'This year = ' + (x1 ? f(x1) + (r.cur && !CU ? ' (month so far)' : '') : 'not yet')]); } });
            return card(title, what, head(a, b, f), ch);
        };
        const f1 = v => fmt(v / 1000, 1) + ' t', fk = v => fmt(v, 1) + ' kg';
        const only = (title, series, f, what) => card(title, '', '', lnChart({ labels, f, series, tip: i => tt(rows[i].m, series.map(q => q.n + ' = ' + (q.raw[i] != null && q.raw[i] !== 0 ? f(q.raw[i]) : 'none'))) }), what);
        const mk = (n, c, raw0, o) => { o = o || {}; const b0 = raw0.map((x, i) => futI(i) ? null : x), raw = CU && o.cum !== false ? cum(b0) : b0; return Object.assign({ n, c, raw, v: raw.map((x, i) => (!CU && rows[i].cur && !x) ? null : x), skip0: true }, o); };
        const kc = [
            cmp('Nuts we bought', 'Nuts in shell delivered to us each month.', 'bought', f1, false, 'tB'),
            cmp('Nuts we cracked', 'Nuts that went through the crackers each month.', 'cracked', f1, false, 'tC'),
            cmp('Good kernel we packed', 'Good kernel packed into cartons each month.', 'packed', f1, false, 'tP'),
            cmp('Good kernel from every 100 kg of nuts cracked', 'How well the cracking is doing: the higher the better.', 'ratio', fk, true),
            cmp('Good kernel in the nuts we receive (per 100 kg)', 'Sample SKR of the deliveries, weighted by kg: the higher the better.', 'skr', fk, true)
        ];
        const ks = by2(SALES('Kernel').filter(x => x.code !== 'ZRNMNIS'), x => x.date, x => num(x.kg)), kS = rows.map(r => ks[r.m] || 0);
        kc.push(only('Nuts bought and nuts cracked (this year)', [mk('Nuts bought', BLUE, rows.map(r => r.bought[1]), { dn: true }), mk('Nuts cracked', TY, rows.map(r => r.cracked[1]))], f1, 'When the blue line is above the green one we are buying more nuts than we crack, so the stock pile grows.'));
        kc.push(only('Good kernel packed and sold (this year)', [mk('Packed', TY, rows.map(r => r.packed[1])), mk('Sold', OILC, kS, { dn: true })], f1, 'Kernel packed each month compared with kernel invoiced to customers.'));
        // "% of target" only over months that have a target, so months before targets were set do not inflate it
        const oilDone = base.filter(r => r.oil || r.oilT), oP = oilDone.reduce((q, r) => q + r.oil, 0), oT = oilDone.reduce((q, r) => q + r.oilT, 0);
        const oPt = oilDone.filter(r => r.oilT).reduce((q, r) => q + r.oil, 0), op = oT ? oPt / oT * 100 : null;
        const OL = CU ? cum(rows.map(r => r.oilL)) : rows.map(r => r.oilL), O1 = rows.map((r, k) => futI(k) ? null : r.oil), O2 = CU ? cum(O1) : O1.map((x, k) => rows[k].cur && !x ? null : x), T2 = CU ? cum(rows.map(r => r.oilT)) : rows.map(r => r.oilT || null);
        const oilSeries = (T2.some(v => v) ? [{ n: 'Target', c: TG, v: T2, tgt: true }] : []).concat([{ n: 'Last year', c: LY, v: OL, dn: true, skip0: true }, { n: 'Oil pressed', c: OILC, v: O2, skip0: true }]);
        const oilCh = lnChart({ labels, f: f1, series: oilSeries, tip: i => tt(rows[i].m, [(CU ? 'Running total to date. ' : '') + 'Last year = ' + (OL[i] ? f1(OL[i]) : 'not available'), 'Crude + food grade oil = ' + (O2[i] ? f1(O2[i]) : 'not yet'), T2[i] ? 'Target = ' + f1(T2[i]) : ''] ) });
        const oLY = oilDone.reduce((q, r) => q + (r.oilL || 0), 0);
        const oilHead = '<div class="yoy-nums"><div><small>Pressed</small><b style="color:' + OILC + '">' + f1(oP) + '</b></div>' + (oT ? '<div><small>Target for same months</small><b>' + f1(oT) + '</b></div>' : '') + (oLY ? '<div><small>Last year, same months</small><b>' + f1(oLY) + '</b></div>' : '') + '</div>' + (op == null ? '' : '<span class="yoy-ch ' + (op >= 100 ? 'up' : 'down') + '">' + (op >= 100 ? '▲' : '▼') + ' ' + fmt(op, 0) + '% of target</span>');
        const pAll = rows.reduce((q, r) => q + r.proc, 0), R1 = rows.map((r, k) => futI(k) ? null : r.proc), R2 = CU ? cum(R1) : R1;
        const prCh = lnChart({ labels, f: f1, series: [{ n: 'Procured', c: BLUE, v: R2, skip0: true }], tip: i => tt(rows[i].m, [(CU ? 'Running total to date. ' : '') + 'Oil raws procured = ' + (R2[i] ? f1(R2[i]) : 'none recorded')]) });
        const prHead = '<div class="yoy-nums"><div><small>Procured in these months</small><b style="color:' + BLUE + '">' + f1(pAll) + '</b></div></div>';
        const oc = [
            card('Oil we pressed (crude + food grade)', '', oilHead, oilCh, 'Oil pressed each month. The dashed line is the monthly target and the grey line is the same month last year.'),
            card('Oil raws we procured', '', prHead, prCh, 'Cracker dust, kernel dust and kernel bought for the oil plant each month.')
        ];
        const mcr = by2(OILP(), x => x.date, x => num(x.crudeL) * OIL_DENS), mfd = by2(OILP(), x => x.date, x => num(x.foodL) * OIL_DENS), mIn = by2(OILP(), x => x.date, prIn), mCl = by2(OILP(), x => x.date, x => num(x.crudeL));
        const osales = by2(SALES('Oil').filter(x => ['ZRCOM1', 'ZRFOM1'].indexOf(x.code) >= 0), x => x.date, x => num(x.kg)), pt = {};
        PROC_T.forEach(t => { pt[t[0]] = by2(procRows(), x => x.date, x => x[t[0]]); });
        let yc = 0, yi = 0; const yld = rows.map((r, i) => { if (futI(i)) return null; if (CU) { yc += mCl[r.m] || 0; yi += mIn[r.m] || 0; return yi ? prYield(yc, yi) : null; } return mIn[r.m] ? prYield(mCl[r.m], mIn[r.m]) : null; });
        let ly = 0, li = 0; const yldL = rows.map(r => { if (CU) { ly += mCl[r.p] || 0; li += mIn[r.p] || 0; return li ? prYield(ly, li) : null; } return mIn[r.p] ? prYield(mCl[r.p], mIn[r.p]) : null; });
        oc.push(only('Crude oil and food grade oil pressed', [mk('Crude oil', OILC, rows.map(r => mcr[r.m] || 0)), mk('Food grade oil', C('2'), rows.map(r => mfd[r.m] || 0), { dn: true })], f1, 'Oil pressed each month, split by type.'));
        oc.push(only('How much oil we get from our raw materials', [mk('Last year', LY, yldL, { cum: false, dn: true }), mk('Oil yield', TY, yld, { cum: false })], v => fmt(v, 1) + '%', 'Kilograms of crude oil for every 100 kg of raw material pressed: the higher the better.'));
        oc.push(only('Oil pressed and oil sold', [mk('Pressed', OILC, rows.map(r => r.oil)), mk('Sold', BLUE, rows.map(r => osales[r.m] || 0), { dn: true })], f1, 'Crude and food grade oil pressed each month compared with oil invoiced to customers.'));
        oc.push(only('Oil raws procured, by type', PROC_T.map((t, k) => mk(t[1], t[2], rows.map(r => pt[t[0]][r.m] || 0), { dn: k % 2 === 1 })), f1, 'Each line is one type of raw material bought for the oil plant.'));
        return { yoy: kc.slice(0, 5), kx: kc.slice(5), oc };
    }

    /* ---------------------------------------------------------------- tabs */
    function renderBody() {
        const tab = TABS.some(t => t[0] === st.tab) ? st.tab : 'overview', pr = periodRange(), from = pr[0], to = pr[1];
        const s = stats(from, to), PP = appPrev(), s0 = stats(PP.a, PP.b), HC = homeCards(), inR = x => x.date && x.date >= from && x.date <= to;
        const tri = (big, small) => '<div class="tri">' + big + '<div class="stk">' + small.join('') + '</div></div>', one = c => '<div class="one">' + c + '</div>';
        const tile = (l, v, sub, tr) => '<div class="crk-tile"><span>' + l + '</span><b>' + v + '</b>' + (tr || '') + '<small>' + sub + '</small></div>';
        const tiles = a => '<div class="card mv-card crkcard"><div class="crk-tiles">' + a.join('') + '</div></div>', g2 = a => '<div class="grid2">' + a.join('') + '</div>';
        const grp = x => x.code === 'ZRNMNIS' ? 'Nut in shell' : x.code === 'ZRCOM1' ? 'Crude oil' : x.code === 'ZRFOM1' ? 'Food grade oil' : x.code === 'OILCAKE' ? 'Oil cake' : (x.code === 'ZRFPM1' || x.code === 'ZRNMCR') ? 'Protein powder' : 'Kernel';
        const allS = SALES('Kernel').concat(SALES('Oil')).filter(inR), kS = allS.filter(x => grp(x) === 'Kernel'), oS = allS.filter(x => ['Crude oil', 'Food grade oil'].indexOf(grp(x)) >= 0);
        const SP = seesPrices(), NOP = 'Prices are hidden for your role.';
        const R = x => !SP ? '–' : 'R ' + fmt(x / 1e6 >= 1 ? x / 1e6 : x / 1e3, 1) + (x / 1e6 >= 1 ? ' m' : ' k'), t1 = v => fmt(v / 1000, 1) + ' t';
        const byK = (a, kf, vf) => { const o = {}; a.forEach(x => { const k = kf(x) || 'Unknown'; o[k] = (o[k] || 0) + vf(x); }); return Object.entries(o).map(e => ({ n: e[0], v: e[1] })); };
        const op = OILP().filter(inR), oilKg = op.reduce((q, x) => q + (num(x.crudeL) + num(x.foodL)) * OIL_DENS, 0), oilT = oilTarget(from, to), oilPct = oilT ? oilKg / oilT * 100 : null;
        const oilInp = op.reduce((q, x) => q + prIn(x), 0), oilYld = oilInp ? prYield(sum(op, 'crudeL'), oilInp) : null, cake = sum(op, 'cake');
        const anc = D && D.oil_fg_anchor;
        const procR = procRows().filter(inR), procKg = procR.reduce((q, r) => q + procTot(r), 0);
        const groups = {}; s.rec.forEach(r => { (groups[r.grower || 'Unknown'] = groups[r.grower || 'Unknown'] || []).push(r); });
        const rcByS = byK(s.rec, r => r.grower, r => num(r.net)), skrByS = Object.entries(groups).map(e => ({ n: e[0], v: wavg(e[1], 'skr') })).filter(x => x.v != null).sort((a, b) => b.v - a.v);
        const minSkr = tgtMonth('min_skr_pct', today().slice(0, 7)) || 30;
        const skrBars = () => hbars(skrByS.map(x => Object.assign({}, x, { c: x.v >= minSkr ? UP : WARN })), v => fmt(v, 1) + '%', 'No sample results in this period.');
        const attention = '<div class="card mv-card pad mv-attn" id="mvAttention"><h3>Needs attention</h3><div class="note">Lab failures and holds, missing results, truck checks, stock not released or near best-before, and low recovery</div><div id="mvAttentionList" class="text-muted small">Loading…</div></div>';
        let body = '';
        if (tab === 'overview') {
            const kg = sum(kS, 'kg'), kv = kS.reduce((q, x) => q + saleVal(x), 0), ov = allS.reduce((q, x) => q + saleVal(x), 0);
            body = tiles([
                tile('Nuts received', t1(s.intakeKg), fmt(s.rec.length) + ' deliveries', trK(s.intakeKg, s0.intakeKg, PP)),
                tile('Nuts cracked', t1(s.nisKg), 'into the crackers', trK(s.nisKg, s0.nisKg, PP)),
                tile('Kernel recovery', s.recovery == null ? '–' : fmt(s.recovery, 1) + '%', 'kernel per 100 kg cracked', trP(s.recovery, s0.recovery, PP)),
                tile('Kernel packed', t1(s.packedKg), fmt(s.packedUnits) + ' cartons', trK(s.packedKg, s0.packedKg, PP)),
                tile('Kernel sold', t1(kg), SP ? R(kv) + ' invoiced' : NOP),
                tile('Oil pressed', t1(oilKg), oilPct == null ? 'crude + food grade' : fmt(oilPct, 0) + '% of the ' + t1(oilT) + ' target'),
                tile('Sales invoiced', R(ov), SP ? 'all products, excl. VAT' : NOP),
                tile('Kernel in stock', t1(s.stockKg), 'finished goods, right now')
            ]) + g2([
                dcard('From nuts to sale', 'Totals for the period, in kg', hbars([{ n: 'Nuts received', v: s.intakeKg, c: C('3') }, { n: 'Nuts cracked', v: s.nisKg, c: C('5') }, { n: 'Kernel packed', v: s.packedKg, c: C('1') }, { n: 'Kernel sold', v: kg, c: WARN }], t1)),
                dcard('Where our sales income comes from', 'Invoiced value for the period', SP ? donut(byK(allS, grp, saleVal), R) : '<div class="text-muted small mv-empty">' + NOP + '</div>'),
                HC.kx[0], HC.oc[0]
            ]) + attention;
        } else if (tab === 'procurement') {
            body = tiles([
                tile('Nuts received', t1(s.intakeKg), fmt(s.rec.length) + ' deliveries', trK(s.intakeKg, s0.intakeKg, PP)),
                tile('Suppliers delivering', fmt(rcByS.length), 'nuts in shell'),
                tile('Average good kernel in nuts', s.avgSKR == null ? '–' : fmt(s.avgSKR, 1) + '%', 'sample SKR, weighted by kg', trP(s.avgSKR, s0.avgSKR, PP)),
                tile('Oil raws procured', t1(procKg), fmt(new Set(procR.map(r => r.supplier)).size) + ' suppliers')
            ]) + '<div id="mvRunwaySlot"></div>' + g2([HC.yoy[0], HC.oc[1]])
              + tri(dcard('Good kernel content by supplier', 'Average sample SKR: the higher the better', skrBars()), [
                  dcard('Nuts received by supplier', 'Share of the kg received in the period', donut(rcByS, t1)),
                  dcard('Oil raws procured by supplier', 'Cracker dust, kernel dust and kernel, kg', donut(byK(procR, r => r.supplier, procTot), t1)),
                  dcard('Oil raws by type', 'Share of the oil raws bought in the period', donut(PROC_T.map(t => ({ n: t[1], v: sum(procR, t[0]) })), t1))]);
        } else if (tab === 'production') {
            const pkS = {}; arr('packing').filter(inR).forEach(p => Object.entries(p.styles || {}).forEach(e => { pkS[e[0]] = (pkS[e[0]] || 0) + num(e[1]) * ctnKg(); }));
            body = tiles([
                tile('Nuts cracked', t1(s.nisKg), 'into the crackers', trK(s.nisKg, s0.nisKg, PP)),
                tile('Recovery', s.recovery == null ? '–' : fmt(s.recovery, 1) + '%', 'kernel packed per 100 kg cracked', trP(s.recovery, s0.recovery, PP)),
                tile('Kernel packed', t1(s.packedKg), fmt(s.packedUnits) + ' cartons', trK(s.packedKg, s0.packedKg, PP)),
                tile('Cracking days', fmt(s.crackDays), 'days with nuts cracked')
            ]) + g2([HC.yoy[1], HC.yoy[2], HC.yoy[3], dcard('What we packed, by style', 'Kernel packed in the period, kg', donut(Object.entries(pkS).map(e => ({ n: e[0], v: e[1] })), t1))]);
        } else if (tab === 'quality') {
            body = tiles([
                tile('Good kernel in nuts', s.avgSKR == null ? '–' : fmt(s.avgSKR, 1) + '%', 'sample SKR', trP(s.avgSKR, s0.avgSKR, PP)),
                tile('Unsound kernel', s.avgUSK == null ? '–' : fmt(s.avgUSK, 1) + '%', 'sample USKR'),
                tile('Moisture', s.avgMoist == null ? '–' : fmt(s.avgMoist, 2) + '%', 'average on receipt'),
                tile('Deliveries sampled', fmt(s.sampled) + ' / ' + fmt(s.rec.length), 'with sample results')
            ]) + g2([HC.yoy[4], dcard('Deliveries sampled', 'Deliveries in the period with sample results', donut([{ n: 'Sampled', v: s.sampled }, { n: 'No results yet', v: s.rec.length - s.sampled }], v => fmt(v)))])
              + one(dcard('Good kernel content by supplier', 'Average sample SKR: the higher the better', skrBars())) + attention;
        } else if (tab === 'stock') {
            const ml = ksLines().filter(x => x.cartons > 0), mon = homeMonths(), kk = kS.filter(x => x.code !== 'ZRNMNIS');
            const sm = by2(SALES('Kernel').filter(x => x.code !== 'ZRNMNIS'), x => x.date, x => num(x.kg)), kg = sum(kk, 'kg'), kvv = kk.reduce((q, x) => q + saleVal(x), 0);
            const price = Object.entries(kk.reduce((o, x) => { const n = saleName(x.code), a = o[n] || (o[n] = [0, 0]); a[0] += saleVal(x); a[1] += num(x.kg); return o; }, {})).map(e => ({ n: e[0], v: e[1][1] ? e[1][0] / e[1][1] : null })).sort((a, b) => b.v - a.v);
            body = tiles([
                tile('Kernel in stock', t1(s.stockKg), fmt(s.stockUnits) + ' cartons, right now'),
                tile('Kernel sold', t1(kg), 'in the period'),
                tile('Sales invoiced', R(kvv), SP ? 'kernel, excl. VAT' : NOP),
                tile('Average price', SP && kg ? 'R ' + fmt(kvv / kg, 2) + '/kg' : '–', SP ? 'all styles' : NOP)
            ]) + g2([
                dcard('Kernel sold per month', 'kg invoiced', barChart({ c: WARN, f: t1, items: mon.map(m => ({ l: MN(m), v: sm[m] || 0, tip: MF(m) + ': Kernel sold = ' + fk0(sm[m] || 0) })) })),
                dcard('Sales by customer', 'Kernel invoiced value in the period', SP ? donut(byK(kk, x => x.customer, saleVal), R) : '<div class="text-muted small mv-empty">' + NOP + '</div>')
            ]) + g2([
                dcard('Kernel in stock by style', 'Finished goods on hand, kg', donut(byK(ml, x => KS_NAME[x.code] || x.code, x => num(x.kg)), t1, 'No stock count loaded.')),
                dcard('Average price by style', 'Rand per kg in the period', SP ? hbars(price, v => 'R ' + fmt(v, 2)) : '<div class="text-muted small mv-empty">' + NOP + '</div>')
            ]);
        } else if (tab === 'oil') {
            const osv = oS.reduce((q, x) => q + saleVal(x), 0), osk = sum(oS, 'kg');
            body = tiles([
                tile('Oil pressed', t1(oilKg), oilPct == null ? 'crude + food grade' : fmt(oilPct, 0) + '% of the ' + t1(oilT) + ' target'),
                tile('Oil yield', oilYld == null ? '–' : fmt(oilYld, 1) + '%', 'oil per 100 kg of raws'),
                tile('Oil sold', t1(osk), SP ? R(osv) + ' invoiced' : NOP),
                tile('Finished oil on hand', anc && has(anc.kg) ? fmt(num(anc.kg), 0) + ' kg' : '–', anc && anc.date ? 'stock count, ' + fdate(String(anc.date)) : 'no count loaded'),
                tile('Oil cake made', t1(cake), 'in the period'),
                tile('Oil raws bought', t1(procKg), 'in the period')
            ]) + g2(HC.oc.concat([
                dcard('Oil sales by customer', 'Crude and food grade oil invoiced value', SP ? donut(byK(oS, x => x.customer, saleVal), R) : '<div class="text-muted small mv-empty">' + NOP + '</div>'),
                dcard('Oil raws bought, by supplier', 'kg in the period', donut(byK(procR, r => r.supplier, procTot), t1))
            ]));
        }
        return body;
    }

    function render() {
        const host = document.getElementById('mvDashBody');
        if (!host) return;
        // keep the runway card (and its live chart) out of the way while the tab is rebuilt
        if (runwayNode && runwayNode.parentNode) runwayNode.parentNode.removeChild(runwayNode);
        const tabs = '<div class="dash-tabs">' + TABS.map(t => '<button type="button" class="' + (st.tab === t[0] ? 'on' : '') + '" data-mv-tab="' + t[0] + '">' + t[1] + '</button>').join('') + '</div>' +
            '<div class="yoy-tabrow"><div class="mv-seg">' + [['mon', 'Monthly'], ['cum', 'Cumulative']].map(m => '<button type="button" class="' + (st.mode === m[0] ? 'on' : '') + '" data-mv-mode="' + m[0] + '">' + m[1] + '</button>').join('') + '</div><span class="text-muted small">' + (st.mode === 'cum' ? 'Each point adds the month to the months before it. ' : '') + 'Applies to the line graphs.</span></div>';
        host.innerHTML = periodBar() + tabs + (D ? renderBody() : '<div class="card mv-card pad text-muted">' + (D === false ? 'The dashboard figures could not be loaded. Refresh the page to try again.' : 'Loading…') + '</div>');
        if (!D) return;
        const slot = document.getElementById('mvRunwaySlot');
        if (slot) mountRunway(slot);
        if (document.getElementById('mvAttentionList')) loadAttention();
    }

    function mountRunway(slot) {
        if (!runwayNode) {
            const tpl = document.getElementById('mvRunwayTemplate');
            if (!tpl || !tpl.content) return;
            runwayNode = tpl.content.firstElementChild.cloneNode(true);
        }
        slot.appendChild(runwayNode);
        if (!runwayMounted && typeof _runwayForecast !== 'undefined' && _runwayForecast.mount) {
            runwayMounted = true;
            _runwayForecast.mount();
        }
    }

    /* ---- Needs attention: the same list (get_needs_attention) MacView showed on its home page ---- */
    async function loadAttention() {
        const card = document.getElementById('mvAttention'), list = document.getElementById('mvAttentionList');
        if (!card || !list) return;
        const allowed = typeof hasAction === 'function' ? hasAction('dashboard.needs_attention') : false;
        if (!allowed || typeof dataFunctions === 'undefined' || !dataFunctions.getNeedsAttention) { card.remove(); return; }
        const res = await dataFunctions.getNeedsAttention();
        if (!document.body.contains(list)) return;
        list.textContent = '';
        if (!res) { list.textContent = 'Could not load the list right now. Refresh the page to try again.'; return; }
        const items = Array.isArray(res.items) ? res.items : [];
        if (!items.length) { list.textContent = 'Nothing needs attention right now.'; return; }
        list.classList.remove('text-muted', 'small');
        const wrap = document.createElement('div'); wrap.className = 'alerts';
        const LIMIT = 12;
        items.forEach((it, i) => {
            const row = document.createElement('div');
            row.className = 'alert-row ' + ({ bad: 'bad', warn: 'warn' }[it.severity] || 'info');
            if (i >= LIMIT) row.classList.add('mv-more', 'd-none');
            const dot = document.createElement('span'); dot.className = 'dot'; row.appendChild(dot);
            const txt = document.createElement('div'); txt.textContent = it.text || ''; row.appendChild(txt);
            if (typeof _appRouter !== 'undefined' && (it.kernel_id || it.route)) {
                const a = document.createElement('button'); a.type = 'button'; a.className = 'btn btn-link btn-sm p-0 ms-auto';
                a.textContent = it.kernel_id ? 'trace' : 'open';
                a.addEventListener('click', () => { if (it.kernel_id) _appRouter.openWith('batch-journey', { openKernelId: it.kernel_id, section: it.section || null }); else _appRouter.routeTo(it.route, true); });
                row.appendChild(a);
            }
            wrap.appendChild(row);
        });
        list.appendChild(wrap);
        if (items.length > LIMIT) {
            const more = document.createElement('button'); more.type = 'button'; more.className = 'btn btn-link btn-sm p-0 mt-1';
            more.textContent = 'and ' + (items.length - LIMIT) + ' more';
            more.addEventListener('click', () => { list.querySelectorAll('.mv-more').forEach(r => r.classList.remove('d-none')); more.remove(); });
            list.appendChild(more);
        }
    }

    /* ---- hover tips for graphs ([data-ctip]); "Head: a = b · c = d" becomes a small table ---- */
    function bindTips(root) {
        let tp = document.getElementById('mvTip');
        if (!tp) { tp = document.createElement('div'); tp.id = 'mvTip'; document.body.appendChild(tp); }
        const hide = () => { tp.style.display = 'none'; };
        const html = t => {
            const i = t.indexOf(': '), head = i > 0 ? t.slice(0, i) : '', rest = i > 0 ? t.slice(i + 2) : t;
            return (head ? '<div class="ct-h">' + esc(head) + '</div>' : '') + rest.split(' · ').map(l => { const j = l.indexOf(' = '); return j > 0 ? '<div class="ct-r"><span>' + esc(l.slice(0, j)) + '</span><b>' + esc(l.slice(j + 3)) + '</b></div>' : '<div class="ct-r"><b>' + esc(l) + '</b></div>'; }).join('');
        };
        root.addEventListener('mouseover', e => {
            const el = e.target.closest && e.target.closest('[data-ctip]');
            if (!el) { hide(); return; }
            tp.innerHTML = html(el.getAttribute('data-ctip') || '');
            tp.style.display = 'block';
            const r = el.getBoundingClientRect(), w = tp.offsetWidth, h = tp.offsetHeight;
            let top = r.top - h - 10; if (top < 8) top = Math.min(window.innerHeight - h - 8, r.bottom + 10);
            tp.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left + r.width / 2 - w / 2)) + 'px';
            tp.style.top = top + 'px';
        });
        root.addEventListener('mouseleave', hide);
        document.addEventListener('scroll', hide, true);
    }

    function bindEvents(root) {
        root.addEventListener('click', e => {
            const b = e.target.closest && e.target.closest('[data-mv-tab],[data-mv-period],[data-mv-pnav],[data-mv-mode]');
            if (!b || !root.contains(b)) return;
            e.preventDefault();
            if (b.dataset.mvTab) st.tab = b.dataset.mvTab;
            if (b.dataset.mvPeriod) st.preset = b.dataset.mvPeriod;
            if (b.dataset.mvPnav) shiftPeriod(+b.dataset.mvPnav);
            if (b.dataset.mvMode) st.mode = b.dataset.mvMode;
            saveState(); render();
        });
        root.addEventListener('change', e => {
            const el = e.target, k = el && el.dataset ? el.dataset.mvPick : null;
            if (!k) return;
            const v = String(el.value || '');
            if (k === 'week') { const p = v.split('-').map(Number); st.week = { y: p[0], w: p[1] }; }
            if (k === 'quarter') { const p = v.split('-').map(Number); st.quarter = { ye: p[0], q: p[1] }; }
            if (k === 'fy') st.fy = +v;
            if (k === 'from' && /^\d{4}-\d{2}-\d{2}$/.test(v)) st.from = v;
            if (k === 'to' && /^\d{4}-\d{2}-\d{2}$/.test(v)) st.to = v;
            render();
        });
    }

    return {
        init: async () => {
            const root = document.getElementById('mvDash');
            if (!root || root.dataset.bound === '1') return;
            root.dataset.bound = '1';
            loadState();
            bindEvents(root);
            bindTips(root);
            D = null; runwayNode = null; runwayMounted = false;
            render();
            try {
                D = (typeof dataFunctions !== 'undefined' && dataFunctions.getMacviewDashboardData) ? await dataFunctions.getMacviewDashboardData() : null;
            } catch (e) {
                console.warn('[Dashboard] get_macview_dashboard_data failed', e);
                D = null;
            }
            if (!D) D = false;
            render();
        },
        /** exposed for tests */
        _internals: { periodLabel, isoWeekOf, weekRange, fyOf, quarterRange, prevOf, niceStep, wavg }
    };
}();

// Expose for app router: initializeModule('dashboard') calls this when loading dashboard (first load or nav from sidenav).
window.initializeDashboard = function () {
    if (typeof _dashboard !== 'undefined' && _dashboard.init) {
        _dashboard.init();
    }
};
