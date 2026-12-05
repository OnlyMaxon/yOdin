import { Linking } from 'react-native';
import { useLinkStore, LinkTarget } from '../store/useLinkStore';

// Incoming shared links. The outgoing half — the URLs the share sheet writes —
// lives in config/links.ts, and the two must agree on the path shapes:
//
//   https://yodin.app/p/<postId>          a post
//   https://yodin.app/q/<discussionId>    a question
//   https://yodin.app/u/<handle|uid>      a profile
//
// With the app installed the https form is handed over by iOS Universal Links
// and Android App Links before a browser ever opens it. The app.yodin:// form
// exists for the one case that defeats them: the in-app browsers of Instagram
// and Facebook swallow universal links, so the fallback page at yodin.app shows
// an "Open in yOdin" button that fires the custom scheme instead.
//
// Parsed textually rather than with URL(), because a custom scheme is not a
// hierarchical URL and the runtime's parser treats `app.yodin://p/abc` as a
// host of "p" on some platforms and a path on others.
const LINK_RE = /^(?:https?:\/\/(?:www\.)?yodin\.app|app\.yodin:\/\/)\/?(p|q|u)\/([^/?#]+)/i;

export function parseAppLink(url: string): LinkTarget | null {
  const match = LINK_RE.exec(url.trim());
  if (!match) return null;

  const kind = match[1].toLowerCase();
  let id: string;
  try {
    id = decodeURIComponent(match[2]);
  } catch {
    id = match[2];
  }
  if (!id) return null;

  if (kind === 'p') return { kind: 'post', via: 'link', postId: id };
  if (kind === 'q') return { kind: 'discussion', via: 'link', discussionId: id };
  return { kind: 'profile', via: 'link', handleOrUid: id };
}

// Called once from RootNavigator's module body, the same way the push handler
// is configured — before any screen mounts, because the URL that launched the
// app is available immediately and would otherwise be missed.
export function initDeepLinks(): void {
  const accept = (url: string | null) => {
    if (!url) return;
    const target = parseAppLink(url);
    // A link to anything else on yodin.app (the marketing page, a path we don't
    // know) is not ours to intercept — it simply opens the app, which is what
    // the OS already did.
    if (target) useLinkStore.getState().setTarget(target);
  };

  Linking.getInitialURL().then(accept).catch(() => {});
  Linking.addEventListener('url', ({ url }) => accept(url));
}
