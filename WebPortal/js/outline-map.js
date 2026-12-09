/**
 * Inline-SVG map for the Suppliers and Customers screens (MacView round 3). No map library and no
 * map service: outlines come from js/map-outlines.js (Natural Earth, public domain).
 *
 *   MacMap.render(el, {
 *       view: 'sa' | 'world',
 *       pins: [{ id, lat, lng, title, lines: [..], value, kind: 'a'|'b'|'c', exact }],
 *       regions: [[key, name, latMin, latMax, lngMin, lngMax], ...]   // dashed boxes, SA view
 *       home: { lat, lng, label },                                    // optional: arcs from here to every pin
 *       onPin: function (id) {}
 *   })
 * Pins are glowing circles sized by value (area ∝ value); the biggest few get a slow pulse and a
 * name label. Exact (GPS) pins are solid with a bright centre; pins placed by town or country are
 * dashed and faint. Hovering shows a card. Drag to move, Ctrl/⌘ + scroll (or pinch) to zoom,
 * double-click to zoom in, and + / − / reset glide to their new view.
 *
 * Pins, labels and region boxes are drawn in screen pixels: their groups are scaled by --z (map
 * units per screen pixel), so zooming only changes the viewBox and one CSS variable, and the land
 * (the heavy part) is built once per render.
 * Every label goes in as text (textContent / esc), never as markup from data.
 */
var MacMap = (function () {
    'use strict';

    var K = 0.883;                                // cos(28°): keeps South Africa's shape right
    var VB = { sa: [13.9, 21.2, 16.4, 14.67], world: [-150, -92, 320, 171] };   // y = -latitude
    var NS = 'http://www.w3.org/2000/svg';
    var TOP_LABELS = 6;
    var uid = 0;

    function xy(lat, lng) { return [lng * K, -lat]; }
    function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
    function f3(n) { return n.toFixed(3); }
    function reducedMotion() { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); }

    function ringPath(r) {
        var d = '';
        for (var i = 0; i < r.length; i += 2) d += (i ? 'L' : 'M') + (r[i] * K).toFixed(3) + ' ' + (-r[i + 1]).toFixed(3);
        return d + 'Z';
    }
    function shapes(list, cls) {
        return (list || []).map(function (s) {
            return '<path class="' + cls + '" d="' + s[1].map(ringPath).join('') + '"><title>' + esc(s[0]) + '</title></path>';
        }).join('');
    }
    function graticule(view) {
        var step = view === 'world' ? 20 : 2, d = '';
        var la0 = view === 'world' ? -80 : -40, la1 = view === 'world' ? 80 : -6;
        var lo0 = view === 'world' ? -180 : 6, lo1 = view === 'world' ? 180 : 46;
        for (var la = la0; la <= la1; la += step) d += 'M' + f3(lo0 * K) + ' ' + (-la) + 'H' + f3(lo1 * K);
        for (var lo = lo0; lo <= lo1; lo += step) d += 'M' + f3(lo * K) + ' ' + (-la0) + 'V' + (-la1);
        return '<path class="mm-grat" d="' + d + '"/>';
    }
    function provinceLabels() {
        var O = window.MAP_OUTLINES;
        return (O.saProvinces || []).map(function (p) {
            var r = p[1].reduce(function (a, b) { return b.length > a.length ? b : a; });
            var x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
            for (var i = 0; i < r.length; i += 2) { x0 = Math.min(x0, r[i]); x1 = Math.max(x1, r[i]); y0 = Math.min(y0, r[i + 1]); y1 = Math.max(y1, r[i + 1]); }
            var adj = { 'Western Cape': [1, 0.6], 'Eastern Cape': [0, 0.3], 'Gauteng': [0, -0.25] }[p[0]] || [0, 0];
            var c = xy((y0 + y1) / 2 + adj[1], (x0 + x1) / 2 + adj[0]);
            return '<text class="mm-plab" x="' + f3(c[0]) + '" y="' + f3(c[1]) + '">' + esc(p[0]) + '</text>';
        }).join('');
    }

    // ------------------------------------------------------------------ layers

    function staticLayer(st) {
        var O = window.MAP_OUTLINES;
        var land = st.view === 'world'
            ? shapes(O.world, 'mm-land')
            : shapes(O.saNeighbours, 'mm-land mm-nb') + shapes(O.saProvinces, 'mm-land mm-prov');
        return '<defs><filter id="' + st.fid + '" x="-10%" y="-10%" width="120%" height="120%">' +
            '<feDropShadow class="mm-shadow" dx="0" dy="0" stdDeviation="0"/></filter></defs>' +
            graticule(st.view) +
            '<g class="mm-landg" filter="url(#' + st.fid + ')">' + land + '</g>' +
            (st.view === 'world' ? '' : '<g class="mm-plabs">' + provinceLabels() + '</g>');
    }

    function regionsLayer(st) {
        if (st.view === 'world') return '';
        return (st.regions || []).map(function (r) {
            var a = xy(r[3], r[4]), b = xy(r[2], r[5]);
            return '<g class="mm-reg" data-mmreg="' + esc(r[0]) + '"><rect x="' + f3(a[0]) + '" y="' + f3(a[1]) + '" width="' + f3(b[0] - a[0]) + '" height="' + f3(b[1] - a[1]) + '"/>' +
                '<g transform="translate(' + f3(a[0]) + ' ' + f3(a[1]) + ')"><g class="mm-pz"><text x="6" y="14">' + esc(r[1]) + '</text></g></g></g>';
        }).join('');
    }

    function arcsLayer(st) {
        var h = st.home;
        if (!h || !isFinite(h.lat) || !isFinite(h.lng)) return '';
        var o = xy(h.lat, h.lng);
        var arcs = st.pins.map(function (p) {
            var c = xy(p.lat, p.lng), dx = c[0] - o[0], dy = c[1] - o[1], L = Math.sqrt(dx * dx + dy * dy);
            if (L < 1) return '';
            // Bow every arc towards the north, like a flight path.
            var bow = Math.min(0.45, 0.18 + L / 600) * L, nx = -dy / L, ny = dx / L;
            if (ny > 0) { nx = -nx; ny = -ny; }
            var cx = o[0] + dx / 2 + nx * bow, cy = o[1] + dy / 2 + ny * bow;
            return '<path class="mm-arc mm-k-' + esc(p.kind || 'a') + '" pathLength="100" d="M' + f3(o[0]) + ' ' + f3(o[1]) + 'Q' + f3(cx) + ' ' + f3(cy) + ' ' + f3(c[0]) + ' ' + f3(c[1]) + '"/>';
        }).join('');
        return '<g class="mm-arcs">' + arcs + '</g>' +
            '<g class="mm-home" transform="translate(' + f3(o[0]) + ' ' + f3(o[1]) + ')"><g class="mm-pz">' +
            '<circle class="mm-home-ring" r="11"/><path class="mm-home-mark" d="M0 -7L7 0L0 7L-7 0Z"/>' +
            (h.label ? '<text class="mm-lab" x="12" y="4">' + esc(h.label) + '</text>' : '') + '</g></g>';
    }

    function pinsLayer(st) {
        var maxV = Math.max.apply(null, [1].concat(st.pins.map(function (p) { return Number(p.value) || 0; })));
        var rMax = st.view === 'world' ? 15 : 18, rMin = 4.5, H = home(st);
        // Biggest first so small pins sit on top and stay clickable.
        var list = st.pins.slice().sort(function (a, b) { return (b.value || 0) - (a.value || 0); });
        var top = {};
        list.filter(function (p) { return (Number(p.value) || 0) > 0; }).slice(0, TOP_LABELS).forEach(function (p) { top[p.id] = true; });
        var labels = '', boxes = [], pxu = (st.pxW || 640) / H[2];
        // Place a name right of its pin, else left; skip it if both sides hit a name already placed.
        function placeLabel(p, c, r) {
            var x = (c[0] - H[0]) * pxu, y = (c[1] - H[1]) * pxu, w = String(p.title || '').length * 6.4 + 4, sides = [1, -1];
            if (c[0] > H[0] + H[2] * 0.66) sides.reverse();
            for (var k = 0; k < 2; k++) {
                var x0 = sides[k] > 0 ? x + r + 5 : x - r - 5 - w, b = [x0, y - 9, x0 + w, y + 7];
                if (b[0] < 0 || b[2] > H[2] * pxu) continue;
                if (boxes.some(function (o) { return b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1]; })) continue;
                boxes.push(b);
                return sides[k];
            }
            return 0;
        }
        var pins = list.map(function (p, i) {
            var c = xy(p.lat, p.lng), v = Number(p.value) || 0;
            var r = rMin + (rMax - rMin) * Math.sqrt(Math.max(0, v) / maxV);
            var t = 'translate(' + f3(c[0]) + ' ' + f3(c[1]) + ')';
            var delay = 'animation-delay:' + Math.min(900, (list.length - 1 - i) * 18) + 'ms';
            var side = top[p.id] ? placeLabel(p, c, r) : 0, left = side < 0;
            if (side) labels += '<g transform="' + t + '"><g class="mm-pz"><text class="mm-lab" x="' + (left ? -(r + 5) : r + 5).toFixed(1) + '" y="4"' + (left ? ' text-anchor="end"' : '') + '>' + esc(p.title) + '</text></g></g>';
            return '<g class="mm-pin mm-k-' + esc(p.kind || 'a') + (p.exact ? '' : ' mm-approx') + (top[p.id] ? ' mm-top' : '') + '" data-mmpin="' + esc(p.id) +
                '" tabindex="0" role="button" aria-label="' + esc([p.title].concat(p.lines || []).join(', ')) + '" transform="' + t + '"><g class="mm-pz">' +
                '<circle class="mm-halo" r="' + (r * 2).toFixed(2) + '"/>' +
                (top[p.id] ? '<circle class="mm-pulse" r="' + r.toFixed(2) + '"/>' : '') +
                '<circle class="mm-dot" r="' + r.toFixed(2) + '" style="' + delay + '"/>' +
                (p.exact ? '<circle class="mm-core" r="' + Math.max(1.6, r * 0.28).toFixed(2) + '" style="' + delay + '"/>' : '') +
                '</g></g>';
        }).join('');
        return '<g class="mm-pins">' + pins + '</g><g class="mm-labs">' + labels + '</g>';
    }

    // ------------------------------------------------------------------ view box

    function home(st) { return VB[st.view].slice(); }

    function clampVB(st, vb) {
        var H = home(st), w = Math.min(st.view === 'world' ? 360 : 40, Math.max(0.3, vb[2])), h = vb[3] * w / vb[2];
        var cx = vb[0] + vb[2] / 2, cy = vb[1] + vb[3] / 2;
        cx = Math.min(H[0] + H[2], Math.max(H[0], cx));
        cy = Math.min(H[1] + H[3], Math.max(H[1], cy));
        return [cx - w / 2, cy - h / 2, w, h];
    }

    function setVB(st, vb) {
        st.vb = vb;
        var svg = st.svg, px = svg.clientWidth || 640, z = vb[2] / px;
        svg.setAttribute('viewBox', vb.map(f3).join(' '));
        svg.style.setProperty('--z', z.toFixed(6));
        var sh = svg.querySelector('.mm-shadow');
        if (sh) { sh.setAttribute('dy', (2 * z).toFixed(4)); sh.setAttribute('stdDeviation', (5 * z).toFixed(4)); }
        svg.classList.toggle('mm-far', st.view === 'world' || vb[2] > 30);
        svg.classList.toggle('mm-near', vb[2] < home(st)[2] * 0.45);
    }

    function glide(st, to) {
        to = clampVB(st, to);
        if (st.anim) cancelAnimationFrame(st.anim);
        if (reducedMotion()) { setVB(st, to); return; }
        var from = st.vb.slice(), t0 = null, dur = 420;
        st.wrap.classList.add('mm-moving');
        function step(ts) {
            if (t0 == null) t0 = ts;
            var k = Math.min(1, (ts - t0) / dur), e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
            // Width moves geometrically so zooming feels even; the centre moves straight.
            var w = from[2] * Math.pow(to[2] / from[2], e), h = from[3] * w / from[2];
            var cx = from[0] + from[2] / 2 + ((to[0] + to[2] / 2) - (from[0] + from[2] / 2)) * e;
            var cy = from[1] + from[3] / 2 + ((to[1] + to[3] / 2) - (from[1] + from[3] / 2)) * e;
            setVB(st, [cx - w / 2, cy - h / 2, w, h]);
            if (k < 1) st.anim = requestAnimationFrame(step);
            else { st.anim = null; setVB(st, to); st.wrap.classList.remove('mm-moving'); }
        }
        st.anim = requestAnimationFrame(step);
    }

    function zoomAt(st, f, cx, cy, animate) {
        var v = st.vb, w = v[2] * f, h = v[3] * f;
        cx = cx == null ? v[0] + v[2] / 2 : cx; cy = cy == null ? v[1] + v[3] / 2 : cy;
        var to = [cx - (cx - v[0]) * f, cy - (cy - v[1]) * f, w, h];
        if (animate) glide(st, to); else setVB(st, clampVB(st, to));
    }

    function toMap(st, clientX, clientY) {
        var m = st.svg.getScreenCTM();
        if (!m) return null;
        var p = st.svg.createSVGPoint(); p.x = clientX; p.y = clientY;
        p = p.matrixTransform(m.inverse());
        return [p.x, p.y];
    }

    // ------------------------------------------------------------------ hover card

    function showTip(st, g) {
        var p = st.byId[g.getAttribute('data-mmpin')];
        if (!p) return;
        var tip = st.tip;
        tip.textContent = '';
        var t = document.createElement('div'); t.className = 'mm-tip-title'; t.textContent = p.title || ''; tip.appendChild(t);
        (p.lines || []).forEach(function (l) { var d = document.createElement('div'); d.textContent = l; tip.appendChild(d); });
        var foot = document.createElement('div'); foot.className = 'mm-tip-foot';
        foot.textContent = (p.exact ? 'GPS pin' : 'Placed by town or country, not an exact pin') + (st.onPin ? ' · click to open' : '');
        tip.appendChild(foot);
        tip.className = 'mm-tip mm-tip-' + (p.kind || 'a');
        tip.hidden = false;
        var wr = st.wrap.getBoundingClientRect(), dr = (g.querySelector('.mm-dot') || g).getBoundingClientRect();
        var x = dr.left + dr.width / 2 - wr.left, y = dr.top - wr.top, tw = tip.offsetWidth, th = tip.offsetHeight;
        var below = y - th - 10 < 4;
        tip.style.left = Math.max(6, Math.min(wr.width - tw - 6, x - tw / 2)) + 'px';
        tip.style.top = (below ? dr.bottom - wr.top + 10 : y - th - 10) + 'px';
    }
    function hideTip(st) { if (st.tip) st.tip.hidden = true; }

    // ------------------------------------------------------------------ render

    function render(el, opts) {
        if (!el) return;
        if (!window.MAP_OUTLINES) { el.innerHTML = '<div class="text-muted small">The map could not load.</div>'; return; }
        var prev = el._mm;
        if (prev && prev.anim) cancelAnimationFrame(prev.anim);
        if (prev && prev.ro) prev.ro.disconnect();
        var st = {
            view: opts.view || 'sa', pins: (opts.pins || []).filter(function (p) { return isFinite(p.lat) && isFinite(p.lng); }),
            regions: opts.regions || [], onPin: opts.onPin, home: opts.home || null, fid: 'mmShadow' + (++uid), byId: {}
        };
        st.pins.forEach(function (p) { st.byId[p.id] = p; });
        st.pxW = Math.min(st.view === 'sa' ? 640 : 1e9, el.clientWidth || 640);
        var fresh = !prev || prev.view !== st.view;
        var label = st.view === 'world' ? 'World map' : 'Map of South Africa';
        el.innerHTML = '<div class="mm-wrap mm-wrap-' + st.view + '"><svg class="mm-svg mm-' + st.view + (fresh ? ' mm-intro' : '') + '" xmlns="' + NS + '" role="img" aria-label="' + label + '">' +
            staticLayer(st) + '<g class="mm-dyn">' + regionsLayer(st) + arcsLayer(st) + pinsLayer(st) + '</g></svg>' +
            '<div class="mm-tip" hidden></div>' +
            '<div class="mm-ctl" role="group" aria-label="Map zoom"><button type="button" data-mmz="in" title="Zoom in" aria-label="Zoom in">+</button>' +
            '<button type="button" data-mmz="out" title="Zoom out" aria-label="Zoom out">&minus;</button>' +
            '<button type="button" data-mmz="reset" title="Show everything" aria-label="Show everything">' + (st.view === 'world' ? 'World' : 'SA') + '</button></div>' +
            '<div class="mm-hint" aria-hidden="true">Drag to move · Ctrl + scroll to zoom</div></div>';
        st.wrap = el.querySelector('.mm-wrap');
        st.svg = el.querySelector('svg');
        st.tip = el.querySelector('.mm-tip');
        el._mm = st;
        setVB(st, fresh ? home(st) : prev.vb);
        if (fresh) setTimeout(function () { st.svg.classList.remove('mm-intro'); }, 1600);
        if (window.ResizeObserver) { st.ro = new ResizeObserver(function () { setVB(st, st.vb); }); st.ro.observe(st.svg); }

        // Drag to pan. A press that moves less than 4px is still a click.
        var drag = null;
        st.svg.onpointerdown = function (e) {
            if (e.button !== 0) return;
            drag = { x: e.clientX, y: e.clientY, vb: st.vb.slice(), moved: false, id: e.pointerId };
        };
        st.svg.onpointermove = function (e) {
            if (!drag || e.pointerId !== drag.id) return;
            var dx = e.clientX - drag.x, dy = e.clientY - drag.y;
            if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 4) return;
            if (!drag.moved) { drag.moved = true; st.svg.setPointerCapture(e.pointerId); st.wrap.classList.add('mm-dragging'); hideTip(st); if (st.anim) cancelAnimationFrame(st.anim); }
            var u = drag.vb[2] / (st.svg.clientWidth || 640);
            setVB(st, clampVB(st, [drag.vb[0] - dx * u, drag.vb[1] - dy * u, drag.vb[2], drag.vb[3]]));
        };
        st.svg.onpointerup = st.svg.onpointercancel = function () {
            if (drag && drag.moved) { st.justDragged = true; setTimeout(function () { st.justDragged = false; }, 0); }
            drag = null; st.wrap.classList.remove('mm-dragging');
        };
        // Ctrl/⌘ + wheel (and trackpad pinch, which arrives as ctrl + wheel) zooms at the pointer.
        st.svg.addEventListener('wheel', function (e) {
            if (!e.ctrlKey && !e.metaKey) { st.wrap.classList.add('mm-hint-on'); clearTimeout(st.hintT); st.hintT = setTimeout(function () { st.wrap.classList.remove('mm-hint-on'); }, 1200); return; }
            e.preventDefault();
            var p = toMap(st, e.clientX, e.clientY);
            if (p) zoomAt(st, Math.exp(Math.max(-0.5, Math.min(0.5, e.deltaY * 0.01))), p[0], p[1], false);
        }, { passive: false });
        st.svg.ondblclick = function (e) {
            if (e.target.closest('[data-mmpin]')) return;
            var p = toMap(st, e.clientX, e.clientY);
            if (p) zoomAt(st, e.shiftKey ? 1 / 0.5 : 0.5, p[0], p[1], true);
        };
        st.svg.onmouseover = st.svg.onfocusin = function (e) {
            var g = e.target.closest && e.target.closest('[data-mmpin]');
            if (g && !drag) showTip(st, g);
        };
        st.svg.onmouseout = st.svg.onfocusout = function (e) {
            var g = e.target.closest && e.target.closest('[data-mmpin]');
            if (g && !(e.relatedTarget && g.contains(e.relatedTarget))) hideTip(st);
        };

        el.onclick = function (e) {
            var b = e.target.closest('[data-mmz]');
            if (b) {
                var k = b.getAttribute('data-mmz');
                if (k === 'in') zoomAt(st, 0.55, null, null, true);
                else if (k === 'out') zoomAt(st, 1 / 0.55, null, null, true);
                else glide(st, home(st));
                return;
            }
            if (st.justDragged) return;
            var p = e.target.closest('[data-mmpin]');
            if (p && st.onPin) { hideTip(st); st.onPin(p.getAttribute('data-mmpin')); return; }
            var r = e.target.closest('[data-mmreg]');
            if (r) {
                var R = st.regions.filter(function (x) { return x[0] === r.getAttribute('data-mmreg'); })[0];
                if (R) {
                    var a = xy(R[3], R[4]), c = xy(R[2], R[5]), pad = 0.4;
                    var w = (c[0] - a[0]) + pad * 2, h = w * VB.sa[3] / VB.sa[2];
                    glide(st, [a[0] - pad, (a[1] + c[1]) / 2 - h / 2, w, h]);
                }
            }
        };
        el.onkeydown = function (e) {
            if (e.key !== 'Enter' && e.key !== ' ') return;
            var p = e.target.closest && e.target.closest('[data-mmpin]');
            if (p && st.onPin) { e.preventDefault(); hideTip(st); st.onPin(p.getAttribute('data-mmpin')); }
        };
    }

    /** Is a point inside the area the SA map shows? */
    function inSouthernAfrica(lat, lng) { return lat >= -36 && lat <= -9 && lng >= 11 && lng <= 41; }

    /**
     * Read a pin typed or pasted by a person: "-25.123, 30.456", a google.com/maps link (@lat,lng
     * or !3d…!4d… or ?q=lat,lng) or degrees-minutes-seconds. Returns [lat, lng] or null.
     */
    function parseGps(raw) {
        var v = String(raw || '').trim();
        if (!v) return null;
        function ok(a, b) { return isFinite(a) && isFinite(b) && Math.abs(a) <= 90 && Math.abs(b) <= 180 ? [a, b] : null; }
        var pats = [/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/, /@(-?\d+\.\d+),\s*(-?\d+\.\d+)/,
            /[?&](?:q|query|ll|center|destination|daddr)=(?:loc:)?(-?\d+(?:\.\d+)?)\s*(?:,|%2C)\s*\+?(-?\d+(?:\.\d+)?)/i,
            /^(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)$/];
        for (var i = 0; i < pats.length; i++) { var m = v.match(pats[i]); if (m) { var r = ok(+m[1], +m[2]); if (r) return r; } }
        var d = v.match(/(\d+(?:\.\d+)?)°\s*(?:(\d+(?:\.\d+)?)['′]\s*)?(?:(\d+(?:\.\d+)?)["″]\s*)?([NS])[\s,]+(\d+(?:\.\d+)?)°\s*(?:(\d+(?:\.\d+)?)['′]\s*)?(?:(\d+(?:\.\d+)?)["″]\s*)?([EW])/i);
        if (d) {
            var c = function (g, mi, s, h) { return (+g + (+mi || 0) / 60 + (+s || 0) / 3600) * (/[SW]/i.test(h) ? -1 : 1); };
            return ok(c(d[1], d[2], d[3], d[4]), c(d[5], d[6], d[7], d[8]));
        }
        return null;
    }

    return { render: render, parseGps: parseGps, inSouthernAfrica: inSouthernAfrica };
})();
