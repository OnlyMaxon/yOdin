// Two things a client must not be able to decide for itself: who gets struck
// for a reported piece of content, and who earns a reputation point.
//
// Needs the Functions emulator as well as Firestore — `npm run test:triggers`
// starts both. Every write goes through withSecurityRulesDisabled on purpose:
// the question here is what the triggers do with a document once it exists, not
// what the rules let a client write. The rules deliberately do NOT check any of
// the report's target fields, which is exactly why the trigger has to.
//
// Expect noise in the output and ignore it: the suite runs under `demo-yodin`,
// so every defineSecret logs a 403 and onDiscussionCreated fails on its Algolia
// call. Neither touches what is measured here.
const { initializeTestEnvironment } = require('@firebase/rules-unit-testing');
const { doc, setDoc, getDoc, updateDoc } = require('firebase/firestore');
const { firestoreConfig, reporter, sleep, waitFor } = require('./helpers');

const r = reporter();

// The person whose account a forged report tries to get struck.
const VICTIM = 'victim_uid';
// The person who actually wrote the content.
const REAL_AUTHOR = 'real_author_uid';
const REPORTER = 'reporter_uid';

(async () => {
  const env = await initializeTestEnvironment({
    projectId: 'demo-yodin',
    firestore: firestoreConfig(),
  });

  async function write(fn) {
    await env.withSecurityRulesDisabled((ctx) => fn(ctx.firestore()));
  }
  async function read(path) {
    let snap;
    await env.withSecurityRulesDisabled(async (ctx) => {
      snap = await getDoc(doc(ctx.firestore(), path));
    });
    return snap;
  }

  // `targetAuthorId` is only settled once onReportCreated has either corrected
  // it or decided it was already right, and "already right" writes nothing at
  // all — so a plain waitFor on a changed value would hang on the honest case.
  // Every assertion that depends on the correction waits for the value it
  // expects; the honest case just sleeps past the trigger's window.
  const TRIGGER_WINDOW_MS = 4000;

  const TRIGGER_WAIT_MS = 45000;

  // Why the accepts below are fenced off by a wait rather than fired straight
  // after seeding, and why a longer timeout could never have fixed it:
  //
  // In the emulator `onDiscussionUpdated` always ends by throwing — it calls
  // Algolia, and there are no secrets under demo-yodin. The runtime reports
  // "Your function was killed because it raised an unhandled error" and drops
  // the socket. Concurrent invocations share that runtime process, so a sibling
  // invocation's in-flight Firestore write dies with it. The logs show it
  // plainly: two "Beginning execution" lines, one "Finished" after 6 ms — too
  // fast to have run a get() and an update().
  //
  // Inserting a reply starts exactly such a cascade: onReplyCreated raises
  // replyCount, that wakes onDiscussionUpdated, which writes feedScore, which
  // wakes it again. Accepting an answer in the middle of it put the awarding
  // invocation in the same process as a crashing one, and the +1 was lost —
  // twice in four runs. Waiting for the cascade to burn out first is the fix;
  // the sibling suites sleep between steps for the same reason.
  const CASCADE_SETTLE_MS = 8000;

  async function filedReport(id, fields) {
    await write((db) => setDoc(doc(db, 'reports', id), {
      reportedBy: REPORTER,
      reason: 'spam',
      status: 'pending',
      targetTitle: 'whatever the reporter typed here',
      ...fields,
    }));
  }

  await write(async (db) => {
    for (const uid of [VICTIM, REAL_AUTHOR, REPORTER]) {
      await setDoc(doc(db, 'users', uid), {
        uid, firstName: 'U', lastName: 'U', points: 0, moderationStrikes: 0, banCount: 0,
      });
    }
    // The content the forged report will point at. Authored by REAL_AUTHOR.
    await setDoc(doc(db, 'posts', 'p_real'), {
      authorId: REAL_AUTHOR, authorName: 'U U', title: 'a real post',
      description: 'posted by the real author', category: 'news',
      likes: [], dislikes: [], commentCount: 0, feedScore: 0,
    });
    await setDoc(doc(db, 'posts/p_real/comments', 'c_real'), {
      postId: 'p_real', authorId: REAL_AUTHOR, authorName: 'U U',
      text: 'a real comment', likes: [],
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  r.section('a report that names somebody else as the author is corrected');

  await filedReport('rep_forged', {
    targetType: 'post',
    targetId: 'p_real',
    // The lie: the post belongs to REAL_AUTHOR.
    targetAuthorId: VICTIM,
  });

  const corrected = await waitFor('the target author to be corrected', async () =>
    (await read('reports/rep_forged')).get('targetAuthorId') === REAL_AUTHOR, TRIGGER_WAIT_MS);
  r.expect('targetAuthorId replaced with the post’s real author', corrected,
    `targetAuthorId = ${(await read('reports/rep_forged')).get('targetAuthorId')}`);

  r.section('and the strike then lands on the real author, not the named one');

  await write((db) => updateDoc(doc(db, 'reports', 'rep_forged'), { status: 'removed' }));

  await waitFor('the real author to collect the strike', async () =>
    (await read(`users/${REAL_AUTHOR}`)).get('moderationStrikes') === 1, TRIGGER_WAIT_MS);
  r.expect('real author has one strike',
    (await read(`users/${REAL_AUTHOR}`)).get('moderationStrikes') === 1,
    `strikes = ${(await read(`users/${REAL_AUTHOR}`)).get('moderationStrikes')}`);
  r.expect('the named victim has none',
    (await read(`users/${VICTIM}`)).get('moderationStrikes') === 0,
    `strikes = ${(await read(`users/${VICTIM}`)).get('moderationStrikes')}`);

  // ──────────────────────────────────────────────────────────────────────────
  r.section('an honest report is left exactly as filed');

  await filedReport('rep_honest', {
    targetType: 'comment',
    targetId: 'c_real',
    targetPath: 'posts/p_real/comments/c_real',
    targetAuthorId: REAL_AUTHOR,
  });
  await sleep(TRIGGER_WINDOW_MS);
  const honest = await read('reports/rep_honest');
  r.expect('targetAuthorId untouched', honest.get('targetAuthorId') === REAL_AUTHOR,
    String(honest.get('targetAuthorId')));
  r.expect('targetPath untouched', honest.get('targetPath') === 'posts/p_real/comments/c_real',
    String(honest.get('targetPath')));

  // ──────────────────────────────────────────────────────────────────────────
  r.section('a target that does not exist strikes nobody');

  await filedReport('rep_ghost', {
    targetType: 'post',
    targetId: 'p_does_not_exist',
    targetAuthorId: VICTIM,
  });
  const cleared = await waitFor('the claimed author to be cleared', async () =>
    (await read('reports/rep_ghost')).get('targetAuthorId') === '', TRIGGER_WAIT_MS);
  r.expect('targetAuthorId cleared to empty', cleared,
    `targetAuthorId = ${JSON.stringify((await read('reports/rep_ghost')).get('targetAuthorId'))}`);

  await write((db) => updateDoc(doc(db, 'reports', 'rep_ghost'), { status: 'removed' }));
  await sleep(TRIGGER_WINDOW_MS);
  r.expect('removing it still strikes nobody',
    (await read(`users/${VICTIM}`)).get('moderationStrikes') === 0,
    `strikes = ${(await read(`users/${VICTIM}`)).get('moderationStrikes')}`);

  // ──────────────────────────────────────────────────────────────────────────
  r.section('a path pointing somewhere other than targetId is refused');

  // The shape is right and the document exists, but the id at the end of the
  // path is not the targetId the report declares — so what a moderator reads
  // and what the strike lands on would be two different documents.
  await filedReport('rep_mismatch', {
    targetType: 'comment',
    targetId: 'c_some_other_comment',
    targetPath: 'posts/p_real/comments/c_real',
    targetAuthorId: VICTIM,
  });
  const refused = await waitFor('the mismatched path to be refused', async () =>
    (await read('reports/rep_mismatch')).get('targetAuthorId') === '', TRIGGER_WAIT_MS);
  r.expect('targetAuthorId cleared rather than taken from the path', refused,
    `targetAuthorId = ${JSON.stringify((await read('reports/rep_mismatch')).get('targetAuthorId'))}`);

  // ──────────────────────────────────────────────────────────────────────────
  r.section('accepting your own answer earns nothing');

  // The app hides the accept button on your own answer, so this is the shape of
  // a hand-rolled write: ask, answer yourself, accept. The rules allow it —
  // acceptedReplyUpdate only checks that the caller is the question's author.
  await write(async (db) => {
    await setDoc(doc(db, 'discussions', 'q_self'), {
      authorId: REAL_AUTHOR, authorName: 'U U', question: 'Asking myself?',
      authorNationality: 'Poland', authorCountryCode: 'PL', location: 'Poland',
      feedScore: 0, engagement: 0, replyCount: 0, isAnswered: false,
    });
    await setDoc(doc(db, 'discussions/q_self/replies', 'r_self'), {
      discussionId: 'q_self', authorId: REAL_AUTHOR, authorName: 'U U',
      text: 'answering myself', likes: [], dislikes: [], parentReplyId: null,
    });
  });
  await waitFor('the self-answer to settle', async () =>
    (await read('discussions/q_self')).get('replyCount') === 1, TRIGGER_WAIT_MS);
  await sleep(CASCADE_SETTLE_MS);

  const pointsBefore = (await read(`users/${REAL_AUTHOR}`)).get('points') ?? 0;

  await write((db) => updateDoc(doc(db, 'discussions', 'q_self'), {
    acceptedReplyId: 'r_self',
    acceptedReplyText: 'answering myself',
    acceptedReplyAuthorName: 'U U',
    isAnswered: true,
  }));
  await sleep(5000);
  r.expect('no point for asking and answering yourself',
    ((await read(`users/${REAL_AUTHOR}`)).get('points') ?? 0) === pointsBefore,
    `points went ${pointsBefore} -> ${(await read(`users/${REAL_AUTHOR}`)).get('points')}`);

  // ──────────────────────────────────────────────────────────────────────────
  r.section('accepting somebody else’s answer still earns one');

  const OTHER = 'other_answerer_uid';
  await write(async (db) => {
    await setDoc(doc(db, 'users', OTHER), {
      uid: OTHER, firstName: 'O', lastName: 'O', points: 0,
    });
    await setDoc(doc(db, 'discussions', 'q_other'), {
      authorId: REAL_AUTHOR, authorName: 'U U', question: 'Asking properly?',
      authorNationality: 'Poland', authorCountryCode: 'PL', location: 'Poland',
      feedScore: 0, engagement: 0, replyCount: 0, isAnswered: false,
    });
    await setDoc(doc(db, 'discussions/q_other/replies', 'r_other'), {
      discussionId: 'q_other', authorId: OTHER, authorName: 'O O',
      text: 'a real answer', likes: [], dislikes: [], parentReplyId: null,
    });
  });
  await waitFor('the answer to settle', async () =>
    (await read('discussions/q_other')).get('replyCount') === 1, TRIGGER_WAIT_MS);
  await sleep(CASCADE_SETTLE_MS);

  await write((db) => updateDoc(doc(db, 'discussions', 'q_other'), {
    acceptedReplyId: 'r_other',
    acceptedReplyText: 'a real answer',
    acceptedReplyAuthorName: 'O O',
    isAnswered: true,
  }));
  await waitFor('the answerer to be awarded', async () =>
    (await read(`users/${OTHER}`)).get('points') === 1, TRIGGER_WAIT_MS);
  r.expect('the answerer still gets their point — the fix did not disable the feature',
    (await read(`users/${OTHER}`)).get('points') === 1,
    `points = ${(await read(`users/${OTHER}`)).get('points')}`);

  await env.cleanup();
  r.finish();
})().catch((e) => { console.error(e); process.exit(2); });
