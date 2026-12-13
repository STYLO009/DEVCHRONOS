-- Fix: a BEFORE trigger returning NULL cancels the operation. The purge path
-- (devchronos.allow_purge=on) must return OLD so deletion actually proceeds;
-- the RAISE paths never reach the RETURN.

CREATE OR REPLACE FUNCTION devchronos_event_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'event journal is append-only: UPDATE is forbidden'
      USING ERRCODE = 'raise_exception';
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF current_setting('devchronos.allow_purge', true) IS DISTINCT FROM 'on' THEN
      RAISE EXCEPTION 'event journal is append-only: DELETE requires devchronos.allow_purge=on'
        USING ERRCODE = 'raise_exception';
    END IF;
    RETURN OLD;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
