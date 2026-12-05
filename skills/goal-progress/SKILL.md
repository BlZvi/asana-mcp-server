---
name: goal-progress
description: Track and update Asana goals (OKRs) - pace versus time elapsed, what supports each goal, goals whose declared status contradicts their numbers, then update metrics and post goal status updates. Use when the user asks how we are tracking against goals, OKRs or objectives, which goals are behind, to update a goal's progress or metric, to link a project to a goal, or to post a goal check-in.
allowed-tools: mcp__plugin_asana_asana__asana_get_goals mcp__plugin_asana_asana__asana_get_goal mcp__plugin_asana_asana__asana_get_goal_relationships mcp__plugin_asana_asana__asana_get_parent_goals mcp__plugin_asana_asana__asana_get_status_updates mcp__plugin_asana_asana__asana_get_time_periods mcp__plugin_asana_asana__asana_typeahead
---

# Goal progress

Settings: timezone `${user_config.timezone}`, default workspace `${user_config.default_workspace_gid}` (empty means none), read-only `${user_config.read_only}`, dry-run `${user_config.dry_run}`.

Core rule: judge **pace**, not percentage. A goal at 50% with 80% of its time gone is behind, whatever its status says.

## 1. Scope (0-1 calls)

- Specific goal named: `asana_typeahead` with `resource_type: "goal"` and the name. More than one hit: show the top 3 with owner and ask.
- A quarter or period named ("Q3"): `asana_get_time_periods`, pick the matching period GID.
- Otherwise: all current goals in the workspace.

## 2. Gather (1 call, plus 1 per goal you drill into, in parallel)

1. `asana_get_goals` with `time_periods` (if scoped), `opt_fields: "name,owner.name,status,due_on,start_on,metric.current_number_value,metric.target_number_value,metric.initial_number_value,metric.unit,metric.current_display_value,current_status_update.status_type,current_status_update.title,permalink_url"`.
2. Only for goals that look behind or whose status contradicts the numbers, in parallel:
   - `asana_get_goal_relationships` with `goal_gid`, `opt_fields: "contribution_weight,supporting_resource.name,supporting_resource.resource_subtype"` to see what drives it.
   - `asana_get_status_updates` with `parent: <goal gid>`, `limit: 2`, `opt_fields: "title,status_type,text,created_at,author.name"` for the owner's narrative.

Do not fetch relationships for every goal; it costs one call each.

## 3. Compute

For each goal with a metric:
- progress = (current - initial) / (target - initial)
- elapsed = (today - start_on) / (due_on - start_on); use the time period's dates when the goal has none
- pace gap = progress - elapsed. Behind when the gap is below -0.15.

Goals with no metric: list them separately as **unmeasurable**. That is a finding, not an error.

## 4. Report

```
**Goals: <n> on pace, <n> behind, <n> unmeasurable**
| Goal | Owner | Progress | Time used | Status | Verdict |
|---|---|---:|---:|---|---|
**Contradictions** - goals marked on track but behind pace (or the reverse), with the numbers
**Behind pace** - for each: what supports it and the likely cause, from relationships and the last update
```

Link every goal to its `permalink_url`. Never rank owners against each other.

## 5. Updates (only when asked; confirm first)

Show every change in one list and wait for confirmation:
- New progress value: `asana_set_goal_progress` with `current_number_value` (percentages are fractions: 0.4 = 40%). If the goal has no metric, `asana_set_goal_metric` first with initial and target values.
- Link work: `asana_add_supporting_relationship` with `supporting_resource` (project, portfolio, sub-goal or task GID) and optional `contribution_weight` (0-1).
- Check-in: `asana_create_status_update` with `parent: <goal gid>`, `status_type` (`on_track`, `at_risk`, `off_track`, `achieved`, `partial`, `missed`, `dropped`), `title` and `text`. It notifies every goal follower.

If write tools are missing, read-only mode is on: output the change list for the user to apply. If a response contains `dry_run: true`, say nothing was changed.
