/**
 * MacView period bar (30 Nov 2026): the range pill on the left, the period choices on the right
 * (Today, 7 days, 30 days, This month, Week, Quarter, Financial year, Custom). Custom shows two date
 * boxes; Week / Quarter / Financial year get ‹ › and a picker, as in Mike's MacView.
 * Built on js/period-presets.js (MacPeriods) - load that first. Look: .mac-pbar in css/mac-components.css.
 *
 *   var bar = MacPeriodBar.mount(document.getElementById('xPeriod'), {
 *       preset: '7d',                      // any key of MacPeriods.BAR
 *       onChange: function (range) { ... } // { from, to, pFrom, pTo, word, tag, preset, offset }
 *       remember: 'kernelSales.period'     // optional: reopen on the last choice (js/mac-remember.js)
 *   });
 *   bar.range()                            the current range (same shape)
 *
 * Each page keeps its own period (as in MacView). Only fixed labels and dates go into the markup.
 */
var MacPeriodBar = (function () {
    'use strict';

    function el(tag, cls, text) {
        var e = document.createElement(tag);
        if (cls) e.className = cls;
        if (text != null) e.textContent = text;
        return e;
    }

    function mount(host, opts) {
        if (!host || typeof MacPeriods === 'undefined') return null;
        opts = opts || {};
        var st = { preset: opts.preset || 'this-month', offset: 0, from: '', to: '' };
        // Remembered choice (11 Dec 2026): the page opens on the period it was left on, not its default.
        var memo = opts.remember && typeof MacRemember !== 'undefined' ? MacRemember.get(opts.remember, null) : null;
        if (memo && MacPeriods.BAR.some(function (p) { return p[0] === memo.preset; })) {
            st.preset = memo.preset;
            st.offset = Math.min(0, parseInt(memo.offset, 10) || 0);
            if (memo.preset === 'custom' && /^\d{4}-\d{2}-\d{2}$/.test(memo.from || '') && /^\d{4}-\d{2}-\d{2}$/.test(memo.to || '')) {
                st.from = memo.from; st.to = memo.to;
            } else if (memo.preset === 'custom') {
                st.preset = opts.preset || 'this-month';
            }
        }

        function current() {
            var r = MacPeriods.range(st.preset, st.from, st.to, st.offset);
            r.preset = st.preset; r.offset = st.offset;
            return r;
        }

        var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        function mon(s) { return MON[parseInt(s.slice(5, 7), 10) - 1]; }
        function dm(s) { return parseInt(s.slice(8, 10), 10) + ' ' + mon(s); }
        /** Option words as in MacView: "Week 49 · 30 Nov – 6 Dec 2026 · now", "YE2027 Q3 · Oct–Dec 2026", "YE2027 · Apr 2026 – Mar 2027". */
        function pickLabel(p, x, o) {
            if (p === 'week') return 'Week ' + MacPeriods.isoWeek(x.from) + ' · ' + dm(x.from) + ' – ' + dm(x.to) + ' ' + x.to.slice(0, 4) + (o === 0 ? ' · now' : '');
            if (p === 'quarter') return x.tag + ' · ' + mon(x.from) + '–' + mon(x.to) + ' ' + x.to.slice(0, 4);
            return MacPeriods.fyName(x.from) + ' · ' + mon(x.from) + ' ' + x.from.slice(0, 4) + ' – ' + mon(x.to) + ' ' + x.to.slice(0, 4);
        }

        function render() {
            var r = current();
            host.textContent = '';
            var bar = el('div', 'mac-pbar');

            var left = el('div', 'mac-pbar-range');
            // MacView: the period's name in the pill, then its dates in muted text.
            left.appendChild(el('span', 'mac-pbar-chip', r.tag || MacPeriods.label(r.from, r.to)));
            left.appendChild(el('span', 'mac-pbar-tag', r.from === r.to ? MacPeriods.day(r.from) : MacPeriods.day(r.from) + ' – ' + MacPeriods.day(r.to)));
            bar.appendChild(left);

            var right = el('div', 'mac-pbar-pick');
            var seg = el('div', 'mac-seg');
            seg.setAttribute('role', 'group');
            seg.setAttribute('aria-label', 'Period');
            MacPeriods.BAR.forEach(function (p) {
                var b = el('button', 'btn' + (p[0] === st.preset ? ' active' : ''), p[1]);
                b.type = 'button';
                b.setAttribute('data-pbar', p[0]);
                b.setAttribute('aria-pressed', p[0] === st.preset ? 'true' : 'false');
                seg.appendChild(b);
            });
            right.appendChild(seg);

            if (st.preset === 'custom') {
                var c = el('div', 'mac-pbar-extra');
                var f = el('input', 'form-control form-control-sm'); f.type = 'date'; f.value = r.from; f.setAttribute('data-pbar-from', ''); f.setAttribute('aria-label', 'From');
                var t = el('input', 'form-control form-control-sm'); t.type = 'date'; t.value = r.to; t.setAttribute('data-pbar-to', ''); t.setAttribute('aria-label', 'To');
                c.appendChild(f); c.appendChild(el('span', 'text-muted small', 'to')); c.appendChild(t);
                right.appendChild(c);
            } else if (MacPeriods.canStep(st.preset)) {
                var n = el('div', 'mac-pbar-extra');
                var prev = el('button', 'btn btn-sm btn-outline-secondary', '‹'); prev.type = 'button'; prev.setAttribute('data-pbar-step', '-1'); prev.title = 'Previous'; prev.setAttribute('aria-label', 'Previous');
                var next = el('button', 'btn btn-sm btn-outline-secondary', '›'); next.type = 'button'; next.setAttribute('data-pbar-step', '1'); next.title = 'Next'; next.setAttribute('aria-label', 'Next');
                next.disabled = st.offset >= 0;
                n.appendChild(prev); n.appendChild(next);
                // MacView's picker: pick any week / quarter / financial year back from the current one.
                var sel = el('select', 'form-select form-select-sm mac-pbar-sel'); sel.setAttribute('data-pbar-pick', ''); sel.setAttribute('aria-label', 'Choose the period');
                var back = { week: 60, quarter: 12, ye: 4 }[st.preset] || 0;
                for (var o = 0; o >= -back; o--) {
                    var x = MacPeriods.range(st.preset, '', '', o);
                    var opt = el('option', null, pickLabel(st.preset, x, o));
                    opt.value = String(o);
                    if (o === st.offset) opt.selected = true;
                    sel.appendChild(opt);
                }
                n.appendChild(sel);
                right.appendChild(n);
            }
            bar.appendChild(right);
            host.appendChild(bar);
        }

        function changed() {
            if (opts.remember && typeof MacRemember !== 'undefined') {
                MacRemember.set(opts.remember, { preset: st.preset, offset: st.offset, from: st.from, to: st.to });
            }
            render();
            if (typeof opts.onChange === 'function') opts.onChange(current());
        }

        if (typeof host.__macPbarOff === 'function') host.__macPbarOff();
        function onClick(e) {
            var b = e.target.closest('[data-pbar]');
            if (b && host.contains(b)) {
                var p = b.getAttribute('data-pbar');
                if (p === 'custom' && st.preset !== 'custom') { var r = current(); st.from = r.from; st.to = r.to; }
                st.preset = p; st.offset = 0;
                changed();
                return;
            }
            var s = e.target.closest('[data-pbar-step]');
            if (s && host.contains(s) && !s.disabled) {
                st.offset = Math.min(0, st.offset + parseInt(s.getAttribute('data-pbar-step'), 10));
                changed();
            }
        }
        function onChange(e) {
            if (e.target.hasAttribute('data-pbar-pick')) { st.offset = Math.min(0, parseInt(e.target.value, 10) || 0); changed(); return; }
            if (e.target.hasAttribute('data-pbar-from')) st.from = e.target.value;
            else if (e.target.hasAttribute('data-pbar-to')) st.to = e.target.value;
            else return;
            if (st.from && st.to && st.to < st.from) { var x = st.from; st.from = st.to; st.to = x; }
            changed();
        }
        host.addEventListener('click', onClick);
        host.addEventListener('change', onChange);
        host.__macPbarOff = function () { host.removeEventListener('click', onClick); host.removeEventListener('change', onChange); };

        render();
        return { range: current };
    }

    return { mount: mount };
})();
