import { create } from "zustand";

// Local UI state (zustand — TECH_DESIGN T11). The notification badge count is
// bumped by the event-stream hook when a notification event arrives (the
// emitter lands with raz.14; the badge plumbing lives here so the shell
// renders the count without polling).
interface UiState {
  unreadNotifications: number;
  bumpUnread: (by?: number) => void;
  clearUnread: () => void;
}

export const useUiStore = create<UiState>((set) => ({
  unreadNotifications: 0,
  bumpUnread: (by = 1) =>
    set((state) => ({ unreadNotifications: state.unreadNotifications + by })),
  clearUnread: () => set({ unreadNotifications: 0 }),
}));
