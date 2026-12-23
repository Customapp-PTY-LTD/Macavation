-- Unused accounts off (23 Dec 2026, Henry). Three accounts with no activity on production and
-- no use in code or tests: a generic admin, a super user and one with no role. Switched off and
-- their role removed, like the throwaway accounts in 20261223120000. Nothing is deleted: to bring
-- one back, set is_active = true and give it a role in User & access.
UPDATE public.users
SET is_active = false, role_id = NULL, role = NULL
WHERE lower(email) IN ('admin@macavation.com', 'kayla@customapp.co.za', 'ai-review@customapp.co.za')
  AND (is_active OR role_id IS NOT NULL);
