-- Maxes: "the newest result is the max" (coach decision, Dec 2026).
--
-- Problem: a coach could type a lower weight over a rep max on Training Maxes and it would not
-- stay. Three things outvoted it, all because the HEAVIEST stored row always won:
--   1. rollup_rep_maxes() (nightly, plus on page loads) re-derives the best logged weight for every
--      kid and lift from ALL history, and inserts it again whenever no stored row is >= it. A
--      downward correction therefore brought the old, higher number straight back.
--   2. record_rep_max_candidate() (called by the per-log triggers) and trg_rack_log_rep_max() only
--      compared a new log against the HEAVIEST stored row at those reps.
--   3. The screens picked the heaviest row (fixed in the app, see src/lib/rep-max-current.ts).
--
-- New rule: the newest row per athlete + lift + number of reps is the current value.
--   * A logged weight can only RAISE it, and only when it is not more than 15% over the current
--     one (more than that is probably a typo, so it is skipped, never saved).
--   * The nightly/on-load rollup stops re-adding old history. The per-log triggers (rack console,
--     lifts, lift sets) already record each new weight as it is logged, so nothing is missed.
-- No rows are deleted or changed. PR screens still read the heaviest row ever.

-- 1) A new logged weight is compared with the NEWEST stored row at those reps.
CREATE OR REPLACE FUNCTION public.record_rep_max_candidate(
  _athlete_id uuid, _exercise_id uuid, _exercise_name text, _reps integer,
  _load numeric, _tested_at date, _note text)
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

  SELECT rm.load INTO _current
  FROM public.rep_maxes rm
  WHERE rm.athlete_id = _athlete_id
    AND COALESCE(rm.exercise_id::text, lower(rm.exercise_name)) = COALESCE(_exercise_id::text, lower(_exercise_name))
    AND rm.reps = _reps
  ORDER BY rm.tested_at DESC, rm.created_at DESC, rm.id DESC
  LIMIT 1;

  IF _current IS NOT NULL THEN
    -- Only raises: a lighter or equal weight never lowers or repeats the max.
    IF _load <= _current THEN
      RETURN;
    END IF;
    -- More than 15% over the current max is probably a typo.
    IF _load > _current * 1.15 THEN
      RETURN;
    END IF;
  END IF;

  SELECT organization_id INTO _org_id FROM public.athletes WHERE id = _athlete_id;

  INSERT INTO public.rep_maxes (organization_id, athlete_id, exercise_id, exercise_name, reps, load, tested_at, notes)
  VALUES (_org_id, _athlete_id, _exercise_id, COALESCE(_exercise_name, 'Exercise'), _reps, _load, _tested_at, _note);
END;
$function$;

-- 2) The rack-console log trigger: its own pre-check for percentage sets used the HEAVIEST row.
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

  -- A set prescribed as a percentage (or an RM) only counts when it beats the CURRENT max.
  IF COALESCE(_ws_percent, _we_percent) IS NOT NULL OR _ws_rm IS NOT NULL THEN
    SELECT rm.load INTO _current_load
    FROM public.rep_maxes rm
    WHERE rm.athlete_id = NEW.athlete_id
      AND COALESCE(rm.exercise_id::text, lower(rm.exercise_name)) = COALESCE(_ex_id::text, lower(_ex_name))
      AND rm.reps = NEW.reps
    ORDER BY rm.tested_at DESC, rm.created_at DESC, rm.id DESC
    LIMIT 1;
    IF _current_load IS NULL OR NEW.load <= _current_load THEN
      RETURN NEW;
    END IF;
  END IF;

  PERFORM public.record_rep_max_candidate(
    NEW.athlete_id, _ex_id, _ex_name, NEW.reps, NEW.load, NEW.completed_at::date, 'auto: rack console'
  );
  RETURN NEW;
END;
$function$;

-- 3) Retire the history rollup. It stays callable (screens still call it) but does nothing, and the
--    nightly job is removed. Safe to skip if pg_cron or the job is not there.
CREATE OR REPLACE FUNCTION public.rollup_rep_maxes()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  -- Retired: it re-added old logged weights over a coach's corrections. New weights are recorded
  -- as they are logged by the per-log triggers (record_rep_max_candidate).
  RETURN 0;
END;
$function$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'nightly-rep-max-rollup';
  END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'could not unschedule nightly-rep-max-rollup: %', SQLERRM;
END $$;
