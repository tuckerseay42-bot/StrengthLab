// The Hub's main navigation: one row of plain words across the top (replacing the old side menu),
// a "More" menu for the pages used less often, and a slide-out menu below 1280px wide (phones and
// most tablets), where the full row would not fit.
import { useState } from "react";
import { Link, useRouterState } from "@tanstack/react-router";
import { ChevronDown, Menu } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";

type NavTo =
  | "/today"
  | "/performance"
  | "/attendance"
  | "/weight"
  | "/tests"
  | "/tests/kiosk"
  | "/leaderboards"
  | "/rack-console"
  | "/programming"
  | "/timer"
  | "/training/assigned"
  | "/accountability"
  | "/athletes"
  | "/teams"
  | "/injuries"
  | "/program-delivery"
  | "/athlete-qr"
  | "/training/completed"
  | "/exercises"
  | "/log-review"
  | "/training/analytics"
  | "/training/today"
  | "/maxes"
  | "/gps"
  | "/metrics"
  | "/athleticism-report"
  | "/organizations"
  | "/org-members"
  | "/permissions"
  | "/import"
  | "/settings"
  | "/athlete";

type Item = {
  to: NavTo;
  label: string;
  /** Other paths that should light this item up (it also matches its own path). */
  alsoActiveOn?: string[];
  /** Paths that belong to a different item and must not light this one up. */
  notOn?: string[];
};

// The main row. Schedule points at the Assigned list until its own page replaces it.
export const MAIN_NAV: Item[] = [
  { to: "/today", label: "Today" },
  { to: "/attendance", label: "Check-in" },
  { to: "/weight", label: "Weight" },
  { to: "/tests", label: "Tests", alsoActiveOn: ["/maxes"], notOn: ["/tests/kiosk"] },
  { to: "/tests/kiosk", label: "Kiosk" },
  { to: "/leaderboards", label: "Leaderboards" },
  { to: "/rack-console", label: "Training View", alsoActiveOn: ["/training-view"] },
  { to: "/programming", label: "Programs", alsoActiveOn: ["/programs", "/workouts"] },
  { to: "/timer", label: "Timer" },
  { to: "/training/assigned", label: "Schedule" },
  { to: "/accountability", label: "Accountability" },
  { to: "/athletes", label: "Athletes" },
];

// Everything else, grouped. Nothing from the old menu is lost except the Calendar, which the
// Schedule page replaces.
export const MORE_NAV: { label: string; items: Item[] }[] = [
  {
    label: "Roster",
    items: [
      { to: "/teams", label: "Teams" },
      { to: "/injuries", label: "Injuries" },
    ],
  },
  {
    label: "Training",
    items: [
      { to: "/training/today", label: "Daily training" },
      { to: "/program-delivery", label: "Program Delivery" },
      { to: "/athlete-qr", label: "Athlete Sign In" },
      { to: "/training/completed", label: "Completed" },
      { to: "/exercises", label: "Exercise Library" },
      { to: "/log-review", label: "Log Review" },
      { to: "/training/analytics", label: "Training Analytics" },
    ],
  },
  {
    label: "Tracking",
    items: [
      { to: "/maxes", label: "Training Maxes" },
      { to: "/gps", label: "GPS Tool" },
    ],
  },
  {
    label: "Analysis",
    items: [
      { to: "/performance", label: "Performance Dashboard" },
      { to: "/metrics", label: "Metrics" },
      { to: "/athleticism-report", label: "Athleticism Report" },
    ],
  },
  {
    label: "Admin",
    items: [
      { to: "/organizations", label: "Organizations" },
      { to: "/org-members", label: "Coaches & Invites" },
      { to: "/permissions", label: "Permissions" },
      { to: "/import", label: "CSV Import" },
      { to: "/settings", label: "Settings" },
      { to: "/athlete", label: "Athlete Preview" },
    ],
  },
];

/** True when the page being shown belongs to this menu item. */
export function isActive(item: Item, pathname: string): boolean {
  const under = (base: string) => pathname === base || pathname.startsWith(base + "/");
  if (item.notOn?.some(under)) return false;
  if (under(item.to)) return true;
  return item.alsoActiveOn?.some(under) ?? false;
}

function useIsActive() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  return (item: Item) => isActive(item, pathname);
}

/** The row of tabs under the header (tablet and bigger). */
export function TopNav() {
  const active = useIsActive();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const moreActive = MORE_NAV.some((g) => g.items.some((i) => isActive(i, pathname)));
  const mainActive = MAIN_NAV.some((i) => isActive(i, pathname));
  return (
    <nav
      aria-label="Main"
      className="hidden items-center gap-1 overflow-x-auto border-t border-border/40 px-3 py-1.5 xl:flex"
    >
      {MAIN_NAV.map((n) => (
        <Link
          key={n.label}
          to={n.to}
          className={cn(
            "shrink-0 rounded-md px-2.5 py-1.5 text-sm font-semibold transition-colors xl:px-3",
            active(n)
              ? "bg-primary text-primary-foreground"
              : "text-muted-foreground hover:bg-accent hover:text-foreground",
          )}
        >
          {n.label}
        </Link>
      ))}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className={cn(
              "inline-flex shrink-0 items-center gap-1 rounded-md px-2.5 py-1.5 text-sm font-semibold transition-colors xl:px-3",
              moreActive && !mainActive
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:bg-accent hover:text-foreground",
            )}
          >
            More <ChevronDown className="h-3.5 w-3.5" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="max-h-[75vh] min-w-[14rem] overflow-y-auto">
          {MORE_NAV.map((g, i) => (
            <div key={g.label}>
              {i > 0 && <DropdownMenuSeparator />}
              <DropdownMenuLabel className="text-[10px] uppercase tracking-wider text-muted-foreground">
                {g.label}
              </DropdownMenuLabel>
              {g.items.map((n) => (
                <DropdownMenuItem key={n.label} asChild>
                  <Link to={n.to}>{n.label}</Link>
                </DropdownMenuItem>
              ))}
            </div>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </nav>
  );
}

/** A phone has no room for the tabs, so a Menu button slides out the same list. */
export function MobileNav() {
  const [open, setOpen] = useState(false);
  const active = useIsActive();
  const close = () => setOpen(false);
  return (
    <div className="xl:hidden">
      <Button
        variant="outline"
        size="sm"
        className="h-9 gap-1.5"
        onClick={() => setOpen(true)}
        aria-label="Open menu"
      >
        <Menu className="h-4 w-4" /> Menu
      </Button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="left" className="w-[min(20rem,90vw)] overflow-y-auto p-0">
          <SheetHeader className="border-b border-border/60 px-4 py-3">
            <SheetTitle className="font-display text-lg tracking-wide">
              Catamounts Strength
            </SheetTitle>
          </SheetHeader>
          <div className="space-y-1 p-2">
            {MAIN_NAV.map((n) => (
              <Link
                key={n.label}
                to={n.to}
                onClick={close}
                className={cn(
                  "block rounded-md px-3 py-2.5 text-base font-semibold",
                  active(n) ? "bg-primary text-primary-foreground" : "hover:bg-accent",
                )}
              >
                {n.label}
              </Link>
            ))}
            {MORE_NAV.map((g) => (
              <div key={g.label} className="pt-3">
                <div className="px-3 pb-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                  {g.label}
                </div>
                {g.items.map((n) => (
                  <Link
                    key={n.label}
                    to={n.to}
                    onClick={close}
                    className={cn(
                      "block rounded-md px-3 py-2 text-sm",
                      active(n) ? "bg-primary/15 font-semibold text-primary" : "hover:bg-accent",
                    )}
                  >
                    {n.label}
                  </Link>
                ))}
              </div>
            ))}
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}
