---
name: code-to-asana
description: Connect git work to Asana - find the task behind the current branch, commits or PR, post a progress comment with the commit or PR link, mark it done after merge, or audit which commits have no task and which in-progress tasks have no code. Use when the user mentions a branch, commit, PR, merge, release or changelog together with Asana, asks "which task is this branch for", "update the ticket", "link this PR", or "what shipped this week".
allowed-tools: Bash(git branch --show-current) Bash(git log *) Bash(git remote get-url *) mcp__plugin_asana_asana__asana_match_tasks_to_refs mcp__plugin_asana_asana__asana_get_multiple_tasks_by_gid mcp__plugin_asana_asana__asana_search_tasks
---

# Code to Asana linking

Settings: default workspace `${user_config.default_workspace_gid}` (empty means none), read-only `${user_config.read_only}`, dry-run `${user_config.dry_run}`.

## A. Current branch to task, then post an update (the common case)

1. Collect the refs in one shell call:
   `git branch --show-current; git log --format=%s%n%b origin/HEAD..HEAD`
   If `origin/HEAD` does not exist, use `git log -20 --format=%s%n%b`. Include the PR title and body when the user gave them.
2. `asana_match_tasks_to_refs` with `refs` set to that output, one ref per line. It recognizes task GIDs, Asana URLs, `#1234` and `ASANA-1234`, and falls back to a name match that only accepts a single unambiguous hit.
   - `matched`: use these.
   - `notes` reporting several matches: show the candidates and ask. Never pick one yourself.
   - Nothing matched: ask for the task, or offer to create one through the capture-tasks skill.
3. Read every matched task in one call: `asana_get_multiple_tasks_by_gid` with `task_ids` and `opt_fields: "name,completed,assignee.name,memberships.project.name,memberships.section.name,permalink_url"`.
4. Draft the comment and show it before posting:
   ```
   <Progress | Ready for review | Merged>: <1-2 line summary of the change>
   Branch: <branch>   PR: <url>   Commits: <short sha + subject, max 5>
   ```
   Build commit and PR links from `git remote get-url origin` when it is a GitHub or GitLab URL.
5. After a yes: `asana_create_task_story` with `task_id` and `text`. For rich formatting use `html_text` wrapped in `<body>...</body>`, using only the tags listed in that tool's description.
6. Only after a merge and only when the user agrees, mark the task complete with `asana_update_task` (`completed: true`), or move it to a Done or QA column with `asana_add_task_to_section` (look up the section with `asana_get_project_sections`).

## B. Audit: commits without tasks, tasks without code

1. `git log --since=<date> --format=%s` (default: 14 days).
2. `asana_match_tasks_to_refs` with all subjects in one call; it takes up to 200 refs.
3. In-progress work in the project: `asana_search_tasks` with `projects_any: <gid>`, `completed: false`, `modified_on_after: <since>`, `opt_fields: "name,assignee.name,memberships.section.name,permalink_url"`.
4. Report three lists: commits with no task (their `unmatched` refs), tasks in active sections with no matching commit, and matched pairs (count only). Do not write anything in this mode.

## C. Release notes and "what shipped"

1. `git log <last-tag>..HEAD --format=%s` (find the tag with `git describe --tags --abbrev=0`).
2. Match the refs, then read the tasks with one `asana_get_multiple_tasks_by_gid` call per 25 GIDs.
3. Group by project or section and write user-facing lines from the task names, not the commit subjects. Link each task.

## Rules

- Batch: one match call and one bulk read, never `asana_get_task` per commit.
- Never post or complete anything without showing the exact change first.
- In read-only mode, output the comment text for the user to paste. If a response contains `dry_run: true`, say nothing was written.

Related MCP prompts: `link-tasks-to-code`, `release-notes`, `estimate-from-code`, `tech-debt-roadmap`, `roadmap-gap-analysis`.
