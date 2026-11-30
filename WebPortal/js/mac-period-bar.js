/**
 * MacView period bar (30 Nov 2026): the range pill on the left, the period choices on the right
 * (Today, 7 days, 30 days, This month, Week, Quarter, Financial year, Custom). Custom shows two date
 * boxes; Today / This month / Week / Quarter / Financial year get ‹ › to step back and forward.
 * Built on js/period-presets.js (MacPeriods) - load that first. Look: .mac-pbar in css/mac-components.css.
 *
 *   var bar = MacPeriodBar.mount(document.getElementById('xPeriod'), {
 *       preset: 'this-month',              // any key of MacPeriods.BAR
 *       onChange: function (range) { ... } // { from, to, pFrom, pTo, word, tag, preset, offset }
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

        function current() {
            var r = MacPeriods.range(st.preset, st.from, st.to, st.offset);
            r.preset = st.preset; r.offset = st.offset;
            return r;
        }

        function render() {
            var r = current();
            host.textContent = '';
            var bar = el('div', 'mac-pbar');

            var left = el('div', 'mac-pbar-range');
            left.appendChild(el('span', 'mac-pbar-chip', r.from === r.to ? MacPeriods.day(r.from) : MacPeriods.day(r.from) + ' – ' + MacPeriods.day(r.to)));
            if (r.tag) left.appendChild(el('span', 'mac-pbar-tag', r.tag));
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
                right.appendChild(n);
            }
            bar.appendChild(right);
            host.appendChild(bar);
        }

        function changed() {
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
