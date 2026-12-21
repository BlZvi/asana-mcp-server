import { z } from "zod";
import { jsonResponse } from "./helpers.js";
import type { ToolEntry } from "./types.js";

export const rollupProgress =
  "status,resource_subtype,dates_rollup_progress.total_tasks,dates_rollup_progress.updated_tasks";

const jobFields = z
  .string()
  .optional()
  .default(rollupProgress)
  .describe(
    "Comma-separated job fields. Defaults to status, job subtype and date rollup progress.",
  );

export const rollupTools: ToolEntry[] = [
  {
    readOnly: false,
    name: "asana_rollup_task",
    description:
      "Start a job that updates parent start and due dates throughout this task's subtask tree to cover descendant dates. To inspect the task first, request has_subtasks_date_mismatch on asana_get_task. Poll asana_get_job with the returned job GID.",
    inputSchema: {
      task_gid: z.string().min(1).describe("GID of the root task to roll up."),
      opt_fields: jobFields,
    },
    handler: async (client, { task_gid, ...opts }) =>
      jsonResponse(await client.rollupTask(task_gid, opts)),
  },
  {
    readOnly: false,
    name: "asana_rollup_project",
    description:
      "Start a project-wide job that changes parent start and due dates wherever subtasks fall outside their range. For a single task tree use asana_rollup_task. Poll asana_get_job with the returned job GID.",
    inputSchema: {
      project_gid: z
        .string()
        .min(1)
        .describe("GID of the entire project to roll up."),
      opt_fields: jobFields,
    },
    handler: async (client, { project_gid, ...opts }) =>
      jsonResponse(await client.rollupProject(project_gid, opts)),
  },
];
