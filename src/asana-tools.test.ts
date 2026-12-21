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
