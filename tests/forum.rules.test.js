// firestore.rules as the forum actually exercises it: who may answer across a
// block, who may accept an answer and what happens to that decision afterwards,
// the verification and comment-ban gates, the field limits, votes, and who may
// delete what.
//
// Several cases assert `allow` on purpose. They are not wishes — they pin down
// deliberate behaviour that would be easy to break by tightening a rule: a
// comment-banned user may still ask a question, the question author may delete
// an answer under their own question, and a reply to someone who blocked the
// *parent reply author* goes through while the notification to them does not.
// That last pair is the whole reason sendReply treats its notification as
// best-effort.
const {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails,
} = require('@firebase/rules-unit-testing');
const { firestoreConfig } = require('./helpers');
const { doc, setDoc, getDoc, updateDoc, deleteDoc, addDoc, collection } = require('firebase/firestore');



let pass = 0, fail = 0;
async function check(name, expect, fn) {
  try {
    await (expect === 'allow' ? assertSucceeds(fn()) : assertFails(fn()));
    console.log(`  ok    [${expect}] ${name}`);
    pass++;
  } catch (e) {
    console.log(`  FAIL  [${expect}] ${name}\n          ${String(e).split('\n')[0].slice(0, 160)}`);
    fail++;
  }
}

// Author of the question; B answers; C answers; MOD is a moderator.
const A = 'uidA', B = 'uidB', C = 'uidC', MOD = 'uidMod';
const verified = (uid) => ({ sub: uid, email_verified: true });

(async () => {
  const env = await initializeTestEnvironment({
    projectId: 'demo-yodin',
    firestore: firestoreConfig(),
  });

  const as = (uid, extra = {}) =>
    env.authenticatedContext(uid, { ...verified(uid), ...extra }).firestore();

  async function seed(mutate) {
    await env.clearFirestore();
    await env.withSecurityRulesDisabled(async (ctx) => {
      const d = ctx.firestore();
      for (const uid of [A, B, C, MOD]) {
        await setDoc(doc(d, 'users', uid), {
          uid, firstName: 'F', lastName: 'L', points: 0,
          nationality: 'Poland', countryCode: 'PL', location: 'Poland',
          following: [], followers: [],
        });
      }
      await setDoc(doc(d, 'discussions', 'q1'), {
        authorId: A, authorName: 'F L', question: 'Why?',
        authorNationality: 'Poland', authorCountryCode: 'PL', location: 'Poland',
        feedScore: 0, engagement: 0, replyCount: 0, isAnswered: false,
      });
      await setDoc(doc(d, 'discussions/q1/replies', 'r_b'), {
        discussionId: 'q1', authorId: B, authorName: 'B B', text: 'because',
        likes: [], dislikes: [], parentReplyId: null,
      });
      if (mutate) await mutate(d);
    });
  }

  const replyPayload = (uid, parent = null) => ({
    discussionId: 'q1', authorId: uid, authorName: 'X Y', authorPhoto: '',
    authorNationality: 'Poland', authorCountryCode: 'PL',
    text: 'my answer', likes: [], dislikes: [], parentReplyId: parent,
  });

  console.log('\n=== 1. blocking: who can answer ===');
  await seed(async (d) => { await setDoc(doc(d, `users/${A}/blocked/${C}`), { at: 1 }); });
  await check('C answers A’s question after A blocked C', 'deny', () =>
    addDoc(collection(as(C), 'discussions/q1/replies'), replyPayload(C)));

  await seed(async (d) => { await setDoc(doc(d, `users/${B}/blocked/${C}`), { at: 1 }); });
  await check('C replies TO B’s answer after B blocked C  <-- the gap', 'allow', () =>
    addDoc(collection(as(C), 'discussions/q1/replies'), replyPayload(C, 'r_b')));
  await check('...but C’s notification to B is rejected', 'deny', () =>
    addDoc(collection(as(C), 'notifications'), {
      type: 'reply', toUserId: B, fromUserId: C, fromUserName: 'C', fromUserPhoto: '',
      discussionId: 'q1', discussionQuestion: 'Why?', read: false,
    }));

  console.log('\n=== 2. accepting an answer ===');
  await seed();
  await check('non-author accepts', 'deny', () =>
    updateDoc(doc(as(C), 'discussions', 'q1'), {
      acceptedReplyId: 'r_b', acceptedReplyText: 'because', acceptedReplyAuthorName: 'B B', isAnswered: true }));
  await check('question author accepts', 'allow', () =>
    updateDoc(doc(as(A), 'discussions', 'q1'), {
      acceptedReplyId: 'r_b', acceptedReplyText: 'because', acceptedReplyAuthorName: 'B B', isAnswered: true }));

  console.log('\n=== 3. once accepted: thread closed, and permanently so ===');
  const accepted = async (d) => {
    await updateDoc(doc(d, 'discussions', 'q1'), {
      acceptedReplyId: 'r_b', acceptedReplyText: 'because', acceptedReplyAuthorName: 'B B', isAnswered: true });
  };
  await seed(accepted);
  await check('new reply after accept', 'deny', () =>
    addDoc(collection(as(C), 'discussions/q1/replies'), replyPayload(C)));
  await check('author re-points acceptedReplyId elsewhere', 'deny', () =>
    updateDoc(doc(as(A), 'discussions', 'q1'), { acceptedReplyId: 'r_other', acceptedReplyText: 'x', acceptedReplyAuthorName: 'y', isAnswered: true }));
  await check('author CLEARS acceptedReplyId  <-- cannot un-brick', 'deny', () =>
    updateDoc(doc(as(A), 'discussions', 'q1'), { acceptedReplyId: null, acceptedReplyText: '', acceptedReplyAuthorName: '', isAnswered: false }));
  await check('MODERATOR clears acceptedReplyId  <-- cannot either', 'deny', () =>
    updateDoc(doc(as(MOD, { moderator: true }), 'discussions', 'q1'), { acceptedReplyId: null, isAnswered: false }));

  console.log('\n=== 4. the accepted-answer copy is bounded like the reply ===');
  await seed();
  await check('acceptedReplyText of 60 000 chars', 'deny', () =>
    updateDoc(doc(as(A), 'discussions', 'q1'), {
      acceptedReplyId: 'r_b', acceptedReplyText: 'x'.repeat(60000),
      acceptedReplyAuthorName: 'B B', isAnswered: true }));
  await seed();
  await check('acceptedReplyText of 1001 chars', 'deny', () =>
    updateDoc(doc(as(A), 'discussions', 'q1'), {
      acceptedReplyId: 'r_b', acceptedReplyText: 'x'.repeat(1001),
      acceptedReplyAuthorName: 'B B', isAnswered: true }));
  await seed();
  await check('acceptedReplyText of exactly 1000 chars', 'allow', () =>
    updateDoc(doc(as(A), 'discussions', 'q1'), {
      acceptedReplyId: 'r_b', acceptedReplyText: 'x'.repeat(1000),
      acceptedReplyAuthorName: 'B B', isAnswered: true }));
  await seed();
  await check('acceptedReplyAuthorName of 402 chars', 'deny', () =>
    updateDoc(doc(as(A), 'discussions', 'q1'), {
      acceptedReplyId: 'r_b', acceptedReplyText: 'because',
      acceptedReplyAuthorName: 'n'.repeat(402), isAnswered: true }));

  console.log('\n=== 5. verification and bans ===');
  await seed();
  const unverified = env.authenticatedContext(C, { sub: C, email_verified: false }).firestore();
  await check('unverified user asks a question', 'deny', () =>
    setDoc(doc(unverified, 'discussions', 'q2'), {
      authorId: C, question: 'hi', feedScore: 0, engagement: 0 }));
  await check('unverified user answers', 'deny', () =>
    addDoc(collection(unverified, 'discussions/q1/replies'), replyPayload(C)));

  await seed(async (d) => {
    await updateDoc(doc(d, 'users', C), { commentBlockedUntil: Date.now() + 86400000 });
  });
  await check('comment-banned user answers', 'deny', () =>
    addDoc(collection(as(C), 'discussions/q1/replies'), replyPayload(C)));
  await check('comment-banned user still ASKS a question', 'allow', () =>
    setDoc(doc(as(C), 'discussions', 'q2'), {
      authorId: C, question: 'still allowed?', feedScore: 0, engagement: 0 }));

  console.log('\n=== 6. question/reply field limits ===');
  await seed();
  await check('question of 501 chars', 'deny', () =>
    setDoc(doc(as(C), 'discussions', 'q3'), {
      authorId: C, question: 'x'.repeat(501), feedScore: 0, engagement: 0 }));
  await check('reply of 1001 chars', 'deny', () =>
    addDoc(collection(as(C), 'discussions/q1/replies'), { ...replyPayload(C), text: 'x'.repeat(1001) }));
  await check('question with a non-zero feedScore', 'deny', () =>
    setDoc(doc(as(C), 'discussions', 'q4'), {
      authorId: C, question: 'cheat', feedScore: 99999, engagement: 0 }));

  console.log('\n=== 7. votes ===');
  await seed();
  await check('C likes B’s answer with own uid', 'allow', () =>
    updateDoc(doc(as(C), 'discussions/q1/replies', 'r_b'), { likes: [C], dislikes: [] }));
  await check('C stuffs someone else’s uid into likes', 'deny', () =>
    updateDoc(doc(as(C), 'discussions/q1/replies', 'r_b'), { likes: [A], dislikes: [] }));
  await check('C edits the answer text via the vote path', 'deny', () =>
    updateDoc(doc(as(C), 'discussions/q1/replies', 'r_b'), { likes: [C], text: 'rewritten' }));

  console.log('\n=== 8. deletion ===');
  await seed();
  await check('B deletes B’s own answer', 'allow', () =>
    deleteDoc(doc(as(B), 'discussions/q1/replies', 'r_b')));
  await seed();
  await check('C deletes B’s answer', 'deny', () =>
    deleteDoc(doc(as(C), 'discussions/q1/replies', 'r_b')));
  await seed();
  await check('question author deletes an answer under their question', 'allow', () =>
    deleteDoc(doc(as(A), 'discussions/q1/replies', 'r_b')));
  await seed();
  await check('C deletes A’s question', 'deny', () =>
    deleteDoc(doc(as(C), 'discussions', 'q1')));

  await env.cleanup();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
