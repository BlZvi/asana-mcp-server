---
name: task-deep-dive
description: Explain one Asana task end to end - its full history, where it got stuck, how often it slipped, who has touched it, what blocks it, and what to do next. Use when the user asks "why is this task late", "what happened with <task>", "where is X stuck", "who has worked on this", "catch me up on this ticket", or pastes an Asana task link or name and wants context.
allowed-tools: mcp__plugin_asana_asana__asana_get_task_history mcp__plugin_asana_asana__asana_get_task mcp__plugin_asana_asana__asana_get_multiple_tasks_by_gid mcp__plugin_asana_asana__asana_get_task_stories
---

# Task deep-dive

Settings: timezone `${user_config.timezone}`, read-only `${user_config.read_only}`, dry-run `${user_config.dry_run}`.

Goal: a diagnosis in 2-3 calls. Do not page through stories by hand; the history tool has already parsed them.

## 1. History (1 call)

`asana_get_task_history` with `task` set to whatever the user gave: a URL, a GID, or a name (it resolves names itself). Add `include_subtasks: true` when the task has subtasks or the question is about progress.
- If it returns a list of possible matches, show the top 3 with project and assignee and ask which one. Do not pick one yourself.
- When the task lives in several projects and the user named one, pass `project` so the section timeline uses that board.

## 2. Context (1 call; run it alongside step 1 when the user already gave a URL or GID)

`asana_get_task` with `task_id: <gid>` and `opt_fields: "name,notes,due_on,assignee.name,completed,projects.name,memberships.section.name,dependencies.name,dependencies.completed,dependencies.assignee.name,dependents.name,custom_fields.name,custom_fields.display_value,permalink_url"`.

If there are open dependencies, read them all with one `asana_get_multiple_tasks_by_gid` call (`opt_fields: "name,assignee.name,due_on,completed,permalink_url"`) to see whether they are late too. Never call `asana_get_task` once per dependency.

Only call `asana_get_task_stories` when the user wants the exact wording of comments; `timeline` already contains comment events.

## 3. Diagnose

Read `lifecycle` and `signals` and answer the user's question directly:
- **Where it got stuck**: the section in `sectionTotals` with the most days, and `sectionIntervals` for when. A long stay in a review or QA section points to a review bottleneck (`signals.reviewBound`).
- **Slippage**: `rescheduleCount` and `reschedulePattern` (dates and slip days). Repeated slips (`signals.chronicSlip`) usually mean bad scope or a hidden dependency, not one bad estimate.
- **Ownership**: `assignees` and `reassignmentCount`. Churn (`signals.ownershipChurn`) means nobody owns it.
- **Idle**: `idleDays` since the last activity (`signals.stalled`).
- **Blocked**: open dependencies and their owners and due dates.
- **Cycle and lead time**, when completed: compare with the project's norm only if the user asks (use the project-health skill).

## 4. Output

```
**<task>** (<project> / <section>) - owner <name>, due <date> [overdue Nd]
Verdict: <one sentence: why it is late or where it stands>
Evidence:
- <section> for <N> days (<from> to <to>)
- Rescheduled <N> times: <date1> to <date2> to <date3>
- Owners: <a> to <b> to <c>; idle <N> days
- Blocked by <dependency> (<owner>, due <date>)
Next step: <one concrete action and who should do it>
```

Show dates as dates, not "N days ago" alone. Quote at most 2 short comments, and only when they explain the delay.

## 5. Optional follow-up (confirm first)

Offer at most one of: post a comment that summarizes the blocker and asks the owner for a date (`asana_create_task_story` with `task_id` and `text`); reassign or re-date the task (`asana_update_task`); or link a missing dependency (`asana_add_task_dependencies`). Show the exact text or change, then wait for a yes.

In read-only mode, give the comment text for the user to paste. If a response contains `dry_run: true`, report it as a simulation.
