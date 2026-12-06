-- Maxes: undoing a logged set takes the max it made back out (follow-up to 20261206120000).
-- ALSO FIXES a gap in 20261206120000: its "is this a raise?" check matched stored rows by exercise id
-- only when a row had one, so a lift logged by NAME (no id) never saw a coach's corrected max and a
-- lighter lift could be saved over it. record_rep_max_from() and trg_rack_log_rep_max() below match on
-- the exercise id OR the exercise name.
--
-- Problem: a max that came from a logged weight stayed forever, even after the set was corrected,
-- rejected in Log Review, or the lift behind it was deleted. A kid's typo that slipped under the 15%
-- guard, or a set a coach threw out, kept lifting the max for every later workout.
--
-- Fix: every max made automatically now remembers which set made it (rep_maxes.rack_set_log_id, lift_id
-- or lift_set_id). When that source is deleted, the max goes with it (foreign keys, ON DELETE CASCADE).
-- When the source is CHANGED or REJECTED, the max it made is removed first and the new value is then
-- worked out again as if it had just been logged, so an edit from 235 to 200 leaves the max where it was
-- before, and an edit from 235 to 238 leaves one max of 238, not two.
--
-- Maxes a coach types on Training Maxes have no source and are never removed automatically. Maxes made
-- before this migration have no source either, so they cannot be undone this way (they stay as they are).
-- No existing rows are deleted or changed.

ALTER TABLE public.rep_maxes
  ADD COLUMN IF NOT EXISTS rack_set_log_id uuid REFERENCES public.rack_set_logs(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS lift_id uuid REFERENCES public.lifts(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS lift_set_id uuid REFERENCES public.lift_sets(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS idx_rep_maxes_rack_set_log ON public.rep_maxes (rack_set_log_id) WHERE rack_set_log_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_rep_maxes_lift ON public.rep_maxes (lift_id) WHERE lift_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_rep_maxes_lift_set ON public.rep_maxes (lift_set_id) WHERE lift_set_id IS NOT NULL;

-- 1) The one place a logged weight may become a max. Same rules as before (compared with the NEWEST
--    row at those reps, only raises, skips more than 15% over), plus it records where the max came from.
CREATE OR REPLACE FUNCTION public.record_rep_max_from(
  _athlete_id uuid, _exercise_id uuid, _exercise_name text, _reps integer,
  _load numeric, _tested_at date, _note text,
  _rack_set_log_id uuid, _lift_id uuid, _lift_set_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _org_id uuid;
  _current numeric;
BEGIN
  IF _athlete_id IS NULL OR _reps IS NULL OR _reps < 1 OR _load IS NULL OR _load <= 0 THEN
    RETURN;
  END IF;
  IF _exercise_id IS NULL AND (_exercise_name IS NULL OR btrim(_exercise_name) = '') THEN
    RETURN;
  END IF;

  -- The same lift whether the stored row is known by its exercise id (Training Maxes, rack console) or
  -- only by its name (lifts logged from the rack, imports): match on EITHER, like the app does.
  -- (Comparing id-to-id only let a lift with no id slip past a coach's corrected max.)
  SELECT rm.load INTO _current
  FROM public.rep_maxes rm
  WHERE rm.athlete_id = _athlete_id
    AND rm.reps = _reps
    AND ((_exercise_id IS NOT NULL AND rm.exercise_id = _exercise_id)
      OR (_exercise_name IS NOT NULL AND lower(btrim(rm.exercise_name)) = lower(btrim(_exercise_name))))
  ORDER BY rm.tested_at DESC, rm.created_at DESC, rm.id DESC
  LIMIT 1;

  IF _current IS NOT NULL THEN
    IF _load <= _current THEN
      RETURN;
    END IF;
    IF _load > _current * 1.15 THEN
      RETURN;
    END IF;
  END IF;

  SELECT organization_id INTO _org_id FROM public.athletes WHERE id = _athlete_id;

  INSERT INTO public.rep_maxes (
    organization_id, athlete_id, exercise_id, exercise_name, reps, load, tested_at, notes,
    rack_set_log_id, lift_id, lift_set_id)
  VALUES (
    _org_id, _athlete_id, _exercise_id, COALESCE(_exercise_name, 'Exercise'), _reps, _load, _tested_at, _note,
    _rack_set_log_id, _lift_id, _lift_set_id);
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.record_rep_max_from(uuid, uuid, text, integer, numeric, date, text, uuid, uuid, uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_rep_max_from(uuid, uuid, text, integer, numeric, date, text, uuid, uuid, uuid)
  TO authenticated, service_role;

-- The old 7-argument function stays (nothing breaks), now a thin wrapper with no source.
CREATE OR REPLACE FUNCTION public.record_rep_max_candidate(
  _athlete_id uuid, _exercise_id uuid, _exercise_name text, _reps integer,
  _load numeric, _tested_at date, _note text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  PERFORM public.record_rep_max_from(
    _athlete_id, _exercise_id, _exercise_name, _reps, _load, _tested_at, _note, NULL, NULL, NULL);
END;
$function$;

-- 2) The three log triggers pass the source along.
CREATE OR REPLACE FUNCTION public.trg_rack_log_rep_max()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _ex_id uuid;
  _ex_name text;
  _we_percent numeric;
  _ws_percent numeric;
  _ws_rm int;
  _current_load numeric;
BEGIN
  IF NEW.status <> 'completed' OR NEW.load IS NULL OR NEW.reps IS NULL OR NEW.reps < 1 THEN
    RETURN NEW;
  END IF;
  IF NEW.approval_status NOT IN ('auto','approved') THEN
    RETURN NEW;
  END IF;

  SELECT exercise_id, exercise_name, percent
    INTO _ex_id, _ex_name, _we_percent
  FROM public.workout_exercises WHERE id = NEW.workout_exercise_id;

  SELECT percent, rm_reps INTO _ws_percent, _ws_rm
  FROM public.workout_sets
  WHERE workout_exercise_id = NEW.workout_exercise_id AND position = NEW.set_position
  LIMIT 1;

  IF COALESCE(_ws_percent, _we_percent) IS NOT NULL OR _ws_rm IS NOT NULL THEN
    SELECT rm.load INTO _current_load
    FROM public.rep_maxes rm
    WHERE rm.athlete_id = NEW.athlete_id
      AND rm.reps = NEW.reps
      AND ((_ex_id IS NOT NULL AND rm.exercise_id = _ex_id)
        OR (_ex_name IS NOT NULL AND lower(btrim(rm.exercise_name)) = lower(btrim(_ex_name))))
    ORDER BY rm.tested_at DESC, rm.created_at DESC, rm.id DESC
    LIMIT 1;
    IF _current_load IS NULL OR NEW.load <= _current_load THEN
      RETURN NEW;
    END IF;
  END IF;

  PERFORM public.record_rep_max_from(
    NEW.athlete_id, _ex_id, _ex_name, NEW.reps, NEW.load, NEW.completed_at::date, 'auto: rack console',
    NEW.id, NULL, NULL
  );
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.trg_lifts_rep_max()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  PERFORM public.record_rep_max_from(
    NEW.athlete_id, NULL, NEW.exercise, NEW.reps::int, NEW.load, NEW.lift_date, 'auto: lifts',
    NULL, NEW.id, NULL
  );
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.trg_lift_sets_rep_max()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _athlete_id uuid;
  _exercise text;
  _date date;
BEGIN
  SELECT athlete_id, exercise, lift_date INTO _athlete_id, _exercise, _date
  FROM public.lifts WHERE id = NEW.lift_id;
  PERFORM public.record_rep_max_from(
    _athlete_id, NULL, _exercise, NEW.reps::int, NEW.load, _date, 'auto: lift_sets',
    NULL, NULL, NEW.id
  );
  RETURN NEW;
END;
$function$;

-- 3) When a source is changed or rejected, take out the max it made BEFORE the new value is worked out.
--    (These are BEFORE UPDATE triggers, so they run ahead of the AFTER UPDATE triggers above.)
CREATE OR REPLACE FUNCTION public.trg_rack_log_undo_max()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  DELETE FROM public.rep_maxes
  WHERE rack_set_log_id = OLD.id
     OR lift_id IN (SELECT l.id FROM public.lifts l WHERE l.source_rack_log_id = OLD.id);
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_rack_log_undo_max ON public.rack_set_logs;
CREATE TRIGGER trg_rack_log_undo_max
  BEFORE UPDATE ON public.rack_set_logs
  FOR EACH ROW
  WHEN (OLD.load IS DISTINCT FROM NEW.load
     OR OLD.reps IS DISTINCT FROM NEW.reps
     OR OLD.status IS DISTINCT FROM NEW.status
     OR OLD.approval_status IS DISTINCT FROM NEW.approval_status)
  EXECUTE FUNCTION public.trg_rack_log_undo_max();

CREATE OR REPLACE FUNCTION public.trg_lifts_undo_max()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  DELETE FROM public.rep_maxes WHERE lift_id = OLD.id;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_lifts_undo_max ON public.lifts;
CREATE TRIGGER trg_lifts_undo_max
  BEFORE UPDATE ON public.lifts
  FOR EACH ROW
  WHEN (OLD.load IS DISTINCT FROM NEW.load
     OR OLD.reps IS DISTINCT FROM NEW.reps
     OR OLD.exercise IS DISTINCT FROM NEW.exercise
     OR OLD.lift_date IS DISTINCT FROM NEW.lift_date
     OR OLD.athlete_id IS DISTINCT FROM NEW.athlete_id)
  EXECUTE FUNCTION public.trg_lifts_undo_max();

CREATE OR REPLACE FUNCTION public.trg_lift_sets_undo_max()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  DELETE FROM public.rep_maxes WHERE lift_set_id = OLD.id;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_lift_sets_undo_max ON public.lift_sets;
CREATE TRIGGER trg_lift_sets_undo_max
  BEFORE UPDATE ON public.lift_sets
  FOR EACH ROW
  WHEN (OLD.load IS DISTINCT FROM NEW.load OR OLD.reps IS DISTINCT FROM NEW.reps)
  EXECUTE FUNCTION public.trg_lift_sets_undo_max();
