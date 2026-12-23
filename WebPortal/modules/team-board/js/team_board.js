/**
 * Team board (23 Dec 2026) - Mike's view of who is behind.
 *
 * One call, get_team_board(p_user_id) (migration 20261223120000), returns:
 *   people:   one row per active person (not Owner / admin / super_user) with open tasks routed to
 *             their role, how many are older than 2 days, the oldest, tasks they finished this week,
 *             the last time they were in the system (any audit row) and the last time they saved work
 *             (audit rows minus automatic ones such as stock snapshots and read receipts).
 *   requests: the "Something missing?" notes (open, and done in the last 30 days).
 * Every value from the database is escaped before it joins markup.
 */
var _teamBoard = (function () {
    'use strict';

    var LATE_DAYS = 2, QUIET_DAYS = 7;
    var data = null, open = {};

    function $(id) { return document.getElementById(id); }
    function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
    function days(iso) { return iso ? Math.floor((Date.now() - new Date(iso).getTime()) / 86400000) : null; }
    function ago(iso) {
        if (!iso) return 'Never';
        var ms = Date.now() - new Date(iso).getTime();
        var h = Math.floor(ms / 3600000);
        if (h < 1) return 'Just now';
        if (h < 24) return h + (h === 1 ? ' hour ago' : ' hours ago');
        var d = Math.floor(h / 24);
        if (d === 1) return 'Yesterday';
        if (d < 31) return d + ' days ago';
        return new Date(iso).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' });
    }
    function waited(iso) {
        var d = days(iso);
        if (d == null) return '';
        return d === 0 ? 'today' : d === 1 ? '1 day' : d + ' days';
    }
    function label(kind, title) {
        var L = (typeof workflowViews !== 'undefined' && workflowViews._KIND_LABELS) || {};
        return kind ? (L[kind] || String(kind).replace(/_/g, ' ')) : (title || 'Task');
    }
    function canViewAs() { return typeof MacViewAs !== 'undefined' && MacViewAs.allowed && MacViewAs.allowed(); }

    // On track / Behind / Quiet, with the reason in words (colour is never the only signal).
    function status(p) {
        var seen = days(p.last_seen);
        if (p.overdue > 0) return { cls: 'late', text: 'Behind', why: p.overdue + (p.overdue === 1 ? ' task' : ' tasks') + ' waiting more than ' + LATE_DAYS + ' days' };
        if (seen == null) return { cls: 'quiet', text: 'Never in', why: 'Has never used the system' };
        if (seen > QUIET_DAYS) return { cls: 'quiet', text: 'Quiet', why: 'Not in the system for ' + seen + ' days' };
        return { cls: 'ok', text: 'On track', why: p.open ? 'Tasks are recent' : 'Nothing waiting' };
    }

    function tiles(people, requests) {
        var openT = 0, late = 0, done = 0, behind = 0;
        people.forEach(function (p) { openT += p.open; late += p.overdue; done += p.done_7d; if (p.overdue > 0) behind++; });
        var reqOpen = requests.filter(function (r) { return r.status === 'open'; }).length;
        var t = [
            ['Tasks waiting', openT, late ? late + ' of them late' : 'none late', late ? 'late' : ''],
            ['People behind', behind, 'of ' + people.length + ' people', behind ? 'late' : ''],
            ['Done this week', done, 'tasks finished in 7 days', ''],
            ['Requests', reqOpen, reqOpen === 1 ? 'thing missing to look at' : 'things missing to look at', reqOpen ? 'warn' : '']
        ];
        $('tbTiles').innerHTML = t.map(function (x) {
            return '<div class="tb-tile ' + x[3] + '"><div class="tb-tile-label">' + esc(x[0]) + '</div><div class="tb-tile-num">' + esc(x[1]) + '</div><div class="tb-tile-sub">' + esc(x[2]) + '</div></div>';
        }).join('');
    }

    function peopleHtml(people) {
        if (!people.length) return '<div class="tb-empty">No one to show yet. People appear here once they have a role.</div>';
        var viewAs = canViewAs();
        return '<div class="tb-table-wrap"><table class="table tb-table"><thead><tr>' +
            '<th class="tb-h" scope="col">Person</th><th class="tb-h" scope="col">Status</th><th class="tb-h" scope="col" class="num">Waiting</th><th class="tb-h" scope="col">Oldest</th>' +
            '<th class="tb-h" scope="col" class="num">Done this week</th><th class="tb-h" scope="col">Last in</th><th class="tb-h" scope="col">Last saved work</th><th class="tb-h" scope="col"><span class="visually-hidden">Actions</span></th>' +
            '</tr></thead><tbody>' + people.map(function (p) {
                var s = status(p), isOpen = !!open[p.id];
                var tasks = (p.tasks || []);
                var row = '<tr class="tb-row' + (isOpen ? ' is-open' : '') + '" data-id="' + esc(p.id) + '">' +
                    '<td class="tb-c" data-l="Person"><button type="button" class="tb-name" aria-expanded="' + isOpen + '" data-toggle="' + esc(p.id) + '">' +
                    '<i class="fas fa-chevron-right tb-chev" aria-hidden="true"></i><span><strong>' + esc(p.name) + '</strong><span class="tb-role">' + esc(p.role_name) + '</span></span></button></td>' +
                    '<td class="tb-c" data-l="Status"><span class="tb-pill ' + s.cls + '" title="' + esc(s.why) + '">' + esc(s.text) + '</span><span class="tb-why">' + esc(s.why) + '</span></td>' +
                    '<td class="tb-c num" data-l="Waiting"><strong>' + esc(p.open) + '</strong>' + (p.overdue ? ' <span class="tb-late">' + esc(p.overdue) + ' late</span>' : '') + '</td>' +
                    '<td class="tb-c" data-l="Oldest">' + (p.oldest_at ? esc(waited(p.oldest_at)) : '<span class="tb-muted">-</span>') + '</td>' +
                    '<td class="tb-c num" data-l="Done this week">' + esc(p.done_7d) + '</td>' +
                    '<td class="tb-c" data-l="Last in">' + esc(ago(p.last_seen)) + '</td>' +
                    '<td class="tb-c" data-l="Last saved work">' + esc(ago(p.last_saved)) + '</td>' +
                    '<td class="tb-c tb-act">' + (viewAs ? '<button type="button" class="btn btn-sm btn-outline-secondary" data-viewas="' + esc(p.id) + '" title="See the portal exactly as ' + esc(p.name) + ' does"><i class="fas fa-eye me-1" aria-hidden="true"></i>View as</button>' : '') + '</td>' +
                    '</tr>';
                if (isOpen) {
                    row += '<tr class="tb-detail"><td class="tb-dc" colspan="8">' + (tasks.length
                        ? '<ul class="tb-tasks">' + tasks.map(function (t) {
                            var d = days(t.created_at);
                            return '<li><span class="tb-task-kind">' + esc(label(t.kind, t.title)) + '</span><span class="tb-task-title">' + esc(t.title || '') + '</span>' +
                                '<span class="tb-age' + (d > LATE_DAYS ? ' late' : '') + '">' + esc(waited(t.created_at)) + '</span></li>';
                        }).join('') + '</ul>' + (p.open > tasks.length ? '<p class="tb-muted mb-0">Showing the oldest ' + tasks.length + ' of ' + esc(p.open) + '.</p>' : '')
                        : '<p class="tb-muted mb-0">Nothing waiting for ' + esc(p.name) + '.</p>') + '</td></tr>';
                }
                return row;
            }).join('') + '</tbody></table></div>';
    }

    function requestsHtml(reqs) {
        if (!reqs.length) return '<div class="tb-empty">No requests yet. When someone presses <strong>Something missing?</strong> in the menu, it shows here.</div>';
        return '<ul class="tb-reqs">' + reqs.map(function (r) {
            var done = r.status === 'done';
            return '<li class="tb-req' + (done ? ' is-done' : '') + '">' +
                '<div class="tb-req-main"><div class="tb-req-msg">' + esc(r.message) + '</div>' +
                '<div class="tb-req-meta">' + esc(r.user_name || 'Someone') + (r.role_name ? ' (' + esc(r.role_name) + ')' : '') +
                (r.page_title ? ' on ' + esc(r.page_title) : '') + ' &middot; ' + esc(ago(r.created_at)) + (done ? ' &middot; done ' + esc(ago(r.done_at)) : '') + '</div></div>' +
                '<button type="button" class="btn btn-sm ' + (done ? 'btn-outline-secondary' : 'btn-outline-primary') + '" data-req="' + esc(r.id) + '" data-done="' + (done ? '0' : '1') + '">' +
                (done ? 'Reopen' : '<i class="fas fa-check me-1" aria-hidden="true"></i>Mark done') + '</button></li>';
        }).join('') + '</ul>';
    }

    function render() {
        var people = data.people || [], reqs = data.requests || [];
        tiles(people, reqs);
        $('tbPeople').innerHTML = peopleHtml(people);
        $('tbRequests').innerHTML = requestsHtml(reqs);
        $('tbAsOf').textContent = 'Updated ' + new Date(data.as_of || Date.now()).toLocaleTimeString('en-ZA', { hour: '2-digit', minute: '2-digit' });
    }

    async function load() {
        var loading = $('tbLoading'), err = $('tbError'), body = $('tbBody');
        if (!loading) return;
        try {
            var res = await dataFunctions.callFunction('get_team_board', { p_user_id: Session.getUserId() }, null, { useCache: false });
            var b = res && res.data !== undefined ? res.data : res;
            if (!b || b.success === false) throw new Error((b && b.error) || 'The Team board could not load.');
            data = b;
            render();
            loading.hidden = true; err.hidden = true; body.hidden = false;
        } catch (e) {
            loading.hidden = true; body.hidden = !data;
            err.textContent = (e && e.message) || 'The Team board could not load. Try Refresh.';
            err.hidden = false;
        }
    }

    async function resolve(id, done, btn) {
        btn.disabled = true;
        try {
            var res = await dataFunctions.callFunction('resolve_feedback_request', { p_user_id: Session.getUserId(), p_id: id, p_done: done }, null, { useCache: false });
            var b = res && res.data !== undefined ? res.data : res;
            if (!b || b.success === false) throw new Error((b && b.error) || 'Could not save.');
            await load();
        } catch (e) {
            btn.disabled = false;
            if (typeof _common !== 'undefined') _common.showToastMessage((e && e.message) || 'Could not save.', 'danger');
        }
    }

    function bind() {
        var root = $('tbModule');
        root.addEventListener('click', function (e) {
            var t = e.target.closest('[data-toggle]');
            if (t) { var id = t.getAttribute('data-toggle'); open[id] = !open[id]; render(); var again = root.querySelector('[data-toggle="' + id + '"]'); if (again) again.focus(); return; }
            var v = e.target.closest('[data-viewas]');
            if (v && data) {
                var p = (data.people || []).filter(function (x) { return String(x.id) === v.getAttribute('data-viewas'); })[0];
                if (p) MacViewAs.start(null, p);
                return;
            }
            var r = e.target.closest('[data-req]');
            if (r) resolve(r.getAttribute('data-req'), r.getAttribute('data-done') === '1', r);
        });
        $('tbRefresh').addEventListener('click', load);
    }

    function init() {
        if (!$('tbModule')) return;
        open = {};
        bind();
        load();
    }

    return { init: init, reload: load };
})();

function initializeTeamBoard() { _teamBoard.init(); }
