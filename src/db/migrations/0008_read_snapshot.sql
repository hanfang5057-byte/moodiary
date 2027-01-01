-- The existing lookup stays available to older servers and non-reading routes.
CREATE OR REPLACE FUNCTION public.p1_read_session(p_token_hash text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT jsonb_build_object(
    'accountKey', a.id::text,
    'zone', a.zone,
    'expiresAtMs', (extract(epoch FROM s.expires_at) * 1000)::bigint,
    'committedSeq', a.committed_seq
  )
  FROM public.sessions s
  JOIN public.accounts a ON a.id = s.account_id
  WHERE s.token_hash = p_token_hash
$function$;
REVOKE ALL ON FUNCTION public.p1_read_session(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.p1_read_session(text) TO service_role;
