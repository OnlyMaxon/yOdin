import { useEffect, useRef } from 'react';
import { useNavigation } from '@react-navigation/native';
import * as Notifications from 'expo-notifications';

// Tapping a push on the lock screen has to open what it is about. The sender
// puts the target in the payload (see `data` in functions/src/push.ts) and this
// is the half that reads it — without it a push is a dead end: the app opens on
// whatever screen it was last on, and the notice has to be found by hand.
//
// `useLastNotificationResponse` rather than a plain listener, because a tap
// arrives two ways and only this covers both: while the app is running, and as
// the thing that launched it from cold. A listener registered in an effect is
// too late for the second — the response was delivered before any JS ran. The
// hook keeps returning the same response for as long as it is the latest, so
// each one is acted on exactly once, by identifier.
//
// Lives in TabNavigator and not at the root on purpose: the destinations are
// registered in the Notifications tab, and that component only exists once
// somebody is signed in and past onboarding. A push tapped while the login
// screen is up therefore just opens the app, which is the right outcome — there
// is nowhere to send it.
export function usePushNavigation(): void {
  const navigation = useNavigation<any>();
  const response = Notifications.useLastNotificationResponse();
  const handled = useRef<string | null>(null);

  useEffect(() => {
    if (!response) return;
    // We declare no action buttons, but a dismissal reaches this hook too, and
    // dismissing a notification is not a request to go anywhere.
    if (response.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) return;

    const id = response.notification.request.identifier;
    if (handled.current === id) return;
    handled.current = id;

    const data = response.notification.request.content.data ?? {};
    const str = (v: unknown) => (typeof v === 'string' ? v : '');
    const postId = str(data.postId);
    const discussionId = str(data.discussionId);

    // A follow points at a person rather than a piece of content, so it is
    // checked first — it carries neither id the branches below look for, and
    // would otherwise fall through and open nothing.
    if (str(data.type) === 'follow') {
      const userId = str(data.fromUserId);
      if (userId) {
        navigation.navigate('Main', {
          screen: 'Notifications',
          params: { screen: 'UserProfile', params: { userId } },
        });
      }
      return;
    }

    // The same two destinations, in the same tab, that an in-app tap uses
    // (NotificationsScreen.handleNotificationPress) — so Back lands on the
    // notification list either way, which is where the tap came from. A
    // moderation notice carries neither id and is deliberately not tappable.
    if (postId) {
      navigation.navigate('Main', {
        screen: 'Notifications',
        params: { screen: 'PostDetail', params: { postId } },
      });
      return;
    }
    if (discussionId) {
      navigation.navigate('Main', {
        screen: 'Notifications',
        params: {
          screen: 'DiscussionDetail',
          params: { discussionId, question: str(data.discussionQuestion) },
        },
      });
    }
  }, [response, navigation]);
}
