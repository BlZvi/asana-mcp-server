import { afterEach, describe, expect, it, vi } from "vitest";
import { AsanaApiError, AsanaClientWrapper } from "./asana-client-wrapper.js";
import { errorSummary, formatError } from "./lib/logging.js";
import { RateLimiter } from "./lib/rate-limiter.js";

const TOKEN = "1/1234567890:CLIENTTESTSECRET";

type Call = { method: string; url: URL; headers: Headers; body: unknown };
type Scripted = {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
};
type FakeFetch = { impl: typeof fetch; calls: Call[] };

/** Scripted fetch: each response is consumed in order; every call is recorded. */
function fakeFetch(responses: Scripted[]): FakeFetch {
  const calls: Call[] = [];
  const impl = (async (input: URL | string, init: RequestInit = {}) => {
    calls.push({
      method: init.method ?? "GET",
      url: new URL(String(input)),
      headers: new Headers(init.headers),
      body: init.body,
    });
    const next = responses.shift() ?? { body: { data: {} } };
    return new Response(
      next.body === undefined ? "" : JSON.stringify(next.body),
      { status: next.status ?? 200, headers: next.headers },
    );
  }) as typeof fetch;
  return { impl, calls };
}

function client(f: FakeFetch) {
  return new AsanaClientWrapper(TOKEN, {
    baseUrl: "https://asana.test/api/1.0",
    fetch: f.impl,
    limiter: new RateLimiter({ maxRetries: 2 }),
  });
}

describe("AsanaClientWrapper transport", () => {
  it("maps underscore search filters to Asana's dotted names and flattens custom fields", async () => {
    const f = fakeFetch([
      {
        body: {
          data: [
            {
              gid: "1",
              name: "t",
              custom_fields: [
                {
                  gid: "9",
                  name: "Priority",
                  type: "enum",
                  display_value: "High",
                  enum_value: { gid: "77" },
                },
              ],
            },
          ],
        },
      },
    ]);
    const result = await client(f).searchTasks("ws1", {
      assignee_any: "me",
      completed_on_after: "2026-01-01",
      custom_fields: { "9.is_set": true },
      text: "bug",
    });

    const q = f.calls[0].url.searchParams;
    expect(f.calls[0].url.pathname).toBe(
      "/api/1.0/workspaces/ws1/tasks/search",
    );
    expect(q.get("assignee.any")).toBe("me");
    expect(q.get("completed_on.after")).toBe("2026-01-01");
    expect(q.get("custom_fields.9.is_set")).toBe("true");
    expect(q.get("text")).toBe("bug");
    expect(result.data[0].custom_fields).toEqual({
      "Priority (9)": "High (77)",
    });
  });

  it("wraps write bodies in the data envelope", async () => {
    const f = fakeFetch([{ body: { data: { gid: "5" } } }]);
    await client(f).updateTask("5", { name: "renamed" });
    expect(f.calls[0].method).toBe("PUT");
    expect(JSON.parse(String(f.calls[0].body))).toEqual({
      data: { name: "renamed" },
    });
  });

  it("sends URL attachments as multipart form data", async () => {
    const f = fakeFetch([{ body: { data: { gid: "a1" } } }]);
    await client(f).createAttachmentForObject("t1", {
      resource_subtype: "external",
      url: "https://example.com",
      name: "Spec",
    });
    const form = f.calls[0].body as FormData;
    expect(form).toBeInstanceOf(FormData);
    expect(form.get("parent")).toBe("t1");
    expect(form.get("url")).toBe("https://example.com");
  });

  it("follows pagination for full story history", async () => {
    const f = fakeFetch([
      { body: { data: [{ gid: "s1" }], next_page: { offset: "o2" } } },
      { body: { data: [{ gid: "s2" }], next_page: null } },
    ]);
    const r = await client(f).getAllStoriesForTask("t1");
    expect(r.data.map((s) => s.gid)).toEqual(["s1", "s2"]);
    expect(r.truncated).toBe(false);
    expect(f.calls[1].url.searchParams.get("offset")).toBe("o2");
  });

  it("drops cached reads after any successful write", async () => {
    const f = fakeFetch([
      { body: { data: { gid: "p", name: "old" } } },
      { body: { data: { gid: "p", name: "new" } } },
      { body: { data: { gid: "p", name: "new" } } },
    ]);
    const c = client(f);
    expect((await c.getProject("p")).name).toBe("old");
    expect((await c.getProject("p")).name).toBe("old"); // served from cache
    await c.updateProject("p", { name: "new" });
    expect((await c.getProject("p")).name).toBe("new");
    expect(f.calls).toHaveLength(3);
  });
});

describe("AsanaClientWrapper payload shapes", () => {
  it("sends project followers as a comma string but task followers as an array", async () => {
    const f = fakeFetch([{ body: { data: {} } }, { body: { data: {} } }]);
    const c = client(f);
    await c.changeFollowers("projects", "p1", "add", ["me", "a@b.co"]);
    await c.changeFollowers("tasks", "t1", "remove", ["me", "a@b.co"]);
    expect(f.calls[0].url.pathname).toMatch(/\/projects\/p1\/addFollowers$/);
    expect(JSON.parse(String(f.calls[0].body))).toEqual({
      data: { followers: "me,a@b.co" },
    });
    expect(f.calls[1].url.pathname).toMatch(/\/tasks\/t1\/removeFollowers$/);
    expect(JSON.parse(String(f.calls[1].body))).toEqual({
      data: { followers: ["me", "a@b.co"] },
    });
  });

  it("encodes custom task IDs in the path", async () => {
    const f = fakeFetch([{ body: { data: { gid: "1", name: "x" } } }]);
    await client(f).getTaskByCustomId("ws", "ENG 12/3");
    expect(f.calls[0].url.pathname).toBe(
      "/api/1.0/workspaces/ws/tasks/custom_id/ENG%2012%2F3",
    );
  });
});

describe("AsanaClientWrapper errors", () => {
  it("surfaces Asana's message and status without leaking the token", async () => {
    const f = fakeFetch([
      {
        status: 400,
        body: { errors: [{ message: "project: Not a valid GID" }] },
      },
    ]);
    const err = await client(f)
      .getProject("bad")
      .catch((e) => e);
    expect(err).toBeInstanceOf(AsanaApiError);
    expect(errorSummary(err)).toMatchObject({
      status: 400,
      message: "project: Not a valid GID",
    });
    expect(JSON.stringify(err)).not.toContain("CLIENTTESTSECRET");
    expect(formatError(err)).not.toContain("CLIENTTESTSECRET");
  });

  it("retries a 429 after Retry-After, then succeeds", async () => {
    const f = fakeFetch([
      { status: 429, headers: { "retry-after": "0" }, body: { errors: [] } },
      { body: { data: { gid: "t", name: "ok" } } },
    ]);
    expect((await client(f).getTask("t")).name).toBe("ok");
    expect(f.calls).toHaveLength(2);
  });

  it("does not retry a 401", async () => {
    const f = fakeFetch([
      { status: 401, body: { errors: [{ message: "Not Authorized" }] } },
    ]);
    await expect(client(f).getTask("t")).rejects.toThrow("Not Authorized");
    expect(f.calls).toHaveLength(1);
  });
});

describe("RateLimiter throttle pause", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("holds every caller after a 429, not just the throttled one", async () => {
    vi.useFakeTimers();
    const limiter = new RateLimiter({ maxConcurrent: 4, maxRetries: 1 });
    let attempts = 0;
    const throttled = limiter.run(async () => {
      attempts++;
      if (attempts === 1) {
        const e = Object.assign(new Error("Too Many Requests"), {
          status: 429,
          response: { headers: { "retry-after": "1" } },
        });
        throw e;
      }
      return "retried";
    });
    await vi.advanceTimersByTimeAsync(0); // the 429 lands

    let bystanderRan = false;
    const bystander = limiter.run(async () => {
      bystanderRan = true;
      return "ok";
    });

    await vi.advanceTimersByTimeAsync(900);
    expect(bystanderRan).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(bystanderRan).toBe(true);
    await expect(Promise.all([throttled, bystander])).resolves.toEqual([
      "retried",
      "ok",
    ]);
  });
});
