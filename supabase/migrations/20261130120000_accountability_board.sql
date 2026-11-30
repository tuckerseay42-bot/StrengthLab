-- Accountability Board, piece 1 (additive: only NEW tables, nothing existing is changed).
--
-- What it is: inside each class period the coach makes teams. A team is several racks
-- (the small groups who lift together). Kids stay on their team for the season; racks
-- inside a team are rearranged week to week. Teams compete on average points per kid.
-- Points come from attendance, lifts logged and beating your own last result (read from
-- the tables the hub already has, added in a later piece) plus a coach plus/minus.
--
-- This migration is the structure and the coach plus/minus only:
--   acct_seasons          one season at a time per org; the owner starts and ends them
--   acct_teams            a team, inside a class period, inside a season
--   acct_team_athletes    which kids are on which team (a kid is on ONE team per season)
--   acct_racks            a rack of a team for one week (week_start = that Monday)
--   acct_rack_athletes    which kids lift on which rack that week
--   acct_point_adjustments  the coach's +/- with a note; never deleted, only voided
--
-- "Teams" here are competition teams, not the sports teams in public.teams.
-- Access: any coach in the org (is_org_member) manages teams, racks and points; only the
-- org owner starts or ends a season. No anonymous access.

CREATE TABLE public.acct_seasons (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  name text NOT NULL,
  start_date date NOT NULL,
  ended_at timestamptz,
  -- Test types that count for "beat your own last result" this season.
  tracked_tests text[] NOT NULL DEFAULT '{}',
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Only one season is running at a time per org.
CREATE UNIQUE INDEX acct_one_active_season
  ON public.acct_seasons (organization_id) WHERE ended_at IS NULL;

CREATE TABLE public.acct_teams (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  season_id uuid NOT NULL REFERENCES public.acct_seasons(id) ON DELETE CASCADE,
  class_period text NOT NULL,
  name text NOT NULL,
  color text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (season_id, class_period, name)
);
CREATE INDEX acct_teams_season_idx ON public.acct_teams (season_id, class_period);

CREATE TABLE public.acct_team_athletes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  season_id uuid NOT NULL REFERENCES public.acct_seasons(id) ON DELETE CASCADE,
  team_id uuid NOT NULL REFERENCES public.acct_teams(id) ON DELETE CASCADE,
  athlete_id uuid NOT NULL REFERENCES public.athletes(id) ON DELETE CASCADE,
  joined_at timestamptz NOT NULL DEFAULT now(),
  -- A kid can only be on one team in a season.
  UNIQUE (season_id, athlete_id)
);
CREATE INDEX acct_team_athletes_team_idx ON public.acct_team_athletes (team_id);

CREATE TABLE public.acct_racks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  team_id uuid NOT NULL REFERENCES public.acct_teams(id) ON DELETE CASCADE,
  week_start date NOT NULL,
  rack_number integer NOT NULL CHECK (rack_number > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (team_id, week_start, rack_number)
);

CREATE TABLE public.acct_rack_athletes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  rack_id uuid NOT NULL REFERENCES public.acct_racks(id) ON DELETE CASCADE,
  athlete_id uuid NOT NULL REFERENCES public.athletes(id) ON DELETE CASCADE,
  week_start date NOT NULL,
  -- A kid lifts on one rack per week.
  UNIQUE (athlete_id, week_start)
);
CREATE INDEX acct_rack_athletes_rack_idx ON public.acct_rack_athletes (rack_id);

CREATE TABLE public.acct_point_adjustments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  season_id uuid NOT NULL REFERENCES public.acct_seasons(id) ON DELETE CASCADE,
  team_id uuid NOT NULL REFERENCES public.acct_teams(id) ON DELETE CASCADE,
  points integer NOT NULL CHECK (points <> 0 AND points BETWEEN -1000 AND 1000),
  note text,
  created_by uuid,
  created_by_name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- Undo = void. The row stays so the history is complete.
  voided_at timestamptz,
  voided_by uuid
);
CREATE INDEX acct_adjustments_team_idx ON public.acct_point_adjustments (team_id, created_at DESC);

-- Access ---------------------------------------------------------------------
ALTER TABLE public.acct_seasons ENABLE ROW LEVEL SECURITY;
CREATE POLICY "acct_seasons read" ON public.acct_seasons
  FOR SELECT TO authenticated USING (public.is_org_member(organization_id));
CREATE POLICY "acct_seasons owner insert" ON public.acct_seasons
  FOR INSERT TO authenticated WITH CHECK (public.is_org_owner(organization_id));
CREATE POLICY "acct_seasons owner update" ON public.acct_seasons
  FOR UPDATE TO authenticated
  USING (public.is_org_owner(organization_id)) WITH CHECK (public.is_org_owner(organization_id));
CREATE POLICY "acct_seasons owner delete" ON public.acct_seasons
  FOR DELETE TO authenticated USING (public.is_org_owner(organization_id));

ALTER TABLE public.acct_teams ENABLE ROW LEVEL SECURITY;
CREATE POLICY "acct_teams coach all" ON public.acct_teams
  FOR ALL TO authenticated
  USING (public.is_org_member(organization_id)) WITH CHECK (public.is_org_member(organization_id));

ALTER TABLE public.acct_team_athletes ENABLE ROW LEVEL SECURITY;
CREATE POLICY "acct_team_athletes coach all" ON public.acct_team_athletes
  FOR ALL TO authenticated
  USING (public.is_org_member(organization_id)) WITH CHECK (public.is_org_member(organization_id));

ALTER TABLE public.acct_racks ENABLE ROW LEVEL SECURITY;
CREATE POLICY "acct_racks coach all" ON public.acct_racks
  FOR ALL TO authenticated
  USING (public.is_org_member(organization_id)) WITH CHECK (public.is_org_member(organization_id));

ALTER TABLE public.acct_rack_athletes ENABLE ROW LEVEL SECURITY;
CREATE POLICY "acct_rack_athletes coach all" ON public.acct_rack_athletes
  FOR ALL TO authenticated
  USING (public.is_org_member(organization_id)) WITH CHECK (public.is_org_member(organization_id));

-- Points: any coach can add and void; nobody deletes (the history stays complete).
ALTER TABLE public.acct_point_adjustments ENABLE ROW LEVEL SECURITY;
CREATE POLICY "acct_adjustments read" ON public.acct_point_adjustments
  FOR SELECT TO authenticated USING (public.is_org_member(organization_id));
CREATE POLICY "acct_adjustments insert" ON public.acct_point_adjustments
  FOR INSERT TO authenticated
  WITH CHECK (public.is_org_member(organization_id) AND created_by = auth.uid());
CREATE POLICY "acct_adjustments void" ON public.acct_point_adjustments
  FOR UPDATE TO authenticated
  USING (public.is_org_member(organization_id)) WITH CHECK (public.is_org_member(organization_id));

GRANT SELECT, INSERT, UPDATE, DELETE ON public.acct_seasons TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.acct_teams TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.acct_team_athletes TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.acct_racks TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.acct_rack_athletes TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.acct_point_adjustments TO authenticated;
GRANT ALL ON public.acct_seasons, public.acct_teams, public.acct_team_athletes,
  public.acct_racks, public.acct_rack_athletes, public.acct_point_adjustments TO service_role;
