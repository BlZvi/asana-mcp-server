import { cacheDisabled, maxConcurrency } from "./config.js";
import { cacheKey, TTL, TTLCache } from "./lib/cache.js";
import { formatError, logError } from "./lib/logging.js";
import { RateLimiter } from "./lib/rate-limiter.js";
import {
  searchTasksWindowed as runWindowedSearch,
  type WindowedOpts,
  type WindowedResult,
  type WindowField,
} from "./lib/windowed-search.js";
import { statusOptions, withLegacyColor } from "./project-status.js";
import { searchParams } from "./search.js";

/** Asana resources are open-ended JSON; consumers pick the fields they asked for. */
// Deliberate boundary type: tools forward Asana payloads verbatim and read
// fields selected via opt_fields, so a full schema would duplicate the API spec.
/** A custom field value as embedded in a task. */
export interface CustomFieldValue extends AsanaRef {
  resource_subtype?: string;
  type?: string;
  display_value?: string | null;
  enum_value?: AsanaRef | null;
}

/** Compact reference to another Asana resource. */
export interface AsanaRef {
  gid: string;
  name?: string;
  resource_type?: string;
}

interface AsanaFields {
  gid: string;
  name: string;
  resource_type?: string;
  resource_subtype?: string;
  // Narrow, non-null types for the fields prompts annotate; Asana omits
  // fields not requested via opt_fields rather than nulling them.
  type: string;
  text?: string;
  notes?: string | null;
  completed?: boolean;
  created_at: string;
  due_on?: string | null;
  display_value?: string | null;
  completed_at?: string | null;
  assignee?: AsanaRef | null;
  projects?: AsanaRef[];
  tags?: AsanaRef[];
  [field: string]: any;
}

/** An Asana resource as returned by the API. */
export interface AsanaObject extends AsanaFields {
  custom_fields?: CustomFieldValue[];
}

/** A search hit whose custom fields are flattened to `"Name (gid)": value`. */
export interface SearchTask extends AsanaFields {
  custom_fields?: Record<string, string | null>;
}
/** Request body sent inside Asana's `data` envelope. */
type Payload = Record<string, any>;
/** Standard opts accepted by most Asana list/get endpoints. */
type WrapperOpts = { opt_fields?: string; limit?: number; offset?: string };
type Query = Record<string, unknown>;

/** Pagination cursor returned by Asana list endpoints. */
export type NextPage = { offset: string; path: string; uri: string } | null;
/** Wrapper return type for all list methods: data array plus pagination cursor. */
export type Paginated<T = AsanaObject> = { data: T[]; next_page: NextPage };

const DEFAULT_BASE_URL = "https://app.asana.com/api/1.0";
/** Per-request ceiling; a hung socket must not hold a limiter slot forever. */
const REQUEST_TIMEOUT_MS = 60_000;
/** Page size used when this wrapper drives pagination itself. */
const PAGE_LIMIT = 100;
/** Default ceiling on pages fetched by {@link AsanaClientWrapper.getAllStoriesForTask}. */
const DEFAULT_MAX_STORY_PAGES = 10;
const USER_AGENT =
  "asana-mcp-server (+https://github.com/BLZvi/asana-mcp-server)";

function taskTypeOverrides(data: Payload, creating: boolean) {
  const { custom_type, custom_type_status_option, resource_subtype } = data;
  if (
    (custom_type || custom_type_status_option) &&
    resource_subtype &&
    resource_subtype !== "custom"
  ) {
    throw new Error(
      "Custom type and status fields require resource_subtype=custom",
    );
  }
  if (
    creating &&
    !custom_type &&
    (custom_type_status_option || resource_subtype === "custom")
  ) {
    throw new Error("Supply custom_type when creating a custom task");
  }
  return custom_type ? { resource_subtype: "custom" } : {};
}

/**
 * A failed Asana call.
 *
 * Shaped so `extractStatus`, `extractRetryAfterMs` and `errorSummary` read it
 * without special cases. Unlike the official SDK's errors it carries no request
 * object, so the bearer token can never ride along into a log line.
 */
export class AsanaApiError extends Error {
  readonly status: number;
  readonly response: { status: number; headers: Headers; body: unknown };

  constructor(status: number, headers: Headers, body: unknown) {
    const errors = (body as { errors?: { message?: unknown }[] } | null)
      ?.errors;
    const first = Array.isArray(errors) ? errors[0]?.message : undefined;
    super(typeof first === "string" ? first : `Asana API responded ${status}`);
    this.name = "AsanaApiError";
    this.status = status;
    this.response = { status, headers, body };
  }
}

export interface AsanaClientOptions {
  /** Override the API root (tests, proxies). */
  baseUrl?: string;
  /** Inject a fetch implementation (tests). */
  fetch?: typeof fetch;
  /** Override the limiter (tests). */
  limiter?: RateLimiter;
}

/** Append defined, non-empty params to a URL's query string. */
function appendQuery(url: URL, query: Query | undefined): void {
  if (!query) return;
  for (const [key, value] of Object.entries(query)) {
    // An empty custom_type specifically selects portfolios without a type.
    if (
      value === undefined ||
      value === null ||
      (value === "" && key !== "custom_type")
    )
      continue;
    url.searchParams.set(
      key,
      Array.isArray(value) ? value.join(",") : String(value),
    );
  }
}

/** Collapse each custom field to `"Name (gid)": display value` for compact search output. */
function flattenCustomFields(task: AsanaObject): SearchTask {
  const { custom_fields, ...rest } = task;
  if (!Array.isArray(custom_fields)) return rest;
  const flat: Record<string, string | null> = {};
  for (const field of custom_fields) {
    let value = field.display_value ?? null;
    if ((field.resource_subtype ?? field.type) === "enum" && field.enum_value) {
      value = `${field.display_value} (${field.enum_value.gid})`;
    }
    flat[`${field.name} (${field.gid})`] = value;
  }
  return { ...rest, custom_fields: flat };
}

/**
 * Thin, dependency-free Asana REST client.
 *
 * Every network call goes through {@link request}, which applies the shared
 * concurrency limit and retry policy. Successful writes bump the cache
 * generation so no read served afterwards can predate the write.
 */
export class AsanaClientWrapper {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly headers: Record<string, string>;
  private readonly limiter: RateLimiter;
  /** Short-lived response cache for slow-moving reads. */
  private readonly cache = new TTLCache();

  constructor(token: string, opts: AsanaClientOptions = {}) {
    this.baseUrl = (opts.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.fetchImpl = opts.fetch ?? fetch;
    this.limiter =
      opts.limiter ?? new RateLimiter({ maxConcurrent: maxConcurrency });
    this.headers = {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      "User-Agent": USER_AGENT,
    };
  }

  // ---------------------------------------------------------------------------
  // Transport
  // ---------------------------------------------------------------------------

  /**
   * One Asana call: limiter slot, retry on 429/5xx, JSON envelope unwrapped.
   * Returns the full envelope (`{ data, next_page? }`).
   *
   * Never call `request` from inside another `request`'s callback: a held
   * limiter slot waiting on a nested one deadlocks under load.
   */
  private async request(
    method: "GET" | "POST" | "PUT" | "DELETE",
    path: string,
    opts: { query?: Query; data?: unknown; form?: FormData } = {},
  ): Promise<AsanaObject> {
    const url = new URL(this.baseUrl + path);
    appendQuery(url, opts.query);

    const headers: Record<string, string> = { ...this.headers };
    let body: string | FormData | undefined;
    if (opts.form) {
      body = opts.form;
    } else if (opts.data !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify({ data: opts.data });
    }

    const envelope = await this.limiter.run(async () => {
      const response = await this.fetchImpl(url, {
        method,
        headers,
        body,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      const text = await response.text();
      let parsed: unknown = null;
      if (text !== "") {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = { errors: [{ message: text.slice(0, 200) }] };
        }
      }
      if (!response.ok) {
        throw new AsanaApiError(response.status, response.headers, parsed);
      }
      return (parsed ?? {}) as AsanaObject;
    });

    if (method !== "GET") this.cache.clear();
    return envelope;
  }

  private async get<T = AsanaObject>(path: string, query?: Query): Promise<T> {
    return (await this.request("GET", path, { query })).data;
  }

  private async list(path: string, query?: Query): Promise<Paginated> {
    const envelope = await this.request("GET", path, { query });
    return { data: envelope.data ?? [], next_page: envelope.next_page ?? null };
  }

  private async send(
    method: "POST" | "PUT",
    path: string,
    data: unknown,
    query?: Query,
  ): Promise<AsanaObject> {
    return (await this.request(method, path, { data, query })).data;
  }

  private async remove(path: string): Promise<AsanaObject> {
    return (await this.request("DELETE", path)).data ?? {};
  }

  /**
   * Memoise `fn` under `key` for `ttlMs`. Bypassed when `ASANA_CACHE_DISABLED=true`.
   * Cached values are shared by reference: callers must treat them as read-only.
   */
  private cached<T>(
    key: string,
    ttlMs: number,
    fn: () => Promise<T>,
  ): Promise<T> {
    if (cacheDisabled) return fn();
    return this.cache.getOrSet(key, ttlMs, fn);
  }

  /** Follow `next_page.offset` until exhausted or `maxPages` is reached. */
  private async listAll(
    path: string,
    query: Query,
    maxPages: number,
  ): Promise<{
    data: AsanaObject[];
    pagesFetched: number;
    truncated: boolean;
  }> {
    const data: AsanaObject[] = [];
    let offset: string | undefined;
    let pagesFetched = 0;
    do {
      const page = await this.list(path, {
        limit: PAGE_LIMIT,
        ...query,
        offset,
      });
      data.push(...page.data);
      pagesFetched++;
      offset = page.next_page?.offset;
    } while (offset && pagesFetched < maxPages);
    return { data, pagesFetched, truncated: Boolean(offset) };
  }

  /** Drop every cached response. */
  clearCache(): void {
    this.cache.clear();
  }

  // ---------------------------------------------------------------------------
  // Workspaces, users, teams
  // ---------------------------------------------------------------------------

  listWorkspaces(opts: WrapperOpts = {}): Promise<Paginated> {
    return this.cached(cacheKey("listWorkspaces", opts), TTL.REFERENCE, () =>
      this.list("/workspaces", opts),
    );
  }

  getUser(userGid: string, opts: WrapperOpts = {}): Promise<AsanaObject> {
    return this.get(`/users/${userGid}`, opts);
  }

  getUsersForWorkspace(
    workspaceGid: string,
    opts: WrapperOpts = {},
  ): Promise<Paginated> {
    return this.cached(
      cacheKey("getUsersForWorkspace", [workspaceGid, opts]),
      TTL.REFERENCE,
      () => this.list("/users", { ...opts, workspace: workspaceGid }),
    );
  }

  getTeam(teamGid: string, opts: WrapperOpts = {}): Promise<AsanaObject> {
    return this.get(`/teams/${teamGid}`, opts);
  }

  getTeamsForWorkspace(
    workspaceGid: string,
    opts: WrapperOpts = {},
  ): Promise<Paginated> {
    return this.cached(
      cacheKey("getTeamsForWorkspace", [workspaceGid, opts]),
      TTL.REFERENCE,
      () => this.list(`/workspaces/${workspaceGid}/teams`, opts),
    );
  }

  typeaheadForWorkspace(
    workspace: string,
    resourceType: string,
    opts: { query?: string; count?: number; opt_fields?: string } = {},
  ): Promise<AsanaObject[]> {
    return this.get(`/workspaces/${workspace}/typeahead`, {
      ...opts,
      resource_type: resourceType,
    });
  }

  // ---------------------------------------------------------------------------
  // Search
  // ---------------------------------------------------------------------------

  /**
   * Use native search for indexed filters. Regex and plain-text fallback
   * share the cached workspace listing, which writes invalidate.
   */
  async searchProjects(
    workspace: string,
    namePattern?: string,
    archived?: boolean,
    opts: WrapperOpts & Query = {},
  ): Promise<AsanaObject[]> {
    const { opt_fields, limit, sort_by, sort_ascending, ...filters } =
      searchParams(opts);
    const sorted = sort_by !== undefined || sort_ascending !== undefined;
    let matches: (name: string) => boolean;
    let cap = limit;
    if (namePattern !== undefined) {
      if (Object.keys(filters).length || sorted) {
        throw new Error(
          "Use name_pattern separately from advanced project filters and sorting",
        );
      }
      const pattern = new RegExp(namePattern, "i");
      matches = (name) => pattern.test(name);
      archived ??= false;
    } else {
      if (archived !== undefined)
        throw new Error("The archived filter requires name_pattern");
      if (!Object.keys(filters).length)
        throw new Error("Supply a project search filter or name_pattern");
      try {
        return (await this.searchProjectsAdvanced(workspace, opts)).data;
      } catch (error) {
        // Never broaden a query or conceal a permission failure.
        if (
          !(error instanceof AsanaApiError) ||
          error.status !== 402 ||
          sorted ||
          Object.keys(filters).length !== 1 ||
          typeof filters.text !== "string"
        )
          throw error;
        const text = filters.text.toLowerCase();
        matches = (name) => name.toLowerCase().includes(text);
        cap ??= PAGE_LIMIT;
      }
    }
    const fields =
      opt_fields && !opt_fields.split(",").includes("name")
        ? `name,${opt_fields}`
        : opt_fields;
    const { data } = await this.cached(
      cacheKey("searchProjects", [workspace, archived, fields]),
      TTL.CURRENT,
      () =>
        this.listAll(
          `/workspaces/${workspace}/projects`,
          { archived, opt_fields: fields },
          Number.POSITIVE_INFINITY,
        ),
    );
    return data.filter((project) => matches(project.name)).slice(0, cap);
  }

  async searchTasks(
    workspace: string,
    searchOpts: Query = {},
  ): Promise<Paginated<SearchTask>> {
    const query = searchParams(searchOpts);
    const page = await this.list(
      `/workspaces/${workspace}/tasks/search`,
      query,
    );
    return {
      data: page.data.map(flattenCustomFields),
      next_page: page.next_page,
    };
  }

  /**
   * Exhaustive task search over a date range.
   *
   * Asana's search endpoint caps at 100 results with no pagination, so
   * {@link searchTasks} silently truncates wide ranges. This slices the range
   * into windows, bisects saturated ones, and reports exact coverage.
   */
  searchTasksWindowed(
    workspace: string,
    baseOpts: Query,
    range: { field: WindowField; from: string; to: string },
    opts: WindowedOpts = {},
  ): Promise<WindowedResult> {
    return runWindowedSearch(
      (o) => this.searchTasks(workspace, o),
      baseOpts,
      range,
      { concurrency: maxConcurrency, ...opts },
    );
  }

  // ---------------------------------------------------------------------------
  // Tasks
  // ---------------------------------------------------------------------------

  getTask(taskId: string, opts: WrapperOpts = {}): Promise<AsanaObject> {
    return this.get(`/tasks/${taskId}`, opts);
  }

  async getMultipleTasksByGid(
    taskIds: string[],
    opts: WrapperOpts = {},
  ): Promise<AsanaObject[]> {
    if (taskIds.length > 25) throw new Error("Maximum of 25 task IDs allowed");
    // Each getTask is individually limited; the limiter bounds the fan-out.
    return Promise.all(taskIds.map((taskId) => this.getTask(taskId, opts)));
  }

  createTask(projectId: string, data: Payload): Promise<AsanaObject> {
    const { memberships, projects, ...rest } = data;
    const payload: Payload = {
      ...rest,
      resource_subtype: data.resource_subtype || "default_task",
      ...taskTypeOverrides(data, true),
      custom_fields: data.custom_fields || {},
    };

    if (Array.isArray(memberships) && memberships.length > 0) {
      // Memberships allow section placement; the target project must be among them.
      payload.memberships = memberships.some(
        (m: AsanaObject) => m.project === projectId,
      )
        ? memberships
        : [{ project: projectId }, ...memberships];
    } else {
      const list: string[] = Array.isArray(projects) ? [...projects] : [];
      if (!list.includes(projectId)) list.push(projectId);
      payload.projects = list;
    }

    return this.send("POST", "/tasks", payload);
  }

  async updateTask(taskId: string, data: Payload): Promise<AsanaObject> {
    const { followers, ...fields } = data;
    const hasChanges = Object.keys(fields).length > 0;
    if (hasChanges) {
      const updated = await this.send("PUT", `/tasks/${taskId}`, {
        ...fields,
        ...taskTypeOverrides(fields, false),
      });
      if (!followers?.length) return updated;
    } else if (!followers?.length) {
      throw new Error("Provide a task change or followers to add");
    }
    try {
      const task = await this.changeFollowers(
        "tasks",
        taskId,
        "add",
        followers,
      );
      if (task?.gid) return task;
    } catch (error) {
      if (!hasChanges) throw error;
      throw new Error(
        `Task ${taskId} was updated but adding followers failed. ${formatError(error)}`,
      );
    }
    try {
      return await this.getTask(taskId);
    } catch (error) {
      throw new Error(
        `Followers were added to task ${taskId} but reading it back failed. ${formatError(error)}`,
      );
    }
  }

  deleteTask(taskId: string): Promise<AsanaObject> {
    return this.remove(`/tasks/${taskId}`);
  }

  createSubtask(
    parentTaskId: string,
    data: Payload,
    opts: WrapperOpts = {},
  ): Promise<AsanaObject> {
    return this.send(
      "POST",
      `/tasks/${parentTaskId}/subtasks`,
      { ...data, ...taskTypeOverrides(data, true) },
      opts,
    );
  }

  setParentForTask(
    data: Payload,
    taskId: string,
    opts: WrapperOpts = {},
  ): Promise<AsanaObject> {
    return this.send("POST", `/tasks/${taskId}/setParent`, data, opts);
  }

  getSubtasksForTask(
    taskGid: string,
    opts: WrapperOpts = {},
  ): Promise<Paginated> {
    return this.list(`/tasks/${taskGid}/subtasks`, opts);
  }

  getTasksForProject(
    projectGid: string,
    opts: WrapperOpts = {},
  ): Promise<Paginated> {
    return this.list(`/projects/${projectGid}/tasks`, opts);
  }

  getTasksForSection(
    sectionGid: string,
    opts: WrapperOpts = {},
  ): Promise<Paginated> {
    return this.list(`/sections/${sectionGid}/tasks`, opts);
  }

  getTasksForTag(tagGid: string, opts: WrapperOpts = {}): Promise<Paginated> {
    return this.list(`/tags/${tagGid}/tasks`, opts);
  }

  addTaskDependencies(
    taskId: string,
    dependencies: string[],
  ): Promise<AsanaObject> {
    return this.send("POST", `/tasks/${taskId}/addDependencies`, {
      dependencies,
    });
  }

  addTaskDependents(
    taskId: string,
    dependents: string[],
  ): Promise<AsanaObject> {
    return this.send("POST", `/tasks/${taskId}/addDependents`, { dependents });
  }

  addProjectToTask(
    taskId: string,
    projectId: string,
    data: Payload = {},
  ): Promise<AsanaObject> {
    const { section, insert_after, insert_before } = data;
    return this.send("POST", `/tasks/${taskId}/addProject`, {
      project: projectId,
      section: section || undefined,
      insert_after: insert_after || undefined,
      insert_before: insert_before || undefined,
    });
  }

  removeProjectFromTask(
    taskId: string,
    projectId: string,
  ): Promise<AsanaObject> {
    return this.send("POST", `/tasks/${taskId}/removeProject`, {
      project: projectId,
    });
  }

  addTagToTask(taskGid: string, tagGid: string): Promise<AsanaObject> {
    return this.send("POST", `/tasks/${taskGid}/addTag`, { tag: tagGid });
  }

  removeTagFromTask(taskGid: string, tagGid: string): Promise<AsanaObject> {
    return this.send("POST", `/tasks/${taskGid}/removeTag`, { tag: tagGid });
  }

  // ---------------------------------------------------------------------------
  // Stories
  // ---------------------------------------------------------------------------

  getStoriesForTask(
    taskId: string,
    opts: WrapperOpts & {
      resource_subtype?: "comment_added";
      sort_ascending?: boolean;
      created_after?: string;
    } = {},
  ): Promise<Paginated> {
    return this.cached(
      cacheKey("getStoriesForTask", [taskId, opts]),
      TTL.HISTORICAL,
      () => this.list(`/tasks/${taskId}/stories`, opts),
    );
  }

  async getRecentTaskComments(taskId: string, limit: number) {
    const { data } = await this.getStoriesForTask(taskId, {
      resource_subtype: "comment_added",
      sort_ascending: false,
      limit,
      opt_fields:
        "gid,text,comment_gid,anchor_gid,created_at,created_by,created_by.name",
    });
    return data;
  }

  /**
   * Every story on a task, following pagination up to `maxPages`.
   * `truncated` is true when Asana still had more; the caller must not treat
   * the result as complete.
   */
  getAllStoriesForTask(
    taskId: string,
    opts: { opt_fields?: string; maxPages?: number } = {},
  ): Promise<{
    data: Payload[];
    pagesFetched: number;
    truncated: boolean;
  }> {
    const maxPages = Math.max(
      1,
      Math.trunc(opts.maxPages ?? DEFAULT_MAX_STORY_PAGES),
    );
    const optFields = opts.opt_fields;
    return this.cached(
      cacheKey("getAllStoriesForTask", [taskId, optFields, maxPages]),
      TTL.HISTORICAL,
      () =>
        this.listAll(
          `/tasks/${taskId}/stories`,
          { opt_fields: optFields },
          maxPages,
        ),
    );
  }

  createTaskStory(
    taskId: string,
    text: string | null = null,
    opts: WrapperOpts = {},
    html_text: string | null = null,
    parentComment?: string,
  ): Promise<AsanaObject> {
    let data: Payload;
    if (text) data = { text };
    else if (html_text) data = { html_text };
    else throw new Error("Either text or html_text must be provided");
    if (parentComment) data.parent_comment = parentComment;
    return this.send("POST", `/tasks/${taskId}/stories`, data, opts);
  }

  // ---------------------------------------------------------------------------
  // Projects, sections, statuses
  // ---------------------------------------------------------------------------

  getProject(projectId: string, opts: WrapperOpts = {}): Promise<AsanaObject> {
    return this.cached(
      cacheKey("getProject", [projectId, opts.opt_fields]),
      TTL.CURRENT,
      () => this.get(`/projects/${projectId}`, { opt_fields: opts.opt_fields }),
    );
  }

  createProject(data: Payload, opts: WrapperOpts = {}): Promise<AsanaObject> {
    return this.send("POST", "/projects", data, {
      opt_fields: opts.opt_fields,
    });
  }

  updateProject(
    projectGid: string,
    data: Payload,
    opts: WrapperOpts = {},
  ): Promise<AsanaObject> {
    return this.send("PUT", `/projects/${projectGid}`, data, {
      opt_fields: opts.opt_fields,
    });
  }

  deleteProject(projectGid: string): Promise<AsanaObject> {
    return this.remove(`/projects/${projectGid}`);
  }

  getProjectTaskCounts(
    projectId: string,
    opts: WrapperOpts = {},
  ): Promise<AsanaObject> {
    return this.get(`/projects/${projectId}/task_counts`, {
      opt_fields: opts.opt_fields,
    });
  }

  async getProjectCustomFieldSettings(
    projectId: string,
    opts: WrapperOpts = {},
  ): Promise<AsanaObject[]> {
    const query = {
      limit: PAGE_LIMIT,
      opt_fields:
        opts.opt_fields ||
        "custom_field,custom_field.name,custom_field.gid,custom_field.resource_type,custom_field.resource_subtype,custom_field.description,custom_field.enum_options,custom_field.enum_options.name,custom_field.enum_options.gid,custom_field.enum_options.enabled",
    };
    try {
      // Failures are never cached, so the `[]` fallback applies to this call only.
      return await this.cached(
        cacheKey("getProjectCustomFieldSettings", [projectId, query]),
        TTL.REFERENCE,
        () => this.get(`/projects/${projectId}/custom_field_settings`, query),
      );
    } catch (error) {
      logError(
        `Error fetching custom field settings for project ${projectId}`,
        error,
      );
      return [];
    }
  }

  getProjectSections(
    projectId: string,
    opts: WrapperOpts = {},
  ): Promise<Paginated> {
    return this.cached(
      cacheKey("getProjectSections", [projectId, opts.opt_fields]),
      TTL.CURRENT,
      () =>
        this.list(`/projects/${projectId}/sections`, {
          opt_fields: opts.opt_fields,
        }),
    );
  }

  getSection(sectionGid: string, opts: WrapperOpts = {}): Promise<AsanaObject> {
    return this.get(`/sections/${sectionGid}`, { opt_fields: opts.opt_fields });
  }

  createSection(
    projectGid: string,
    data: Payload,
    opts: WrapperOpts = {},
  ): Promise<AsanaObject> {
    return this.send("POST", `/projects/${projectGid}/sections`, data, {
      opt_fields: opts.opt_fields,
    });
  }

  updateSection(
    sectionGid: string,
    data: Payload,
    opts: WrapperOpts = {},
  ): Promise<AsanaObject> {
    return this.send("PUT", `/sections/${sectionGid}`, data, {
      opt_fields: opts.opt_fields,
    });
  }

  deleteSection(sectionGid: string): Promise<AsanaObject> {
    return this.remove(`/sections/${sectionGid}`);
  }

  moveSection(projectGid: string, data: Payload): Promise<AsanaObject> {
    return this.send("POST", `/projects/${projectGid}/sections/insert`, data);
  }

  addTaskToSection(sectionGid: string, data: Payload): Promise<AsanaObject> {
    return this.send("POST", `/sections/${sectionGid}/addTask`, data);
  }

  async getProjectStatus(
    statusId: string,
    opts: WrapperOpts = {},
  ): Promise<AsanaObject> {
    return withLegacyColor(
      await this.getStatusUpdate(statusId, statusOptions(opts)),
    );
  }

  async getProjectStatusesForProject(
    projectId: string,
    opts: WrapperOpts = {},
  ): Promise<Paginated> {
    const page = await this.getStatusUpdates(projectId, statusOptions(opts));
    return { ...page, data: page.data.map(withLegacyColor) };
  }

  async createProjectStatus(
    projectId: string,
    data: Payload,
    opts: WrapperOpts = {},
  ): Promise<AsanaObject> {
    return withLegacyColor(
      await this.createStatusUpdate(
        { ...data, parent: projectId },
        statusOptions(opts),
      ),
    );
  }

  deleteProjectStatus(statusId: string): Promise<AsanaObject> {
    return this.deleteStatusUpdate(statusId);
  }

  // ---------------------------------------------------------------------------
  // Tags
  // ---------------------------------------------------------------------------

  getTagsForWorkspace(
    workspaceGid: string,
    opts: WrapperOpts = {},
  ): Promise<Paginated> {
    return this.list(`/workspaces/${workspaceGid}/tags`, opts);
  }

  getTag(tagGid: string, opts: WrapperOpts = {}): Promise<AsanaObject> {
    return this.get(`/tags/${tagGid}`, opts);
  }

  getTagsForTask(taskGid: string, opts: WrapperOpts = {}): Promise<Paginated> {
    return this.list(`/tasks/${taskGid}/tags`, opts);
  }

  createTagForWorkspace(
    workspaceGid: string,
    data: Payload,
    opts: WrapperOpts = {},
  ): Promise<AsanaObject> {
    return this.send("POST", `/workspaces/${workspaceGid}/tags`, data, opts);
  }

  updateTag(
    tagGid: string,
    data: Payload,
    opts: WrapperOpts = {},
  ): Promise<AsanaObject> {
    return this.send("PUT", `/tags/${tagGid}`, data, opts);
  }

  deleteTag(tagGid: string): Promise<AsanaObject> {
    return this.remove(`/tags/${tagGid}`);
  }

  // ---------------------------------------------------------------------------
  // Portfolios, goals, time periods
  // ---------------------------------------------------------------------------

  getPortfolio(
    portfolioGid: string,
    opts: WrapperOpts = {},
  ): Promise<AsanaObject> {
    return this.get(`/portfolios/${portfolioGid}`, opts);
  }

  getPortfolios(workspaceGid: string, opts: Query = {}): Promise<Paginated> {
    return this.list("/portfolios", { ...opts, workspace: workspaceGid });
  }

  createPortfolio(data: Payload, opts: WrapperOpts = {}): Promise<AsanaObject> {
    return this.send("POST", "/portfolios", data, {
      opt_fields: opts.opt_fields,
    });
  }

  updatePortfolio(
    portfolioGid: string,
    data: Payload,
    opts: WrapperOpts = {},
  ): Promise<AsanaObject> {
    return this.send("PUT", `/portfolios/${portfolioGid}`, data, {
      opt_fields: opts.opt_fields,
    });
  }

  deletePortfolio(portfolioGid: string): Promise<AsanaObject> {
    return this.remove(`/portfolios/${portfolioGid}`);
  }

  getPortfolioItems(
    portfolioGid: string,
    opts: WrapperOpts = {},
  ): Promise<Paginated> {
    return this.list(`/portfolios/${portfolioGid}/items`, opts);
  }

  addPortfolioItem(portfolioGid: string, data: Payload): Promise<AsanaObject> {
    return this.send("POST", `/portfolios/${portfolioGid}/addItem`, data);
  }

  removePortfolioItem(
    portfolioGid: string,
    data: Payload,
  ): Promise<AsanaObject> {
    return this.send("POST", `/portfolios/${portfolioGid}/removeItem`, data);
  }

  getGoal(goalGid: string, opts: WrapperOpts = {}): Promise<AsanaObject> {
    return this.get(`/goals/${goalGid}`, opts);
  }

  getGoals(
    workspaceGid: string | undefined,
    opts: Query = {},
  ): Promise<Paginated> {
    return this.list("/goals", { workspace: workspaceGid, ...opts });
  }

  createGoal(data: Payload, opts: WrapperOpts = {}): Promise<AsanaObject> {
    return this.send("POST", "/goals", data, { opt_fields: opts.opt_fields });
  }

  updateGoal(
    goalGid: string,
    data: Payload,
    opts: WrapperOpts = {},
  ): Promise<AsanaObject> {
    return this.send("PUT", `/goals/${goalGid}`, data, {
      opt_fields: opts.opt_fields,
    });
  }

  deleteGoal(goalGid: string): Promise<AsanaObject> {
    return this.remove(`/goals/${goalGid}`);
  }

  getTimePeriods(workspaceGid: string, opts: Query = {}): Promise<Paginated> {
    return this.list("/time_periods", { ...opts, workspace: workspaceGid });
  }

  getTimePeriod(
    timePeriodGid: string,
    opts: WrapperOpts = {},
  ): Promise<AsanaObject> {
    return this.get(`/time_periods/${timePeriodGid}`, opts);
  }

  // ---------------------------------------------------------------------------
  // Time tracking
  // ---------------------------------------------------------------------------

  getTimeTrackingEntriesForTask(
    taskGid: string,
    opts: WrapperOpts & {
      entered_on_start_date?: string;
      entered_on_end_date?: string;
    } = {},
  ): Promise<Paginated> {
    return this.list(`/tasks/${taskGid}/time_tracking_entries`, opts);
  }

  createTimeTrackingEntry(
    taskGid: string,
    data: Payload,
    opts: WrapperOpts = {},
  ): Promise<AsanaObject> {
    return this.send("POST", `/tasks/${taskGid}/time_tracking_entries`, data, {
      opt_fields: opts.opt_fields,
    });
  }

  getTimeTrackingEntry(
    entryGid: string,
    opts: WrapperOpts = {},
  ): Promise<AsanaObject> {
    return this.get(`/time_tracking_entries/${entryGid}`, opts);
  }

  updateTimeTrackingEntry(
    entryGid: string,
    data: Payload,
    opts: WrapperOpts = {},
  ): Promise<AsanaObject> {
    return this.send("PUT", `/time_tracking_entries/${entryGid}`, data, {
      opt_fields: opts.opt_fields,
    });
  }

  deleteTimeTrackingEntry(entryGid: string): Promise<AsanaObject> {
    return this.remove(`/time_tracking_entries/${entryGid}`);
  }

  // ---------------------------------------------------------------------------
  // Attachments
  // ---------------------------------------------------------------------------

  getAttachmentsForObject(
    parentGid: string,
    opts: WrapperOpts = {},
  ): Promise<Paginated> {
    return this.list("/attachments", { ...opts, parent: parentGid });
  }

  getAttachment(
    attachmentGid: string,
    opts: WrapperOpts = {},
  ): Promise<AsanaObject> {
    return this.get(`/attachments/${attachmentGid}`, opts);
  }

  deleteAttachment(attachmentGid: string): Promise<AsanaObject> {
    return this.remove(`/attachments/${attachmentGid}`);
  }

  async createAttachmentForObject(
    parentGid: string,
    data: { resource_subtype: string; url?: string; name?: string },
    opts: WrapperOpts = {},
  ): Promise<AsanaObject> {
    // The attachments endpoint only accepts multipart, even for URL attachments.
    const form = new FormData();
    form.set("parent", parentGid);
    for (const [key, value] of Object.entries(data)) {
      if (value !== undefined) form.set(key, value);
    }
    const envelope = await this.request("POST", "/attachments", {
      form,
      query: { opt_fields: opts.opt_fields },
    });
    return envelope.data;
  }

  // ---------------------------------------------------------------------------
  // Relationships, followers, members
  // ---------------------------------------------------------------------------

  getTaskDependencies(
    taskGid: string,
    opts: WrapperOpts = {},
  ): Promise<Paginated> {
    return this.list(`/tasks/${taskGid}/dependencies`, opts);
  }

  getTaskDependents(
    taskGid: string,
    opts: WrapperOpts = {},
  ): Promise<Paginated> {
    return this.list(`/tasks/${taskGid}/dependents`, opts);
  }

  removeTaskDependencies(
    taskGid: string,
    dependencies: string[],
  ): Promise<AsanaObject> {
    return this.send("POST", `/tasks/${taskGid}/removeDependencies`, {
      dependencies,
    });
  }

  removeTaskDependents(
    taskGid: string,
    dependents: string[],
  ): Promise<AsanaObject> {
    return this.send("POST", `/tasks/${taskGid}/removeDependents`, {
      dependents,
    });
  }

  getProjectsForTask(
    taskGid: string,
    opts: WrapperOpts = {},
  ): Promise<Paginated> {
    return this.list(`/tasks/${taskGid}/projects`, opts);
  }

  /**
   * Add or remove followers on a task, project or goal. Users may be GIDs,
   * emails or `"me"`.
   */
  changeFollowers(
    resource: "tasks" | "projects" | "goals",
    gid: string,
    action: "add" | "remove",
    followers: string[],
    opts: WrapperOpts = {},
  ): Promise<AsanaObject> {
    const verb = action === "add" ? "addFollowers" : "removeFollowers";
    // Asana's own inconsistency: projects take a comma-separated string,
    // tasks and goals take an array.
    const value = resource === "projects" ? followers.join(",") : followers;
    return this.send(
      "POST",
      `/${resource}/${gid}/${verb}`,
      { followers: value },
      {
        opt_fields: opts.opt_fields,
      },
    );
  }

  /** Add or remove members of a project. Users may be GIDs, emails or `"me"`. */
  changeProjectMembers(
    projectGid: string,
    action: "add" | "remove",
    members: string[],
    opts: WrapperOpts = {},
  ): Promise<AsanaObject> {
    const verb = action === "add" ? "addMembers" : "removeMembers";
    return this.send(
      "POST",
      `/projects/${projectGid}/${verb}`,
      { members: members.join(",") },
      {
        opt_fields: opts.opt_fields,
      },
    );
  }

  getProjectMemberships(
    projectGid: string,
    opts: Query = {},
  ): Promise<Paginated> {
    return this.list(`/projects/${projectGid}/project_memberships`, opts);
  }

  // ---------------------------------------------------------------------------
  // Duplication and templates (asynchronous: these return a job)
  // ---------------------------------------------------------------------------

  duplicateTask(taskGid: string, data: Payload): Promise<AsanaObject> {
    return this.send("POST", `/tasks/${taskGid}/duplicate`, data);
  }

  duplicateProject(projectGid: string, data: Payload): Promise<AsanaObject> {
    return this.send("POST", `/projects/${projectGid}/duplicate`, data);
  }

  rollupTask(taskGid: string, opts: WrapperOpts = {}): Promise<AsanaObject> {
    return this.send("POST", `/tasks/${taskGid}/rollup`, undefined, opts);
  }

  rollupProject(
    projectGid: string,
    opts: WrapperOpts = {},
  ): Promise<AsanaObject> {
    return this.send("POST", `/projects/${projectGid}/rollup`, undefined, opts);
  }

  getJob(jobGid: string, opts: WrapperOpts = {}): Promise<AsanaObject> {
    return this.get(`/jobs/${jobGid}`, opts);
  }

  getProjectTemplates(opts: Query = {}): Promise<Paginated> {
    return this.list("/project_templates", opts);
  }

  instantiateProjectTemplate(
    templateGid: string,
    data: Payload,
  ): Promise<AsanaObject> {
    return this.send(
      "POST",
      `/project_templates/${templateGid}/instantiateProject`,
      data,
    );
  }

  getTaskTemplates(opts: Query = {}): Promise<Paginated> {
    return this.list("/task_templates", opts);
  }

  instantiateTaskTemplate(
    templateGid: string,
    data: Payload,
  ): Promise<AsanaObject> {
    return this.send(
      "POST",
      `/task_templates/${templateGid}/instantiateTask`,
      data,
    );
  }

  // ---------------------------------------------------------------------------
  // Status updates (projects, portfolios, goals)
  // ---------------------------------------------------------------------------

  getStatusUpdates(parentGid: string, opts: Query = {}): Promise<Paginated> {
    return this.list("/status_updates", { ...opts, parent: parentGid });
  }

  getStatusUpdate(
    statusGid: string,
    opts: WrapperOpts = {},
  ): Promise<AsanaObject> {
    return this.get(`/status_updates/${statusGid}`, opts);
  }

  createStatusUpdate(
    data: Payload,
    opts: WrapperOpts = {},
  ): Promise<AsanaObject> {
    return this.send("POST", "/status_updates", data, {
      opt_fields: opts.opt_fields,
    });
  }

  deleteStatusUpdate(statusGid: string): Promise<AsanaObject> {
    return this.remove(`/status_updates/${statusGid}`);
  }

  // ---------------------------------------------------------------------------
  // Stories (edit/delete) and lookups
  // ---------------------------------------------------------------------------

  updateStory(
    storyGid: string,
    data: Payload,
    opts: WrapperOpts = {},
  ): Promise<AsanaObject> {
    return this.send("PUT", `/stories/${storyGid}`, data, {
      opt_fields: opts.opt_fields,
    });
  }

  deleteStory(storyGid: string): Promise<AsanaObject> {
    return this.remove(`/stories/${storyGid}`);
  }

  getTaskByCustomId(
    workspaceGid: string,
    customId: string,
    opts: WrapperOpts = {},
  ): Promise<AsanaObject> {
    return this.get(
      `/workspaces/${workspaceGid}/tasks/custom_id/${encodeURIComponent(customId)}`,
      opts,
    );
  }

  /** The user's "My Tasks" list. `user` may be a GID, email or `"me"`. */
  getUserTaskList(
    user: string,
    workspaceGid: string,
    opts: WrapperOpts = {},
  ): Promise<AsanaObject> {
    return this.cached(
      cacheKey("getUserTaskList", [user, workspaceGid, opts.opt_fields]),
      TTL.REFERENCE,
      () =>
        this.get(`/users/${encodeURIComponent(user)}/user_task_list`, {
          workspace: workspaceGid,
          opt_fields: opts.opt_fields,
        }),
    );
  }

  getTasksForUserTaskList(
    listGid: string,
    opts: Query = {},
  ): Promise<Paginated> {
    return this.list(`/user_task_lists/${listGid}/tasks`, opts);
  }

  getProjectsForTeam(teamGid: string, opts: Query = {}): Promise<Paginated> {
    return this.list(`/teams/${teamGid}/projects`, opts);
  }

  getUsersForTeam(teamGid: string, opts: Query = {}): Promise<Paginated> {
    return this.list(`/teams/${teamGid}/users`, opts);
  }

  getTimeTrackingCategories(
    workspaceGid: string,
    opts: Query = {},
  ): Promise<Paginated> {
    return this.list("/time_tracking_categories", {
      ...opts,
      workspace: workspaceGid,
    });
  }

  // ---------------------------------------------------------------------------
  // Goal structure and metrics
  // ---------------------------------------------------------------------------

  getGoalRelationships(
    supportedGoalGid: string,
    opts: Query = {},
  ): Promise<Paginated> {
    return this.list("/goal_relationships", {
      ...opts,
      supported_goal: supportedGoalGid,
    });
  }

  getParentGoals(goalGid: string, opts: WrapperOpts = {}): Promise<Paginated> {
    return this.list(`/goals/${goalGid}/parentGoals`, opts);
  }

  addSupportingRelationship(
    goalGid: string,
    data: Payload,
    opts: WrapperOpts = {},
  ): Promise<AsanaObject> {
    return this.send(
      "POST",
      `/goals/${goalGid}/addSupportingRelationship`,
      data,
      {
        opt_fields: opts.opt_fields,
      },
    );
  }

  removeSupportingRelationship(
    goalGid: string,
    supportingResource: string,
  ): Promise<AsanaObject> {
    return this.send("POST", `/goals/${goalGid}/removeSupportingRelationship`, {
      supporting_resource: supportingResource,
    });
  }

  setGoalMetric(
    goalGid: string,
    data: Payload,
    opts: WrapperOpts = {},
  ): Promise<AsanaObject> {
    return this.send("POST", `/goals/${goalGid}/setMetric`, data, {
      opt_fields: opts.opt_fields,
    });
  }

  setGoalMetricCurrentValue(
    goalGid: string,
    value: number,
    opts: WrapperOpts = {},
  ): Promise<AsanaObject> {
    return this.send(
      "POST",
      `/goals/${goalGid}/setMetricCurrentValue`,
      { current_number_value: value },
      { opt_fields: opts.opt_fields },
    );
  }

  // ---------------------------------------------------------------------------
  // Project search (premium full-text search with filters)
  // ---------------------------------------------------------------------------

  searchProjectsAdvanced(
    workspaceGid: string,
    query: Query,
  ): Promise<Paginated> {
    return this.list(
      `/workspaces/${workspaceGid}/projects/search`,
      searchParams(query),
    );
  }

  // ---------------------------------------------------------------------------
  // Custom fields
  // ---------------------------------------------------------------------------

  getCustomTypes(
    opts: WrapperOpts & { project?: string; workspace?: string },
  ): Promise<Paginated> {
    return this.list("/custom_types", opts);
  }

  getCustomFieldsForWorkspace(
    workspaceGid: string,
    opts: WrapperOpts = {},
  ): Promise<Paginated> {
    return this.cached(
      cacheKey("getCustomFieldsForWorkspace", [workspaceGid, opts]),
      TTL.REFERENCE,
      () => this.list(`/workspaces/${workspaceGid}/custom_fields`, opts),
    );
  }

  getCustomField(
    customFieldGid: string,
    opts: WrapperOpts = {},
  ): Promise<AsanaObject> {
    return this.get(`/custom_fields/${customFieldGid}`, opts);
  }

  createCustomField(
    data: Payload,
    opts: WrapperOpts = {},
  ): Promise<AsanaObject> {
    return this.send("POST", "/custom_fields", data, opts);
  }

  updateCustomField(
    customFieldGid: string,
    data: Payload,
    opts: WrapperOpts = {},
  ): Promise<AsanaObject> {
    return this.send("PUT", `/custom_fields/${customFieldGid}`, data, {
      opt_fields: opts.opt_fields,
    });
  }

  deleteCustomField(customFieldGid: string): Promise<AsanaObject> {
    return this.remove(`/custom_fields/${customFieldGid}`);
  }

  createEnumOption(
    customFieldGid: string,
    data: Payload,
    opts: WrapperOpts = {},
  ): Promise<AsanaObject> {
    return this.send(
      "POST",
      `/custom_fields/${customFieldGid}/enum_options`,
      data,
      {
        opt_fields: opts.opt_fields,
      },
    );
  }

  updateEnumOption(
    enumOptionGid: string,
    data: Payload,
    opts: WrapperOpts = {},
  ): Promise<AsanaObject> {
    return this.send("PUT", `/enum_options/${enumOptionGid}`, data, {
      opt_fields: opts.opt_fields,
    });
  }
}
