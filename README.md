# MCP Server for Asana

Give your AI assistant full access to Asana. Create tasks, manage projects, analyze delivery flow, estimate work from history — all through natural language.

**124 tools** | **35 slash commands** | **8 agent skills** | **One-command Claude Code plugin** | **Autocomplete** | **Browsable resources** | Full read + write coverage

## What can you do with this?

Just talk to your AI assistant naturally:

> "How many unfinished tasks are in Sprint 30?"

> "Create a task for Sarah to review the API docs, due Friday, in the Backend project"

> "Why is this task late?" → full lifecycle: where it stalled, who touched it, every reschedule

> "What did Alice work on in the last 3 months?"

> "How much should we commit to next sprint?" → measured from real velocity, not guesswork

> "Where does work get stuck in this project?" → cycle time, bottlenecks, throughput

> "Turn these meeting notes into tasks"

Run **`/asana-help`** to see every command grouped by what you're trying to do.

## Highlights

| | |
|---|---|
| **Type names, not GIDs** | Every command accepts a task/project *name* or *URL*. Live autocomplete suggests your real projects and people as you type. Ambiguous names return a disambiguation list rather than a wrong guess. |
| **Honest analytics** | Asana's search API caps at 100 results with no pagination. This server uses adaptive time-window bisection to get complete data — and every report states exactly what it sampled, so partial results are never mistaken for complete ones. |
| **History, not just snapshots** | Task activity streams are parsed into structured lifecycles: time-in-section, reschedule patterns, ownership churn, cycle vs. lead time. |
| **Safe by default** | Read-only mode, dry-run mode, destructive-operation hints, and preview-before-write on every bulk operation. |
| **Fast** | A zero-SDK `fetch` client with no fixed request pacing: concurrency is the only throttle, and a 429 pauses every caller for exactly the `Retry-After` window. Analytics fan out in parallel, story history is cached, and every write invalidates the cache. Startup makes no network calls. |
| **Teaches the model** | The server sends usage instructions in its `initialize` response (batch reads, `opt_fields`, analytics over capped search, preview before writes), and ships agent skills that chain tools into complete workflows. |

### Performance

Measured on `asana_get_project_flow_metrics` over 50 completed tasks against a local mock Asana with 30 ms latency per request; output was byte-identical between versions.

| | Previous release (official `asana` SDK) | This release |
|---|---:|---:|
| Cold call | 6,160 ms | 453 ms |
| Repeat call (cached) | 142 ms | 45 ms |
| Time to `initialize` response | ~700 ms (lists workspaces first) | ~340 ms (no network) |
| Production dependencies | 4 (incl. `asana` + `superagent`) | 3 |

## Quick Start

**1. Get your Asana token** from [Asana Developer Console](https://developers.asana.com/docs/personal-access-token)

**2. Add the server to your MCP client:**

### Claude Code plugin (recommended)

Installs the server plus its workflow skills; no JSON editing:

```
/plugin marketplace add BLZvi/asana-mcp-server
/plugin install asana@blzvi
```

Claude Code asks for your Asana token (stored in your OS keychain) and optional settings: default workspace GID, timezone, read-only mode, and dry-run mode. Change them later with `/plugin configure asana@blzvi`. Requires Node.js 22+ (the server runs through `npx`).

#### Skills

Claude loads these when your request matches, or run them directly as `/asana:<skill>`:

| Skill | Use it for |
|---|---|
| `standup` | Done since the last working day, due today, blocked, plus optional overdue triage |
| `capture-tasks` | Meeting notes or a braindump turned into tasks with owners, dates and projects, after a preview |
| `sprint-planning` | Capacity range from measured velocity, backlog candidates, estimates from comparable past tasks |
| `project-health` | Red/yellow/green report with evidence: overdue, stale, blocked, bottlenecks, cycle time |
| `task-deep-dive` | "Why is this late?": section timeline, reschedules, ownership churn, blockers |
| `code-to-asana` | Branch, commits or PR matched to tasks, progress comments, commit audit, release notes |
| `weekly-status` | Project or personal weekly update, optionally posted as an Asana status update |
| `goal-progress` | Goal pace vs time elapsed, contradictions between status and numbers, metric updates and goal check-ins |

Every skill shows a preview and waits for your confirmation before writing, and respects read-only and dry-run mode.

### Claude Desktop

Add to your `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "asana": {
      "command": "npx",
      "args": ["-y", "@blzvi/asana-mcp-server"],
      "env": {
        "ASANA_ACCESS_TOKEN": "your-asana-access-token"
      }
    }
  }
}
```

### Claude Code

```bash
claude mcp add asana -e ASANA_ACCESS_TOKEN=<TOKEN> -- npx -y @blzvi/asana-mcp-server
```

### Any MCP-compatible client

This server works with any client that supports the [Model Context Protocol](https://modelcontextprotocol.io):

```bash
ASANA_ACCESS_TOKEN=your-token npx -y @blzvi/asana-mcp-server
```

### Install from source (alternative)

```bash
git clone https://github.com/BLZvi/asana-mcp-server.git
cd asana-mcp-server
npm install
```

Then use `node build/index.js` instead of `npx -y @blzvi/asana-mcp-server` in the examples above.

## 124 Tools

Project status tools now use the same status updates API as portfolios and goals. Pass either `status_type` or a legacy `color` when publishing. Project teams are optional. Use `privacy_setting` and `due_on` in project field selections.

Task updates add followers in a separate request. If the task changed and adding followers failed, retry only the follower addition. Pass `parent: null` to `asana_set_parent_for_task` to detach a subtask. Goal creation requires a `time_period` GID.

Covers the core Asana work-management API: tasks, projects, sections, tags, custom fields, portfolios, goals and goal metrics, status updates, templates, duplication, followers, project members, dependencies, comments (create, edit, delete, react), attachments, time tracking, users and teams. What is not wrapped: enterprise administration (audit logs, org exports, roles, SCIM-style user management), webhooks and events, and newer resource-management APIs (budgets, rates, allocations, tables/records, OOO entries).

On top of the raw API, 6 analytics tools compute what the API can't return directly: task lifecycles, flow metrics, per-person activity, velocity, comparable-task estimates, and code-reference matching.

The [full tool reference](#full-tool-reference) is generated from the code (`npm run docs`), so it is always exact.

### Working with the new Asana features

- **Project search.** Use `text` or filters such as `teams_any`, `owner_any`, `completed`, `due_on_before` and `custom_fields`. Native search returns up to 100 results without a cursor. If Asana returns HTTP 402 for plain text alone, the server searches names locally by literal substring. Filtered or sorted searches propagate the error. Use `name_pattern` separately for a case-insensitive regex across pages, optionally with `archived`.
- **Threaded replies.** Call `asana_get_task_stories` with `resource_subtype: "comment_added"` and `opt_fields: "text,comment_gid,anchor_gid"`. For a top-level comment, `anchor_gid` is the task GID. Pass its `comment_gid` as `parent_comment` on `asana_create_task_story`. The story's own `gid` identifies a different object. Legacy comments can lack a `comment_gid`.
- **Time tracking.** Use `entered_on_start_date` and `entered_on_end_date` for an inclusive range. Set `assignee` for the person who worked and `attributable_to` for the project. Logging for someone else requires reviewer or admin access. Writing `description`, `billable_status` or `categories` requires Timesheets and Budgets. Supply one category GID in an array, or `[]` to clear it.
- **Custom types.** Look up types and status options by project or workspace with `asana_get_custom_types`. For task search, pass both `custom_type` and `custom_type_status_option` GIDs. Creating a task or subtask with a custom type sets `resource_subtype` to `custom`. On an existing custom task, you can update the status alone.
- **Date rollups.** Request `has_subtasks_date_mismatch` in `asana_get_task` to inspect the latest computed state. A rollup **changes parent dates** to cover descendants. Choose the task tree or the entire project explicitly. Check the returned job GID with `asana_get_job` until it succeeds or fails. Read-only mode allows job checks and hides both rollup tools.

## 35 Slash Commands

Pre-built workflows that combine API calls with AI reasoning. The server pre-fetches the relevant Asana data server-side, then hands the model one fully-hydrated message — so most commands need zero follow-up tool calls.

**Not sure which to use? Run `/asana-help`.** ✎ = writes to Asana (always previews first).

### Task-level

| Command | Description |
|---|---|
| `task-summary` | Status summary with details, custom fields, and all comments |
| `task-history` | **New.** Full lifecycle from the activity stream: time in each section, every reschedule, ownership churn, risk signals |
| `analyze-task` | Scores how well-defined a task is (0–100) with per-dimension breakdown |
| `estimate` | **New.** Estimate by anchoring on comparable completed tasks — shows their original points *and* actual cycle time |
| `task-completeness` ✎ | Identifies gaps, asks clarifying questions, updates the description |
| `task-breakdown` ✎ | Breaks a complex task into well-scoped subtasks |
| `log-work` ✎ | Retro-log work done outside Asana |

### Project-level

| Command | Description |
|---|---|
| `project-summary` | Full status report with task counts, statuses, and open tasks |
| `flow-report` | **New.** Cycle/lead time percentiles, section bottlenecks, throughput, worst offenders |
| `status-update` | Polished stakeholder update (email/Slack-ready) |
| `project-risks` | Risk register built from real risk signals |
| `stale-tasks` | **New.** Find forgotten work and decide: revive, reassign, reschedule, or close |
| `overdue-triage` | Triage overdue tasks: do now, reschedule, reassign, or drop |
| `prioritize-backlog` | Rank the backlog into P1–P4 |
| `team-workload` | Task distribution across members, to spot imbalances |
| `project-onboarding` | "Getting up to speed" brief for someone new |

### Personal productivity

| Command | Description |
|---|---|
| `my-tasks` | Prioritized daily plan from your open tasks |
| `standup` | Done / doing / blockers summary |
| `unblock-me` | **New.** What's blocking you, plus drafted nudges to clear it |
| `weekly-review` | Weekly reflection and next-week plan |
| `capture` ✎ | **New.** Turn a freeform braindump into well-formed tasks |

### Cross-project

| Command | Description |
|---|---|
| `contributions` | **New.** What a person worked on over a period, with trend comparison and methodology caveats |
| `portfolio-health` | **New.** Roll-up across every project in a portfolio — the executive view |
| `goal-progress` | **New.** Goal tracking with pace analysis (progress vs. time elapsed) |

### Planning

| Command | Description |
|---|---|
| `sprint-capacity` | **New.** How much to commit, from measured velocity — always a range |
| `sprint-planning` | Build a sprint from the backlog |
| `sprint-from-confluence` ✎ | Create tasks from a Confluence page |
| `create-task` ✎ | Guided task creation |

### Code ↔ Asana

These need your client to have git/filesystem tools (Claude Code, Cursor, etc). They degrade gracefully when it doesn't — asking you to paste the command output instead.

| Command | Description |
|---|---|
| `link-tasks-to-code` | **New.** Which tasks have code behind them, which commits have no task |
| `tech-debt-roadmap` ✎ | **New.** TODO/FIXME markers + churn hotspots → clustered, deduplicated backlog |
| `estimate-from-code` | **New.** Estimate grounded in the actual change surface |
| `release-notes` | **New.** Changelog from completed tasks + commits |
| `roadmap-gap-analysis` | **New.** Does the code back up what the roadmap claims is done? |
| `impact-analysis` | **New.** Blast radius and the right owner for a proposed change |

### Discovery

| Command | Description |
|---|---|
| `asana-help` | **New.** Every command grouped by intent, with examples and your current config |

## Browsable Resources

Expose Asana data as MCP resources that clients can browse directly:

| URI Pattern | Description |
|---|---|
| `asana://workspace/{gid}` | Workspace details, org info, email domains |
| `asana://project/{gid}` | Project details, sections, custom fields, dates |
| `asana://task/{gid}` | Task details, subtasks, custom fields, recent comments |

## Configuration

| Variable | Default | Description |
|---|---|---|
| `ASANA_ACCESS_TOKEN` | **required** | Your [Asana personal access token](https://developers.asana.com/docs/personal-access-token) |
| `ASANA_DEFAULT_WORKSPACE_GID` | — | Default workspace — avoids passing one to every command |
| `ASANA_READ_ONLY_MODE` | `false` | `true` disables and hides all write operations |
| `ASANA_DRY_RUN` | `false` | `true` keeps write tools visible but reports what they *would* do without calling Asana |
| `ASANA_TIMEZONE` | `UTC` | IANA timezone for all "today"/overdue reasoning (e.g. `America/New_York`) |
| `ASANA_MAX_CONCURRENCY` | `8` | Simultaneous Asana API calls (1–16). The only client-side throttle; 429s pause all calls for the server-specified `Retry-After` |
| `ASANA_MAX_REQUESTS_PER_PROMPT` | `80` | Request budget per analytics command (10–500) |
| `ASANA_CACHE_DISABLED` | `false` | `true` bypasses all response caching |
| `ASANA_POINTS_FIELD_GID` | — | Explicit story-points custom field GID |
| `ASANA_POINTS_FIELD_NAME` | `^(story )?points?$\|^estimate$\|^size$` | Regex used to auto-discover the points field |
| `ASANA_SPRINT_LENGTH_DAYS` | `14` | Default period length for velocity |
| `ASANA_BUSINESS_DAYS` | `1,2,3,4,5` | Working days (0 = Sunday) |

Bad or missing config never throws — every value degrades to its default. Empty values count as unset.

> **Set `ASANA_TIMEZONE`.** The default of UTC means a user in UTC-8 at 5pm gets tomorrow's date, and tasks get flagged overdue a day early.

## Safety Modes

**Read-only** (`ASANA_READ_ONLY_MODE=true`) — hides all 61 write tools and 7 write commands. For safe exploration, shared environments, and audit/reporting use.

**Dry run** (`ASANA_DRY_RUN=true`) — write tools stay *visible* so the model can plan a complete sequence, but each returns `"would have created task X"` instead of calling Asana. Use this to rehearse a bulk operation before committing to it.

**Tool annotations** — every tool reports `readOnlyHint`, `destructiveHint`, and `idempotentHint`, so clients can auto-approve safe reads while prompting for confirmation on the 16 genuinely destructive operations.

## How the analytics stay honest

Asana's task search endpoint returns at most 100 results and **supports no pagination**. A naive "what did Alice do in 6 months" query returns an arbitrary 100 tasks and reports it as complete.

This server solves that with **adaptive time-window bisection**: the range is split into buckets, and any bucket that saturates at 100 is recursively halved until it fits or hits a floor. Results are deduplicated by GID.

Critically, every command using this reports its own coverage:

> *Based on 340 tasks across 7 windows (28 requests). Complete.*

or

> *Based on 512 tasks across 12 windows (40 requests). **INCOMPLETE** — 2 windows hit the 100-result cap; counts are a lower bound.*

The same principle applies throughout: `flow-report` states its sample size versus project size, `contributions` ships methodology caveats with the data, and `sprint-capacity` suppresses point velocity entirely when fewer than 50% of tasks have points set — because low-coverage point velocity looks authoritative while measuring an arbitrary subset.

## Roadmap

What's coming next:

- **Elicitation** — Structured confirmation dialogs for bulk writes (currently prose-based preview + confirm)
- **Structured output** — `outputSchema` on read tools so clients render tables instead of JSON

## Full Tool Reference

<!-- tools:start -->
124 tools. ✎ = writes to Asana (hidden in read-only mode).

<details>
<summary><strong>History, Flow & Analytics</strong> — 6 tools</summary>

| Tool | Description |
|---|---|
| `asana_get_task_history` | Reconstruct a task's full lifecycle from its Asana activity stream. |
| `asana_get_project_flow_metrics` | Compute delivery-flow statistics for a project by replaying the activity stream of its recently-completed tasks. |
| `asana_get_user_activity` | Summarize what a person did in Asana over a date range: tasks completed, tasks created, optional comment activity, and current open workload. |
| `asana_find_comparable_tasks` | Find completed tasks similar to a target task, to anchor an estimate on real history (reference-class forecasting). |
| `asana_get_velocity` | Compute delivery velocity for a person or project over recent periods. |
| `asana_match_tasks_to_refs` | Resolve code references — branch names, commit subjects, PR titles — to the Asana tasks they refer to. |

</details>

<details>
<summary><strong>Tasks</strong> — 12 tools</summary>

| Tool | Description |
|---|---|
| `asana_search_tasks` | Full-text search for tasks across a workspace with advanced filters. |
| `asana_get_task` | Get full details for a single task by GID. |
| `asana_create_task` ✎ | Create a new task. |
| `asana_update_task` ✎ | Update fields on an existing task. |
| `asana_create_subtask` ✎ | Create a subtask under an existing task. |
| `asana_get_multiple_tasks_by_gid` | Fetch up to 25 tasks by GID in a single call. |
| `asana_add_project_to_task` ✎ | Add an existing task to a project (tasks can belong to multiple projects). |
| `asana_remove_project_from_task` ✎ | Remove a task from a project. |
| `asana_delete_task` ✎ | Permanently delete a task including all its subtasks. |
| `asana_get_subtasks` | List all direct subtasks of a task. |
| `asana_get_tasks_for_project` | List all tasks in a project (direct members only, not subtasks). |
| `asana_get_tasks_for_section` | List all tasks in a specific project section. |

</details>

<details>
<summary><strong>Task Relationships</strong> — 8 tools</summary>

| Tool | Description |
|---|---|
| `asana_add_task_dependencies` ✎ | Mark one or more tasks as dependencies of a given task (i.e. |
| `asana_add_task_dependents` ✎ | Mark one or more tasks as dependents of a given task (i.e. |
| `asana_set_parent_for_task` ✎ | Convert a task into a subtask by assigning it a parent task. |
| `asana_get_task_dependencies` | List the tasks a task is waiting on (its blockers). |
| `asana_get_task_dependents` | List the tasks that are waiting on this task (what it blocks). |
| `asana_remove_task_dependencies` ✎ | Unlink blockers from a task: the task no longer waits on the listed tasks. |
| `asana_remove_task_dependents` ✎ | Unlink dependents from a task: the listed tasks no longer wait on it. |
| `asana_get_projects_for_task` | List every project a task belongs to (a task can be multi-homed in several projects). |

</details>

<details>
<summary><strong>Collaboration, Status Updates & Templates</strong> — 19 tools</summary>

| Tool | Description |
|---|---|
| `asana_add_followers` ✎ | Add followers (collaborators) to a task, project or goal. |
| `asana_remove_followers` ✎ | Remove followers from a task, project or goal. |
| `asana_add_project_members` ✎ | Give users access to a project as members. |
| `asana_remove_project_members` ✎ | Revoke users' membership of a project. |
| `asana_get_project_memberships` | List who has access to a project and at what level (editor, commenter, viewer). |
| `asana_get_status_updates` | List status updates posted on a project, portfolio or goal, newest first. |
| `asana_get_status_update` | Get one status update by GID, including its full text, status and author. |
| `asana_create_status_update` ✎ | Post a status update on a project, portfolio or goal. |
| `asana_delete_status_update` ✎ | Permanently delete a status update. |
| `asana_duplicate_task` ✎ | Copy a task, optionally with its subtasks, notes, assignee, dates, attachments, tags, followers, projects, dependencies or parent. |
| `asana_duplicate_project` ✎ | Copy a project with all its tasks, views and rules. |
| `asana_get_job` | Check an asynchronous date rollup, duplication or template job. |
| `asana_get_project_templates` | List project templates in a workspace or team. |
| `asana_instantiate_project_template` ✎ | Create a new project from a project template. |
| `asana_get_task_templates` | List task templates available in a project. |
| `asana_instantiate_task_template` ✎ | Create a task from a task template. |
| `asana_get_task_by_custom_id` | Fetch a task by its human-readable custom ID (e.g. |
| `asana_get_my_tasks` | List tasks in a user's My Tasks list, exactly as they see it in Asana: everything assigned to them, including tasks outside any project. |
| `asana_search_projects_advanced` | Search projects by text, dates, custom fields, owner, members, team, portfolio or completion. |

</details>

<details>
<summary><strong>Projects</strong> — 7 tools</summary>

| Tool | Description |
|---|---|
| `asana_search_projects` | Search projects by text or advanced filters on paid plans (up to 100 matches). |
| `asana_get_project` | Get project details, including privacy_setting and due_on. |
| `asana_get_project_task_counts` | Get task counts for a project broken down by completion status. |
| `asana_get_project_sections` | List all sections in a project. |
| `asana_create_project` ✎ | Create a new project in a workspace. |
| `asana_update_project` ✎ | Update fields on an existing project. |
| `asana_delete_project` ✎ | Permanently delete a project and all its tasks. |

</details>

<details>
<summary><strong>Date Rollups</strong> — 2 tools</summary>

| Tool | Description |
|---|---|
| `asana_rollup_task` ✎ | Start a job that updates parent start and due dates throughout this task's subtask tree to cover descendant dates. |
| `asana_rollup_project` ✎ | Start a project-wide job that changes parent start and due dates wherever subtasks fall outside their range. |

</details>

<details>
<summary><strong>Project Statuses</strong> — 4 tools</summary>

| Tool | Description |
|---|---|
| `asana_get_project_status` | Get a project status update by GID. |
| `asana_get_project_statuses` | List project status updates, newest first. |
| `asana_create_project_status` ✎ | Publish a project status update to followers. |
| `asana_delete_project_status` ✎ | Permanently delete a project status update. |

</details>

<details>
<summary><strong>Sections</strong> — 6 tools</summary>

| Tool | Description |
|---|---|
| `asana_get_section` | Get details for a single section by GID. |
| `asana_create_section` ✎ | Create a new section in a project. |
| `asana_update_section` ✎ | Rename an existing section. |
| `asana_delete_section` ✎ | Delete a section from a project. |
| `asana_move_section` ✎ | Reorder a section within a project by moving it before or after another section. |
| `asana_add_task_to_section` ✎ | Move a task into a specific section within a project. |

</details>

<details>
<summary><strong>Tags</strong> — 9 tools</summary>

| Tool | Description |
|---|---|
| `asana_get_tag` | Get full details for a single tag by GID. |
| `asana_get_tags_for_task` | List all tags currently applied to a task. |
| `asana_get_tags_for_workspace` | List all tags in a workspace. |
| `asana_update_tag` ✎ | Update the name, color, or notes of an existing tag. |
| `asana_delete_tag` ✎ | Permanently delete a tag from the workspace. |
| `asana_get_tasks_for_tag` | List all tasks that have a specific tag applied. |
| `asana_create_tag_for_workspace` ✎ | Create a new tag in a workspace. |
| `asana_add_tag_to_task` ✎ | Apply a tag to a task. |
| `asana_remove_tag_from_task` ✎ | Remove a tag from a task (does not delete the tag itself). |

</details>

<details>
<summary><strong>Custom Fields & Types</strong> — 8 tools</summary>

| Tool | Description |
|---|---|
| `asana_get_custom_types` | List custom types and their status options for a project or workspace. |
| `asana_get_custom_fields_for_workspace` | List all custom field definitions in a workspace. |
| `asana_get_custom_field` | Get full details for a custom field by GID. |
| `asana_create_custom_field` ✎ | Create a new custom field in a workspace. |
| `asana_update_custom_field` ✎ | Update a custom field's name, description, or settings. |
| `asana_delete_custom_field` ✎ | Permanently delete a custom field from the workspace. |
| `asana_create_enum_option` ✎ | Add a new option to an enum or multi_enum custom field. |
| `asana_update_enum_option` ✎ | Update an enum option's name, color, or enabled status. |

</details>

<details>
<summary><strong>Portfolios</strong> — 8 tools</summary>

| Tool | Description |
|---|---|
| `asana_get_portfolio` | Get full details for a portfolio by GID. |
| `asana_get_portfolios` | List portfolios. |
| `asana_create_portfolio` ✎ | Create a new portfolio in a workspace. |
| `asana_update_portfolio` ✎ | Update the name, color, or public visibility of a portfolio. |
| `asana_delete_portfolio` ✎ | Permanently delete a portfolio. |
| `asana_get_portfolio_items` | List all projects in a portfolio. |
| `asana_add_portfolio_item` ✎ | Add a project to a portfolio. |
| `asana_remove_portfolio_item` ✎ | Remove a project from a portfolio. |

</details>

<details>
<summary><strong>Goals</strong> — 11 tools</summary>

| Tool | Description |
|---|---|
| `asana_get_goal` | Get full details for a goal by GID. |
| `asana_get_goals` | List goals in a workspace. |
| `asana_create_goal` ✎ | Create a new goal in a workspace. |
| `asana_update_goal` ✎ | Update fields on an existing goal. |
| `asana_delete_goal` ✎ | Permanently delete a goal. |
| `asana_get_goal_relationships` | List what supports a goal: sub-goals, projects, portfolios and tasks, with each one's contribution weight. |
| `asana_get_parent_goals` | List the goals that this goal supports (one level up the goal tree). |
| `asana_add_supporting_relationship` ✎ | Link a sub-goal, project, portfolio or task as supporting a goal, optionally weighting its contribution to the goal's progress. |
| `asana_remove_supporting_relationship` ✎ | Unlink a supporting resource from a goal. |
| `asana_set_goal_metric` ✎ | Define how a goal is measured: a numeric target with an initial value, unit (none, percentage, currency) and precision. |
| `asana_set_goal_progress` ✎ | Update a goal's current metric value (its progress). |

</details>

<details>
<summary><strong>Time Tracking & Periods</strong> — 8 tools</summary>

| Tool | Description |
|---|---|
| `asana_get_time_periods` | List all time periods in a workspace (fiscal years, halves, and quarters). |
| `asana_get_time_period` | Get full details for a single time period by GID. |
| `asana_get_time_tracking_categories` | List time tracking categories in a workspace for use on time entries. |
| `asana_get_time_tracking_entries` | List time entries on a task, optionally filtering by the dates worked. |
| `asana_create_time_tracking_entry` ✎ | Log time spent on a task. |
| `asana_get_time_tracking_entry` | Get a single time entry. |
| `asana_update_time_tracking_entry` ✎ | Change the duration, date, attribution, description, category or billing status of a time entry. |
| `asana_delete_time_tracking_entry` ✎ | Permanently delete a time tracking entry from a task. |

</details>

<details>
<summary><strong>Comments & Stories</strong> — 4 tools</summary>

| Tool | Description |
|---|---|
| `asana_get_task_stories` | List task comments and system activity, oldest first by default. |
| `asana_create_task_story` ✎ | Add a comment to a task. |
| `asana_update_story` ✎ | Edit a comment's text, pin or unpin it, or add/remove your emoji reaction. |
| `asana_delete_story` ✎ | Permanently delete a comment you wrote. |

</details>

<details>
<summary><strong>Attachments</strong> — 4 tools</summary>

| Tool | Description |
|---|---|
| `asana_get_attachments_for_object` | List all attachments on a task or project. |
| `asana_get_attachment` | Get full details for a single attachment by GID. |
| `asana_delete_attachment` ✎ | Delete an attachment from a task or project. |
| `asana_create_attachment_for_object` ✎ | Attach an external URL link to a task or project. |

</details>

<details>
<summary><strong>Users</strong> — 2 tools</summary>

| Tool | Description |
|---|---|
| `asana_get_user` | Get details for an Asana user by GID, email address, or `'me'` (current user). |
| `asana_get_users_for_workspace` | List users in a workspace, paginated by user ID. |

</details>

<details>
<summary><strong>Teams</strong> — 4 tools</summary>

| Tool | Description |
|---|---|
| `asana_get_team` | Get details for a team by GID. |
| `asana_get_teams_for_workspace` | List all teams in a workspace. |
| `asana_get_team_projects` | List the projects owned by a team. |
| `asana_get_team_users` | List the members of a team. |

</details>

<details>
<summary><strong>Typeahead</strong> — 1 tool</summary>

| Tool | Description |
|---|---|
| `asana_typeahead` | Search for Asana objects (tasks, projects, users, tags, teams, portfolios, goals) by partial name. |

</details>

<details>
<summary><strong>Workspaces</strong> — 1 tool</summary>

| Tool | Description |
|---|---|
| `asana_list_workspaces` | List all Asana workspaces accessible to the current token. |

</details>
<!-- tools:end -->

## Security

This server holds an Asana personal access token with your full permissions. It writes nothing to disk, talks only to `app.asana.com`, and never logs credentials.

That last point takes active effort. The server talks to Asana through its own minimal `fetch` client, whose errors never carry the request; on top of that, HTTP client errors in general can embed the `Authorization: Bearer <token>` header (the official Asana SDK did), so a naive `console.error(err)` would leak your token into terminal scrollback and client logs. All error output is routed through a redacting summariser, and CI fails if any code path passes a raw error to `console.*`.

See [SECURITY.md](SECURITY.md) for the full threat model and reporting process.

## Requirements

- **Node.js 22 or newer.** CI tests against 22 (Maintenance LTS), 24 (Active LTS), and 26 (Current). Node 24 is recommended — 22 leaves maintenance in April 2027.
- An [Asana personal access token](https://developers.asana.com/docs/personal-access-token)

## Contributing

```bash
git clone https://github.com/BLZvi/asana-mcp-server.git
cd asana-mcp-server
npm install
npm run verify   # lint, typecheck, tests, logging guard, build, smoke test
```

Then `npm run dev` to run from source, or `npm run inspector` for interactive testing.

See [CONTRIBUTING.md](CONTRIBUTING.md) — it documents four rules that are enforced in CI (never log raw errors, never hide incomplete coverage, never parse story text, always preview before writing).

## License

MIT
