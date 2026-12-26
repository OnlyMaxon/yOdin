# yOdin — Architecture

Living reference for the yOdin mobile app. Describes how the code is put
together, why the boundaries are where they are, and which trade-offs are
deliberate. Keep it in sync when structure changes.

> Stack note: Expo has changed. Before writing native/SDK code, read the
> versioned docs at https://docs.expo.dev/versions/v57.0.0/.

---

## 1. What yOdin is

A social mobile app where people connect across nationalities and locations.
Four tabs:

- **Forum** — global Q&A discussions with Algolia full-text search, "answered"
  filter, nationality filter, and a smart-scored feed.
- **Feed** — global posts (news / events / places / lifestyle), event RSVP,
  category + nationality filters, smart-scored feed.
- **Notifications** — realtime badge + list (replies, accepted answers, event
  sign-ups, mentions, new events from people you follow, new followers,
  moderation notices). Note there is **no notification for a comment on a
  post** — the most common action in the app produces none, in-app or pushed.
- **Profile** — avatar, my posts / discussions, saved items, follow stats,
  settings, edit profile, and (for moderators) the Reports queue.

---

## 2. Tech stack

- **Expo SDK ~57**, React Native 0.86, React 19.2, TypeScript 6. There is no
  `newArchEnabled` flag any more: SDK 57 ships the New Architecture only.
- **Firebase JS SDK v12**: Auth (AsyncStorage persistence), Firestore, Storage,
  and Functions (callables, pinned to `europe-west1` — see §9).
- **Firebase Cloud Functions v2** (Node 22, Admin SDK) — server-authoritative
  counters, scoring, points, moderation, Algolia sync, account deletion,
  blocking.
- **Algolia v5** (`algoliasearch`) — forum full-text search (Search-Only key on
  the client; Write key only in Cloud Functions via Secret Manager).
- **React Navigation v7** — Native Stack + Material Top Tabs (`tabBarPosition:
  "bottom"`).
- **Zustand v5** — global client state.
- **i18next + expo-localization** — 29 languages, lazily loaded; the layout is
  pinned left-to-right and only text direction follows the content (§11).
- **expo-image-picker / expo-image-manipulator / expo-media-library** — media
  capture, optimization, and a custom Telegram-style photo picker.
- **expo-video / expo-video-thumbnails** — inline video playback + posters.

---

## 3. Layering & data flow

```
Screen (UI + local state)
  → Zustand store (client cache, optimistic updates)
  → Service (Firestore/Storage/Algolia calls)
  → Firebase
        ↑ Cloud Functions (Admin SDK) own the "truth" for
          counters, feedScore, points, moderation, Algolia
```

Rules of the layering:

- **Screens never import `firebase/firestore` directly** — they go through a
  service. (One deliberate exception: screens read `auth.currentUser` from
  `services/firebase` for identity.)
- **Stores hold the optimistic client view.** Writes are applied to the store
  immediately, the network call runs after, and the store is reverted on
  failure (see `FollowButton`, `FeedScreen.handleVote`, etc.).
- **Anything forgeable is server-only.** The client cannot write `points`,
  `feedScore`, `commentCount`, `replyCount`, `engagement`, or moderation
  fields — Cloud Functions compute them from real sub-documents. This closes
  the historical "farm points / inflate counters" holes.

### Stores (`src/store/`)

- `useAuthStore` — `firebaseUser`, `profile` (Firestore user doc), `isModerator`
  (from a custom claim), `pendingEmailVerification`.
- `usePostStore` — feed posts + filter + pagination flags + optimistic mutators
  (vote, save, participant, commentCount).
- `useFeedStore` — **stores `Discussion` objects, not "feed" posts.** The name
  is legacy; it drives the Forum. Renaming it is intentionally deferred because
  it threads through the whole forum flow and the rename buys nothing but
  churn. Treat "feed store = discussions" as a known convention.
- `useNotificationStore` — notifications + derived `unreadCount`.
- `useThemeStore` — light/dark/system preference (persisted to AsyncStorage).

---

## 4. Navigation

```
App
└── RootNavigator            (AppState: loading | auth | emailVerification | onboarding | main)
    ├── Auth → AuthNavigator (Welcome → Register → ForgotPassword → Onboarding)
    ├── EmailVerification    (mandatory; unverified users are held here)
    ├── Onboarding           (nationality + location required to reach main)
    └── Main → TabNavigator  (Material Top Tabs, bottom)
        ├── Forum   → ForumStack   (ForumHome | DiscussionDetail | UserProfile | FollowList)
        ├── Feed    → FeedStack    (FeedHome | UserProfile | DiscussionDetail | FollowList)
        ├── Notifications → NotificationsStack (…​| PostDetail)
        └── Profile → ProfileStack (…​| Reports — moderators only)
```

- `RootNavigator.routeForUser()` is the single routing decision for a signed-in
  user: it refreshes the token (moderator claim), reloads the user (to catch a
  just-clicked verification link), and gates on `emailVerified` before letting
  anyone reach onboarding/main.
- The custom bottom `TabBar` hides itself on `FULLSCREEN_ROUTES`
  (`DiscussionDetail`) so the message composer sits at the device bottom under
  the keyboard. The center `+` button creates content only on Forum/Feed.
- `TAB_BAR_HEIGHT = 64` (`constants/layout.ts`); all FlatList content screens
  pad `paddingBottom: 96` to clear it.
- **Screen prop types are currently `navigation: any` / `route: any`.** This is
  a known typing gap (see §13).

---

## 5. Screens & services map

### Services (`src/services/`)
- `firebase.ts` — app/auth/db/storage/functions init. `getReactNativePersistence`
  is imported from **`@firebase/auth`** (not `firebase/auth`); the `@ts-ignore` is
  intentional (Metro resolves the RN build at runtime). **Do not change this.**
  The `functions` instance is created with an explicit region — a callable in the
  default region would simply 404.
- `authService.ts` — register/login/logout, `getUserProfile` (single source of
  truth for reading a user), profile update, password reset, resend
  verification, `deleteOwnAccount` (§9). Email is **not** stored in Firestore
  (lives in Auth only).
- `microsoftAuth.ts` — the whole Microsoft OAuth flow (code + PKCE via
  `expo-auth-session`), ending in `signInWithCustomToken`. Separate from
  `authService.ts` because it talks to a non-Firebase identity provider; see
  §10 for why the exchange cannot happen on the client.
- `postService.ts` / `discussionService.ts` — CRUD + queries + votes/saves +
  event RSVP (`joinEvent` is a transaction so the cap can't be raced).
- `storageService.ts` — image/video/poster/avatar uploads + `deleteStorageFolder`
  cleanup.
- `notificationService.ts` — realtime subscription, create, mark-read, cleanup.
- `reportService.ts` — file/list/resolve reports; removal deletes the target.
- `userService.ts` — follow/unfollow (self-update of `following[]`), follower
  count/list.
- `algoliaService.ts` — forum search (lazy client; no-op without keys).
- `errorHandler.ts` — maps Firebase auth codes → i18n keys.
- `i18n.ts` — 29 languages (English static, the rest behind lazy `require`),
  device-locale default, layout direction pinned LTR.
- `utils/author.ts` — `isDeletedAuthor()`. One predicate, not a check copied into
  every screen that renders an author (§9).
- `utils/textDirection.ts` — `isRtlText()` + the shared RTL text style, for the
  `userContent` path described in §11.

### Media pipeline
`PhotoPickerSheet` (expo-media-library grid + system camera) → `optimizeImage`
(downscale longest side to 1600px, JPEG q0.8) → `uploadPostImages` /
`uploadDiscussionImages`. Video: system picker → `processVideoAsset` (≤30s,
≤20 MB, generates a small poster) → `uploadPostVideo` / `uploadDiscussionVideo`.
A post/discussion carries **either** photos **or** one short video.

Two choices in that chain are deliberate and look like mistakes otherwise. The
grid imports `expo-media-library/legacy`, because SDK 57 moved the redesigned
`Query` API to the package root and porting the cursor pagination onto it is a
separate change. And every upload reads its file through `XMLHttpRequest`
rather than `fetch`, because `expo/fetch` — the global `fetch` since SDK 56 —
has a `blob()` that throws on device; `storageService` explains it in full.

### Push notifications
A notification is a Firestore document, and the in-app list renders it live
through `onSnapshot` — which only works while the app is open. Push is the other
half. It hangs off the document rather than off the seven places that create one:
`onNotificationCreated` already existed to correct the sender's identity, so
`functions/src/push.ts` sends from there — *after* the correction, and with the
corrected name. That ordering is the point, not an implementation detail. A
client writes `fromUserName` itself, and an uncorrected one can read
"yOdin Support"; on a lock screen that is read with far less suspicion than a row
in a list.

The two platforms are reached differently, and the asymmetry is forced.
`expo-notifications` hands back a *native* token: an FCM registration token on
Android, but a **raw APNs device token** on iOS, which `firebase-admin` cannot
send to at all. Rather than add the Firebase iOS SDK to the app just to obtain an
FCM token, `functions/src/apns.ts` talks to Apple directly over HTTP/2 with an
ES256 provider JWT (a key with APNs ticked — the Sign-in-with-Apple key is not
valid for it; the team id is shared). `platform`, stored beside each token, is
what splits the two.

So one object has to be shaped twice. Android reads `content.data` from FCM's
flat data map. iOS reads it from `userInfo["body"]` and nowhere else —
`serializedNotificationData` in expo-notifications' `NotificationRecords.swift`
returns exactly that for anything whose trigger is a `UNPushNotificationTrigger`.
Keys spread at the top level of an APNs payload do arrive, and are then invisible
to JS: the alert still shows, and only the tap has nothing to route on. A failure
with no symptom until somebody taps.

Tokens live in `users/{uid}/pushTokens/{token}`, not on the profile: every
signed-in user may read every profile, and a token identifies a device. The
document id *is* the token, so a reinstall adds a row instead of overwriting, and
the sender prunes the dead ones when FCM or Apple rejects them. `unregisterPush`
runs before `signOut`, not after — once signed out the rules no longer permit
writing under that user, and the token would stay, pointing the previous
account's notifications at whoever signs in next on that device.

Signing out is not the only way a device changes hands, though: a reinstall or a
cleared app leaves the token registered under the old account, and on iOS the
APNs device token survives both. So `onPushTokenCreated` evicts every other copy
of a token when it is registered — a disclosure, not an annoyance, since those
notifications land on a lock screen somebody else is holding. It needs to find
the token under a *different* user, and a collection-group query cannot match on
document id across parents, which is why `token` repeats the id as a field. The
rules pin the two equal, and that is the whole of the security argument: without
it a user could register their own device carrying someone else's token in the
field and have the sweep delete that person's registration instead. Documents
written before this existed carry no `token` field and are invisible to the
sweep; each is rewritten with one the next time that install launches.

A tap is handled by `hooks/usePushNavigation.ts` through
`useLastNotificationResponse`, and not by a listener: a tap arrives two ways —
while the app runs, and as the thing that launched it from cold — and a listener
registered in an effect is too late for the second. It is called from
`TabNavigator`, the first component that exists only for a signed-in user, so a
push tapped on the login screen simply opens the app; there is nowhere to send it.

Push text is composed on the server, which is the whole reason `language` is
mirrored onto the profile: Android renders nothing for a data-only message once
the app is killed, so the body cannot be written on the device the way the in-app
list writes it. `scripts/generate-push-strings.js` copies the handful of
notification keys out of `src/locales` into `functions/src/pushStrings.ts` — run
it after touching those strings, or a language quietly falls back to English.

> **Android push needs an IAM role that nothing grants for you, and FCM
> misnames the failure.** Until 2026-12-05 not one Android notification had
> ever been delivered. The functions' runtime service account,
> `411063608880-compute@developer.gserviceaccount.com`, held no role carrying
> `cloudmessaging.messages.create`, so every send was refused — reported as
> **`messaging/mismatched-credential`**, whose text ("make sure the credential
> and registration token both belong to the same Firebase project") sends you
> looking for a configuration mismatch that is not there. `google-services.json`,
> the bundle's sender id and the functions all read `yodin-23362`, and the
> stored token was fresh and well-formed.
>
> What settled it in one step: send to that same token from a laptop with
> `serviceAccountKey.json`. It succeeded, so only the *function's* credential
> could be at fault. Fixed by granting `roles/firebase.growthAdmin`.
> `roles/firebasemessaging.admin` is refused at project level ("not supported
> for this resource"), and of the roles that do carry the permission,
> `firebase.admin` and the two service-agent roles would also hand that account
> admin over Firestore, Auth and Storage.
>
> This is the second time this account has silently lacked a role — see the
> `roles/datastore.user` incident. When anything server-side quietly does
> nothing, check its roles before its code.

Three parts of this exist only in a real build and **cannot be tested in Expo
Go**: the permission prompt, the device token, and the `aps-environment`
entitlement.

> **The APNs key carries an environment, and it is not visible in code.** A key
> is created for either *Sandbox & Production* or Sandbox alone, and a
> Sandbox-only key answers `403 BadEnvironmentKeyInToken` on
> `api.push.apple.com` for every send — a dead end with no symptom: the function
> returns, nothing arrives, nothing is logged as wrong. The configured key can be
> checked without a device and without sending anything, by signing a provider
> JWT and posting to both hosts with a deliberately fake device token: `400
> BadDeviceToken` means the key and the App ID's Push capability are both fine,
> `403 BadEnvironmentKeyInToken` means that environment is not enabled on the key,
> `403 TopicDisallowed` means the App ID is not enabled for push. Read the key
> from Secret Manager through a pipe — it must never be written to disk or
> printed.

---

### Shared links (`yodin.app`)

Posting, a question and a profile each have a Share action, and each produces an
`https://yodin.app/...` URL. With the app installed, iOS Universal Links and
Android App Links hand that URL straight to the app; without it, the same URL is
a web page with a preview card and store buttons.

**The paths exist in four places and must stay in step.** Changing one of them
alone silently half-breaks sharing:

| path | built by | parsed by | declared to Apple / Google |
|---|---|---|---|
| `/p/<postId>` | `config/links.ts` | `services/deepLinks.ts` | `web/.well-known/*` |
| `/q/<discussionId>` | same | same | same |
| `/u/<handle-or-uid>` | same | same | same |

**Why a separate domain and not `onlymaxon.com`.** An association file covers a
whole *host*. Declaring `applinks:onlymaxon.com` would make the app a candidate
for every path on it — including `/apps/yodin/auth/action`, the Firebase email
action handler, which must keep opening in a browser. A separate host makes that
impossible by construction rather than by careful path lists.

**The web half** lives in `web/` and deploys with `firebase deploy --only
hosting` to the project's own Hosting site:

- `web/index.html` — the marketing page. English only, indexed.
- `web/.well-known/apple-app-site-association` — path patterns, not a wildcard,
  so the marketing page itself still opens in a browser. Served as
  `application/json` with no redirect, enforced by a `headers` rule.
  `"appAssociation": "NONE"` is **required** in `firebase.json`: Hosting
  otherwise generates its own association file and shadows this one.
- `web/.well-known/assetlinks.json` — needs **two** SHA-256 fingerprints: the
  Play app-signing key (what is actually installed on phones) and the upload
  keystore (locally installed APKs during testing). One alone fails half the
  cases.

**`functions/src/shareLink.ts`** answers `/p|q|u/**` through a Hosting rewrite.
It exists as a function rather than a static page because posts and profiles are
behind `request.auth != null` in the rules, so nothing client-side could read
them for a preview. Consequences that are deliberate:

- Pages are `noindex` but **crawlable**. `facebookexternalhit` and Googlebot both
  obey `robots.txt`, so a `Disallow` would kill the link preview as well as the
  indexing. A link preview is for whoever was handed the link; it is not a
  decision to publish user content to search.
- Preview images are **host-checked** against Storage and Google's avatar CDN. A
  stored URL otherwise points a crawler anywhere.
- A profile preview deliberately omits nationality and city. Both are visible to
  signed-in users in the app, but a preview card gets pasted into group chats.
- Missing or deleted content returns **404**, so a removed post stops previewing.
- `Cache-Control: s-maxage=3600` means a widely forwarded link is served by the
  Hosting CDN and the function stays asleep. That, not the per-invocation price,
  is what keeps the cost at zero.
- The Cloud Run service needs the `allUsers` invoker binding. `invoker: 'public'`
  is set in code, but check it after the first deploy — this is exactly how
  `deleteAccount` broke in production (§9).

**The app half.** `services/deepLinks.ts` parses the URL — textually, because a
custom scheme is not a hierarchical URL — and puts a target in
`store/useLinkStore.ts`. `hooks/useAppLinks.ts` drains it from `TabNavigator`.

> A link can arrive long before there is anywhere to send it. Tapped from cold,
> the URL is delivered before React renders; `RootNavigator` is on `loading`,
> then possibly on sign-in or onboarding, and a `navigate()` at a route that does
> not exist yet is silently dropped. Hence the store: the target waits, and
> `TabNavigator` — the first component that only exists for a signed-in user past
> onboarding — acts on it. This is also why the same hook handles tapped pushes:
> identical problem, one solution.

A push target opens in the **Notifications** tab and a link target in the
**Feed** tab, so Back lands where the user actually came from. That is the only
reason `FeedStack` registers `PostDetail`.

Profile links prefer the `@handle` and fall back to the uid: `users.username` is
a denormalised copy, so `profileLinkSegment()` confirms it against the
`usernames/` registry before putting it in a link, and `resolveHandleOrUid()`
asks the registry on the way back in. A handle and a uid cannot be confused —
a handle is `^[a-z0-9_]{3,20}$`, a uid is 28 characters or `ms:<tid>:<oid>`.

---

## 6. Data model (`src/types/index.ts`)

- **User** — profile fields (incl. `username` @handle + optional `bio`),
  `isStudent`, `following[]`, `points`, and server-owned moderation fields
  (`commentBlockedUntil`, `moderationStrikes`, `banCount`).
- **StudentInfo** — `users/{uid}/private/student`, holding the university email
  and student number behind `isStudent`.

> **Why the student details are not profile fields.** `users/{userId}` is
> `allow read: if request.auth != null` — every signed-in user may read every
> profile. The student *claim* is fine there and is shown like nationality, but a
> student number is an institutional identifier and a university address is a
> real mailbox, so those two go in `users/{uid}/private/student`, which only the
> owner can read. The subcollection is bounded by the same kind of rule as
> `pushTokens`, and `recursiveDelete` in `accountDeletion.ts` takes it with the
> account — a plain `delete()` on the profile would have left it behind forever,
> which is the bug that had already been found for `blocked` and `pushTokens`.
>
> Nothing about it is verified: nothing is sent to the address, the number is
> checked against nothing, and the email regex in `OnboardingScreen` is a typo
> guard, not a validation. An academic domain cannot be matched against a list —
> they run from `.edu` through `.ac.uk` to `.edu.az`. So **nothing may be granted
> on the strength of `isStudent`**; it is a self-declaration, and treating it as
> a fact would be a privilege anybody can award themselves by tapping a button.
>
> `handleFinish` writes the private document *before* the profile, because
> `nationality` landing on the profile is what lets the app in (`routeForUser`
> reads it on the next launch). The other order would leave somebody inside the
> app flagged as a student with nothing behind the flag.
- **Post** — author denormalized fields, `category`, `imageURLs[]` **or**
  `videoURL`/`videoPoster`, `likes[]`/`dislikes[]`, `commentCount`, `savedBy[]`,
  and event RSVP (`signupEnabled`, `participantLimit`, `participants[]`,
  optional `eventDate` ms timestamp).
- **Discussion** — author fields, `question`, media, `replyCount`, `engagement`,
  `savedBy[]`, accepted-answer denormalization (`acceptedReplyId`/`Text`/
  `AuthorName`), `isAnswered`.
- **Reply** — author fields, `text`, `likes[]`/`dislikes[]`, `parentReplyId`
  (Reddit-style threading; rendered Telegram-style as a flat stream with quote
  jumps).
- **PostComment** — author fields, `text`, optional `likes[]`.
- **AppNotification** — `type: reply | accepted | participant | mention |
  removed | blocked`; carries the discussion or post it refers to. The list
  badges a per-type glyph on the sender's avatar.
- **Report** — `targetType: post | discussion | comment | reply`, `targetPath`
  (for nested comment/reply removal), `reason` (one of 10), `status`.

Denormalization is deliberate: author name/photo/flag are copied onto each
content doc so a feed card renders with zero extra reads. The cost is that
anything touching an author has to rewrite every copy — see the deletion sweep
in §9.

That cost went unpaid for ordinary profile edits until 2026-11-27, and it showed:
changing an avatar updated new content while every post, question, comment,
reply and notification already published kept the old picture, and the forum
search index kept it too. `functions/src/identitySweep.ts`
(`onUserProfileUpdated`) now runs the same five queries the deletion sweep uses
— posts and discussions by `authorId`, comments and replies by collection group,
notifications by `fromUserId` — and rewrites the copies with the author's new
identity. Three things make it safe to leave on:

- it fires only when one of `IDENTITY_FIELDS` actually changed, so a follow, a
  language switch or a points award does not start a sweep;
- it then compares the *derived* values, so re-uploading the same avatar or
  retyping the same name costs nothing either;
- `corrections()` returns only fields that disagree, so a document that already
  matches is not rewritten at all.

`location` is deliberately **not** swept: a post's location is where it was
posted, not where its author lives now. The accepted-answer name copied onto a
question is swept, found from the replies side because the question stores no
author id for its accepted answer. Algolia follows because
`onDiscussionUpdated` now syncs the author fields too — nothing had ever
resynced them, so a question indexed at creation kept that avatar forever.

Loop safety: the sweep listens on `users/{uid}` and never writes back to
`users`. The content writes it makes do fire the update triggers, and they all
bail — `onPostUpdated` only acts on a like/comment-count change, `onReplyUpdated`
only on a vote change, there is no comment-update trigger — except
`onDiscussionUpdated`, which is the intended path to the search index.

### Collections outside the four content types

- `usernames/{handle}` → `{ uid }` — uniqueness guard and @mention index.
  Create-only, so claiming a taken handle fails atomically. After an account is
  deleted the entry stays as `{ deleted: true }` with **no uid**: reserved
  forever, resolving to nobody.
- `users/{uid}/blocked/{uid}` and `users/{uid}/blockedBy/{uid}` — blocking (§9).
- `users/{uid}/pushTokens/{token}` → `{ platform, updatedAt }` — one document per
  device, the id being the token itself (§5). Owner-only, and bounded in
  `firestore.rules` like every other client write: two fields, a short
  `platform`, a timestamp. Both this and `blocked` are subcollections of the
  profile, which is why deletion ends with `recursiveDelete(userRef)` — a plain
  `delete()` removes the document and strands everything under it.
- `blockedEmails/{hash}` — server-only, keyed hashes of the emails of deleted
  rule-breakers, with a Firestore TTL policy on `expiresAt` (§9).

---

## 7. Feed scoring

Two layers:

- **Server `feedScore` (authoritative order).** A Reddit-style "hot" score in
  `functions/src/index.ts`: `log10(engagement+1) + (createdAtMs/1000 - EPOCH)/45000`.
  Anchored to absolute time, so it's monotonic in recency with a log engagement
  boost — new content surfaces and old sinks with no decay job. Set to 0 on
  create, then overwritten by the onCreate/onUpdate function. Queries order by
  `feedScore desc`.
- **Client `weightedSort` (re-rank).** When no filters are active, the client
  re-ranks the loaded page by `recency*0.35 + engagement*0.30 + follows*0.20 +
  nationality*0.15` (personalization the server can't do per-user).

> Known limitation: `weightedSort` re-ranks **within each 15-item page**, while
> the server paginates by `feedScore`. So personalization only reorders inside a
> page, and cross-page order can look inconsistent. See §13.

`engagement` (replies + reply votes) also selects the "Question of the day"
(`fetchTopQuestion`).

---

## 8. Moderation

- **Moderator status** = Firebase custom claim `moderator:true` (set server-side
  by an out-of-repo `set-moderator.js`). Verified identically on the client
  (`config/moderation.ts`) and in the rules (`request.auth.token.moderator`).
  No hardcoded emails; the claim rides inside the signed token.
- **Reporting** — any verified user files a report (`ReportSheet`, 10 reasons).
  Reports cover posts, questions, comments, replies.
- **Removal** — a moderator marks a report `removed`; `reportService`
  deletes the target. `onReportUpdated` then (a) notifies the author, (b) adds a
  strike, (c) every 5 strikes applies an escalating comment ban
  (3d → 7d → 30d). Strikes are only added on **moderator-confirmed** removals,
  so a ban can't be farmed by mass-reporting.
- **Ban enforcement** — the Firestore `notBlocked()` rule rejects comment/reply
  creates while `now < commentBlockedUntil`. The client also hides the composer.
  Until 2026-11-27 this was **defeatable by the banned user**: the owner-update
  rule denied only `points`/`uid`/`createdAt`, so one `updateDoc` setting
  `commentBlockedUntil` to 0 — or zeroing `moderationStrikes`/`banCount` — lifted
  the ban and reset the whole escalation ladder. Reproduced end to end against
  the real rules in the emulator (comment DENIED → self-clear ALLOWED → comment
  ALLOWED), then closed by adding all three to the deny list. The ladder only
  means anything if the rung cannot be unscrewed from below.

---

### Deleting your own question

`deleteDiscussion` collects every reply under the question and deletes them
together with the question in one atomic `writeBatch`. The reply rule allowed
only the reply's own author or a moderator to delete it, so that batch failed
the moment anyone else had answered — an author could not delete their own
question at all, and the app surfaced it as the generic "something went wrong".
Reported from a device on 2026-11-27 and reproduced against both the current and
the pre-existing rules, so it had been there since the rules were written.

The reply rule now also accepts the author of the parent question. That is not a
new power: deleting a question is defined to remove everything beneath it, so
the author could already destroy every answer — and no screen deletes an
individual reply, so nothing new is reachable from the UI. The clause sits last
in the disjunction, which keeps the `get()` off the common paths.

One ceiling remains. Rules allow 20 document access calls per batched write, so
a question with enough answers could exhaust the budget; the emulator deleted 25
without complaint, which suggests repeated reads of the same question are
deduplicated, but that is not a documented guarantee. `onDiscussionDeleted` now
recursively deletes the replies subcollection through the Admin SDK, which has
neither that limit nor the 500-write batch limit, so nothing is left orphaned.
The clean fix is for the client to delete only the question document and let the
trigger do the rest — a one-line change, waiting on the next release.

Note the asymmetry: `deletePost` deletes only the post document, so a post's
comments are orphaned rather than removed. No user-visible failure, but the
garbage accumulates; cleaning it needs an `onPostDeleted` trigger.

## 9. Account deletion & blocking

Both exist because Google Play's UGC policy requires them: an in-app path to
delete an account **and** a web one, plus a way to block users in any app with
1:1 interaction — @mentions count.

### Deleting an account

`deleteAccount` is a **callable** (`functions/src/accountDeletion.ts`), not
client code. The work spans other people's documents, two Storage buckets and
the Auth record; a client killed halfway would leave an account half removed,
and the rules would refuse most of it anyway.

| Data | Outcome |
|---|---|
| Auth record, profile, avatar, media | deleted |
| Own posts and discussions | deleted whole, subcollections included — so other people's replies under them go too, exactly as when the author deletes a discussion by hand |
| Replies/comments under **other people's** content | kept, every author field cleared |
| Accepted-answer name on a discussion (and in Algolia) | cleared |
| uid in likes, saves, RSVPs, follow lists | removed |
| Notifications to them / from them | deleted / anonymised |
| @handle | reserved forever |

Design points worth keeping:

- **Auth is touched first and deleted last.** First, so a missing IAM permission
  fails the call *before* anything is destroyed. Last, because until the Auth
  record is gone the user can sign in and retry — every step is idempotent.
- **Re-authentication is enforced server-side.** The client re-enters the
  password, and the function rejects tokens whose `auth_time` is older than five
  minutes, so the prompt can't be skipped by calling the API from a phone that is
  already signed in.
- **The surviving content carries a sentinel, not a translated string.**
  `authorId: 'deleted'` with blank author fields; `utils/author.ts` turns that
  into a localized label at render time. Writing "Deleted account" into the
  database would show one language to all 27 locales.
- **Media is deleted from the bucket the app actually uses** (`yodin-23362`,
  EU), not the project's default US bucket — `getStorage().bucket()` with no
  name points at the wrong one. The old default bucket is swept too, for the few
  stale avatars still in it.
- **Ban evasion.** If the account had strikes or bans, a keyed HMAC of its
  normalised email (plus-tags stripped, Gmail dots collapsed) goes into
  `blockedEmails` for a year, expiring via a Firestore TTL policy. Signup is
  entirely client-side and cannot be refused in-app, so `onUserProfileCreated`
  fires on the profile write and undoes the whole registration when the hash
  matches. `RootNavigator` notices the Auth record vanishing under a live session
  and explains why instead of parking the user on the verification screen.

### Blocking

| Path | Written by | Read by |
|---|---|---|
| `users/{blocker}/blocked/{blocked}` | the owner | the owner only |
| `users/{blocked}/blockedBy/{blocker}` | the mirror trigger only | the owner only |

Blocking is **not** a visual filter. The rules helper `hasBlockedMe()` refuses a
comment on your post, a reply in your discussion, and any notification aimed at
you — which is what a mention is. Hiding alone would let someone you blocked keep
writing under your posts for everyone else to read.

The list is private, and that is exactly what forces the mirror: the blocked
person's app cannot read the blocker's list, so it would have no way to hide the
blocker's content. Each side filters on its own half. The accepted cost is that a
blocked person can infer they were blocked — unavoidable once the content
disappears for them anyway.

`onBlockCreated` also drops the follow **both ways**. The client can only do half
of that: the follow list lives on the follower's own document, which only they may
write, so the blocked person would otherwise keep following. Unblocking restores
visibility but leaves the follows broken.

### Public documents

`docs/` holds the Markdown source of the **four** legal documents: the privacy
policy, the account-deletion page Play links to, the terms of use, and the child
safety standards. It is source only — nothing in the repository renders or
publishes it.

**The published copies the app and the store listing point at live on the
studio's own domain** —
`onlymaxon.com/apps/yodin/{privacy,terms,delete-account,child-safety-standards}/`
— which is why the repository no longer carries the GitHub Pages setup that used
to serve them from a contributor's personal account. The
first three URLs live in one place, `src/config/links.ts`; the fourth is only
referenced from the published terms and from the Play declaration, so the app
does not link it. Note the path segments differ from the Markdown filenames
(`/privacy/`, not `/privacy-policy/`). Because the published pages and `docs/`
are two copies, **a change to either has to be mirrored to the other**; `docs/`
is the source of truth for wording.

**`child-safety-standards.md` exists because Play rejected the app without it.**
The Child Safety Standards policy applies to every app in the Social category and
is **not** waived by declaring an 18+ target audience — that assumption cost one
review cycle. Google validates the document itself, so it must stay a plain HTML
page (never a PDF), load without errors, name the app or the developer exactly as
the store listing shows them, explicitly prohibit CSAE, and carry a child-safety
point of contact. The Play declaration repeats the same URL and contact, so the
two must not drift apart.

`TERMS_VERSION` in `config/links.ts` bumps only on a **material** change to the
terms, not on every edit: bumping means a new build and eventually re-asking
existing users to accept. The published page's "Last updated" date moves freely;
the constant does not. (The 2026-10-05 edit, which spelled out the existing CSAE
prohibition and linked the standards, deliberately left it at `2026-10-04`.)

In the app: the terms are linked from the welcome screen, from the signup and
sign-in gate, and from Profile ▸ Settings; the privacy policy from the same
three places. Settings deliberately
links the *published policy* rather than an in-app summary — the old summary had
gone stale against the real document (it predated Algolia and the post-deletion
email hash) and a stale summary that contradicts the policy is worse than none.
`play-store-listing.md` is excluded from the build — it is internal working copy.
Jekyll only renders Markdown that carries front matter; without it the file is
served as raw text.

---

## 10. Security model

### Firestore rules (`firestore.rules`)
- `isVerified()` (email_verified) is required to create posts/discussions/
  replies/comments/reports.
- `notBlocked()` gates comment/reply creation on the ban timestamp.
- Content updates are **field-scoped**: votes may only touch `likes/dislikes`
  and only add/remove the caller's own uid (`ownUidArrayChange`); saves only
  `savedBy`; RSVP only `participants` (and respects the cap); accepting an
  answer only the three accepted-* fields and only once.
- Comment likes reuse `ownUidArrayChange` and may touch nothing but `likes`;
  the comment's text and author stay immutable.
- `points`, `feedScore`, `engagement`, counters are **not** client-writable.
- Notifications: recipient reads/updates(`read`)/deletes; any user creates only
  with `fromUserId == self` and a type in the allowed client set
  (`reply | accepted | participant | mention`). The rest are Admin-SDK only, and
  each for a reason: moderation notices (`removed`, `blocked`) so nobody can
  forge "you were banned"; the `event` fan-out because no client should address
  someone else's inbox; and `follow`, because a follow is recorded on the
  follower's own document, so the server can confirm it happened — a
  client-written one would be an unverifiable claim that anybody could send
  without following at all (`onUserFollowed`).
- Reports: create requires verified + `reportedBy == self` + `status ==
  'pending'`; read/update/delete are moderator-only.
- `hasBlockedMe(uid)` gates comment creates, reply creates and **every**
  notification create. It reads a private block list through `exists()`, which
  rules evaluate with full access — enforcement without exposing the list.
- `users/{uid}/blocked/**` is owner-only; `users/{uid}/blockedBy/**` is
  owner-readable and server-written; `blockedEmails/**` denies clients outright.

### Storage rules (`storage.rules`)
- `avatars/{uid}/…` — write requires `request.auth.uid == uid` + image + <5 MB.
- `posts/{postId}/…` and `discussions/{discussionId}/…` — image <5 MB **or**
  video <20 MB.

### Cloud Functions — 20, all in `europe-west1`
`index.ts` holds the 11 content triggers: Algolia create/update/delete sync;
feedScore seeding & recompute; comment/reply counters; `engagement` maintenance;
points award on accepted answer; `onReportUpdated` moderation pipeline.
`accountDeletion.ts` adds `deleteAccount` + `onUserProfileCreated`,
`blocking.ts` adds `onBlockCreated` + `onBlockDeleted` (§9), and
`microsoftAuth.ts` adds the `microsoftSignIn` callable (below). `push.ts` and
`shareLink.ts` adds the public `shareLink` request handler behind the Hosting
rewrite (§5). `push.ts` and
`apns.ts` add no function of their own — they are called from
`onNotificationCreated` and `onPostCreated` (§5). Secrets (Algolia Write key,
`EMAIL_HASH_KEY`, `MICROSOFT_CLIENT_ID`, `APPLE_SIWA_KEY` + `APPLE_SIWA_KEY_ID`,
`APPLE_APNS_KEY` + `APPLE_APNS_KEY_ID`, `APPLE_TEAM_ID`) live in Secret Manager,
never on the client. A secret not declared on the function it is used from is
simply absent at runtime, so `onNotificationCreated` carries `APNS_SECRETS`
explicitly.

> **Region trap.** `setGlobalOptions({ region })` is a call in the *body* of
> `index.ts`, while modules it imports at the top define their functions first —
> they never see it. Firestore triggers survive this (their region comes from the
> database location), but a callable silently deploys to `us-central1`, which for
> account deletion meant processing an EU user's data in the US. Both extra
> modules pin the region explicitly; do the same in any new one.

> **Runtime IAM.** Functions run as `411063608880-compute@developer…`, which has
> only the roles someone granted by hand — not Editor. It needed
> `roles/datastore.user` once (silent trigger failures for months) and
> `roles/firebaseauth.admin` for deletion. A new capability may well need another.
> `createCustomToken` is the next one: with no service-account key file on disk
> the Admin SDK signs through the IAM `signBlob` API, so the runtime account
> needs **`roles/iam.serviceAccountTokenCreator` on itself** or Microsoft
> sign-in fails at the last step with a permission error.

### Microsoft sign-in

Firebase Auth's own `microsoft.com` provider is unreachable from this app: its
server refuses a token obtained elsewhere (it cannot verify the audience, which
would allow replay across projects), and the JS SDK only offers
`signInWithPopup`/`signInWithRedirect`, both web-only. So the app runs the OAuth
code+PKCE flow itself and `microsoftSignIn` exchanges the resulting `id_token`
for a Firebase custom token. Firebase documents custom auth as a first-class
mechanism; this is not a workaround.

Why not the alternatives: `@react-native-firebase` has a native flow but would
rewrite every Firebase call and end Expo Go; a generic OIDC provider needs
Identity Platform **and** cannot work at all here — its config takes a single
issuer, while an Entra work-account `iss` is per-tenant, so "all organizations"
is unrepresentable. An Entra External ID / B2C tenant in front would restore a
constant issuer at the cost of a whole extra Azure product.

The Azure registration is multitenant (any organization + personal accounts) and
a **public client with no secret** — anything inside an APK can be unpacked, so
PKCE takes the secret's place. Consequences baked into the code:

- **Issuer and signing keys are derived from the token's own `tid`**, never
  constants. `tid` and `oid` are regex-checked as GUIDs first, since `tid` is
  interpolated into the JWKS URL.
- **Identity is `ms:{tid}:{oid}`.** Microsoft's docs say the `email` claim is
  mutable and "isn't guaranteed to be correct", so it is never an identity key.
- **Accounts are never merged by email.** A tenant admin can put any address on
  an account they control with no cross-tenant check (nOAuth, Descope 2023), so
  a collision returns `email-exists` and the user is told to use their password.
- **`xms_edov` ("does the tenant own this domain") is a string `"1"`/`"0"`**, so
  `=== true` silently fails. Personal accounts (tenant
  `9188040d-6c67-4c5b-b112-36a304b66dad`) are exempt — Microsoft verifies those
  itself.
- **The Auth user is created with `emailVerified: true`.** The Firestore rules
  gate every write on `request.auth.token.email_verified`; without it the user
  signs in and then silently cannot post or comment.
- **The profile doc is written server-side** (`ensureProfile`), because a
  provider sign-in skips `RegisterScreen` and the rules reject a `users/{uid}`
  create that omits `points == 0`. It also claims a generated handle and records
  `acceptedTermsAt`/`acceptedTermsVersion` — the clickwrap notice sits directly
  above the button, so the tap is the consent (GDPR Art. 7(1)).
- **`prompt=select_account` is not optional here.** The flow runs in a Custom
  Tab / `SFSafariViewController`, which shares cookies with the device browser,
  so without it a student who has opened their university portal once is signed
  in as that account before the page is drawn — no picker, no "use another
  account", and nothing in the app to change it, since the session belongs to
  Microsoft rather than to us. It costs one tap for somebody with a single
  account and is the difference between working and not for an audience that
  has two.
- **`app.json` carries `scheme: "app.yodin"`** for the redirect
  `app.yodin://auth/microsoft`. Native config: Expo Go cannot run this flow at
  all (the `auth.expo.io` proxy went away in SDK 48), so it needs a dev build or
  an APK.
- **A tenant that has not approved the app is a dead end, and it does not look
  like one.** This was written expecting "Need admin approval"; what actually
  arrives is `AADSTS700016` — *"Application with identifier … was not found in
  the directory …"* — on a tenant that disallows user consent, because the
  service principal is only created at the moment somebody consents and nobody
  there can. Confirmed in November 2026 against the Vistula tenant, with the
  registration correctly set to *All Microsoft account users*.

  The consequence is the part worth knowing. Entra shows that error on its own
  page and **does not redirect back** — it will not send anything to the
  redirect URI of an application it cannot find, which is right, and means no
  error ever reaches the app. `promptAsync` sees only the browser closing, so a
  blocked tenant is indistinguishable from a user backing out. The app used to
  treat both as `'cancelled'` and say nothing whatsoever; now
  `RegisterScreen.handleMicrosoft` answers with the neutral
  `auth.microsoftIncomplete` instead, which has to read sensibly for both.

  The fix is per tenant and outside the app: an admin opens
  `https://login.microsoftonline.com/{tenantId}/adminconsent?client_id={clientId}`
  once. That is Entra policy, not a bug — but with a university audience it is
  a recurring one, so Microsoft sign-in cannot be relied on as the main way in.

⚠️ On iOS, App Store rule **4.8** triggers on the first third-party login
provider: shipping this there also requires Sign in with Apple.

---

## 11. UI conventions & design system

**Design tokens** (`src/theme/`):
- `colors.ts` — `LightColors` / `DarkColors` via `useTheme()`. Palette is
  **locked 1:1 to the Figma design kit** (light = its `:root`, dark = `.dark`):
  brand violet (`#6C35DE` / `#8B5CF6`), airy lavender ground (`#F3F0FB`), white
  surfaces, and the kit's full token set — `primaryLight` (= its `--secondary`),
  `muted` (quiet fill behind inactive chips, pills and the chat composer),
  `secondaryText` (= `--secondary-foreground`: the text/icon colour on a
  `primaryLight` surface — equals `primary` in light, a lighter lavender
  `#C4B5F7` in dark), `textSecondary` (= `--muted-foreground`, which also colours
  inactive tab-bar items).
- `CATEGORY_META` also lives in `colors.ts` (not a separate file): per-category
  emoji + accent mirroring the kit's badge palette — news `#4F46E5`, events
  coral, places emerald, lifestyle amber `#F59E0B`. Feed filter chips, feed/detail
  category badges and the New Post chips all read it, so the four surfaces cannot
  drift apart.
- The nav bar's centre "+" is an `expo-linear-gradient` 135° violet ramp, as in
  the kit; its unread badge is coral, not the error red.
- `spacing.ts` — `Spacing` (4·8·12·16·20·24·32) and `Radius` (sm/md/lg/pill).
  Use these instead of magic numbers.
- `typography.ts` — font sizes + weight constants.

**Shared UI components** (`src/components/`) — build screens from these; don't
re-implement per screen:
- `Card` — standard surface (white, radius `lg`, soft brand-tinted shadow,
  `onPress` optional). Pass `style` to override (e.g. the answered variant).
- `Avatar` — photo or initials, any `size`, `onPress` optional.
- `Chip` — filter pill (`active` = filled brand).
- `EmptyState` — empty-list block.
- `EventDateBlock` — compact day/month block + locale-formatted when/where line
  for `events` posts carrying an `eventDate` (used by Feed + PostDetail).
- Feed and Forum are the reference screens built on these; roll the same set out
  when restyling others.

**Font — Inter, via wrappers (important convention):** React 19 removed the
`Text.defaultProps` global-font shortcut and render-patching is unsafe on the new
architecture, so Inter is applied through drop-in wrappers:
- **Import `Text` from `components/AppText` and `TextInput` from
  `components/AppTextInput`, NOT from `react-native`.** They map the style's
  `fontWeight` to the matching Inter cut (custom fonts don't derive weights).
  New files must follow this or their text falls back to the system font.
- Fonts load in `App.tsx` via `useFonts` (`expo-font` + `@expo-google-fonts/inter`),
  gated before first render. Inter is a native asset → shows instantly in Expo Go,
  but a standalone/sideload build must be **rebuilt** to include it.

**Text direction — the layout does NOT mirror (important convention):**
Urdu, Arabic, Hebrew and Farsi are right-to-left, and the app deliberately does
*not* call `I18nManager.forceRTL`. It did once, and on a device that took the UI
apart: React Native mirrors `left`/`right` in every style but leaves `transform`
untouched, so both left drawers above — `position: 'absolute', left: 0` slid in
with `translateX: -WIDTH` — anchored to the right edge and then animated
themselves off-screen, and every hand-placed absolute child (the tab badge at
`right: -9`) went with them.
- `services/i18n.ts` pins the direction at module load with `allowRTL(false)` +
  `forceRTL(false)`. **Both are needed.** `isRTL` resolves as
  `forced || (allowRTL && the language is RTL)` and `allowRTL` *defaults to
  true*, so declaring `ur` in `app.json`'s `supportedLocales` is on its own
  enough for iOS to mirror the whole app with no JS involved.
- Those flags are native and read once at startup, so a session that began
  mirrored stays mirrored for its lifetime. `App.tsx` shows
  `settings.restartMessage` once, for exactly that launch.
- Direction lives on the **text** instead: pass `userContent` to `AppText` /
  `AppTextInput`, and `utils/textDirection` right-aligns it when the string's
  first strong character is RTL. Keyed on the string rather than the interface
  language — an Arabic post reads right-to-left for an English reader, and an
  English post reads left-to-right for an Urdu one.
- **UI chrome keeps its left alignment on purpose.** In a layout that is not
  mirrored, right-aligning a label inside a `flex: 1` row (the author name
  beside an avatar) only detaches it from the thing it labels.

**Other conventions:**
- Every screen builds dynamic styles with `makeStyles(colors, insets…)`;
  high-traffic screens memoize with `useMemo` (see §13).
- All user-facing text is i18n (`t(...)`); only brand strings are literal.
- Bottom-sheet modals: rounded top, drag handle, close button, footer action
  outside the ScrollView. FlatList screens pad `paddingBottom: 96`; headers pad
  `insets.top + 12`.
- **PostDetailModal** is one tall bottom sheet: the post is the FlatList
  `ListHeaderComponent`, comments follow in the same list, and the comment input
  is pinned at the bottom. `KeyboardAvoidingView` is unreliable inside a Modal,
  so the keyboard is handled manually (track its height → lift the input by it +
  pad the list tail via an animated footer). The nation filter and the profile
  side-menu are matching left drawers (both slide from the left, `yOdin` header
  + close ✕).

---

## 12. Shipping to Google Play

There is **no Android CI**: `.github/workflows/` only builds an unsigned iOS
`.ipa` for sideloading. The Play artifact is built locally.

`google-services.json` must be in the repo root **before** prebuild. It is
gitignored (same reasoning as `.env`) and `app.json` points at it, so on a fresh
clone `expo prebuild` does not warn — it throws
*"Cannot copy google-services.json …"* and the Android build cannot start:

```
npx firebase apps:sdkconfig ANDROID   1:411063608880:android:54f61679ba5bbfea28eff5 --out google-services.json
```

```
export JAVA_HOME="C:/Program Files/Android/Android Studio/jbr"   # JDK 21
export ANDROID_HOME="D:/Android"
rm -rf android                       # see the stale-manifest trap below
npx expo prebuild -p android --no-install
sh android/gradlew -p android bundleRelease --console=plain \n   -x lintVitalRelease -x lintVitalAnalyzeRelease -x lintVitalReportRelease
```

The upload keystore lives **outside the repo** (`D:\keystores\`), and
`plugins/withReleaseSigning.js` re-injects the signing config into
`android/app/build.gradle` on every prebuild by reading `YODIN_UPLOAD_*`
properties from the user-level `gradle.properties`. On a machine without those
properties the build silently falls back to the debug key — which Play rejects —
so **verify the signature, never the exit code**:

```
jarsigner -verify …/app-release.aab     # expect "jar verified"
```

Traps that cost real time here, all learned the hard way:
- The **system JDK is 26**; the Android Gradle Plugin cannot use it. Android
  Studio's bundled JBR (21) works. Always set `JAVA_HOME`.
- The project's `org.gradle.jvmargs` is 2 GB, which dies as *"Could not receive a
  message from the daemon"*. Raised to 6 GB in the **user-level**
  `gradle.properties` — user-level wins over project-level and survives prebuild
  wiping `android/`.
- **Never pipe `gradlew` through `tail`**: the pipeline's exit code becomes
  tail's, so a failed build reports success and the log is truncated.
- **Skip lint, or lose hours.** Since SDK 57's AGP, `lintVitalRelease` runs
  per module and on this machine turned a 22-minute build into 2h17m without
  finishing. It is static analysis of library code and has **no effect on the
  produced bundle**, hence the `-x` flags above. It does not hang — the daemon
  burns real CPU — so a log that is still being written is not progress;
  count `^> Task` lines against the module count (16) instead.
- **Editing `.env` does not make Gradle rebuild the JS bundle.** The inputs of
  `:app:createBundleReleaseJsAndAssets` are the JS sources; `.env` is not among
  them, so after changing an `EXPO_PUBLIC_*` value the task reports
  `UP-TO-DATE` and the APK silently ships the **old** value. The build says
  `BUILD SUCCESSFUL` and nothing warns. Cost us a round of "the fix did not
  work" on the Microsoft client id. Force it by deleting the generated bundle
  first:

  ```
  rm -rf android/app/build/generated/assets/react/release \
         android/app/build/intermediates/assets/release
  ```

  Then verify the value in the artifact rather than the file — extract
  `assets/index.android.bundle` from the APK and grep it. Hermes stores
  non-ASCII as UTF-16, so search both encodings or a Cyrillic string will look
  absent when it is there.
- **`expo prebuild` without `--clean` merges into the existing
  `AndroidManifest.xml`.** Config plugins only ever *add* permissions, so one
  dropped from a plugin's options survives from the previous generation and
  ships anyway — the build succeeds and the change is simply absent. But
  `--clean` fails with `EBUSY` while a Gradle daemon holds the lint cache,
  deleting `android/` only halfway. Stop the java daemons first (they can
  survive one kill — check and repeat), then `rm -rf android` and prebuild
  plain. `android/` is gitignored and fully regenerable.
- `android.versionCode` must be incremented for every upload; it is declared
  explicitly in `app.json` rather than left to default.
- Unzipping the AAB and grepping `base/assets/index.android.bundle` is the
  cheapest way to confirm a build actually picked up the latest JS and that the
  `EXPO_PUBLIC_*` config was inlined — a missing `.env` ships a dead app.

`store-assets/` holds the Play listing graphics (icon 512², feature graphic
1024×500, four phone screenshots) with the raw device captures under
`store-assets/source/`. `docs/play-store-listing.md` is the copy-paste source for
the listing text and the Data safety / content-rating answers; it is an internal
working document and is not published.

Two store answers move **with** the build that carries push, not before or after
it, because either order misdescribes what the shipped app does: Play ▸ Data
safety ▸ *Device or other IDs* → **Yes** (collected, linked to the user, App
functionality, not for tracking, not shared), and App Store Connect ▸ App Privacy
▸ *Identifiers → Device ID* → the same. The App Store one has to be clicked:
App Privacy is **not exposed in the App Store Connect API** (every
`appDataUsage…` path 404s), so unlike version metadata it cannot be driven from
`scripts/asc.py`. The privacy policy is published from `docs/privacy-policy.md`
by hand — editing the file changes nothing live, and it is now the file that
states push tokens are collected.

---

## 13. Known limitations & open items

These are **intentional deferrals or accepted trade-offs**, not accidental
bugs. Listed so nobody rediscovers them the hard way.

### Cost & abuse surface
- **Video is capped at 30s / 20 MB**, enforced twice: `utils/pickVideo.ts` on the
  client and `storage.rules` on the server — change both or the cap is cosmetic.
  Storage is cheap; **download bandwidth is the real cost**, which is why the feed
  renders only `videoPoster` and fetches the clip on tap. The limits halved
  (from 60s / 50 MB) once that was worked through. The numbers live in code and
  are interpolated into the error strings, so the 27 locales never quote a stale
  figure. There is **no budget alarm** in Google Cloud yet — that is the real
  backstop and it is still an open item.
- **An event post fans out one notification per follower**, and each of those
  documents fires `onNotificationCreated`, which reads the recipient's profile
  and token list and sends a push. So one post by an author with N followers
  costs N function invocations and 2N reads. Accepted at the current scale and
  deliberately not batched — the alternative is a second code path that does not
  hang off the notification document, which is what keeps the sender honest
  about the author's identity (§5). `setGlobalOptions` sets no `maxInstances`, so
  this is the first thing to look at if a popular account ever appears, and it is
  the same open item as the missing Cloud budget alarm above.
- `expo-media-library` pulls in `READ_MEDIA_VIDEO` and `READ_MEDIA_AUDIO`
  wholesale, but only images are read through it (the custom grid); video goes
  through the system picker, which needs no broad permission on Android 13+.
  Blocking the two unused permissions would shrink the Play declaration, but the
  video path calls `requestMediaLibraryPermissionsAsync()` and bails on denial,
  so it needs an Android device to verify before anyone touches it.

### Security
- **A released @handle can redirect an old share link to a different person.**
  `changeUsername()` deletes the old registry entry and creates the new one, so
  the freed handle is claimable. Links already shared as `yodin.app/u/<handle>`
  then resolve to whoever took the name. Sharing confirms the handle against the
  registry at the moment the link is built, which closes the stale-copy case but
  not this one; the real fix is a tombstone on released handles, which would also
  close handle squatting. Profile links by uid are unaffected.

- **Storage writes are now owner-scoped** (implemented 2026-07-25; was the top
  open item). Post/discussion media uploads to `posts/{uid}/{postId}/…` and
  `discussions/{uid}/{discussionId}/…`; `storage.rules` allows create/update only
  when `request.auth.uid ==` the `{uid}` path segment, and delete only for the
  author or a moderator. The legacy two-segment path (`posts/{postId}/…`) is kept
  readable so pre-existing images keep loading (their media isn't cleaned on
  delete — best-effort, negligible). It was described as "read-only" while its
  `allow delete` still said `request.auth != null`, i.e. **any signed-in user
  could delete anybody's legacy media**; ownership cannot be derived there at all
  because the first segment is a post id, not a uid. Narrowed to moderators
  2026-11-27. Safe because owner-scoping predates the public release, so only
  pre-launch test files sit under that path. Closes vandalism (overwriting another
  author's files) and cross-user planting. **Deploy coupling:** new code writes
  the 3-segment path that the *old* rules reject, so `firebase deploy --only
  storage` must land with/before the code or uploads silently fail. Residual: a
  user can still fill *their own* uid folder — full anti-abuse needs **Firebase
  App Check** (native config; tracked in the team's Trello, not a code task here).
- **Moderation fields are world-readable** (but no longer client-writable —
  see §8). `users` docs are readable by any authenticated user and include
  `commentBlockedUntil` / `moderationStrikes` / `banCount`. Firestore has no
  field-level read rules; to hide ban state, move these to a private
  subcollection (`users/{uid}/private/moderation`). Visibility is the residual;
  tampering is fixed.
- **Author identity on content is server-corrected** (implemented 2026-11-27).
  `authorName`, `authorPhoto`, `authorNationality` and `authorCountryCode` are
  copied into every post/discussion/comment/reply by the client, and the rules
  can only check `authorId == uid` — so a hand-rolled write could publish as
  "yOdin Official" with any avatar, or file content under a nationality the
  author does not have, which also pollutes the country filter. `fromUserName`
  on notifications was the same, and the more convincing phishing surface of
  the two since a forged notice sits in the same list as real ones.
  **Deliberately not fixed in rules:** the profile lives in a plain zustand
  store with no snapshot listener (`src/store/useAuthStore.ts`), so a strict
  equality check would reject *honest* content whenever a client's cached
  profile is stale — permission-denied, which `errorHandler` flattens to
  "something went wrong", for a post that was perfectly legitimate. Instead
  `functions/src/authorIdentity.ts` resolves the author's real identity and the
  four create triggers overwrite only the fields that disagree
  (`onNotificationCreated` is new, and does the same for `fromUserName` /
  `fromUserPhoto`). Honest content produces an empty diff and is never
  rewritten; `identityOf()` returns null for the `deleted` author and the
  `system` notification sender, so anonymised content and moderation notices
  are left exactly as written. In `onDiscussionCreated` the correction runs
  **before** the Algolia write, because that call throws on a bad secret or an
  outage and would otherwise skip the correction — and because the author
  fields are never re-synced to the index afterwards, a forged name would have
  stayed in search forever. Verified against the compiled triggers in the
  emulator (19 checks). Residual: the correction lands about a second after
  creation, so a forgery is briefly visible, and the author's own optimistic
  copy shows what they typed until the list reloads.
- **The `username` field and the handle registry are decoupled.**
  `usernames/{handle}` is create-only so handles stay unique, but
  `users/{uid}.username` is an ordinary owner-writable field and the profile
  header renders *that* — so a user can display a handle they do not own.
  Closing it in rules is impossible: `changeUsername` writes the registry entry
  and the profile field in one `writeBatch`, and rules see the pre-batch state,
  so an ownership check would always fail. Needs two sequential writes in the
  client, i.e. an app update.
- **Handle squatting is uncapped.** One account can claim unlimited handles; the
  format is now enforced server-side (`^[a-z0-9_]{3,20}$`, mirroring
  `USERNAME_RE`), but rules cannot count documents, so a per-user cap needs a
  function. The registry is also readable with no auth at all — deliberately:
  `RegisterScreen` checks availability before the user exists.
- **The public Algolia key is wider than search.** Its own ACL reads
  `['search', 'listIndexes', 'settings', 'browse']`, unscoped to any index and
  with no rate limit, and it ships in the bundle — so anyone who unpacks the app
  can dump the whole `discussions` index and bill queries to the account. It
  cannot write. Tighten in the Algolia dashboard: `search` only, scoped to
  `discussions`, with a per-IP limit.
- **Reputation can be farmed legitimately**: ask a question, answer it yourself,
  accept your own answer, `+1`. Three writes per point. Rules allow each step
  individually; stopping it means refusing self-acceptance in
  `acceptedReplyUpdate()`, which would also break the honest case of an author
  posting the answer they eventually found.
- Auth token lives in AsyncStorage, not SecureStore (deferred).
- App Check / Google Sign-In are deferred (need a dev build).
- **Terms of Use are consented to once, at registration — but shown on every
  way in.** Play requires acceptance *before* a user can create content, so the
  gate sits on the signup button rather than on the first post. Apple rejected
  1.1.0 build 7 under guideline 1.2 for the shape this used to have: the
  checkbox rendered only in register mode, and the clickwrap line sat *below*
  the provider buttons naming Microsoft only — so a reviewer signing in with an
  existing account, or tapping Sign in with Apple, met no agreement at all. The
  notice is now provider-neutral, carries the zero-tolerance sentence Apple
  asks for in so many words, and renders above every control that leads
  inwards: on `WelcomeScreen` under the two buttons, and in one bordered card
  on `RegisterScreen` in **both** modes. The checkbox stays register-only,
  because a returning user has already agreed and re-gating them on every login
  would be consent theatre, not consent. The document is hosted, not bundled,
  which keeps it editable without an app update but means it needs network to
  read. The acceptance **is recorded** — `users/{uid}.acceptedTermsAt` +
  `acceptedTermsVersion` (from `TERMS_VERSION` in `config/links.ts`), so there is
  an answer to "who agreed to what" rather than only a disabled button. Since
  2026-11-27 the two fields are also **immutable after creation** — the rules
  reject any client update that touches them — so they are evidence rather than
  an audit note. The remaining residual: if the terms change materially there is
  still no flow to re-ask existing users, and because the fields are now
  immutable a re-consent prompt has to be recorded server-side — bump
  `TERMS_VERSION`, then announcing it in the app (as §8 of the terms promises) is
  a manual job. The privacy policy is **notice, not consent**, so it is linked
  beside the checkbox rather than gated behind it.
- **The block list is private, the ban-evasion hash is not reversible, but
  neither hides the obvious.** A blocked person can infer the block from
  content disappearing; a banned person can register with a fresh address. Both
  are accepted: the point is friction and enforcement, not secrecy.

### Stability / correctness
- **`weightedSort` vs. server pagination** (§7): personalization re-ranks only
  within a page. Proper fix is to sort only the first page, or fold the weights
  into the server `feedScore`.
- **Unbounded profile queries.** `fetchUserPosts/Discussions`,
  `fetchSavedPosts/Discussions`, `fetchFollowers/Following` have no `limit()`.
  Fine for now; add pagination before any user accumulates thousands of items.
  (Left uncapped deliberately: adding a bare `limit` would silently hide older
  content with no "load more" UI.)
- **`engagement` vs. `feedScore` inputs.** "Question of the day" uses
  `engagement` (replies + votes); the forum `feedScore` recompute uses
  `replyCount*2` and ignores votes. Minor inconsistency; unify if it matters.
- **Blocked users are filtered on the client.** Firestore's `not-in` caps at ten
  values, so blocked authors cannot be excluded in the query. Consequences: a
  page of 20 sometimes renders fewer, and `replyCount`/`commentCount` still
  count hidden content — those counters are shared by everyone and cannot
  reflect one reader's block list.
- **Account deletion is not transactional.** It is a sequence of idempotent
  steps ending with the Auth record, so a failure mid-way is safe to retry, but
  between the first step and the last the account is partly gone. A single
  atomic delete is impossible across Auth, two buckets and many documents.

### Repository hygiene
- **Nine files are committed with CRLF** while `core.autocrlf=input` normalises
  on commit. Editing one with a tool that rewrites the file converts every line
  and turns a three-line change into a 750-line diff (`ForumScreen.tsx` did
  exactly this). Either preserve the endings when writing, or normalise all nine
  in a dedicated commit — never mixed into a feature change.

### Architecture / typing
- **`useFeedStore` is misnamed** (holds discussions). Rename deferred on purpose
  — it's woven through the whole forum flow and the rename is pure churn with a
  real risk of breaking that logic. Documented as a convention instead.
- **`navigation: any` / `route: any`** across screens. Introduce typed
  `NativeStackScreenProps` per stack when convenient.
- **Inline `renderItem` / card components** in the list screens are recreated
  each render, which limits `React.memo`. Extracting memoized card components is
  a worthwhile but non-trivial refactor (many closure deps), deferred to avoid a
  risky blind change.

---

## 14. Contributors

- **OnlyMaxon** — original author, `main`.
- **nikitashep** — feature PRs (media, moderation, filters, attachments, …).
