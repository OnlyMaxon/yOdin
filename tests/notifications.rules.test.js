// What a @mention notification can and cannot do across a block, in both
// directions. A = the one writing the mention, C = the one being mentioned.
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const { firestoreConfig } = require('./helpers');
const { doc, setDoc, addDoc, collection } = require('firebase/firestore');


const A = 'uidA', C = 'uidC';

let pass = 0, fail = 0;
async function check(name, expect, fn) {
  try {
    await (expect === 'allow' ? assertSucceeds(fn()) : assertFails(fn()));
    console.log(`  ok    [${expect}] ${name}`); pass++;
  } catch (e) {
    console.log(`  FAIL  [${expect}] ${name}\n          ${String(e).split('\n')[0].slice(0, 150)}`); fail++;
  }
}

(async () => {
  const env = await initializeTestEnvironment({
    projectId: 'demo-yodin',
    firestore: firestoreConfig(),
  });
  const as = (uid) => env.authenticatedContext(uid, { sub: uid, email_verified: true }).firestore();

  async function seed(blocks) {
    await env.clearFirestore();
    await env.withSecurityRulesDisabled(async (ctx) => {
      const d = ctx.firestore();
      for (const uid of [A, C]) {
        await setDoc(doc(d, 'users', uid), { uid, firstName: 'F', lastName: 'L', points: 0 });
      }
      for (const [owner, target] of blocks ?? []) {
        await setDoc(doc(d, `users/${owner}/blocked/${target}`), { at: 1 });
      }
    });
  }

  // A mention under a discussion, and the same under a post.
  const inDiscussion = (from, to) => ({
    type: 'mention', toUserId: to, fromUserId: from, fromUserName: 'F L', fromUserPhoto: '',
    discussionId: 'q1', discussionQuestion: 'Why?', read: false,
  });
  const inPost = (from, to) => ({
    type: 'mention', toUserId: to, fromUserId: from, fromUserName: 'F L', fromUserPhoto: '',
    postId: 'p1', postTitle: 'Title', read: false,
  });

  console.log('\n=== nobody has blocked anybody ===');
  await seed();
  await check('A mentions C in a question or a reply', 'allow', () =>
    addDoc(collection(as(A), 'notifications'), inDiscussion(A, C)));
  await check('A mentions C in a post or a comment', 'allow', () =>
    addDoc(collection(as(A), 'notifications'), inPost(A, C)));

  console.log('\n=== C blocked A, then A mentions C ===');
  await seed([[C, A]]);
  await check('mention under a question', 'deny', () =>
    addDoc(collection(as(A), 'notifications'), inDiscussion(A, C)));
  await check('mention under a post', 'deny', () =>
    addDoc(collection(as(A), 'notifications'), inPost(A, C)));

  console.log('\n=== A blocked C, then A tries to reach C anyway (blockedByMe) ===');
  await seed([[A, C]]);
  await check('mention under a question', 'deny', () =>
    addDoc(collection(as(A), 'notifications'), inDiscussion(A, C)));
  await check('mention under a post', 'deny', () =>
    addDoc(collection(as(A), 'notifications'), inPost(A, C)));
  // The other three types a client is allowed to write travel the same way, so
  // they are closed by the same clause. Listed explicitly because each one has
  // its own call site in the app.
  await check('reply notification', 'deny', () =>
    addDoc(collection(as(A), 'notifications'), { ...inDiscussion(A, C), type: 'reply' }));
  await check('accepted-answer notification', 'deny', () =>
    addDoc(collection(as(A), 'notifications'), { ...inDiscussion(A, C), type: 'accepted' }));
  await check('event sign-up notification', 'deny', () =>
    addDoc(collection(as(A), 'notifications'), { ...inPost(A, C), type: 'participant' }));

  console.log('\n=== one block now cuts notifications both ways ===');
  // A blocked C and nothing else. The two clauses cover one direction each:
  // hasBlockedMe stops C reaching A (A's list has C), blockedByMe stops A
  // reaching C (same list, read from the other end).
  await seed([[A, C]]);
  await check('C -> A  (stopped by hasBlockedMe, as it always was)', 'deny', () =>
    addDoc(collection(as(C), 'notifications'), inDiscussion(C, A)));
  await check('A -> C  (stopped by blockedByMe, which is new)', 'deny', () =>
    addDoc(collection(as(A), 'notifications'), inDiscussion(A, C)));
  // And an unrelated third party is untouched by any of it.
  await check('A -> an unrelated user', 'allow', () =>
    addDoc(collection(as(A), 'notifications'), inDiscussion(A, 'uidStranger')));

  console.log('\n=== both blocked each other ===');
  await seed([[A, C], [C, A]]);
  await check('mention under a question', 'deny', () =>
    addDoc(collection(as(A), 'notifications'), inDiscussion(A, C)));

  console.log('\n=== forging the sender ===');
  await seed();
  await check('A writes a mention claiming to be from C', 'deny', () =>
    addDoc(collection(as(A), 'notifications'), inDiscussion(C, C)));
  await check('A writes a moderation notice ("your content was removed")', 'deny', () =>
    addDoc(collection(as(A), 'notifications'), {
      type: 'removed', toUserId: C, fromUserId: A, fromUserName: 'yOdin Support',
      contentSnippet: 'you broke the rules', read: false }));
  await check('A writes a ban notice', 'deny', () =>
    addDoc(collection(as(A), 'notifications'), {
      type: 'blocked', toUserId: C, fromUserId: A, fromUserName: '', blockDays: 30, read: false }));

  console.log('\n=== reading someone else’s inbox ===');
  await seed();
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'notifications', 'n1'), inDiscussion(A, C));
  });
  const { getDoc } = require('firebase/firestore');
  await check('C reads a notification addressed to C', 'allow', () =>
    getDoc(doc(as(C), 'notifications', 'n1')));
  await check('A reads the notification A sent to C', 'deny', () =>
    getDoc(doc(as(A), 'notifications', 'n1')));

  await env.cleanup();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
