-- Retire the pre-release RPCs before removing their columns. Sessions from the
-- old schema must log in again. Replaying this migration preserves new tokens.
DROP FUNCTION IF EXISTS public.p1_permission_set(uuid, boolean, integer, text);
DROP FUNCTION IF EXISTS public.p1_permission_set(uuid, boolean, integer);
DROP FUNCTION IF EXISTS public.p1_session_create(text, text, text, text, text, timestamptz);
DROP FUNCTION IF EXISTS public.p1_helper_session_insert(text, uuid, text, integer, timestamptz);
DROP FUNCTION IF EXISTS public.p1_helper_session_insert(text, uuid, integer, timestamptz);
DROP FUNCTION IF EXISTS public.p1_helper_confirmation_insert(text, uuid);
DROP FUNCTION IF EXISTS public.p1_append(uuid, integer, text, text, date, time, text, timestamptz, uuid[]);
DROP TABLE IF EXISTS public.permission_confirmation_uses;
DELETE FROM public.sessions s WHERE to_jsonb(s) ? 'issued_revision';
ALTER TABLE public.sessions DROP COLUMN IF EXISTS scope, DROP COLUMN IF EXISTS issued_revision;
ALTER TABLE public.accounts DROP COLUMN IF EXISTS write_enabled, DROP COLUMN IF EXISTS revision;

CREATE OR REPLACE FUNCTION public.p1_helper_account_upsert(p_app_id text, p_openid text)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  INSERT INTO public.accounts (app_id, openid)
  VALUES (p_app_id, p_openid)
  ON CONFLICT (app_id, openid) DO UPDATE SET app_id = EXCLUDED.app_id
  RETURNING jsonb_build_object(
    'accountKey', id::text,
    'zone', zone
  )
$function$;

CREATE OR REPLACE FUNCTION public.p1_helper_session_insert(
  p_token_hash text,
  p_account_id uuid,
  p_expires_at timestamptz
)
RETURNS integer
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  INSERT INTO public.sessions (token_hash, account_id, expires_at)
  VALUES (p_token_hash, p_account_id, p_expires_at)
  RETURNING 1
$function$;
REVOKE ALL ON FUNCTION public.p1_helper_session_insert(text, uuid, timestamptz) FROM PUBLIC, anon, authenticated, service_role;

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
  PERFORM public.p1_helper_session_insert(p_token_hash, v_account_id, p_expires_at);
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
    'expiresAtMs', (extract(epoch FROM s.expires_at) * 1000)::bigint
  )
  FROM public.sessions s
  JOIN public.accounts a ON a.id = s.account_id
  WHERE s.token_hash = p_token_hash;
$function$;

CREATE OR REPLACE FUNCTION public.p1_account_summary(p_account_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  r record;
  d record;
  v_day_count integer := 0;
  v_latest date;
BEGIN
  FOR r IN
    SELECT a.id, a.zone, a.display_name
    FROM public.accounts a
    WHERE a.id = p_account_id
  LOOP
    v_day_count := 0;
    v_latest := NULL;
    FOR d IN
      SELECT DISTINCT e.day
      FROM public.entries e
      WHERE e.owner = p_account_id
      ORDER BY e.day
    LOOP
      v_day_count := v_day_count + 1;
      v_latest := d.day;
    END LOOP;
    RETURN jsonb_build_object(
      'accountKey', r.id::text,
      'zone', r.zone,
      'displayName', r.display_name,
      'dayCount', v_day_count,
      'latestDay', v_latest
    );
  END LOOP;
  RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION public.p1_append(
  p_account_id uuid,
  p_operation_key text,
  p_request_digest text,
  p_day date,
  p_local_time time,
  p_text text,
  p_recorded_at timestamptz,
  p_media_ids uuid[]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  r record;
  v_found boolean := false;
  v_zone text;
  v_receipt_found boolean := false;
  v_receipt_digest text;
  v_receipt_response jsonb;
  v_i integer;
  v_j integer;
  v_seq bigint;
  v_entry_id uuid;
  v_response jsonb;
BEGIN
  FOR r IN
    SELECT a.zone
    FROM public.accounts a
    WHERE a.id = p_account_id
    FOR UPDATE
  LOOP
    v_found := true;
    v_zone := r.zone;
  END LOOP;
  IF NOT v_found THEN
    RAISE EXCEPTION 'SESSION_EXPIRED';
  END IF;
  FOR r IN
    SELECT rc.request_digest, rc.response
    FROM public.receipts rc
    WHERE rc.owner = p_account_id
      AND rc.operation = 'append'
      AND rc.idempotency_key = p_operation_key
  LOOP
    v_receipt_found := true;
    v_receipt_digest := r.request_digest;
    v_receipt_response := r.response;
  END LOOP;
  IF v_receipt_found THEN
    IF v_receipt_digest <> p_request_digest THEN
      RAISE EXCEPTION 'KEY_CONFLICT';
    END IF;
    RETURN v_receipt_response;
  END IF;
  IF p_day > (p_recorded_at AT TIME ZONE v_zone)::date THEN
    RAISE EXCEPTION 'INVALID_INPUT';
  END IF;
  IF p_media_ids IS NOT NULL AND cardinality(p_media_ids) > 0 THEN
    IF cardinality(p_media_ids) > 9 THEN
      RAISE EXCEPTION 'INVALID_INPUT';
    END IF;
    FOR v_i IN 1..cardinality(p_media_ids) LOOP
      FOR v_j IN (v_i + 1)..cardinality(p_media_ids) LOOP
        IF p_media_ids[v_i] = p_media_ids[v_j] THEN
          RAISE EXCEPTION 'INVALID_INPUT';
        END IF;
      END LOOP;
      v_found := false;
      FOR r IN
        SELECT m.operation_id, m.entry_id, m.expires_at
        FROM public.media m
        WHERE m.id = p_media_ids[v_i] AND m.owner = p_account_id
      LOOP
        v_found := true;
        IF r.operation_id <> p_operation_key THEN
          RAISE EXCEPTION 'KEY_CONFLICT';
        END IF;
        IF r.entry_id IS NOT NULL THEN
          RAISE EXCEPTION 'KEY_CONFLICT';
        END IF;
        IF r.expires_at <= p_recorded_at THEN
          RAISE EXCEPTION 'EXPIRED';
        END IF;
      END LOOP;
      IF NOT v_found THEN
        RAISE EXCEPTION 'NOT_FOUND';
      END IF;
    END LOOP;
  END IF;
  v_seq := public.p1_helper_account_bump_seq(p_account_id);
  v_entry_id := public.p1_helper_entry_insert(
    p_account_id,
    p_day,
    p_local_time,
    p_text,
    p_recorded_at,
    v_seq
  );
  IF p_media_ids IS NOT NULL AND cardinality(p_media_ids) > 0 THEN
    FOR v_i IN 1..cardinality(p_media_ids) LOOP
      UPDATE public.media
      SET entry_id = v_entry_id, ordinal = v_i - 1
      WHERE id = p_media_ids[v_i] AND owner = p_account_id;
    END LOOP;
  END IF;
  v_response := jsonb_build_object(
    'entryId', v_entry_id::text,
    'day', to_char(p_day, 'YYYY-MM-DD'),
    'recordedAt', to_char(p_recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'version', 'v_' || v_seq::text
  );
  PERFORM public.p1_helper_receipt_insert(
    p_account_id,
    'append',
    p_operation_key,
    p_request_digest,
    v_response
  );
  RETURN v_response;
END;
$function$;

REVOKE ALL ON FUNCTION public.p1_helper_account_upsert(text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.p1_session_create(text, text, text, text, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.p1_session_lookup(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.p1_account_summary(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.p1_append(uuid, text, text, date, time, text, timestamptz, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.p1_session_create(text, text, text, text, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.p1_session_lookup(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.p1_account_summary(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.p1_append(uuid, text, text, date, time, text, timestamptz, uuid[]) TO service_role;
