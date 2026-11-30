-- Accountability Board: give or take points for ONE kid (additive: one new nullable column).
--
-- Until now a coach plus/minus belonged to a team only. A kid's own award is the same
-- row with athlete_id filled in (team_id still says which team they were on, so the
-- history stays with the team). The kid's points count toward the team's average.
-- athlete_id stays empty for a plus/minus given to the whole team. If a kid is deleted
-- the award stays with the team (SET NULL) so team scores do not change.
ALTER TABLE public.acct_point_adjustments
  ADD COLUMN IF NOT EXISTS athlete_id uuid REFERENCES public.athletes(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS acct_adjustments_athlete_idx
  ON public.acct_point_adjustments (athlete_id) WHERE athlete_id IS NOT NULL;
