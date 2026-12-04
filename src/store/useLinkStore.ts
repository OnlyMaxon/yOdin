import { create } from 'zustand';

// Where a tap came from. It decides which tab the target opens in, so Back
// returns to the place the user actually came from: a notification tap goes
// through the Notifications tab (that is the list they were looking at), while
// a shared link opens in the Feed tab, which is the app's home.
export type LinkOrigin = 'push' | 'link';

export type LinkTarget =
  | { kind: 'post'; via: LinkOrigin; postId: string }
  | { kind: 'discussion'; via: LinkOrigin; discussionId: string; question?: string }
  | { kind: 'profile'; via: LinkOrigin; handleOrUid: string };

// One pending destination, held until something can act on it.
//
// It has to be a store rather than a navigation call at the point of arrival,
// because a link can land long before there is anywhere to send it: tapped from
// a cold start, the URL is delivered before React renders, and RootNavigator is
// still on 'loading' and then possibly on the sign-in or onboarding screen.
// TabNavigator only exists once the user is signed in and past onboarding, so
// it is the thing that drains this.
interface LinkState {
  target: LinkTarget | null;
  setTarget: (target: LinkTarget) => void;
  clear: () => void;
}

export const useLinkStore = create<LinkState>((set) => ({
  target: null,
  setTarget: (target) => set({ target }),
  clear: () => set({ target: null }),
}));
