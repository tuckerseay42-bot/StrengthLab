-- Activity log for the attendance board: everything that happens, with the time, who did it, and
-- where it came from (a coach on the board, a kiosk, a QR check-in, an import).
--
-- It is recorded by database triggers on `attendance` and `weigh_ins`, not by the screens, so no
-- path can skip it: the board, the kiosks, the QR page, imports and a merge all go through it.
-- Only a CHANGE is logged (tapping the same status again is not an event).
--
-- The table is append-only: members can read their organization's events, and nobody can insert,
-- change or delete them from the app (the triggers run with the owner's rights).
--
-- No foreign keys on purpose: when an athlete or an organization is deleted, their rows cascade
-- away, and a trigger inserting a row that points at something mid-delete would fail the delete.
-- The athlete's name is stored on each event, so it still reads after they are gone.
CREATE TABLE public.attendance_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  athlete_id uuid,
  athlete_name text NOT NULL DEFAULT '',
  session_date date NOT NULL,
  kind text NOT NULL CHECK (kind IN (
    'status',            -- present / late / excused / absent set or changed
    'removed',           -- the day's attendance row was cleared
    'reopened',          -- brought back onto the kiosk check-in list
    'weigh_in',          -- a weight was logged
    'weigh_in_changed',  -- a logged weight was corrected
    'weigh_in_removed'   -- a logged weight was deleted
  )),
  from_status text,
  to_status text,
  weight numeric,
  from_weight numeric,
  -- coach = a signed-in coach on the board or an import; kiosk = a kid at a kiosk / QR page / PIN;
  -- for weigh-ins it is the weigh-in's own source (checkin | manual | import)
  source text NOT NULL DEFAULT 'coach',
  actor_id uuid,
  actor_name text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX attendance_events_day_idx
  ON public.attendance_events (organization_id, session_date, created_at DESC);
CREATE INDEX attendance_events_athlete_idx ON public.attendance_events (athlete_id, created_at DESC);

GRANT SELECT ON public.attendance_events TO authenticated;
GRANT ALL ON public.attendance_events TO service_role;
ALTER TABLE public.attendance_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY "org members read attendance events" ON public.attendance_events
  FOR SELECT TO authenticated USING (public.is_org_member(organization_id));

-- present / late / excused / absent. Older rows can say present = false with the default status
-- "present", so excused and late win, then the present flag decides.
CREATE OR REPLACE FUNCTION public.attendance_effective_status(_present boolean, _status text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN _status IN ('excused', 'late') THEN _status
    WHEN _present THEN 'present'
    ELSE 'absent'
  END
$$;

-- Who is acting: a signed-in coach (name from their email), or nobody (a kiosk).
CREATE OR REPLACE FUNCTION public.attendance_event_actor(OUT _id uuid, OUT _name text, OUT _source text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  _id := auth.uid();
  IF _id IS NULL THEN
    _source := 'kiosk';
  ELSE
    _source := 'coach';
    SELECT split_part(u.email, '@', 1) INTO _name FROM auth.users u WHERE u.id = _id;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.trg_attendance_log_event()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _row public.attendance%ROWTYPE;
  _kind text;
  _from text;
  _to text;
  _aid uuid;
  _aname text;
  _actor record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    _row := OLD;
  ELSE
    _row := NEW;
  END IF;

  SELECT a.id, a.name INTO _aid, _aname FROM public.athletes a WHERE a.id = _row.athlete_id;
  -- The athlete is already gone: this row is going away with them (a cascade). Not an attendance
  -- event, and there is nobody left to name.
  IF _aid IS NULL THEN
    RETURN NULL;
  END IF;

  IF TG_OP = 'INSERT' THEN
    _kind := 'status';
    _to := public.attendance_effective_status(NEW.present, NEW.status);
  ELSIF TG_OP = 'UPDATE' THEN
    _from := public.attendance_effective_status(OLD.present, OLD.status);
    _to := public.attendance_effective_status(NEW.present, NEW.status);
    IF _from IS DISTINCT FROM _to THEN
      _kind := 'status';
    ELSIF NEW.kiosk_reopened AND NOT OLD.kiosk_reopened THEN
      _kind := 'reopened';
    ELSE
      RETURN NULL; -- nothing a person would call a change
    END IF;
  ELSE
    _kind := 'removed';
    _from := public.attendance_effective_status(OLD.present, OLD.status);
  END IF;

  SELECT * INTO _actor FROM public.attendance_event_actor();
  INSERT INTO public.attendance_events
    (organization_id, athlete_id, athlete_name, session_date, kind, from_status, to_status,
     source, actor_id, actor_name)
  VALUES
    (_row.organization_id, _aid, coalesce(_aname, ''), _row.session_date, _kind, _from,
     CASE WHEN _kind = 'status' THEN _to END, _actor._source, _actor._id, _actor._name);
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_attendance_log_event ON public.attendance;
CREATE TRIGGER trg_attendance_log_event
  AFTER INSERT OR UPDATE OR DELETE ON public.attendance
  FOR EACH ROW EXECUTE FUNCTION public.trg_attendance_log_event();

CREATE OR REPLACE FUNCTION public.trg_weigh_ins_log_event()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _row public.weigh_ins%ROWTYPE;
  _kind text;
  _aid uuid;
  _aname text;
  _actor record;
  _src text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    _row := OLD;
  ELSE
    _row := NEW;
  END IF;

  SELECT a.id, a.name INTO _aid, _aname FROM public.athletes a WHERE a.id = _row.athlete_id;
  IF _aid IS NULL THEN
    RETURN NULL; -- going away with the athlete
  END IF;

  IF TG_OP = 'INSERT' THEN
    _kind := 'weigh_in';
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.value IS NOT DISTINCT FROM OLD.value THEN
      RETURN NULL;
    END IF;
    _kind := 'weigh_in_changed';
  ELSE
    _kind := 'weigh_in_removed';
  END IF;

  SELECT * INTO _actor FROM public.attendance_event_actor();
  -- A kiosk weigh-in has no signed-in user; a coach's weigh-in is "manual" or "import".
  _src := CASE WHEN _row.source = 'checkin' THEN 'kiosk' ELSE _actor._source END;
  INSERT INTO public.attendance_events
    (organization_id, athlete_id, athlete_name, session_date, kind, weight, from_weight,
     source, actor_id, actor_name)
  VALUES
    (_row.organization_id, _aid, coalesce(_aname, ''), _row.log_date, _kind, _row.value,
     CASE WHEN TG_OP = 'UPDATE' THEN OLD.value END, _src,
     coalesce(_actor._id, _row.logged_by), _actor._name);
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_weigh_ins_log_event ON public.weigh_ins;
CREATE TRIGGER trg_weigh_ins_log_event
  AFTER INSERT OR UPDATE OR DELETE ON public.weigh_ins
  FOR EACH ROW EXECUTE FUNCTION public.trg_weigh_ins_log_event();

-- Live: the status bar on the board updates the moment an event is recorded.
DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.attendance_events;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
