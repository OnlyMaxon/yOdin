// `checkUsername`, the callable that replaced the anonymous registry read.
//
// Closing `usernames` to unauthenticated reads took away the one lookup that
// legitimately has no account behind it: the signup form asks whether a handle
// is free *before* createUserWithEmailAndPassword runs. This function is that
// lookup, so the two things worth proving are that it answers at all without a
// caller identity, and that it answers with nothing but the boolean — handing
// back the uid would reopen exactly what the rules just closed.
//
// Needs the Functions emulator as well as Firestore — `npm run test:triggers`
// starts both. Expect 403s from defineSecret in the output and ignore them: the
// suite runs under `demo-yodin`, which has no Secret Manager.
const { initializeTestEnvironment } = require('@firebase/rules-unit-testing');
const { doc, setDoc } = require('firebase/firestore');
const { firestoreConfig, functionsPort, reporter } = require('./helpers');

const r = reporter();

const OWNER = 'owner_uid';
const URL = `http://127.0.0.1:${functionsPort()}/demo-yodin/europe-west1/checkUsername`;

// The callable protocol over plain HTTP: the payload is wrapped in `data`, a
// success comes back as `{ result: ... }` and a thrown HttpsError as
// `{ error: { message, status } }`. No Authorization header anywhere here —
// that is the point of the suite.
async function call(data) {
  const res = await fetch(URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ data }),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

(async () => {
  const env = await initializeTestEnvironment({
    projectId: 'demo-yodin',
    firestore: firestoreConfig(),
  });

  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'usernames', 'already_taken'), { uid: OWNER });
  });

  r.section('Answers without an account, which is the whole reason it exists');

  const free = await call({ username: 'nobody_has_this' });
  r.expect('a free handle comes back available',
    free.status === 200 && free.body?.result?.available === true,
    `status ${free.status}, body ${JSON.stringify(free.body).slice(0, 120)}`);

  const taken = await call({ username: 'already_taken' });
  r.expect('a claimed handle comes back unavailable',
    taken.status === 200 && taken.body?.result?.available === false,
    `status ${taken.status}, body ${JSON.stringify(taken.body).slice(0, 120)}`);

  r.section('It gives away the bit and nothing else');

  const serialised = JSON.stringify(taken.body);
  r.expect('the reply carries no uid',
    !serialised.includes(OWNER),
    `uid leaked in: ${serialised.slice(0, 160)}`);
  r.expect('the reply carries nothing but `available`',
    JSON.stringify(Object.keys(taken.body?.result ?? {}).sort()) === '["available"]',
    `keys: ${JSON.stringify(Object.keys(taken.body?.result ?? {}))}`);

  r.section('Input is validated server-side, not only in the form');

  // Each of these is rejected by the client too, which is exactly why the
  // server has to repeat it: a caller reaching the function directly never ran
  // the client.
  for (const [label, username] of [
    ['too short', 'ab'],
    ['too long', 'a'.repeat(21)],
    ['a dash', 'not-allowed'],
    ['a path separator', 'a/b'],
    ['empty', ''],
  ]) {
    const res = await call({ username });
    r.expect(`rejects ${label}`,
      res.status >= 400 && res.body?.error?.message === 'username-invalid',
      `status ${res.status}, body ${JSON.stringify(res.body).slice(0, 120)}`);
  }

  const missing = await call({});
  r.expect('rejects a missing username',
    missing.status >= 400 && missing.body?.error?.message === 'username-invalid',
    `status ${missing.status}, body ${JSON.stringify(missing.body).slice(0, 120)}`);

  r.section('Case and spacing are normalised, not rejected');

  // Deliberate, and the reason "NotLower" is absent from the rejection list
  // above: the server runs the same trim+lowercase the client's
  // `normalizeUsername` runs, because a registry id is always lowercase and
  // "NotLower" is a spelling of the handle `notlower`, not a different one.
  // Rejecting it would make the function stricter than the form that feeds it.
  //
  // It also has to be normalisation rather than trust: a caller that skipped
  // the client entirely must not be told that "Already_Taken" is free.
  const cased = await call({ username: ' Already_Taken ' });
  r.expect('“ Already_Taken ” resolves onto the claimed handle, not a free one',
    cased.status === 200 && cased.body?.result?.available === false,
    `status ${cased.status}, body ${JSON.stringify(cased.body).slice(0, 120)}`);

  await env.cleanup();
  r.finish();
})();
