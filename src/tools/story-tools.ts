import { z } from "zod";
import { validateAsanaXml } from "../asana-validate-xml.js";
import {
  jsonResponse,
  xmlPreValidationErrorResponse,
  xmlValidButErrorResponse,
} from "./helpers.js";
import type { ToolEntry } from "./types.js";

export const storyTools: ToolEntry[] = [
  {
    readOnly: true,
    name: "asana_get_task_stories",
    description:
      "List task comments and system activity, oldest first by default. Filter by comment_added for comments. Request comment_gid and anchor_gid to identify threads and reply to top-level comments.",
    inputSchema: {
      task_id: z
        .string()
        .describe(
          "The GID of the task to fetch stories for (numeric string, e.g. `'19234567890123'`).",
        ),
      resource_subtype: z
        .literal("comment_added")
        .optional()
        .describe("Return only comments."),
      created_after: z.iso
        .datetime({ offset: true })
        .optional()
        .describe("Only include stories after this ISO timestamp."),
      sort_ascending: z
        .boolean()
        .optional()
        .describe("False returns the newest stories first."),
      limit: z
        .number()
        .int()
        .min(1)
        .max(100)
        .optional()
        .describe("Results per page (1-100)."),
      offset: z.string().optional().describe("Cursor from next_page.offset."),
      opt_fields: z
        .string()
        .optional()
        .describe(
          "Suggested fields include text,comment_gid,anchor_gid,created_at,created_by.name. A top-level comment has the task GID as its anchor_gid.",
        ),
    },
    handler: async (client, { task_id, ...opts }) =>
      jsonResponse(await client.getStoriesForTask(task_id, opts)),
  },
  {
    readOnly: false,
    name: "asana_create_task_story",
    description:
      "Add a comment to a task. Provide either `text` (plain text) or `html_text` (formatted). If both are given, `html_text` is used and `text` is ignored. Returns the created story object including gid, text, created_at, created_by.",
    inputSchema: {
      task_id: z
        .string()
        .describe(
          "The GID of the task to comment on (numeric string, e.g. `'19234567890123'`).",
        ),
      parent_comment: z
        .string()
        .min(1)
        .optional()
        .describe(
          "For a reply, pass the top-level story's comment_gid from asana_get_task_stories. Its story gid is a different ID. Omit for a new thread.",
        ),
      text: z
        .string()
        .optional()
        .describe(
          "Plain-text content of the comment. Use this for simple comments without formatting.",
        ),
      html_text: z
        .string()
        .optional()
        .describe(
          'HTML-formatted comment. Root element must be `<body>`. Allowed tags: `<h1>`, `<h2>`, `<ol>`, `<ul>`, `<li>`, `<strong>`, `<em>`, `<u>`, `<s>`, `<code>`, `<pre>`, `<blockquote>`, `<a data-asana-type="" data-asana-gid="">`, `<hr>`, `<img>`, `<table>`, `<tr>`, `<td>`. No other tags. Use `\\n` for line breaks, not after `<body>`.',
        ),
      opt_fields: z
        .string()
        .optional()
        .describe(
          "Comma-separated extra fields to include. Useful values: `gid,text,html_text,type,created_at,created_by.name`.",
        ),
    },
    handler: async (client, args) => {
      const { task_id, text, html_text, parent_comment, ...opts } = args;

      let warning: string | null = null;
      let effectiveText = text;
      const effectiveHtmlText = html_text;

      // If both are provided, prefer html_text and warn
      if (text && html_text) {
        warning =
          "Warning: Both 'text' and 'html_text' were provided. The Asana API does not support both simultaneously. Using 'html_text' and ignoring 'text'. Use 'html_text' for formatted content with @mentions, links, and styling. Use 'text' for plain text comments.";
        effectiveText = null;
      }

      // Pre-validate HTML if provided
      if (effectiveHtmlText) {
        const xmlValidationErrors = validateAsanaXml(effectiveHtmlText);
        if (xmlValidationErrors.length > 0) {
          return xmlPreValidationErrorResponse(xmlValidationErrors);
        }
      }

      try {
        const response = await client.createTaskStory(
          task_id,
          effectiveText,
          opts,
          effectiveHtmlText,
          parent_comment,
        );
        const result = warning ? { warning, result: response } : response;
        return jsonResponse(result);
      } catch (error: any) {
        if (
          html_text &&
          error instanceof Error &&
          [400, 500].includes((error as any).status)
        ) {
          return xmlValidButErrorResponse(error);
        }
        throw error;
      }
    },
  },
  {
    readOnly: false,
    name: "asana_update_story",
    description:
      "Edit a comment's text, pin or unpin it, or add/remove your emoji reaction. Only comments you wrote can have their text edited; system stories cannot be edited.",
    inputSchema: {
      story_gid: z.string().describe("GID of the comment (story)."),
      text: z.string().optional().describe("New plain-text content."),
      html_text: z
        .string()
        .optional()
        .describe(
          "New rich-text content wrapped in `<body>`; used instead of text when given.",
        ),
      is_pinned: z
        .boolean()
        .optional()
        .describe("Pin (true) or unpin (false) the comment."),
      emoji: z
        .string()
        .optional()
        .describe("Emoji to react with, e.g. `🎉`. Requires `reacted`."),
      reacted: z
        .boolean()
        .optional()
        .describe("true adds your reaction, false removes it."),
      opt_fields: z
        .string()
        .optional()
        .describe(
          "Comma-separated extra fields. Useful values: `text,is_pinned,is_edited,reaction_summary`.",
        ),
    },
    handler: async (
      client,
      { story_gid, html_text, text, opt_fields, ...rest },
    ) => {
      if (html_text) {
        const errors = validateAsanaXml(html_text);
        if (errors.length > 0) return xmlPreValidationErrorResponse(errors);
      }
      return jsonResponse(
        await client.updateStory(
          story_gid,
          { ...rest, ...(html_text ? { html_text } : text ? { text } : {}) },
          { opt_fields },
        ),
      );
    },
  },
  {
    readOnly: false,
    name: "asana_delete_story",
    description:
      "Permanently delete a comment you wrote. This cannot be undone.",
    inputSchema: {
      story_gid: z.string().describe("GID of the comment (story) to delete."),
    },
    handler: async (client, { story_gid }) =>
      jsonResponse(await client.deleteStory(story_gid)),
  },
];
