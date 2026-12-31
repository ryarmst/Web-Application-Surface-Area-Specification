// Dialogs, Quick capture, the evidence diff and zip export load on first use, keeping them out of the start-up bundle.
import type * as Dialogs from "./dialogs";

const dialogs = () => import("./dialogs");

export const openCreate = (...args: Parameters<typeof Dialogs.openCreate>) => void dialogs().then((m) => m.openCreate(...args));
export const openDelete = (...args: Parameters<typeof Dialogs.openDelete>) => void dialogs().then((m) => m.openDelete(...args));
export const openPrincipalState = (...args: Parameters<typeof Dialogs.openPrincipalState>) => void dialogs().then((m) => m.openPrincipalState(...args));
export const openRaiseFinding = (...args: Parameters<typeof Dialogs.openRaiseFinding>) => void dialogs().then((m) => m.openRaiseFinding(...args));
export const openRecordTechnology = (...args: Parameters<typeof Dialogs.openRecordTechnology>) => void dialogs().then((m) => m.openRecordTechnology(...args));
export const openAddObservation = (...args: Parameters<typeof Dialogs.openAddObservation>) => void dialogs().then((m) => m.openAddObservation(...args));
export const openAddParameter = (...args: Parameters<typeof Dialogs.openAddParameter>) => void dialogs().then((m) => m.openAddParameter(...args));
export const openSaveConflicts = () => void import("./SaveConflicts").then((m) => m.openSaveConflicts());
export const openEvidenceDiff = (interactionId: string, a?: string, b?: string) => void import("./EvidenceDiff").then((m) => m.openEvidenceDiff(interactionId, a, b));
export const openCapture = () => void import("../capture/QuickCapture").then((m) => m.openCapture());
