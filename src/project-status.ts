import type { AsanaObject } from "./asana-client-wrapper.js";

export const projectStatusTypes = [
  "on_track",
  "at_risk",
  "off_track",
  "on_hold",
  "complete",
  "dropped",
] as const;

// Preserve the original MCP color input and output on the status updates route.
export const statusByColor = {
  green: "on_track",
  yellow: "at_risk",
  red: "off_track",
  blue: "on_hold",
  complete: "complete",
} as const;

export function statusOptions(opts: {
  opt_fields?: string;
  limit?: number;
  offset?: string;
}) {
  if (!opts.opt_fields) return { ...opts };
  const fields = opts.opt_fields
    .split(",")
    .map((key) => (key.trim() === "color" ? "status_type" : key.trim()));
  return { ...opts, opt_fields: [...new Set(fields)].join(",") };
}

export function withLegacyColor(status: AsanaObject) {
  const color = Object.entries(statusByColor).find(
    ([, value]) => value === status.status_type,
  )?.[0];
  return color ? { ...status, color } : status;
}
