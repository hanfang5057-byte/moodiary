-- Invalidate legacy scoped tokens before changing their authority. Keep accounts and entries.
DROP FUNCTION IF EXISTS public.p1_session_create(text,text,text,text,text,timestamptz);
DROP FUNCTION IF EXISTS public.p1_permission_set(uuid,boolean,integer,text);
DROP FUNCTION IF EXISTS public.p1_helper_session_insert(text,uuid,text,integer,timestamptz);
DROP FUNCTION IF EXISTS public.p1_helper_confirmation_insert(text,uuid);
DROP TABLE IF EXISTS public.permission_confirmation_uses;
-- Makers can replay 0002, whose legacy SQL helper references this column.
-- New sessions omit it. Never invalidate them when deploying again.
ALTER TABLE public.sessions ALTER COLUMN scope DROP NOT NULL;
DELETE FROM public.sessions WHERE scope IS NOT NULL;

CREATE OR REPLACE FUNCTION public.p1_helper_session_insert(
  p_token_hash text,
  p_account_id uuid,
  p_revision integer,
  p_expires_at timestamptz
)
RETURNS integer
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  INSERT INTO public.sessions (token_hash, account_id, issued_revision, expires_at)
  VALUES (p_token_hash, p_account_id, p_revision, p_expires_at)
  RETURNING 1
$function$;
REVOKE ALL ON FUNCTION public.p1_helper_session_insert(text, uuid, integer, timestamptz) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.p1_session_create(
  p_app_id text,
  p_openid text,
  p_code_hash text,
  p_token_hash text,
  p_expires_at timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_account jsonb;
  v_account_id uuid;
  v_inserted integer;
BEGIN
  v_inserted := public.p1_helper_code_insert(p_app_id, p_code_hash);
  IF v_inserted IS NULL THEN
    RAISE EXCEPTION 'INVALID_INPUT';
  END IF;
  v_account := public.p1_helper_account_upsert(p_app_id, p_openid);
  v_account_id := (v_account->>'accountKey')::uuid;
  PERFORM public.p1_helper_session_insert(p_token_hash, v_account_id, (v_account->>'revision')::integer, p_expires_at);
  RETURN v_account;
END;
$function$;

CREATE OR REPLACE FUNCTION public.p1_session_lookup(p_token_hash text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT jsonb_build_object(
    'accountKey', a.id::text,
    'zone', a.zone,
    'writeEnabled', a.write_enabled,
    'revision', a.revision,
    'issuedRevision', s.issued_revision,
    'expiresAtMs', (extract(epoch FROM s.expires_at) * 1000)::bigint
  )
  FROM public.sessions s
  JOIN public.accounts a ON a.id = s.account_id
  WHERE s.token_hash = p_token_hash;
$function$;

CREATE OR REPLACE FUNCTION public.p1_permission_set(
  p_account_id uuid,
  p_enabled boolean,
  p_expected_revision integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  r record;
  v_revision integer;
BEGIN
  FOR r IN
    SELECT a.revision
    FROM public.accounts a
    WHERE a.id = p_account_id
    FOR UPDATE
  LOOP
    v_revision := r.revision;
  END LOOP;
  IF v_revision IS NULL THEN
    RAISE EXCEPTION 'SESSION_EXPIRED';
  END IF;
  IF v_revision <> p_expected_revision THEN
    RAISE EXCEPTION 'REVISION_CONFLICT';
  END IF;
  UPDATE public.accounts
  SET write_enabled = p_enabled, revision = revision + 1
  WHERE id = p_account_id
  RETURNING revision INTO v_revision;
  RETURN jsonb_build_object(
    'writeEnabled', p_enabled,
    'revision', v_revision
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.p1_session_create(text, text, text, text, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.p1_session_create(text, text, text, text, timestamptz) TO service_role;
REVOKE ALL ON FUNCTION public.p1_permission_set(uuid, boolean, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.p1_permission_set(uuid, boolean, integer) TO service_role;
