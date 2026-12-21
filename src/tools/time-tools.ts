import { z } from "zod";
import { resolveWorkspace } from "../config.js";
import { jsonResponse, successResponse } from "./helpers.js";
import type { ToolEntry } from "./types.js";

const pageOptions = {
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe("Results per page (1-100)."),
  offset: z.string().optional().describe("Cursor from next_page.offset."),
};
const entryFields = {
  duration_minutes: z.number().int().positive().describe("Minutes worked."),
  entered_on: z.iso
    .date()
    .optional()
    .describe("Day worked. Defaults to today on creation."),
  assignee: z
    .string()
    .min(1)
    .optional()
    .describe(
      "GID of the user whose time is logged. Logging for another user requires reviewer or admin access.",
    ),
  attributable_to: z
    .string()
    .min(1)
    .optional()
    .describe("GID of the project whose budget should include this time."),
  description: z
    .string()
    .optional()
    .describe(
      "Description of the work performed. Requires Timesheets and Budgets.",
    ),
  categories: z
    .array(z.string().min(1))
    .max(1)
    .optional()
    .describe(
      "Replace the category with one GID from asana_get_time_tracking_categories or clear it with []. Requires Timesheets and Budgets.",
    ),
  billable_status: z
    .enum(["billable", "nonBillable", "notApplicable"])
    .optional()
    .describe("Requires Timesheets and Budgets."),
  opt_fields: z
    .string()
    .optional()
    .describe(
      "Suggested fields include duration_minutes,entered_on,assignee.name,created_by.name,categories.name,description,attributable_to.name,billable_status.",
    ),
};

export const timeTools: ToolEntry[] = [
  {
    readOnly: true,
    name: "asana_get_time_periods",
    description:
      "List all time periods in a workspace (fiscal years, halves, and quarters). Time periods are used to scope goals. Returns a hierarchical array: FY (fiscal year) → H (half-year) → Q (quarter), each with gid, display_name, start_on, end_on, and parent. Use the GIDs with asana_create_goal or asana_get_goals.",
    inputSchema: {
      workspace: z
        .string()
        .optional()
        .describe(
          "The GID of the workspace (numeric string, e.g. `'1234567890123'`). Get it from asana_list_workspaces. Can be omitted if ASANA_DEFAULT_WORKSPACE_GID is set.",
        ),
      start_on: z
        .string()
        .describe(
          "Filter to time periods starting on or after this date (YYYY-MM-DD format).",
        )
        .optional(),
      end_on: z
        .string()
        .describe(
          "Filter to time periods ending on or before this date (YYYY-MM-DD format).",
        )
        .optional(),
      limit: z.number().describe("Results per page (1-100).").optional(),
      offset: z
        .string()
        .describe(
          "Pagination offset token from a previous response's next_page.offset.",
        )
        .optional(),
      opt_fields: z
        .string()
        .describe(
          "Comma-separated extra fields to include. Useful values: `gid,display_name,start_on,end_on,parent.display_name,parent.gid`. Default fields: gid, resource_type.",
        )
        .optional(),
    },
    handler: async (client, { workspace, ...opts }) =>
      jsonResponse(
        await client.getTimePeriods(resolveWorkspace(workspace), opts),
      ),
  },
  {
    readOnly: true,
    name: "asana_get_time_period",
    description:
      "Get full details for a single time period by GID. Returns display_name, start_on, end_on, and parent time period. Use asana_get_time_periods to find GIDs.",
    inputSchema: {
      time_period_gid: z
        .string()
        .describe(
          "The GID of the time period (numeric string, e.g. `'1234567890123'`). Get GIDs from asana_get_time_periods.",
        ),
      opt_fields: z
        .string()
        .describe(
          "Comma-separated extra fields to include. Useful values: `gid,display_name,start_on,end_on,parent.display_name,parent.gid`. Default fields: gid, resource_type.",
        )
        .optional(),
    },
    handler: async (client, { time_period_gid, ...opts }) =>
      jsonResponse(await client.getTimePeriod(time_period_gid, opts)),
  },
  {
    readOnly: true,
    name: "asana_get_time_tracking_categories",
    description:
      "List time tracking categories in a workspace for use on time entries. Defaults to active categories.",
    inputSchema: {
      workspace: z
        .string()
        .min(1)
        .optional()
        .describe("Workspace GID. Defaults to ASANA_DEFAULT_WORKSPACE_GID."),
      is_archived: z
        .boolean()
        .optional()
        .describe(
          "True selects archived categories, false selects active ones.",
        ),
      ...pageOptions,
      opt_fields: z
        .string()
        .optional()
        .describe("Suggested fields include name,is_archived."),
    },
    handler: async (client, { workspace, ...opts }) =>
      jsonResponse(
        await client.getTimeTrackingCategories(
          resolveWorkspace(workspace),
          opts,
        ),
      ),
  },
  {
    readOnly: true,
    name: "asana_get_time_tracking_entries",
    description:
      "List time entries on a task, optionally filtering by the dates worked. Assignee identifies whose time was logged and created_by identifies the person who entered it.",
    inputSchema: {
      task_gid: z.string().min(1).describe("Task GID."),
      entered_on_start_date: z.iso
        .date()
        .optional()
        .describe("First day to include."),
      entered_on_end_date: z.iso
        .date()
        .optional()
        .describe("Last day to include."),
      ...pageOptions,
      opt_fields: z
        .string()
        .optional()
        .describe(
          "Suggested fields include duration_minutes,entered_on,assignee.name,created_by.name,categories.name,attributable_to.name. Use asana_get_time_tracking_entry for billing and description.",
        ),
    },
    handler: async (client, { task_gid, ...opts }) => {
      const { entered_on_start_date: start, entered_on_end_date: end } = opts;
      if (start && end && start > end)
        throw new Error(
          "entered_on_start_date must be on or before entered_on_end_date",
        );
      return jsonResponse(
        await client.getTimeTrackingEntriesForTask(task_gid, opts),
      );
    },
  },
  {
    readOnly: false,
    name: "asana_create_time_tracking_entry",
    description:
      "Log time spent on a task. Time tracking must be enabled in the workspace.",
    inputSchema: {
      task_gid: z.string().min(1).describe("Task GID."),
      ...entryFields,
    },
    handler: async (client, { task_gid, opt_fields, ...data }) =>
      jsonResponse(
        await client.createTimeTrackingEntry(task_gid, data, { opt_fields }),
      ),
  },
  {
    readOnly: true,
    name: "asana_get_time_tracking_entry",
    description:
      "Get a single time entry. Use asana_get_time_tracking_entries to find entry GIDs.",
    inputSchema: {
      time_tracking_entry_gid: z.string().min(1).describe("Time entry GID."),
      opt_fields: entryFields.opt_fields,
    },
    handler: async (client, { time_tracking_entry_gid, ...opts }) =>
      jsonResponse(
        await client.getTimeTrackingEntry(time_tracking_entry_gid, opts),
      ),
  },
  {
    readOnly: false,
    name: "asana_update_time_tracking_entry",
    description:
      "Change the duration, date, attribution, description, category or billing status of a time entry. Supply only the fields to change.",
    inputSchema: {
      time_tracking_entry_gid: z.string().min(1).describe("Time entry GID."),
      ...entryFields,
      duration_minutes: entryFields.duration_minutes.optional(),
    },
    handler: async (client, { time_tracking_entry_gid, opt_fields, ...data }) =>
      jsonResponse(
        await client.updateTimeTrackingEntry(time_tracking_entry_gid, data, {
          opt_fields,
        }),
      ),
  },
  {
    readOnly: false,
    name: "asana_delete_time_tracking_entry",
    description:
      "Permanently delete a time tracking entry from a task. This cannot be undone. Returns a success message.",
    inputSchema: {
      time_tracking_entry_gid: z
        .string()
        .describe(
          "The GID of the time tracking entry to delete (numeric string, e.g. `'1234567890123'`).",
        ),
    },
    handler: async (client, { time_tracking_entry_gid }) => {
      await client.deleteTimeTrackingEntry(time_tracking_entry_gid);
      return successResponse(
        `Successfully deleted time tracking entry ${time_tracking_entry_gid}`,
      );
    },
  },
];
