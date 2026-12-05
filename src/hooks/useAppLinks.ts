import { useEffect, useRef } from 'react';
import { useNavigation } from '@react-navigation/native';
import * as Notifications from 'expo-notifications';
import { useLinkStore, LinkTarget } from '../store/useLinkStore';
import { resolveHandleOrUid } from '../services/userService';

// Everything that arrives from outside and names a screen: a tapped push, and a
// shared https://yodin.app/... link. Both end up as one LinkTarget in the link
// store, and this is the single place that turns one into a navigation.
//
// They are handled together because the hard part is the same for both — the
// target can arrive long before there is anywhere to send it. RootNavigator
// swaps its whole stack by appState, so at cold start the destination route
// does not exist yet, and a navigate() aimed at it is silently dropped. The
// store holds the target; this hook drains it from TabNavigator, which is the
// first component that only exists for a signed-in user past onboarding.
//
// A push tapped — or a link opened — while the sign-in screen is up therefore
// just opens the app, and is then honoured the moment the user gets in.
export function useAppLinks(): void {
  const navigation = useNavigation<any>();
  const response = Notifications.useLastNotificationResponse();
  const handledPush = useRef<string | null>(null);
  const target = useLinkStore((s) => s.target);
  const setTarget = useLinkStore((s) => s.setTarget);
  const clear = useLinkStore((s) => s.clear);

  // ── A tapped notification becomes a target ─────────────────────────────────
  // `useLastNotificationResponse` rather than a plain listener, because a tap
  // arrives two ways and only this covers both: while the app is running, and
  // as the thing that launched it from cold. A listener registered in an effect
  // is too late for the second — the response was delivered before any JS ran.
  // The hook keeps returning the same response for as long as it is the latest,
  // so each one is acted on exactly once, by identifier.
  useEffect(() => {
    if (!response) return;
    // We declare no action buttons, but a dismissal reaches this hook too, and
    // dismissing a notification is not a request to go anywhere.
    if (response.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) return;

    const id = response.notification.request.identifier;
    if (handledPush.current === id) return;
    handledPush.current = id;

    const data = response.notification.request.content.data ?? {};
    const str = (v: unknown) => (typeof v === 'string' ? v : '');
    const postId = str(data.postId);
    const discussionId = str(data.discussionId);

    // A follow points at a person rather than a piece of content, so it is
    // checked first: it carries neither id the branches below look for and
    // would otherwise fall through and open nothing. `resolveHandleOrUid`
    // passes a uid straight through — it only hits the registry for something
    // shaped like an @handle, which a 28-character uid is not.
    if (str(data.type) === 'follow') {
      const followerId = str(data.fromUserId);
      if (followerId) setTarget({ kind: 'profile', via: 'push', handleOrUid: followerId });
      return;
    }

    // A moderation notice carries neither id and is deliberately not tappable.
    if (postId) {
      setTarget({ kind: 'post', via: 'push', postId });
    } else if (discussionId) {
      setTarget({
        kind: 'discussion',
        via: 'push',
        discussionId,
        question: str(data.discussionQuestion),
      });
    }
  }, [response, setTarget]);

  // ── A target becomes a navigation ──────────────────────────────────────────
  useEffect(() => {
    if (!target) return;
    let cancelled = false;

    (async () => {
      const route = await routeFor(target);
      if (cancelled) return;
      if (route) navigation.navigate('Main', route);
      // Cleared either way: an unresolvable target (a deleted profile, a handle
      // nobody owns) must not sit in the store and fire again on every render.
      clear();
    })();

    return () => {
      cancelled = true;
    };
  }, [target, navigation, clear]);
}

// Both tabs hold the same three destinations, so the only difference is which
// one the stack is pushed onto — see LinkOrigin for why that matters.
async function routeFor(target: LinkTarget) {
  const tab = target.via === 'push' ? 'Notifications' : 'Feed';

  if (target.kind === 'post') {
    return { screen: tab, params: { screen: 'PostDetail', params: { postId: target.postId } } };
  }

  if (target.kind === 'discussion') {
    return {
      screen: tab,
      params: {
        screen: 'DiscussionDetail',
        // The screen loads the question itself and tolerates an empty string;
        // a shared link has no title to pass, a push does.
        params: { discussionId: target.discussionId, question: target.question ?? '' },
      },
    };
  }

  const uid = await resolveHandleOrUid(target.handleOrUid).catch(() => null);
  if (!uid) return null;
  return { screen: tab, params: { screen: 'UserProfile', params: { userId: uid } } };
}
