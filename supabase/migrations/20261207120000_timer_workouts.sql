-- The Platform Timer's workouts, kept whole in the timer's own format (the same idea as the AHS
-- Raiders Strength app) so the timer keeps working exactly as built.
--
-- This table is the DRAFT copy the timer edits. "Publish" (in the app) copies a program's workouts
-- into the Hub's own workout rows (workouts / workout_blocks / workout_exercises / workout_sets)
-- and program_workouts, which is what Training View, set logging, maxes and Accountability read.
-- hub_workout_id remembers which Hub workout each timer workout became, so publishing again
-- updates it in place and kids' logged sets are kept.
CREATE TABLE public.timer_workouts (
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  id text NOT NULL,                      -- the timer's own workout id
  name text NOT NULL DEFAULT '',
  program text NOT NULL DEFAULT '',      -- the timer's program field
  data jsonb NOT NULL,
  hub_workout_id uuid REFERENCES public.workouts(id) ON DELETE SET NULL,
  published_at timestamptz,
  published_hash text,                   -- fingerprint of `data` when it was last published
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid DEFAULT auth.uid(),
  PRIMARY KEY (organization_id, id)
);
CREATE INDEX timer_workouts_program_idx ON public.timer_workouts (organization_id, program);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.timer_workouts TO authenticated;
GRANT ALL ON public.timer_workouts TO service_role;
ALTER TABLE public.timer_workouts ENABLE ROW LEVEL SECURITY;
CREATE POLICY "org members manage timer workouts" ON public.timer_workouts
  FOR ALL USING (public.is_org_member(organization_id))
  WITH CHECK (public.is_org_member(organization_id));
