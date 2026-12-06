import { useEffect, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { Filter } from "lucide-react";
import { athletesQO } from "@/lib/queries";
import { useActivePeriod } from "@/hooks/use-active-period";
import { normPeriod, periodCounts } from "@/lib/class-period-clear";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";

/** "All periods" or one class period, for every roster page. Sits next to the team picker. */
export function PeriodSwitcher() {
  const { data: athletes = [] } = useQuery(athletesQO);
  const [active, setActive] = useActivePeriod();
  const periods = useMemo(() => periodCounts(athletes).map((p) => p.label), [athletes]);

  // A period nobody has any more (a new semester) must not keep hiding everyone.
  useEffect(() => {
    if (!active || !athletes.length) return;
    if (!periods.some((p) => normPeriod(p) === normPeriod(active))) setActive(null);
  }, [active, athletes.length, periods, setActive]);

  if (!periods.length) return null;
  const filtered = !!active;
  return (
    <Select value={active ?? "all"} onValueChange={(v) => setActive(v === "all" ? null : v)}>
      <SelectTrigger
        className={cn(
          "h-9 w-[150px]",
          filtered && "border-primary bg-primary/10 font-medium text-primary",
        )}
        aria-label="Class period"
        title={
          filtered
            ? 'Only this class period is shown across the app. Switch to "All periods" to see everyone.'
            : undefined
        }
      >
        {filtered && <Filter className="h-3.5 w-3.5 shrink-0" />}
        <SelectValue placeholder="Class period" />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="all">All periods</SelectItem>
        {periods.map((p) => (
          <SelectItem key={p} value={p}>
            {p} period
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
