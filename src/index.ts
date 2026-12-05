#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { AsanaClientWrapper } from "./asana-client-wrapper.js";
import { defaultWorkspaceGid, isDryRunMode, isReadOnlyMode } from "./config.js";
import { logError } from "./lib/logging.js";
import { registerPrompts } from "./prompt-handler.js";
import { registerResources } from "./resource-handler.js";
import { registerTools } from "./tool-handler.js";
import { VERSION } from "./version.js";

/**
 * Sent to the client in the `initialize` response. Clients inject it into the
 * model's context, so it steers tool choice before the first call: fewer
 * wasted round-trips and no guessing at GIDs.
 */
function serverInstructions(): string {
  const lines = [
    "Asana MCP server: full read/write access to the user's Asana.",
    "Efficiency rules:",
    "- Accept names and URLs. History/analytics tools resolve task, project and user names themselves; for other tools use asana_typeahead to turn a name into a GID in one call.",
    "- Always pass opt_fields with only the fields you need; responses are much smaller and faster.",
    "- Read many known tasks with asana_get_multiple_tasks_by_gid (up to 25) instead of repeated asana_get_task.",
    "- For a person's own task list use asana_get_my_tasks; for IDs like ENG-123 use asana_get_task_by_custom_id.",
    "- Post and read status on projects, portfolios and goals with the asana_*_status_update tools; the project_status tools are deprecated.",
    "- asana_search_tasks returns at most 100 results without pagination. For complete counts over a date range use the analytics tools (asana_get_user_activity, asana_get_velocity, asana_get_project_flow_metrics), which report their own coverage.",
    "- Before any bulk or destructive write, show the user the exact changes and wait for confirmation.",
    defaultWorkspaceGid
      ? `- Default workspace is ${defaultWorkspaceGid}; workspace arguments may be omitted.`
      : "- No default workspace is configured; call asana_list_workspaces once and reuse the GID.",
  ];
  if (isReadOnlyMode) {
    lines.push("- READ-ONLY mode: write tools are not available.");
  }
  if (isDryRunMode) {
    lines.push(
      "- DRY-RUN mode: write tools return what they would do without changing Asana. Say so when reporting results.",
    );
  }
  return lines.join("\n");
}

async function main() {
  const asanaToken = process.env.ASANA_ACCESS_TOKEN?.trim();

  if (!asanaToken) {
    console.error("Please set ASANA_ACCESS_TOKEN environment variable");
    process.exit(1);
  }

  const server = new McpServer(
    { name: "Asana MCP Server", version: VERSION },
    {
      // `completions` must be advertised or clients will never request the
      // autocomplete suggestions wired up in prompt-handler.ts.
      capabilities: { completions: {}, logging: {} },
      instructions: serverInstructions(),
    },
  );

  const client = new AsanaClientWrapper(asanaToken);

  // Registration is purely local; nothing touches the network before the
  // client's first request, so `initialize` is answered immediately.
  registerTools(server, client);
  registerPrompts(server, client);
  registerResources(server, client);

  await server.connect(new StdioServerTransport());
  console.error(`Asana MCP Server ${VERSION} running on stdio`);
}

main().catch((error) => {
  logError("Fatal error in main()", error);
  process.exit(1);
});
