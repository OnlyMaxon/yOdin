// The @handle registry, which was the one collection in the app readable —
// and therefore *listable* — by anybody at all.
//
// `usernames/{handle} -> { uid }` is both the uniqueness guard and the @mention
// index, and its rule was `allow read: if true`. In Firestore `read` means `get`
// **and** `list`, so the whole registry could be paged out: every handle in the
// app together with the uid behind it. The share pages (`/u/<handle>`) are
// rendered server-side for anonymous visitors by design, so that list turned
// into every profile's name, bio and avatar.
//
// The deny-list case below is the point of the whole change. The allow cases
// are not wishes either: @mentions, share links and the link builder each need
// a single `get`, and taking that away would break all three quietly.
const {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails,
} = require('@firebase/rules-unit-testing');
const { firestoreConfig, reporter } = require('./helpers');
const { doc, getDoc, getDocs, setDoc, deleteDoc, collection } = require('firebase/firestore');

const r = reporter();

const A = 'uidA', B = 'uidB';
const verified = (uid) => ({ sub: uid, email_verified: true });

(async () => {
  const env = await initializeTestEnvironment({
    projectId: 'demo-yodin',
    firestore: firestoreConfig(),
  });

  const as = (uid) => env.authenticatedContext(uid, verified(uid)).firestore();
  const anon = () => env.unauthenticatedContext().firestore();
  const check = (name, expect, fn) => r.check(name, expect, fn, { assertSucceeds, assertFails });

  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const d = ctx.firestore();
    await setDoc(doc(d, 'usernames', 'taken_by_a'), { uid: A });
    await setDoc(doc(d, 'usernames', 'taken_by_b'), { uid: B });
  });

  r.section('Enumeration — the hole this change closes');
  await check('anonymous cannot list the registry', 'deny',
    () => getDocs(collection(anon(), 'usernames')));
  await check('a signed-in user cannot list it either', 'deny',
    () => getDocs(collection(as(A), 'usernames')));

  r.section('Single lookups');
  await check('a signed-in user may read one named handle (@mentions, share links)', 'allow',
    () => getDoc(doc(as(A), 'usernames', 'taken_by_b')));
  // Asserts the CURRENT rule, which is deliberately still open, not the end
  // state. `registerUser` in the versions already on the stores reads this
  // collection before the account exists, so requiring auth today would stop
  // new sign-ups on them outright rather than merely degrade them. When 1.2.4+
  // is the floor in the wild, `get` becomes `request.auth != null` and this
  // expectation flips to 'deny' — the rule and this line change together.
  await check('anonymous may still read one named handle (staged, see firestore.rules)', 'allow',
    () => getDoc(doc(anon(), 'usernames', 'taken_by_a')));

  r.section('Claiming — unchanged, re-pinned');
  await check('may claim a free handle for themselves', 'allow',
    () => setDoc(doc(as(A), 'usernames', 'free_one'), { uid: A }));
  await check('may not claim a handle for somebody else', 'deny',
    () => setDoc(doc(as(A), 'usernames', 'free_two'), { uid: B }));
  await check('may not smuggle extra fields in', 'deny',
    () => setDoc(doc(as(A), 'usernames', 'free_three'), { uid: A, admin: true }));
  await check('may not claim a handle the format forbids', 'deny',
    () => setDoc(doc(as(A), 'usernames', 'No'), { uid: A }));
  await check('may not overwrite a handle already claimed (create-only = uniqueness)', 'deny',
    () => setDoc(doc(as(B), 'usernames', 'taken_by_a'), { uid: B }));
  await check('anonymous may not claim anything', 'deny',
    () => setDoc(doc(anon(), 'usernames', 'free_four'), { uid: A }));

  r.section('Releasing');
  await check('owner may release their own handle', 'allow',
    () => deleteDoc(doc(as(B), 'usernames', 'taken_by_b')));
  await check('may not release somebody else’s handle', 'deny',
    () => deleteDoc(doc(as(B), 'usernames', 'taken_by_a')));

  await env.cleanup();
  r.finish();
})();
