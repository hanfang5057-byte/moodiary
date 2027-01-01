-- P4 media uploads: upload idempotency receipts, private object lifecycle and
-- account-scoped file lookup. The media table already carries the metadata and
-- binding constraints introduced with the P1 schema.

CREATE TABLE IF NOT EXISTS public.media_cleanup (
  owner uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  object_key text NOT NULL,
  state text NOT NULL CHECK (state IN ('staging', 'deleting', 'deleted')),
  expires_at timestamptz NOT NULL,
  media_id uuid,
  operation_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner, object_key)
);

ALTER TABLE public.media_cleanup
  ADD COLUMN IF NOT EXISTS media_id uuid,
  ADD COLUMN IF NOT EXISTS operation_id text;
ALTER TABLE public.media_cleanup
  DROP CONSTRAINT IF EXISTS media_cleanup_state_check;
ALTER TABLE public.media_cleanup
  ADD CONSTRAINT media_cleanup_state_check
  CHECK (state IN ('staging', 'deleting', 'deleted'));

CREATE INDEX IF NOT EXISTS media_cleanup_owner_state_idx
  ON public.media_cleanup (owner, state);
CREATE INDEX IF NOT EXISTS media_cleanup_owner_media_idx
  ON public.media_cleanup (owner, media_id);

ALTER TABLE public.media_cleanup ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.media_cleanup FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.p2_helper_media_insert(
  p_media_id uuid,
  p_owner uuid,
  p_operation_key text,
  p_object_key text,
  p_kind text,
  p_name text,
  p_mime text,
  p_bytes bigint,
  p_has_thumb boolean,
  p_width integer,
  p_height integer,
  p_duration_ms bigint,
  p_expires_at timestamptz
)
RETURNS integer
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  INSERT INTO public.media (
    id,
    owner,
    operation_id,
    object_key,
    kind,
    name,
    mime,
    bytes,
    has_thumb,
    width,
    height,
    duration_ms,
    expires_at
  )
  VALUES (
    p_media_id,
    p_owner,
    p_operation_key,
    p_object_key,
    p_kind,
    p_name,
    p_mime,
    p_bytes,
    p_has_thumb,
    p_width,
    p_height,
    p_duration_ms,
    p_expires_at
  )
  RETURNING 1
$function$;

CREATE OR REPLACE FUNCTION public.p2_helper_media_delete(p_media_id uuid)
RETURNS text
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  DELETE FROM public.media
  WHERE id = p_media_id
  RETURNING object_key
$function$;

CREATE OR REPLACE FUNCTION public.p2_media_upload_lookup(
  p_account_id uuid,
  p_upload_key text,
  p_request_digest text,
  p_now timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  r record;
  m record;
  v_found boolean := false;
  v_response jsonb;
  v_media_found boolean := false;
  v_live boolean := false;
BEGIN
  FOR r IN
    SELECT a.id FROM public.accounts a WHERE a.id = p_account_id
  LOOP
    v_found := true;
  END LOOP;
  IF NOT v_found THEN
    RAISE EXCEPTION 'SESSION_EXPIRED';
  END IF;
  FOR r IN
    SELECT rc.request_digest, rc.response
    FROM public.receipts rc
    WHERE rc.owner = p_account_id
      AND rc.operation = 'media_upload'
      AND rc.idempotency_key = p_upload_key
  LOOP
    IF r.request_digest <> p_request_digest THEN
      RAISE EXCEPTION 'KEY_CONFLICT';
    END IF;
    v_response := r.response;
    v_media_found := false;
    v_live := false;
    FOR m IN
      SELECT md.entry_id, md.expires_at
      FROM public.media md
      WHERE md.owner = p_account_id
        AND md.id = (v_response->>'id')::uuid
    LOOP
      v_media_found := true;
      IF m.entry_id IS NOT NULL OR m.expires_at > p_now THEN
        v_live := true;
      END IF;
    END LOOP;
    IF NOT v_media_found OR NOT v_live THEN
      RAISE EXCEPTION 'EXPIRED';
    END IF;
    RETURN v_response;
  END LOOP;
  RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION public.p2_media_upload_commit(
  p_account_id uuid,
  p_upload_key text,
  p_request_digest text,
  p_media_id uuid,
  p_operation_key text,
  p_object_key text,
  p_kind text,
  p_name text,
  p_mime text,
  p_bytes bigint,
  p_has_thumb boolean,
  p_width integer,
  p_height integer,
  p_duration_ms bigint,
  p_expires_at timestamptz,
  p_now timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  r record;
  m record;
  v_found boolean := false;
  v_response jsonb;
  v_live boolean := false;
BEGIN
  FOR r IN
    SELECT a.id FROM public.accounts a WHERE a.id = p_account_id FOR UPDATE
  LOOP
    v_found := true;
  END LOOP;
  IF NOT v_found THEN
    RAISE EXCEPTION 'SESSION_EXPIRED';
  END IF;
  FOR r IN
    SELECT rc.request_digest, rc.response
    FROM public.receipts rc
    WHERE rc.owner = p_account_id
      AND rc.operation = 'media_upload'
      AND rc.idempotency_key = p_upload_key
  LOOP
    IF r.request_digest <> p_request_digest THEN
      RAISE EXCEPTION 'KEY_CONFLICT';
    END IF;
    v_response := r.response;
    v_live := false;
    FOR m IN
      SELECT md.entry_id, md.expires_at
      FROM public.media md
      WHERE md.owner = p_account_id
        AND md.id = (v_response->>'id')::uuid
    LOOP
      IF m.entry_id IS NOT NULL OR m.expires_at > p_now THEN
        v_live := true;
      END IF;
    END LOOP;
    IF NOT v_live THEN
      RAISE EXCEPTION 'EXPIRED';
    END IF;
    RETURN jsonb_build_object('created', false, 'media', v_response);
  END LOOP;
  v_live := false;
  FOR r IN
    SELECT mc.state, mc.expires_at
    FROM public.media_cleanup mc
    WHERE mc.owner = p_account_id
      AND mc.object_key = p_object_key
    FOR UPDATE
  LOOP
    IF r.state = 'staging' AND r.expires_at > p_now THEN
      v_live := true;
    END IF;
  END LOOP;
  IF NOT v_live THEN
    RAISE EXCEPTION 'EXPIRED';
  END IF;
  PERFORM public.p2_helper_media_insert(
    p_media_id,
    p_account_id,
    p_operation_key,
    p_object_key,
    p_kind,
    p_name,
    p_mime,
    p_bytes,
    p_has_thumb,
    p_width,
    p_height,
    p_duration_ms,
    p_expires_at
  );
  DELETE FROM public.media_cleanup
  WHERE owner = p_account_id
    AND object_key = p_object_key;
  v_response := jsonb_strip_nulls(
    jsonb_build_object(
      'id', p_media_id::text,
      'kind', p_kind,
      'name', p_name,
      'mime', p_mime,
      'bytes', p_bytes,
      'hasThumb', p_has_thumb,
      'width', p_width,
      'height', p_height,
      'durationMs', p_duration_ms
    )
  );
  PERFORM public.p1_helper_receipt_insert(
    p_account_id,
    'media_upload',
    p_upload_key,
    p_request_digest,
    v_response
  );
  RETURN jsonb_build_object('created', true, 'media', v_response);
END;
$function$;

CREATE OR REPLACE FUNCTION public.p2_media_read_target(
  p_account_id uuid,
  p_media_id uuid
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT jsonb_build_object(
    'objectKey', m.object_key,
    'mime', m.mime,
    'bytes', m.bytes,
    'hasThumb', m.has_thumb
  )
  FROM public.media m
  WHERE m.id = p_media_id
    AND m.owner = p_account_id
    AND m.entry_id IS NOT NULL
$function$;

CREATE OR REPLACE FUNCTION public.p2_media_cleanup(
  p_account_id uuid,
  p_now timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  r record;
  m record;
  v_found boolean := false;
  v_keys jsonb := '[]'::jsonb;
  v_key text;
BEGIN
  FOR r IN
    SELECT a.id FROM public.accounts a WHERE a.id = p_account_id FOR UPDATE
  LOOP
    v_found := true;
  END LOOP;
  IF NOT v_found THEN
    RAISE EXCEPTION 'SESSION_EXPIRED';
  END IF;
  FOR m IN
    SELECT md.id, md.operation_id
    FROM public.media md
    WHERE md.owner = p_account_id
      AND md.entry_id IS NULL
      AND md.expires_at <= p_now
  LOOP
    v_key := public.p2_helper_media_delete(m.id);
    IF v_key IS NOT NULL THEN
      INSERT INTO public.media_cleanup (
        owner,
        object_key,
        state,
        expires_at,
        media_id,
        operation_id
      )
      VALUES (p_account_id, v_key, 'deleting', p_now, m.id, m.operation_id)
      ON CONFLICT (owner, object_key) DO UPDATE
      SET state = 'deleting',
          expires_at = LEAST(public.media_cleanup.expires_at, EXCLUDED.expires_at),
          media_id = EXCLUDED.media_id,
          operation_id = EXCLUDED.operation_id;
    END IF;
  END LOOP;
  FOR r IN
    SELECT mc.object_key
    FROM public.media_cleanup mc
    WHERE mc.owner = p_account_id
      AND mc.state = 'staging'
      AND mc.expires_at <= p_now
  LOOP
    UPDATE public.media_cleanup
    SET state = 'deleting', expires_at = p_now
    WHERE owner = p_account_id
      AND object_key = r.object_key;
  END LOOP;
  FOR r IN
    SELECT mc.object_key
    FROM public.media_cleanup mc
    WHERE mc.owner = p_account_id
      AND mc.state = 'deleting'
    ORDER BY mc.created_at, mc.object_key
  LOOP
    v_keys := v_keys || to_jsonb(r.object_key);
  END LOOP;
  RETURN v_keys;
END;
$function$;

CREATE OR REPLACE FUNCTION public.p2_media_stage_object(
  p_account_id uuid,
  p_object_key text,
  p_expires_at timestamptz
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  r record;
  v_found boolean := false;
BEGIN
  FOR r IN
    SELECT a.id FROM public.accounts a WHERE a.id = p_account_id FOR UPDATE
  LOOP
    v_found := true;
  END LOOP;
  IF NOT v_found THEN
    RAISE EXCEPTION 'SESSION_EXPIRED';
  END IF;
  INSERT INTO public.media_cleanup (owner, object_key, state, expires_at)
  VALUES (p_account_id, p_object_key, 'staging', p_expires_at)
  ON CONFLICT (owner, object_key) DO NOTHING;
  RETURN true;
END;
$function$;

CREATE OR REPLACE FUNCTION public.p2_media_cleanup_mark(
  p_account_id uuid,
  p_object_key text,
  p_now timestamptz
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  r record;
  v_found boolean := false;
BEGIN
  FOR r IN
    SELECT a.id FROM public.accounts a WHERE a.id = p_account_id FOR UPDATE
  LOOP
    v_found := true;
  END LOOP;
  IF NOT v_found THEN
    RAISE EXCEPTION 'SESSION_EXPIRED';
  END IF;
  UPDATE public.media_cleanup
  SET state = 'deleting', expires_at = p_now
  WHERE owner = p_account_id
    AND object_key = p_object_key;
  RETURN true;
END;
$function$;

CREATE OR REPLACE FUNCTION public.p2_media_cleanup_ack(
  p_account_id uuid,
  p_object_key text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  r record;
  v_found boolean := false;
BEGIN
  FOR r IN
    SELECT a.id FROM public.accounts a WHERE a.id = p_account_id FOR UPDATE
  LOOP
    v_found := true;
  END LOOP;
  IF NOT v_found THEN
    RAISE EXCEPTION 'SESSION_EXPIRED';
  END IF;
  UPDATE public.media_cleanup
  SET state = 'deleted'
  WHERE owner = p_account_id
    AND object_key = p_object_key
    AND state = 'deleting';
  RETURN true;
END;
$function$;


CREATE OR REPLACE FUNCTION public.p2_media_expired_evidence(
  p_account_id uuid,
  p_operation_key text,
  p_media_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  r record;
  v_found boolean := false;
BEGIN
  FOR r IN
    SELECT mc.state
    FROM public.media_cleanup mc
    WHERE mc.owner = p_account_id
      AND mc.media_id = p_media_id
      AND mc.operation_id = p_operation_key
      AND mc.state IN ('deleting', 'deleted')
  LOOP
    v_found := true;
  END LOOP;
  RETURN v_found;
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
        IF public.p2_media_expired_evidence(
          p_account_id,
          p_operation_key,
          p_media_ids[v_i]
        ) THEN
          RAISE EXCEPTION 'EXPIRED';
        END IF;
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

REVOKE ALL ON FUNCTION public.p2_helper_media_insert(uuid, uuid, text, text, text, text, text, bigint, boolean, integer, integer, bigint, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.p2_helper_media_delete(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.p2_media_upload_lookup(uuid, text, text, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.p2_media_upload_commit(uuid, text, text, uuid, text, text, text, text, text, bigint, boolean, integer, integer, bigint, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.p2_media_read_target(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.p2_media_cleanup(uuid, timestamptz) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.p2_media_upload_lookup(uuid, text, text, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.p2_media_upload_commit(uuid, text, text, uuid, text, text, text, text, text, bigint, boolean, integer, integer, bigint, timestamptz, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.p2_media_read_target(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.p2_media_cleanup(uuid, timestamptz) TO service_role;

REVOKE ALL ON FUNCTION public.p2_media_stage_object(uuid, text, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.p2_media_cleanup_mark(uuid, text, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.p2_media_cleanup_ack(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.p2_media_stage_object(uuid, text, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.p2_media_cleanup_mark(uuid, text, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.p2_media_cleanup_ack(uuid, text) TO service_role;

REVOKE ALL ON FUNCTION public.p2_media_expired_evidence(uuid, text, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.p1_append(uuid, text, text, date, time, text, timestamptz, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.p1_append(uuid, text, text, date, time, text, timestamptz, uuid[]) TO service_role;
