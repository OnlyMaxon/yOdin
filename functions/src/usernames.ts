import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { getFirestore } from 'firebase-admin/firestore';
import { str } from './authorIdentity';
import { REGION } from './region';

// ── Why handle availability needs a function at all ──────────────────────────
// `usernames/{handle} -> { uid }` is both the uniqueness guard and the @mention
// index, and its rule used to be `allow read: if true`. In Firestore `read`
// covers `list` as well as `get`, so the whole registry could be paged out by
// anyone — every handle in the app together with the uid behind it. Paired with
// the public share pages (`/u/<handle>`, rendered server-side by shareLink)
// that is a scrape of every profile's name, handle, bio and avatar.
//
// The rule is now `get: if true` with `list: if false`. The enumeration — the
// part that made this a scrape — is closed; a single lookup of a handle the
// caller already named is not, and deliberately so for now.
//
// `get` stays open because the versions already on the stores read this
// collection directly during sign-up, *before*
// `createUserWithEmailAndPassword` has run, so there is nobody to authenticate.
// Requiring auth today would not degrade those builds, it would stop new
// sign-ups on them outright. This callable is what makes the tightening
// possible later — it answers the availability question with no account and
// without handing out a uid — and firestore.rules carries the note about when
// that line can be flipped.
//
// What it gives away is one bit about one handle the caller already named —
// the same bit every signup form on the internet gives away, and the same bit
// the create-only rule would reveal on submit anyway. What it cannot do is hand
// out a list, or the uid behind a handle. `maxInstances` caps what hammering it
// can cost; App Check is the proper next step and is still deferred (it needs
// native configuration).
//
// Getter, not a module constant: index.ts calls initializeApp() in its body.
const db = () => getFirestore();


// Mirrors USERNAME_RE in src/utils/mentions.ts and the pattern firestore.rules
// enforces on the registry's document ids. Checked here too, because a document
// id containing "/" would address a different path entirely.
const USERNAME_RE = /^[a-z0-9_]{3,20}$/;

export const checkUsername = onCall(
  { region: REGION, maxInstances: 10 },
  async (request): Promise<{ available: boolean }> => {
    // Normalised, not rejected, when the caller sends "NotLower" or stray
    // spaces: this is the same trim+lowercase `normalizeUsername` applies on the
    // client, a registry id is always lowercase, and "NotLower" is a spelling of
    // the handle `notlower` rather than a different handle. Being stricter here
    // than the form that feeds it would buy nothing. What it must not do is
    // *trust* the client to have normalised — otherwise a direct caller could be
    // told a claimed handle is free.
    const username = str(request.data?.username).trim().toLowerCase();
    if (!USERNAME_RE.test(username)) {
      throw new HttpsError('invalid-argument', 'username-invalid');
    }

    const snap = await db().doc(`usernames/${username}`).get();
    // Only the boolean. The document's `uid` stays server-side: handing it out
    // would turn this into the lookup the rules were just closed to stop.
    return { available: !snap.exists };
  },
);
