-- ============================================================================
-- Yearly customer price review: prompt, new prices, letter, signed acceptance (Henry, 15 Dec 2026)
-- ============================================================================
-- Mike (11 Dec): customer prices are R/kg excl VAT per customer; once a year early in the new year
-- the app should prompt, draft the letter, and the customer signs acceptance; the new prices take
-- effect about a month later. Henry (13 Dec): Pete AND Mike change customer prices (kernel_prices.edit
-- already: Sales Exec + Procurement Lead); currency per customer, rand or US$.
--
-- Prices still live in kernel_style_prices (per customer, dated), read by dispatch/sales/costing in
-- rand. A US$ customer's letter shows US$; what is stored is the rand price at the review's exchange
-- rate, so every rand figure elsewhere stays right. contacts.currency is the customer's currency.
--
--   customer_price_reviews        one per round (normally one a year): effective date, status
--   customer_price_review_lines   one per customer: currency, fx, new prices per style (in that
--                                 currency), letter sent, acceptance (who signed, when, how, signed copy)
--   Accepting writes the customer's prices into kernel_style_prices from the effective date (in rand).
--   Undo is allowed until the effective date.
--   Prompt: costing_settings 'price_review' {on, month, day, notice_days}; a daily check opens My Day
--   task 'price_review_due' (switch task-price-review-due: Sales Exec, Procurement Lead) on/after that
--   day when no review was started this year. Close / start closes it.
--
-- Down: DROP the functions below, cron job 'price-review-check', the two tables, the setting row and
-- the feature. kernel_style_prices rows written by accepted reviews stay (they are real prices).
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.customer_price_reviews (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    title           text NOT NULL,
    effective_from  date NOT NULL,
    status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
    created_by      uuid,
    created_by_name text,
    created_at      timestamptz NOT NULL DEFAULT now(),
    closed_at       timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_customer_price_reviews_one_open ON public.customer_price_reviews ((status)) WHERE status = 'open';

CREATE TABLE IF NOT EXISTS public.customer_price_review_lines (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    review_id        uuid NOT NULL REFERENCES public.customer_price_reviews(id) ON DELETE CASCADE,
    customer_id      uuid NOT NULL REFERENCES public.contacts(id),
    currency         text NOT NULL DEFAULT 'ZAR' CHECK (currency IN ('ZAR', 'USD')),
    fx_rate          numeric(12,4) CHECK (fx_rate IS NULL OR fx_rate > 0),
    prices           jsonb NOT NULL DEFAULT '{}'::jsonb,
    sent_at          timestamptz,
    sent_by_name     text,
    sent_channels    text[],
    accepted_on      date,
    accepted_by      text,
    acceptance_how   text CHECK (acceptance_how IS NULL OR acceptance_how IN ('signed_letter', 'email', 'whatsapp', 'other')),
    acceptance_docs  jsonb NOT NULL DEFAULT '[]'::jsonb,
    recorded_by_name text,
    applied_at       timestamptz,
    note             text,
    updated_at       timestamptz NOT NULL DEFAULT now(),
    UNIQUE (review_id, customer_id)
);
ALTER TABLE public.customer_price_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_price_review_lines ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.customer_price_reviews, public.customer_price_review_lines FROM anon, authenticated;

INSERT INTO public.costing_settings (key, value) VALUES
    ('price_review', '{"on": true, "month": 1, "day": 5, "notice_days": 30}'::jsonb)
ON CONFLICT (key) DO NOTHING;

INSERT INTO public.features (key, name, description, is_active) VALUES
    ('task-price-review-due', 'Tasks: yearly customer price review',
     'Gets a My Day task early in the year to set new customer prices and send the letters (Sales > Prices).', true)
ON CONFLICT (key) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description, is_active = true;
INSERT INTO public.role_features (role_id, feature_id, value)
SELECT r.id, f.id, 'true'
FROM public.features f JOIN public.roles r ON r.role_name IN ('Sales Exec', 'Procurement Lead')
WHERE f.key = 'task-price-review-due'
ON CONFLICT (role_id, feature_id) DO UPDATE SET value = 'true';

-- ----------------------------------------------------------------------------
-- Helpers
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._pr_user_name(p_user_id uuid)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
    SELECT COALESCE(NULLIF(btrim(COALESCE(u.first_name, '') || ' ' || COALESCE(u.last_name, '')), ''), u.email)
    FROM public.users u WHERE u.id = p_user_id;
$$;

-- {style_code: price} with only non-negative numbers, codes that exist in the registry.
CREATE OR REPLACE FUNCTION public._pr_clean_prices(p jsonb)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
    SELECT COALESCE(jsonb_object_agg(r.style_code, round((e.value #>> '{}')::numeric, 4)), '{}'::jsonb)
    FROM jsonb_each(CASE WHEN jsonb_typeof(p) = 'object' THEN p ELSE '{}'::jsonb END) e
    JOIN public.kernel_style_registry r ON r.style_code = e.key
    WHERE (e.value #>> '{}') ~ '^\s*[0-9]+(\.[0-9]+)?\s*$';
$$;

-- Prompt: open the yearly task on/after the set day when no review was started this year.
CREATE OR REPLACE FUNCTION public._price_review_due_check()
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v      jsonb := COALESCE((SELECT value FROM public.costing_settings WHERE key = 'price_review'), '{}'::jsonb);
    v_t    date := public._sast_today();
    v_y    int := extract(year FROM v_t)::int;
    v_day  date;
BEGIN
    BEGIN
        v_day := make_date(v_y, LEAST(GREATEST(COALESCE((v ->> 'month')::int, 1), 1), 12), LEAST(GREATEST(COALESCE((v ->> 'day')::int, 5), 1), 28));
    EXCEPTION WHEN OTHERS THEN v_day := make_date(v_y, 1, 5);
    END;
    -- Prompt for 60 days from the set day (so switching this on late in the year does not prompt for a year gone by).
    IF NOT COALESCE((v ->> 'on')::boolean, true) OR v_t < v_day OR v_t > v_day + 60
       OR EXISTS (SELECT 1 FROM public.customer_price_reviews r WHERE extract(year FROM r.created_at AT TIME ZONE 'Africa/Johannesburg') = v_y) THEN
        PERFORM public._close_tasks('price_review_due', 'price-review:' || v_y);
        RETURN jsonb_build_object('due', false);
    END IF;
    PERFORM public._open_task('price_review_due', 'price-review:' || v_y,
        'Customer prices for ' || v_y || ': start the yearly review',
        'Set each customer''s new prices, send the letters (about ' || COALESCE((v ->> 'notice_days')::int, 30)
        || ' days'' notice) and record who has signed. Sales > Prices > Yearly price review.', NULL, NULL);
    RETURN jsonb_build_object('due', true);
END;
$$;

-- ----------------------------------------------------------------------------
-- Screen data
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_price_review()
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    r  public.customer_price_reviews;
    v  jsonb := COALESCE((SELECT value FROM public.costing_settings WHERE key = 'price_review'), '{}'::jsonb);
BEGIN
    IF NOT (public.portal_actor_sees_prices() AND public.portal_actor_can('kernel_prices.view')) THEN
        RETURN jsonb_build_object('success', false, 'error', 'You do not have access to customer prices.', 'denied', true);
    END IF;
    SELECT * INTO r FROM public.customer_price_reviews WHERE status = 'open' LIMIT 1;
    RETURN jsonb_build_object(
        'success', true, 'today', public._sast_today(),
        'can_edit', public.portal_actor_can('kernel_prices.edit'),
        'settings', jsonb_build_object('on', COALESCE((v ->> 'on')::boolean, true), 'month', COALESCE((v ->> 'month')::int, 1),
                                       'day', COALESCE((v ->> 'day')::int, 5), 'notice_days', COALESCE((v ->> 'notice_days')::int, 30)),
        'styles', COALESCE((SELECT jsonb_agg(style_code ORDER BY category DESC, style_code) FROM public.kernel_style_registry), '[]'::jsonb),
        'past', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', p.id, 'title', p.title, 'effective_from', p.effective_from,
                                  'customers', (SELECT count(*) FROM public.customer_price_review_lines l WHERE l.review_id = p.id),
                                  'accepted', (SELECT count(*) FROM public.customer_price_review_lines l WHERE l.review_id = p.id AND l.accepted_on IS NOT NULL))
                                  ORDER BY p.created_at DESC)
                          FROM (SELECT * FROM public.customer_price_reviews WHERE status = 'closed' ORDER BY created_at DESC LIMIT 5) p), '[]'::jsonb),
        'customers', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', c.id, 'name', COALESCE(NULLIF(btrim(c.trading_name), ''), c.company_name)) ORDER BY COALESCE(NULLIF(btrim(c.trading_name), ''), c.company_name))
                               FROM public.contacts c WHERE c.contact_type IN ('customer', 'kernel_customer', 'both')), '[]'::jsonb),
        'review', CASE WHEN r.id IS NULL THEN NULL ELSE jsonb_build_object(
            'id', r.id, 'title', r.title, 'effective_from', r.effective_from, 'created_by', r.created_by_name, 'created_at', r.created_at,
            'lines', COALESCE((
                SELECT jsonb_agg(jsonb_build_object(
                    'id', l.id, 'customer_id', c.id,
                    'name', COALESCE(NULLIF(btrim(c.trading_name), ''), c.company_name), 'company', c.company_name,
                    'contact', c.primary_contact_name, 'email', c.primary_contact_email, 'phone', c.primary_contact_mobile,
                    'currency', l.currency, 'fx_rate', l.fx_rate, 'prices', l.prices,
                    -- Price each style has the day before the new one starts (rand): what the letter compares with.
                    'current', (SELECT COALESCE(jsonb_object_agg(s.style_code, x.p), '{}'::jsonb)
                                FROM public.kernel_style_registry s
                                CROSS JOIN LATERAL (SELECT public.kernel_style_price_on(s.style_code, c.id, r.effective_from - 1) AS p) x
                                WHERE x.p IS NOT NULL),
                    'own', EXISTS (SELECT 1 FROM public.kernel_style_prices k WHERE k.customer_id = c.id),
                    'sent_at', l.sent_at, 'sent_by', l.sent_by_name, 'sent_channels', l.sent_channels,
                    'accepted_on', l.accepted_on, 'accepted_by', l.accepted_by, 'acceptance_how', l.acceptance_how,
                    'acceptance_docs', l.acceptance_docs, 'recorded_by', l.recorded_by_name, 'applied_at', l.applied_at, 'note', l.note)
                    ORDER BY COALESCE(NULLIF(btrim(c.trading_name), ''), c.company_name))
                FROM public.customer_price_review_lines l JOIN public.contacts c ON c.id = l.customer_id
                WHERE l.review_id = r.id), '[]'::jsonb)) END);
END;
$$;

-- ----------------------------------------------------------------------------
-- Changes (kernel_prices.edit: Pete, Mike, admins)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._pr_can_edit()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$ SELECT public.portal_actor_sees_prices() AND public.portal_actor_can('kernel_prices.edit'); $$;

-- Start the round: every customer with their own prices or a kernel order in the last 12 months,
-- each pre-filled with today's prices (so only changes need typing).
CREATE OR REPLACE FUNCTION public.start_price_review(p_effective_from date, p_title text DEFAULT NULL, p_user_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_id uuid;
    v_t  date := public._sast_today();
    v_n  int;
BEGIN
    IF NOT public._pr_can_edit() THEN RETURN jsonb_build_object('success', false, 'error', 'Only Pete, Mike and admins can change customer prices.'); END IF;
    IF p_effective_from IS NULL OR p_effective_from <= v_t THEN
        RETURN jsonb_build_object('success', false, 'error', 'The new prices must start after today (normally about a month ahead).');
    END IF;
    IF EXISTS (SELECT 1 FROM public.customer_price_reviews WHERE status = 'open') THEN
        RETURN jsonb_build_object('success', false, 'error', 'A price review is already open. Close it first.');
    END IF;
    INSERT INTO public.customer_price_reviews (title, effective_from, created_by, created_by_name)
    VALUES (COALESCE(NULLIF(left(btrim(COALESCE(p_title, '')), 80), ''), 'Prices from ' || to_char(p_effective_from, 'FMDD Mon YYYY')),
            p_effective_from, p_user_id, public._pr_user_name(p_user_id))
    RETURNING id INTO v_id;

    INSERT INTO public.customer_price_review_lines (review_id, customer_id, currency, prices)
    SELECT v_id, c.id, CASE WHEN upper(COALESCE(c.currency, 'ZAR')) = 'USD' THEN 'USD' ELSE 'ZAR' END,
           -- Today's prices are in rand: pre-fill them for rand customers only (US$ customers start blank).
           CASE WHEN upper(COALESCE(c.currency, 'ZAR')) = 'USD' THEN '{}'::jsonb ELSE
           (SELECT COALESCE(jsonb_object_agg(s.style_code, x.p), '{}'::jsonb)
            FROM public.kernel_style_registry s
            CROSS JOIN LATERAL (SELECT public.kernel_style_price_on(s.style_code, c.id, p_effective_from - 1) AS p) x
            WHERE x.p IS NOT NULL) END
    FROM public.contacts c
    WHERE true
      AND (EXISTS (SELECT 1 FROM public.kernel_style_prices k WHERE k.customer_id = c.id)
           OR EXISTS (SELECT 1 FROM public.kernel_dispatch_orders o WHERE o.buyer_contact_id = c.id AND o.created_at > now() - interval '12 months'));
    GET DIAGNOSTICS v_n = ROW_COUNT;
    PERFORM public._price_review_due_check();
    RETURN jsonb_build_object('success', true, 'id', v_id, 'customers', v_n);
END;
$$;

CREATE OR REPLACE FUNCTION public.add_price_review_customer(p_review_id uuid, p_customer_id uuid, p_user_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE r public.customer_price_reviews;
BEGIN
    IF NOT public._pr_can_edit() THEN RETURN jsonb_build_object('success', false, 'error', 'Only Pete, Mike and admins can change customer prices.'); END IF;
    SELECT * INTO r FROM public.customer_price_reviews WHERE id = p_review_id AND status = 'open';
    IF r.id IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'This review is closed.'); END IF;
    IF NOT EXISTS (SELECT 1 FROM public.contacts WHERE id = p_customer_id) THEN RETURN jsonb_build_object('success', false, 'error', 'Customer not found.'); END IF;
    INSERT INTO public.customer_price_review_lines (review_id, customer_id, currency, prices)
    SELECT r.id, c.id, CASE WHEN upper(COALESCE(c.currency, 'ZAR')) = 'USD' THEN 'USD' ELSE 'ZAR' END,
           CASE WHEN upper(COALESCE(c.currency, 'ZAR')) = 'USD' THEN '{}'::jsonb ELSE
           (SELECT COALESCE(jsonb_object_agg(s.style_code, x.p), '{}'::jsonb) FROM public.kernel_style_registry s
            CROSS JOIN LATERAL (SELECT public.kernel_style_price_on(s.style_code, c.id, r.effective_from - 1) AS p) x WHERE x.p IS NOT NULL) END
    FROM public.contacts c WHERE c.id = p_customer_id
    ON CONFLICT (review_id, customer_id) DO NOTHING;
    RETURN jsonb_build_object('success', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.remove_price_review_customer(p_line_id uuid, p_user_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
    IF NOT public._pr_can_edit() THEN RETURN jsonb_build_object('success', false, 'error', 'Only Pete, Mike and admins can change customer prices.'); END IF;
    DELETE FROM public.customer_price_review_lines WHERE id = p_line_id AND sent_at IS NULL AND accepted_on IS NULL;
    IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', 'The letter was already sent; it stays on the list.'); END IF;
    RETURN jsonb_build_object('success', true);
END;
$$;

-- New prices for one customer (in the customer's currency). Not after the customer accepted.
CREATE OR REPLACE FUNCTION public.save_price_review_line(p_line_id uuid, p_currency text, p_fx_rate numeric, p_prices jsonb,
                                                         p_note text DEFAULT NULL, p_user_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    l   public.customer_price_review_lines;
    v_p jsonb := public._pr_clean_prices(p_prices);
BEGIN
    IF NOT public._pr_can_edit() THEN RETURN jsonb_build_object('success', false, 'error', 'Only Pete, Mike and admins can change customer prices.'); END IF;
    SELECT l2.* INTO l FROM public.customer_price_review_lines l2 JOIN public.customer_price_reviews r ON r.id = l2.review_id AND r.status = 'open'
    WHERE l2.id = p_line_id FOR UPDATE OF l2;
    IF l.id IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'Line not found (or the review is closed).'); END IF;
    IF l.accepted_on IS NOT NULL THEN RETURN jsonb_build_object('success', false, 'error', 'The customer already accepted these prices. Undo the acceptance first.'); END IF;
    IF p_currency NOT IN ('ZAR', 'USD') THEN RETURN jsonb_build_object('success', false, 'error', 'Choose rand or US dollar.'); END IF;
    IF p_currency = 'USD' AND (p_fx_rate IS NULL OR p_fx_rate <= 0) THEN
        RETURN jsonb_build_object('success', false, 'error', 'Type the exchange rate (rand per US$) used to store the prices in rand.');
    END IF;
    IF v_p = '{}'::jsonb THEN RETURN jsonb_build_object('success', false, 'error', 'Type at least one price.'); END IF;
    UPDATE public.customer_price_review_lines
       SET currency = p_currency, fx_rate = CASE WHEN p_currency = 'USD' THEN round(p_fx_rate, 4) END, prices = v_p,
           note = NULLIF(left(btrim(COALESCE(p_note, '')), 300), ''), updated_at = now()
     WHERE id = l.id;
    UPDATE public.contacts SET currency = p_currency WHERE id = l.customer_id AND COALESCE(currency, '') IS DISTINCT FROM p_currency;
    RETURN jsonb_build_object('success', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.mark_price_letter_sent(p_line_id uuid, p_channels text[], p_user_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE v_ch text[];
BEGIN
    IF NOT public._pr_can_edit() THEN RETURN jsonb_build_object('success', false, 'error', 'Only Pete, Mike and admins can change customer prices.'); END IF;
    SELECT array_agg(DISTINCT x) INTO v_ch FROM unnest(COALESCE(p_channels, '{}')) x WHERE x IN ('email', 'whatsapp', 'post', 'other');
    IF v_ch IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'Say how the letter was sent.'); END IF;
    UPDATE public.customer_price_review_lines
       SET sent_at = COALESCE(sent_at, now()), sent_by_name = COALESCE(sent_by_name, public._pr_user_name(p_user_id)),
           sent_channels = ARRAY(SELECT DISTINCT unnest(COALESCE(sent_channels, '{}') || v_ch)), updated_at = now()
     WHERE id = p_line_id AND prices <> '{}'::jsonb;
    IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', 'Save the new prices first.'); END IF;
    RETURN jsonb_build_object('success', true);
END;
$$;

-- The customer accepted: record it and write the prices (in rand) from the review's start date.
CREATE OR REPLACE FUNCTION public.record_price_acceptance(p_line_id uuid, p_accepted_on date, p_accepted_by text, p_how text,
                                                          p_documents jsonb DEFAULT '[]'::jsonb, p_user_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    l     public.customer_price_review_lines;
    r     public.customer_price_reviews;
    v_who text := NULLIF(left(btrim(COALESCE(p_accepted_by, '')), 120), '');
    v_docs jsonb := COALESCE(p_documents, '[]'::jsonb);
    v_n   int;
BEGIN
    IF NOT public._pr_can_edit() THEN RETURN jsonb_build_object('success', false, 'error', 'Only Pete, Mike and admins can change customer prices.'); END IF;
    SELECT * INTO l FROM public.customer_price_review_lines WHERE id = p_line_id FOR UPDATE;
    SELECT * INTO r FROM public.customer_price_reviews WHERE id = l.review_id;
    IF l.id IS NULL OR r.status <> 'open' THEN RETURN jsonb_build_object('success', false, 'error', 'Line not found (or the review is closed).'); END IF;
    IF l.accepted_on IS NOT NULL THEN RETURN jsonb_build_object('success', false, 'error', 'Already accepted.'); END IF;
    IF l.sent_at IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'Mark the letter as sent first.'); END IF;
    IF v_who IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'Type who accepted for the customer.'); END IF;
    IF p_how NOT IN ('signed_letter', 'email', 'whatsapp', 'other') THEN RETURN jsonb_build_object('success', false, 'error', 'Say how they accepted.'); END IF;
    IF p_accepted_on IS NULL OR p_accepted_on > public._sast_today() THEN RETURN jsonb_build_object('success', false, 'error', 'The date must be today or earlier.'); END IF;
    IF jsonb_typeof(v_docs) <> 'array' OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_docs) d
                                                  WHERE COALESCE(d ->> 'file_link', '') !~* '^https://') THEN
        RETURN jsonb_build_object('success', false, 'error', 'The signed copy must be an uploaded file.');
    END IF;
    IF l.currency = 'USD' AND l.fx_rate IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'Type the exchange rate first.'); END IF;

    INSERT INTO public.kernel_style_prices (style_code, customer_id, price_per_kg, effective_from, created_by)
    SELECT e.key, l.customer_id, round((e.value #>> '{}')::numeric * CASE WHEN l.currency = 'USD' THEN l.fx_rate ELSE 1 END, 4),
           r.effective_from, p_user_id
    FROM jsonb_each(l.prices) e
    ON CONFLICT (style_code, COALESCE(customer_id, '00000000-0000-0000-0000-000000000000'::uuid), effective_from)
    DO UPDATE SET price_per_kg = EXCLUDED.price_per_kg, created_by = EXCLUDED.created_by, created_at = now();
    GET DIAGNOSTICS v_n = ROW_COUNT;

    UPDATE public.customer_price_review_lines
       SET accepted_on = p_accepted_on, accepted_by = v_who, acceptance_how = p_how, acceptance_docs = v_docs,
           recorded_by_name = public._pr_user_name(p_user_id), applied_at = now(), updated_at = now()
     WHERE id = l.id;
    RETURN jsonb_build_object('success', true, 'prices_written', v_n);
END;
$$;

-- Undo (only before the prices start): removes the prices it wrote.
CREATE OR REPLACE FUNCTION public.undo_price_acceptance(p_line_id uuid, p_user_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    l public.customer_price_review_lines;
    r public.customer_price_reviews;
BEGIN
    IF NOT public._pr_can_edit() THEN RETURN jsonb_build_object('success', false, 'error', 'Only Pete, Mike and admins can change customer prices.'); END IF;
    SELECT * INTO l FROM public.customer_price_review_lines WHERE id = p_line_id FOR UPDATE;
    SELECT * INTO r FROM public.customer_price_reviews WHERE id = l.review_id;
    IF l.id IS NULL OR l.accepted_on IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'Nothing to undo.'); END IF;
    IF r.effective_from <= public._sast_today() THEN
        RETURN jsonb_build_object('success', false, 'error', 'These prices have started. Change them on the customer''s own prices instead.');
    END IF;
    DELETE FROM public.kernel_style_prices k
     WHERE k.customer_id = l.customer_id AND k.effective_from = r.effective_from AND k.style_code IN (SELECT jsonb_object_keys(l.prices));
    UPDATE public.customer_price_review_lines
       SET accepted_on = NULL, accepted_by = NULL, acceptance_how = NULL, acceptance_docs = '[]'::jsonb, recorded_by_name = NULL,
           applied_at = NULL, updated_at = now()
     WHERE id = l.id;
    RETURN jsonb_build_object('success', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.close_price_review(p_review_id uuid, p_user_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
    IF NOT public._pr_can_edit() THEN RETURN jsonb_build_object('success', false, 'error', 'Only Pete, Mike and admins can change customer prices.'); END IF;
    UPDATE public.customer_price_reviews SET status = 'closed', closed_at = now() WHERE id = p_review_id AND status = 'open';
    IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', 'This review is already closed.'); END IF;
    RETURN jsonb_build_object('success', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.save_price_review_settings(p_settings jsonb, p_user_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_m int := (p_settings ->> 'month')::int;
    v_d int := (p_settings ->> 'day')::int;
    v_n int := (p_settings ->> 'notice_days')::int;
BEGIN
    IF NOT public._pr_can_edit() THEN RETURN jsonb_build_object('success', false, 'error', 'Only Pete, Mike and admins can change customer prices.'); END IF;
    IF v_m IS NULL OR v_m NOT BETWEEN 1 AND 12 OR v_d IS NULL OR v_d NOT BETWEEN 1 AND 28 OR v_n IS NULL OR v_n NOT BETWEEN 7 AND 120 THEN
        RETURN jsonb_build_object('success', false, 'error', 'Choose a month, a day from 1 to 28 and a notice of 7 to 120 days.');
    END IF;
    INSERT INTO public.costing_settings (key, value, updated_by, updated_at)
    VALUES ('price_review', jsonb_build_object('on', COALESCE((p_settings ->> 'on')::boolean, true), 'month', v_m, 'day', v_d, 'notice_days', v_n), p_user_id, now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now();
    PERFORM public._price_review_due_check();
    RETURN jsonb_build_object('success', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.cron_price_review_check()
RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path = public
AS $$ SELECT public._price_review_due_check(); $$;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
        PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'price-review-check';
        PERFORM cron.schedule('price-review-check', '40 3 * * *', 'SELECT public.cron_price_review_check()');
    END IF;
END $$;

REVOKE ALL ON FUNCTION public._pr_user_name(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._pr_clean_prices(jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._pr_can_edit() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._price_review_due_check() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cron_price_review_check() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_price_review() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.start_price_review(date, text, uuid) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.add_price_review_customer(uuid, uuid, uuid) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.remove_price_review_customer(uuid, uuid) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_price_review_line(uuid, text, numeric, jsonb, text, uuid) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mark_price_letter_sent(uuid, text[], uuid) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_price_acceptance(uuid, date, text, text, jsonb, uuid) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.undo_price_acceptance(uuid, uuid) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.close_price_review(uuid, uuid) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_price_review_settings(jsonb, uuid) TO anon, authenticated, service_role;

SELECT public._price_review_due_check();

NOTIFY pgrst, 'reload schema';
