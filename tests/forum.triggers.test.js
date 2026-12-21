// What onReplyDeleted does when the answer that went away was the accepted one.
//
// Needs the Functions emulator as well as Firestore — `npm run test:triggers`
// starts both. Every write here goes through withSecurityRulesDisabled, on
// purpose: the question is what the trigger does, not what a client may write.
// The rules side is covered by forum.rules.test.js.
//
// Expect noise in the output and ignore it. The suite runs under the project id
// `demo-yodin`, which does not exist, so the Functions emulator cannot reach
// Secret Manager: every defineSecret logs a 403, and onDiscussionCreated then
// fails with "`appId` is missing" when it tries to index into Algolia. None of
// it touches what is measured here — onReplyDeleted uses no secrets, and the
// Firestore writes it makes all happen before any external call. Put real
// values in functions/.secret.local to silence it; that file is for local use
// and must not be committed.
const { initializeTestEnvironment } = require('@firebase/rules-unit-testing');
const { doc, setDoc, getDoc, updateDoc, deleteDoc } = require('firebase/firestore');
const { firestoreConfig, reporter, sleep, waitFor } = require('./helpers');

const r = reporter();
const TEXT = 'because the moderator will remove this very text';

(async () => {
  const env = await initializeTestEnvironment({
    projectId: 'demo-yodin',
    firestore: firestoreConfig(),
  });

  // withSecurityRulesDisabled hands the Firestore instance to a callback, so
  // reads come back through a captured variable rather than a return value.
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

  // A fresh question per case, and nothing is ever deleted between cases:
  // deleting a discussion fires onDiscussionDeleted, whose recursive sweep then
  // races the next case's seed and removes the reply it has just created.
  //
  // replyCount starts at 0 because onReplyCreated raises it to 1 when the reply
  // document lands.
  async function seed(qid, answererPoints) {
    const answerer = `ans_${qid}`;
    await write(async (db) => {
      await setDoc(doc(db, 'users', answerer), {
        uid: answerer, firstName: 'B', lastName: 'B', points: answererPoints,
      });
      await setDoc(doc(db, 'discussions', qid), {
        authorId: 'asker', authorName: 'A A', question: 'Why?',
        authorNationality: 'Poland', authorCountryCode: 'PL', location: 'Poland',
        feedScore: 1467, engagement: 0, replyCount: 0,
        isAnswered: true,
        acceptedReplyId: 'r_accepted',
        acceptedReplyText: TEXT,
        acceptedReplyAuthorName: 'B B',
      });
      await setDoc(doc(db, `discussions/${qid}/replies`, 'r_accepted'), {
        discussionId: qid, authorId: answerer, authorName: 'B B', text: TEXT,
        likes: [], dislikes: [], parentReplyId: null,
      });
    });
    await waitFor('seed to settle', async () =>
      (await read(`discussions/${qid}`)).get('replyCount') === 1, 15000);
    return answerer;
  }

  r.section('the moderator Remove path: deleting the ACCEPTED answer');
  const answerer = await seed('qAccepted', 1);
  const before = await read('discussions/qAccepted');
  r.expect('precondition: question marked answered', before.get('isAnswered') === true);
  r.expect('precondition: acceptedReplyId points at the reply',
    before.get('acceptedReplyId') === 'r_accepted');
  r.expect('precondition: answerer holds the point',
    (await read(`users/${answerer}`)).get('points') === 1);

  await write((db) => deleteDoc(doc(db, 'discussions/qAccepted/replies', 'r_accepted')));

  await waitFor('the question to reopen', async () =>
    (await read('discussions/qAccepted')).get('acceptedReplyId') === undefined);
  const after = await read('discussions/qAccepted');
  r.expect('acceptedReplyId cleared', after.get('acceptedReplyId') === undefined,
    JSON.stringify(after.get('acceptedReplyId')));
  r.expect('acceptedReplyText cleared — the removed text is gone from the card',
    after.get('acceptedReplyText') === undefined, JSON.stringify(after.get('acceptedReplyText')));
  r.expect('acceptedReplyAuthorName cleared', after.get('acceptedReplyAuthorName') === undefined);
  r.expect('isAnswered false — leaves the "answered" filter', after.get('isAnswered') === false,
    JSON.stringify(after.get('isAnswered')));
  r.expect('replyCount back to 0', after.get('replyCount') === 0, String(after.get('replyCount')));

  const back = await waitFor('the point to be taken back', async () =>
    (await read(`users/${answerer}`)).get('points') === 0, 15000);
  r.expect('reputation point taken back — closes the accept/delete/accept faucet',
    back, `points = ${(await read(`users/${answerer}`)).get('points')}`);

  r.section('a reopened question accepts a new answer again');
  await write(async (db) => {
    await setDoc(doc(db, 'discussions/qAccepted/replies', 'r_second'), {
      discussionId: 'qAccepted', authorId: 'someoneElse', authorName: 'C C',
      text: 'a second answer', likes: [], dislikes: [], parentReplyId: null,
    });
  });
  await sleep(2000);
  await write((db) => updateDoc(doc(db, 'discussions', 'qAccepted'), {
    acceptedReplyId: 'r_second', acceptedReplyText: 'a second answer',
    acceptedReplyAuthorName: 'C C', isAnswered: true,
  }));
  await sleep(2500);
  const re = await read('discussions/qAccepted');
  r.expect('the question can be answered again after a reopen',
    re.get('acceptedReplyId') === 'r_second' && re.get('isAnswered') === true);

  r.section('points never go negative');
  const zeroed = await seed('qZero', 0);
  await write((db) => deleteDoc(doc(db, 'discussions/qZero/replies', 'r_accepted')));
  await waitFor('reopen', async () =>
    (await read('discussions/qZero')).get('acceptedReplyId') === undefined);
  await sleep(2500);
  r.expect('floored at 0 when the original award had failed',
    (await read(`users/${zeroed}`)).get('points') === 0,
    `points = ${(await read(`users/${zeroed}`)).get('points')}`);

  r.section('deleting a NON-accepted answer leaves the accept alone');
  const kept = await seed('qOther', 1);
  await write((db) => setDoc(doc(db, 'discussions/qOther/replies', 'r_other'), {
    discussionId: 'qOther', authorId: 'otherAuthor', authorName: 'C C',
    text: 'another answer', likes: [], dislikes: [], parentReplyId: null,
  }));
  await sleep(2000);
  await write((db) => deleteDoc(doc(db, 'discussions/qOther/replies', 'r_other')));
  await sleep(3500);
  const keep = await read('discussions/qOther');
  r.expect('acceptedReplyId untouched', keep.get('acceptedReplyId') === 'r_accepted',
    JSON.stringify(keep.get('acceptedReplyId')));
  r.expect('isAnswered still true', keep.get('isAnswered') === true);
  r.expect('the accepted answer’s author keeps their point',
    (await read(`users/${kept}`)).get('points') === 1,
    `points = ${(await read(`users/${kept}`)).get('points')}`);

  await env.cleanup();
  r.finish();
})().catch((e) => { console.error(e); process.exit(2); });
