---
name: standup
description: Daily Asana triage and standup report for the current user - what got done since the last working day, what is due or overdue today, and what is blocked. Use when the user asks for their standup, daily update, "what's on my plate", "what should I work on today", morning triage, or a review of their overdue Asana tasks.
allowed-tools: mcp__plugin_asana_asana__asana_get_user mcp__plugin_asana_asana__asana_get_user_activity mcp__plugin_asana_asana__asana_search_tasks mcp__plugin_asana_asana__asana_get_multiple_tasks_by_gid
---

# Daily standup and triage

Settings: timezone `${user_config.timezone}`, default workspace `${user_config.default_workspace_gid}` (empty means none), read-only `${user_config.read_only}`, dry-run `${user_config.dry_run}`.

Goal: a standup the user can paste, in 4 tool calls, then an optional triage pass.

## 1. Identify the user (1 call)

`asana_get_user` with `user_gid: "me"`, `opt_fields: "gid,name,workspaces.name"`.
- Keep the user GID; search filters need GIDs, not `me`.
- Workspace: use the default above if set. Otherwise, with exactly one workspace, use it; with several, ask once.

## 2. Gather (3 calls, run in parallel)

"Last working day" = yesterday, or Friday when today is Monday. "Today" = today's date in the timezone above.

1. Done: `asana_get_user_activity` with `user: "me"`, `from: <last working day>`, `include: "completed"`, `depth: "detailed"`. It uses windowed search, so it is never cut off at 100 results. Do not rebuild this with `asana_search_tasks`.
2. Open and due soon: `asana_search_tasks` with `assignee_any: <gid>`, `completed: false`, `due_on_before: <today + 2 days>`, `sort_by: "due_date"`, `sort_ascending: true`, `opt_fields: "name,due_on,permalink_url,projects.name,memberships.section.name,num_subtasks"`.
3. Blocked: `asana_search_tasks` with `assignee_any: <gid>`, `completed: false`, `is_blocked: true`, `opt_fields: "name,due_on,permalink_url,dependencies.name,dependencies.assignee.name,dependencies.completed"`.

Only call `asana_get_multiple_tasks_by_gid` (up to 25 GIDs per call) when you need a field the searches did not return. Never call `asana_get_task` in a loop.

## 3. Report

```
**Yesterday** - <n> completed
- <task> (<project>)
**Today**
- [overdue Nd] <task> - due <date>
- <task> - due today
**Blocked**
- <task> - waiting on <dependency> (<owner>)
```

Rules:
- Link every task name to its `permalink_url`.
- Put overdue items first, oldest first, and show the days overdue.
- Cap each section at 7 items and add "+N more".
- If activity coverage says the data is incomplete, say so in one line.
- No commentary beyond the report unless something looks wrong, such as 10 or more overdue tasks or a task overdue for more than 30 days.

## 4. Optional triage (only if the user asks, or more than 3 items are overdue)

For each overdue task, propose one action: **do today**, **reschedule to <date>**, **reassign to <person>**, or **close (no longer needed)**. Show the proposals as one table and wait for confirmation. Do not write anything until the user confirms.

After confirmation:
- Reschedule or close: `asana_update_task` (`due_on` or `completed: true`).
- Reassign: look up the person with `asana_typeahead` (`resource_type: "user"`), then `asana_update_task` with `assignee`.
- If write tools are missing, read-only mode is on: output the change list for the user to apply by hand.
- If a response contains `dry_run: true`, report what would have changed and say that nothing was written.
