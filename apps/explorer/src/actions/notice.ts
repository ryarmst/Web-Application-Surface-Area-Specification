import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";

/** A short-lived message in the status bar, such as "Copied cURL command". */
const noticeStore = createStore<{ text?: string; at: number }>()(() => ({ at: 0 }));

export function notify(text: string): void {
  const at = Date.now();
  noticeStore.setState({ text, at });
  setTimeout(() => noticeStore.getState().at === at && noticeStore.setState({ text: undefined }), 2500);
}

export const useNotice = () => useStore(noticeStore, (s) => s.text);
