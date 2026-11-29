/**
 * MacPageHead - one page head for the kernel and oil processing screens, laid out like Mike's
 * MacView (pageHead): a group eyebrow, the title, one line saying what the page is for, and the
 * page's buttons on the right, bottom-aligned (Henry, 29 Nov 2026: "the kernel pipeline modules
 * don't align - look at how Mike's one does it").
 *
 * Names follow MacView's menu: both pipelines read Receiving, Stockholding, Production/Pressing,
 * Finished goods, (Shell,) Sales - no step numbers. PAGES is the single list: the sidebar labels in
 * index.html and role-menu-config.js use the same words.
 *
 * The module HTML is left as it is. After a module loads, the router calls apply(route): it moves
 * the module's own h1, subtitle and buttons into the standard head (ids kept, so module code that
 * sets the subtitle or binds the buttons keeps working) and drops the old wrapper once empty.
 * Safe to call twice. Text is set with textContent only.
 */
var MacPageHead = (function () {
    'use strict';

    var K = 'Kernel processing', O = 'Oil processing';
    var PAGES = {
        'batch-journey': [K, 'Batch overview', 'Every batch and the stage it is at. Search a batch, see its stages, or trace any code back to the supplier and on to the customer.'],
        'grower-intake-grid': [K, 'Receiving', 'Every nut-in-shell delivery into the kernel plant: supplier, bags and weight, transport, documents and where it is stored. Each delivery is a traceable batch.'],
        'silo-allocation-grid': [K, 'Stockholding', 'Where each lot is held in the drying silos, how full each silo is, weeks of nuts on hand, and when each silo was cracked.'],
        'kernel-production-grid': [K, 'Production', 'Cracking, washing, sorting and packing per batch, from ready to crack through to finished stock.'],
        'stock-management-kernel': [K, 'Finished goods', 'Kernel stock on hand by style and batch, with best-before, quality and value.'],
        'shell': [K, 'Shell', 'Shell is weighed bag by bag on the cracking sheet. It is a finished by-product and is sold per bag from here, oldest bags first.'],
        'kernel-dispatch-grid': [K, 'Sales', 'Kernel orders to customers: pick the stock, confirm the prices, load the truck and send the invoice.'],
        'supplier-intake-grid': [O, 'Receiving', 'Raw material coming into the oil plant: crude and food grade kernel, kernel dust and cracker dust, kept separate from kernel receiving.'],
        'oil-raw-materials': [O, 'Stockholding', 'Raw material held for the oil plant: stock levels, weeks of cover, the month-end count and the daily recipe.'],
        'oil-production-grid': [O, 'Pressing', 'Oil pressing, from raw material in to oil, cake and protein powder out, against target.'],
        'stock-management-oil': [O, 'Finished goods', 'Oil-plant products ready for sale: oil and protein lots with grade, FFA, best-before and certificates.'],
        'oil-dispatch-grid': [O, 'Sales', 'Oil, protein and cake orders to customers.']
    };

    function el(tag, cls, text) {
        var e = document.createElement(tag);
        if (cls) e.className = cls;
        if (text != null) e.textContent = text;
        return e;
    }

    function isEmpty(node) {
        if (!node) return true;
        if ((node.textContent || '').trim()) return false;
        return !node.querySelector('input, select, textarea, button, a, img, svg, [id]');
    }

    function sub(route) { return PAGES[route] ? PAGES[route][2] : null; }
    function title(route) { return PAGES[route] ? PAGES[route][1] : null; }

    function apply(route) {
        var p = PAGES[route];
        if (!p) return;
        var root = document.querySelector('#content-area .module-content');
        if (!root) return;

        var head = root.querySelector(':scope > .mac-page-head');
        if (head) {   // already applied: just make sure the words are right (a module may have reset them)
            var h = head.querySelector('h1'), s = head.querySelector('.mac-page-sub'), e = head.querySelector('.mac-eyebrow');
            if (h) h.textContent = p[1];
            if (s) s.textContent = p[2];
            if (e) e.textContent = p[0];
            return;
        }

        var h1 = root.querySelector('h1');
        if (!h1) return;
        var top = h1;
        while (top.parentElement && top.parentElement !== root) top = top.parentElement;
        if (top.parentElement !== root) return;

        head = el('div', 'mac-page-head');
        root.insertBefore(head, top);

        var titleBox = el('div', 'mac-page-title');
        var actions = el('div', 'mac-page-actions');

        // The row holding the title and the buttons (inside the old header block).
        var row = null;
        if (top !== h1) {
            row = h1.parentElement;
            while (row && row !== top && !row.classList.contains('d-flex')) row = row.parentElement;
            if (row && !row.classList.contains('d-flex')) row = null;
        }

        var oldSub = top !== h1
            ? (top.querySelector('#macavationModuleJourneySubtitle, #stockManagementSubtitle') || null)
            : null;
        if (!oldSub && top !== h1) {
            var cands = top.querySelectorAll('p.text-muted, div.text-muted');
            for (var i = 0; i < cands.length; i++) {
                if (!cands[i].classList.contains('text-uppercase') && !cands[i].querySelector('button, input, select')) { oldSub = cands[i]; break; }
            }
        }
        // An old hand-made eyebrow ("Oil pipeline") or breadcrumb gives way to the standard one.
        if (top !== h1) top.querySelectorAll('.text-uppercase.small').forEach(function (x) { x.remove(); });
        root.querySelectorAll(':scope > .nss-crumb').forEach(function (x) { x.remove(); });

        if (row) {
            Array.prototype.slice.call(row.children).forEach(function (c) {
                if (c === h1 || c.contains(h1) || c === oldSub) return;
                actions.appendChild(c);
            });
        }

        h1.className = '';
        h1.textContent = p[1];
        var subEl = oldSub || el('p');
        subEl.className = 'mac-page-sub';
        subEl.textContent = p[2];

        titleBox.appendChild(el('div', 'mac-eyebrow', p[0]));
        titleBox.appendChild(h1);
        titleBox.appendChild(subEl);
        head.appendChild(titleBox);
        if (actions.children.length) {
            // The buttons keep their own classes; only the bootstrap spacing that pushed them around goes.
            actions.querySelectorAll('.btn-toolbar').forEach(function (t) {
                t.classList.remove('mb-2', 'mb-md-0', 'ms-auto', 'me-2');
            });
            head.appendChild(actions);
        }

        if (top !== h1 && isEmpty(top)) top.remove();
        compactFilters(root);
    }

    // MacView lists have ONE search line (no field labels) above the table. Our screens open with a
    // filter card of labelled fields: the first such card on the page becomes a compact line. Text and
    // select labels move into the field (placeholder / screen-reader label); date, number and tick-box
    // labels stay, because a bare date box says nothing.
    function compactFilters(root) {
        var card = null;
        var cards = root.querySelectorAll(':scope > .card, :scope .gi-main > .card, :scope > div > .card');
        for (var i = 0; i < cards.length && i < 4; i++) {
            var c = cards[i];
            if (c.querySelector('table, .kanban-board, canvas')) continue;
            if (c.querySelector('input[type="text"], input[type="search"]') && c.querySelector('label.form-label')) { card = c; break; }
        }
        if (!card || card.classList.contains('mac-filterbar')) return;
        card.classList.add('mac-filterbar');
        card.querySelectorAll('label.form-label').forEach(function (lab) {
            var id = lab.getAttribute('for');
            var f = id ? document.getElementById(id) : lab.parentElement && lab.parentElement.querySelector('input, select');
            if (!f) return;
            var t = (f.getAttribute('type') || '').toLowerCase();
            if (f.tagName === 'SELECT' || t === 'text' || t === 'search' || t === '') {
                if (f.tagName !== 'SELECT' && !f.getAttribute('placeholder')) f.setAttribute('placeholder', lab.textContent.trim());
                if (!f.getAttribute('aria-label')) f.setAttribute('aria-label', lab.textContent.trim());
                lab.classList.add('visually-hidden');
                if (f.closest('[class*="col"]')) f.closest('[class*="col"]').classList.add(t === 'text' || t === 'search' ? 'mac-fb-search' : 'mac-fb-field');
            } else {
                lab.classList.add('mac-fb-inline-label');
                if (f.closest('[class*="col"]')) f.closest('[class*="col"]').classList.add('mac-fb-field');
            }
        });
    }

    return { apply: apply, sub: sub, title: title, PAGES: PAGES };
})();
window.MacPageHead = MacPageHead;
