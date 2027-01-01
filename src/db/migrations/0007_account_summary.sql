-- Keep the existing function signature and grants. The SQL gateway rejects
-- nested SELECTs, so aggregate in a helper and keep the public function a loop.
CREATE OR REPLACE FUNCTION public.p1_helper_account_summary_stats(p_account_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT jsonb_build_object(
    'dayCount', count(DISTINCT e.day)::integer,
    'latestDay', max(e.day)
  )
  FROM public.entries e
  WHERE e.owner = p_account_id
$function$;
REVOKE ALL ON FUNCTION public.p1_helper_account_summary_stats(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.p1_account_summary(p_account_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  r record;
  v_stats jsonb;
BEGIN
  FOR r IN
    SELECT a.id, a.zone, a.display_name
    FROM public.accounts a
    WHERE a.id = p_account_id
  LOOP
    v_stats := public.p1_helper_account_summary_stats(p_account_id);
    RETURN jsonb_build_object(
      'accountKey', r.id::text,
      'zone', r.zone,
      'displayName', r.display_name,
      'dayCount', v_stats->'dayCount',
      'latestDay', v_stats->'latestDay'
    );
  END LOOP;
  RETURN NULL;
END;
$function$;
