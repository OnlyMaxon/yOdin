import {
  onDocumentCreated,
  onDocumentDeleted,
  onDocumentUpdated,
} from 'firebase-functions/v2/firestore';
import { defineSecret } from 'firebase-functions/params';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { algoliasearch } from 'algoliasearch';
import { setGlobalOptions, logger } from 'firebase-functions';
import { DELETED_ID } from './accountDeletion';
import { identityOf, corrections, str, Identity } from './authorIdentity';
import { sendNotificationPush } from './push';
import { APNS_SECRETS } from './apns';
import { REGION } from './region';

// Firestore lives in eur3 — keep the functions on the same continent so triggers
// don't make a round trip to the US.
setGlobalOptions({ region: REGION });

initializeApp();
const db = getFirestore();

const ALGOLIA_APP_ID = defineSecret('ALGOLIA_APP_ID');
const ALGOLIA_WRITE_KEY = defineSecret('ALGOLIA_WRITE_KEY');
const INDEX = 'discussions';

function getClient() {
  return algoliasearch(ALGOLIA_APP_ID.value(), ALGOLIA_WRITE_KEY.value());
}

// Reddit-style "hot" score: a time baseline that grows for newer items plus a
// logarithmic engagement boost. Because it's anchored to absolute time it stays
// monotonic in createdAt — new content surfaces and old content sinks naturally,
// with no scheduled decay job. ~12.5 h of recency ≈ a 10× engagement jump.
const EPOCH_S = 1_700_000_000;
function hotScore(engagement: number, createdAtMs: number): number {
  const order = Math.log10(Math.max(engagement, 0) + 1);
  const seconds = createdAtMs / 1000 - EPOCH_S;
  return Number((order + seconds / 45000).toFixed(7));
}
function createdMs(data: FirebaseFirestore.DocumentData): number {
  return data.createdAt?.toMillis?.() ?? Date.now();
}

// New discussion → index in Algolia
export const onDiscussionCreated = onDocumentCreated(
  { document: 'discussions/{docId}', secrets: [ALGOLIA_APP_ID, ALGOLIA_WRITE_KEY] },
  async (event) => {
    const data = event.data?.data();
    if (!data) return;
    // Resolved before indexing, not after: Algolia is written once here and
    // onDiscussionUpdated never re-syncs the author fields, so a forged name
    // would otherwise sit in the search index forever even after the document
    // itself had been corrected.
    const truth = await identityOf(data.authorId);
    const author = truth ?? {
      authorName: str(data.authorName),
      authorPhoto: str(data.authorPhoto),
      authorNationality: str(data.authorNationality),
      authorCountryCode: str(data.authorCountryCode),
    };

    // Before Algolia, deliberately. Indexing can fail — a bad secret, an
    // outage, a rate limit — and this handler throws when it does, so anything
    // after that call simply does not run. The author correction is the half
    // that must not be skippable by an outage; a missing feed score only costs
    // the question some reach.
    // Logged rather than swallowed: the rules force feedScore to 0 on create,
    // so this write is the only thing that ever gives a question a real score.
    // If it fails there is no retry anywhere, and the question stays at 0 —
    // below every live question in the forum, which orders by feedScore — for
    // the rest of its life, invisibly. A silent catch here is a question that
    // simply never appears.
    await db.doc(`discussions/${event.params.docId}`)
      .update({
        feedScore: hotScore(0, createdMs(data)),
        ...(truth ? corrections(data, truth) : {}),
      })
      .catch((err: unknown) => {
        logger.error('discussion created: feedScore not set, question will not surface', {
          discussionId: event.params.docId,
          err: String(err),
        });
      });

    await getClient().saveObject({
      indexName: INDEX,
      body: {
        objectID: event.params.docId,
        _tags: [data.location ?? ''],
        question: data.question ?? '',
        authorId: data.authorId ?? '',
        authorName: author.authorName,
        authorPhoto: author.authorPhoto,
        authorNationality: author.authorNationality,
        authorCountryCode: author.authorCountryCode,
        location: data.location ?? '',
        replyCount: 0,
        // Seed the answered facet so the forum "answered/unanswered" search
        // filter has a value to match from the moment the doc is indexed.
        isAnswered: data.isAnswered ?? false,
        createdAt: data.createdAt?.toMillis?.() ?? Date.now(),
      },
    });
  },
);

// Tell everyone following the author that they posted an event.
//
// This has to live server-side. The fan-out writes one notification per
// follower, and a client may only write a notification it addresses itself —
// it cannot enumerate someone's followers, nor should it be able to write into
// other people's inboxes. The Admin SDK bypasses the rules that enforce that.
//
// Blocking severs the follow in both directions (see blocking.ts) — but only
// at the moment of the block. `following` lives on the follower's own
// document, so somebody who was blocked can write the id straight back in and
// keep receiving this fan-out, which puts the author's name and the title of
// their event on a lock screen the author blocked. The author's block list is
// therefore read once per event — one query, not one per follower — and
// anyone on it is dropped.
//
// Firestore caps a batch at 500 writes, so the fan-out is chunked. A failed
// chunk is swallowed rather than retried — a missing notification is not worth
// re-running the whole trigger and re-notifying everyone it already reached.
const NOTIFY_CHUNK = 400;

async function notifyFollowersOfEvent(
  postId: string,
  data: FirebaseFirestore.DocumentData,
  truth: Identity | null,
): Promise<void> {
  const authorId = str(data.authorId);
  if (!authorId || authorId === DELETED_ID) return;

  // Ids only; the block documents themselves are never read. A read that fails
  // abandons the fan-out rather than sending it unfiltered: these notices are
  // already treated as droppable (a failed chunk below is swallowed), and a
  // notice that does not arrive can be lived with where one that reaches a
  // blocked person cannot.
  const barred = await db
    .collection(`users/${authorId}/blocked`)
    .select()
    .get()
    .catch(() => null);
  if (!barred) {
    logger.warn('event: skipping fan-out, block list unreadable', { authorId });
    return;
  }
  const excluded = new Set(barred.docs.map((d) => d.id));

  // `select()` with no fields fetches document ids only — the profiles
  // themselves are never read, which keeps a popular author's fan-out cheap.
  const followers = await db
    .collection('users')
    .where('following', 'array-contains', authorId)
    .select()
    .get()
    .catch(() => null);
  if (!followers || followers.empty) return;

  const base = {
    type: 'event',
    fromUserId: authorId,
    // Prefer the profile's current name over the copy denormalised onto the
    // post, for the same reason onPostCreated corrects the post itself.
    fromUserName: truth?.authorName ?? str(data.authorName),
    fromUserPhoto: truth?.authorPhoto ?? str(data.authorPhoto),
    postId,
    postTitle: str(data.title),
    createdAt: FieldValue.serverTimestamp(),
    read: false,
  };

  for (let i = 0; i < followers.docs.length; i += NOTIFY_CHUNK) {
    const batch = db.batch();
    for (const follower of followers.docs.slice(i, i + NOTIFY_CHUNK)) {
      if (follower.id === authorId || excluded.has(follower.id)) continue;
      batch.set(db.collection('notifications').doc(), { ...base, toUserId: follower.id });
    }
    await batch.commit().catch(() => {});
  }
}

// Tell someone they were followed.
//
// Server-side, and not because of fan-out — this writes one document. A follow
// lives in the follower's own `following` array, so the server can see that it
// actually happened; a client-written notice would be an unverifiable claim
// that anybody could post to anybody's inbox without following at all. That is
// also why 'follow' is deliberately absent from the list of types
// firestore.rules lets a client create.
//
// A separate trigger from onUserProfileUpdated on purpose: that one returns
// immediately unless an identity field changed, and carries 512MiB and a
// 9-minute timeout for the sweep it may have to run. Following is neither.
const FOLLOW_BURST = 20;

// One notice per (follower → followed) pair, for as long as the recipient
// keeps it. Deleting it is what allows a later follow to speak up again, which
// is the right way round: they cleared it.
const followNoticeId = (from: string, to: string) => `follow_${from}_${to}`;

// gRPC status 6. `create` returns it when the document is already there.
const ALREADY_EXISTS = 6;

export const onUserFollowed = onDocumentUpdated('users/{uid}', async (event) => {
  const before = event.data?.before.data();
  const after = event.data?.after.data();
  if (!before || !after) return;

  const had = new Set<string>(
    Array.isArray(before.following) ? before.following.filter((v) => typeof v === 'string') : [],
  );
  const now: string[] = Array.isArray(after.following)
    ? after.following.filter((v): v is string => typeof v === 'string')
    : [];

  const followerId = event.params.uid;
  const added = now.filter((id) => !had.has(id) && id !== followerId && id !== DELETED_ID);
  if (added.length === 0) return;

  // One tap adds one id. A jump this size is the array being rewritten
  // wholesale — a restore, a migration, or someone driving the API — and
  // notifying everybody in it would be noise at best.
  if (added.length > FOLLOW_BURST) {
    logger.warn('follow: ignoring a bulk change to following', {
      followerId,
      added: added.length,
    });
    return;
  }

  // Blocking has to be enforced here, because it cannot be enforced in the
  // rules: `following` lives on the follower's own document, and a rule cannot
  // look inside an array to see whose id was just added. onBlockCreated breaks
  // the follow in both directions once, at the moment of the block — but
  // nothing stops the blocked person writing the id straight back in.
  //
  // Every notification a client writes is already checked this way
  // (`hasBlockedMe` in firestore.rules). This one is written by the Admin SDK,
  // which bypasses rules, so the same check belongs in the code. Without it a
  // block leaves a working channel to the blocker's notification list — and
  // their lock screen.
  //
  // A failed read counts as blocked. Staying quiet costs a notice; guessing
  // the other way puts a push in front of someone who asked not to hear from
  // this person.
  //
  // Both lists are read, the recipient's and the follower's own, because
  // firestore.rules closes both directions for every notification a client
  // writes (`hasBlockedMe` and `blockedByMe`). A notice is the one thing that
  // travels towards a person rather than away from them, so blocking someone
  // has to stop you ringing their phone as surely as it stops them ringing
  // yours — and a follow is a doorbell. The app hides the Follow button on a
  // profile you blocked, so this direction is only reachable by writing to
  // `following` directly; that is precisely the case the rules cannot see and
  // this function can.
  //
  // The follower's own list is one read for every target in the batch, so it
  // goes first and can answer for all of them at once.
  const ownBlocks = await db
    .collection(`users/${followerId}/blocked`)
    .select()
    .get()
    .catch(() => null);
  if (!ownBlocks) {
    logger.warn('follow: notices withheld, own block list unreadable', {
      followerId,
    });
    return;
  }
  const iBlocked = new Set(ownBlocks.docs.map((d) => d.id));

  const mutual = added.filter((id) => !iBlocked.has(id));
  if (mutual.length < added.length) {
    logger.info('follow: notice withheld, the follower blocked the recipient', {
      followerId,
      withheld: added.length - mutual.length,
    });
  }
  if (mutual.length === 0) return;

  const checked = await Promise.all(
    mutual.map((toUserId) =>
      db
        .doc(`users/${toUserId}/blocked/${followerId}`)
        .get()
        .then((snap) => (snap.exists ? null : toUserId))
        .catch(() => null),
    ),
  );
  const targets = checked.filter((id): id is string => id !== null);
  if (targets.length < mutual.length) {
    logger.info('follow: notice withheld, recipient blocked the follower', {
      followerId,
      withheld: mutual.length - targets.length,
    });
  }
  if (targets.length === 0) return;

  // The name is corrected again by onNotificationCreated, but taking it from
  // the profile here means the common case never needs correcting.
  const truth = await identityOf(followerId);
  const base = {
    type: 'follow',
    fromUserId: followerId,
    fromUserName: truth?.authorName ?? str(after.firstName),
    fromUserPhoto: truth?.authorPhoto ?? str(after.photoURL),
    createdAt: FieldValue.serverTimestamp(),
    read: false,
  };

  // `create` rather than a batched `set` on a fresh id, so the pair's own
  // document id is what makes a second notice impossible. Unfollowing and
  // following again is one tap each and costs the follower nothing; against a
  // random id it would write a new row — and fire a new push — every time
  // round, which is a way to keep somebody's phone lighting up all evening.
  //
  // Each write stands alone: one pair already notified must not take the rest
  // of a batch down with it. ALREADY_EXISTS is the deduplication working and
  // is not logged; anything else is.
  await Promise.all(
    targets.map((toUserId) =>
      db
        .collection('notifications')
        .doc(followNoticeId(followerId, toUserId))
        .create({ ...base, toUserId })
        .catch((err: { code?: number }) => {
          if (err?.code !== ALREADY_EXISTS) {
            logger.warn('follow: could not write notice', { followerId, err: String(err) });
          }
        }),
    ),
  );
});

// New post → seed its recency-based feed score (no onCreate Algolia for posts).
export const onPostCreated = onDocumentCreated('posts/{docId}', async (event) => {
  const data = event.data?.data();
  if (!data) return;
  const truth = await identityOf(data.authorId);
  await db.doc(`posts/${event.params.docId}`)
    .update({
      feedScore: hotScore(0, createdMs(data)),
      ...(truth ? corrections(data, truth) : {}),
    })
    .catch(() => {});

  if (data.category === 'events') {
    await notifyFollowersOfEvent(event.params.docId, data, truth);
  }
});

// Post deleted → take its comments with it
export const onPostDeleted = onDocumentDeleted('posts/{docId}', async (event) => {
  // `deletePost` removes only the post document, so the `comments`
  // subcollection used to survive its parent: invisible in the app, since
  // nothing reads comments without a post, but still stored and still billed —
  // and any report filed against one of them stayed open, pointing at content
  // no moderator could reach. Questions already had this (`onDiscussionDeleted`
  // sweeps `replies`); posts did not.
  //
  // `recursiveDelete` rather than a client batch for the same reason as there:
  // a batch is capped at 500 writes and 20 rule reads, which a busy post can
  // exceed, and the Admin SDK has neither limit.
  //
  // Each deletion still fires `onCommentDeleted`, whose `commentCount`
  // decrement then fails against the now-missing post and is swallowed by its
  // own `.catch`. Harmless, and the same already happens for replies — worth
  // knowing only because it costs one invocation per comment.
  await db.recursiveDelete(db.collection(`posts/${event.params.docId}/comments`)).catch(() => {});
});

// Discussion deleted → remove from Algolia
export const onDiscussionDeleted = onDocumentDeleted(
  { document: 'discussions/{docId}', secrets: [ALGOLIA_APP_ID, ALGOLIA_WRITE_KEY] },
  async (event) => {
    // Whatever replies the client could not take with it. Deleting a question
    // is defined to remove everything beneath it, but the client does that in a
    // single writeBatch — capped at 500 writes, and at 20 rule reads now that
    // the reply rule has to look up the question's author — so a heavily
    // answered question would leave its answers orphaned under a question that
    // no longer exists. The Admin SDK has neither limit.
    //
    // First, before the Algolia call: that call throws on a bad secret or an
    // outage, and anything after it would simply not run.
    await db
      .recursiveDelete(db.collection(`discussions/${event.params.docId}/replies`))
      .catch(() => {});
    await getClient().deleteObject({ indexName: INDEX, objectID: event.params.docId });
  },
);

// Discussion updated → sync replyCount and acceptedReplyId only when they change
export const onDiscussionUpdated = onDocumentUpdated(
  { document: 'discussions/{docId}', secrets: [ALGOLIA_APP_ID, ALGOLIA_WRITE_KEY] },
  async (event) => {
    const before = event.data?.before.data();
    const after = event.data?.after.data();
    if (!before || !after) return;

    const updates: Record<string, unknown> = {};

    if (before.replyCount !== after.replyCount) {
      updates.replyCount = after.replyCount;
      const newFeedScore = hotScore((after.replyCount ?? 0) * 2, createdMs(after));
      if ((before.feedScore ?? 0) !== newFeedScore) {
        await db.doc(`discussions/${event.params.docId}`).update({ feedScore: newFeedScore });
      }
    }
    // Keep the answered facet in sync so search's answered/unanswered filter
    // reflects reality (it flips true when an answer is accepted).
    if (before.isAnswered !== after.isAnswered) {
      updates.isAnswered = after.isAnswered ?? false;
    }
    if (after.acceptedReplyId && before.acceptedReplyId !== after.acceptedReplyId) {
      updates.acceptedReplyId = after.acceptedReplyId;
      if (after.acceptedReplyText) updates.acceptedReplyText = after.acceptedReplyText;
      if (after.acceptedReplyAuthorName) updates.acceptedReplyAuthorName = after.acceptedReplyAuthorName;

      // Award the reputation point here, server-side. The client cannot be
      // trusted to do this (it could increment any user's points arbitrarily).
      // We read the accepted reply to learn its author, then grant exactly +1.
      //
      // Never to the person who asked. The app hides the accept button on your
      // own answer (`canAccept` in DiscussionDetailScreen), but that is a
      // client-side guard on a server-side award: the rules let the question's
      // author accept any reply under it, their own included, so a hand-rolled
      // write earned a point for asking and answering yourself. Repeatable with
      // every new question, and deleting the question afterwards kept the point
      // — the refund in onReplyDeleted returns early once the parent is gone.
      // Checked here rather than in the rules because the rules cannot see who
      // wrote the reply an id points at without spending a document read on
      // every accept.
      try {
        const replySnap = await db
          .doc(`discussions/${event.params.docId}/replies/${after.acceptedReplyId}`)
          .get();
        const authorId = replySnap.get('authorId') as string | undefined;
        if (authorId && authorId !== str(after.authorId)) {
          await db.doc(`users/${authorId}`).update({ points: FieldValue.increment(1) });
        }
      } catch {
        // Point award is best-effort; a failure must not block the Algolia sync.
      }
    } else if (before.acceptedReplyId && !after.acceptedReplyId) {
      // The other direction: onReplyDeleted reopened the question because its
      // accepted answer was removed. The index keeps its own copy of that
      // answer, and search results are built straight from the hit for any
      // question not already in the client's store — so without this leg the
      // removed text would go on being shown in search long after it had been
      // cleared from the document.
      updates.acceptedReplyId = '';
      updates.acceptedReplyText = '';
      updates.acceptedReplyAuthorName = '';
    }

    // Account deletion blanks the accepted answer's author without touching
    // acceptedReplyId, so the name has to sync on its own as well.
    if (before.acceptedReplyAuthorName !== after.acceptedReplyAuthorName) {
      updates.acceptedReplyAuthorName = after.acceptedReplyAuthorName ?? '';
    }

    // The index carries its own copy of the author's name, avatar and flag, and
    // until now nothing ever resynced them: a question indexed at creation kept
    // that avatar forever. identitySweep.ts rewrites them on the document when
    // someone edits their profile, and this is the leg that carries the change
    // into search. It also covers the create-time correction in
    // onDiscussionCreated when a forged identity is overwritten.
    for (const field of [
      'authorName',
      'authorPhoto',
      'authorNationality',
      'authorCountryCode',
    ]) {
      if (before[field] !== after[field]) updates[field] = after[field] ?? '';
    }

    if (Object.keys(updates).length === 0) return;

    await getClient().partialUpdateObject({
      indexName: INDEX,
      objectID: event.params.docId,
      attributesToUpdate: updates,
    });
  },
);

// Post liked or commented → recompute feedScore server-side
export const onPostUpdated = onDocumentUpdated(
  { document: 'posts/{docId}' },
  async (event) => {
    const before = event.data?.before.data();
    const after = event.data?.after.data();
    if (!before || !after) return;

    const likesChanged = (before.likes?.length ?? 0) !== (after.likes?.length ?? 0);
    const commentCountChanged = (before.commentCount ?? 0) !== (after.commentCount ?? 0);
    if (!likesChanged && !commentCountChanged) return;

    const engagement = (after.likes?.length ?? 0) * 3 + (after.commentCount ?? 0) * 2;
    const newFeedScore = hotScore(engagement, createdMs(after));
    if ((before.feedScore ?? 0) !== newFeedScore) {
      await db.doc(`posts/${event.params.docId}`).update({ feedScore: newFeedScore });
    }
  },
);

// ── Counters maintained server-side ──────────────────────────────────────────
// The client no longer increments commentCount/replyCount (which fed feedScore
// and was forgeable). Counts are derived from the actual sub-documents here, so
// they can't be inflated without real content. (.catch swallows the case where
// the parent was already deleted — e.g. a discussion delete that batch-removes
// its replies.)

export const onCommentCreated = onDocumentCreated(
  'posts/{postId}/comments/{commentId}',
  async (event) => {
    await db.doc(`posts/${event.params.postId}`)
      .update({ commentCount: FieldValue.increment(1) })
      .catch(() => {});
    await correctAuthor(event);
  },
);

export const onCommentDeleted = onDocumentDeleted(
  'posts/{postId}/comments/{commentId}',
  async (event) => {
    await db.doc(`posts/${event.params.postId}`)
      .update({ commentCount: FieldValue.increment(-1) })
      .catch(() => {});
  },
);

export const onReplyCreated = onDocumentCreated(
  'discussions/{discussionId}/replies/{replyId}',
  async (event) => {
    // A new reply adds 1 comment of activity (its votes start at 0).
    await db.doc(`discussions/${event.params.discussionId}`)
      .update({ replyCount: FieldValue.increment(1), engagement: FieldValue.increment(1) })
      .catch(() => {});
    await correctAuthor(event);
  },
);

export const onReplyDeleted = onDocumentDeleted(
  'discussions/{discussionId}/replies/{replyId}',
  async (event) => {
    const r = event.data?.data();
    const votes = (r?.likes?.length ?? 0) + (r?.dislikes?.length ?? 0);
    const discRef = db.doc(`discussions/${event.params.discussionId}`);
    await discRef
      .update({
        replyCount: FieldValue.increment(-1),
        engagement: FieldValue.increment(-(1 + votes)),
      })
      .catch(() => {});

    // Reopening the question when its accepted answer is deleted has to happen
    // here, because no client can do it: `acceptedReplyUpdate` in
    // firestore.rules only lets the field be written while it is still null, so
    // once set it is immutable to the question author and to moderators alike.
    //
    // Left alone, a moderator removing a reported accepted answer leaves the
    // removed text still rendered on the forum card, the question stuck in the
    // "answered" filter, and the thread closed to new replies for good — the
    // one action whose whole point is that the content disappears.
    const snap = await discRef.get().catch(() => null);
    if (!snap?.exists || snap.get('acceptedReplyId') !== event.params.replyId) return;

    await discRef
      .update({
        acceptedReplyId: FieldValue.delete(),
        acceptedReplyText: FieldValue.delete(),
        acceptedReplyAuthorName: FieldValue.delete(),
        isAnswered: false,
      })
      .catch((err: unknown) => {
        logger.error('reply deleted: could not reopen the question', {
          discussionId: event.params.discussionId,
          err: String(err),
        });
      });

    // And the reputation goes back with it. onDiscussionUpdated grants +1 on
    // every transition of acceptedReplyId to a new value, so without this the
    // reopen above would turn into a points faucet: accept, let the author
    // delete the answer, accept again, repeat. Taking the point back also
    // stands on its own — an answer a moderator removed should not keep
    // earning reputation.
    //
    // Floored at zero in a transaction rather than a bare increment(-1),
    // because the award itself is best-effort (its failure is swallowed in
    // onDiscussionUpdated) and an unmatched decrement would otherwise show a
    // negative score on the profile.
    const authorId = str(r?.authorId);
    if (!authorId || authorId === DELETED_ID) return;
    // Mirrors the award exactly. No point is granted when the question's author
    // accepts their own answer, so taking one back here would charge them for
    // something they were never given — the floor at zero hides it on a new
    // account and silently costs a point on an established one.
    if (authorId === str(snap.get('authorId'))) return;
    const userRef = db.doc(`users/${authorId}`);
    await db.runTransaction(async (tx) => {
      const u = await tx.get(userRef);
      if (!u.exists) return;
      const points = Number(u.get('points') ?? 0);
      tx.update(userRef, { points: Math.max(0, points - 1) });
    }).catch((err: unknown) => {
      logger.warn('reply deleted: could not take the point back', {
        authorId,
        err: String(err),
      });
    });
  },
);

// Comments and replies are corrected on their own document rather than folded
// into an existing write, because the counter update above targets the parent.
// Safe against loops: there is no onCommentUpdated, and onReplyUpdated only
// acts when the vote count changes, which this never does.
async function correctAuthor(event: {
  data?: { data: () => FirebaseFirestore.DocumentData; ref: FirebaseFirestore.DocumentReference };
}): Promise<void> {
  const snap = event.data;
  if (!snap) return;
  const data = snap.data();
  const truth = await identityOf(data.authorId);
  if (!truth) return;
  const fix = corrections(data, truth);
  if (Object.keys(fix).length === 0) return;
  await snap.ref.update(fix).catch(() => {});
}

// `fromUserName` / `fromUserPhoto` are written by the client, so a notification
// can arrive looking like it came from "yOdin Support" — and it lands in the
// same list as the real ones, which makes it the most convincing phishing
// surface in the app. Corrected from the sender's own profile. Moderation
// notices are sent by the Admin SDK with `fromUserId: 'system'`, which has no
// profile, so identityOf() returns null and those are left untouched.
export const onNotificationCreated = onDocumentCreated(
  { document: 'notifications/{docId}', secrets: APNS_SECRETS },
  async (event) => {
    const snap = event.data;
    if (!snap) return;
    const data = snap.data();
    const truth = await identityOf(data.fromUserId);
    if (truth) {
      const fix: Record<string, string> = {};
      if (str(data.fromUserName) !== truth.authorName) fix.fromUserName = truth.authorName;
      if (str(data.fromUserPhoto) !== truth.authorPhoto) fix.fromUserPhoto = truth.authorPhoto;
      if (Object.keys(fix).length > 0) await snap.ref.update(fix).catch(() => {});
    }

    // Push last, and with the corrected name: this is the same spoofing
    // surface as above, only on the lock screen, where it is read with less
    // suspicion than a row in a list. A moderation notice has no sender
    // profile, so truth is null and the empty name makes the push speak as
    // the app.
    await sendNotificationPush(data, truth?.authorName ?? '');
  },
);

// ── Moderation: removal notice + escalating comment ban ──────────────────────
// When a moderator marks a report 'removed', notify the author and add a strike.
// Strikes are only added on moderator-confirmed removals (not raw reports), so
// the ban can't be farmed. Every 5 strikes triggers a comment ban that escalates
// 3 days → 7 days → 30 days. The ban is enforced by the Firestore rules, which
// reject comment/reply creates while `now < commentBlockedUntil`.
const BAN_THRESHOLD = 5;
const DAY_MS = 24 * 60 * 60 * 1000;
function banDurationMs(banCount: number): number {
  if (banCount <= 1) return 3 * DAY_MS;
  if (banCount === 2) return 7 * DAY_MS;
  return 30 * DAY_MS;
}

// ── Report integrity ─────────────────────────────────────────────────────────
// Everything a report says about its target is written by whoever filed it, and
// firestore.rules checks none of it: only `reportedBy`, `targetType` and
// `status` are constrained. `targetAuthorId` is the dangerous one — it is what
// onReportUpdated strikes, and five strikes are a comment ban. A reporter could
// file against their own harmless comment while naming somebody else as its
// author, and the moderator's one tap landed the strike on that person. The
// moderator cannot catch it either: the author id is not on screen, and the
// content they open is whatever `targetId` points at.
//
// So the claim is replaced with the truth at creation, the same way
// authorIdentity.ts replaces a forged author on a post. Creation is the only
// moment this can be done: `removeReportedContent` deletes the content *before*
// flipping the status to 'removed', so by the time onReportUpdated runs there is
// nothing left to read.
//
// A target that cannot be resolved leaves an empty author rather than the
// claimed one. onReportUpdated already returns on a falsy id, so the report
// stays reviewable and removable while striking nobody — which is the right way
// round for a report against something already gone.
const TARGET_SHAPE: Record<string, RegExp> = {
  post: /^posts\/[^/]+$/,
  discussion: /^discussions\/[^/]+$/,
  comment: /^posts\/[^/]+\/comments\/[^/]+$/,
  reply: /^discussions\/[^/]+\/replies\/[^/]+$/,
};

// The path is rebuilt from `targetType` + `targetId` rather than trusted, and
// a supplied `targetPath` only survives if it matches the shape for its type
// *and* ends in the same id. Otherwise a report could carry a path to one
// document and an id pointing at another, and the two halves of the moderator's
// action — what they read and what gets deleted — would disagree.
function reportTargetPath(data: FirebaseFirestore.DocumentData): string | null {
  const type = str(data.targetType);
  const id = str(data.targetId);
  const shape = TARGET_SHAPE[type];
  if (!shape || !id || id.includes('/')) return null;

  if (type === 'post') return `posts/${id}`;
  if (type === 'discussion') return `discussions/${id}`;

  // A nested comment or reply cannot be addressed without its parent, and only
  // the client knows it, so here the supplied path is the input — validated,
  // not trusted.
  const path = str(data.targetPath);
  if (!shape.test(path) || path.split('/').pop() !== id) return null;
  return path;
}

export const onReportCreated = onDocumentCreated('reports/{reportId}', async (event) => {
  const snap = event.data;
  if (!snap) return;
  const data = snap.data();
  const claimed = str(data.targetAuthorId);

  const path = reportTargetPath(data);
  const target = path ? await db.doc(path).get().catch(() => null) : null;
  const truth = target?.exists ? str(target.get('authorId')) : '';

  if (truth === claimed) return;
  // Logged whenever the two differ, because a mismatch is either an attempt at
  // this or a client bug, and both are worth seeing. The claimed id is recorded
  // and the report's own id with it, so a pattern from one account is findable.
  logger.warn('report: target author corrected', {
    reportId: event.params.reportId,
    reportedBy: str(data.reportedBy),
    claimed,
    resolved: truth || '(unresolved)',
  });
  await snap.ref.update({ targetAuthorId: truth, targetPath: path ?? '' }).catch((err: unknown) => {
    // The claim stands if this write fails, so say so plainly: this is the one
    // path where a forged author could still reach onReportUpdated.
    logger.error('report: correction FAILED, the claimed author is still on the report', {
      reportId: event.params.reportId,
      claimed,
      err: String(err),
    });
  });
});

export const onReportUpdated = onDocumentUpdated('reports/{reportId}', async (event) => {
  const before = event.data?.before.data();
  const after = event.data?.after.data();
  if (!before || !after) return;
  // Only act on the pending → removed transition.
  if (before.status === after.status || after.status !== 'removed') return;

  const authorId: string | undefined = after.targetAuthorId;
  // Content left by a deleted account can still be removed, but there is
  // nobody left to notify or strike.
  if (!authorId || authorId === DELETED_ID) return;
  const snippet = String(after.targetTitle ?? '').slice(0, 140);

  // 1) Tell the author their content was removed.
  await db.collection('notifications').add({
    type: 'removed',
    toUserId: authorId,
    fromUserId: 'system',
    fromUserName: '',
    contentSnippet: snippet,
    createdAt: FieldValue.serverTimestamp(),
    read: false,
  }).catch(() => {});

  // 2) Add a strike; on every 5th, apply an escalating comment ban.
  const userRef = db.doc(`users/${authorId}`);
  let banDays = 0;
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(userRef);
    if (!snap.exists) return;
    const strikes = (snap.get('moderationStrikes') ?? 0) + 1;
    if (strikes < BAN_THRESHOLD) {
      tx.update(userRef, { moderationStrikes: strikes });
      return;
    }
    const banCount = (snap.get('banCount') ?? 0) + 1;
    const ms = banDurationMs(banCount);
    tx.update(userRef, {
      moderationStrikes: 0,
      banCount,
      commentBlockedUntil: Date.now() + ms,
    });
    banDays = Math.round(ms / DAY_MS);
  }).catch(() => {});

  // 3) Notify the user about the ban so they know why they can't comment.
  if (banDays > 0) {
    await db.collection('notifications').add({
      type: 'blocked',
      toUserId: authorId,
      fromUserId: 'system',
      fromUserName: '',
      blockDays: banDays,
      createdAt: FieldValue.serverTimestamp(),
      read: false,
    }).catch(() => {});
  }
});

// Reply voted (likes/dislikes changed) → adjust the parent question's activity.
export const onReplyUpdated = onDocumentUpdated(
  'discussions/{discussionId}/replies/{replyId}',
  async (event) => {
    const before = event.data?.before.data();
    const after = event.data?.after.data();
    if (!before || !after) return;
    const beforeVotes = (before.likes?.length ?? 0) + (before.dislikes?.length ?? 0);
    const afterVotes = (after.likes?.length ?? 0) + (after.dislikes?.length ?? 0);
    const delta = afterVotes - beforeVotes;
    if (delta === 0) return;
    await db.doc(`discussions/${event.params.discussionId}`)
      .update({ engagement: FieldValue.increment(delta) })
      .catch(() => {});
  },
);

export { deleteAccount, onUserProfileCreated } from './accountDeletion';
export { onUserProfileUpdated } from './identitySweep';
export { onBlockCreated, onBlockDeleted } from './blocking';
export { onPushTokenCreated } from './push';
export { microsoftSignIn } from './microsoftAuth';
export { appleEnsureProfile } from './appleAuth';
export { shareLink } from './shareLink';
export { checkUsername } from './usernames';
