import { z } from "zod";
import { resolveWorkspace } from "../config.js";
import { jsonResponse } from "./helpers.js";
import type { ToolEntry } from "./types.js";

/** Users accepted wherever Asana takes a person: GID, email, or `me`. */
const userList = (what: string) =>
  z
    .union([z.array(z.string()), z.string()])
    .describe(
      `${what}: array or comma-separated list of users, each a user GID, an email address, or \`me\`.`,
    );

const toList = (value: string[] | string): string[] =>
  (Array.isArray(value) ? value : value.split(","))
    .map((v) => v.trim())
    .filter(Boolean);

const optFields = (useful: string) =>
  z
    .string()
    .optional()
    .describe(
      `Comma-separated extra fields to include. Useful values: ${useful}.`,
    );

const followerTarget = z
  .enum(["task", "project", "goal"])
  .describe("Kind of object whose followers change.");

const RESOURCE_PATH = {
  task: "tasks",
  project: "projects",
  goal: "goals",
} as const;

export const collaborationTools: ToolEntry[] = [
  // --- Followers and members -------------------------------------------------
  {
    readOnly: false,
    name: "asana_add_followers",
    description:
      "Add followers (collaborators) to a task, project or goal. Followers get notified of updates. Accepts user GIDs, emails or `me`, so no lookup is needed when the user gives an email. Returns the updated object.",
    inputSchema: {
      resource_type: followerTarget,
      resource_gid: z.string().describe("GID of the task, project or goal."),
      followers: userList("Users to add"),
      opt_fields: optFields("`followers.name,followers.email`"),
    },
    idempotent: true,
    handler: async (
      client,
      { resource_type, resource_gid, followers, opt_fields },
    ) =>
      jsonResponse(
        await client.changeFollowers(
          RESOURCE_PATH[resource_type as keyof typeof RESOURCE_PATH],
          resource_gid,
          "add",
          toList(followers),
          { opt_fields },
        ),
      ),
  },
  {
    readOnly: false,
    name: "asana_remove_followers",
    description:
      "Remove followers from a task, project or goal. They stop receiving update notifications; nothing else changes. Accepts user GIDs, emails or `me`. Returns the updated object.",
    inputSchema: {
      resource_type: followerTarget,
      resource_gid: z.string().describe("GID of the task, project or goal."),
      followers: userList("Users to remove"),
      opt_fields: optFields("`followers.name`"),
    },
    // Unfollowing is trivially reversible; not a destructive operation.
    destructive: false,
    handler: async (
      client,
      { resource_type, resource_gid, followers, opt_fields },
    ) =>
      jsonResponse(
        await client.changeFollowers(
          RESOURCE_PATH[resource_type as keyof typeof RESOURCE_PATH],
          resource_gid,
          "remove",
          toList(followers),
          { opt_fields },
        ),
      ),
  },
  {
    readOnly: false,
    name: "asana_add_project_members",
    description:
      "Give users access to a project as members. Accepts user GIDs, emails or `me`. Returns the updated project. Use asana_get_project_memberships to see current members and their access level.",
    inputSchema: {
      project_gid: z.string().describe("GID of the project."),
      members: userList("Users to add"),
      opt_fields: optFields("`members.name`"),
    },
    idempotent: true,
    handler: async (client, { project_gid, members, opt_fields }) =>
      jsonResponse(
        await client.changeProjectMembers(project_gid, "add", toList(members), {
          opt_fields,
        }),
      ),
  },
  {
    readOnly: false,
    name: "asana_remove_project_members",
    description:
      "Revoke users' membership of a project. They may lose access to the project if it is private. Accepts user GIDs, emails or `me`. Returns the updated project.",
    inputSchema: {
      project_gid: z.string().describe("GID of the project."),
      members: userList("Users to remove"),
      opt_fields: optFields("`members.name`"),
    },
    destructive: true,
    handler: async (client, { project_gid, members, opt_fields }) =>
      jsonResponse(
        await client.changeProjectMembers(
          project_gid,
          "remove",
          toList(members),
          { opt_fields },
        ),
      ),
  },
  {
    readOnly: true,
    name: "asana_get_project_memberships",
    description:
      "List who has access to a project and at what level (editor, commenter, viewer). Optionally filter to one user to answer 'does X have access?'.",
    inputSchema: {
      project_gid: z.string().describe("GID of the project."),
      user: z
        .string()
        .optional()
        .describe(
          "Only return the membership for this user (GID, email or `me`).",
        ),
      limit: z.number().optional().describe("Results per page (1-100)."),
      offset: z
        .string()
        .optional()
        .describe(
          "Pagination offset token from a previous response's next_page.offset.",
        ),
      opt_fields: optFields("`member.name,member.email,access_level`"),
    },
    handler: async (client, { project_gid, ...query }) =>
      jsonResponse(await client.getProjectMemberships(project_gid, query)),
  },

  // --- Status updates ----------------------------------------------------------
  {
    readOnly: true,
    name: "asana_get_status_updates",
    description:
      "List status updates posted on a project, portfolio or goal, newest first. Prefer this over asana_get_project_statuses, which Asana has deprecated and which covers projects only.",
    inputSchema: {
      parent: z
        .string()
        .describe(
          "GID of the project, portfolio or goal whose status updates to list.",
        ),
      created_since: z
        .string()
        .optional()
        .describe("Only updates created after this ISO 8601 date-time."),
      limit: z.number().optional().describe("Results per page (1-100)."),
      offset: z
        .string()
        .optional()
        .describe(
          "Pagination offset token from a previous response's next_page.offset.",
        ),
      opt_fields: optFields("`title,text,status_type,created_at,author.name`"),
    },
    handler: async (client, { parent, ...query }) =>
      jsonResponse(await client.getStatusUpdates(parent, query)),
  },
  {
    readOnly: true,
    name: "asana_get_status_update",
    description:
      "Get one status update by GID, including its full text, status and author.",
    inputSchema: {
      status_update_gid: z.string().describe("GID of the status update."),
      opt_fields: optFields(
        "`title,text,html_text,status_type,parent.name,author.name`",
      ),
    },
    handler: async (client, { status_update_gid, opt_fields }) =>
      jsonResponse(
        await client.getStatusUpdate(status_update_gid, { opt_fields }),
      ),
  },
  {
    readOnly: false,
    name: "asana_create_status_update",
    description:
      "Post a status update on a project, portfolio or goal. It is sent to all followers of the parent, so show the user the final text and get confirmation first. Valid status_type values: projects and portfolios `on_track`, `at_risk`, `off_track`, `on_hold`, `complete`, `dropped`; goals `on_track`, `at_risk`, `off_track`, `achieved`, `partial`, `missed`, `dropped`.",
    inputSchema: {
      parent: z.string().describe("GID of the project, portfolio or goal."),
      status_type: z
        .enum([
          "on_track",
          "at_risk",
          "off_track",
          "on_hold",
          "complete",
          "achieved",
          "partial",
          "missed",
          "dropped",
        ])
        .describe(
          "Overall state. Allowed values depend on the parent type (see description).",
        ),
      title: z
        .string()
        .optional()
        .describe("Headline, e.g. `Week 23: on track`."),
      text: z
        .string()
        .optional()
        .describe("Plain-text body. Provide this or html_text."),
      html_text: z
        .string()
        .optional()
        .describe(
          "Rich-text body wrapped in `<body>`; used instead of text when given.",
        ),
      opt_fields: optFields("`title,status_type,created_at,permalink_url`"),
    },
    handler: async (
      client,
      { parent, status_type, title, text, html_text, opt_fields },
    ) => {
      if (!text && !html_text) {
        throw new Error("Provide text or html_text for the status update.");
      }
      return jsonResponse(
        await client.createStatusUpdate(
          {
            parent,
            status_type,
            title,
            ...(html_text ? { html_text } : { text }),
          },
          { opt_fields },
        ),
      );
    },
  },
  {
    readOnly: false,
    name: "asana_delete_status_update",
    description: "Permanently delete a status update. This cannot be undone.",
    inputSchema: {
      status_update_gid: z
        .string()
        .describe("GID of the status update to delete."),
    },
    handler: async (client, { status_update_gid }) =>
      jsonResponse(await client.deleteStatusUpdate(status_update_gid)),
  },

  // --- Duplication and templates ----------------------------------------------
  {
    readOnly: false,
    name: "asana_duplicate_task",
    description:
      "Copy a task, optionally with its subtasks, notes, assignee, dates, attachments, tags, followers, projects, dependencies or parent. Runs asynchronously: returns a job whose `new_task` is the copy. Poll asana_get_job if you need to wait for subtasks to finish copying.",
    inputSchema: {
      task_gid: z.string().describe("GID of the task to copy."),
      name: z.string().describe("Name of the new task."),
      include: z
        .string()
        .optional()
        .describe(
          "Comma-separated parts to copy: `assignee,attachments,dates,dependencies,followers,notes,parent,projects,subtasks,tags`. Default: notes,assignee,subtasks,attachments,tags,followers,projects,dates,dependencies,parent.",
        ),
    },
    idempotent: false,
    handler: async (client, { task_gid, name, include }) =>
      jsonResponse(await client.duplicateTask(task_gid, { name, include })),
  },
  {
    readOnly: false,
    name: "asana_duplicate_project",
    description:
      "Copy a project with all its tasks, views and rules. Optional parts must be listed in `include`. Can shift all dates so the copy starts or ends on a given day. Runs asynchronously: returns a job whose `new_project` is the copy; poll asana_get_job until `status` is `succeeded`.",
    inputSchema: {
      project_gid: z.string().describe("GID of the project to copy."),
      name: z.string().describe("Name of the new project."),
      team: z
        .string()
        .optional()
        .describe("Team GID for the copy (organizations only)."),
      include: z
        .string()
        .optional()
        .describe(
          "Comma-separated optional parts: `allocations,forms,members,notes,permissions,task_assignee,task_attachments,task_dates,task_dependencies,task_followers,task_notes,task_projects,task_subtasks,task_tags,task_templates,task_type_default`.",
        ),
      shift_dates_start_on: z
        .string()
        .optional()
        .describe(
          "YYYY-MM-DD. Shift task dates so the copy starts on this day. Requires `task_dates` in include. Do not combine with shift_dates_due_on.",
        ),
      shift_dates_due_on: z
        .string()
        .optional()
        .describe(
          "YYYY-MM-DD. Shift task dates so the last due date lands on this day. Requires `task_dates` in include.",
        ),
      skip_weekends: z
        .boolean()
        .optional()
        .describe("When shifting dates, skip weekends. Default true."),
    },
    idempotent: false,
    handler: async (client, args) => {
      const shift = args.shift_dates_start_on ?? args.shift_dates_due_on;
      const data: Record<string, unknown> = {
        name: args.name,
        team: args.team,
        include: args.include,
      };
      if (shift) {
        data.schedule_dates = {
          should_skip_weekends: args.skip_weekends ?? true,
          ...(args.shift_dates_start_on
            ? { start_on: args.shift_dates_start_on }
            : { due_on: args.shift_dates_due_on }),
        };
      }
      return jsonResponse(
        await client.duplicateProject(args.project_gid, data),
      );
    },
  },
  {
    readOnly: true,
    name: "asana_get_job",
    description:
      "Check an asynchronous job started by duplicate or template tools. `status` is `not_started`, `in_progress`, `succeeded` or `failed`; `new_project` / `new_task` identify the result.",
    inputSchema: {
      job_gid: z.string().describe("GID of the job."),
      opt_fields: optFields("`status,new_project.name,new_task.name`"),
    },
    handler: async (client, { job_gid, opt_fields }) =>
      jsonResponse(await client.getJob(job_gid, { opt_fields })),
  },
  {
    readOnly: true,
    name: "asana_get_project_templates",
    description:
      "List project templates in a workspace or team. Use with asana_instantiate_project_template to create a project from a template.",
    inputSchema: {
      workspace: z
        .string()
        .optional()
        .describe(
          "Workspace GID. Can be omitted if ASANA_DEFAULT_WORKSPACE_GID is set and no team is given.",
        ),
      team: z
        .string()
        .optional()
        .describe("Only templates owned by this team."),
      limit: z.number().optional().describe("Results per page (1-100)."),
      offset: z
        .string()
        .optional()
        .describe(
          "Pagination offset token from a previous response's next_page.offset.",
        ),
      opt_fields: optFields(
        "`name,description,team.name,requested_dates,requested_roles`",
      ),
    },
    handler: async (client, { workspace, team, ...rest }) =>
      jsonResponse(
        await client.getProjectTemplates({
          ...rest,
          ...(team ? { team } : { workspace: resolveWorkspace(workspace) }),
        }),
      ),
  },
  {
    readOnly: false,
    name: "asana_instantiate_project_template",
    description:
      "Create a new project from a project template. Templates may define date variables (gid `1` = start date, `2` = due date) and roles to fill; read them first with asana_get_project_templates (`requested_dates,requested_roles`). Runs asynchronously: returns a job whose `new_project` is the result.",
    inputSchema: {
      project_template_gid: z.string().describe("GID of the project template."),
      name: z.string().describe("Name of the new project."),
      team: z
        .string()
        .optional()
        .describe(
          "Team GID (organizations only). Defaults to the template's team.",
        ),
      privacy_setting: z
        .enum(["public_to_workspace", "private"])
        .optional()
        .describe("Who can see the new project."),
      requested_dates: z
        .array(z.object({ gid: z.string(), value: z.string().nullable() }))
        .optional()
        .describe("Date variables: `[{ gid: '1', value: 'YYYY-MM-DD' }]`."),
      requested_roles: z
        .array(z.object({ gid: z.string(), value: z.string() }))
        .optional()
        .describe(
          "Template roles to assign: `[{ gid: '<role gid>', value: '<user gid, email or me>' }]`.",
        ),
    },
    idempotent: false,
    handler: async (client, { project_template_gid, ...data }) =>
      jsonResponse(
        await client.instantiateProjectTemplate(project_template_gid, data),
      ),
  },
  {
    readOnly: true,
    name: "asana_get_task_templates",
    description:
      "List task templates available in a project. Use with asana_instantiate_task_template.",
    inputSchema: {
      project: z.string().describe("Project GID whose task templates to list."),
      limit: z.number().optional().describe("Results per page (1-100)."),
      offset: z
        .string()
        .optional()
        .describe(
          "Pagination offset token from a previous response's next_page.offset.",
        ),
      opt_fields: optFields("`name,template.name,template.description`"),
    },
    handler: async (client, query) =>
      jsonResponse(await client.getTaskTemplates(query)),
  },
  {
    readOnly: false,
    name: "asana_instantiate_task_template",
    description:
      "Create a task from a task template. Runs asynchronously: returns a job whose `new_task` is the result.",
    inputSchema: {
      task_template_gid: z.string().describe("GID of the task template."),
      name: z
        .string()
        .optional()
        .describe("Name for the new task. Defaults to the template's name."),
    },
    idempotent: false,
    handler: async (client, { task_template_gid, name }) =>
      jsonResponse(
        await client.instantiateTaskTemplate(task_template_gid, { name }),
      ),
  },

  // --- Lookups ----------------------------------------------------------------
  {
    readOnly: true,
    name: "asana_get_task_by_custom_id",
    description:
      "Fetch a task by its human-readable custom ID (e.g. `ENG-123`) in one call, without fuzzy name matching. Only works in workspaces that have custom task IDs enabled.",
    inputSchema: {
      custom_id: z
        .string()
        .describe("The custom ID shown on the task, e.g. `ENG-123`."),
      workspace: z
        .string()
        .optional()
        .describe(
          "Workspace GID. Can be omitted if ASANA_DEFAULT_WORKSPACE_GID is set.",
        ),
      opt_fields: optFields(
        "`name,completed,assignee.name,due_on,permalink_url`",
      ),
    },
    handler: async (client, { custom_id, workspace, opt_fields }) =>
      jsonResponse(
        await client.getTaskByCustomId(resolveWorkspace(workspace), custom_id, {
          opt_fields,
        }),
      ),
  },
  {
    readOnly: true,
    name: "asana_get_my_tasks",
    description:
      "List tasks in a user's My Tasks list, exactly as they see it in Asana: everything assigned to them, including tasks outside any project. One call (the list GID is cached). Use completed_since: `now` for open tasks only.",
    inputSchema: {
      user: z
        .string()
        .optional()
        .describe("User GID, email or `me` (default)."),
      workspace: z
        .string()
        .optional()
        .describe(
          "Workspace GID. Can be omitted if ASANA_DEFAULT_WORKSPACE_GID is set.",
        ),
      completed_since: z
        .string()
        .optional()
        .describe(
          "`now` for incomplete tasks only, or an ISO date-time to also include tasks completed since then. Default: `now`.",
        ),
      limit: z
        .number()
        .optional()
        .describe("Results per page (1-100). Default 100."),
      offset: z
        .string()
        .optional()
        .describe(
          "Pagination offset token from a previous response's next_page.offset.",
        ),
      opt_fields: optFields(
        "`name,due_on,completed,projects.name,assignee_section.name,permalink_url`",
      ),
    },
    handler: async (
      client,
      { user, workspace, completed_since, limit, offset, opt_fields },
    ) => {
      const list = await client.getUserTaskList(
        user ?? "me",
        resolveWorkspace(workspace),
        {
          opt_fields: "gid",
        },
      );
      return jsonResponse(
        await client.getTasksForUserTaskList(list.gid, {
          completed_since: completed_since ?? "now",
          limit: limit ?? 100,
          offset,
          opt_fields,
        }),
      );
    },
  },
  {
    readOnly: true,
    name: "asana_search_projects_advanced",
    description:
      "Full-text project search with filters (owner, members, team, portfolio, completion), sorted by relevance or date. Requires a paid Asana plan; on free workspaces use asana_search_projects (name regex) instead.",
    inputSchema: {
      text: z.string().optional().describe("Full-text match on project name."),
      workspace: z
        .string()
        .optional()
        .describe(
          "Workspace GID. Can be omitted if ASANA_DEFAULT_WORKSPACE_GID is set.",
        ),
      owner_any: z
        .string()
        .optional()
        .describe("Comma-separated owners (GID, email or `me`)."),
      members_any: z
        .string()
        .optional()
        .describe("Comma-separated members (GID, email or `me`)."),
      teams_any: z.string().optional().describe("Comma-separated team GIDs."),
      portfolios_any: z
        .string()
        .optional()
        .describe("Comma-separated portfolio GIDs."),
      completed: z
        .boolean()
        .optional()
        .describe("Filter on project completion."),
      sort_by: z
        .enum([
          "relevance",
          "modified_at",
          "created_at",
          "due_date",
          "completed_at",
        ])
        .optional()
        .describe("Sort order. Default `modified_at`."),
      sort_ascending: z.boolean().optional().describe("Default false."),
      limit: z.number().optional().describe("Max results (1-100)."),
      opt_fields: optFields(
        "`name,owner.name,team.name,due_on,current_status_update.status_type,permalink_url`",
      ),
    },
    handler: async (
      client,
      { workspace, owner_any, members_any, teams_any, portfolios_any, ...rest },
    ) =>
      jsonResponse(
        await client.searchProjectsAdvanced(resolveWorkspace(workspace), {
          ...rest,
          "owner.any": owner_any,
          "members.any": members_any,
          "teams.any": teams_any,
          "portfolios.any": portfolios_any,
        }),
      ),
  },
];
