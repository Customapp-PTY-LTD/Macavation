/**
 * Remembered page views (Speedy, 11 Dec 2026): a page opens the way it was left - the period, sort,
 * filters - instead of falling back to its default each time you come back.
 *
 *   MacRemember.get('receiving.period', 'all')     the saved value, or the fallback
 *   MacRemember.set('receiving.period', 'YE2027')  save it (null removes it)
 *
 * Kept in this browser (localStorage) under "mac.remember.<key>", per device like the other
 * remembered choices (Table / Board, Hide cracking). Private mode or a full store just means
 * nothing is remembered; the page still works.
 */
var MacRemember = (function () {
    'use strict';
    var PREFIX = 'mac.remember.';

    function get(key, fallback) {
        try {
            var raw = window.localStorage.getItem(PREFIX + key);
            if (raw == null) return fallback;
            var v = JSON.parse(raw);
            return v == null ? fallback : v;
        } catch (e) {
            return fallback;
        }
    }

    function set(key, value) {
        try {
            if (value == null) window.localStorage.removeItem(PREFIX + key);
            else window.localStorage.setItem(PREFIX + key, JSON.stringify(value));
        } catch (e) { /* private mode or full: not remembered */ }
    }

    return { get: get, set: set };
})();
