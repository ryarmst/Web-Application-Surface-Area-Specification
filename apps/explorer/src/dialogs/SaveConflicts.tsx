import { useState } from "react";
import type { WasmsDocument } from "@wasms/core";
import { notify } from "../actions/notice";
import { JsonDiff } from "../components/changes";
import { Dialog, openDialog } from "../components/Dialog";
import { explorerStore, useExplorer } from "../store/explorer";

/** Asks what to do with edits to documents that another program changed in the meantime. */
export function openSaveConflicts(): void {
  openDialog((close) => <SaveConflicts onClose={close} />);
}

function SaveConflicts({ onClose }: { onClose(): void }) {
  const graph = useExplorer((s) => s.app?.graph);
  const baseline = useExplorer((s) => s.baseline);
  const conflicts = useExplorer((s) => s.conflicts);
  const [busy, setBusy] = useState(false);
  const ids = [...conflicts];
  const one = ids.length === 1;

  const save = async (overwrite: boolean) => {
    setBusy(true);
    const state = explorerStore().getState();
    if (!overwrite) state.keepTheirs();
    // Another write may have come in again: the dialog then shows the new conflict.
    if (await state.save({ overwrite })) onClose();
    else {
      setBusy(false);
      notify(explorerStore().getState().saveError ?? "Could not save");
      if (!explorerStore().getState().conflicts.size) onClose();
    }
  };

  return (
    <Dialog
      title="Changed by another program"
      onClose={onClose}
      wide
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <span className="spacer" />
          <button className="btn" disabled={busy} onClick={() => void save(false)}>
            Use {one ? "the other version" : "the other versions"}
          </button>
          <button className="btn danger" disabled={busy} onClick={() => void save(true)}>
            Save anyway
          </button>
        </>
      }
    >
      <p>
        {one ? "This document" : `These ${ids.length} documents`} changed while you were editing {one ? "it" : "them"}. Nothing has been saved. <b>Save anyway</b> replaces the other {one ? "version" : "versions"} with yours.
        Your edits to other documents are saved either way.
      </p>
      {ids.map((id) => {
        const theirs = baseline.get(id) ?? null;
        const mine = (graph?.get(id) as WasmsDocument | undefined) ?? null;
        return (
          <details key={id} open={one} className="change-item">
            <summary>
              {(mine as { name?: string } | null)?.name ?? (theirs as { name?: string } | null)?.name ?? id}
              {!theirs && <span className="tag">deleted by the other program</span>}
              {!mine && <span className="tag">deleted by you</span>}
            </summary>
            <JsonDiff before={theirs} after={mine} />
          </details>
        );
      })}
    </Dialog>
  );
}
