import { describe, expect, it } from "vitest";
import {
  describeEvent,
  describeSource,
  eventDateTime,
  eventTime,
  eventsToCsvRows,
  newestFirst,
  type AttendanceEvent,
} from "./attendance-events";

const ev = (over: Partial<AttendanceEvent>): AttendanceEvent => ({
  id: "e1",
  organization_id: "o",
  athlete_id: "a",
  athlete_name: "Marcus Hill",
  session_date: "2026-12-09",
  kind: "status",
  from_status: null,
  to_status: "present",
  weight: null,
  from_weight: null,
  source: "coach",
  actor_id: "u",
  actor_name: "coach.t",
  created_at: "2026-12-09T19:14:07Z",
  ...over,
});

describe("eventTime", () => {
  it("shows Eastern time with seconds", () => {
    // 19:14:07 UTC in December is 2:14:07 PM Eastern (UTC-5)
    expect(eventTime("2026-12-09T19:14:07Z")).toBe("2:14:07 PM");
  });
  it("follows daylight time", () => {
    expect(eventTime("2026-07-09T19:14:07Z")).toBe("3:14:07 PM");
  });
  it("is blank for a bad date", () => {
    expect(eventTime("nope")).toBe("");
  });
  it("adds the day when asked", () => {
    expect(eventDateTime("2026-12-09T19:14:07Z")).toBe("Dec 9, 2:14:07 PM");
  });
});

describe("describeEvent", () => {
  it("says checked in for a first present mark", () => {
    expect(describeEvent(ev({}))).toBe("Checked in");
  });
  it("says what it changed from", () => {
    expect(describeEvent(ev({ from_status: "late", to_status: "present" }))).toBe(
      "Marked present (was late)",
    );
    expect(describeEvent(ev({ from_status: "absent", to_status: "present" }))).toBe(
      "Marked present (was absent)",
    );
    expect(describeEvent(ev({ from_status: "present", to_status: "late" }))).toBe("Marked late");
    expect(describeEvent(ev({ from_status: "present", to_status: "excused" }))).toBe(
      "Marked excused",
    );
    expect(describeEvent(ev({ from_status: "present", to_status: "absent" }))).toBe(
      "Marked absent (was present)",
    );
    expect(describeEvent(ev({ from_status: null, to_status: "absent" }))).toBe("Marked absent");
  });
  it("covers clearing, the kiosk list and weights", () => {
    expect(describeEvent(ev({ kind: "removed", from_status: "present", to_status: null }))).toBe(
      "Cleared (was present)",
    );
    expect(describeEvent(ev({ kind: "reopened", to_status: null }))).toBe(
      "Put back on the kiosk check-in list",
    );
    expect(describeEvent(ev({ kind: "weigh_in", to_status: null, weight: 205 }))).toBe(
      "Weighed in: 205 lb",
    );
    expect(describeEvent(ev({ kind: "weigh_in", to_status: null, weight: 205.5 }))).toBe(
      "Weighed in: 205.5 lb",
    );
    expect(
      describeEvent(
        ev({ kind: "weigh_in_changed", to_status: null, weight: 207, from_weight: 205 }),
      ),
    ).toBe("Weight corrected: 205 lb to 207 lb");
    expect(describeEvent(ev({ kind: "weigh_in_removed", to_status: null, weight: 160 }))).toBe(
      "Weigh-in deleted (160 lb)",
    );
  });
});

describe("describeSource", () => {
  it("names the coach, the kiosk or an import", () => {
    expect(describeSource(ev({}))).toBe("by coach.t");
    expect(describeSource(ev({ actor_name: null }))).toBe("by a coach");
    expect(describeSource(ev({ source: "kiosk", actor_name: null }))).toBe("at the kiosk");
    expect(describeSource(ev({ source: "import" }))).toBe("import by coach.t");
  });
});

describe("order and download", () => {
  const a = ev({ id: "a", created_at: "2026-12-09T19:00:00Z" });
  const b = ev({ id: "b", created_at: "2026-12-09T19:05:00Z" });
  const c = ev({ id: "c", created_at: "2026-12-09T19:05:00Z" });
  it("lists the newest first, same second by id", () => {
    expect(newestFirst([a, b, c]).map((e) => e.id)).toEqual(["c", "b", "a"]);
  });
  it("downloads oldest first with the time and who", () => {
    const rows = eventsToCsvRows([b, a]);
    expect(rows.map((r) => r.time)).toEqual(["2:00:00 PM", "2:05:00 PM"]);
    expect(rows[0]).toMatchObject({
      athlete: "Marcus Hill",
      what_happened: "Checked in",
      by: "coach.t",
      date: "2026-12-09",
    });
  });
  it("writes the kiosk as the one who did it", () => {
    const rows = eventsToCsvRows([ev({ source: "kiosk", actor_name: null })]);
    expect(rows[0].by).toBe("kiosk");
  });
});
