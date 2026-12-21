import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { type TestContext, test, vi } from "vitest";
import { AsanaClientWrapper } from "./asana-client-wrapper.js";
import { registerPrompts } from "./prompt-handler.js";
import { registerResources } from "./resource-handler.js";
import { registerTools } from "./tool-handler.js";

function textOf(content: object): string {
  assert.ok("text" in content && typeof content.text === "string");
  return content.text;
}

type RequestRecord = {
  url: string;
  method: string;
  query: Record<string, string>;
  data?: Record<string, unknown>;
};

// Exercise MCP validation and the real fetch client against scripted responses.
async function setup(
  t: TestContext,
  respond: (request: RequestRecord) => unknown = () => ({ data: {} }),
) {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const requests: RequestRecord[] = [];
  const wrapper = new AsanaClientWrapper("fake-token", {
    baseUrl: "https://asana.test",
    fetch: async (input, init) => {
      const url = new URL(String(input));
      const request = {
        url: url.pathname,
        method: init?.method ?? "GET",
        query: Object.fromEntries(url.searchParams),
        ...(init?.body ? JSON.parse(String(init.body)) : {}),
      };
      requests.push(request);
      try {
        return Response.json(respond(request));
      } catch (error) {
        if (error instanceof Error && "status" in error) {
          return Response.json(
            { errors: [{ message: error.message }] },
            { status: Number(error.status) },
          );
        }
        throw error;
      }
    },
  });
  const server = new McpServer({ name: "asana-test", version: "1" });
  registerTools(server, wrapper);
  registerPrompts(server, wrapper);
  registerResources(server, wrapper);
  const client = new Client({ name: "test", version: "1" });
  const [left, right] = InMemoryTransport.createLinkedPair();
  await server.connect(left);
  await client.connect(right);
  t.onTestFinished(async () => {
    log.mockRestore();
    await client.close();
    await server.close();
  });
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({
      name: `asana_${name}`,
      arguments: args,
    });
    assert.ok(Array.isArray(result.content));
    return {
      content: result.content as { text: string }[],
      isError: result.isError,
    };
  };
  return { call, requests, client, wrapper };
}

for (const resource of ["attachment", "custom_field"]) {
  test(`delete_${resource} waits for deletion and reports an Asana failure`, async (t) => {
    const { call, requests } = await setup(t, ({ url }) => {
      if (url.endsWith("/2")) throw new Error("Denied");
      return { data: {} };
    });
    const remove = (id: string) =>
      call(`delete_${resource}`, { [`${resource}_gid`]: id });
    assert.match((await remove("1")).content[0].text, /deleted/i);
    assert.deepEqual(requests[0], {
      method: "DELETE",
      url: `/${resource}s/1`,
      query: {},
    });
    const failure = await remove("2");
    assert.equal(failure.isError, true);
    assert.match(failure.content[0].text, /Denied/);
  });
}

test("adding only followers skips PUT and reads back the task on an empty response", async (t) => {
  const { call, requests } = await setup(t, ({ method }) => ({
    data: method === "GET" ? { gid: "9", followers: [{ gid: "8" }] } : {},
  }));
  const result = await call("update_task", { task_id: "9", followers: ["8"] });
  assert.deepEqual(requests, [
    {
      method: "POST",
      url: "/tasks/9/addFollowers",
      query: {},
      data: { followers: ["8"] },
    },
    { method: "GET", url: "/tasks/9", query: {} },
  ]);
  assert.equal(JSON.parse(result.content[0].text).gid, "9");
});

test("a combined task edit reports a partial failure without resending the update", async (t) => {
  const { call, requests } = await setup(t, ({ method }) => {
    if (method === "POST") throw new Error("Denied");
    return { data: { gid: "1", name: "Renamed" } };
  });
  const result = await call("update_task", {
    task_id: "1",
    name: "Renamed",
    followers: ["2"],
  });
  assert.deepEqual(requests[0].data, { name: "Renamed" });
  assert.equal(requests.length, 2);
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /updated.*followers.*Denied/i);
});

test("legacy project colors and opt_fields translate in both directions", async (t) => {
  const status = { gid: "7", status_type: "at_risk", text: "Waiting" };
  const next_page = { offset: "next" };
  const { call, requests } = await setup(t, ({ method, url }) =>
    method === "GET" && url === "/status_updates"
      ? { data: [status], next_page }
      : { data: status },
  );
  const created = await call("create_project_status", {
    project_gid: "1",
    text: "Waiting",
    color: "yellow",
    opt_fields: "color,text",
  });
  assert.deepEqual(requests[0], {
    method: "POST",
    url: "/status_updates",
    query: { opt_fields: "status_type,text" },
    data: { parent: "1", status_type: "at_risk", text: "Waiting" },
  });
  assert.equal(JSON.parse(created.content[0].text).color, "yellow");
  const list = await call("get_project_statuses", {
    project_gid: "1",
    limit: 5,
    opt_fields: "color",
  });
  assert.deepEqual(requests[1].query, {
    parent: "1",
    limit: "5",
    opt_fields: "status_type",
  });
  assert.deepEqual(JSON.parse(list.content[0].text), {
    data: [{ ...status, color: "yellow" }],
    next_page,
  });
  await call("get_project_status", { project_status_gid: "7" });
  await call("delete_project_status", { project_status_gid: "7" });
  assert.deepEqual(
    requests.slice(2).map((r) => [r.method, r.url]),
    [
      ["GET", "/status_updates/7"],
      ["DELETE", "/status_updates/7"],
    ],
  );
});

test("status creation needs an explicit health value and supports the new status types", async (t) => {
  const { call, requests } = await setup(t);
  const args = { project_gid: "2", text: "Finished" };
  assert.equal((await call("create_project_status", args)).isError, true);
  assert.equal(
    (
      await call("create_project_status", {
        ...args,
        color: "red",
        status_type: "complete",
      })
    ).isError,
    true,
  );
  await call("create_project_status", { ...args, status_type: "complete" });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].data?.status_type, "complete");
});

test("goal creation requires a time period and incompatible team filters never reach Asana", async (t) => {
  const { call, requests } = await setup(t);
  const goal = { workspace: "1", name: "Launch" };
  assert.equal((await call("create_goal", goal)).isError, true);
  assert.equal(
    (
      await call("get_goals", {
        workspace: "1",
        team: "2",
        is_workspace_level: true,
      })
    ).isError,
    true,
  );
  await call("create_goal", { ...goal, time_period: "3" });
  assert.deepEqual(
    requests.map((r) => r.data),
    [{ ...goal, time_period: "3" }],
  );
});

test("removing a parent sends an explicit null", async (t) => {
  const { call, requests } = await setup(t);
  await call("set_parent_for_task", { task_id: "1", parent: null });
  assert.deepEqual(requests[0]?.data, { parent: null });
});

test("custom field creation maps legacy type and omits read-only properties", async (t) => {
  const { call, requests } = await setup(t);
  await call("create_custom_field", {
    workspace: "1",
    name: "Area",
    type: "text",
    is_global_to_workspace: true,
  });
  assert.deepEqual(requests[0].data, {
    workspace: "1",
    name: "Area",
    resource_subtype: "text",
  });
});

test("search preserves enum option IDs for old and current custom fields", async (t) => {
  const field = {
    name: "Priority",
    gid: "1",
    display_value: "High",
    enum_value: { gid: "4" },
  };
  const { call } = await setup(t, () => ({
    data: [
      { custom_fields: [{ ...field, resource_subtype: "enum" }] },
      { custom_fields: [{ ...field, type: "enum" }] },
    ],
  }));
  const result = await call("search_tasks", { workspace: "1", text: "search" });
  for (const row of JSON.parse(result.content[0].text).data) {
    assert.equal(row.custom_fields["Priority (1)"], "High (4)");
  }
});

test("teamless project resources use current privacy, dates and custom field types", async (t) => {
  const { client, requests } = await setup(t, ({ url }) => {
    if (url.endsWith("/sections")) return { data: [] };
    if (url.endsWith("/custom_field_settings"))
      return {
        data: [
          {
            custom_field: {
              name: "Stage",
              resource_subtype: "enum",
              enum_options: [{ gid: "5", name: "Ready" }],
            },
          },
        ],
      };
    return {
      data: {
        gid: "1",
        team: null,
        privacy_setting: "public_to_workspace",
        due_on: "2027-02-03",
      },
    };
  });
  const result = await client.readResource({ uri: "asana://project/1" });
  const project = JSON.parse(textOf(result.contents[0]));
  assert.match(requests[0].query.opt_fields, /privacy_setting/);
  assert.equal(project.team, null);
  assert.equal(project.public, true);
  assert.equal(project.due_date, "2027-02-03");
  assert.equal(project.custom_fields[0].enum_options[0].gid, "5");
});

test("legacy public and explicit privacy_setting writes use the current project field", async (t) => {
  const { call, requests } = await setup(t);
  await call("update_project", { project_gid: "1", public: false });
  await call("update_project", {
    project_gid: "1",
    privacy_setting: "public_to_workspace",
  });
  assert.deepEqual(
    requests.map((r) => r.data),
    [
      { privacy_setting: "private" },
      { privacy_setting: "public_to_workspace" },
    ],
  );
});

test("workspace user listing uses the paginated users route", async (t) => {
  const { call, requests } = await setup(t, () => ({ data: [] }));
  await call("get_users_for_workspace", {
    workspace: "5",
    offset: "after",
    limit: 20,
  });
  assert.deepEqual(requests[0], {
    method: "GET",
    url: "/users",
    query: { workspace: "5", offset: "after", limit: "20" },
  });
});

test("project prompts render current due dates and status types without a team", async (t) => {
  const { client, requests } = await setup(t, ({ url }) => {
    if (url === "/projects/1")
      return {
        data: { gid: "1", name: "Launch", team: null, due_on: "2027-02-01" },
      };
    if (url === "/status_updates")
      return { data: [{ status_type: "on_hold", text: "Paused" }] };
    if (url.endsWith("task_counts")) return { data: { num_tasks: 0 } };
    return { data: [] };
  });
  for (const name of [
    "project-summary",
    "status-update",
    "project-onboarding",
  ]) {
    const result = await client.getPrompt({
      name,
      arguments: { project_id: "1" },
    });
    const text = textOf(result.messages[0].content);
    assert.match(text, /2027-02-01/);
    assert.match(text, /On Hold/);
  }
  for (const request of requests.filter((r) => r.url === "/projects/1")) {
    assert.doesNotMatch(request.query.opt_fields, /due_date|current_status\b/);
  }
});

test("custom portfolios survive paginated listing with no owner supplied", async (t) => {
  const page = {
    data: [{ gid: "2", resource_subtype: "custom", custom_type: { gid: "8" } }],
    next_page: { offset: "next" },
  };
  const { call, requests } = await setup(t, () => page);
  const result = await call("get_portfolios", {
    workspace: "1",
    opt_fields: "resource_subtype,custom_type",
  });
  assert.deepEqual(JSON.parse(result.content[0].text), page);
  assert.equal(requests[0].query.owner, undefined);
});

test("regex project search follows each offset before filtering by name", async (t) => {
  const { call, requests } = await setup(t, ({ query }) =>
    query.offset
      ? { data: [{ gid: "2", name: "Launch" }] }
      : {
          data: [{ gid: "1", name: "Design" }],
          next_page: { offset: "second" },
        },
  );
  const result = await call("search_projects", {
    workspace: "1",
    name_pattern: "^launch$",
  });
  assert.deepEqual(JSON.parse(result.content[0].text), [
    { gid: "2", name: "Launch" },
  ]);
  assert.equal(requests[1].query.offset, "second");
});

test("project text and filters use one native search and preserve false", async (t) => {
  const data = [{ gid: "42", name: "Platform" }];
  const { call, requests } = await setup(t, () => ({ data }));
  const result = await call("search_projects", {
    workspace: "1",
    text: "Platform",
    teams_any: "2,3",
    owner_any: "me",
    members_not: "7",
    completed: false,
    due_on_after: "2026-12-01",
    custom_fields: { "55.is_set": false },
    sort_by: "relevance",
    limit: 10,
  });
  assert.deepEqual(requests, [
    {
      method: "GET",
      url: "/workspaces/1/projects/search",
      query: {
        text: "Platform",
        "teams.any": "2,3",
        "owner.any": "me",
        "members.not": "7",
        completed: "false",
        "due_on.after": "2026-12-01",
        "custom_fields.55.is_set": "false",
        sort_by: "relevance",
        limit: "10",
      },
    },
  ]);
  assert.deepEqual(JSON.parse(result.content[0].text), data);
});

test("the advanced project tool keeps its page envelope and accepts date and member filters", async (t) => {
  const page = { data: [{ gid: "13" }], next_page: null };
  const { call, requests } = await setup(t, () => page);
  const result = await call("search_projects_advanced", {
    workspace: "1",
    members_not: "4",
    created_at_after: "2026-12-03T10:00:00Z",
  });
  assert.deepEqual(JSON.parse(result.content[0].text), page);
  assert.deepEqual(requests[0].query, {
    "members.not": "4",
    "created_at.after": "2026-12-03T10:00:00Z",
  });
});

test("a 402 on plain text falls back to literal paginated matching with sparse fields", async (t) => {
  const { call, requests } = await setup(t, ({ url, query }) => {
    if (url.endsWith("/search"))
      throw Object.assign(new Error("Plan"), { status: 402 });
    if (!query.offset)
      return {
        data: [{ gid: "1", name: "A1" }],
        next_page: { offset: "next" },
      };
    return {
      data: [
        { gid: "2", name: "A.1" },
        { gid: "3", name: "A.2" },
      ],
    };
  });
  const result = await call("search_projects", {
    workspace: "1",
    text: "a.",
    opt_fields: "color",
    limit: 1,
  });
  assert.deepEqual(
    JSON.parse(result.content[0].text).map((p: { gid: string }) => p.gid),
    ["2"],
  );
  assert.equal(requests[2].url, "/workspaces/1/projects");
  assert.ok(requests[2].query.opt_fields.split(",").includes("name"));
});

test("project search never silently drops filters or falls back on a permissions error", async (t) => {
  const { call, requests } = await setup(t, ({ query }) => {
    throw Object.assign(new Error("No access"), {
      status: query.completed === "false" ? 402 : 403,
    });
  });
  for (const args of [
    { limit: 1 },
    { text: "Q4", name_pattern: ".*" },
    { text: "Q4", completed: false },
    { text: "Q4" },
  ]) {
    const response = await call("search_projects", { workspace: "1", ...args });
    assert.equal(response.isError, true);
  }
  assert.deepEqual(
    requests.map((r) => r.url),
    ["/workspaces/1/projects/search", "/workspaces/1/projects/search"],
  );
});

test("story filtering preserves paging and newest-first order", async (t) => {
  const opts = {
    resource_subtype: "comment_added",
    created_after: "2026-10-01T09:30:00Z",
    sort_ascending: false,
    limit: 5,
    offset: "cursor",
    opt_fields: "comment_gid,anchor_gid,text",
  };
  const { call, requests } = await setup(t, () => ({ data: [] }));
  await call("get_task_stories", { task_id: "3", ...opts });
  assert.deepEqual(requests[0], {
    method: "GET",
    url: "/tasks/3/stories",
    query: { ...opts, sort_ascending: "false", limit: "5" },
  });
});

test("threaded comments put the parent envelope GID in the write body for plain and rich text", async (t) => {
  const { call, requests } = await setup(t);
  for (const content of [
    { text: "Thanks" },
    { html_text: "<body><strong>Thanks</strong></body>" },
  ]) {
    await call("create_task_story", {
      task_id: "3",
      parent_comment: "7",
      opt_fields: "comment_gid",
      ...content,
    });
    assert.deepEqual(requests.at(-1), {
      method: "POST",
      url: "/tasks/3/stories",
      query: { opt_fields: "comment_gid" },
      data: { parent_comment: "7", ...content },
    });
  }
  await call("create_task_story", { task_id: "3", text: "Top level" });
  assert.deepEqual(requests.at(-1)?.data, { text: "Top level" });
});

test("time entry ranges are inclusive and reject reversed dates", async (t) => {
  const { call, requests } = await setup(t, () => ({ data: [] }));
  const range = {
    entered_on_start_date: "2026-10-01",
    entered_on_end_date: "2026-10-12",
  };
  await call("get_time_tracking_entries", { task_gid: "1", ...range });
  assert.deepEqual(requests[0].query, range);
  const invalid = await call("get_time_tracking_entries", {
    task_gid: "1",
    ...range,
    entered_on_start_date: "2026-11-01",
  });
  assert.equal(invalid.isError, true);
  assert.equal(requests.length, 1);
});

test("time entries support attribution and replacing or clearing one category", async (t) => {
  const { call, requests } = await setup(t);
  const data = {
    duration_minutes: 45,
    assignee: "2",
    categories: ["7"],
    description: "Work",
    billable_status: "billable",
    attributable_to: "9",
  };
  await call("create_time_tracking_entry", { task_gid: "1", ...data });
  await call("update_time_tracking_entry", {
    time_tracking_entry_gid: "3",
    assignee: "4",
    categories: [],
  });
  assert.deepEqual(
    requests.map((r) => r.data),
    [data, { assignee: "4", categories: [] }],
  );
  for (const change of [
    { categories: ["7", "8"] },
    { duration_minutes: -1 },
    { duration_minutes: 1.5 },
  ]) {
    const result = await call("create_time_tracking_entry", {
      task_gid: "1",
      duration_minutes: 3,
      ...change,
    });
    assert.equal(result.isError, true);
  }
  assert.equal(requests.length, 2);
});

test("category listing forwards workspace, archived flag and cursor", async (t) => {
  const { call, requests } = await setup(t, () => ({
    data: [{ gid: "7", name: "Support" }],
  }));
  const opts = {
    workspace: "1",
    is_archived: false,
    offset: "token",
    opt_fields: "name",
  };
  await call("get_time_tracking_categories", opts);
  assert.deepEqual(requests[0], {
    method: "GET",
    url: "/time_tracking_categories",
    query: { ...opts, is_archived: "false" },
  });
});

test("custom types can be discovered for one workspace or one project", async (t) => {
  const { call, requests } = await setup(t, () => ({ data: [] }));
  await call("get_custom_types", {
    project: "1",
    opt_fields: "name,status_options.name",
  });
  await call("get_custom_types", { workspace: "7", opt_fields: "name" });
  const invalid = await call("get_custom_types", {
    workspace: "7",
    project: "1",
  });
  assert.equal(invalid.isError, true);
  assert.deepEqual(
    requests.map((r) => r.query),
    [
      { project: "1", opt_fields: "name,status_options.name" },
      { workspace: "7", opt_fields: "name" },
    ],
  );
});

test("portfolio filters distinguish a custom type, no type and all types", async (t) => {
  const { call, requests } = await setup(t, () => ({ data: [] }));
  for (const custom_type of ["8", "", undefined]) {
    await call("get_portfolios", { workspace: "7", custom_type });
    assert.equal(requests.at(-1)?.query.custom_type, custom_type);
  }
});

test("task prompts request recent comments and keep replies in context", async (t) => {
  const { client, requests } = await setup(t, ({ url }) => {
    if (url.endsWith("/stories"))
      return {
        data: [
          {
            text: "Shipping",
            created_at: "2026-10-02T08:00:00Z",
            comment_gid: "24",
            anchor_gid: "22",
          },
          {
            text: "Approved",
            created_at: "2026-10-01T08:00:00Z",
            comment_gid: "22",
            anchor_gid: "1",
          },
        ],
      };
    if (url.endsWith("/subtasks")) return { data: [] };
    return {
      data: {
        gid: "1",
        name: "Launch",
        custom_type_status_option: { name: "Ready for QA" },
      },
    };
  });
  for (const name of ["task-summary", "analyze-task"]) {
    const result = await client.getPrompt({
      name,
      arguments: { task_id: "1" },
    });
    const text = textOf(result.messages[0].content);
    assert.match(text, /Approved[\s\S]*[Rr]eply[\s\S]*Shipping/);
    assert.match(text, /Ready for QA/);
  }
  const stories = requests.filter((r) => r.url.endsWith("/stories"));
  assert.deepEqual(
    stories.map((r) => r.query.limit),
    ["100", "5"],
  );
  for (const { query } of stories) {
    assert.equal(query.resource_subtype, "comment_added");
    assert.equal(query.sort_ascending, "false");
    assert.match(query.opt_fields, /anchor_gid/);
  }
});

test("custom status search uses Asana's dynamic filter without altering other task filters", async (t) => {
  const { call, requests } = await setup(t, () => ({ data: [] }));
  await call("search_tasks", {
    workspace: "1",
    custom_type: "123",
    custom_type_status_option: "456",
    custom_fields: { "9.value": "abc" },
    assignee_any: "me",
    completed: false,
    sort_by: "relevance",
    limit: 4,
  });
  assert.deepEqual(requests[0].query, {
    resource_subtype: "custom",
    "custom_types.123.custom_type_status_option.gid": "456",
    "custom_fields.9.value": "abc",
    "assignee.any": "me",
    completed: "false",
    sort_by: "relevance",
    limit: "4",
  });
  for (const args of [
    { custom_type: "5" },
    { custom_type_status_option: "4" },
    {
      custom_type: "1",
      custom_type_status_option: "2",
      resource_subtype: "milestone",
    },
    { limit: 101 },
  ]) {
    assert.equal(
      (await call("search_tasks", { workspace: "1", ...args })).isError,
      true,
    );
  }
  assert.equal(requests.length, 1);
});

test("custom task writes set a type and allow changing only its status", async (t) => {
  const { call, requests } = await setup(t);
  await call("create_task", {
    project_id: "7",
    name: "Fix",
    custom_type: "2",
    custom_type_status_option: "5",
  });
  await call("update_task", { task_id: "1", custom_type_status_option: "6" });
  assert.equal(requests[0].data?.resource_subtype, "custom");
  assert.equal(requests[0].data?.custom_type, "2");
  assert.equal(requests[0].data?.custom_type_status_option, "5");
  assert.deepEqual(requests[1].data, { custom_type_status_option: "6" });
});

test("subtasks use custom types and incompatible task writes fail before the request", async (t) => {
  const { call, requests } = await setup(t);
  await call("create_subtask", {
    parent_task_id: "3",
    name: "Review",
    custom_type: "7",
  });
  assert.deepEqual(requests[0].data, {
    name: "Review",
    custom_type: "7",
    resource_subtype: "custom",
  });
  for (const args of [
    { custom_type: "2", resource_subtype: "milestone" },
    { custom_type_status_option: "4" },
  ]) {
    const result = await call("create_task", {
      project_id: "7",
      name: "Fix",
      ...args,
    });
    assert.equal(result.isError, true);
  }
  assert.equal(requests.length, 1);
});

test("the task resource exposes thread IDs, custom status and date mismatches without writing", async (t) => {
  const story = {
    type: "comment",
    gid: "4",
    comment_gid: "7",
    anchor_gid: "3",
  };
  const task = {
    gid: "3",
    has_subtasks_date_mismatch: true,
    resource_subtype: "custom",
    custom_type: { gid: "5" },
    custom_type_status_option: { gid: "2" },
  };
  const { client, requests } = await setup(t, ({ url }) => ({
    data: url.endsWith("/stories")
      ? [story]
      : url.endsWith("/subtasks")
        ? []
        : task,
  }));
  const result = JSON.parse(
    textOf((await client.readResource({ uri: "asana://task/3" })).contents[0]),
  );
  assert.equal(result.has_subtasks_date_mismatch, true);
  assert.equal(result.custom_type_status_option.gid, "2");
  assert.equal(result.comments[0].comment_gid, "7");
  assert.equal(result.comments[0].anchor_gid, "3");
  assert.deepEqual(
    requests.map((r) => r.method),
    ["GET", "GET", "GET"],
  );
  assert.match(requests[0].query.opt_fields, /has_subtasks_date_mismatch/);
  assert.match(requests[2].query.opt_fields, /comment_gid/);
  assert.equal(requests[2].query.resource_subtype, "comment_added");
  assert.equal(requests[2].query.sort_ascending, "false");
});

test("task and project rollups start jobs and job polling requests progress", async (t) => {
  const job = {
    gid: "9",
    status: "in_progress",
    dates_rollup_progress: { updated_tasks: 2, total_tasks: 4 },
  };
  const { call, requests } = await setup(t, () => ({ data: job }));
  for (const scope of ["task", "project"]) {
    const result = await call(`rollup_${scope}`, { [`${scope}_gid`]: "3" });
    assert.equal(JSON.parse(result.content[0].text).gid, "9");
    assert.equal(requests.at(-1)?.method, "POST");
    assert.equal(requests.at(-1)?.url, `/${scope}s/3/rollup`);
  }
  const result = await call("get_job", { job_gid: "9" });
  assert.equal(requests.length, 3);
  assert.equal(requests[2].url, "/jobs/9");
  assert.match(requests[2].query.opt_fields, /dates_rollup_progress/);
  assert.deepEqual(JSON.parse(result.content[0].text), job);
});
