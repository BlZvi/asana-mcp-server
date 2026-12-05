---
name: sprint-planning
description: Plan an Asana sprint from measured capacity - velocity range, backlog candidates, per-person load, estimates anchored on comparable past tasks, then commit the chosen tasks to the sprint section. Use when the user asks to plan a sprint or iteration, "how much can we take on", sprint capacity, velocity, what fits in the next two weeks, or to estimate or size backlog tasks.
allowed-tools: mcp__plugin_asana_asana__asana_typeahead mcp__plugin_asana_asana__asana_get_velocity mcp__plugin_asana_asana__asana_get_project_sections mcp__plugin_asana_asana__asana_get_tasks_for_section mcp__plugin_asana_asana__asana_search_tasks mcp__plugin_asana_asana__asana_find_comparable_tasks mcp__plugin_asana_asana__asana_get_multiple_tasks_by_gid
---

# Sprint planning and capacity

Settings: timezone `${user_config.timezone}`, default workspace `${user_config.default_workspace_gid}` (empty means none), read-only `${user_config.read_only}`, dry-run `${user_config.dry_run}`.

Core rule: commit to a **range** that comes from measured velocity, never from optimism. If the data is thin, say so; do not hide it.

## 1. Inputs (ask once, only for what is missing)

The project (a name is fine), the sprint length (the server default comes from `ASANA_SPRINT_LENGTH_DAYS`, 14 days unless set), the team members, and known days off or holidays in the sprint.

## 2. Capacity (1-2 calls)

- Resolve the project once: `asana_typeahead` with `resource_type: "project"`, `query: <name>`. Reuse the GID from here on.
- `asana_get_velocity` with `scope: "project"`, `scope_id: <project gid>`, `periods: 6`, and `period_days` set to the sprint length. Pass past holidays in `exclude_dates`.
- Read `summary.suppressedReason` and `recommendation`:
  - Point velocity is shown only when at least 50% of completed tasks had points. Otherwise the unit is tasks; plan in tasks and say why.
  - Use `recommendation.commitRange` as the base range and report `confidence`.
  - Mention any `outlierPeriods` (bulk closes) that were excluded.
- Adjust for availability: range x (available person-days / normal person-days). Show the math in one line.
- Per-person view, only if asked: run `asana_get_velocity` with `scope: "user"` for each member, in parallel.

The story-points field is found automatically. It can be pinned with `ASANA_POINTS_FIELD_GID` or `ASANA_POINTS_FIELD_NAME` in the server environment. If `pointsField` is null, plan in task counts.

## 3. Candidates (2-3 calls)

- `asana_get_project_sections` with `project_id`, to find the Backlog, Ready and current Sprint sections.
- `asana_get_tasks_for_section` on Backlog or Ready, with `opt_fields: "name,assignee.name,due_on,custom_fields.name,custom_fields.display_value,custom_fields.number_value,dependencies.completed,permalink_url"`.
- Carry-over: `asana_search_tasks` with `projects_any: <gid>`, `sections_any: <current sprint section gid>`, `completed: false`. Carry-over goes first and counts against capacity.

Order the candidates: carry-over, then hard due dates inside the sprint, then tasks that block others, then backlog order. Leave out tasks whose dependencies are not complete.

## 4. Estimate the unsized (bounded)

For each candidate with no points, up to 8 tasks, call `asana_find_comparable_tasks` with `task: <gid>` and `limit: 10`. Estimate from the comparables' median points, and flag the estimate when their cycle times are much longer than the points suggest. Leave the rest as "unsized" and count each as the median size.

## 5. Proposal (required before any write)

```
Capacity: <low>-<high> <points|tasks> (confidence <x>; basis: <basis>)
Commit (fits <low>): <list with size and owner>
Stretch (up to <high>): <list>
Not this sprint: <top 5 with reason>
Per-person load: <name: size / share>  (flag anyone over 40% of total)
Risks: unsized items, single-owner bottlenecks, external dependencies
```

Ask the user to confirm or adjust.

## 6. Commit (after confirmation)

- Move each committed task: `asana_add_task_to_section` with `section_gid` set to the sprint section. If the project has no sprint section, offer `asana_create_section` first.
- Fill in missing owners or due dates with `asana_update_task`, only where the user agreed.
- Read-only mode: output the final plan as a checklist instead. If a response contains `dry_run: true`, report it as a simulation.
- Offer a project status post through the weekly-status skill.

The server also ships `sprint-capacity` and `sprint-planning` MCP prompts, which pre-fetch the same data as one-shot reports.
