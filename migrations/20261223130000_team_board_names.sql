-- Team board names (23 Dec 2026): people with no first name showed as their email's lowercase
-- start ("pete", "jon"). Capitalise that fallback ("Pete", "Jon"). Display only; users untouched.
CREATE OR REPLACE FUNCTION public._tb_user_name(p_user_id uuid)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
    SELECT COALESCE(NULLIF(btrim(concat_ws(' ', u.first_name, u.last_name)), ''), initcap(split_part(u.email, '@', 1)))
    FROM public.users u WHERE u.id = p_user_id;
$$;
REVOKE ALL ON FUNCTION public._tb_user_name(uuid) FROM PUBLIC, anon, authenticated;
