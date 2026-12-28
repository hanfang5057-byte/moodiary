CREATE TABLE IF NOT EXISTS public.p0_tx_probe (
  batch uuid NOT NULL,
  ordinal integer NOT NULL,
  note text NOT NULL,
  PRIMARY KEY (batch, ordinal)
);

ALTER TABLE public.p0_tx_probe ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.p0_tx_probe FROM PUBLIC;
REVOKE ALL ON TABLE public.p0_tx_probe FROM anon, authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.p0_tx_probe TO service_role;

CREATE OR REPLACE FUNCTION public.p0_tx_probe_insert(p_batch uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  INSERT INTO public.p0_tx_probe (batch, ordinal, note)
  VALUES (p_batch, 1, 'first'), (p_batch, 2, 'second')
$function$;

CREATE OR REPLACE FUNCTION public.p0_tx_probe_run(p_batch uuid, p_should_fail boolean)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  inserted integer;
BEGIN
  DELETE FROM public.p0_tx_probe WHERE batch = p_batch;
  PERFORM public.p0_tx_probe_insert(p_batch);
  inserted := 2;
  IF p_should_fail THEN
    RAISE EXCEPTION 'p0 forced rollback';
  END IF;
  RETURN inserted;
END;
$function$;

CREATE OR REPLACE FUNCTION public.p0_tx_probe_count(p_batch uuid)
RETURNS integer
LANGUAGE sql
AS $function$
  SELECT count(*)::integer FROM public.p0_tx_probe WHERE batch = p_batch;
$function$;

CREATE OR REPLACE FUNCTION public.p0_tx_probe_cleanup(p_batch uuid)
RETURNS integer
LANGUAGE plpgsql
AS $function$
DECLARE
  deleted integer;
BEGIN
  DELETE FROM public.p0_tx_probe WHERE batch = p_batch;
  GET DIAGNOSTICS deleted = ROW_COUNT;
  RETURN deleted;
END;
$function$;

REVOKE ALL ON FUNCTION public.p0_tx_probe_insert(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.p0_tx_probe_run(uuid, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.p0_tx_probe_count(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.p0_tx_probe_cleanup(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.p0_tx_probe_run(uuid, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.p0_tx_probe_count(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.p0_tx_probe_cleanup(uuid) TO service_role;
