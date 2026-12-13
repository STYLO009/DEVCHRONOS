-- Append-only enforcement for the DevChronos event journal (docs/DATA-MODEL.md §3).
-- UPDATE is always rejected. DELETE is rejected unless a retention purge explicitly
-- opts in with:  SET devchronos.allow_purge = on;  (session-scoped, audited app-side).

CREATE OR REPLACE FUNCTION devchronos_event_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'event journal is append-only: UPDATE is forbidden'
      USING ERRCODE = 'raise_exception';
  END IF;
  IF TG_OP = 'DELETE' AND current_setting('devchronos.allow_purge', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'event journal is append-only: DELETE requires devchronos.allow_purge=on'
      USING ERRCODE = 'raise_exception';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER event_append_only
  BEFORE UPDATE OR DELETE ON "Event"
  FOR EACH ROW EXECUTE FUNCTION devchronos_event_guard();
