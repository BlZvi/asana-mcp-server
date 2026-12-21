import { z } from "zod";
import { projectStatusTypes, statusByColor } from "../project-status.js";
import { jsonResponse } from "./helpers.js";
import type { ToolEntry } from "./types.js";

export const projectStatusTools: ToolEntry[] = [
  {
    name: "asana_get_project_status",
    description:
      "Get a project status update by GID. Use opt_fields to request status_type, text, title, author.name and created_at. Legacy color selections are supported.",
    readOnly: true,
    inputSchema: {
      project_status_gid: z
        .string()
        .describe(
          "The GID of the project status update (numeric string, e.g. `'1234567890123'`). Get status GIDs from asana_get_project_statuses.",
        ),
      opt_fields: z
        .string()
        .optional()
        .describe(
          "Comma-separated extra fields to include. Useful values: `gid,text,color,title,author.name,created_at,html_text`. Default fields: gid, text, resource_type.",
        ),
    },
    handler: async (client, { project_status_gid, ...opts }) =>
      jsonResponse(await client.getProjectStatus(project_status_gid, opts)),
  },
  {
    name: "asana_get_project_statuses",
    description:
      "List project status updates, newest first. Request status_type for the health of the project. Returns a page of updates.",
    readOnly: true,
    inputSchema: {
      project_gid: z
        .string()
        .describe(
          "The GID of the project (numeric string, e.g. `'1234567890123'`).",
        ),
      limit: z
        .number()
        .int()
        .min(1)
        .max(100)
        .optional()
        .describe("Results per page (1-100)."),
      offset: z
        .string()
        .optional()
        .describe(
          "Pagination offset token from a previous response's next_page.offset.",
        ),
      opt_fields: z
        .string()
        .optional()
        .describe(
          "Comma-separated extra fields to include. Useful values: `gid,text,color,title,author.name,created_at`. Default fields: gid, text, resource_type.",
        ),
    },
    handler: async (client, { project_gid, ...opts }) =>
      jsonResponse(
        await client.getProjectStatusesForProject(project_gid, opts),
      ),
  },
  {
    name: "asana_create_project_status",
    description:
      "Publish a project status update to followers. Supply either status_type or a legacy color. Returns the created update.",
    readOnly: false,
    inputSchema: {
      project_gid: z
        .string()
        .describe(
          "The GID of the project (numeric string, e.g. `'1234567890123'`).",
        ),
      text: z.string().describe("Plain-text content of the status update."),
      status_type: z
        .enum(projectStatusTypes)
        .optional()
        .describe("Project health. Required unless using color."),
      color: z
        .enum(["green", "yellow", "red", "blue", "complete"])
        .optional()
        .describe(
          "Legacy health color. Green means on track, yellow at risk, red off track and blue on hold.",
        ),
      title: z
        .string()
        .optional()
        .describe(
          "Short title shown prominently in the UI alongside the color indicator.",
        ),
      html_text: z
        .string()
        .optional()
        .describe(
          "HTML-formatted content. Follows the same tag restrictions as html_notes on tasks.",
        ),
      opt_fields: z
        .string()
        .optional()
        .describe("Comma-separated fields to include in the response."),
    },
    handler: async (
      client,
      { project_gid, opt_fields, status_type, color, ...data },
    ) => {
      if (Boolean(status_type) === Boolean(color)) {
        throw new Error("Supply exactly one of status_type or color");
      }
      const type =
        status_type ?? statusByColor[color as keyof typeof statusByColor];
      return jsonResponse(
        await client.createProjectStatus(
          project_gid,
          { ...data, status_type: type },
          { opt_fields },
        ),
      );
    },
  },
  {
    name: "asana_delete_project_status",
    description:
      "Permanently delete a project status update. This cannot be undone.",
    readOnly: false,
    inputSchema: {
      project_status_gid: z
        .string()
        .describe(
          "The GID of the project status update to delete (numeric string, e.g. `'1234567890123'`).",
        ),
    },
    handler: async (client, { project_status_gid }) =>
      jsonResponse(await client.deleteProjectStatus(project_status_gid)),
  },
];
