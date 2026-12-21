#!/usr/bin/env node
/**
 * Regenerate the README's tool catalog from the built tool entries, so the
 * documented tools, counts and descriptions can never drift from the code.
 *
 *   npm run build && node scripts/gen-tool-docs.mjs          # rewrite README
 *   npm run build && node scripts/gen-tool-docs.mjs --check  # fail if stale
 */
import { readFileSync, writeFileSync } from "node:fs";

const GROUPS = [
  [
    "History, Flow & Analytics",
    ["history-tools", "activity-tools", "estimation-tools", "code-tools"],
  ],
  ["Tasks", ["task-tools"]],
  ["Task Relationships", ["task-relationship-tools"]],
  ["Collaboration, Status Updates & Templates", ["collaboration-tools"]],
  ["Projects", ["project-tools"]],
  ["Date Rollups", ["rollup-tools"]],
  ["Project Statuses", ["project-status-tools"]],
  ["Sections", ["section-tools"]],
  ["Tags", ["tag-tools"]],
  ["Custom Fields & Types", ["custom-field-tools"]],
  ["Portfolios", ["portfolio-tools"]],
  ["Goals", ["goal-tools"]],
  ["Time Tracking & Periods", ["time-tools"]],
  ["Comments & Stories", ["story-tools"]],
  ["Attachments", ["attachment-tools"]],
  ["Users", ["user-tools"]],
  ["Teams", ["team-tools"]],
  ["Typeahead", ["typeahead-tools"]],
  ["Workspaces", ["workspace-tools"]],
];

const START = "<!-- tools:start -->";
const END = "<!-- tools:end -->";

/** First sentence, with table-breaking pipes escaped. */
const summary = (text) =>
  text
    .replace(/\s+/g, " ")
    .match(/^.*?[.!?](?=\s|$)|^.*$/)[0]
    .replace(/\|/g, "\\|");

let total = 0;
const sections = [];
for (const [title, files] of GROUPS) {
  const entries = [];
  for (const file of files) {
    const mod = await import(`../build/tools/${file}.js`);
    for (const value of Object.values(mod)) {
      // Tool lists are the exported arrays of { name, description } entries.
      if (Array.isArray(value) && typeof value[0]?.name === "string") {
        entries.push(...value);
      }
    }
  }
  total += entries.length;
  const rows = entries.map((e) => {
    const flag = e.readOnly ? "" : " ✎";
    return `| \`${e.name}\`${flag} | ${summary(e.description)} |`;
  });
  sections.push(
    [
      "<details>",
      `<summary><strong>${title}</strong> — ${entries.length} tool${entries.length === 1 ? "" : "s"}</summary>`,
      "",
      "| Tool | Description |",
      "|---|---|",
      ...rows,
      "",
      "</details>",
    ].join("\n"),
  );
}

const block = `${START}\n${total} tools. ✎ = writes to Asana (hidden in read-only mode).\n\n${sections.join("\n\n")}\n${END}`;
const readme = readFileSync("README.md", "utf8");
const pattern = new RegExp(`${START}[\\s\\S]*?${END}`);
if (!pattern.test(readme)) {
  console.error(`README.md is missing the ${START} / ${END} markers.`);
  process.exit(1);
}
const next = readme.replace(pattern, block);

if (process.argv.includes("--check")) {
  if (next !== readme) {
    console.error(
      "README tool catalog is stale. Run: npm run build && npm run docs",
    );
    process.exit(1);
  }
  console.log(`README tool catalog is current (${total} tools).`);
} else {
  writeFileSync("README.md", next);
  console.log(`README tool catalog regenerated (${total} tools).`);
}
