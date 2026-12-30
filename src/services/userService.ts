import {
  doc,
  getDoc,
  getDocs,
  updateDoc,
  arrayUnion,
  arrayRemove,
  collection,
  query,
  where,
  getCountFromServer,
  writeBatch,
  documentId,
  limit,
} from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { db, functions } from './firebase';
import { User } from '../types';

// ── Usernames (@handles) ─────────────────────────────────────────────────────
// The `usernames/{username}` collection is the authoritative uniqueness guard
// AND the @mention lookup index: doc id = the username, body = { uid }. A
// create-only security rule makes claiming a taken name fail atomically.

// True if the (already normalized) username is not yet claimed.
//
// Goes through a Cloud Function instead of reading the registry directly. The
// `usernames` rule no longer allows an anonymous `get` — it used to allow `read`
// to everyone, which in Firestore also means `list`, so the entire registry
// could be paged out: every handle plus the uid behind it, which the public
// share pages then turn into every profile's name, bio and avatar. This check
// runs on the signup form, before `createUserWithEmailAndPassword`, so there is
// no account to authenticate; the function exists for exactly that case and
// answers with a bare boolean.
export async function isUsernameAvailable(username: string): Promise<boolean> {
  const check = httpsCallable<{ username: string }, { available: boolean }>(
    functions,
    'checkUsername',
  );
  const { data } = await check({ username });
  return data.available === true;
}

// Resolve mentioned usernames → the uids that actually exist (deduped).
export async function resolveUsernames(usernames: string[]): Promise<string[]> {
  if (usernames.length === 0) return [];
  const snaps = await Promise.all(usernames.map((n) => getDoc(doc(db, 'usernames', n))));
  const uids = snaps
    .filter((s) => s.exists())
    .map((s) => s.data()?.uid as string | undefined)
    .filter((uid): uid is string => typeof uid === 'string');
  return Array.from(new Set(uids));
}

// The reverse of a @mention lookup, for a shared profile link. The segment in
// https://yodin.app/u/<segment> is a handle or a uid, and the two cannot be
// confused: a handle matches ^[a-z0-9_]{3,20}$ (the same rule firestore.rules
// enforces on the registry's document ids), while a uid is 28 characters or,
// for a Microsoft account, `ms:<tenant>:<object>`. The registry is asked first
// and is authoritative — users.username is only a denormalized copy.
export async function resolveHandleOrUid(segment: string): Promise<string | null> {
  if (!/^[a-z0-9_]{3,20}$/.test(segment)) return segment;
  const snap = await getDoc(doc(db, 'usernames', segment));
  const uid = snap.data()?.uid;
  return typeof uid === 'string' && uid ? uid : null;
}

// Which segment a profile share link should carry. The @handle reads far
// better than a 28-character uid, but users.username is a denormalized copy
// and the registry is the authority: if the two disagree (a rename that only
// half-applied, a handle since claimed by somebody else) the link would point
// at the wrong person, so it falls back to the uid, which cannot drift.
export async function profileLinkSegment(uid: string, username?: string): Promise<string> {
  if (!username) return uid;
  try {
    const snap = await getDoc(doc(db, 'usernames', username));
    return snap.data()?.uid === uid ? username : uid;
  } catch {
    return uid;
  }
}

// One atomic commit for a profile edit, including the @handle when it changed.
//
// It used to be two writes: a `changeUsername` batch (release the old registry
// entry, claim the new one, update the denormalized copy on the user doc) and
// then a separate `updateUserProfile` for the rest of the form. When the second
// failed, the server was already holding the new handle while the screen still
// showed the old one — registry and profile had moved, the name and bio had
// not, and the local store agreed with neither.
//
// Now it is one batch, so either the whole edit lands or none of it does.
// Releasing before claiming matters: the create-only rule on the new entry is
// what makes a handle taken in the race fail the *whole* batch, leaving the old
// name intact rather than released into nobody's hands.
export async function saveProfileEdit(
  uid: string,
  patch: Partial<User>,
  handle?: { from?: string; to: string },
): Promise<void> {
  const batch = writeBatch(db);
  if (handle) {
    if (handle.from) batch.delete(doc(db, 'usernames', handle.from));
    batch.set(doc(db, 'usernames', handle.to), { uid });
  }
  batch.update(doc(db, 'users', uid), {
    ...patch,
    ...(handle ? { username: handle.to } : {}),
  });
  await batch.commit();
}

// Following is stored as an array on the follower's own user document, so a
// follow/unfollow is just a self-update (allowed by the existing owner rule).
export async function followUser(myUid: string, targetUid: string): Promise<void> {
  await updateDoc(doc(db, 'users', myUid), { following: arrayUnion(targetUid) });
}

export async function unfollowUser(myUid: string, targetUid: string): Promise<void> {
  await updateDoc(doc(db, 'users', myUid), { following: arrayRemove(targetUid) });
}

// Followers = everyone whose `following` array contains this user.
export async function countFollowers(uid: string): Promise<number> {
  const snap = await getCountFromServer(
    query(collection(db, 'users'), where('following', 'array-contains', uid)),
  );
  return snap.data().count;
}

// Firestore caps an `in` filter at 30 values, so a longer list is split.
const ID_BATCH = 30;

// Resolve a list of uids to their user documents (missing/deleted ones dropped).
//
// One query per 30 uids instead of one read per uid. This feeds the follower and
// following screens, so a user with 200 followers was 200 round trips — billed
// as 200 reads and, worse, serialised over one connection, which is what made
// that screen slow rather than the rendering.
//
// `in` returns documents in no defined order, while the caller's array *is* the
// order the list is rendered in (the `following` array as the user built it), so
// the results are mapped back onto it rather than returned as they arrive. The
// query list is deduplicated; the output deliberately is not, matching what a
// per-uid fetch returned for a list that repeats one.
export async function fetchUsersByIds(uids: string[]): Promise<User[]> {
  if (uids.length === 0) return [];

  const unique = Array.from(new Set(uids));
  const chunks: string[][] = [];
  for (let i = 0; i < unique.length; i += ID_BATCH) chunks.push(unique.slice(i, i + ID_BATCH));

  const snaps = await Promise.all(
    chunks.map((ids) => getDocs(query(collection(db, 'users'), where(documentId(), 'in', ids)))),
  );

  const byId = new Map<string, User>();
  for (const snap of snaps) {
    for (const d of snap.docs) byId.set(d.id, { ...(d.data() as object), uid: d.id } as User);
  }
  return uids.map((id) => byId.get(id)).filter((u): u is User => u !== undefined);
}

// How many rows either follow list loads at once.
//
// It was unbounded: a popular account's follower screen pulled every one of them
// in a single query, and each of those documents carries its own `following`
// array (the rules allow up to 10 000 uids), so the payload was far larger than
// the names being rendered.
//
// A cap is not pagination — past this the list is simply cut, with nothing in
// the UI saying so. Unbounded was the worse of the two, and a cursor is the
// remaining step if the number ever gets near this.
export const FOLLOW_LIMIT = 200;

// The users who follow `uid` (their `following` array contains it).
export async function fetchFollowers(uid: string): Promise<User[]> {
  const snap = await getDocs(
    query(collection(db, 'users'), where('following', 'array-contains', uid), limit(FOLLOW_LIMIT)),
  );
  return snap.docs.map((d) => ({ ...(d.data() as object), uid: d.id } as User));
}

// The users `uid` follows (resolved from its own `following` array).
export async function fetchFollowing(uid: string): Promise<User[]> {
  const snap = await getDoc(doc(db, 'users', uid));
  const ids = (snap.exists() ? (snap.data().following as string[] | undefined) : undefined) ?? [];
  // Sliced before the fetch, not after: `fetchUsersByIds` batches by 30, so an
  // unbounded array is still an unbounded number of queries.
  return fetchUsersByIds(ids.slice(0, FOLLOW_LIMIT));
}