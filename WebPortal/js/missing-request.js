/**
 * "Something missing?" (23 Dec 2026). The button in the sidebar footer (#macMissingBtn, index.html)
 * lets anyone say what the system lacks, from whatever screen they are on. The note goes to
 * submit_feedback_request (migration 20261223120000): it is stored with who sent it and from which
 * screen, the super_user role (CustomApp) gets a notification, and the owner sees it on the Team board.
 * Hidden while someone previews another person (View as), because nothing saves then.
 */
var MacMissingRequest = (function () {
    'use strict';

    function currentRoute() {
        try { return sessionStorage.getItem('lastActivePage') || ''; } catch (e) { return ''; }
    }
    function currentTitle() {
        var h = document.querySelector('#content-area h1');
        return h ? (h.textContent || '').trim().slice(0, 200) : '';
    }
    function toast(msg, type) {
        if (typeof _common !== 'undefined' && _common.showToastMessage) _common.showToastMessage(msg, type || 'info');
    }

    async function send(message) {
        var res = await dataFunctions.callFunction('submit_feedback_request', {
            p_user_id: Session.getUserId(), p_message: message, p_route: currentRoute() || null, p_page_title: currentTitle() || null
        }, null, { useCache: false });
        var b = res && res.data !== undefined ? res.data : res;
        if (!b || b.success === false) throw new Error((b && b.error) || 'It did not send. Try again.');
        return b;
    }

    async function open() {
        if (typeof Swal === 'undefined') return;
        var page = currentTitle();
        var res = await Swal.fire({
            title: 'Something missing?',
            html: '<p class="small text-muted mb-2">Tell us what you need that the system does not do yet. ' +
                'It goes straight to the CustomApp team' + (page ? ', with a note that you were on <strong></strong>' : '') + '.</p>',
            input: 'textarea',
            inputLabel: 'What is missing?',
            inputPlaceholder: 'For example: I need to see last month\'s dispatches per customer on one page.',
            inputAttributes: { maxlength: '2000', 'aria-label': 'What is missing?', id: 'macMissingText' },
            showCancelButton: true,
            confirmButtonText: 'Send',
            showLoaderOnConfirm: true,
            didOpen: function () {
                var s = Swal.getHtmlContainer() && Swal.getHtmlContainer().querySelector('strong');
                if (s) s.textContent = page;   // text only, never markup
            },
            inputValidator: function (v) { return v && v.trim() ? null : 'Write what is missing first.'; },
            preConfirm: function (v) {
                return send(v.trim()).catch(function (e) { Swal.showValidationMessage((e && e.message) || 'It did not send. Try again.'); });
            },
            allowOutsideClick: function () { return !Swal.isLoading(); }
        });
        if (res.isConfirmed) toast('Thanks. The CustomApp team has your note.', 'success');
    }

    function mount() {
        var btn = document.getElementById('macMissingBtn');
        if (!btn || btn.dataset.bound) return;
        btn.dataset.bound = '1';
        if (typeof MacViewAs !== 'undefined' && MacViewAs.active && MacViewAs.active()) {
            btn.closest('.sidebtns').hidden = true;
            return;
        }
        btn.addEventListener('click', open);
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();

    return { open: open };
})();
