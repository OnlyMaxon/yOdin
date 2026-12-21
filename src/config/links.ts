// The published legal documents, hosted on the studio's own domain (not on a
// contributor's personal GitHub Pages, which is where these used to point). The
// Markdown in docs/ is the source these pages are written from; re-publishing a
// page is enough to update what the app links to — there is nothing to ship in
// an app update. Keep the two copies in sync when either changes.
//
// Play requires the privacy policy and the deletion page as store listing URLs,
// and the terms to be accepted in-app before a user can post anything.
const SITE = 'https://onlymaxon.com/apps/yodin';

export const TERMS_URL = `${SITE}/terms/`;
export const PRIVACY_URL = `${SITE}/privacy/`;
export const DELETE_ACCOUNT_URL = `${SITE}/delete-account/`;

// Where complaints and questions go. Kept out of the locale files on purpose:
// an address is not prose, and a translator mangling one character makes it
// silently undeliverable. The locales interpolate it as {{email}}, and the
// Support row shows it in full so a device with no mail app configured still
// leaves the user something they can read and copy.
export const SUPPORT_EMAIL = 'help@yodin.app';
export const supportMailUrl = `mailto:${SUPPORT_EMAIL}`;

// Which published revision of the terms the signup gate is accepting. Stored
// with each new profile (`User.acceptedTermsVersion`) so we can tell who agreed
// to what.
//
// Bump only on a **material** change — one that alters what a user is agreeing
// to — because bumping means shipping a new build and, eventually, re-asking
// existing users. Clarifications and added cross-references do not count: the
// page's "Last updated" date moves, this constant does not. It last moved for
// the 2026-10-04 revision (operator, jurisdiction, 18+ minimum age); the
// 2026-10-05 edit only spelled out the existing CSAE prohibition and linked the
// Child Safety Standards, so it stayed put.
export const TERMS_VERSION = '2026-10-04';

// ── Shared links ─────────────────────────────────────────────────────────────
// Our own domain, separate from the studio site on purpose: the Apple and
// Google association files are per-host, so declaring yodin.app cannot touch
// onlymaxon.com — where the Firebase email action handler lives and must keep
// opening in a browser.
//
// The paths are mirrored by three things that have to stay in step: the
// rewrites in firebase.json, the parser in services/deepLinks.ts, and the
// path patterns in web/.well-known/apple-app-site-association.
const SHARE_SITE = 'https://yodin.app';

export const sharePostUrl = (postId: string) => `${SHARE_SITE}/p/${encodeURIComponent(postId)}`;
export const shareDiscussionUrl = (discussionId: string) =>
  `${SHARE_SITE}/q/${encodeURIComponent(discussionId)}`;
// Prefer the @handle — a uid is 28 opaque characters, and `ms:<guid>:<guid>`
// for a Microsoft account. Callers pass the handle only after confirming it
// against the registry, because users.username can lag behind a rename and a
// stale handle would point the link at whoever claimed the name next.
export const shareProfileUrl = (handleOrUid: string) =>
  `${SHARE_SITE}/u/${encodeURIComponent(handleOrUid)}`;
