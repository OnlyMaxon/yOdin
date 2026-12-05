import { onDocumentCreated } from 'firebase-functions/v2/firestore';
import { getFirestore } from 'firebase-admin/firestore';
import { getMessaging } from 'firebase-admin/messaging';
import { logger } from 'firebase-functions';
import { PUSH_STRINGS } from './pushStrings';
import { sendApns } from './apns';

// index.ts sets the global region in its body and imports this module at the
// top, so definitions here run before that call lands. Pinned explicitly.
const REGION = 'europe-west1';

// Every notification in the app is a Firestore document, and the in-app list
// renders it live through onSnapshot. That only works while the app is open —
// which is why nothing reached the lock screen before this.
//
// Rather than teach each of the seven places that create a notification to
// also send a push, this hangs off the document itself, inside the existing
// onNotificationCreated trigger. One place to change, and it covers moderation
// notices written by the Admin SDK and the social ones written by clients.
//
// It runs *after* that trigger's identity correction, and takes the corrected
// name as an argument rather than reading the document again. A client writes
// `fromUserName` itself, so an uncorrected one can read "yOdin Support" — and
// a push puts it on the lock screen, where it is more convincing than
// anywhere inside the app.
//
// Nothing here is allowed to throw: a notification that fails to reach a lock
// screen must not fail the trigger that wrote the document, which is why every
// call below swallows its error. That would otherwise leave nothing at all to
// look at when a push does not arrive — and the usual cause is configuration
// rather than code: a key enabled for the wrong environment, a missing secret,
// a notification type that `generate-push-strings.js` was never re-run for. So
// each of those says so in the log, and one line records that a send was
// attempted, which is what separates "nothing was delivered" from "nothing was
// sent". Tokens are never logged — a token identifies a device.

// Must match the channel the app creates in pushService.ts. Android drops a
// notification addressed to a channel that does not exist.
const CHANNEL_ID = 'default';

// sendEachForMulticast caps at 500 tokens per call. Nobody has 500 devices,
// but the loop costs nothing and removes the cliff.
const TOKEN_CHUNK = 500;

const MODERATION = new Set(['removed', 'blocked']);

function db() {
  return getFirestore();
}

// Body text in the recipient's language, falling back to English. i18next does
// the interpolation on the device; here only one placeholder ever appears, in
// the ban notice, so it is substituted directly rather than pulling in a
// templating dependency.
function pushBody(type: string, language: string, blockDays: number): string | null {
  const table = PUSH_STRINGS[language] ?? PUSH_STRINGS.en;
  const text = table?.[type] ?? PUSH_STRINGS.en?.[type];
  if (!text) return null;
  return text.replace('{{count}}', String(blockDays));
}

export async function sendNotificationPush(
  n: FirebaseFirestore.DocumentData,
  trustedName: string,
): Promise<void> {
  const toUserId: string = n.toUserId ?? '';
  if (!toUserId) return;

  // Tokens live in a subcollection rather than on the profile, because the
  // profile is readable by every signed-in user and a push token is not
  // something to hand out.
  const [profile, tokenDocs] = await Promise.all([
    db().doc(`users/${toUserId}`).get().catch(() => null),
    db().collection(`users/${toUserId}/pushTokens`).get().catch(() => null),
  ]);
  if (!tokenDocs) {
    logger.error('push: could not read tokens', { toUserId });
    return;
  }
  // Android tokens are FCM registration tokens and go through
  // firebase-admin; iOS tokens are raw APNs device tokens, which
  // firebase-admin cannot send to at all. The platform written at
  // registration is what tells them apart — see apns.ts.
  const all = tokenDocs.docs.map((d) => ({ token: d.id, platform: String(d.get('platform') ?? '') }));
  const fcmTokens = all.filter((t) => t.platform !== 'ios').map((t) => t.token);
  const apnsTokens = all.filter((t) => t.platform === 'ios').map((t) => t.token);
  // No registered device is the ordinary case — permission declined, or signed
  // in on the web. Nothing to report.
  if (all.length === 0) return;

  const type: string = n.type ?? '';
  const language: string = profile?.get('language') ?? 'en';
  const body = pushBody(type, language, Number(n.blockDays ?? 0));
  if (!body) {
    // A type with no string anywhere, English included: a new notification
    // type was added without re-running scripts/generate-push-strings.js.
    logger.warn('push: no text for notification type', { type, language });
    return;
  }

  // A social notice leads with who it came from, the way the in-app row
  // does. A moderation notice has no sender, so it speaks as the app.
  const title = MODERATION.has(type) || !trustedName ? 'yOdin' : trustedName;

  // What the app needs to open the right screen on tap. FCM data values must
  // be strings.
  const data: Record<string, string> = { type };
  // A follow carries no post or discussion — the thing to open is the person,
  // so the sender's id is what the tap routes on.
  if (n.fromUserId) data.fromUserId = String(n.fromUserId);
  if (n.postId) data.postId = String(n.postId);
  if (n.discussionId) data.discussionId = String(n.discussionId);
  if (n.discussionQuestion) data.discussionQuestion = String(n.discussionQuestion);

  const stale: string[] = [];
  let delivered = 0;

  for (let i = 0; i < fcmTokens.length; i += TOKEN_CHUNK) {
    const slice = fcmTokens.slice(i, i + TOKEN_CHUNK);
    const res = await getMessaging()
      .sendEachForMulticast({
        tokens: slice,
        notification: { title, body },
        data,
        android: { priority: 'high', notification: { channelId: CHANNEL_ID } },
      })
      .catch((err) => {
        logger.error('push: FCM send failed', { toUserId, tokens: slice.length, err: String(err) });
        return null;
      });
    if (!res) continue;
    delivered += res.successCount;

    // A token outlives the install it came from. FCM says so explicitly, and
    // keeping dead ones means every later send pays for them.
    res.responses.forEach((r, idx) => {
      const code = r.error?.code;
      if (!code) return;
      if (
        code === 'messaging/registration-token-not-registered' ||
        code === 'messaging/invalid-registration-token' ||
        code === 'messaging/invalid-argument'
      ) {
        stale.push(slice[idx]);
        return;
      }
      // Not about this token: a throttle, an outage, a missing channel.
      logger.warn('push: FCM rejected a send', { toUserId, code });
    });
  }

  const apns = await sendApns(apnsTokens, title, body, data).catch((err) => {
    // A missing or malformed key fails here, identically, for every
    // notification — and is otherwise completely silent.
    logger.error('push: APNs send failed outright', { toUserId, err: String(err) });
    // Every token counts as failed, or the `delivered` line below would
    // report the whole batch as delivered in exactly the case this log exists
    // to catch.
    return { stale: [] as string[], failed: apnsTokens.map(() => 'send-threw') };
  });
  stale.push(...apns.stale);
  delivered += apnsTokens.length - apns.failed.length;
  if (apns.failed.length > 0) {
    logger.warn('push: APNs refused', { toUserId, reasons: apns.failed });
  }

  // One line per notification, so an absent push can be told apart from an
  // absent attempt.
  logger.info('push: sent', { toUserId, type, android: fcmTokens.length, ios: apnsTokens.length, delivered });

  if (stale.length === 0) return;
  // A token can be reported dead by both legs of a retry, so the list is
  // flattened before it turns into deletes.
  const dead = [...new Set(stale)];
  logger.info('push: pruning dead tokens', { toUserId, count: dead.length });
  await Promise.all(
    dead.map((t) => db().doc(`users/${toUserId}/pushTokens/${t}`).delete().catch(() => {})),
  );
}

// ── One device, one owner ────────────────────────────────────────────────────
// `unregisterPush` drops this device's token before `signOut`, which covers the
// ordinary way of handing a phone to somebody else. It does not cover a
// reinstall or a cleared app without signing out first — and on iOS the APNs
// device token survives both, so the same token stays registered under the
// previous account. Its notifications then arrive on a lock screen somebody
// else is holding, which is a disclosure rather than an annoyance.
//
// Registering a token therefore evicts every other copy of it. The document id
// *is* the token, but a collection-group query cannot match on document id
// across different parents, so the token is repeated as a field — pinned by the
// rules to equal the id, so this cannot be aimed at someone else's device.
//
// Only creates, because that is the only moment ownership can change: an
// existing registration rewritten on launch is an update and this never fires
// for it.
export const onPushTokenCreated = onDocumentCreated(
  { region: REGION, document: 'users/{uid}/pushTokens/{token}' },
  async (event) => {
    const { uid, token } = event.params;
    // `select()` with no fields fetches ids only — the parent id is all that
    // is needed, and the tokens themselves never have to be read back.
    const copies = await db()
      .collectionGroup('pushTokens')
      .where('token', '==', token)
      .select()
      .get()
      .catch(() => null);
    if (!copies) {
      logger.error('push: could not sweep duplicate tokens', { uid });
      return;
    }

    const others = copies.docs.filter((d) => d.ref.parent.parent?.id !== uid);
    if (others.length === 0) return;

    logger.info('push: device changed hands, evicting old registrations', {
      uid,
      evicted: others.length,
    });
    await Promise.all(others.map((d) => d.ref.delete().catch(() => {})));
  },
);
