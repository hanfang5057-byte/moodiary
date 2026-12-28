CREATE TABLE IF NOT EXISTS public.accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  app_id text NOT NULL,
  openid text NOT NULL,
  zone text NOT NULL DEFAULT 'Asia/Shanghai',
  display_name text,
  write_enabled boolean NOT NULL DEFAULT false,
  revision integer NOT NULL DEFAULT 0,
  committed_seq bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (app_id, openid)
);

CREATE TABLE IF NOT EXISTS public.used_login_codes (
  app_id text NOT NULL,
  code_hash text NOT NULL,
  used_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id, code_hash)
);

CREATE TABLE IF NOT EXISTS public.sessions (
  token_hash text PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  scope text NOT NULL CHECK (scope IN ('reader', 'writer')),
  issued_revision integer NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.permission_confirmation_uses (
  confirmation_hash text PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  used_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  day date NOT NULL,
  local_time time,
  text text NOT NULL,
  recorded_at timestamptz NOT NULL,
  seq bigint NOT NULL,
  UNIQUE (owner, seq),
  UNIQUE (id, owner)
);

CREATE INDEX IF NOT EXISTS entries_owner_day_order_idx
  ON public.entries (owner, day, local_time, seq);

CREATE TABLE IF NOT EXISTS public.media (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  operation_id text NOT NULL,
  object_key text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('image', 'video', 'audio', 'file')),
  name text NOT NULL,
  mime text NOT NULL,
  bytes bigint NOT NULL CHECK (bytes > 0),
  has_thumb boolean NOT NULL DEFAULT false,
  width integer,
  height integer,
  duration_ms bigint,
  expires_at timestamptz NOT NULL,
  entry_id uuid,
  ordinal integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (entry_id IS NULL AND ordinal IS NULL)
    OR (entry_id IS NOT NULL AND ordinal IS NOT NULL AND ordinal >= 0 AND ordinal < 9)
  ),
  CHECK (kind NOT IN ('image', 'video') OR (width IS NOT NULL AND height IS NOT NULL)),
  CHECK (kind NOT IN ('video', 'audio') OR duration_ms IS NOT NULL),
  FOREIGN KEY (entry_id, owner) REFERENCES public.entries(id, owner)
);

CREATE UNIQUE INDEX IF NOT EXISTS media_entry_ordinal_idx
  ON public.media (entry_id, ordinal)
  WHERE entry_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS media_owner_operation_idx
  ON public.media (owner, operation_id);

CREATE TABLE IF NOT EXISTS public.receipts (
  owner uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  operation text NOT NULL,
  idempotency_key text NOT NULL,
  request_digest text NOT NULL,
  response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner, operation, idempotency_key)
);

ALTER TABLE public.accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.used_login_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.permission_confirmation_uses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.media ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.receipts ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.accounts FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.used_login_codes FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.sessions FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.permission_confirmation_uses FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.entries FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.media FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.receipts FROM PUBLIC, anon, authenticated, service_role;

-- EdgeOne Makers SQL gateway rejects nested SELECT/CTE and PL/pgSQL INSERT.
-- Table writes and count helpers below keep public functions gateway-compatible.

CREATE OR REPLACE FUNCTION public.p1_helper_code_insert(p_app_id text, p_code_hash text)
RETURNS integer
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  INSERT INTO public.used_login_codes (app_id, code_hash)
  VALUES (p_app_id, p_code_hash)
  ON CONFLICT (app_id, code_hash) DO NOTHING
  RETURNING 1
$function$;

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
    'zone', zone,
    'writeEnabled', write_enabled,
    'revision', revision
  )
$function$;

CREATE OR REPLACE FUNCTION public.p1_helper_session_insert(
  p_token_hash text,
  p_account_id uuid,
  p_scope text,
  p_revision integer,
  p_expires_at timestamptz
)
RETURNS integer
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  INSERT INTO public.sessions (token_hash, account_id, scope, issued_revision, expires_at)
  VALUES (p_token_hash, p_account_id, p_scope, p_revision, p_expires_at)
  RETURNING 1
$function$;

CREATE OR REPLACE FUNCTION public.p1_helper_confirmation_insert(
  p_confirmation_hash text,
  p_account_id uuid
)
RETURNS integer
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  INSERT INTO public.permission_confirmation_uses (confirmation_hash, account_id)
  VALUES (p_confirmation_hash, p_account_id)
  ON CONFLICT (confirmation_hash) DO NOTHING
  RETURNING 1
$function$;

CREATE OR REPLACE FUNCTION public.p1_helper_account_bump_seq(p_account_id uuid)
RETURNS bigint
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  UPDATE public.accounts
  SET committed_seq = committed_seq + 1
  WHERE id = p_account_id
  RETURNING committed_seq
$function$;

CREATE OR REPLACE FUNCTION public.p1_helper_entry_insert(
  p_owner uuid,
  p_day date,
  p_local_time time,
  p_text text,
  p_recorded_at timestamptz,
  p_seq bigint
)
RETURNS uuid
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  INSERT INTO public.entries (owner, day, local_time, text, recorded_at, seq)
  VALUES (p_owner, p_day, p_local_time, p_text, p_recorded_at, p_seq)
  RETURNING id
$function$;

CREATE OR REPLACE FUNCTION public.p1_helper_receipt_insert(
  p_owner uuid,
  p_operation text,
  p_idempotency_key text,
  p_request_digest text,
  p_response jsonb
)
RETURNS integer
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  INSERT INTO public.receipts (owner, operation, idempotency_key, request_digest, response)
  VALUES (p_owner, p_operation, p_idempotency_key, p_request_digest, p_response)
  RETURNING 1
$function$;

CREATE OR REPLACE FUNCTION public.p1_helper_day_total(
  p_account_id uuid,
  p_day date,
  p_snapshot bigint
)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT count(*)::int
  FROM public.entries e
  WHERE e.owner = p_account_id
    AND e.day = p_day
    AND e.seq <= p_snapshot;
$function$;

CREATE OR REPLACE FUNCTION public.p1_helper_day_position_after(
  p_account_id uuid,
  p_day date,
  p_snapshot bigint,
  p_cursor_has_time boolean,
  p_cursor_time time,
  p_cursor_seq bigint
)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT count(*)::int
  FROM public.entries e
  WHERE e.owner = p_account_id
    AND e.day = p_day
    AND e.seq <= p_snapshot
    AND (
      CASE
        WHEN p_cursor_has_time THEN
          e.local_time IS NOT NULL
          AND (
            e.local_time < p_cursor_time
            OR (e.local_time = p_cursor_time AND e.seq <= p_cursor_seq)
          )
        ELSE
          e.local_time IS NOT NULL
          OR (e.local_time IS NULL AND e.seq <= p_cursor_seq)
      END
    );
$function$;

CREATE OR REPLACE FUNCTION public.p1_helper_day_position_before(
  p_account_id uuid,
  p_day date,
  p_snapshot bigint,
  p_cursor_has_time boolean,
  p_cursor_time time,
  p_cursor_seq bigint
)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT count(*)::int
  FROM public.entries e
  WHERE e.owner = p_account_id
    AND e.day = p_day
    AND e.seq <= p_snapshot
    AND (
      CASE
        WHEN p_cursor_has_time THEN
          e.local_time IS NOT NULL
          AND (
            e.local_time < p_cursor_time
            OR (e.local_time = p_cursor_time AND e.seq < p_cursor_seq)
          )
        ELSE
          e.local_time IS NOT NULL
          OR (e.local_time IS NULL AND e.seq < p_cursor_seq)
      END
    );
$function$;

CREATE OR REPLACE FUNCTION public.p1_session_create(
  p_app_id text,
  p_openid text,
  p_code_hash text,
  p_token_hash text,
  p_scope text,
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
  IF p_scope NOT IN ('reader', 'writer') THEN
    RAISE EXCEPTION 'INVALID_INPUT';
  END IF;
  v_inserted := public.p1_helper_code_insert(p_app_id, p_code_hash);
  IF v_inserted IS NULL THEN
    RAISE EXCEPTION 'INVALID_INPUT';
  END IF;
  v_account := public.p1_helper_account_upsert(p_app_id, p_openid);
  v_account_id := (v_account->>'accountKey')::uuid;
  IF p_scope = 'writer' AND NOT (v_account->>'writeEnabled')::boolean THEN
    RAISE EXCEPTION 'WRITE_DISABLED';
  END IF;
  PERFORM public.p1_helper_session_insert(
    p_token_hash,
    v_account_id,
    p_scope,
    (v_account->>'revision')::integer,
    p_expires_at
  );
  RETURN v_account;
END;
$function$;

CREATE OR REPLACE FUNCTION public.p1_helper_search_after(
  p_day date,
  p_local_time time,
  p_seq bigint,
  p_cursor_day date,
  p_cursor_has_time boolean,
  p_cursor_time time,
  p_cursor_seq bigint
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
BEGIN
  IF p_cursor_seq IS NULL THEN
    RETURN true;
  END IF;
  IF p_day < p_cursor_day THEN
    RETURN true;
  END IF;
  IF p_day > p_cursor_day THEN
    RETURN false;
  END IF;
  IF p_cursor_has_time THEN
    IF p_local_time IS NULL THEN
      RETURN false;
    END IF;
    IF p_local_time < p_cursor_time THEN
      RETURN true;
    END IF;
    IF p_local_time = p_cursor_time AND p_seq < p_cursor_seq THEN
      RETURN true;
    END IF;
    RETURN false;
  END IF;
  IF p_local_time IS NOT NULL THEN
    RETURN true;
  END IF;
  RETURN p_seq < p_cursor_seq;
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
    'scope', s.scope,
    'issuedRevision', s.issued_revision,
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
    SELECT a.id, a.zone, a.display_name, a.write_enabled, a.revision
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
      'writeEnabled', r.write_enabled,
      'revision', r.revision,
      'dayCount', v_day_count,
      'latestDay', v_latest
    );
  END LOOP;
  RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION public.p1_permission_set(
  p_account_id uuid,
  p_enabled boolean,
  p_expected_revision integer,
  p_confirmation_hash text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  r record;
  v_revision integer;
  v_inserted integer;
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
  v_inserted := public.p1_helper_confirmation_insert(p_confirmation_hash, p_account_id);
  IF v_inserted IS NULL THEN
    RAISE EXCEPTION 'FORBIDDEN';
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

CREATE OR REPLACE FUNCTION public.p1_append(
  p_account_id uuid,
  p_session_revision integer,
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
  v_revision integer;
  v_write_enabled boolean;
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
    SELECT a.revision, a.write_enabled, a.zone
    FROM public.accounts a
    WHERE a.id = p_account_id
    FOR UPDATE
  LOOP
    v_found := true;
    v_revision := r.revision;
    v_write_enabled := r.write_enabled;
    v_zone := r.zone;
  END LOOP;
  IF NOT v_found THEN
    RAISE EXCEPTION 'SESSION_EXPIRED';
  END IF;
  IF NOT v_write_enabled THEN
    RAISE EXCEPTION 'WRITE_DISABLED';
  END IF;
  IF v_revision <> p_session_revision THEN
    RAISE EXCEPTION 'FORBIDDEN';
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

CREATE OR REPLACE FUNCTION public.p1_committed_seq(p_account_id uuid)
RETURNS bigint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  SELECT a.committed_seq FROM public.accounts a WHERE a.id = p_account_id;
$function$;

CREATE OR REPLACE FUNCTION public.p1_month_days(p_account_id uuid, p_month date)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  r record;
  v_days jsonb := '[]'::jsonb;
BEGIN
  FOR r IN
    SELECT e.day, count(*)::int AS day_count
    FROM public.entries e
    WHERE e.owner = p_account_id
      AND e.day >= p_month
      AND e.day < (p_month + interval '1 month')::date
    GROUP BY e.day
    ORDER BY e.day
  LOOP
    v_days := v_days || jsonb_build_object(
      'day', to_char(r.day, 'YYYY-MM-DD'),
      'count', r.day_count
    );
  END LOOP;
  RETURN v_days;
END;
$function$;

CREATE OR REPLACE FUNCTION public.p1_day_window(
  p_account_id uuid,
  p_day date,
  p_snapshot bigint,
  p_limit integer,
  p_anchor_id uuid,
  p_direction text,
  p_cursor_time time,
  p_cursor_has_time boolean,
  p_cursor_seq bigint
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
  v_total integer;
  v_start integer;
  v_end integer;
  v_position integer;
  v_anchor_rn integer;
  v_items jsonb := '[]'::jsonb;
  v_media jsonb;
  v_time_text text;
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 50 THEN
    RAISE EXCEPTION 'INVALID_INPUT';
  END IF;
  v_total := public.p1_helper_day_total(p_account_id, p_day, p_snapshot);
  IF v_total = 0 THEN
    IF p_anchor_id IS NOT NULL THEN
      RAISE EXCEPTION 'NOT_FOUND';
    END IF;
    RETURN jsonb_build_object(
      'items', '[]'::jsonb,
      'total', 0,
      'hasBefore', false,
      'hasAfter', false
    );
  END IF;
  IF p_anchor_id IS NOT NULL THEN
    v_position := 0;
    v_anchor_rn := NULL;
    FOR r IN
      SELECT e.id
      FROM public.entries e
      WHERE e.owner = p_account_id
        AND e.day = p_day
        AND e.seq <= p_snapshot
      ORDER BY e.local_time ASC NULLS LAST, e.seq ASC
    LOOP
      v_position := v_position + 1;
      IF r.id = p_anchor_id THEN
        v_anchor_rn := v_position;
      END IF;
    END LOOP;
    IF v_anchor_rn IS NULL THEN
      RAISE EXCEPTION 'NOT_FOUND';
    END IF;
    v_start := GREATEST(1, v_anchor_rn - (p_limit / 2));
    v_end := LEAST(v_total, v_start + p_limit - 1);
    v_start := GREATEST(1, v_end - p_limit + 1);
  ELSIF p_cursor_seq IS NOT NULL THEN
    IF p_direction = 'after' THEN
      v_position := public.p1_helper_day_position_after(
        p_account_id,
        p_day,
        p_snapshot,
        p_cursor_has_time,
        p_cursor_time,
        p_cursor_seq
      );
      v_start := v_position + 1;
      v_end := LEAST(v_total, v_start + p_limit - 1);
    ELSIF p_direction = 'before' THEN
      v_position := public.p1_helper_day_position_before(
        p_account_id,
        p_day,
        p_snapshot,
        p_cursor_has_time,
        p_cursor_time,
        p_cursor_seq
      );
      v_end := LEAST(v_total, v_position);
      v_start := GREATEST(1, v_end - p_limit + 1);
    ELSE
      RAISE EXCEPTION 'INVALID_INPUT';
    END IF;
  ELSE
    v_start := 1;
    v_end := LEAST(v_total, p_limit);
  END IF;
  IF v_start > v_total OR v_end < 1 THEN
    RETURN jsonb_build_object(
      'items', '[]'::jsonb,
      'total', v_total,
      'hasBefore', false,
      'hasAfter', false
    );
  END IF;
  v_start := GREATEST(v_start, 1);
  v_end := LEAST(v_end, v_total);
  FOR r IN
    SELECT e.*
    FROM public.entries e
    WHERE e.owner = p_account_id
      AND e.day = p_day
      AND e.seq <= p_snapshot
    ORDER BY e.local_time ASC NULLS LAST, e.seq ASC
    LIMIT (v_end - v_start + 1)
    OFFSET (v_start - 1)
  LOOP
    v_media := '[]'::jsonb;
    FOR m IN
      SELECT md.*
      FROM public.media md
      WHERE md.entry_id = r.id AND md.owner = p_account_id
      ORDER BY md.ordinal
    LOOP
      v_media := v_media || jsonb_strip_nulls(
        jsonb_build_object(
          'id', m.id::text,
          'kind', m.kind,
          'name', m.name,
          'mime', m.mime,
          'bytes', m.bytes,
          'hasThumb', m.has_thumb,
          'width', m.width,
          'height', m.height,
          'durationMs', m.duration_ms
        )
      );
    END LOOP;
    IF r.local_time IS NULL THEN
      v_time_text := NULL;
    ELSE
      v_time_text := to_char(r.local_time, 'HH24:MI');
    END IF;
    v_items := v_items || jsonb_build_object(
      'entryId', r.id::text,
      'day', to_char(r.day, 'YYYY-MM-DD'),
      'time', v_time_text,
      'text', r.text,
      'recordedAt', to_char(r.recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'seq', r.seq,
      'media', v_media
    );
  END LOOP;
  RETURN jsonb_build_object(
    'items', v_items,
    'total', v_total,
    'hasBefore', v_start > 1,
    'hasAfter', v_end < v_total
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.p1_day_changes(
  p_account_id uuid,
  p_day date,
  p_since bigint
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  r record;
  v_added integer := 0;
  v_first text;
  v_committed bigint;
  v_found boolean := false;
BEGIN
  FOR r IN
    SELECT e.id::text AS id
    FROM public.entries e
    WHERE e.owner = p_account_id AND e.day = p_day AND e.seq > p_since
    ORDER BY e.local_time ASC NULLS LAST, e.seq ASC
  LOOP
    v_added := v_added + 1;
    IF v_first IS NULL THEN
      v_first := r.id;
    END IF;
  END LOOP;
  FOR r IN
    SELECT a.committed_seq
    FROM public.accounts a
    WHERE a.id = p_account_id
  LOOP
    v_found := true;
    v_committed := r.committed_seq;
  END LOOP;
  IF NOT v_found THEN
    RETURN NULL;
  END IF;
  RETURN jsonb_build_object(
    'addedCount', v_added,
    'firstAddedId', v_first,
    'committedSeq', v_committed
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.p1_search(
  p_account_id uuid,
  p_query text,
  p_limit integer,
  p_snapshot bigint,
  p_cursor_day date,
  p_cursor_has_time boolean,
  p_cursor_time time,
  p_cursor_seq bigint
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
  v_items jsonb := '[]'::jsonb;
  v_media jsonb;
  v_count integer := 0;
  v_has_more boolean := false;
  v_time_text text;
BEGIN
  IF p_query IS NULL THEN
    RAISE EXCEPTION 'INVALID_INPUT';
  END IF;
  IF length(p_query) = 0 THEN
    RAISE EXCEPTION 'INVALID_INPUT';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 50 THEN
    RAISE EXCEPTION 'INVALID_INPUT';
  END IF;
  FOR r IN
    SELECT e.*
    FROM public.entries e
    WHERE e.owner = p_account_id
      AND e.seq <= p_snapshot
      AND strpos(e.text, p_query) > 0
      AND public.p1_helper_search_after(
        e.day,
        e.local_time,
        e.seq,
        p_cursor_day,
        p_cursor_has_time,
        p_cursor_time,
        p_cursor_seq
      )
    ORDER BY e.day DESC, e.local_time DESC NULLS FIRST, e.seq DESC
    LIMIT p_limit + 1
  LOOP
    v_count := v_count + 1;
    IF v_count <= p_limit THEN
      v_media := '[]'::jsonb;
      FOR m IN
        SELECT md.*
        FROM public.media md
        WHERE md.entry_id = r.id AND md.owner = p_account_id
        ORDER BY md.ordinal
      LOOP
        v_media := v_media || jsonb_strip_nulls(
          jsonb_build_object(
            'id', m.id::text,
            'kind', m.kind,
            'name', m.name,
            'mime', m.mime,
            'bytes', m.bytes,
            'hasThumb', m.has_thumb,
            'width', m.width,
            'height', m.height,
            'durationMs', m.duration_ms
          )
        );
      END LOOP;
      IF r.local_time IS NULL THEN
        v_time_text := NULL;
      ELSE
        v_time_text := to_char(r.local_time, 'HH24:MI');
      END IF;
      v_items := v_items || jsonb_build_object(
        'entryId', r.id::text,
        'day', to_char(r.day, 'YYYY-MM-DD'),
        'time', v_time_text,
        'text', r.text,
        'recordedAt', to_char(r.recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'seq', r.seq,
        'media', v_media
      );
    ELSE
      v_has_more := true;
    END IF;
  END LOOP;
  RETURN jsonb_build_object('items', v_items, 'hasMore', v_has_more);
END;
$function$;

REVOKE ALL ON FUNCTION public.p1_helper_code_insert(text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.p1_helper_account_upsert(text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.p1_helper_session_insert(text, uuid, text, integer, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.p1_helper_confirmation_insert(text, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.p1_helper_account_bump_seq(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.p1_helper_entry_insert(uuid, date, time, text, timestamptz, bigint) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.p1_helper_receipt_insert(uuid, text, text, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.p1_helper_day_total(uuid, date, bigint) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.p1_helper_day_position_after(uuid, date, bigint, boolean, time, bigint) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.p1_helper_day_position_before(uuid, date, bigint, boolean, time, bigint) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.p1_helper_search_after(date, time, bigint, date, boolean, time, bigint) FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.p1_session_create(text, text, text, text, text, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.p1_session_lookup(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.p1_account_summary(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.p1_permission_set(uuid, boolean, integer, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.p1_append(uuid, integer, text, text, date, time, text, timestamptz, uuid[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.p1_committed_seq(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.p1_month_days(uuid, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.p1_day_window(uuid, date, bigint, integer, uuid, text, time, boolean, bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.p1_day_changes(uuid, date, bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.p1_search(uuid, text, integer, bigint, date, boolean, time, bigint) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.p1_session_create(text, text, text, text, text, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.p1_session_lookup(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.p1_account_summary(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.p1_permission_set(uuid, boolean, integer, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.p1_append(uuid, integer, text, text, date, time, text, timestamptz, uuid[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.p1_committed_seq(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.p1_month_days(uuid, date) TO service_role;
GRANT EXECUTE ON FUNCTION public.p1_day_window(uuid, date, bigint, integer, uuid, text, time, boolean, bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.p1_day_changes(uuid, date, bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.p1_search(uuid, text, integer, bigint, date, boolean, time, bigint) TO service_role;
