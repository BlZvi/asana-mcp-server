import { z } from "zod";
import { resolveWorkspace } from "../config.js";
import { jsonResponse, successResponse } from "./helpers.js";
import type { ToolEntry } from "./types.js";

const projectPrivacy = z
  .enum(["public_to_workspace", "private", "private_to_team"])
  .optional()
  .describe(
    "Use private for invite-only projects or public_to_workspace for workspace visibility. private_to_team is deprecated.",
  );

export const projectSearchFields = {
  workspace: z
    .string()
    .optional()
    .describe(
      "The GID of the workspace to search in (numeric string, e.g. `'1234567890123'`). Get it from asana_list_workspaces. Can be omitted if ASANA_DEFAULT_WORKSPACE_GID is set.",
    ),
  text: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe(
      "Search the project name using Asana's search index. Recent edits can take time to appear.",
    ),
  completed: z.boolean().optional().describe("Filter on project completion."),
  teams_any: z
    .string()
    .min(1)
    .optional()
    .describe("Comma-separated team GIDs."),
  owner_any: z
    .string()
    .min(1)
    .optional()
    .describe("Comma-separated owner GIDs, emails or 'me'."),
  members_any: z
    .string()
    .min(1)
    .optional()
    .describe("Comma-separated members to include."),
  members_not: z
    .string()
    .min(1)
    .optional()
    .describe("Comma-separated members to exclude."),
  portfolios_any: z
    .string()
    .min(1)
    .optional()
    .describe("Comma-separated portfolio GIDs."),
  custom_fields: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
    .optional()
    .describe(
      "Custom field search filters keyed by GID.operator, e.g. 123.value or 456.is_set.",
    ),
  due_on: z.iso
    .date()
    .optional()
    .describe("Project due date on this day (YYYY-MM-DD)."),
  due_on_before: z.iso
    .date()
    .optional()
    .describe("Project due date before this day (YYYY-MM-DD)."),
  due_on_after: z.iso
    .date()
    .optional()
    .describe("Project due date after this day (YYYY-MM-DD)."),
  start_on: z.iso
    .date()
    .optional()
    .describe("Project start date on this day (YYYY-MM-DD)."),
  start_on_before: z.iso
    .date()
    .optional()
    .describe("Project start date before this day (YYYY-MM-DD)."),
  start_on_after: z.iso
    .date()
    .optional()
    .describe("Project start date after this day (YYYY-MM-DD)."),
  created_on: z.iso
    .date()
    .optional()
    .describe("Project creation date on this day (YYYY-MM-DD)."),
  created_on_before: z.iso
    .date()
    .optional()
    .describe("Project creation date before this day (YYYY-MM-DD)."),
  created_on_after: z.iso
    .date()
    .optional()
    .describe("Project creation date after this day (YYYY-MM-DD)."),
  completed_on: z.iso
    .date()
    .optional()
    .describe("Project completion date on this day (YYYY-MM-DD)."),
  completed_on_before: z.iso
    .date()
    .optional()
    .describe("Project completion date before this day (YYYY-MM-DD)."),
  completed_on_after: z.iso
    .date()
    .optional()
    .describe("Project completion date after this day (YYYY-MM-DD)."),
  created_at_before: z.iso
    .datetime({ offset: true })
    .optional()
    .describe("Project created before this ISO timestamp."),
  created_at_after: z.iso
    .datetime({ offset: true })
    .optional()
    .describe("Project created after this ISO timestamp."),
  completed_at_before: z.iso
    .datetime({ offset: true })
    .optional()
    .describe("Project completed before this ISO timestamp."),
  completed_at_after: z.iso
    .datetime({ offset: true })
    .optional()
    .describe("Project completed after this ISO timestamp."),
  due_at_before: z.iso
    .datetime({ offset: true })
    .optional()
    .describe("Project due before this ISO timestamp."),
  due_at_after: z.iso
    .datetime({ offset: true })
    .optional()
    .describe("Project due after this ISO timestamp."),
  sort_by: z
    .enum([
      "due_date",
      "created_at",
      "completed_at",
      "modified_at",
      "relevance",
    ])
    .optional()
    .describe("Sort by relevance or a project date. Defaults to modified_at."),
  sort_ascending: z
    .boolean()
    .optional()
    .describe("True sorts ascending. Defaults to false."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe(
      "Maximum matches. Native search has no offset cursor. Sort by created_at and adjust the date range for more.",
    ),
  opt_fields: z
    .string()
    .optional()
    .describe(
      "Comma-separated extra fields to include. Useful values: `color,archived,team.name,created_at,modified_at,due_on`. Default fields: gid, name, resource_type.",
    ),
};

export const projectTools: ToolEntry[] = [
  {
    name: "asana_search_projects",
    description:
      "Search projects by text or advanced filters on paid plans (up to 100 matches). Plain text falls back to local matching on a 402. For exhaustive regex searches or archived projects use name_pattern separately. Returns a project array.",
    readOnly: true,
    inputSchema: {
      ...projectSearchFields,
      name_pattern: z
        .string()
        .optional()
        .describe(
          "Case-insensitive JavaScript regex matched locally across pages. Use '.' to list all active projects.",
        ),
      archived: z
        .boolean()
        .optional()
        .describe(
          "For name_pattern only. Defaults to active projects. Set true for archived projects.",
        ),
    },
    handler: async (client, { workspace, name_pattern, archived, ...opts }) =>
      jsonResponse(
        await client.searchProjects(
          resolveWorkspace(workspace),
          name_pattern,
          archived,
          opts,
        ),
      ),
  },
  {
    name: "asana_get_project",
    description:
      "Get project details, including privacy_setting and due_on. A project may have no associated team.",
    readOnly: true,
    inputSchema: {
      project_id: z
        .string()
        .describe(
          "The GID of the project (numeric string, e.g. `'1234567890123'`). Get it from asana_search_projects.",
        ),
      opt_fields: z
        .string()
        .optional()
        .describe(
          "Comma-separated extra fields to include. Useful values: `team.name,workspace.name,current_status_update,members`.",
        ),
    },
    handler: async (client, { project_id, ...opts }) =>
      jsonResponse(await client.getProject(project_id, opts)),
  },
  {
    name: "asana_get_project_task_counts",
    description:
      "Get task counts for a project broken down by completion status. IMPORTANT: returns an empty object unless opt_fields specifies count fields explicitly. Always include opt_fields.",
    readOnly: true,
    inputSchema: {
      project_id: z
        .string()
        .describe(
          "The GID of the project (numeric string, e.g. `'1234567890123'`).",
        ),
      opt_fields: z
        .string()
        .optional()
        .describe(
          "Required to get any data. Recommended: `num_tasks,num_completed_tasks,num_incomplete_tasks,num_milestones,num_incomplete_milestones`.",
        ),
    },
    handler: async (client, { project_id, ...opts }) =>
      jsonResponse(await client.getProjectTaskCounts(project_id, opts)),
  },
  {
    name: "asana_get_project_sections",
    description:
      "List all sections in a project. Returns array of objects with gid, name, resource_type. Section GIDs are needed to place tasks in specific sections or to call section-specific tools.",
    readOnly: true,
    inputSchema: {
      project_id: z
        .string()
        .describe(
          "The GID of the project (numeric string, e.g. `'1234567890123'`).",
        ),
      opt_fields: z
        .string()
        .optional()
        .describe(
          "Comma-separated extra fields to include. Default fields: gid, name, resource_type.",
        ),
    },
    handler: async (client, { project_id, ...opts }) =>
      jsonResponse(await client.getProjectSections(project_id, opts)),
  },
  {
    name: "asana_create_project",
    description:
      "Create a new project in a workspace. The associated team is optional, including in organizations. Returns the created project object.",
    readOnly: false,
    inputSchema: {
      workspace: z
        .string()
        .optional()
        .describe(
          "The GID of the workspace (numeric string). Get it from asana_list_workspaces. Can be omitted if ASANA_DEFAULT_WORKSPACE_GID is set.",
        ),
      name: z.string().describe("Name of the project."),
      team: z
        .string()
        .optional()
        .describe(
          "Optional team GID. To grant access to a team, use project memberships.",
        ),
      notes: z
        .string()
        .optional()
        .describe("Plain-text description or notes for the project."),
      color: z
        .string()
        .optional()
        .describe(
          "Color of the project. One of: dark-pink, dark-green, dark-blue, dark-red, dark-teal, dark-brown, dark-orange, dark-purple, dark-warm-gray, light-pink, light-green, light-blue, light-red, light-teal, light-brown, light-orange, light-purple, light-warm-gray.",
        ),
      privacy_setting: projectPrivacy,
      default_view: z
        .string()
        .optional()
        .describe(
          "Default view when opening the project. One of: list, board, calendar, timeline.",
        ),
      opt_fields: z
        .string()
        .optional()
        .describe(
          "Comma-separated fields to include in the response. Default fields: gid, name, resource_type.",
        ),
    },
    handler: async (client, { workspace, opt_fields, ...data }) =>
      jsonResponse(
        await client.createProject(
          { ...data, workspace: resolveWorkspace(workspace) },
          { opt_fields },
        ),
      ),
  },
  {
    name: "asana_update_project",
    description:
      "Update fields on an existing project. Only supply the fields you want to change. Returns the updated project object.",
    readOnly: false,
    inputSchema: {
      project_gid: z
        .string()
        .describe(
          "The GID of the project to update (numeric string, e.g. `'1234567890123'`).",
        ),
      name: z.string().optional().describe("New name for the project."),
      notes: z.string().optional().describe("New plain-text description."),
      html_notes: z
        .string()
        .optional()
        .describe(
          "New HTML-formatted description. Follows the same tag restrictions as html_notes on tasks.",
        ),
      color: z
        .string()
        .optional()
        .describe(
          "New color. One of: dark-pink, dark-green, dark-blue, dark-red, dark-teal, dark-brown, dark-orange, dark-purple, dark-warm-gray, light-pink, light-green, light-blue, light-red, light-teal, light-brown, light-orange, light-purple, light-warm-gray.",
        ),
      due_on: z
        .string()
        .optional()
        .describe("New due date in YYYY-MM-DD format."),
      start_on: z
        .string()
        .optional()
        .describe("New start date in YYYY-MM-DD format."),
      archived: z
        .boolean()
        .optional()
        .describe("Set to true to archive the project, false to unarchive."),
      privacy_setting: projectPrivacy,
      public: z
        .boolean()
        .optional()
        .describe(
          "Legacy alias for privacy_setting. True selects public_to_workspace, false selects private.",
        ),
      default_view: z
        .string()
        .optional()
        .describe("New default view. One of: list, board, calendar, timeline."),
      opt_fields: z
        .string()
        .optional()
        .describe("Comma-separated fields to include in the response."),
    },
    handler: async (
      client,
      { project_gid, public: visible, opt_fields, ...data },
    ) => {
      if (visible !== undefined) {
        if (data.privacy_setting)
          throw new Error("Use either public or privacy_setting");
        data.privacy_setting = visible ? "public_to_workspace" : "private";
      }
      return jsonResponse(
        await client.updateProject(project_gid, data, { opt_fields }),
      );
    },
  },
  {
    name: "asana_delete_project",
    description:
      "Permanently delete a project and all its tasks. This action cannot be undone.",
    readOnly: false,
    inputSchema: {
      project_gid: z
        .string()
        .describe(
          "The GID of the project to delete (numeric string, e.g. `'1234567890123'`).",
        ),
    },
    handler: async (client, { project_gid }) => {
      await client.deleteProject(project_gid);
      return successResponse(`Successfully deleted project ${project_gid}`);
    },
  },
];
