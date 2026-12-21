-- ============================================================================
-- Draft grower scale + draft SAMAC levy (Henry, 21 Dec 2026)
-- ============================================================================
-- MADE-UP numbers until Mike sends the real season scale and levy rate. Both are is_draft = true, so
-- Margins ignore them (20261221100000) and statements on them cannot be approved or sent.
-- Change them in Costs settings > Grower pay and untick Draft once they are real.
--   Scale: price per kg sound kernel by SKR: 0 % R180, 25 % R195, 28 % R210, 31 % R225, 34 % R240.
--   Levy:  SAMAC levy R0.50 per kg wet nut-in-shell.
-- Also marks the leftover one-day test scale ('settlement validation', 15 Oct 2026, R0.05) as draft:
-- it was costing the one 15 Oct delivery at R0.05 per kg sound kernel on Margins.
-- Down: DELETE the two rows named 'DRAFT ...' below; UPDATE the test scale SET is_draft = false.
-- Idempotent.
-- ============================================================================

INSERT INTO public.grower_price_scales (name, currency, valid_from, valid_to, bands, notes, is_draft)
SELECT 'DRAFT 2026 season (made up)', 'ZAR', DATE '2026-01-01', NULL,
       '[{"from_pct":0,"price_per_kg":180},{"from_pct":25,"price_per_kg":195},{"from_pct":28,"price_per_kg":210},{"from_pct":31,"price_per_kg":225},{"from_pct":34,"price_per_kg":240}]'::jsonb,
       'Made-up prices until Mike sends the real scale. Not used for Margins.', true
WHERE NOT EXISTS (SELECT 1 FROM public.grower_price_scales WHERE is_active AND valid_from = DATE '2026-01-01');

INSERT INTO public.grower_deductions (label, basis, rate, valid_from, valid_to, notes, is_draft)
SELECT 'SAMAC levy', 'per_kg_nis', 0.50, DATE '2026-01-01', NULL, 'DRAFT made-up rate until Mike confirms the real one.', true
WHERE NOT EXISTS (SELECT 1 FROM public.grower_deductions WHERE is_active AND label = 'SAMAC levy');

UPDATE public.grower_price_scales SET is_draft = true, updated_at = now()
 WHERE is_active AND NOT is_draft AND notes = 'settlement validation' AND valid_from = DATE '2026-10-15' AND valid_to = DATE '2026-10-15';
