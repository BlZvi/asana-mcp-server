import type { GetPromptResult } from "@modelcontextprotocol/sdk/types.js";
import type { ZodRawShape } from "zod";
import type { AsanaClientWrapper } from "../asana-client-wrapper.js";
import { todayISO as tzTodayISO } from "../lib/dates.js";

/**
 * Today's date as YYYY-MM-DD in the configured timezone.
 *
 * Delegates to the timezone-aware implementation. Using UTC here caused tasks
 * to be flagged overdue a day early for users west of UTC.
 */
export const todayISO = (): string => tzTodayISO();

export type PromptHandlerFn = (
  client: AsanaClientWrapper,
  args: Record<string, string | undefined>,
) => Promise<GetPromptResult>;

export type PromptEntry = {
  name: string;
  description: string;
  readOnly: boolean;
  argsSchema: ZodRawShape;
  handler: PromptHandlerFn;
  /** Human-friendly label shown in slash-command menus. */
  title?: string;
};

/** Human label for a status update's `status_type` (projects, portfolios, goals). */
export function statusLabel(statusType: string | undefined): string {
  if (!statusType) return "";
  const labels: Record<string, string> = {
    on_track: "On Track",
    at_risk: "At Risk",
    off_track: "Off Track",
    on_hold: "On Hold",
    complete: "Complete",
    achieved: "Achieved",
    partial: "Partially Achieved",
    missed: "Missed",
    dropped: "Dropped",
  };
  return labels[statusType] ?? statusType;
}
