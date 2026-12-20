import { useEffect, useState } from "react";

/** Rows a long table mounts at first; mounting a thousand rows takes about a second. */
export const PAGE = 200;

/** A row limit that starts at PAGE and goes back to it whenever `reset` changes (a filter, say). */
export function useRowLimit(reset: string): [number, (n: number) => void] {
  const [limit, setLimit] = useState(PAGE);
  useEffect(() => setLimit(PAGE), [reset]);
  return [limit, setLimit];
}

export function ShowMore({ shown, total, noun, onShow }: { shown: number; total: number; noun: string; onShow(limit: number): void }) {
  if (total <= shown) return null;
  return (
    <p className="view-note show-more">
      Showing {shown} of {total} {noun}.{" "}
      <button className="btn small" onClick={() => onShow(shown + PAGE)}>
        Show {Math.min(PAGE, total - shown)} more
      </button>{" "}
      <button className="btn small" onClick={() => onShow(total)}>
        Show all
      </button>
    </p>
  );
}
