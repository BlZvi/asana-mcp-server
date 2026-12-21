import type { AsanaObject } from "../asana-client-wrapper.js";

// The API returns the newest comments first. Number them in reading order
// so the prompt can link each reply to its parent without exposing long IDs.
export function formatComments(
  newestFirst: AsanaObject[],
  taskId: string,
  maxLength?: number,
) {
  const comments = [...newestFirst].reverse();
  const numbers = new Map(
    comments.map((story, i) => [story.comment_gid, i + 1]),
  );
  return (
    comments
      .map((story, i) => {
        const anchor = story.anchor_gid;
        let label = `#${i + 1}`;
        if (anchor && anchor !== taskId) {
          const parent = numbers.get(anchor);
          label += parent
            ? ` reply to #${parent}`
            : " reply to an earlier comment";
        }
        const text = story.text ?? "";
        const excerpt =
          maxLength && text.length > maxLength
            ? `${text.slice(0, maxLength)}...`
            : text;
        return `  [${label} | ${new Date(story.created_at).toLocaleString()}] ${story.created_by?.name ?? "Unknown"}: ${excerpt}`;
      })
      .join("\n\n") || "  No comments"
  );
}
