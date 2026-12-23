-- Production without the dashboard again (23 Dec 2026). The dashboard key was given back to
-- Production Manager as a hotfix while the router looped on Access Denied for roles without it.
-- The router fix (#405/#406: appRouter.homeRoute) is live, so that role now lands on My Day and the
-- key comes off: her menu is My Day, Production, Stockholding, Sales and Batch overview.
DELETE FROM public.role_features rf
USING public.roles r, public.features f
WHERE rf.role_id = r.id AND rf.feature_id = f.id
  AND r.role_name = 'Production Manager' AND f.key = 'dashboard';
