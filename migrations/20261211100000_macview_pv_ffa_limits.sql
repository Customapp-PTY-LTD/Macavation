-- PV and FFA limits as in MacView (user decision, 11 Dec 2026, after Speedy asked for the
-- Receiving colours). MacView's settings never changed its built-in limits:
--   PV  marginal from 2.5, overspec from 3.5      FFA  marginal from 0.5, overspec from 0.75
-- Ours are "green up to", "amber up to" (direction max, _spec_band), and results are typed to two
-- decimals, so 2.49 / 3.49 and 0.49 / 0.74 put 2.50 and 3.50 (0.50, 0.75) in the same band as MacView.
--
-- These limits also drive the lab check (_kernel_intake_lab) and automatic release: a delivery with
-- PV >= 3.50 or FFA >= 0.75 is now overspec and held for a decision. Prod had no limits before.
-- Moisture is left as it is (MacView had no moisture limit).
--
-- Idempotent.

UPDATE public.sample_spec_thresholds
SET direction = 'max', green_limit = 2.49, yellow_limit = 3.49, updated_at = now()
WHERE test_key = 'pv';

UPDATE public.sample_spec_thresholds
SET direction = 'max', green_limit = 0.49, yellow_limit = 0.74, updated_at = now()
WHERE test_key = 'ffa';
