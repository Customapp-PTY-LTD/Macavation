/**
 * MacSiloView - the drying silos as MacView draws them (siloSvg / dryPanel cells), shared by
 * Stockholding (silo-allocation-grid) and Production > Cracking (kernel-production-grid).
 *
 *   MacSiloView.svg(kg, idealKg, capKg, compact)   silo outline filled to its level, Cap / Ideal marks
 *   MacSiloView.cell(silo, opts)                   one silo cell (get_silo_overview row)
 *       opts: { picked: kernel_id|null, addBags: bool, supplierOf: fn(content) }
 *   MacSiloView.totalsHtml(silos, opts)            "x kg in the silos · n ready · n empty ..." line
 *
 * Buttons carry the classes the pages bind: .silo-open-btn / .silo-close / .silo-cancel-open
 * (data-silo), .sh-addbags (data-silo), li.silo-batch-btn (data-kernel). The running timer is
 * .silo-timer[data-opened]. Every database string goes through esc().
 */
var MacSiloView = (function () {
    'use strict';

    var seq = 0;

    function esc(v) {
        return (typeof _common !== 'undefined' && _common.escapeHtml) ? _common.escapeHtml(v == null ? '' : String(v))
            : String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }
    function kg(v) { var n = Number(v); return _common.formatKg(isFinite(n) ? n : 0, 2); }
    function fkg(v) { return kg(v) + ' kg'; }
    function kshort(v) { var n = Number(v) || 0; return n >= 1000 ? (Math.round(n / 100) / 10) + 'k' : String(Math.round(n)); }
    function fmtBatch(b) { return (typeof macBatchNo !== 'undefined') ? macBatchNo.format(b || '') : String(b || ''); }

    // Speedy (13 Dec 2026): within NEAR of the ideal but not there yet is amber, not red.
    var NEAR = 0.9;

    // 'over' (above capacity), 'near' (under ideal by 10% or less), 'low' (further under ideal),
    // 'good' (at or above ideal, within capacity), 'none' (no levels set).
    function level(v, ideal, cap) {
        v = Number(v) || 0; ideal = Number(ideal) || 0; cap = Number(cap) || 0;
        if (cap > 0 && v > cap) { return 'over'; }
        if (ideal > 0 && v < ideal) { return v >= ideal * NEAR ? 'near' : 'low'; }
        return (ideal > 0 || cap > 0) ? 'good' : 'none';
    }

    // MacView siloSvg. Fill: green between ideal and capacity, amber just under ideal, red over
    // capacity or further under ideal (the small cells keep amber for any level under ideal), tan when no levels are set.
    function svg(v, ideal, cap, compact) {
        v = Number(v) || 0; ideal = Number(ideal) || 0; cap = Number(cap) || 0;
        var W = 60, H = 112, top = 16, bottom = H - 2, fillH = bottom - (top + 12), IP = 0.7;
        function pos(x) {
            if (cap > 0 && ideal > 0 && cap > ideal) { return x <= ideal ? x / ideal * IP : Math.min(1, IP + (x - ideal) / (cap - ideal) * (1 - IP)); }
            if (cap > 0) { return Math.min(1, x / cap); }
            if (ideal > 0) { return Math.min(1, x / ideal * IP); }
            return v > 0 ? 0.55 : 0;
        }
        var lv = level(v, ideal, cap), h = pos(v) * fillH, over = lv === 'over', low = (lv === 'low' || lv === 'near') && !(compact && !v);
        var warm = compact || lv === 'near';
        var col = over ? 'var(--mac-danger)' : low ? (warm ? 'var(--mac-warning)' : 'var(--mac-danger)') : (ideal > 0 || cap > 0) ? 'var(--mac-success)' : 'var(--mac-tan)';
        var shape = 'M5 ' + (top + 12) + ' Q5 ' + top + ' 30 ' + (top - 10) + ' Q55 ' + top + ' 55 ' + (top + 12) + ' L55 ' + (H - 6) + ' Q55 ' + bottom + ' 51 ' + bottom + ' L9 ' + bottom + ' Q5 ' + bottom + ' 5 ' + (H - 6) + ' Z';
        var id = 'msv' + (++seq);
        var pct = cap > 0 ? Math.round(v / cap * 100) : null, ty = bottom - 10;
        function txt(fill, clip) {
            return '<text x="30" y="' + ty + '" text-anchor="middle" fill="' + fill + '"' + (clip ? ' clip-path="url(#' + id + 't)"' : '') +
                ' class="sh-svg-pct">' + (pct == null ? '–' : pct) + (pct == null ? '' : '<tspan dx="1" class="sh-svg-pctu">%</tspan>') + '</text>';
        }
        function mark(y, label, ly) {
            return '<line x1="57" x2="66" y1="' + y + '" y2="' + y + '" class="sh-svg-mark"/><text x="69" y="' + ((ly == null ? y : ly) + 3.5) + '" class="sh-svg-lbl">' + label + '</text>';
        }
        var capY = bottom - fillH, iy = ideal > 0 ? bottom - pos(ideal) * fillH : 0;
        var VW = compact ? 112 : 126;
        var stroke = over || (low && !warm) ? 'var(--mac-danger)' : low ? 'var(--mac-warning)' : 'var(--mac-accent2)';
        return '<svg class="silo-svg' + (compact ? ' ds-svg' : '') + '" viewBox="0 0 ' + VW + ' ' + H + '"' + (compact ? '' : ' width="126" height="' + H + '"') + ' aria-hidden="true">' +
            '<clipPath id="' + id + '"><path d="' + shape + '"/></clipPath><clipPath id="' + id + 't"><rect x="0" y="' + (bottom - h) + '" width="' + W + '" height="' + Math.max(0, h) + '"/></clipPath>' +
            '<g clip-path="url(#' + id + ')"><rect width="' + W + '" height="' + H + '" class="sh-svg-bg"/>' + txt('var(--mac-text)') +
            '<rect y="' + (bottom - h) + '" width="' + W + '" height="' + h + '" fill="' + col + '"/>' +
            (h > 0 ? '<rect y="' + (bottom - h) + '" width="' + (W / 2) + '" height="' + h + '" class="sh-svg-shine"/>' : '') + txt('var(--mac-bg)', true) + '</g>' +
            '<path d="' + shape + '" fill="none" stroke="' + stroke + '" stroke-width="' + (over || low ? 2.2 : 1.5) + '"/>' +
            (cap > 0 ? mark(capY, 'Cap ' + kshort(cap)) : '') +
            (ideal > 0 ? mark(iy, 'Ideal ' + kshort(ideal), cap > 0 && Math.abs(iy - capY) < 11 ? capY + 11 : iy) : '') +
            (!cap && !ideal ? '<text x="61" y="' + (capY + 3.5) + '" class="sh-svg-lbl">Cap –</text><text x="61" y="' + (capY + 27.5) + '" class="sh-svg-lbl">Ideal –</text>' : '') +
            '</svg>';
    }

    // One drying-silo cell (MacView dryPanel cell).
    function cell(s, opts) {
        opts = opts || {};
        var cap = Number(s.capacity_kg || 0), v = Number(s.filled_kg || 0), ideal = Number(s.ideal_kg || 0);
        var open = s.open_run || null, picked = opts.picked || null;
        var st = !v ? '<span class="ds-st muted">Empty</span>'
            : cap > 0 && v > cap ? '<span class="ds-st bad">Over by ' + esc(kg(v - cap)) + ' kg</span>'
            : v < ideal ? '<span class="ds-st warn">' + esc(kg(ideal - v)) + ' kg to ideal</span>'
            : '<span class="ds-st good">Ready</span>';
        var contents = s.contents || [];
        var mine = contents.some(function (c) { return String(c.kernel_id) === String(picked); });
        var run = open
            ? '<div class="ds-run"><i></i>Cracking <span class="crk-timer silo-timer" data-opened="' + esc(open.opened_at) + '">00:00:00</span></div>' +
              '<button type="button" class="ds-stop silo-close" data-silo="' + esc(s.silo_number) + '">&#9632; Stop</button>' +
              '<button type="button" class="ds-undo silo-cancel-open" data-silo="' + esc(s.silo_number) + '" title="Opened by mistake – remove this opening">&#8630; Opened by mistake</button>'
            : (v > 0 ? '<button type="button" class="ds-open silo-open-btn" data-silo="' + esc(s.silo_number) + '">&#9654; Open silo</button>' : '');
        var items = contents.map(function (c) {
            var bits = [];
            if (contents.length > 1) { bits.push(kg(c.kg) + ' kg'); }
            if (c.bags && c.bags.length) { bits.push((c.bags.length > 1 ? 'bags ' : 'bag ') + c.bags.join(', ')); }
            var who = opts.supplierOf ? opts.supplierOf(c) : (c.grower_name || '');
            return '<li class="sb silo-batch-btn" data-kernel="' + esc(c.kernel_id) + '" title="' + esc(fmtBatch(c.batch_number) + (who ? ' · ' + who : '') + ' · ' + kg(c.kg) + ' kg') + '">' +
                '<b class="mono">' + esc(fmtBatch(c.batch_number)) + '</b><span>' + esc(bits.join(' · ')) + '</span></li>';
        }).join('');
        return '<div class="dsilo' + (v ? '' : ' empty') + (open ? ' cracking' : '') + (picked ? (mine ? ' is-picked' : ' is-dimmed') : '') + '">' +
            '<div class="ds-n">Silo ' + esc(s.silo_number) + '</div>' + run +
            (opts.addBags ? '<button type="button" class="ds-add sh-addbags" data-silo="' + esc(s.silo_number) + '" title="Add bags to Silo ' + esc(s.silo_number) + '">+ Add bags</button>' : '') +
            svg(v, ideal, cap, true) + (v ? '<div class="ds-kg">' + esc(fkg(v)) + '</div>' : '') + st +
            '<ul class="ds-b">' + items + '</ul></div>';
    }

    // "x kg in the silos · n ready (at ideal or more) · n empty · n cracking now · n over capacity · x space left"
    function totalsHtml(silos, opts) {
        opts = opts || {};
        var tot = 0, ready = 0, empty = 0, over = 0, space = 0, cracking = 0;
        (silos || []).forEach(function (s) {
            var cap = Number(s.capacity_kg || 0), f = Number(s.filled_kg || 0), ideal = Number(s.ideal_kg || 0);
            tot += f;
            if (!f) { empty++; }
            if (f > 0 && f >= ideal && (!cap || f <= cap)) { ready++; }
            if (cap > 0 && f > cap) { over++; }
            space += Math.max(0, cap - f);
            if (s.open_run) { cracking++; }
        });
        return '<span><b>' + esc(fkg(tot)) + '</b> in the silos</span><span><b class="good">' + ready + '</b> ready' + (opts.short ? '' : ' (at ideal or more)') + '</span>' +
            '<span><b>' + empty + '</b> empty</span>' + (cracking ? '<span><b class="good">' + cracking + '</b> cracking now</span>' : '') +
            (over ? '<span><b class="bad">' + over + '</b> over capacity</span>' : '') + (opts.short ? '' : '<span><b>' + esc(fkg(space)) + '</b> space left</span>');
    }

    // Running timers: "hh:mm:ss" since data-opened on every .silo-timer inside root.
    function tick(root) {
        var now = Date.now();
        $(root).find('.silo-timer').each(function () {
            var t = new Date($(this).attr('data-opened')).getTime();
            if (isNaN(t)) { return; }
            var s = Math.max(0, Math.floor((now - t) / 1000));
            var p = function (n) { return (n < 10 ? '0' : '') + n; };
            $(this).text(p(Math.floor(s / 3600)) + ':' + p(Math.floor(s / 60) % 60) + ':' + p(s % 60));
        });
    }

    return { svg: svg, level: level, cell: cell, totalsHtml: totalsHtml, tick: tick, esc: esc };
})();
window.MacSiloView = MacSiloView;
