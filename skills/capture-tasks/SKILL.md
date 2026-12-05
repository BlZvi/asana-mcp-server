---
name: capture-tasks
description: Turn freeform text (meeting notes, a braindump, a pasted email or Slack thread, a TODO list, review comments) into well-formed Asana tasks with owners, due dates and the right project and section. Use when the user says "add these to Asana", "turn these notes into tasks", "capture this", "make tickets for...", or pastes action items and wants them tracked.
allowed-tools: mcp__plugin_asana_asana__asana_search_projects mcp__plugin_asana_asana__asana_get_project_sections mcp__plugin_asana_asana__asana_typeahead mcp__plugin_asana_asana__asana_search_tasks
---

# Capture notes as Asana tasks

Settings: timezone `${user_config.timezone}`, default workspace `${user_config.default_workspace_gid}` (empty means none), read-only `${user_config.read_only}`, dry-run `${user_config.dry_run}`.

If read-only is `true`, there are no write tools. Do steps 1-3, then give the user the final table to enter by hand.

## 1. Extract (no tool calls)

Pull out every distinct piece of actionable work: explicit todos, decisions that need follow-up, open questions with an owner, and promises made to someone. Skip information that has no action attached.

For each item, draft:
- **Title**: starts with a verb, under 80 characters ("Draft rollout plan for SSO", not "SSO").
- **Notes**: 1-3 sentences of context from the source, so the task still makes sense in a month. Include a quote or link if one was given.
- **Due**: only when the text implies timing. Turn relative dates ("Friday", "next sprint", "EOW") into dates based on today in the timezone above. Never invent a date.
- **Owner**: only when a person is named or clearly implied, including "I'll ..." for the user.
- **Subtasks**: an item with obvious multi-step structure becomes a parent with subtasks. Do not over-split.

## 2. Resolve names to GIDs (batch it)

- Projects: one `asana_search_projects` call with `name_pattern` set to an alternation of every project the notes mention, for example `mobile|billing` (matching is already case-insensitive). If none are mentioned and the user gave no default, ask once where the tasks go.
- Sections: `asana_get_project_sections` once per target project, only when an item belongs in a specific column ("add to Backlog").
- People: one `asana_typeahead` call per distinct name (`resource_type: "user"`, `count: 3`, `opt_fields: "gid,name,email"`). Use `me` for the user. If a name matches more than one person, ask; never guess.
- Duplicates: for each title, run one `asana_search_tasks` with `text: <key words>`, `projects_any: <project gid>`, `completed: false`. Mark close matches as "possible duplicate of <link>" instead of creating them silently.

## 3. Preview (required)

Show one table and stop:

| # | Title | Project / Section | Owner | Due | Notes (short) |

Below it, list possible duplicates, items too vague to act on (with the question that would fix each), and assumptions you made. Ask: "Create these N tasks? (edit, drop, or merge by number)". Do not create anything until the user confirms.

## 4. Create

- Top-level task: `asana_create_task` with `name`, `notes`, `due_on`, `assignee`, and `project_id`. To place it in a section, use `memberships: [{project, section}]` instead of a separate move call.
- Subtask: `asana_create_subtask` with `parent_task_id` set to the GID returned for the parent.
- Dependency between captured items ("after X is done"): `asana_add_task_dependencies` once all items exist.
- Create one task at a time. If one fails, report it and continue with the rest.
- If a response contains `dry_run: true`, nothing was written: say so and show what would have been created.

## 5. Report

List each created task as `<linked title> - <owner>, due <date>`. Then list anything skipped and why.
