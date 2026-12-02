-- Stock alerts must clear themselves when they no longer apply (as MacView works them out live).
--
-- Before: evaluate_stock_alerts skipped any product with no active rule, and its auto-clear only
-- touched TODAY's key (STKRULE-<product>-<style>-YYYYMMDD), so an alert raised on an earlier day
-- never cleared. DEV had 16 active "Low stock: Protein *" alerts (7 Jul - 16 Aug) and 0 rules.
--
-- Now, on every run:
--   1. a product/style that is evaluated and NOT at/below its rule minimum has every open
--      STKRULE alert for that product/style resolved, whatever date is in the key;
--   2. open STKRULE alerts whose rule no longer exists or is inactive are resolved.
-- Raising behaviour is unchanged. Rows are resolved with UPDATE (same fields the function and
-- resolve_dashboard_alert already use); no rows are removed.
-- Section 3 is a one-off clean-up of the alerts that are already stale.

CREATE OR REPLACE FUNCTION public.evaluate_stock_alerts(p_observations jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_obs jsonb;
    v_pt text;
    v_style text;
    v_qty numeric;
    v_rule public.stock_alert_rules%ROWTYPE;
    v_key text;
    v_prefix text;
    v_raised int := 0;
    v_checked int := 0;
    v_cleared int := 0;
    v_n int;
BEGIN
    IF p_observations IS NULL OR jsonb_typeof(p_observations) <> 'array' THEN
        RETURN jsonb_build_object('success', false, 'error', 'observations must be a JSON array');
    END IF;

    -- Alerts whose rule was removed or switched off: resolve them (key = STKRULE-<product>-<style>-YYYYMMDD).
    UPDATE public.dashboard_alerts a
    SET status = 'resolved', resolved_at = now(), resolved_note = 'Auto-cleared: stock rule removed or inactive'
    WHERE a.status = 'active'
      AND a.batch_number LIKE 'STKRULE-%'
      AND a.batch_number ~ '-[0-9]{8}$'
      AND NOT EXISTS (
          SELECT 1 FROM public.stock_alert_rules r
          WHERE r.is_active = true
            AND ( left(a.batch_number, length(a.batch_number) - 9) = 'STKRULE-' || r.product_type || '-' || r.style
               OR (r.style = '*' AND starts_with(a.batch_number, 'STKRULE-' || r.product_type || '-')) )
      );
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_cleared := v_cleared + v_n;

    FOR v_obs IN SELECT * FROM jsonb_array_elements(p_observations)
    LOOP
        v_pt := lower(trim(coalesce(v_obs->>'product_type', '')));
        v_style := NULLIF(trim(coalesce(v_obs->>'style', '')), '');
        v_qty := NULLIF(trim(coalesce(v_obs->>'qty', '')), '')::numeric;
        IF v_pt = '' OR v_qty IS NULL THEN CONTINUE; END IF;
        v_checked := v_checked + 1;

        SELECT * INTO v_rule FROM public.stock_alert_rules r
        WHERE r.is_active = true AND r.product_type = v_pt
          AND (r.style = v_style OR r.style = '*')
        ORDER BY (r.style = '*') ASC
        LIMIT 1;

        IF NOT FOUND THEN CONTINUE; END IF;  -- no active rule: its open alerts were resolved above

        v_prefix := 'STKRULE-' || v_pt || '-' || coalesce(v_style, 'all');
        v_key := v_prefix || '-' || to_char(current_date, 'YYYYMMDD');

        IF v_qty <= v_rule.min_qty THEN
            IF NOT EXISTS (
                SELECT 1 FROM public.dashboard_alerts
                WHERE batch_number = v_key AND status = 'active'
            ) THEN
                PERFORM public.create_dashboard_alert_simple(
                    'Low stock: ' || initcap(v_pt) || coalesce(' ' || v_style, ''),
                    'On hand ' || v_qty || ' ' || v_rule.unit || ' is at or below the minimum of ' || v_rule.min_qty || ' ' || v_rule.unit || '.',
                    v_key,
                    v_rule.alert_type,
                    v_rule.severity
                );
                v_raised := v_raised + 1;
            END IF;
        ELSE
            -- Above the minimum: clear this product/style's open alerts from ANY day, not just today's.
            UPDATE public.dashboard_alerts
            SET status = 'resolved', resolved_at = now(), resolved_note = 'Auto-cleared: stock recovered above threshold'
            WHERE status = 'active'
              AND batch_number ~ '-[0-9]{8}$'
              AND left(batch_number, length(batch_number) - 9) = v_prefix;
            GET DIAGNOSTICS v_n = ROW_COUNT;
            v_cleared := v_cleared + v_n;
        END IF;
    END LOOP;

    RETURN jsonb_build_object('success', true, 'checked', v_checked, 'raised', v_raised, 'cleared', v_cleared);
END;
$$;

-- ============================================================
-- 3. One-off: resolve the open STKRULE alerts that have no active rule (the 16 stale protein ones on DEV)
-- ============================================================
UPDATE public.dashboard_alerts a
SET status = 'resolved', resolved_at = now(), resolved_note = 'Rule removed - cleared 2 Dec 2026'
WHERE a.status = 'active'
  AND a.batch_number LIKE 'STKRULE-%'
  AND NOT EXISTS (
      SELECT 1 FROM public.stock_alert_rules r
      WHERE r.is_active = true
        AND ( left(a.batch_number, length(a.batch_number) - 9) = 'STKRULE-' || r.product_type || '-' || r.style
           OR (r.style = '*' AND starts_with(a.batch_number, 'STKRULE-' || r.product_type || '-')) )
  );
