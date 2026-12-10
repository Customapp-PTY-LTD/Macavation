/**
 * Supplier map on a real map (Leaflet), modelled on FruitLive's field outline map
 * (FruitLive admin-portal/js/field-map.js: Leaflet + OpenStreetMap + Geoman polygon drawing).
 *
 *   MacFarmMap.render(el, {
 *       key: 'suppliers',                          // remembers view and base layer per screen
 *       pins: [{ id, lat, lng, exact, kind: 'a'|'b'|'c', value, title, lines: [..], boundary }],
 *       unplaced: [{ id, title, sub }],            // suppliers with no pin and no known town
 *       regions: [[key, name, latMin, latMax, lngMin, lngMax], ...],   // "jump to" chips
 *       canEdit: bool,                             // place, move, remove pins; draw outlines
 *       onOpen: function (id) {},
 *       onSavePin: async function (id, lat, lng) { return true },          // lat = lng = null clears
 *       onSaveBoundary: async function (id, geometry) { return true },     // null clears; omit = no outlines
 *       words: { one: 'supplier', all: 'All suppliers', where: 'farms' },  // wording for another screen
 *       world: false, home: { lat, lng, label },   // world view; arcs from home to every pin
 *       base: 'sat' | 'map'                        // default base layer
 *   })
 * A pin with locked: true can be opened but not moved or removed (no contact record to save to).
 *
 * Leaflet 1.9.4 and Geoman free 2.18.3 (the versions FruitLive uses) load on first use from
 * jsDelivr with Subresource Integrity, so the router config needs no CDN entries.
 * Tiles: OpenStreetMap (Map) and Esri World Imagery with Esri place labels (Satellite).
 * Every name and line from data goes in as text (textContent / esc), never as markup.
 */
var MacFarmMap = (function () {
    'use strict';

    var CDN = 'https://cdn.jsdelivr.net/npm/';
    var ASSETS = [
        ['css', CDN + 'leaflet@1.9.4/dist/leaflet.css', 'sha384-sHL9NAb7lN7rfvG5lfHpm643Xkcjzp4jFvuavGOndn6pjVqS6ny56CAt3nsEVT4H'],
        ['css', CDN + '@geoman-io/leaflet-geoman-free@2.18.3/dist/leaflet-geoman.css', 'sha384-gSVA7ZQriVGEfOMW54uY96acRPyZy0cleKq9KVWNxYYR+GWzYmr/o51k9iA5pfQA'],
        ['js', CDN + 'leaflet@1.9.4/dist/leaflet.js', 'sha384-cxOPjt7s7Iz04uaHJceBmS+qpjv2JkIHNVcuOrM+YHwZOmJGBXI00mdUXEq65HTH'],
        ['js', CDN + '@geoman-io/leaflet-geoman-free@2.18.3/dist/leaflet-geoman.min.js', 'sha384-poTDWI/tmUEt0KLQICK55no+TBavCdngfb6kTay+hdEmU0SkVrXiYpu8OBDmAHf3']
    ];
    var SA = [[-34.9, 16.4], [-22.1, 32.9]];
    var views = {};          // key -> { c: [lat, lng], z, base }
    var active = {};         // key -> the live map state, so a re-render on a new element tears the old one down
    var loading = null;

    function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
    function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
    function store(k, v) { try { if (v == null) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) { return null; } return null; }

    function load() {
        if (window.L && window.L.PM) return Promise.resolve();
        if (loading) return loading;
        loading = ASSETS.reduce(function (p, a) {
            return p.then(function () {
                if (document.querySelector('[data-fm-asset="' + a[1] + '"]')) return null;
                return new Promise(function (ok, bad) {
                    var n = document.createElement(a[0] === 'css' ? 'link' : 'script');
                    if (a[0] === 'css') { n.rel = 'stylesheet'; n.href = a[1]; } else { n.src = a[1]; }
                    n.integrity = a[2]; n.crossOrigin = 'anonymous'; n.setAttribute('data-fm-asset', a[1]);
                    n.onload = ok; n.onerror = function () { bad(new Error('Could not load ' + a[1])); };
                    document.head.appendChild(n);
                });
            });
        }, Promise.resolve()).catch(function (e) { loading = null; throw e; });
        return loading;
    }

    // ------------------------------------------------------------------ geometry

    function rad(d) { return d * Math.PI / 180; }
    function ringArea(r) {
        var a = 0, n = r.length;
        if (n < 3) return 0;
        for (var i = 0; i < n; i++) {
            var p1 = r[i], p2 = r[(i + 1) % n], p3 = r[(i + 2) % n];
            a += (rad(p3[0]) - rad(p1[0])) * Math.sin(rad(p2[1]));
        }
        return Math.abs(a * 6378137 * 6378137 / 2);
    }
    /** Hectares of a GeoJSON Polygon or MultiPolygon (holes taken off). */
    function hectares(g) {
        if (!g || !g.coordinates) return 0;
        var polys = g.type === 'MultiPolygon' ? g.coordinates : [g.coordinates];
        return polys.reduce(function (t, p) {
            return t + (p || []).reduce(function (s, ring, i) { return s + (i ? -1 : 1) * ringArea(ring || []); }, 0);
        }, 0) / 10000;
    }
    function validGeom(g) {
        return !!(g && (g.type === 'Polygon' || g.type === 'MultiPolygon') && Array.isArray(g.coordinates) && g.coordinates.length);
    }
    function haText(ha) { return (ha >= 100 ? Math.round(ha).toLocaleString('en-ZA') : ha.toFixed(1)) + ' ha'; }

    // ------------------------------------------------------------------ render

    async function render(host, opts) {
        if (!host) return;
        if (active[opts.key || 'map']) teardown(active[opts.key || 'map']);
        if (host._fm) teardown(host._fm);
        var st = {
            key: opts.key || 'map', pins: (opts.pins || []).filter(function (p) { return isFinite(p.lat) && isFinite(p.lng); }),
            unplaced: opts.unplaced || [], regions: opts.regions || [], canEdit: !!opts.canEdit,
            onOpen: opts.onOpen, onSavePin: opts.onSavePin, onSaveBoundary: opts.onSaveBoundary,
            markers: {}, farms: {}, mode: null, moveAll: false, world: !!opts.world, home: opts.home || null, defBase: opts.base || 'sat',
            words: Object.assign({ one: 'supplier', all: 'All suppliers', where: 'farms' }, opts.words || {})
        };
        st.words.One = st.words.one.charAt(0).toUpperCase() + st.words.one.slice(1);
        st.byId = {};
        st.pins.forEach(function (p) { st.byId[p.id] = p; });
        host._fm = st;
        active[st.key] = st;
        st.host = host;
        host.innerHTML = '<div class="fm-wrap"><div class="fm-loading"><i class="fas fa-spinner fa-spin me-2"></i>Loading the map&hellip;</div></div>';
        try { await load(); }
        catch (e) {
            host.innerHTML = '<div class="alert alert-warning small mb-0">The map could not load (no connection to the map service). The table below still works.</div>';
            return;
        }
        if (host._fm !== st) return;            // a newer render started while loading
        build(st);
    }

    function teardown(st) {
        if (st.keyHandler) document.removeEventListener('keydown', st.keyHandler);
        if (st.map) {
            var c = st.map.getCenter();
            views[st.key] = { c: [c.lat, c.lng], z: st.map.getZoom(), base: st.base };
            try { st.map.remove(); } catch (e) { /* already gone */ }
        }
        st.map = null;
    }

    function build(st) {
        var host = st.host, L = window.L;
        var regions = st.regions.map(function (r) { return '<button type="button" class="fm-chip" data-fmreg="' + esc(r[0]) + '">' + esc(r[1]) + '</button>'; }).join('');
        var saved = views[st.key] || {};
        st.base = saved.base || store('mac.map.' + st.key + '.base') || st.defBase;
        host.innerHTML = '<div class="fm-wrap">' +
            '<div class="fm-bar">' +
            '<div class="fm-chips" role="group" aria-label="Jump to a region"><button type="button" class="fm-chip" data-fmreg="*">' + esc(st.words.all) + '</button>' + regions + '</div>' +
            '<div class="fm-tools">' +
            (st.canEdit ? '<button type="button" class="fm-tool" data-fmt="place"' + (st.unplaced.length ? '' : ' disabled') + '><i class="fas fa-map-pin"></i>Place ' + esc(st.words.one) +
                (st.unplaced.length ? '<span class="fm-count">' + st.unplaced.length + '</span>' : '') + '</button>' +
                '<button type="button" class="fm-tool" data-fmt="move" aria-pressed="false"><i class="fas fa-up-down-left-right"></i>Move pins</button>' : '') +
            '<div class="fm-seg" role="group" aria-label="Base map"><button type="button" data-fmbase="sat">Satellite</button><button type="button" data-fmbase="map">Map</button></div>' +
            '</div></div>' +
            '<div class="fm-stage"><div class="fm-map" role="application" aria-label="' + esc(st.words.One) + ' map"></div>' +
            '<div class="fm-banner" hidden></div>' +
            '<aside class="fm-drawer" hidden aria-label="Not on the map yet"><div class="fm-drawer-head"><strong>Place a ' + esc(st.words.one) + '</strong>' +
            '<button type="button" class="fm-x" data-fmt="close" aria-label="Close">&times;</button></div>' +
            '<input type="search" class="form-control form-control-sm" placeholder="Search" aria-label="Search">' +
            '<div class="fm-drawer-hint">Pick one, then click where it is on the map.</div><div class="fm-list"></div></aside>' +
            '</div></div>';
        st.wrap = host.querySelector('.fm-wrap');
        st.banner = host.querySelector('.fm-banner');
        st.drawer = host.querySelector('.fm-drawer');

        var map = st.map = L.map(host.querySelector('.fm-map'), { zoomControl: false, worldCopyJump: true, zoomSnap: 0.5 });
        L.control.zoom({ position: 'topright' }).addTo(map);
        L.control.scale({ imperial: false, position: 'bottomleft' }).addTo(map);
        st.layers = {
            map: L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, className: 'fm-tiles-map',
                attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors' }),
            sat: L.layerGroup([
                L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, maxNativeZoom: 18,
                    attribution: 'Imagery &copy; Esri, Maxar, Earthstar Geographics' }),
                L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, maxNativeZoom: 18, opacity: 0.9 })
            ])
        };
        setBase(st, st.base);
        st.farmLayer = L.featureGroup().addTo(map);
        st.pinLayer = L.featureGroup().addTo(map);
        if (map.pm) map.pm.setGlobalOptions({ allowSelfIntersection: false, snappable: true, templineStyle: { className: 'fm-draw' }, hintlineStyle: { className: 'fm-draw fm-hint' }, pathOptions: { className: 'fm-farm fm-k-a fm-editing' } });

        drawFarms(st);
        drawPins(st);
        if (saved.c) map.setView(saved.c, saved.z);
        else fitAll(st, false);

        // Toolbar
        st.wrap.querySelector('.fm-bar').addEventListener('click', function (e) {
            var b = e.target.closest('button');
            if (!b) return;
            if (b.hasAttribute('data-fmbase')) { setBase(st, b.getAttribute('data-fmbase')); return; }
            if (b.hasAttribute('data-fmreg')) {
                var k = b.getAttribute('data-fmreg');
                if (k === '*') { fitAll(st, true); return; }
                var R = st.regions.filter(function (r) { return r[0] === k; })[0];
                if (R) map.flyToBounds([[R[2], R[4]], [R[3], R[5]]], { padding: [20, 20], duration: 0.9 });
                return;
            }
            var t = b.getAttribute('data-fmt');
            if (t === 'place') openDrawer(st);
            if (t === 'move') setMoveAll(st, !st.moveAll);
        });
        st.drawer.addEventListener('click', function (e) {
            var b = e.target.closest('button');
            if (!b) return;
            if (b.getAttribute('data-fmt') === 'close') { closeDrawer(st); return; }
            var id = b.getAttribute('data-fmplace');
            if (id) startPlace(st, id);
        });
        st.drawer.querySelector('input').addEventListener('input', function () { fillDrawer(st, this.value); });
        map.on('moveend', function () { var c = map.getCenter(); views[st.key] = { c: [c.lat, c.lng], z: map.getZoom(), base: st.base }; });
        map.on('click', function (e) { if (st.mode && st.mode.kind === 'place') finishPlace(st, e.latlng); });
        st.keyHandler = function (e) { if (e.key === 'Escape' && st.mode) cancelMode(st); };
        document.addEventListener('keydown', st.keyHandler);
        setTimeout(function () { if (st.map) st.map.invalidateSize(); }, 150);
    }

    function setBase(st, b) {
        b = b === 'map' ? 'map' : 'sat';
        var other = b === 'map' ? 'sat' : 'map';
        if (st.map.hasLayer(st.layers[other])) st.map.removeLayer(st.layers[other]);
        if (!st.map.hasLayer(st.layers[b])) st.layers[b].addTo(st.map);
        st.base = b;
        store('mac.map.' + st.key + '.base', b);
        st.wrap.classList.toggle('fm-on-sat', b === 'sat');
        st.wrap.querySelectorAll('[data-fmbase]').forEach(function (x) {
            var on = x.getAttribute('data-fmbase') === b;
            x.classList.toggle('active', on); x.setAttribute('aria-pressed', String(on));
        });
    }

    function fitAll(st, animate) {
        var pts = st.pins.map(function (p) { return [p.lat, p.lng]; });
        Object.keys(st.farms).forEach(function (id) { var b = st.farms[id].getBounds(); pts.push([b.getSouth(), b.getWest()], [b.getNorth(), b.getEast()]); });
        var b = pts.length ? window.L.latLngBounds(pts) : window.L.latLngBounds(st.world ? [[-45, -120], [65, 150]] : SA);
        if (st.world && st.home) b.extend([st.home.lat, st.home.lng]);
        if (pts.length === 1) b = b.pad(2);
        var mz = st.world ? 5 : 13;
        if (animate) st.map.flyToBounds(b, { padding: [30, 30], maxZoom: mz, duration: 0.9 });
        else st.map.fitBounds(b, { padding: [30, 30], maxZoom: mz });
    }

    // ------------------------------------------------------------------ pins and outlines

    function radius(st, p) {
        var maxV = st.maxV || 1, v = Math.max(0, Number(p.value) || 0);
        return Math.round(9 + 15 * Math.sqrt(v / maxV));
    }

    function drawPins(st) {
        var L = window.L;
        st.pinLayer.clearLayers();
        st.markers = {};
        if (st.arcLayer) { st.map.removeLayer(st.arcLayer); st.arcLayer = null; }
        drawArcs(st);
        st.maxV = Math.max.apply(null, [1].concat(st.pins.map(function (p) { return Number(p.value) || 0; })));
        var top = st.pins.filter(function (p) { return (Number(p.value) || 0) > 0; })
            .sort(function (a, b) { return b.value - a.value; }).slice(0, 3).map(function (p) { return p.id; });
        st.pins.slice().sort(function (a, b) { return (b.value || 0) - (a.value || 0); }).forEach(function (p, i) {
            var s = radius(st, p) * 2;
            var icon = L.divIcon({
                className: 'fm-pin fm-k-' + (p.kind || 'a') + (p.exact ? '' : ' fm-approx') + (top.indexOf(p.id) !== -1 ? ' fm-top' : ''),
                html: '<span class="fm-dot" style="animation-delay:' + Math.min(800, i * 15) + 'ms"></span>', iconSize: [s, s], iconAnchor: [s / 2, s / 2]
            });
            var m = L.marker([p.lat, p.lng], { icon: icon, keyboard: true, title: p.title || '', riseOnHover: true, draggable: false, autoPan: true });
            m.bindTooltip(esc(p.title) + (p.lines && p.lines[0] ? '<br><span class="fm-tip-sub">' + esc(p.lines[0]) + '</span>' : ''),
                { direction: 'top', offset: [0, -s / 2], className: 'fm-tip', opacity: 1 });
            m.bindPopup(function () { return popup(st, p.id); }, { className: 'fm-pop', maxWidth: 300, minWidth: 230, autoPanPadding: [40, 40] });
            m.on('dragstart', function () { m.closeTooltip(); m._fmFrom = m.getLatLng(); });
            m.on('dragend', function () { movedPin(st, p.id, m._fmFrom, m.getLatLng()); });
            m.addTo(st.pinLayer);
            if (st.moveAll && m.dragging && !p.locked) m.dragging.enable();
            st.markers[p.id] = m;
        });
    }

    function drawFarms(st) {
        var L = window.L;
        st.farmLayer.clearLayers();
        st.farms = {};
        st.pins.forEach(function (p) {
            if (!validGeom(p.boundary)) return;
            var g = L.geoJSON({ type: 'Feature', properties: {}, geometry: p.boundary }, {
                style: function () { return { className: 'fm-farm fm-k-' + (p.kind || 'a'), weight: 2 }; }, pmIgnore: false
            });
            g.on('click', function (e) { var m = st.markers[p.id]; if (m) { L.DomEvent.stop(e); m.openPopup(); } });
            g.bindTooltip(esc(p.title) + '<br><span class="fm-tip-sub">' + esc(haText(hectares(p.boundary))) + '</span>', { sticky: true, className: 'fm-tip', opacity: 1 });
            g.addTo(st.farmLayer);
            st.farms[p.id] = g;
        });
    }

    /** World view: a bowed line from home to every pin, like a shipping route. */
    function drawArcs(st) {
        var L = window.L, h = st.home;
        if (!st.world || !h || !isFinite(h.lat) || !isFinite(h.lng)) return;
        st.arcLayer = L.layerGroup().addTo(st.map);
        st.pins.forEach(function (p) {
            var dx = p.lng - h.lng, dy = p.lat - h.lat, len = Math.sqrt(dx * dx + dy * dy);
            if (len < 1) return;
            var bow = Math.min(0.4, 0.15 + len / 700) * len, nx = -dy / len, ny = dx / len;
            if (ny < 0) { nx = -nx; ny = -ny; }                      // bow towards the north
            var cx = h.lng + dx / 2 + nx * bow, cy = h.lat + dy / 2 + ny * bow, pts = [];
            for (var i = 0; i <= 40; i++) {
                var t = i / 40, a = (1 - t) * (1 - t), b = 2 * (1 - t) * t, c = t * t;
                pts.push([a * h.lat + b * cy + c * p.lat, a * h.lng + b * cx + c * p.lng]);
            }
            L.polyline(pts, { className: 'fm-arc fm-k-' + (p.kind || 'a'), interactive: false, weight: 2 }).addTo(st.arcLayer);
        });
        L.marker([h.lat, h.lng], { interactive: false, keyboard: false,
            icon: L.divIcon({ className: 'fm-home', html: '<span class="fm-home-mark"></span>' + (h.label ? '<span class="fm-home-label">' + esc(h.label) + '</span>' : ''), iconSize: [16, 16], iconAnchor: [8, 8] }) })
            .addTo(st.arcLayer);
    }

    function popup(st, id) {
        var p = st.byId[id], box = el('div', 'fm-card fm-k-' + (p.kind || 'a'));
        box.appendChild(el('div', 'fm-card-title', p.title || ''));
        (p.lines || []).forEach(function (l) { box.appendChild(el('div', 'fm-card-line', l)); });
        var meta = el('div', 'fm-card-meta');
        meta.appendChild(el('span', p.exact ? 'fm-tag fm-tag-ok' : 'fm-tag', p.exact ? 'GPS pin' : (st.world ? 'Placed by country' : 'Placed by town')));
        if (!st.onSaveBoundary) { /* no outlines on this screen */ }
        else if (validGeom(p.boundary)) meta.appendChild(el('span', 'fm-tag fm-tag-ok', 'Farm outline · ' + haText(hectares(p.boundary))));
        else meta.appendChild(el('span', 'fm-tag', 'No farm outline'));
        box.appendChild(meta);
        var acts = el('div', 'fm-card-acts');
        function act(label, icon, fn, cls) {
            var b = el('button', 'btn btn-sm ' + (cls || 'btn-outline-secondary'));
            b.type = 'button';
            var i = el('i', 'fas ' + icon + ' me-1'); b.appendChild(i); b.appendChild(document.createTextNode(label));
            b.addEventListener('click', function (e) { e.preventDefault(); st.map.closePopup(); fn(); });
            acts.appendChild(b);
        }
        if (st.onOpen) act('Open ' + st.words.one, 'fa-arrow-up-right-from-square', function () { st.onOpen(id); }, 'btn-primary');
        if (st.canEdit && !p.locked) {
            act(p.exact ? 'Move pin' : 'Set exact spot', 'fa-up-down-left-right', function () { startMove(st, id); });
            if (st.map.pm && st.onSaveBoundary) {
                if (validGeom(p.boundary)) {
                    act('Edit outline', 'fa-draw-polygon', function () { startEditOutline(st, id); });
                    act('Remove outline', 'fa-eraser', function () { removeOutline(st, id); }, 'btn-outline-danger');
                } else act('Draw farm outline', 'fa-draw-polygon', function () { startDrawOutline(st, id); });
            }
            if (p.exact) act('Remove pin', 'fa-trash-can', function () { removePin(st, id); }, 'btn-outline-danger');
        }
        box.appendChild(acts);
        return box;
    }

    // ------------------------------------------------------------------ banner (mode + undo)

    function banner(st, text, buttons, tone) {
        var b = st.banner;
        clearTimeout(st.bannerT);
        b.textContent = '';
        b.className = 'fm-banner' + (tone ? ' fm-banner-' + tone : '');
        b.appendChild(el('span', 'fm-banner-text', text));
        (buttons || []).forEach(function (x) {
            var btn = el('button', 'btn btn-sm ' + (x.primary ? 'btn-primary' : 'btn-light'), x.label);
            btn.type = 'button';
            btn.addEventListener('click', x.fn);
            b.appendChild(btn);
        });
        b.hidden = false;
    }
    function hideBanner(st) { if (st.banner) st.banner.hidden = true; }
    function flash(st, text, undo) {
        banner(st, text, undo ? [{ label: 'Undo', fn: function () { hideBanner(st); undo(); } }] : [], 'ok');
        st.bannerT = setTimeout(function () { hideBanner(st); }, 7000);
    }
    function fail(st, text) {
        banner(st, text || 'That did not save. Try again.', [{ label: 'OK', fn: function () { hideBanner(st); } }], 'bad');
    }

    function cancelMode(st) {
        var m = st.mode;
        st.mode = null;
        st.wrap.classList.remove('fm-placing', 'fm-drawing');
        if (!m) return;
        if (m.kind === 'move') {
            var mk = st.markers[m.id];
            if (mk) { if (!st.moveAll && mk.dragging) mk.dragging.disable(); if (m.from) mk.setLatLng(m.from); }
        }
        if ((m.kind === 'draw' || m.kind === 'edit') && st.map.pm) {
            st.map.pm.disableDraw();
            if (m.layer && m.layer.pm) m.layer.pm.disable();
            if (m.kind === 'draw' && m.created) st.map.removeLayer(m.created);
            st.map.off('pm:create', m.onCreate);
            drawFarms(st);
        }
        hideBanner(st);
    }

    // ------------------------------------------------------------------ place

    function openDrawer(st) {
        cancelMode(st);
        st.drawer.hidden = false;
        fillDrawer(st, '');
        var i = st.drawer.querySelector('input'); i.value = ''; i.focus();
    }
    function closeDrawer(st) { st.drawer.hidden = true; }
    function fillDrawer(st, q) {
        q = String(q || '').trim().toLowerCase();
        var list = st.unplaced.filter(function (u) { return !q || (u.title + ' ' + (u.sub || '')).toLowerCase().indexOf(q) !== -1; });
        var box = st.drawer.querySelector('.fm-list');
        box.textContent = '';
        if (!list.length) { box.appendChild(el('div', 'fm-empty', q ? 'No supplier matches.' : 'Every supplier is on the map.')); return; }
        list.slice(0, 200).forEach(function (u) {
            var b = el('button', 'fm-item');
            b.type = 'button'; b.setAttribute('data-fmplace', u.id);
            b.appendChild(el('span', 'fm-item-name', u.title));
            if (u.sub) b.appendChild(el('span', 'fm-item-sub', u.sub));
            box.appendChild(b);
        });
    }
    function startPlace(st, id) {
        var u = st.unplaced.filter(function (x) { return x.id === id; })[0];
        if (!u) return;
        closeDrawer(st);
        cancelMode(st);
        st.mode = { kind: 'place', id: id, title: u.title, pinKind: u.kind || 'a' };
        st.wrap.classList.add('fm-placing');
        banner(st, 'Click the map where ' + u.title + ' ' + (st.words.where === 'farms' ? 'farms. Switch to Satellite and zoom in to find the farm.' : 'is. Zoom in to put the pin on the right spot.'), [{ label: 'Cancel', fn: function () { cancelMode(st); } }]);
    }
    async function finishPlace(st, ll) {
        var m = st.mode;
        st.mode = null;
        st.wrap.classList.remove('fm-placing');
        banner(st, 'Saving ' + m.title + '…', []);
        var ok = await safe(st.onSavePin, m.id, round6(ll.lat), round6(ll.lng));
        if (!ok) { fail(st, 'Could not save the pin for ' + m.title + '.'); return; }
        st.unplaced = st.unplaced.filter(function (x) { return x.id !== m.id; });
        var p = { id: m.id, lat: ll.lat, lng: ll.lng, exact: true, kind: m.pinKind, value: 0, title: m.title, lines: ['No deliveries in the period'] };
        st.pins.push(p); st.byId[p.id] = p;
        drawPins(st);
        updatePlaceCount(st);
        flash(st, m.title + ' is on the map.', async function () {
            if (await safe(st.onSavePin, m.id, null, null)) {
                st.pins = st.pins.filter(function (x) { return x.id !== m.id; }); delete st.byId[m.id];
                st.unplaced.push({ id: m.id, title: m.title, kind: m.pinKind, sub: '' });
                drawPins(st); updatePlaceCount(st);
            }
        });
    }
    function updatePlaceCount(st) {
        var b = st.wrap.querySelector('[data-fmt="place"]');
        if (!b) return;
        var c = b.querySelector('.fm-count');
        if (c) c.textContent = st.unplaced.length;
        b.disabled = !st.unplaced.length;
        if (!st.unplaced.length && c) c.remove();
    }

    // ------------------------------------------------------------------ move / remove pin

    function setMoveAll(st, on) {
        cancelMode(st);
        st.moveAll = on;
        var b = st.wrap.querySelector('[data-fmt="move"]');
        if (b) { b.classList.toggle('active', on); b.setAttribute('aria-pressed', String(on)); }
        st.wrap.classList.toggle('fm-moving', on);
        Object.keys(st.markers).forEach(function (id) { var d = st.markers[id].dragging; if (d && !st.byId[id].locked) { if (on) d.enable(); else d.disable(); } });
        if (on) banner(st, 'Drag any pin to ' + (st.words.where === 'farms' ? 'its farm' : 'the right spot') + '. Each move saves straight away and can be undone.', [{ label: 'Done', primary: true, fn: function () { setMoveAll(st, false); } }]);
        else hideBanner(st);
    }
    function startMove(st, id) {
        cancelMode(st);
        var mk = st.markers[id];
        if (!mk || !mk.dragging) return;
        st.mode = { kind: 'move', id: id, from: mk.getLatLng() };
        mk.dragging.enable();
        banner(st, 'Drag ' + (st.byId[id].title || 'the pin') + ' to the right spot.', [{ label: 'Cancel', fn: function () { cancelMode(st); } }]);
    }
    async function movedPin(st, id, from, to) {
        var p = st.byId[id], mk = st.markers[id];
        if (st.mode && st.mode.kind === 'move' && st.mode.id === id) { st.mode = null; if (!st.moveAll && mk.dragging) mk.dragging.disable(); }
        var ok = await safe(st.onSavePin, id, round6(to.lat), round6(to.lng));
        if (!ok) { mk.setLatLng(from); fail(st, 'Could not move ' + p.title + '.'); return; }
        var was = { lat: p.lat, lng: p.lng, exact: p.exact };
        p.lat = to.lat; p.lng = to.lng; p.exact = true;
        mk.getElement() && mk.getElement().classList.remove('fm-approx');
        flash(st, 'Moved ' + p.title + '.', async function () {
            // A town-placed pin had no saved position, so undo clears the GPS pin again.
            var back = was.exact ? await safe(st.onSavePin, id, round6(was.lat), round6(was.lng)) : await safe(st.onSavePin, id, null, null);
            if (back) { p.lat = was.lat; p.lng = was.lng; p.exact = was.exact; drawPins(st); }
        });
    }
    async function removePin(st, id) {
        var p = st.byId[id], was = { lat: p.lat, lng: p.lng };
        if (!(await safe(st.onSavePin, id, null, null))) { fail(st, 'Could not remove the pin.'); return; }
        st.pins = st.pins.filter(function (x) { return x.id !== id; });
        delete st.byId[id];
        drawPins(st);
        flash(st, 'Removed the pin for ' + p.title + '.', async function () {
            if (await safe(st.onSavePin, id, round6(was.lat), round6(was.lng))) { st.pins.push(p); st.byId[id] = p; drawPins(st); }
        });
    }

    // ------------------------------------------------------------------ farm outlines

    function startDrawOutline(st, id) {
        cancelMode(st);
        var p = st.byId[id], map = st.map;
        if (map.getZoom() < 13) map.setView([p.lat, p.lng], 15);
        if (st.base !== 'sat') setBase(st, 'sat');
        var mode = st.mode = { kind: 'draw', id: id };
        st.wrap.classList.add('fm-drawing');
        mode.onCreate = async function (e) {
            map.off('pm:create', mode.onCreate);
            mode.created = e.layer;
            var g = e.layer.toGeoJSON().geometry;
            banner(st, 'Saving the outline (' + haText(hectares(g)) + ')…', []);
            var ok = await safe(st.onSaveBoundary, id, g);
            map.removeLayer(e.layer);
            st.mode = null; st.wrap.classList.remove('fm-drawing');
            if (!ok) { fail(st, 'Could not save the outline.'); return; }
            p.boundary = g;
            drawFarms(st);
            flash(st, p.title + ': farm outline saved, ' + haText(hectares(g)) + '.', async function () {
                if (await safe(st.onSaveBoundary, id, null)) { p.boundary = null; drawFarms(st); }
            });
        };
        map.on('pm:create', mode.onCreate);
        map.pm.enableDraw('Polygon', { pathOptions: { className: 'fm-farm fm-k-' + (p.kind || 'a') + ' fm-editing' } });
        banner(st, 'Click around the edge of ' + p.title + '\'s farm. Click the first point to finish.', [{ label: 'Cancel', fn: function () { cancelMode(st); } }]);
    }
    function startEditOutline(st, id) {
        cancelMode(st);
        var p = st.byId[id], g = st.farms[id];
        if (!g) return;
        var layer = g.getLayers()[0];
        if (!layer || !layer.pm) return;
        st.map.flyToBounds(g.getBounds(), { padding: [40, 40], maxZoom: 17, duration: 0.6 });
        st.mode = { kind: 'edit', id: id, layer: layer };
        st.wrap.classList.add('fm-drawing');
        layer.pm.enable({ allowSelfIntersection: false });
        banner(st, 'Drag the corners. Click a midpoint to add a corner, right-click a corner to remove it.', [
            { label: 'Save outline', primary: true, fn: async function () {
                var ng = layer.toGeoJSON().geometry, old = p.boundary;
                layer.pm.disable(); st.mode = null; st.wrap.classList.remove('fm-drawing');
                banner(st, 'Saving…', []);
                if (!(await safe(st.onSaveBoundary, id, ng))) { drawFarms(st); fail(st, 'Could not save the outline.'); return; }
                p.boundary = ng; drawFarms(st);
                flash(st, 'Outline saved, ' + haText(hectares(ng)) + '.', async function () {
                    if (await safe(st.onSaveBoundary, id, old)) { p.boundary = old; drawFarms(st); }
                });
            } },
            { label: 'Cancel', fn: function () { cancelMode(st); } }
        ]);
    }
    async function removeOutline(st, id) {
        var p = st.byId[id], old = p.boundary;
        if (!(await safe(st.onSaveBoundary, id, null))) { fail(st, 'Could not remove the outline.'); return; }
        p.boundary = null; drawFarms(st);
        flash(st, 'Removed the outline of ' + p.title + '.', async function () {
            if (await safe(st.onSaveBoundary, id, old)) { p.boundary = old; drawFarms(st); }
        });
    }

    function round6(n) { return Math.round(n * 1e6) / 1e6; }
    async function safe(fn) {
        if (typeof fn !== 'function') return false;
        try { return (await fn.apply(null, Array.prototype.slice.call(arguments, 1))) !== false; }
        catch (e) { return false; }
    }

    return { render: render, hectares: hectares };
})();
