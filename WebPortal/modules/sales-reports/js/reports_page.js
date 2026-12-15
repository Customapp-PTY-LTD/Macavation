/**
 * Management reports page — the Reports / All figures tabs.
 *
 * Since 15 Dec 2026 (Henry) the Reports tab is the only report: MacView's live A4 report
 * (mv_reports.js), sent on WhatsApp from its own toolbar. The old Weekly report / Monthly report tabs
 * (an embedded report_editor over report_instances) are gone; "Who gets these reports"
 * (#reportsPaneRecipients, filled by report_list_grid.js) now sits under the Reports tab.
 *
 * Contract with the rest of the module:
 *   - report_list.html provides #reportsTabs, #reportsPaneMacview, #reportsPaneRecipients,
 *     #reportsPaneAll / #reportsAllHost and the #reportWhatsappSendModal markup.
 *   - report_list_grid.js (the router entry) calls _reportsPage.init() / destroy().
 *
 * Events are namespaced ".reportsPage" and removed by destroy() / the start of init().
 */
var _reportsPage = function () {
    'use strict';

    var state = { tab: 'macview', allShown: false, initHostEl: null };

    function showTab(tab) {
        if (tab !== 'all' && tab !== 'macview') tab = 'macview';
        state.tab = tab;
        $('#reportsTabs [data-reports-tab]').each(function () {
            $(this).toggleClass('active', $(this).attr('data-reports-tab') === tab);
        });
        $('#reportsPaneMacview').toggleClass('d-none', tab !== 'macview');
        $('#reportsPaneRecipients').toggleClass('d-none', tab !== 'macview');
        $('#reportsPaneAll').toggleClass('d-none', tab !== 'all');
        if (tab === 'macview') {
            if (window._mvReports && window._mvReports.show) window._mvReports.show(document.getElementById('reportsPaneMacview'));
            return;
        }
        if (!state.allShown) {
            state.allShown = true;
            if (window._reportsAllFigures && window._reportsAllFigures.show) window._reportsAllFigures.show();
        }
    }

    function bindEvents() {
        $(document).on('click.reportsPage', '#reportsTabs [data-reports-tab]', function () {
            showTab($(this).attr('data-reports-tab'));
        });
    }

    function init() {
        var hostEl = document.getElementById('reportsPaneMacview');
        if (!hostEl) return;
        // The router handler and the grid's own ready-handler can both call init for one page load.
        if (state.initHostEl === hostEl) return;
        destroy();
        state.initHostEl = hostEl;
        state.allShown = false;
        bindEvents();
        showTab('macview');
    }

    function destroy() {
        $(document).off('.reportsPage');
        if (window._mvReports && window._mvReports.destroy) window._mvReports.destroy();
        state.initHostEl = null;
        // Bootstrap moves an open modal under <body>; take it away with the page.
        $('body > #reportWhatsappSendModal').remove();
    }

    // Kept for report_list_grid.js, which still calls them: there is no report list to reload or open.
    function reload() { return Promise.resolve(); }
    function openInstance() { showTab('macview'); return Promise.resolve(false); }

    return { init: init, openInstance: openInstance, destroy: destroy, reload: reload };
}();

window._reportsPage = _reportsPage;
