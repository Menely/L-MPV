import { memo } from "react";

/**
 * Highlights search query matches inside subtitle cue text.
 */
export const HighlightedText = memo(function HighlightedText({
  text,
  query,
}: {
  text: string;
  query: string;
}) {
  if (!query.trim()) {
    return <>{text}</>;
  }

  const trimmed = query.trim();
  if (!trimmed || !text.toLowerCase().includes(trimmed.toLowerCase())) {
    return <>{text}</>;
  }

  const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp(`(${escaped})`, "gi");
  const parts = text.split(regex);

  return (
    <>
      {parts.map((part, idx) =>
        // split() with a capturing group guarantees: odd indices are matches.
        // regex.test() cannot be used here: with the /g flag it is stateful (lastIndex),
        // which would make highlighting flicker every other token.
        idx % 2 === 1 ? (
          <mark key={idx} className="sub-search-mark">
            {part}
          </mark>
        ) : (
          part
        )
      )}
    </>
  );
});
