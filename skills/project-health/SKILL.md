---
name: project-health
description: Evidence-based health and risk report for an Asana project - progress, overdue and stale work, blocked chains, workload concentration, flow bottlenecks (cycle time, section dwell, reschedules), and a red/yellow/green call. Use when the user asks "how is <project> doing", "is this project on track", project risks, bottlenecks, "where does work get stuck", delivery speed, or wants a health check before a review or launch.
allowed-tools: mcp__plugin_asana_asana__asana_typeahead mcp__plugin_asana_asana__asana_get_project mcp__plugin_asana_asana__asana_get_project_task_counts mcp__plugin_asana_asana__asana_search_tasks mcp__plugin_asana_asana__asana_get_project_flow_metrics mcp__plugin_asana_asana__asana_get_status_updates mcp__plugin_asana_asana__asana_get_multiple_tasks_by_gid
---

# Project health and risk report

Settings: timezone `${user_config.timezone}`, default workspace `${user_config.default_workspace_gid}` (empty means none).

This skill is read-only. Every claim in the report must point to a number or a task link from the calls below.

## 1. Resolve (1 call)

`asana_typeahead` with `resource_type: "project"` and `query: <name>`. If several match, ask. Skip this when the user gave a URL or GID.

## 2. Snapshot (run all 6 in parallel)

1. `asana_get_project` with `project_id` and `opt_fields: "name,due_on,start_on,owner.name,team.name,permalink_url,current_status_update.title,current_status_update.status_type"`.
2. `asana_get_project_task_counts` with `opt_fields: "num_tasks,num_completed_tasks,num_incomplete_tasks,num_milestones,num_incomplete_milestones"` (without `opt_fields` it returns nothing).
3. Overdue: `asana_search_tasks` with `projects_any: <gid>`, `completed: false`, `due_on_before: <today>`, `sort_by: "due_date"`, `sort_ascending: true`, `opt_fields: "name,due_on,assignee.name,memberships.section.name,permalink_url"`.
4. Stale: `asana_search_tasks` with `projects_any: <gid>`, `completed: false`, `modified_on_before: <today - 14 days>`, with the same `opt_fields`.
5. Blocked: `asana_search_tasks` with `projects_any: <gid>`, `completed: false`, `is_blocked: true`, `opt_fields: "name,assignee.name,due_on,dependencies.name,dependencies.assignee.name,dependencies.due_on,permalink_url"`.
6. `asana_get_status_updates` with `parent: <project gid>`, `limit: 3`, `opt_fields: "title,status_type,text,created_at,author.name"`, to compare what was reported with what the data shows.

Search returns at most 100 results. If a list hits 100, say "100+" and do not present it as complete.

## 3. Flow (1 call, the expensive one)

`asana_get_project_flow_metrics` with `project: <gid>` and `max_tasks: 30`. Use 50 only when the user wants a thorough review. Each sampled task costs one API request, and the response states how much was actually sampled (`sampled`). Report that coverage.

Use from it: `cycleTime` p50 and p85, `sectionBottlenecks` (the worst section first), `reschedule.pctOfTasks` and `medianSlipDays`, `throughputByWeek` (is it trending down?), and `worstOffenders`.

## 4. Assess

Workload: group the open tasks you already fetched by assignee. Flag anyone holding more than 40% of overdue work, and count unassigned overdue tasks.

Rating, using whichever rule fires first:
- **Red**: the project due date has passed or is within 7 days with more than 25% of tasks open; or more than 20% of open tasks are overdue; or throughput fell more than 50% over the last 4 weeks.
- **Yellow**: any overdue milestone; more than 10% overdue; one section's p50 dwell is more than 2x the next worst; more than 30% of tasks rescheduled; or the latest status is green while the data says otherwise.
- **Green**: none of the above.

## 5. Report

```
## <Project> - <RED|YELLOW|GREEN>
<done>/<total> tasks (<pct>%), <open milestones> milestones open; due <date>
Last status: "<title>" (<status_type>, <date>) - <consistent with data | contradicted by data>

### Top risks (3 at most, worst first)
1. <risk> - evidence: <numbers and task links> - owner: <who> - suggested action
### Flow
Cycle time p50 <x>d / p85 <y>d; bottleneck: <section> (p50 <z>d); <pct>% rescheduled, median slip <n>d (sampled <a>/<b>)
### Needs attention
- Overdue (<n>): <5 oldest, linked>
- Blocked (<n>): <task> waiting on <dependency> (<owner>)
- Stale >14d (<n>): <top 5>
```

Keep it on one screen. To share it, hand off to the weekly-status skill, which can post an Asana status update after confirmation.

Related MCP prompts that pre-fetch similar data: `project-risks`, `flow-report`, `stale-tasks`, `team-workload`, `overdue-triage`.
