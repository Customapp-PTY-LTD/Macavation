/**
 * Role-Based Workflow Views
 * Implements Process-Driven Design: Role-Based Workflow Views
 * Provides "My Day" dashboards personalized per role
 */

var _workflowViews = function () {
    // Red count bubble on a menu link's icon (styles: css/workflow-views.css .mac-task-badge).
    function setIconBadge(a, n) {
        var icon = a.querySelector('i.fas, i.far');
        if (!icon) return;
        var anchor = icon.parentElement.classList.contains('mac-icon-badge-anchor') ? icon.parentElement : null;
        if (!anchor) {
            anchor = document.createElement('span');
            anchor.className = 'mac-icon-badge-anchor';
            icon.parentNode.insertBefore(anchor, icon);
            anchor.appendChild(icon);
        }
        var badge = anchor.querySelector('.mac-task-badge');
        if (!n) { if (badge) badge.remove(); return; }
        if (!badge) {
            badge = document.createElement('span');
            badge.className = 'mac-task-badge';
            anchor.appendChild(badge);
        }
        badge.textContent = n > 99 ? '99+' : String(n);
        badge.setAttribute('aria-label', n + ' task' + (n === 1 ? '' : 's') + ' waiting');
    }

    return {
        /**
         * Get user's role
         */
        getUserRole: function () {
            const user = Session.get('user');
            if (!user) return null;
            return user.role_name || user.role || null;
        },

        /**
         * Get workflow tasks for current user's role
         */
        getWorkflowTasks: async function (role = null) {
            const userRole = role || this.getUserRole();
            if (!userRole) return [];

            // Role tasks (migration 20261027130000): a role's open tasks; super_user gets every role's.
            try {
                if (typeof dataFunctions !== 'undefined' && dataFunctions.callFunction) {
                    // p_user_id: a person with users.sees_all_tasks gets every role's tasks too (migration 20261105090000).
                    const userId = typeof Session !== 'undefined' && Session.getUserId ? Session.getUserId() : null;
                    const res = await dataFunctions.callFunction('get_role_tasks', { p_role: userRole, p_user_id: userId }, null, { useCache: false });
                    const body = res && res.data !== undefined ? res.data : res;
                    if (body && body.success !== false && Array.isArray(body.tasks)) {
                        this._lastTasks = body.tasks;
                        this._seesAllTasks = !!body.sees_all;
                        return body.tasks;
                    }
                }
            } catch (e) {
                console.warn('get_role_tasks unavailable, falling back to get_workflow_tasks:', e);
            }

            try {
                if (typeof dataFunctions !== 'undefined' && dataFunctions.callFunction) {
                    const tasks = await dataFunctions.callFunction('get_workflow_tasks', {
                        p_role: userRole
                    }, null, {
                        cacheKey: `workflow_tasks_${userRole}`,
                        useCache: true,
                        cacheTtl: 60000 // 1 minute
                    });
                    return tasks || [];
                }
                return [];
            } catch (error) {
                console.error('Error getting workflow tasks:', error);
                return [];
            }
        },

        /**
         * Client-side work queue from live batch data (exception-first sections).
         */
        buildClientWorkQueue: async function () {
            var sections = {
                intake: [],
                production: [],
                stockDispatch: []
            };
            if (typeof _dataFunctions === 'undefined' || !_dataFunctions.getKernelBatches) {
                return sections;
            }
            try {
                var intakeRows = await _dataFunctions.getKernelBatches(null, false, { status: 'intake,receiving', limit: 80 });
                (intakeRows || []).forEach(function (b) {
                    if (typeof BatchStatus === 'undefined') return;
                    var d = BatchStatus.getDisplayStatus(b);
                    if (d.bucket !== 'grower') return;
                    var route = BatchStatus.getKernelRouteForStatus(d);
                    sections.intake.push({
                        id: 'ki-' + b.id,
                        batch: b.batch_number || b.id,
                        status: d.label,
                        route: route.route,
                        search: b.batch_number || '',
                        searchInputId: route.searchInputId,
                        actionLabel: 'Do now'
                    });
                });
                var prodRows = await _dataFunctions.getKernelBatches(null, false, { status: 'production,qa', limit: 80 });
                (prodRows || []).forEach(function (b) {
                    if (typeof BatchStatus === 'undefined') return;
                    var d = BatchStatus.getProductionKanbanStatus(b);
                    if (d.filterValue === 'release_ready') {
                        sections.production.push({
                            id: 'kp-' + b.id,
                            batch: b.batch_number || b.id,
                            status: d.label,
                            route: 'kernel-production-grid',
                            search: b.batch_number || '',
                            searchInputId: 'searchBatchesInput',
                            actionLabel: 'Open production'
                        });
                    } else if (d.filterValue === 'awaiting_test') {
                        sections.production.push({
                            id: 'kp-test-' + b.id,
                            batch: b.batch_number || b.id,
                            status: d.label,
                            route: 'kernel-production-grid',
                            search: b.batch_number || '',
                            searchInputId: 'searchBatchesInput',
                            actionLabel: 'End sample'
                        });
                    }
                });
                var stockRows = await _dataFunctions.getKernelBatches(null, false, { status: 'complete', limit: 80 });
                (stockRows || []).forEach(function (b) {
                    if (typeof BatchStatus === 'undefined') return;
                    var d = BatchStatus.getDisplayStatus(b);
                    if (d.value !== 'stock') return;
                    sections.stockDispatch.push({
                        id: 'ks-' + b.id,
                        batch: b.batch_number || b.id,
                        status: d.label,
                        route: 'stock-management-kernel',
                        search: b.batch_number || '',
                        searchInputId: null,
                        actionLabel: 'Open stock'
                    });
                });
            } catch (e) {
                console.warn('[My Day] buildClientWorkQueue failed', e);
            }
            return sections;
        },

        renderWorkQueueSection: function (title, items, emptyText) {
            if (!items || !items.length) {
                return '<p class="text-muted small mb-0">' + (emptyText || 'Nothing here.') + '</p>';
            }
            return '<ul class="list-group list-group-flush">' + items.slice(0, 8).map(function (item) {
                return '<li class="list-group-item d-flex justify-content-between align-items-center px-0">'
                    + '<div><strong>' + (item.batch || '—') + '</strong>'
                    + '<div class="small text-muted">' + (item.status || '') + '</div></div>'
                    + '<button type="button" class="btn btn-sm btn-outline-primary js-myday-work-action"'
                    + ' data-route="' + (item.route || '') + '"'
                    + ' data-search="' + (item.search || '').replace(/"/g, '&quot;') + '"'
                    + ' data-search-input="' + (item.searchInputId || '') + '">'
                    + (item.actionLabel || 'Do now') + '</button></li>';
            }).join('') + '</ul>';
        },

        bindWorkQueueActions: function () {
            var self = this;
            document.querySelectorAll('.js-myday-work-action').forEach(function (btn) {
                btn.addEventListener('click', function () {
                    var route = btn.getAttribute('data-route');
                    var search = btn.getAttribute('data-search') || '';
                    var searchInputId = btn.getAttribute('data-search-input') || null;
                    if (typeof HandoffDialog !== 'undefined' && route) {
                        HandoffDialog.navigateToRoute(route, search, searchInputId || undefined);
                    } else if (typeof _appRouter !== 'undefined' && _appRouter.routeTo && route) {
                        _appRouter.routeTo(route);
                    }
                });
            });
        },

        /**
         * Get "My Day" dashboard data
         */
        getMyDayData: async function () {
            const role = this.getUserRole();
            if (!role) return null;

            try {
                const [tasks, watching, dueItems, recentActivity, workQueue] = await Promise.all([
                    this.getWorkflowTasks(role),
                    this.getWatchingItems(role),
                    this.getDueItems(role),
                    this.getRecentActivity(role),
                    this.buildClientWorkQueue()
                ]);

                this.updateTaskBadge(tasks);
                return {
                    role: role,
                    tasks: tasks,
                    watching: watching,
                    dueItems: dueItems,
                    recentActivity: recentActivity,
                    workQueue: workQueue,
                    timestamp: new Date().toISOString()
                };
            } catch (error) {
                console.error('Error getting My Day data:', error);
                return null;
            }
        },

        /**
         * Get "Watching" items (proactive intelligence)
         */
        getWatchingItems: async function (role = null) {
            const userRole = role || this.getUserRole();
            if (!userRole) return [];

            try {
                if (typeof dataFunctions !== 'undefined' && dataFunctions.callFunction) {
                    const items = await dataFunctions.callFunction('get_watching_items', {
                        p_role: userRole
                    }, null, {
                        cacheKey: `watching_items_${userRole}`,
                        useCache: true,
                        cacheTtl: 120000 // 2 minutes
                    });
                    return items || [];
                }
                return [];
            } catch (error) {
                console.error('Error getting watching items:', error);
                return [];
            }
        },

        /**
         * Get due items for role
         */
        getDueItems: async function (role = null) {
            const userRole = role || this.getUserRole();
            if (!userRole) return [];

            try {
                if (typeof dataFunctions !== 'undefined' && dataFunctions.callFunction) {
                    const items = await dataFunctions.callFunction('get_due_items', {
                        p_role: userRole
                    }, null, {
                        cacheKey: `due_items_${userRole}`,
                        useCache: true,
                        cacheTtl: 60000 // 1 minute
                    });
                    return items || [];
                }
                return [];
            } catch (error) {
                console.error('Error getting due items:', error);
                return [];
            }
        },

        /**
         * Get recent activity for role
         */
        getRecentActivity: async function (role = null) {
            const userRole = role || this.getUserRole();
            if (!userRole) return [];

            try {
                if (typeof dataFunctions !== 'undefined' && dataFunctions.callFunction) {
                    const activity = await dataFunctions.callFunction('get_recent_activity_by_role', {
                        p_role: userRole,
                        p_limit: 10
                    }, null, {
                        cacheKey: `recent_activity_${userRole}`,
                        useCache: true,
                        cacheTtl: 30000 // 30 seconds
                    });
                    return activity || [];
                }
                return [];
            } catch (error) {
                console.error('Error getting recent activity:', error);
                return [];
            }
        },

        /**
         * Render "My Day" dashboard
         */
        renderMyDay: function (data, containerId) {
            const container = document.getElementById(containerId);
            if (!container || !data) return;

            const { tasks, watching, dueItems, recentActivity, workQueue } = data;
            var self = this;
            var wq = workQueue || { intake: [], production: [], stockDispatch: [] };

            var openCount = (tasks || []).filter(function (t) { return !t.is_snoozed; }).length;
            var countPill = openCount
                ? '<span class="badge rounded-pill bg-danger ms-2">' + openCount + ' waiting</span>' : '';

            // Tasks first and full width: they are what the person has to act on (Henry, 27 Oct 2026).
            const html = `
                <div class="my-day-dashboard">
                    <div class="card mb-4 my-day-history-card${this._historyOpen ? '' : ' d-none'}" id="my-day-history-card">
                        <div class="card-header d-flex flex-wrap align-items-center gap-2">
                            <h5 class="mb-0"><i class="fas fa-clock-rotate-left me-2"></i>Task history</h5>
                            <span class="small text-muted" id="my-day-history-sub"></span>
                            <select class="form-select form-select-sm ms-auto w-auto" id="my-day-history-days" aria-label="Period" onchange="workflowViews.setHistoryDays(this.value)">
                                ${[7, 30, 90, 365].map(function (d) {
                                    return '<option value="' + d + '"' + (d === self._historyDays ? ' selected' : '') + '>' +
                                        (d === 365 ? 'Last year' : 'Last ' + d + ' days') + '</option>';
                                }).join('')}
                            </select>
                            <button type="button" class="btn-close" aria-label="Close task history" onclick="workflowViews.toggleTaskHistory(false)"></button>
                        </div>
                        <div class="card-body" id="my-day-history-body">
                            <p class="text-muted text-center py-3 mb-0">Loading task history...</p>
                        </div>
                    </div>

                    <div class="card mb-4 my-day-tasks-card${openCount ? ' has-tasks' : ''}">
                        <div class="card-header d-flex flex-wrap align-items-center gap-2">
                            <h4 class="mb-0"><i class="fas fa-list-check me-2"></i>Your tasks</h4>${countPill}
                            <span class="small text-muted ms-auto">${this.getUserRole() && this.getUserRole() !== 'super_user' && !this._seesAllTasks ? 'For the ' + this._esc(this.getUserRole()) + ' role. ' : ''}Things waiting for you to do. Each new one also shows in the bell.</span>
                        </div>
                        <div class="card-body">
                            ${this.renderWorkflowTasks(tasks)}
                        </div>
                    </div>

                    <div class="row g-4 mb-2">
                        <div class="col-lg-4">
                            <div class="card h-100">
                                <div class="card-header">
                                    <h5 class="mb-0"><i class="fas fa-inbox me-2"></i>Intake waiting</h5>
                                </div>
                                <div class="card-body">${this.renderWorkQueueSection('Intake', wq.intake, 'No intake batches need attention.')}</div>
                            </div>
                        </div>
                        <div class="col-lg-4">
                            <div class="card h-100">
                                <div class="card-header">
                                    <h5 class="mb-0"><i class="fas fa-gears me-2"></i>Production waiting</h5>
                                </div>
                                <div class="card-body">${this.renderWorkQueueSection('Production', wq.production, 'No production actions queued.')}</div>
                            </div>
                        </div>
                        <div class="col-lg-4">
                            <div class="card h-100">
                                <div class="card-header">
                                    <h5 class="mb-0"><i class="fas fa-warehouse me-2"></i>Stock &amp; dispatch</h5>
                                </div>
                                <div class="card-body">${this.renderWorkQueueSection('Stock', wq.stockDispatch, 'No stock handoffs queued.')}</div>
                            </div>
                        </div>
                    </div>

                    <div class="row g-4 mt-2">
                        <div class="col-lg-4">
                            <div class="card h-100">
                                <div class="card-header">
                                    <h5 class="mb-0"><i class="fas fa-calendar-day me-2"></i>Due This Period</h5>
                                </div>
                                <div class="card-body">${this.renderDueItems(dueItems)}</div>
                            </div>
                        </div>
                        <div class="col-lg-4">
                            <div class="card h-100">
                                <div class="card-header">
                                    <h5 class="mb-0"><i class="fas fa-eye me-2"></i>Watching</h5>
                                </div>
                                <div class="card-body">${this.renderWatchingItems(watching)}</div>
                            </div>
                        </div>
                        <div class="col-lg-4">
                            <div class="card h-100">
                                <div class="card-header">
                                    <h5 class="mb-0"><i class="fas fa-clock-rotate-left me-2"></i>Recent Activity</h5>
                                </div>
                                <div class="card-body">${this.renderRecentActivity(recentActivity)}</div>
                            </div>
                        </div>
                    </div>
                </div>
            `;

            container.innerHTML = html;
            this.bindWorkQueueActions();
            this._syncHistoryButton();
            if (this._historyOpen) this.loadTaskHistory();
        },

        // ---- Task history (migration 20261117090000): who closed which task, and counts per person ----
        // Hidden behind the "Task history" button at the top of My Day (Henry, 17 Nov 2026); only
        // fetched while open. Stays open across the 5-minute My Day refresh.
        _historyOpen: false,

        toggleTaskHistory: function (open) {
            this._historyOpen = typeof open === 'boolean' ? open : !this._historyOpen;
            var card = document.getElementById('my-day-history-card');
            if (card) card.classList.toggle('d-none', !this._historyOpen);
            this._syncHistoryButton();
            if (this._historyOpen) {
                this.loadTaskHistory();
                if (card && card.scrollIntoView) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }
        },

        _syncHistoryButton: function () {
            var btn = document.getElementById('my-day-history-btn');
            if (!btn) return;
            btn.setAttribute('aria-expanded', this._historyOpen ? 'true' : 'false');
            btn.classList.toggle('active', !!this._historyOpen);
        },

        _historyDays: 30,
        _historyPerson: null,
        _historyData: null,

        setHistoryDays: function (days) {
            this._historyDays = parseInt(days, 10) || 30;
            this.loadTaskHistory();
        },

        // Click a person to see only their tasks; click again (or "Show everyone") to clear.
        setHistoryPerson: function (userId) {
            this._historyPerson = (userId && userId !== this._historyPerson) ? userId : null;
            this.renderTaskHistory();
        },

        loadTaskHistory: async function () {
            var body = document.getElementById('my-day-history-body');
            if (!body) return;
            try {
                if (typeof dataFunctions === 'undefined' || !dataFunctions.callFunction) return;
                var userId = typeof Session !== 'undefined' && Session.getUserId ? Session.getUserId() : null;
                var res = await dataFunctions.callFunction('get_task_history',
                    { p_role: this.getUserRole(), p_user_id: userId, p_days: this._historyDays }, null, { useCache: false });
                var data = res && res.data !== undefined ? res.data : res;
                if (!data || data.success === false) throw new Error((data && data.error) || 'No data');
                this._historyData = data;
                this.renderTaskHistory();
            } catch (e) {
                console.error('Error loading task history:', e);
                body.innerHTML = '<p class="text-muted text-center py-3 mb-0">Task history could not be loaded. Please refresh the page.</p>';
            }
        },

        renderTaskHistory: function () {
            var body = document.getElementById('my-day-history-body');
            var data = this._historyData;
            if (!body || !data) return;
            var self = this, esc = this._esc.bind(this);
            var people = data.people || [];
            var items = data.items || [];
            var pick = this._historyPerson;
            if (pick && pick !== 'auto' && !people.some(function (p) { return p.user_id === pick; })) pick = this._historyPerson = null;
            if (pick === 'auto' && !data.automatic) pick = this._historyPerson = null;

            var sub = document.getElementById('my-day-history-sub');
            if (sub) sub.textContent = data.sees_all ? 'Who finished which task, for everyone.' : 'The tasks you finished.';

            var total = items.length;
            var tally = '<div class="table-responsive"><table class="table table-sm align-middle mb-3 my-day-history-tally">' +
                '<thead><tr><th>Person</th><th>Role</th><th class="text-end">Done</th><th class="text-end">Dismissed</th>' +
                '<th class="text-end">Waiting now</th><th>Last one</th></tr></thead><tbody>' +
                people.map(function (p) {
                    var on = pick === p.user_id;
                    return '<tr class="' + (data.sees_all ? 'my-day-history-person' : '') + (on ? ' table-active' : '') + '"' +
                        (data.sees_all ? ' role="button" tabindex="0" title="Show only ' + esc(p.name) + '\'s tasks"' +
                            ' onclick="workflowViews.setHistoryPerson(\'' + esc(p.user_id) + '\')"' +
                            ' onkeydown="if(event.key===\'Enter\'||event.key===\' \'){event.preventDefault();workflowViews.setHistoryPerson(\'' + esc(p.user_id) + '\')}"' : '') + '>' +
                        '<td class="fw-semibold">' + esc(p.name) + '</td>' +
                        '<td class="text-muted small">' + esc(p.role) + '</td>' +
                        '<td class="text-end fw-semibold">' + esc(p.done) + '</td>' +
                        '<td class="text-end">' + esc(p.dismissed) + '</td>' +
                        '<td class="text-end">' + (p.open_now ? '<span class="badge rounded-pill bg-danger">' + esc(p.open_now) + '</span>' : '0') + '</td>' +
                        '<td class="small text-muted">' + (p.last_at ? esc(self._fmtWhen(p.last_at)) : '-') + '</td></tr>';
                }).join('') +
                (data.sees_all && data.automatic ? '<tr class="text-muted' + (pick === 'auto' ? ' table-active' : '') + ' my-day-history-person" role="button" tabindex="0"' +
                    ' title="Closed by the system when the work was done somewhere else"' +
                    ' onclick="workflowViews.setHistoryPerson(\'auto\')"' +
                    ' onkeydown="if(event.key===\'Enter\'||event.key===\' \'){event.preventDefault();workflowViews.setHistoryPerson(\'auto\')}">' +
                    '<td class="fst-italic">Closed automatically</td><td class="small">System</td>' +
                    '<td class="text-end">' + esc(data.automatic) + '</td><td class="text-end">-</td><td class="text-end">-</td><td></td></tr>' : '') +
                '</tbody></table></div>' +
                '<p class="small text-muted mb-3">Done and Dismissed count the last ' + esc(data.days) + ' days. ' +
                'Waiting now is what is open for that person\'s role today (tasks belong to a role, so everyone in the role shares them).' +
                (data.sees_all ? ' Click a person to see only their tasks.' : '') + '</p>';

            var shown = items.filter(function (it) {
                if (!pick) return true;
                return pick === 'auto' ? !it.by_user_id : it.by_user_id === pick;
            });
            var who = pick === 'auto' ? 'Closed automatically'
                : (people.filter(function (p) { return p.user_id === pick; })[0] || {}).name;

            var log = '<div class="d-flex align-items-center gap-2 mb-2"><h6 class="mb-0">' +
                (pick ? esc(who) + ' · ' + shown.length + ' task' + (shown.length === 1 ? '' : 's') : 'Log') + '</h6>' +
                (pick ? '<button type="button" class="btn btn-sm btn-link p-0 ms-1" onclick="workflowViews.setHistoryPerson(null)">Show everyone</button>' : '') +
                '</div>';
            if (!shown.length) {
                log += '<p class="text-muted text-center py-3 mb-0">No finished tasks in this period.</p>';
            } else {
                log += '<ul class="list-group list-group-flush my-day-history-log">' + shown.map(function (it) {
                    var label = it.kind ? (self._KIND_LABELS[it.kind] || it.kind) : 'Task';
                    var how = it.status === 'dismissed'
                        ? '<span class="badge bg-secondary-subtle text-dark border">Dismissed</span>'
                        : '<span class="badge bg-success-subtle text-dark border">Done</span>';
                    var by = it.by_user_id ? esc(it.by_name || 'Unknown user') : '<span class="fst-italic text-muted">Closed automatically</span>';
                    return '<li class="list-group-item px-0 d-flex flex-wrap gap-2 align-items-start">' +
                        '<div class="my-day-history-when small text-muted">' + esc(self._fmtWhen(it.completed_at)) + '</div>' +
                        '<div class="flex-grow-1"><div class="small text-muted">' + esc(label) + '</div>' +
                        '<div class="fw-semibold">' + esc(it.title || it.description || '') + '</div></div>' +
                        '<div class="text-end small">' + how + '<div>' + by + '</div></div></li>';
                }).join('') + '</ul>' +
                (total >= 200 ? '<p class="small text-muted mt-2 mb-0">Showing the latest 200. Pick a shorter period to see further back in detail.</p>' : '');
            }
            body.innerHTML = tally + log;
        },

        /**
         * Render workflow tasks
         */
        _esc: function (v) {
            return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;')
                .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
        },

        _fmtNum: function (n, dp) {
            var x = Number(n);
            if (!isFinite(x)) return '';
            // Same style as the rest of the portal: 15,420 and 321.43 (en-ZA would give 321,43).
            return x.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });
        },

        // "27 Oct 12:05"
        _fmtWhen: function (iso) {
            var d = new Date(iso);
            if (isNaN(d.getTime())) return '';
            var M = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
            var p = function (n) { return (n < 10 ? '0' : '') + n; };
            return p(d.getDate()) + ' ' + M[d.getMonth()] + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
        },

        /**
         * Render workflow tasks. Every DB string goes through _esc. Transport-rate tasks are closed by
         * entering the rate (no tick box). super_user (and anyone with users.sees_all_tasks) sees every
         * role's tasks, labelled with the role.
         */
        renderWorkflowTasks: function (tasks) {
            if (!tasks || tasks.length === 0) {
                return '<p class="text-muted text-center py-4">No tasks waiting. Great job!</p>';
            }
            var self = this, esc = this._esc.bind(this);
            var isSuper = this.getUserRole() === 'super_user' || !!this._seesAllTasks;

            return '<div class="workflow-tasks">' + tasks.map(function (task) {
                var id = esc(task.id);
                var rolePill = isSuper && task.role
                    ? ' <span class="badge bg-light text-dark border ms-1">For: ' + esc(task.role) + '</span>' : '';
                var snoozed = task.is_snoozed
                    ? ' <span class="badge bg-warning-subtle text-dark border ms-1">Snoozed until ' + esc(self._fmtWhen(task.snoozed_until)) + '</span>' : '';

                if (task.kind === 'transport_rate') {
                    var meta = [task.supplier, task.transporter ? task.transporter + (task.transport_type ? ' (' + task.transport_type + ')' : '') : null,
                        task.delivery_note ? 'delivery note ' + task.delivery_note : null].filter(Boolean).join(' · ');
                    var sub = [task.pallets != null ? task.pallets + ' pallets' : null,
                        task.weighed_kg != null ? _common.formatKg(task.weighed_kg) + ' kg' : null,
                        task.captured_at ? 'captured ' + self._fmtWhen(task.captured_at) : null].filter(Boolean).join(' · ');
                    return '<div class="workflow-task task-transport-rate" data-task-id="' + id + '">' +
                        '<div class="task-content">' +
                        '<div class="task-description fw-semibold">Enter transport rate · ' + esc(task.batch_number || '') + rolePill + snoozed + '</div>' +
                        '<div class="task-context small">' + esc(meta) + '</div>' +
                        '<div class="task-context text-muted small">' + esc(sub) + '</div>' +
                        '</div><div class="task-actions d-flex gap-2">' +
                        (task.is_snoozed ? '' : '<button type="button" class="btn btn-outline-secondary" onclick="workflowViews.snoozeTask(\'' + id + '\')" title="Hide until tomorrow 07:00">Snooze</button>') +
                        '<button type="button" class="btn btn-primary" onclick="workflowViews.enterTransportRate(\'' + id + '\')">Enter rate</button>' +
                        '</div></div>';
                }

                // Transporter's invoice (Speedy, 11 Dec 2026; migration 20261211170000): closed by attaching it.
                if (task.kind === 'transport_invoice') {
                    var imeta = [task.supplier, task.transporter, task.delivery_note ? 'delivery note ' + task.delivery_note : null,
                        task.load_ref ? 'load ' + task.load_ref : null].filter(Boolean).join(' · ');
                    var isub = [task.weighed_kg != null ? _common.formatKg(task.weighed_kg) + ' kg' : null,
                        task.captured_at ? 'delivered ' + self._fmtWhen(task.captured_at) : null].filter(Boolean).join(' · ');
                    return '<div class="workflow-task task-transport-rate" data-task-id="' + id + '">' +
                        '<div class="task-content">' +
                        '<div class="task-description fw-semibold">Attach transport invoice · ' + esc(task.batch_number || '') + rolePill + snoozed + '</div>' +
                        '<div class="task-context small">' + esc(imeta) + '</div>' +
                        '<div class="task-context text-muted small">' + esc(isub) + '</div>' +
                        '</div><div class="task-actions d-flex gap-2">' +
                        (task.is_snoozed ? '' : '<button type="button" class="btn btn-outline-secondary" onclick="workflowViews.snoozeTask(\'' + id + '\')" title="Hide until tomorrow 07:00">Snooze</button>') +
                        '<button type="button" class="btn btn-primary" onclick="workflowViews.attachTransportInvoice(\'' + id + '\')">Attach invoice</button>' +
                        '</div></div>';
                }

                if (task.kind) return self._renderKindedTask(task, rolePill, snoozed);

                return '<div class="workflow-task task-' + esc(task.status) + '" data-task-id="' + id + '">' +
                    '<div class="task-checkbox"><input type="checkbox" aria-label="Done" ' + (task.status === 'completed' ? 'checked' : '') +
                    ' onchange="workflowViews.toggleTask(\'' + id + '\', this.checked)"></div>' +
                    '<div class="task-content">' +
                    '<div class="task-time">' + esc(task.scheduled_time || '') + '</div>' +
                    '<div class="task-description">' + esc(task.description || task.title) + rolePill + snoozed + '</div>' +
                    (task.context ? '<div class="task-context text-muted small">' + esc(task.context) + '</div>' : '') +
                    '</div><div class="task-actions">' +
                    (task.action_url ? '<button class="btn btn-sm btn-primary me-1" onclick="workflowViews.executeTask(\'' + id + '\', \'' +
                        esc(task.action_url) + '\')">' + esc(task.action_label || 'Action') + '</button>' : '') +
                    '<div class="btn-group" role="group">' +
                    (task.is_snoozed ? '' : '<button type="button" class="btn btn-sm btn-outline-secondary" onclick="workflowViews.snoozeTask(\'' + id + '\')" title="Hide until tomorrow 07:00"><i class="fas fa-clock"></i></button>') +
                    '<button type="button" class="btn btn-sm btn-outline-danger" onclick="workflowViews.dismissTask(\'' + id + '\')" title="Dismiss task"><i class="fas fa-xmark"></i></button>' +
                    '</div></div></div>';
            }).join('') + '</div>';
        },

        // ---- Kinded tasks (procurement / dispatch / price / NIS), migration 20261028120000 ----
        _KIND_LABELS: {
            dispatch_pick: 'Pick a dispatch', dispatch_approve: 'Confirm dispatch pricing', truck_due: 'Truck due today',
            dispatch_invoice: 'Send a dispatch invoice', customer_prices_expiring: 'Customer prices ending',
            truck_late: 'Truck is late', truck_unconfirmed: 'Truck not confirmed', style_prices_stale: 'Style prices need a look',
            nis_runway_low: 'Nut in shell runs out soon', nis_unplaced: 'Nut in shell not placed',
            oil_ffa_decision: 'Oil raw FFA out of spec',
            dispatch_return_decide: 'Decide on returned stock', dispatch_return_credit: 'Credit note for a return',
            oil_daily_recipe: 'Oil recipe for today', oil_stock_count: 'Oil month-end count',
            kernel_transfer_check: 'Count a batch into stock',
            transport_rate_expiring: 'Transport rates expired or expiring',
            transporter_docs_expiring: 'Transporter documents expired or expiring',
            intake_results_missing: 'Moisture, PV & FFA results to capture',
            intake_results_overspec: 'PV / FFA overspec, needs review',
            invoice_request: 'Raise a batch invoice',
            transport_invoice: 'Attach transport invoice'
        },

        _kindAction: function (task) {
            var sid = task.subject_id;
            switch (task.kind) {
                case 'dispatch_pick': return { label: 'Confirm picking', route: 'kernel-dispatch-grid', params: { openOrderId: sid } };
                case 'truck_due': return { label: 'Book in', route: 'grower-intake-grid', params: { bookInProcurementId: sid } };
                case 'nis_unplaced': return { label: 'Place them', route: 'silo-allocation-grid', params: { placeBags: true, storage: true } };
                case 'truck_late':
                case 'truck_unconfirmed': return { label: 'Open in plan', route: 'procurement-plan', params: { focusProcurementId: sid } };
                case 'nis_runway_low': return { label: 'Open the plan', route: 'procurement-plan', params: { section: 'runway' } };
                case 'style_prices_stale': return { label: 'Update prices', route: 'kernel-pipeline-settings', params: { tab: 'prices' } };
                case 'dispatch_approve': return { label: 'Confirm pricing', panel: true, route: 'kernel-dispatch-grid', params: { openOrderId: sid } };
                case 'dispatch_invoice': return { label: 'Open the dispatch', route: 'kernel-dispatch-grid', params: { openOrderId: sid } };
                case 'dispatch_return_decide': return { label: 'Decide', route: 'kernel-dispatch-grid', params: { showReturns: true, openOrderId: sid } };
                case 'dispatch_return_credit': return { label: 'Open Returns', route: 'kernel-dispatch-grid', params: { showReturns: true, openOrderId: sid } };
                case 'oil_daily_recipe': return { label: 'Enter the recipe', route: 'oil-raw-materials', params: { tab: 'recipe' } };
                case 'oil_stock_count': return { label: 'Enter the count', route: 'oil-raw-materials', params: { tab: 'count' } };
                case 'customer_prices_expiring': return { label: 'Update prices', route: 'kernel-pipeline-settings', params: { tab: 'prices', customerId: sid } };
                case 'kernel_transfer_check': return { label: 'Count the boxes', route: 'kernel-production-grid', params: { transferKernelId: sid } };
                // Rate sheet (20261127090000): subject_id is the transporter.
                case 'transport_rate_expiring': return { label: 'Update rates', route: 'transporters', params: { tab: 'rates', transporterId: sid } };
                case 'transporter_docs_expiring': return { label: 'Update documents', route: 'transporters', params: { tab: 'transporters', editTransporterId: sid } };
                // Intake lab results (20261127110000): subject_id is the delivery (kernel row).
                case 'intake_results_missing': return { label: 'Enter results', route: 'batch-journey', params: { openKernelId: sid, section: 'samples' } };
                case 'intake_results_overspec': return { label: 'Open results', route: 'batch-journey', params: { openKernelId: sid, section: 'samples' } };
                // Batch stages (20261127210000): title is "Raise the invoice · <batch> · <supplier>".
                case 'invoice_request': return { label: 'Open batch stages', route: 'batch-journey', params: { tab: 'stages', search: String(task.title || '').split(' · ')[1] || '' } };
            }
            return null;
        },

        _canPricePanel: function () {
            return typeof window.hasAction === 'function' && !!window.hasAction('kernel_prices.view') && !!window.hasAction('kernel_dispatch.approve');
        },

        _findTask: function (taskId) {
            return (this._lastTasks || []).filter(function (t) { return String(t.id) === String(taskId); })[0];
        },

        _renderKindedTask: function (task, rolePill, snoozed) {
            var esc = this._esc.bind(this);
            var id = esc(task.id);
            var label = this._KIND_LABELS[task.kind];
            var act = this._kindAction(task);
            var usePanel = !!(act && act.panel && this._canPricePanel());
            var link = task.kind === 'style_prices_stale'
                ? ' <a href="#" class="ms-1" onclick="workflowViews.runTaskAction(\'' + id + '\'); return false;">Change when this reminder comes</a>' : '';
            var btns = task.is_snoozed ? '' : '<button type="button" class="btn btn-outline-secondary" onclick="workflowViews.snoozeTask(\'' + id + '\')" title="Hide until tomorrow 07:00">Snooze to tomorrow</button>';
            // Out-of-spec FFA (migration 20261102090000): Mark, Pete or Mike decide right here.
            if (task.kind === 'oil_ffa_decision') {
                btns += '<button type="button" class="btn btn-outline-danger" onclick="workflowViews.decideOilFfa(\'' + id + '\', \'reject\')">Reject bag</button>' +
                    '<button type="button" class="btn btn-primary" onclick="workflowViews.decideOilFfa(\'' + id + '\', \'accept\')">Accept for production</button>';
            }
            // Daily oil recipe (migration 20261112090000): one tap when nothing changed.
            if (task.kind === 'oil_daily_recipe') {
                btns += '<button type="button" class="btn btn-outline-primary" onclick="workflowViews.oilRecipeUnchanged(\'' + id + '\')">Recipe unchanged</button>';
            }
            // PV / FFA overspec (migration 20261127110000): sign it off here; a changed result reopens it.
            if (task.kind === 'intake_results_overspec' && typeof window.hasAction === 'function' && window.hasAction('intake_results.review')) {
                btns += '<button type="button" class="btn btn-outline-primary" onclick="workflowViews.markLabReviewed(\'' + id + '\')">Mark reviewed</button>';
            }
            if (act) {
                btns += '<button type="button" class="btn btn-primary" id="wvActBtn-' + id + '" onclick="workflowViews.' +
                    (usePanel ? 'toggleApprovePanel' : 'runTaskAction') + '(\'' + id + '\')"' + (usePanel ? ' aria-expanded="false"' : '') + '>' + esc(act.label) + '</button>';
            }
            return '<div class="workflow-task wv-task-card" data-task-id="' + id + '">' +
                '<div class="task-content">' +
                '<div class="wv-task-kind">' + esc(label || task.kind) + rolePill + snoozed + '</div>' +
                '<div class="wv-task-title">' + esc(task.title) + '</div>' +
                (task.description || link ? '<div class="task-context text-muted small">' + esc(task.description || '') + link + '</div>' : '') +
                '</div><div class="task-actions">' + btns + '</div>' +
                (usePanel ? '<div class="wv-approve-panel d-none" id="wvPanel-' + id + '"></div>' : '') +
                '</div>';
        },

        /** "Recipe unchanged" on the daily oil recipe task: copies the last recipe to today. */
        /** "Mark reviewed" on a PV / FFA overspec task: records who and for which values; the task closes. */
        markLabReviewed: async function (taskId) {
            var task = this._findTask(taskId);
            if (!task || !task.subject_id || typeof Swal === 'undefined' || !dataFunctions.reviewKernelIntakeResults) return;
            var ask = await Swal.fire({
                title: 'Mark these results reviewed?',
                text: (task.title || '') + (task.description ? ' · ' + task.description : ''),
                input: 'textarea',
                inputLabel: 'Note (optional)',
                showCancelButton: true,
                confirmButtonText: 'Mark reviewed'
            });
            if (!ask.isConfirmed) return;
            var r = await dataFunctions.reviewKernelIntakeResults(task.subject_id, 'reviewed', ask.value || null);
            if (!r || r.success === false) {
                Swal.fire({ icon: 'warning', text: (r && r.error) || 'Could not save.' });
                return;
            }
            this._wvToast('Marked reviewed');
            await this.refreshMyDay();
        },

        oilRecipeUnchanged: async function (taskId) {
            var task = this._findTask(taskId);
            if (!task || typeof dataFunctions === 'undefined' || !dataFunctions.saveOilDailyRecipe) return;
            var m = /oil_daily_recipe:(\d{4}-\d{2}-\d{2})/.exec(String(task.dedupe_key || ''));
            var d = new Date();
            var iso = m ? m[1] : (d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2));
            var r = await dataFunctions.saveOilDailyRecipe(iso, null, true);
            if (!r || r.success === false) {
                if (typeof Swal !== 'undefined') Swal.fire({ icon: 'warning', text: (r && r.error) || 'Could not save. Open Raw Materials to enter the recipe.' });
                return;
            }
            this._wvToast('Recipe unchanged, saved');
            await this.refreshMyDay();
        },

        /** Accept or reject an out-of-spec oil raw bag. A reason is required to reject. */
        decideOilFfa: async function (taskId, decision) {
            var task = this._findTask(taskId);
            if (!task || !task.subject_id || typeof Swal === 'undefined') return;
            var accept = decision === 'accept';
            var ask = await Swal.fire({
                title: accept ? 'Accept for production?' : 'Reject this bag?',
                text: task.title,
                input: 'textarea',
                inputLabel: accept ? 'Note (optional)' : 'Why is it rejected?',
                inputPlaceholder: accept ? 'e.g. fine for crude oil' : 'e.g. returned to supplier',
                showCancelButton: true,
                confirmButtonText: accept ? 'Accept for production' : 'Reject bag',
                confirmButtonColor: accept ? undefined : '#CF222E',
                inputValidator: function (v) { return (!accept && !(v || '').trim()) ? 'Say why the bag is rejected.' : undefined; }
            });
            if (!ask.isConfirmed) return;
            try {
                if (typeof dataFunctions === 'undefined' || !dataFunctions.decideOilFfa) throw new Error('Refresh the page and try again.');
                var res = await dataFunctions.decideOilFfa(task.subject_id, decision, ask.value || null);
                if (!res || res.success === false) throw new Error((res && res.error) || 'Could not save the decision.');
                await this.refreshMyDay();
                this._wvToast(accept ? 'Accepted: ready for Oil Production' : 'Rejected: it will not go to production');
            } catch (e) {
                console.error('[My Day] FFA decision failed:', e);
                Swal.fire('Not saved', e.message || 'Could not save the decision.', 'error');
                await this.refreshMyDay();
            }
        },

        runTaskAction: function (taskId) {
            var task = this._findTask(taskId);
            var act = task && this._kindAction(task);
            if (!act || typeof _appRouter === 'undefined' || !_appRouter.openWith) return;
            _appRouter.openWith(act.route, act.params);
        },

        _wvToast: function (title) {
            if (typeof Swal !== 'undefined') Swal.fire({ toast: true, position: 'top-end', icon: 'success', title: title, showConfirmButton: false, timer: 2800 });
        },

        toggleApprovePanel: async function (taskId) {
            var self = this, esc = this._esc.bind(this);
            var panel = document.getElementById('wvPanel-' + taskId);
            var btn = document.getElementById('wvActBtn-' + taskId);
            var task = this._findTask(taskId);
            if (!panel || !task) return;
            if (!panel.classList.contains('d-none')) {
                panel.classList.add('d-none');
                if (btn) { btn.textContent = 'Price and approve'; btn.setAttribute('aria-expanded', 'false'); }
                return;
            }
            panel.classList.remove('d-none');
            if (btn) { btn.textContent = 'Hide'; btn.setAttribute('aria-expanded', 'true'); }
            panel.innerHTML = '<div class="text-muted small">Loading the dispatch...</div>';
            var wf = null;
            try {
                var res = await dataFunctions.callFunction('get_kernel_dispatch_workflow', { p_order_id: task.subject_id }, null, { useCache: false });
                wf = res && res.data !== undefined ? res.data : res;
            } catch (e) { wf = null; }
            var tid = esc(taskId);
            if (!wf || !wf.order || !Array.isArray(wf.lines)) {
                panel.innerHTML = '<div class="text-danger small">Could not load this dispatch.</div>' +
                    '<div class="mt-2"><button type="button" class="btn btn-outline-secondary" onclick="workflowViews.runTaskAction(\'' + tid + '\')">Open full dispatch</button></div>';
                return;
            }
            this._panels = this._panels || {};
            this._panels[taskId] = wf;
            var o = wf.order;
            var asked = function (l) { return l.requested_cartons != null ? Number(l.requested_cartons) : Number(l.cartons) || 0; };
            var fmtB = function (v) { return (typeof macBatchNo !== 'undefined') ? macBatchNo.format(v) : String(v == null ? '' : v); };
            var changed = wf.lines.filter(function (l) { return !l.substitute_for && l.requested_cartons != null && Number(l.requested_cartons) !== Number(l.cartons); });
            var subs = wf.lines.filter(function (l) { return !!l.substitute_for; });
            var toOk = subs.filter(function (l) { return l.needs_approval && !l.substitute_accepted; });
            var who = o.picked_by_label || 'The picker';
            var h = '';
            if (changed.length || subs.length || o.pick_note) {
                h += '<div class="wv-approve-flag"><i class="fas fa-triangle-exclamation me-2 mt-1" aria-hidden="true"></i><div>';
                if (changed.length) {
                    h += '<strong>' + esc(who) + ' found less on ' + changed.length + (changed.length === 1 ? ' line' : ' lines') + ':</strong> ' +
                        changed.map(function (l) { return esc(fmtB(l.batch_number)) + ' ' + esc(l.style_code || l.style || '') + ' asked ' + asked(l) + ', found ' + esc(l.cartons); }).join('; ') + '.';
                }
                if (subs.length) {
                    h += ' <strong>Substitutes:</strong> ' + subs.map(function (l) {
                        return esc(l.cartons) + ' of ' + esc(l.style) + ' from ' + esc(fmtB(l.batch_number)) + (l.needs_approval ? ' (different style)' : '');
                    }).join('; ') + '.';
                }
                if (toOk.length) h += ' Confirming the pricing accepts the different style.';
                if (o.pick_note) h += ' Note: "' + esc(o.pick_note) + '".';
                h += '</div></div>';
            }
            h += '<div class="table-responsive"><table class="table table-sm align-middle mb-2"><thead><tr><th scope="col">Style</th><th scope="col" class="text-end">Picked</th>' +
                '<th scope="col" class="text-end">Kg</th><th scope="col">Price per kg</th><th scope="col" class="text-end">Line value</th></tr></thead><tbody>';
            wf.lines.forEach(function (l, i) {
                var pre = l.price_per_kg != null ? l.price_per_kg : l.list_price;
                h += '<tr data-i="' + i + '"><td><strong>' + esc(l.style_code || l.style || '-') + '</strong>' + (l.substitute_for ? ' <span class="badge bg-info text-dark">substitute</span>' : '') +
                    '<div class="small text-muted">' + esc(l.price_source === 'customer' ? 'Customer price' : (l.price_source === 'list' ? 'Standard price' : 'No price set')) + '</div></td>' +
                    '<td class="text-end">' + esc(l.cartons) + ' ctn</td>' +
                    '<td class="text-end">' + self._fmtNum((Number(l.cartons) || 0) * 11.34, 2) + '</td>' +
                    '<td><span class="wv-price-wrap">R <input type="number" min="0" step="0.01" inputmode="decimal" class="form-control wv-price" placeholder="No list price" ' +
                    'aria-label="Price per kg, style ' + esc(l.style_code || l.style || '') + '" value="' + (pre != null ? esc(Number(pre)) : '') + '" ' +
                    'oninput="workflowViews.recalcApprovePanel(\'' + tid + '\')"></span></td>' +
                    '<td class="text-end wv-line-value">-</td></tr>';
            });
            h += '</tbody></table></div>' +
                '<div class="wv-approve-net mb-3">Net to Macavation <strong class="wv-net">R 0.00</strong> <span class="text-muted">&middot; transport <span class="wv-transport">R 0.00</span></span></div>' +
                '<div class="d-flex flex-wrap gap-2">' +
                '<button type="button" class="btn btn-outline-secondary" onclick="workflowViews.runTaskAction(\'' + tid + '\')">Open full dispatch</button>' +
                '<button type="button" class="btn btn-outline-danger" onclick="workflowViews.sendBackFromPanel(\'' + tid + '\')">Send back to Thando</button>' +
                '<button type="button" class="btn btn-primary" onclick="workflowViews.approveFromPanel(\'' + tid + '\')">Confirm pricing</button></div>' +
                '<div class="small text-muted mt-2">Send back reopens Thando\'s "Pick a dispatch" task. To give a reason for a changed price, use Open full dispatch.</div>';
            panel.innerHTML = h;
            this.recalcApprovePanel(taskId);
        },

        // Same arithmetic as modal_kernel_dispatch_approve: kg = cartons x 11.34, goods = sum(kg x price).
        _panelSale: function (taskId) {
            var wf = (this._panels || {})[taskId];
            var panel = document.getElementById('wvPanel-' + taskId);
            if (!wf || !panel) return null;
            var o = wf.order, goods = 0, prices = [], missing = false;
            var rows = panel.querySelectorAll('tbody tr[data-i]');
            for (var i = 0; i < rows.length; i++) {
                var line = wf.lines[i];
                var kg = (Number(line.cartons) || 0) * 11.34;
                var p = parseFloat(rows[i].querySelector('.wv-price').value);
                if (isNaN(p) || p < 0) { missing = true; rows[i].querySelector('.wv-line-value').textContent = '-'; continue; }
                prices.push({ index: line.index, price_per_kg: p });
                goods += kg * p;
                rows[i].querySelector('.wv-line-value').textContent = 'R ' + this._fmtNum(kg * p, 2);
            }
            var payer = o.transport_payer === 'customer' ? 'customer' : 'macavation';
            var transport = payer === 'macavation' && o.transport_cost_zar != null ? Number(o.transport_cost_zar) : 0;
            return { wf: wf, goods: goods, transport: transport, net: goods - transport, prices: prices, missing: missing, payer: payer };
        },

        recalcApprovePanel: function (taskId) {
            var sale = this._panelSale(taskId);
            var panel = document.getElementById('wvPanel-' + taskId);
            if (!sale || !panel) return;
            panel.querySelector('.wv-net').textContent = 'R ' + this._fmtNum(sale.net, 2);
            panel.querySelector('.wv-transport').textContent = 'R ' + this._fmtNum(sale.transport, 2);
        },

        approveFromPanel: async function (taskId) {
            var sale = this._panelSale(taskId);
            if (!sale || typeof Swal === 'undefined') return;
            if (sale.missing) { Swal.fire('Check the sale', 'Enter a price per kg for every line.', 'warning'); return; }
            var o = sale.wf.order;
            // Who pays for transport is chosen in the full dispatch; never assume it here.
            if (o.transport_payer !== 'macavation' && o.transport_payer !== 'customer') {
                var go = await Swal.fire({ title: 'Transport not set yet', text: 'Open the full dispatch to choose who pays for transport, then approve there.',
                    icon: 'info', showCancelButton: true, confirmButtonText: 'Open full dispatch', cancelButtonText: 'Cancel' });
                if (go.isConfirmed) _appRouter.openWith('kernel-dispatch-grid', { openOrderId: o.id });
                return;
            }
            var r = await Swal.fire({
                title: 'Confirm pricing of R ' + this._fmtNum(sale.goods, 2) + ' for ' + (o.buyer_name || 'the customer') + '?',
                text: 'The sale shows on the Kernel Dashboard straight away. Next step: load the truck.',
                icon: 'question', showCancelButton: true, confirmButtonText: 'Confirm pricing', cancelButtonText: 'Cancel'
            });
            if (!r.isConfirmed) return;
            var res = await dataFunctions.approveKernelDispatchSale(o.id, {
                prices: sale.prices,
                transportPayer: sale.payer,
                transportCostZar: sale.payer === 'macavation' ? o.transport_cost_zar : null,
                pallets: o.pallets,
                transportCompany: o.transport_company || ''
            });
            if (res && res.success !== false) {
                this._wvToast('Pricing confirmed. The truck can be loaded.');
                if (window.$) $(document).trigger('kernelDispatch:changed');
                await this.refreshMyDay();
            } else {
                Swal.fire('Could not save', (res && res.error) || 'Could not record the sale.', 'error');
            }
        },

        sendBackFromPanel: async function (taskId) {
            var wf = (this._panels || {})[taskId];
            if (!wf || typeof Swal === 'undefined') return;
            var r = await Swal.fire({
                title: 'Send back to Thando?', input: 'textarea', inputLabel: 'What needs another look?',
                inputAttributes: { maxlength: 1000, 'aria-label': 'Reason for sending back' },
                showCancelButton: true, confirmButtonText: 'Send back', cancelButtonText: 'Cancel',
                inputValidator: function (v) { return (v && v.trim()) ? undefined : 'Please say why, so Thando knows what to fix.'; }
            });
            if (!r.isConfirmed) return;
            var res = await dataFunctions.sendBackKernelDispatch(wf.order.id, (r.value || '').trim());
            if (res && res.success !== false) {
                this._wvToast('Sent back for picking.');
                if (window.$) $(document).trigger('kernelDispatch:changed');
                await this.refreshMyDay();
            } else {
                Swal.fire('Could not save', (res && res.error) || 'Could not send it back.', 'error');
            }
        },

        /**
         * Enter the transport rate for a delivery task. Saving stores it on the delivery and closes the task.
         */
        enterTransportRate: async function (taskId) {
            var self = this, esc = this._esc.bind(this);
            var task = (this._lastTasks || []).filter(function (t) { return String(t.id) === String(taskId); })[0];
            if (!task || typeof Swal === 'undefined') return;
            var pallets = Number(task.pallets) || 0, kg = Number(task.weighed_kg) || 0;
            // Rate sheet (20261127090000): pick the route and the rate fills in. null = not on this DB yet.
            var sheet = null, picker = null;
            if (typeof TransportRateSheet !== 'undefined') {
                try { sheet = await TransportRateSheet.load(); } catch (e) { sheet = null; }
            }
            var trRow = sheet && task.transporter ? (sheet.transporters || []).filter(function (t) {
                return String(t.name || '').trim().toLowerCase() === String(task.transporter).trim().toLowerCase();
            })[0] : null;
            var pickerHtml = sheet ? TransportRateSheet.pickerHtml('wvTrs', sheet, null, '') : '';
            var row = function (k, v) { return '<dt class="col-5 text-muted fw-normal">' + k + '</dt><dd class="col-7 mb-1">' + esc(v || '—') + '</dd>'; };
            // Shared truck load (MacView round 4, migration 20261129110000): the other deliveries still
            // waiting for a rate can ride on this truck; the whole-truck rate is split by kg.
            var others = (this._lastTasks || []).filter(function (t) {
                return t.kind === 'transport_rate' && String(t.id) !== String(taskId) && t.kernel_id && Number(t.weighed_kg) > 0;
            });
            // Load reference typed at New delivery (Speedy, 11 Dec 2026; migration 20261211140000): the other
            // deliveries with the same one came on this truck, so they are listed first and ticked already.
            var loadKey = String(task.load_ref || '').trim().toUpperCase();
            var onLoad = function (t) { return !!loadKey && String(t.load_ref || '').trim().toUpperCase() === loadKey; };
            others.sort(function (a, b) { return (onLoad(b) ? 1 : 0) - (onLoad(a) ? 1 : 0); });
            var loadMates = others.filter(onLoad).length;
            var sharedHtml = '<div class="form-check text-start mt-2"><input class="form-check-input" type="checkbox" id="wvShared"' + (others.length && kg > 0 ? '' : ' disabled') + '>' +
                '<label class="form-check-label" for="wvShared">Shared load: this truck also brought other deliveries' +
                (others.length && kg > 0 ? '' : ' <span class="text-muted">(no other deliveries are waiting for a rate)</span>') + '</label></div>' +
                '<div class="text-start small d-none mt-1 border rounded p-2" id="wvSharedBox">' +
                '<div class="text-muted mb-1">' + (loadMates
                    ? 'Load ' + esc(task.load_ref) + ': the deliveries with the same load reference are ticked. '
                    : 'Tick the deliveries on the same truck. ') + 'Type the rate for the whole truck above; it is split by kg.</div>' +
                others.map(function (t, i) {
                    return '<div class="form-check"><input class="form-check-input wv-shared-pick" type="checkbox" id="wvSh' + i + '" data-kernel="' + esc(t.kernel_id) + '" data-kg="' + esc(Number(t.weighed_kg)) + '" data-batch="' + esc(t.batch_number || '') + '"' + (onLoad(t) ? ' checked' : '') + '>' +
                        '<label class="form-check-label" for="wvSh' + i + '">' + esc((t.batch_number || '') + ' · ' + (t.supplier || '') + ' · ' + _common.formatKg(Number(t.weighed_kg)) + ' kg' + (t.transporter ? ' · ' + t.transporter : '') + (t.load_ref ? ' · load ' + t.load_ref : '')) + '</label></div>';
                }).join('') + '<div class="mt-2" id="wvSharedSplit"></div></div>';
            var result = await Swal.fire({
                title: 'Transport rate · ' + (task.batch_number || ''),
                html: '<dl class="row small text-start bg-light rounded p-2 mx-0 mb-3">' +
                    row('Supplier', task.supplier) +
                    row('Transporter', task.transporter ? task.transporter + (task.transport_type ? ' (' + task.transport_type + ')' : '') : '') +
                    row('Delivery note', task.delivery_note) +
                    (task.load_ref ? row('Load reference', task.load_ref) : '') +
                    row('Pallets · weighed', (pallets || '—') + ' · ' + (kg ? _common.formatKg(kg) + ' kg' : '—')) + '</dl>' +
                    (pickerHtml ? '<div class="mb-3">' + pickerHtml + '</div>' : '') +
                    '<div class="text-start"><label for="wvRateZar" class="form-label fw-semibold">Transport Rate (R, whole trip)</label>' +
                    '<input type="number" id="wvRateZar" class="form-control" min="0" step="0.01" placeholder="e.g. 4500"></div>' +
                    // Tickbox (Henry, 18 Nov 2026): the grower/supplier paid, so no rate is needed and it is not our cost.
                    '<div class="form-check text-start mt-2"><input class="form-check-input" type="checkbox" id="wvSupplierPays">' +
                    '<label class="form-check-label" for="wvSupplierPays">Supplier pays transport (no cost to us)</label></div>' +
                    sharedHtml +
                    '<div class="row text-start mt-3 g-2"><div class="col-6"><div class="small text-muted">Rate per ton</div><strong id="wvRateTon">—</strong></div>' +
                    '<div class="col-6"><div class="small text-muted">Rate per kg</div><strong id="wvRateKg">—</strong></div></div>',
                showCancelButton: true,
                confirmButtonText: 'Save',
                cancelButtonText: 'Cancel',
                focusConfirm: false,
                didOpen: function () {
                    var input = document.getElementById('wvRateZar');
                    var tick = document.getElementById('wvSupplierPays');
                    input.focus();
                    var showRates = function () {
                        var r = parseFloat(input.value);
                        var ok = !tick.checked && input.value !== '' && isFinite(r) && r >= 0;
                        // Per ton, not per pallet (Mike, 19 Nov 2026): a half-ton bag takes half a pallet space, so tons is the fair measure.
                        document.getElementById('wvRateTon').textContent = ok && kg > 0 ? 'R ' + self._fmtNum(r / (kg / 1000), 2) : '—';
                        document.getElementById('wvRateKg').textContent = ok && kg > 0 ? 'R ' + self._fmtNum(r / kg, 2) : '—';
                    };
                    var sharedTick = document.getElementById('wvShared');
                    var showSplit = function () {
                        var box = document.getElementById('wvSharedSplit');
                        if (!box) return;
                        var picks = Array.prototype.slice.call(document.querySelectorAll('.wv-shared-pick:checked'));
                        var r = parseFloat(input.value);
                        if (!sharedTick.checked || !picks.length || !(r >= 0)) { box.textContent = ''; return; }
                        var parts = [{ b: task.batch_number || 'This delivery', kg: kg }].concat(picks.map(function (p) { return { b: p.getAttribute('data-batch'), kg: Number(p.getAttribute('data-kg')) }; }));
                        var tot = parts.reduce(function (a, p) { return a + p.kg; }, 0);
                        box.textContent = 'Split: ' + parts.map(function (p) { return p.b + ' R ' + self._fmtNum(r * p.kg / tot, 2); }).join(' · ') +
                            ' (' + _common.formatKg(tot) + ' kg on the truck, R ' + self._fmtNum(r / tot * 1000, 2) + ' a ton)';
                    };
                    sharedTick.addEventListener('change', function () {
                        document.getElementById('wvSharedBox').classList.toggle('d-none', !sharedTick.checked);
                        var tickSup = document.getElementById('wvSupplierPays');
                        if (sharedTick.checked) { tickSup.checked = false; tickSup.disabled = true; input.disabled = false; } else { tickSup.disabled = false; }
                        showSplit();
                    });
                    document.querySelectorAll('.wv-shared-pick').forEach(function (p) { p.addEventListener('change', showSplit); });
                    if (loadMates && kg > 0) { sharedTick.checked = true; sharedTick.dispatchEvent(new Event('change')); }
                    input.addEventListener('input', showSplit);
                    input.addEventListener('input', showRates);
                    if (pickerHtml) {
                        picker = TransportRateSheet.wire({
                            prefix: 'wvTrs', sheet: sheet, rateInput: input,
                            transporterId: function () { return trRow ? trRow.id : null; },
                            transporterName: function () { return task.transporter || ''; },
                            date: function () { return task.captured_at; }
                        });
                    }
                    tick.addEventListener('change', function () {
                        if (tick.checked) input.value = '';
                        input.disabled = tick.checked;
                        showRates();
                        if (picker) picker.refresh();
                    });
                },
                preConfirm: async function () {
                    var supplierPays = document.getElementById('wvSupplierPays').checked;
                    var raw = document.getElementById('wvRateZar').value;
                    var r = parseFloat(raw);
                    if (!supplierPays && (raw === '' || !isFinite(r) || r < 0)) {
                        Swal.showValidationMessage('Enter the rate for the whole trip, or tick "Supplier pays transport".');
                        return false;
                    }
                    var why = picker && !supplierPays ? picker.validate() : null;
                    if (why) { Swal.showValidationMessage(why); return false; }
                    try {
                        var shared = document.getElementById('wvShared') && document.getElementById('wvShared').checked;
                        if (shared) {
                            var ids = Array.prototype.slice.call(document.querySelectorAll('.wv-shared-pick:checked')).map(function (p) { return p.getAttribute('data-kernel'); });
                            if (!ids.length) { Swal.showValidationMessage('Tick the other deliveries on this truck, or untick "Shared load".'); return false; }
                            var sres = await dataFunctions.callFunction('set_shared_load_rate', {
                                p_kernel_ids: [task.kernel_id].concat(ids), p_total_zar: r,
                                p_route_id: picker ? picker.routeId() : null, p_override_reason: picker ? picker.reason() : null
                            }, null, { useCache: false, preserveNullParams: true });
                            var sbody = sres && sres.data !== undefined ? sres.data : sres;
                            if (Array.isArray(sbody)) sbody = sbody[0];
                            if (!sbody || sbody.success === false) throw new Error((sbody && sbody.error) || 'Could not save the shared load.');
                            return { supplierPays: false, rate: r, shared: ids.length + 1 };
                        }
                        var res = supplierPays
                            ? await dataFunctions.callFunction('set_transport_paid_by_supplier', { p_kernel_id: task.kernel_id }, null, { useCache: false })
                            : picker
                                ? await dataFunctions.setTransportRateFromRoute(task.kernel_id, r, picker.routeId(), picker.reason())
                                : await dataFunctions.callFunction('set_transport_rate', { p_kernel_id: task.kernel_id, p_rate_zar: r }, null, { useCache: false });
                        var body = res && res.data !== undefined ? res.data : res;
                        if (!body || body.success === false) throw new Error((body && body.error) || 'Could not save.');
                        return { supplierPays: supplierPays, rate: r };
                    } catch (e) {
                        Swal.showValidationMessage(e.message || String(e));
                        return false;
                    }
                }
            });
            if (!result.isConfirmed) return;
            if (dataFunctions.clearCachePattern) { dataFunctions.clearCachePattern('kernel_batch'); }
            var what = result.value.supplierPays ? 'Supplier pays transport'
                : 'R ' + this._fmtNum(result.value.rate, 2) + (result.value.shared ? ' for the whole truck, split over ' + result.value.shared + ' deliveries,' : '');
            Swal.fire({ icon: 'success', title: 'Saved', text: what + ' saved for ' + (task.batch_number || 'this delivery') + '.',
                timer: 2500, showConfirmButton: false, toast: true, position: 'top-end' });
            await this.refreshMyDay();
        },

        /** My Day "Attach transport invoice": the invoice dialog for the task's delivery. */
        attachTransportInvoice: async function (taskId) {
            var task = this._findTask(taskId);
            if (!task) return;
            var done = await this.openInvoiceDialog({
                kernelId: task.kernel_id, batch: task.batch_number, supplier: task.supplier,
                transporter: task.transporter, deliveryNote: task.delivery_note, loadRef: task.load_ref
            });
            if (done) await this.refreshMyDay();
        },

        /**
         * Transport invoice dialog, also opened from Find a batch > Delivery. ctx = { kernelId, batch,
         * supplier, transporter, deliveryNote, loadRef, invoiceRef }. Resolves true when saved.
         */
        openInvoiceDialog: async function (ctx) {
            var self = this, esc = this._esc.bind(this);
            if (!ctx || !ctx.kernelId || typeof Swal === 'undefined') return false;
            var files = [], busy = 0;
            var row = function (k, v) { return v ? '<dt class="col-5 text-muted fw-normal">' + k + '</dt><dd class="col-7 mb-1">' + esc(v) + '</dd>' : ''; };
            var res = await Swal.fire({
                title: 'Transport invoice · ' + (ctx.batch || ''),
                html: '<dl class="row small text-start bg-light rounded p-2 mx-0 mb-3">' +
                    row('Supplier', ctx.supplier) + row('Transporter', ctx.transporter) +
                    row('Delivery note', ctx.deliveryNote) + row('Load reference', ctx.loadRef) + '</dl>' +
                    '<div class="text-start mb-3"><label for="wvInvRef" class="form-label fw-semibold">Invoice reference <span class="text-danger">*</span></label>' +
                    '<input type="text" id="wvInvRef" class="form-control" maxlength="80" autocomplete="off" spellcheck="false" value="' + esc(ctx.invoiceRef || '') + '"></div>' +
                    '<div class="text-start"><label for="wvInvFile" class="form-label fw-semibold">Invoice (photo or PDF)</label>' +
                    '<input type="file" id="wvInvFile" class="form-control" accept="image/*,application/pdf">' +
                    '<div class="small mt-1" id="wvInvFiles" aria-live="polite"></div></div>' +
                    (ctx.loadRef ? '<div class="form-check text-start mt-3"><input class="form-check-input" type="checkbox" id="wvInvLoad" checked>' +
                        '<label class="form-check-label" for="wvInvLoad">Same invoice for every delivery on load ' + esc(ctx.loadRef) + '</label></div>' : ''),
                showCancelButton: true, confirmButtonText: 'Save invoice', focusConfirm: false,
                didOpen: function () {
                    var input = document.getElementById('wvInvFile');
                    var list = document.getElementById('wvInvFiles');
                    var paint = function (msg) {
                        list.textContent = '';
                        files.forEach(function (f) {
                            var d = document.createElement('div');
                            d.textContent = '\u2713 ' + f.name;
                            list.appendChild(d);
                        });
                        if (msg) { var m = document.createElement('div'); m.className = 'text-muted'; m.textContent = msg; list.appendChild(m); }
                    };
                    document.getElementById('wvInvRef').focus();
                    input.addEventListener('change', async function () {
                        var f = input.files && input.files[0];
                        input.value = '';
                        if (!f) return;
                        if (typeof _common === 'undefined' || !_common.uploadFile) { paint('Upload is not available here.'); return; }
                        busy += 1;
                        paint('Uploading ' + f.name + '…');
                        try {
                            var safe = (f.name || 'invoice').replace(/[^\w.-]/g, '_');
                            var fileId = 'inv_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6) + '_' + safe;
                            var up = await _common.uploadFile({ file: f, resourceFolder: 'Macavation/Deliveries', fileId: fileId });
                            if (!up || !up.Success) throw new Error((up && up.LastErrorDescription) || 'Upload failed');
                            var data = up.Data;
                            files.push({ file_id: (data && data[0] && (data[0].fileId || data[0].key)) || (data && data.fileId) || fileId,
                                file_link: (data && data[0] && data[0].fileLink) || (data && data.fileLink) || null, name: f.name });
                            paint('');
                        } catch (e) {
                            paint(f.name + ' did not upload: ' + (e.message || e));
                        } finally { busy -= 1; }
                    });
                },
                preConfirm: async function () {
                    var ref = (document.getElementById('wvInvRef').value || '').trim();
                    if (!ref) { Swal.showValidationMessage('Type the invoice reference (the number on the invoice).'); return false; }
                    if (busy > 0) { Swal.showValidationMessage('The invoice is still uploading. Wait a moment.'); return false; }
                    var whole = document.getElementById('wvInvLoad') ? document.getElementById('wvInvLoad').checked : false;
                    var r = await dataFunctions.setDeliveryInvoice(ctx.kernelId, ref, files, whole);
                    if (!r || r.success === false) { Swal.showValidationMessage((r && r.error) || 'Could not save the invoice.'); return false; }
                    return r;
                }
            });
            if (!res.isConfirmed || !res.value) return false;
            var n = Number(res.value.deliveries) || 1;
            if (dataFunctions.clearCachePattern) dataFunctions.clearCachePattern('kernel_batch');
            Swal.fire({ icon: 'success', title: 'Invoice saved', text: 'Invoice ' + res.value.invoice_ref + ' saved' + (n > 1 ? ' on ' + n + ' deliveries.' : '.'),
                timer: 2500, showConfirmButton: false, toast: true, position: 'top-end' });
            return true;
        },

        /** Re-render My Day (if open) and the menu badge. */
        refreshMyDay: async function () {
            var data = await this.getMyDayData();
            if (document.getElementById('my-day-container')) this.renderMyDay(data, 'my-day-container');
        },

        /**
         * Count badge on the My Day menu link: open, un-snoozed tasks for the user's role
         * (super_user: all roles).
         */
        updateTaskBadge: function (tasks) {
            var link = document.querySelector('.nav-item[data-route="my-day"] > a');
            if (!link) return;
            var n = (tasks || []).filter(function (t) { return !t.is_snoozed; }).length;
            // The My Day link (a top-level item now), plus the folding group's link if it is ever put
            // back inside one, so the bubble still shows when that group is folded.
            var links = [link];
            var group = link.closest('.collapse');
            var groupLink = group && group.id
                ? document.querySelector('#sidebarMenu [data-bs-target="#' + group.id + '"]') : null;
            if (groupLink) links.push(groupLink);
            links.forEach(function (a) { setIconBadge(a, n); });
        },

        refreshTaskBadge: async function () {
            try { this.updateTaskBadge(await this.getWorkflowTasks()); } catch (e) { /* badge is a convenience */ }
        },

        /**
         * Render due items
         */
        renderDueItems: function (items) {
            if (!items || items.length === 0) {
                return '<p class="text-muted text-center py-2">Nothing due. All caught up!</p>';
            }

            return `
                <ul class="list-unstyled mb-0">
                    ${items.map(item => `
                        <li class="due-item ${item.is_overdue ? 'overdue' : ''} mb-3">
                            <div class="d-flex justify-content-between align-items-start">
                                <div class="flex-grow-1">
                                    <strong>${item.title}</strong>
                                    <div class="text-muted small">${item.description || ''}</div>
                                    <div class="text-muted small">
                                        <i class="fas fa-calendar me-1"></i>
                                        ${item.due_date ? new Date(item.due_date).toLocaleDateString() : 'No due date'}
                                    </div>
                                </div>
                                <div class="btn-group ms-2" role="group">
                                    ${item.action_url ? `
                                        <button class="btn btn-sm btn-outline-primary" onclick="workflowViews.handleDueItem('${item.id}', '${item.action_url}')">
                                            View
                                        </button>
                                    ` : ''}
                                    <button type="button" class="btn btn-sm btn-outline-success" 
                                            onclick="workflowViews.completeDueItem('${item.id}')" 
                                            title="Mark as complete">
                                        <i class="fas fa-check"></i>
                                    </button>
                                    <button type="button" class="btn btn-sm btn-outline-secondary" 
                                            onclick="workflowViews.snoozeDueItem('${item.id}')" 
                                            title="Snooze for 1 day">
                                        <i class="fas fa-clock"></i>
                                    </button>
                                    <button type="button" class="btn btn-sm btn-outline-danger" 
                                            onclick="workflowViews.dismissDueItem('${item.id}')" 
                                            title="Dismiss">
                                        <i class="fas fa-xmark"></i>
                                    </button>
                                </div>
                            </div>
                        </li>
                    `).join('')}
                </ul>
            `;
        },

        /**
         * Render watching items
         */
        renderWatchingItems: function (items) {
            if (!items || items.length === 0) {
                return '<p class="text-muted text-center py-2">No items being watched at this time.</p>';
            }

            return `
                <ul class="list-unstyled mb-0">
                    ${items.map(item => `
                        <li class="watching-item mb-3">
                            <div class="d-flex justify-content-between align-items-start">
                                <div class="flex-grow-1">
                                    <strong>${item.title}</strong>
                                    <div class="text-muted small">${item.insight || item.description}</div>
                                    ${item.trend ? `
                                        <div class="trend-indicator mt-1">
                                            <i class="bi ${item.trend > 0 ? 'bi-arrow-up text-success' : item.trend < 0 ? 'bi-arrow-down text-danger' : 'bi-dash text-muted'}"></i>
                                            <span class="small">${Math.abs(item.trend)}% ${item.trend_period || ''}</span>
                                        </div>
                                    ` : ''}
                                </div>
                                <div class="btn-group ms-2" role="group">
                                    ${item.action_url ? `
                                        <button class="btn btn-sm btn-outline-info" onclick="workflowViews.handleWatchingItem('${item.id}', '${item.action_url}')">
                                            View
                                        </button>
                                    ` : ''}
                                    <button type="button" class="btn btn-sm btn-outline-secondary" 
                                            onclick="workflowViews.snoozeWatchingItem('${item.id}')" 
                                            title="Snooze for 1 day">
                                        <i class="fas fa-clock"></i>
                                    </button>
                                    <button type="button" class="btn btn-sm btn-outline-danger" 
                                            onclick="workflowViews.dismissWatchingItem('${item.id}')" 
                                            title="Stop watching">
                                        <i class="fas fa-xmark"></i>
                                    </button>
                                </div>
                            </div>
                        </li>
                    `).join('')}
                </ul>
            `;
        },

        /**
         * Render recent activity
         */
        renderRecentActivity: function (activities) {
            if (!activities || activities.length === 0) {
                return '<p class="text-muted text-center py-2">No recent activity.</p>';
            }

            return `
                <ul class="list-unstyled mb-0">
                    ${activities.map(activity => `
                        <li class="activity-item mb-3">
                            <div class="d-flex align-items-start">
                                <div class="activity-icon me-2">
                                    <i class="bi ${this.getActivityIcon(activity.type)}"></i>
                                </div>
                                <div class="flex-grow-1">
                                    <div class="activity-description">${activity.description || activity.title}</div>
                                    <div class="text-muted small">
                                        ${activity.activity_timestamp || activity.timestamp ? new Date(activity.activity_timestamp || activity.timestamp).toLocaleString() : ''}
                                    </div>
                                </div>
                            </div>
                        </li>
                    `).join('')}
                </ul>
            `;
        },

        /**
         * Get activity icon
         */
        getActivityIcon: function (type) {
            const iconMap = {
                'create': 'bi-plus-circle',
                'update': 'bi-pencil',
                'delete': 'bi-trash',
                'complete': 'bi-check-circle',
                'approve': 'bi-check2-square',
                'reject': 'bi-x-circle',
                'comment': 'bi-chat',
                'upload': 'bi-upload'
            };
            return iconMap[type] || 'bi-circle';
        },

        /**
         * Render My Day summary for the header dropdown (at-a-glance).
         */
        renderMyDayDropdownSummary: function (data) {
            if (!data) return '<p class="text-muted small mb-0">Unable to load. <a href="#" route="my-day">Open My Day</a></p>';
            var role = data.role || '';
            var tasks = data.tasks || [];
            var dueItems = data.dueItems || [];
            var watching = data.watching || [];
            var recentActivity = data.recentActivity || [];
            var taskCount = Array.isArray(tasks) ? tasks.length : 0;
            var dueCount = Array.isArray(dueItems) ? dueItems.length : 0;
            var watchCount = Array.isArray(watching) ? watching.length : 0;
            var recent = Array.isArray(recentActivity) ? recentActivity.slice(0, 3) : [];
            var lines = [];
            lines.push('<div class="my-day-summary mb-2">');
            if (role) lines.push('<span class="badge bg-primary mb-2">' + (role.replace(/_/g, ' ')) + '</span>');
            lines.push('<div class="d-flex flex-wrap gap-2 small mb-2">');
            lines.push('<span class="text-muted"><i class="fas fa-list-check me-1"></i>' + taskCount + ' tasks</span>');
            lines.push('<span class="text-muted"><i class="fas fa-calendar-check me-1"></i>' + dueCount + ' due</span>');
            lines.push('<span class="text-muted"><i class="fas fa-eye me-1"></i>' + watchCount + ' watching</span>');
            lines.push('</div>');
            if (recent.length > 0) {
                lines.push('<div class="recent-activity-summary small">');
                lines.push('<div class="text-muted mb-1">Recent activity</div>');
                recent.forEach(function (a) {
                    var desc = (a.description || a.title || '').toString().slice(0, 50);
                    if ((a.description || a.title || '').length > 50) desc += '…';
                    var ts = a.activity_timestamp || a.timestamp;
                    var timeStr = ts ? (function () { var d = new Date(ts); var n = (Date.now() - d) / 60000; if (n < 60) return Math.round(n) + 'm ago'; if (n < 1440) return Math.round(n / 60) + 'h ago'; return Math.round(n / 1440) + 'd ago'; })() : '';
                    lines.push('<div class="d-flex justify-content-between align-items-start mb-1"><span class="me-2">' + desc + '</span><span class="text-muted">' + timeStr + '</span></div>');
                });
                lines.push('</div>');
            } else {
                lines.push('<p class="text-muted small mb-0">No recent activity.</p>');
            }
            lines.push('</div>');
            return lines.join('');
        },

        /**
         * Toggle task completion
         */
        toggleTask: async function (taskId, completed) {
            try {
                if (typeof dataFunctions !== 'undefined' && dataFunctions.callFunction) {
                    await dataFunctions.callFunction('update_workflow_task', {
                        p_task_id: taskId,
                        p_status: completed ? 'completed' : 'pending'
                    }, null, { useCache: false });
                    
                    // Refresh workflow view
                    const data = await this.getMyDayData();
                    this.renderMyDay(data, 'my-day-container');
                }
            } catch (error) {
                console.error('Error toggling task:', error);
            }
        },

        /**
         * Execute task action
         */
        executeTask: function (taskId, actionUrl) {
            if (actionUrl && typeof _appRouter !== 'undefined' && _appRouter.loadContent) {
                const route = actionUrl.startsWith('#') ? actionUrl.substring(1) : actionUrl;
                _appRouter.loadContent(route);
            }
        },

        /**
         * Handle due item
         */
        handleDueItem: function (itemId, actionUrl) {
            if (actionUrl && typeof _appRouter !== 'undefined' && _appRouter.loadContent) {
                const route = actionUrl.startsWith('#') ? actionUrl.substring(1) : actionUrl;
                _appRouter.loadContent(route);
            }
        },

        /**
         * Handle watching item
         */
        handleWatchingItem: function (itemId, actionUrl) {
            if (actionUrl && typeof _appRouter !== 'undefined' && _appRouter.loadContent) {
                const route = actionUrl.startsWith('#') ? actionUrl.substring(1) : actionUrl;
                _appRouter.loadContent(route);
            }
        },

        /**
         * Snooze a task: hidden from its role until tomorrow 07:00, then it comes back by itself.
         * super_user still sees it, marked "Snoozed until …". (The old version sent a time that
         * update_workflow_task never accepted, so it always failed.)
         */
        snoozeTask: async function (taskId) {
            try {
                if (typeof dataFunctions !== 'undefined' && dataFunctions.callFunction) {
                    const until = new Date();
                    until.setDate(until.getDate() + 1);
                    until.setHours(7, 0, 0, 0);

                    const res = await dataFunctions.callFunction('snooze_workflow_task', {
                        p_task_id: taskId,
                        p_until: until.toISOString()
                    }, null, { useCache: false });
                    const body = res && res.data !== undefined ? res.data : res;
                    if (!body || body.success === false) throw new Error((body && body.error) || 'Could not snooze the task.');

                    await this.refreshMyDay();

                    if (typeof Swal !== 'undefined') {
                        Swal.fire({
                            icon: 'success',
                            title: 'Task Snoozed',
                            text: 'It will come back tomorrow at 07:00.',
                            timer: 2000,
                            showConfirmButton: false,
                            toast: true,
                            position: 'top-end'
                        });
                    }
                }
            } catch (error) {
                console.error('Error snoozing task:', error);
                if (typeof Swal !== 'undefined') {
                    Swal.fire({
                        icon: 'error',
                        title: 'Error',
                        text: 'Failed to snooze task: ' + error.message
                    });
                }
            }
        },

        /**
         * Dismiss a task (mark as dismissed)
         */
        dismissTask: async function (taskId) {
            try {
                if (typeof Swal !== 'undefined') {
                    const result = await Swal.fire({
                        title: 'Dismiss Task?',
                        text: 'This task will be removed from your view. You can still access it from the main module.',
                        icon: 'question',
                        showCancelButton: true,
                        confirmButtonText: 'Yes, dismiss',
                        cancelButtonText: 'Cancel'
                    });

                    if (!result.isConfirmed) return;
                }

                if (typeof dataFunctions !== 'undefined' && dataFunctions.callFunction) {
                    await dataFunctions.callFunction('update_workflow_task', {
                        p_task_id: taskId,
                        p_status: 'dismissed'
                    }, null, { useCache: false });
                    
                    // Refresh workflow view
                    const data = await this.getMyDayData();
                    this.renderMyDay(data, 'my-day-container');
                    
                    if (typeof Swal !== 'undefined') {
                        Swal.fire({
                            icon: 'success',
                            title: 'Task Dismissed',
                            timer: 2000,
                            showConfirmButton: false,
                            toast: true,
                            position: 'top-end'
                        });
                    }
                }
            } catch (error) {
                console.error('Error dismissing task:', error);
                if (typeof Swal !== 'undefined') {
                    Swal.fire({
                        icon: 'error',
                        title: 'Error',
                        text: 'Failed to dismiss task: ' + error.message
                    });
                }
            }
        },

        /**
         * Complete a due item
         */
        completeDueItem: async function (itemId) {
            try {
                if (typeof dataFunctions !== 'undefined' && dataFunctions.callFunction) {
                    await dataFunctions.callFunction('update_due_item', {
                        p_item_id: itemId,
                        p_status: 'completed'
                    }, null, { useCache: false });
                    
                    // Refresh workflow view
                    const data = await this.getMyDayData();
                    this.renderMyDay(data, 'my-day-container');
                    
                    if (typeof Swal !== 'undefined') {
                        Swal.fire({
                            icon: 'success',
                            title: 'Item Completed',
                            timer: 2000,
                            showConfirmButton: false,
                            toast: true,
                            position: 'top-end'
                        });
                    }
                }
            } catch (error) {
                console.error('Error completing due item:', error);
                if (typeof Swal !== 'undefined') {
                    Swal.fire({
                        icon: 'error',
                        title: 'Error',
                        text: 'Failed to complete item: ' + error.message
                    });
                }
            }
        },

        /**
         * Snooze a due item for 1 day
         */
        snoozeDueItem: async function (itemId) {
            try {
                if (typeof dataFunctions !== 'undefined' && dataFunctions.callFunction) {
                    const tomorrow = new Date();
                    tomorrow.setDate(tomorrow.getDate() + 1);
                    const dateString = tomorrow.toISOString().split('T')[0]; // YYYY-MM-DD
                    
                    await dataFunctions.callFunction('update_due_item', {
                        p_item_id: itemId,
                        p_due_date: dateString
                    }, null, { useCache: false });
                    
                    // Refresh workflow view
                    const data = await this.getMyDayData();
                    this.renderMyDay(data, 'my-day-container');
                    
                    if (typeof Swal !== 'undefined') {
                        Swal.fire({
                            icon: 'success',
                            title: 'Item Snoozed',
                            text: 'Item will reappear tomorrow',
                            timer: 2000,
                            showConfirmButton: false,
                            toast: true,
                            position: 'top-end'
                        });
                    }
                }
            } catch (error) {
                console.error('Error snoozing due item:', error);
                if (typeof Swal !== 'undefined') {
                    Swal.fire({
                        icon: 'error',
                        title: 'Error',
                        text: 'Failed to snooze item: ' + error.message
                    });
                }
            }
        },

        /**
         * Dismiss a due item
         */
        dismissDueItem: async function (itemId) {
            try {
                if (typeof Swal !== 'undefined') {
                    const result = await Swal.fire({
                        title: 'Dismiss Item?',
                        text: 'This item will be removed from your view.',
                        icon: 'question',
                        showCancelButton: true,
                        confirmButtonText: 'Yes, dismiss',
                        cancelButtonText: 'Cancel'
                    });

                    if (!result.isConfirmed) return;
                }

                if (typeof dataFunctions !== 'undefined' && dataFunctions.callFunction) {
                    await dataFunctions.callFunction('update_due_item', {
                        p_item_id: itemId,
                        p_status: 'dismissed'
                    }, null, { useCache: false });
                    
                    // Refresh workflow view
                    const data = await this.getMyDayData();
                    this.renderMyDay(data, 'my-day-container');
                    
                    if (typeof Swal !== 'undefined') {
                        Swal.fire({
                            icon: 'success',
                            title: 'Item Dismissed',
                            timer: 2000,
                            showConfirmButton: false,
                            toast: true,
                            position: 'top-end'
                        });
                    }
                }
            } catch (error) {
                console.error('Error dismissing due item:', error);
                if (typeof Swal !== 'undefined') {
                    Swal.fire({
                        icon: 'error',
                        title: 'Error',
                        text: 'Failed to dismiss item: ' + error.message
                    });
                }
            }
        },

        /**
         * Snooze a watching item for 1 day
         */
        snoozeWatchingItem: async function (itemId) {
            try {
                if (typeof dataFunctions !== 'undefined' && dataFunctions.callFunction) {
                    // Temporarily deactivate the item (will be reactivated by system after period)
                    // Note: The database function will handle snooze logic
                    await dataFunctions.callFunction('update_watching_item', {
                        p_item_id: itemId,
                        p_is_active: false
                    }, null, { useCache: false });
                    
                    // Refresh workflow view
                    const data = await this.getMyDayData();
                    this.renderMyDay(data, 'my-day-container');
                    
                    if (typeof Swal !== 'undefined') {
                        Swal.fire({
                            icon: 'success',
                            title: 'Item Snoozed',
                            text: 'Item will reappear tomorrow',
                            timer: 2000,
                            showConfirmButton: false,
                            toast: true,
                            position: 'top-end'
                        });
                    }
                }
            } catch (error) {
                console.error('Error snoozing watching item:', error);
                if (typeof Swal !== 'undefined') {
                    Swal.fire({
                        icon: 'error',
                        title: 'Error',
                        text: 'Failed to snooze item: ' + error.message
                    });
                }
            }
        },

        /**
         * Dismiss a watching item (stop watching)
         */
        dismissWatchingItem: async function (itemId) {
            try {
                if (typeof Swal !== 'undefined') {
                    const result = await Swal.fire({
                        title: 'Stop Watching?',
                        text: 'This item will be removed from your watching list.',
                        icon: 'question',
                        showCancelButton: true,
                        confirmButtonText: 'Yes, stop watching',
                        cancelButtonText: 'Cancel'
                    });

                    if (!result.isConfirmed) return;
                }

                if (typeof dataFunctions !== 'undefined' && dataFunctions.callFunction) {
                    await dataFunctions.callFunction('update_watching_item', {
                        p_item_id: itemId,
                        p_is_active: false
                    }, null, { useCache: false });
                    
                    // Refresh workflow view
                    const data = await this.getMyDayData();
                    this.renderMyDay(data, 'my-day-container');
                    
                    if (typeof Swal !== 'undefined') {
                        Swal.fire({
                            icon: 'success',
                            title: 'Stopped Watching',
                            timer: 2000,
                            showConfirmButton: false,
                            toast: true,
                            position: 'top-end'
                        });
                    }
                }
            } catch (error) {
                console.error('Error dismissing watching item:', error);
                if (typeof Swal !== 'undefined') {
                    Swal.fire({
                        icon: 'error',
                        title: 'Error',
                        text: 'Failed to stop watching: ' + error.message
                    });
                }
            }
        }
    };
}();

// Create global instance
const workflowViews = _workflowViews;
window.workflowViews = workflowViews;

