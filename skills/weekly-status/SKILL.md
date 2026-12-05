---
name: weekly-status
description: Write a weekly status update from Asana data - for a project (shipped, in progress, risks, next week, with a green/yellow/red call, optionally posted as an Asana project status) or for a person (what I or a teammate did this week or month). Use when the user asks for a status update, weekly report, stakeholder update, "what did we ship", "what did I do this week", a brag doc, or to post a project status in Asana.
allowed-tools: mcp__plugin_asana_asana__asana_typeahead mcp__plugin_asana_asana__asana_get_user_activity mcp__plugin_asana_asana__asana_search_tasks mcp__plugin_asana_asana__asana_get_status_updates mcp__plugin_asana_asana__asana_get_project_task_counts mcp__plugin_asana_asana__asana_get_multiple_tasks_by_gid
---

# Weekly status update

Settings: timezone `${user_config.timezone}`, default workspace `${user_config.default_workspace_gid}` (empty means none), read-only `${user_config.read_only}`, dry-run `${user_config.dry_run}`.

Period: the last 7 days ending today in the timezone above, unless the user names another range. Decide first whether this is a **project** update or a **person** update.

## Project update

### Gather (resolve once, then run 5 calls in parallel)

Resolve the project with `asana_typeahead` (`resource_type: "project"`), unless the user gave a URL or GID.

1. Shipped: `asana_search_tasks` with `projects_any: <gid>`, `completed: true`, `completed_on_after: <from>`, `sort_by: "completed_at"`, `opt_fields: "name,completed_at,assignee.name,permalink_url,memberships.section.name"`.
2. In progress and due soon: `asana_search_tasks` with `projects_any`, `completed: false`, `due_on_before: <today + 7 days>`, `sort_by: "due_date"`, `sort_ascending: true`, same `opt_fields` plus `due_on`.
3. Blocked or overdue: `asana_search_tasks` with `projects_any`, `completed: false`, `is_blocked: true`, `opt_fields: "name,assignee.name,due_on,dependencies.name,permalink_url"`. Count overdue items from call 2 (`due_on` before today).
4. `asana_get_project_task_counts` with `opt_fields: "num_tasks,num_completed_tasks,num_incomplete_milestones"`.
5. `asana_get_status_updates` with `parent: <project gid>`, `limit: 1`, `opt_fields: "title,status_type,text,created_at"`, to keep continuity with last week.

Search caps at 100 results. If the shipped list hits 100, switch to `asana_get_user_activity` per contributor with `project_filter: <gid>`, which uses windowed search and is not capped.

### Draft

```
**<Project> - week of <date>: <GREEN|YELLOW|RED>**
<one-sentence headline: the most important thing that changed>
Shipped (<n>): <5-8 most meaningful, linked; group trivial ones as "+N smaller items">
In progress / next week: <top items with owner and due date>
Risks and blockers: <each with impact and the ask; "None" is allowed>
Progress: <done>/<total> tasks; <n> milestones open
```

Status: `off_track` if anything critical is blocked with no plan or a milestone was missed; `at_risk` if items are overdue or blocked but have a plan; otherwise `on_track`. If the status differs from last week's, say why in the headline. Write for stakeholders: outcomes, not task IDs or process.

### Post (optional; confirm first)

Show the final text, then call `asana_create_status_update` with `parent: <project gid>`, `title` (the headline), `status_type` (`on_track`, `at_risk` or `off_track`) and `text`. It notifies every project follower. In read-only mode, give the text for the user to paste. If a response contains `dry_run: true`, say nothing was posted.

## Person update

1. `asana_get_user_activity` with `user` set to `"me"` or the name or email given (it resolves them), `from`, `to`, `include: "completed,created,open_now"`, and `depth: "detailed"`. Add `commented` only when the user asks; it costs one request per task.
2. Group `completed.tasks` by project and turn them into 3-6 outcome bullets. Add `openNow` (open and overdue counts) as "carrying into next week". Use `points` if present.
3. Always pass on the caveats returned in `caveats`, in one short line. Credit goes to the current assignee, not necessarily whoever did the work, and any incomplete-coverage warning must be shown.
4. Never compare people or rank a team from these numbers.

Related MCP prompts: `status-update`, `weekly-review`, `contributions`, `project-summary`.
