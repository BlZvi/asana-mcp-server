import { z } from "zod";
import { resolveWorkspace } from "../config.js";
import { jsonResponse, successResponse } from "./helpers.js";
import type { ToolEntry } from "./types.js";

export const goalTools: ToolEntry[] = [
  {
    readOnly: true,
    name: "asana_get_goal",
    description:
      "Get full details for a goal by GID. Returns name, status, notes, owner, team, time_period, followers, and workspace. Use asana_get_goals to list goals and find GIDs.",
    inputSchema: {
      goal_gid: z
        .string()
        .describe(
          "The GID of the goal (numeric string, e.g. `'1234567890123'`). Get goal GIDs from asana_get_goals.",
        ),
      opt_fields: z
        .string()
        .describe(
          "Comma-separated extra fields to include. Useful values: `gid,name,status,notes,due_on,start_on,owner.name,team.name,time_period.display_name,followers.name,workspace.name,is_workspace_level,metric`. Default fields: gid, resource_type, and several others.",
        )
        .optional(),
    },
    handler: async (client, { goal_gid, ...opts }) =>
      jsonResponse(await client.getGoal(goal_gid, opts)),
  },
  {
    readOnly: true,
    name: "asana_get_goals",
    description:
      "List goals in a workspace. Returns an array of goal objects with gid, name, status, owner, and team. Filter by team or time period using optional params. Supports pagination.",
    inputSchema: {
      workspace: z
        .string()
        .optional()
        .describe(
          "The GID of the workspace (numeric string, e.g. `'1234567890123'`). Get it from asana_list_workspaces. Can be omitted if ASANA_DEFAULT_WORKSPACE_GID is set.",
        ),
      team: z
        .string()
        .describe(
          "Filter to goals belonging to a specific team GID. Omit to get goals across all teams.",
        )
        .optional(),
      is_workspace_level: z
        .boolean()
        .describe(
          "Set to true to only return workspace-level goals (not team-specific goals).",
        )
        .optional(),
      time_periods: z
        .string()
        .describe(
          "Comma-separated list of time period GIDs to filter by. Get time period GIDs from asana_get_time_periods.",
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
          "Comma-separated extra fields to include. Useful values: `gid,name,status,due_on,owner.name,team.name,time_period.display_name`. Default fields: gid, resource_type.",
        )
        .optional(),
    },
    handler: async (client, { workspace, ...opts }) =>
      jsonResponse(await client.getGoals(resolveWorkspace(workspace), opts)),
  },
  {
    readOnly: false,
    name: "asana_create_goal",
    description:
      "Create a new goal in a workspace. IMPORTANT: `time_period` is required by the Asana API — get valid GIDs from asana_get_time_periods. Returns the created goal object. Note: `status` can only be set after a goal metric is configured.",
    inputSchema: {
      workspace: z
        .string()
        .optional()
        .describe(
          "The GID of the workspace (numeric string, e.g. `'1234567890123'`). Get it from asana_list_workspaces. Can be omitted if ASANA_DEFAULT_WORKSPACE_GID is set.",
        ),
      name: z.string().describe("Name of the goal."),
      time_period: z
        .string()
        .describe(
          "Required. GID of the time period this goal belongs to. Get valid GIDs from asana_get_time_periods.",
        )
        .optional(),
      notes: z
        .string()
        .describe("Plain-text description of the goal.")
        .optional(),
      html_notes: z
        .string()
        .describe("HTML-formatted description. Root element must be `<body>`.")
        .optional(),
      due_on: z.string().describe("Due date in YYYY-MM-DD format.").optional(),
      start_on: z
        .string()
        .describe("Start date in YYYY-MM-DD format.")
        .optional(),
      status: z
        .enum([
          "green",
          "yellow",
          "red",
          "achieved",
          "partial",
          "missed",
          "dropped",
        ])
        .describe(
          "Goal status. Valid values: `green`, `yellow`, `red`, `achieved`, `partial`, `missed`, `dropped`. Can only be set after a goal metric is configured.",
        )
        .optional(),
      team: z
        .string()
        .describe(
          "GID of the team this goal belongs to. Omit for workspace-level goals.",
        )
        .optional(),
      owner: z
        .string()
        .describe("GID of the user who owns this goal.")
        .optional(),
      opt_fields: z
        .string()
        .describe(
          "Comma-separated fields to include in the response. Useful values: `gid,name,status,due_on,time_period.display_name,owner.name`.",
        )
        .optional(),
    },
    handler: async (client, { workspace, opt_fields, ...data }) =>
      jsonResponse(
        await client.createGoal(
          { ...data, workspace: resolveWorkspace(workspace) },
          { opt_fields },
        ),
      ),
  },
  {
    readOnly: false,
    name: "asana_update_goal",
    description:
      "Update fields on an existing goal. Only supply the fields to change. Returns the updated goal object. Note: setting `status` requires the goal to have a metric configured first — otherwise the API returns an error.",
    inputSchema: {
      goal_gid: z
        .string()
        .describe(
          "The GID of the goal to update (numeric string, e.g. `'1234567890123'`).",
        ),
      name: z.string().describe("New name for the goal.").optional(),
      notes: z.string().describe("New plain-text description.").optional(),
      html_notes: z
        .string()
        .describe(
          "New HTML-formatted description. Root element must be `<body>`.",
        )
        .optional(),
      due_on: z
        .string()
        .describe("New due date in YYYY-MM-DD format.")
        .optional(),
      start_on: z
        .string()
        .describe("New start date in YYYY-MM-DD format.")
        .optional(),
      status: z
        .enum([
          "green",
          "yellow",
          "red",
          "achieved",
          "partial",
          "missed",
          "dropped",
        ])
        .describe(
          "New goal status. Valid values: `green`, `yellow`, `red`, `achieved`, `partial`, `missed`, `dropped`. IMPORTANT: requires the goal to have a metric configured — the API returns an error if no metric is set.",
        )
        .optional(),
      owner: z.string().describe("New owner user GID.").optional(),
      opt_fields: z
        .string()
        .describe(
          "Comma-separated fields to include in the response. Useful values: `gid,name,status,due_on,owner.name`.",
        )
        .optional(),
    },
    handler: async (client, { goal_gid, opt_fields, ...data }) =>
      jsonResponse(await client.updateGoal(goal_gid, data, { opt_fields })),
  },
  {
    readOnly: false,
    name: "asana_delete_goal",
    description:
      "Permanently delete a goal. This cannot be undone. Returns a success message.",
    inputSchema: {
      goal_gid: z
        .string()
        .describe(
          "The GID of the goal to delete (numeric string, e.g. `'1234567890123'`).",
        ),
    },
    handler: async (client, { goal_gid }) => {
      await client.deleteGoal(goal_gid);
      return successResponse(`Successfully deleted goal ${goal_gid}`);
    },
  },
  {
    readOnly: true,
    name: "asana_get_goal_relationships",
    description:
      "List what supports a goal: sub-goals, projects, portfolios and tasks, with each one's contribution weight. Use to roll up goal progress.",
    inputSchema: {
      goal_gid: z.string().describe("GID of the supported (parent) goal."),
      resource_subtype: z
        .enum(["subgoal", "supporting_work"])
        .optional()
        .describe(
          "Only sub-goals, or only supporting projects/portfolios/tasks.",
        ),
      opt_fields: z
        .string()
        .optional()
        .describe(
          "Comma-separated extra fields. Useful values: `contribution_weight,supporting_resource.name,supporting_resource.resource_subtype`.",
        ),
    },
    handler: async (client, { goal_gid, ...query }) =>
      jsonResponse(await client.getGoalRelationships(goal_gid, query)),
  },
  {
    readOnly: true,
    name: "asana_get_parent_goals",
    description:
      "List the goals that this goal supports (one level up the goal tree).",
    inputSchema: {
      goal_gid: z.string().describe("GID of the goal."),
      opt_fields: z
        .string()
        .optional()
        .describe(
          "Comma-separated extra fields. Useful values: `name,owner.name,status,due_on`.",
        ),
    },
    handler: async (client, { goal_gid, opt_fields }) =>
      jsonResponse(await client.getParentGoals(goal_gid, { opt_fields })),
  },
  {
    readOnly: false,
    name: "asana_add_supporting_relationship",
    description:
      "Link a sub-goal, project, portfolio or task as supporting a goal, optionally weighting its contribution to the goal's progress.",
    inputSchema: {
      goal_gid: z.string().describe("GID of the goal being supported."),
      supporting_resource: z
        .string()
        .describe("GID of the supporting goal, project, portfolio or task."),
      contribution_weight: z
        .number()
        .min(0)
        .max(1)
        .optional()
        .describe("Share of the goal's progress driven by this resource, 0-1."),
      opt_fields: z
        .string()
        .optional()
        .describe(
          "Comma-separated extra fields. Useful values: `contribution_weight,supporting_resource.name`.",
        ),
    },
    idempotent: true,
    handler: async (client, { goal_gid, opt_fields, ...data }) =>
      jsonResponse(
        await client.addSupportingRelationship(goal_gid, data, { opt_fields }),
      ),
  },
  {
    readOnly: false,
    name: "asana_remove_supporting_relationship",
    description:
      "Unlink a supporting resource from a goal. The goal and the resource both remain; only the link is removed.",
    inputSchema: {
      goal_gid: z.string().describe("GID of the supported goal."),
      supporting_resource: z
        .string()
        .describe("GID of the resource to unlink."),
    },
    destructive: false,
    handler: async (client, { goal_gid, supporting_resource }) =>
      jsonResponse(
        await client.removeSupportingRelationship(
          goal_gid,
          supporting_resource,
        ),
      ),
  },
  {
    readOnly: false,
    name: "asana_set_goal_metric",
    description:
      "Define how a goal is measured: a numeric target with an initial value, unit (none, percentage, currency) and precision. Use asana_set_goal_progress afterwards to report progress.",
    inputSchema: {
      goal_gid: z.string().describe("GID of the goal."),
      initial_number_value: z.number().describe("Starting value."),
      target_number_value: z
        .number()
        .describe("Value at which the goal is achieved."),
      current_number_value: z
        .number()
        .optional()
        .describe("Current value, if already known."),
      unit: z
        .enum(["none", "percentage", "currency"])
        .optional()
        .describe("Display unit. Percentages are fractions: 0.25 = 25%."),
      currency_code: z
        .string()
        .optional()
        .describe("ISO 4217 code when unit is currency, e.g. `USD`."),
      precision: z
        .number()
        .int()
        .min(0)
        .max(6)
        .optional()
        .describe("Decimal places to display."),
      opt_fields: z
        .string()
        .optional()
        .describe(
          "Comma-separated extra fields. Useful values: `metric,metric.current_display_value`.",
        ),
    },
    handler: async (client, { goal_gid, opt_fields, ...data }) =>
      jsonResponse(await client.setGoalMetric(goal_gid, data, { opt_fields })),
  },
  {
    readOnly: false,
    name: "asana_set_goal_progress",
    description:
      "Update a goal's current metric value (its progress). The goal must already have a metric (see asana_set_goal_metric). Percentages are fractions: 0.4 = 40%.",
    inputSchema: {
      goal_gid: z.string().describe("GID of the goal."),
      current_number_value: z.number().describe("New current value."),
      opt_fields: z
        .string()
        .optional()
        .describe(
          "Comma-separated extra fields. Useful values: `metric.current_display_value,metric.target_number_value`.",
        ),
    },
    idempotent: true,
    handler: async (client, { goal_gid, current_number_value, opt_fields }) =>
      jsonResponse(
        await client.setGoalMetricCurrentValue(goal_gid, current_number_value, {
          opt_fields,
        }),
      ),
  },
];
