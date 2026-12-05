import { z } from "zod";
import type { AsanaClientWrapper } from "../asana-client-wrapper.js";
import { resolveWorkspace } from "../config.js";
import { extractGid } from "../lib/resolve.js";
import { jsonResponse } from "./helpers.js";
import type { ToolEntry } from "./types.js";

/** `#1234` or `ASANA-1234` style references used in branch/commit conventions. */
const SHORT_REF_RE = /(?:^|[^\w])(?:#|ASANA[-_])(\d{4,})/i;

export type RefMatch = {
  ref: string;
  taskGid: string;
  taskName: string | null;
  permalink_url: string | null;
  matchedVia: "gid" | "url" | "shortref" | "name";
};

export type MatchRefsResult = {
  matched: RefMatch[];
  unmatched: string[];
  notes: string[];
};

/**
 * Resolve free-form code references (branch names, commit subjects, PR titles)
 * to Asana tasks.
 *
 * Fuzzy name matching is deliberately conservative: it only accepts a typeahead
 * hit when exactly one candidate comes back. Auto-linking a commit to the wrong
 * task is worse than leaving it unmatched, because the mistake is invisible
 * downstream.
 */
export async function matchRefsToTasks(
  client: AsanaClientWrapper,
  refs: string[],
  workspaceGid: string,
): Promise<MatchRefsResult> {
  // Shared promise cache: concurrent refs naming the same GID cost one request.
  const seen = new Map<string, Promise<TaskMeta>>();
  const lookup = (gid: string): Promise<TaskMeta> => {
    let pending = seen.get(gid);
    if (!pending) {
      pending = client
        .getTask(gid, { opt_fields: "name,permalink_url" })
        .then((t) => ({ name: t?.name ?? null, url: t?.permalink_url ?? null }))
        .catch(() => ({ name: null, url: null }));
      seen.set(gid, pending);
    }
    return pending;
  };

  // Refs are independent; resolve them concurrently (the client's limiter
  // bounds in-flight requests) and keep input order in the output.
  const outcomes = await Promise.all(
    refs
      .map((ref) => ref.trim())
      .filter((ref) => ref !== "")
      .map((ref) => resolveRef(client, ref, workspaceGid, lookup)),
  );

  const result: MatchRefsResult = { matched: [], unmatched: [], notes: [] };
  for (const outcome of outcomes) {
    if (outcome.match) result.matched.push(outcome.match);
    else result.unmatched.push(outcome.ref);
    if (outcome.note) result.notes.push(outcome.note);
  }
  return result;
}

type TaskMeta = { name: string | null; url: string | null };

async function resolveRef(
  client: AsanaClientWrapper,
  ref: string,
  workspaceGid: string,
  lookup: (gid: string) => Promise<TaskMeta>,
): Promise<{ ref: string; match?: RefMatch; note?: string }> {
  // 1. A bare GID or full Asana URL embedded anywhere in the string.
  const direct = extractGid(ref);
  if (direct) {
    const meta = await lookup(direct);
    return {
      ref,
      match: {
        ref,
        taskGid: direct,
        taskName: meta.name,
        permalink_url: meta.url,
        matchedVia: /^\d{6,}$/.test(ref) ? "gid" : "url",
      },
    };
  }

  // 2. Short-form conventions.
  const short = SHORT_REF_RE.exec(ref);
  if (short) {
    const candidate = short[1];
    const meta = await lookup(candidate);
    if (meta.name !== null) {
      return {
        ref,
        match: {
          ref,
          taskGid: candidate,
          taskName: meta.name,
          permalink_url: meta.url,
          matchedVia: "shortref",
        },
      };
    }
  }

  // 3. Fuzzy name match — single unambiguous hit only.
  const cleaned = ref
    .replace(
      /^(feat|fix|chore|docs|refactor|test|perf|build|ci)(\([^)]*\))?:\s*/i,
      "",
    )
    .replace(/^(feature|bugfix|hotfix|release)\//i, "")
    .replace(/[-_]+/g, " ")
    .trim();
  if (cleaned.length < 4) return { ref };

  try {
    const hits = await client.typeaheadForWorkspace(workspaceGid, "task", {
      query: cleaned,
      count: 5,
      opt_fields: "gid,name,permalink_url",
    });
    if (hits.length === 1) {
      return {
        ref,
        match: {
          ref,
          taskGid: hits[0].gid,
          taskName: hits[0].name ?? null,
          permalink_url: hits[0].permalink_url ?? null,
          matchedVia: "name",
        },
      };
    }
    if (hits.length > 1) {
      return {
        ref,
        note: `"${ref}" matched ${hits.length} tasks by name — left unmatched to avoid a wrong link.`,
      };
    }
  } catch {
    // Typeahead failure is non-fatal; the ref simply stays unmatched.
  }
  return { ref };
}

export const codeTools: ToolEntry[] = [
  {
    readOnly: true,
    name: "asana_match_tasks_to_refs",
    description:
      "Resolve code references — branch names, commit subjects, PR titles — to the Asana tasks they refer to. Recognizes bare GIDs, Asana URLs, `#1234` / `ASANA-1234` conventions, and falls back to a conservative fuzzy name match that only accepts a single unambiguous hit. Use this to connect repository history to Asana work, e.g. to find which tasks have no code behind them or which commits have no tracked task.",
    inputSchema: {
      refs: z
        .string()
        .describe(
          "Newline- or comma-separated code references to resolve. Typically the output of `git log --oneline`, `git branch --list`, or a list of PR titles.",
        ),
      workspace: z
        .string()
        .optional()
        .describe(
          "Workspace GID to resolve names in. Can be omitted if ASANA_DEFAULT_WORKSPACE_GID is set.",
        ),
    },
    handler: async (client, args) => {
      const workspaceGid = resolveWorkspace(args?.workspace);
      const raw = String(args?.refs ?? "");
      const refs = raw
        .split(/[\n,]+/)
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 200);

      if (refs.length === 0) {
        return jsonResponse({
          matched: [],
          unmatched: [],
          notes: ["No references were provided."],
        });
      }

      const result = await matchRefsToTasks(client, refs, workspaceGid);
      return jsonResponse(result);
    },
  },
];
