import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/")({
  beforeLoad: () => {
    throw redirect({ to: "/today" });
  },
  head: () => ({
    meta: [{ title: "Strength Lab — Performance OS" }],
  }),
  component: () => null,
});
