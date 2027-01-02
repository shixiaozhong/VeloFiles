import { signal } from "nsh";

// Shared by both panes and the launcher without importing the launcher into tabs.
export const searchRevision = signal(0);
