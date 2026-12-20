import { Fragment } from "react";

/**
 * Inline markdown as the docs write it in table cells: `code`, **bold** and
 * [links](…). Links show their text only; the files they name are in the repository.
 */
export function Inline({ text }: { text: string }) {
  const parts = text.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").split(/(`[^`]+`)/);
  return (
    <>
      {parts.map((part, i) =>
        part.startsWith("`") && part.endsWith("`") && part.length > 1 ? (
          <code key={i}>{part.slice(1, -1)}</code>
        ) : (
          <Fragment key={i}>{part.replace(/\*\*([^*]+)\*\*/g, "$1")}</Fragment>
        ),
      )}
    </>
  );
}
