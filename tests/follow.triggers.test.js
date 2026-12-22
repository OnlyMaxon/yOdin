// What onUserFollowed does when a block stands between the two people.
//
// Both directions matter and they are enforced in different places. The
// recipient's list has always been checked here; the follower's own list is
// checked because firestore.rules closes that direction for every notification
// a client writes (`blockedByMe`), and this notice is written by the Admin SDK,
// which bypasses rules entirely.
//
// Every "no notice appeared" case below is paired with two further assertions:
// that the follow really did land in `following`, and that an unrelated third
// party notified normally in the same breath. Without them a dead trigger, a
// crashed runtime or a typo in a path would pass the suite by doing nothing at
// all -- which is exactly how a bug of this kind survives a green run.
//
// Needs the Functions emulator; `npm run test:triggers` starts it.
const { initializeTestEnvironment } = require('@firebase/rules-unit-testing');
const {
  doc, setDoc, getDoc, updateDoc, collection, getDocs, query, where,
} = require('firebase/firestore');
const { firestoreConfig, reporter, sleep, waitFor } = require('./helpers');

const r = reporter();
const noticeId = (from, to) => `follow_${from}_${to}`;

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
  async function noticesFrom(from, to) {
    let n = 0;
    await env.withSecurityRulesDisabled(async (ctx) => {
      const snap = await getDocs(query(
        collection(ctx.firestore(), 'notifications'),
        where('fromUserId', '==', from),
        where('toUserId', '==', to),
      ));
      n = snap.size;
    });
    return n;
  }

  // Each case gets its own pair of uids. Reusing them would mean deleting
  // notices between cases, and a deterministic notice id makes a leftover from
  // the previous case indistinguishable from a fresh one.
  async function people(tag, blocks) {
    const follower = `fol_${tag}`;
    const followed = `fwd_${tag}`;
    const bystander = `byt_${tag}`;
    await write(async (db) => {
      for (const [uid, first] of [[follower, 'Ann'], [followed, 'Bob'], [bystander, 'Cid']]) {
        await setDoc(doc(db, 'users', uid), {
          uid, firstName: first, lastName: 'T', following: [], points: 0,
        });
      }
      for (const [owner, target] of blocks ?? []) {
        await setDoc(doc(db, `users/${owner}/blocked/${target}`), { at: Date.now() });
      }
    });

    // onBlockCreated has to finish before anybody follows, or its own
    // `arrayRemove` lands on top of the follow and strips it back out -- which
    // looks exactly like the product dropping the follow. It mirrors the block
    // into `blockedBy` first and breaks the follows immediately after, so the
    // mirror appearing is the signal that it ran, and the margin covers the
    // writes it issues straight afterwards.
    for (const [owner, target] of blocks ?? []) {
      await waitFor(`the block ${owner} -> ${target} to be mirrored`, async () =>
        (await read(`users/${target}/blockedBy/${owner}`)).exists());
    }
    await sleep(2000);
    return { follower, followed, bystander };
  }

  const follow = (db, who, whom) => updateDoc(doc(db, 'users', who), { following: whom });

  r.section('a plain follow');
  {
    const { follower, followed } = await people('plain');
    await write((db) => follow(db, follower, [followed]));
    const landed = await waitFor('the notice', async () =>
      (await read(`notifications/${noticeId(follower, followed)}`)).exists());
    const n = await read(`notifications/${noticeId(follower, followed)}`);
    r.expect('a notice is written, under the pair’s own id', landed);
    r.expect('type is follow', n.get('type') === 'follow', JSON.stringify(n.get('type')));
    r.expect('addressed to the followed user', n.get('toUserId') === followed);
    r.expect('sent by the follower', n.get('fromUserId') === follower);
    r.expect('arrives unread', n.get('read') === false);
    r.expect('the name is taken from the profile, not the client',
      n.get('fromUserName') === 'Ann T', JSON.stringify(n.get('fromUserName')));
  }

  r.section('unfollowing and following again does not ring twice');
  {
    const { follower, followed } = await people('again');
    await write((db) => follow(db, follower, [followed]));
    await waitFor('the first notice', async () =>
      (await read(`notifications/${noticeId(follower, followed)}`)).exists());
    for (let i = 0; i < 3; i++) {
      await write((db) => follow(db, follower, []));
      await sleep(600);
      await write((db) => follow(db, follower, [followed]));
      await sleep(600);
    }
    await sleep(2500);
    r.expect('still exactly one notice after four follows',
      (await noticesFrom(follower, followed)) === 1,
      `count = ${await noticesFrom(follower, followed)}`);
  }

  r.section('the recipient blocked the follower');
  {
    const { follower, followed, bystander } = await people('theyblock', [[/* owner */ 'fwd_theyblock', /* target */ 'fol_theyblock']]);
    await write((db) => follow(db, follower, [followed, bystander]));
    // The bystander is followed in the same write, so one delivery proves the
    // trigger ran -- and that the silence towards `followed` is a decision.
    await waitFor('the bystander’s notice', async () =>
      (await read(`notifications/${noticeId(follower, bystander)}`)).exists());
    await sleep(2000);
    r.expect('the follow itself still landed',
      ((await read(`users/${follower}`)).get('following') ?? []).includes(followed));
    r.expect('the trigger ran: an unrelated user was notified',
      (await read(`notifications/${noticeId(follower, bystander)}`)).exists());
    r.expect('no notice reached the person who blocked them',
      !(await read(`notifications/${noticeId(follower, followed)}`)).exists());
  }

  r.section('the follower blocked the recipient, then follows them anyway');
  {
    const { follower, followed, bystander } = await people('iblock', [[/* owner */ 'fol_iblock', /* target */ 'fwd_iblock']]);
    await write((db) => follow(db, follower, [followed, bystander]));
    await waitFor('the bystander’s notice', async () =>
      (await read(`notifications/${noticeId(follower, bystander)}`)).exists());
    await sleep(2000);
    r.expect('the follow itself still landed',
      ((await read(`users/${follower}`)).get('following') ?? []).includes(followed));
    r.expect('the trigger ran: an unrelated user was notified',
      (await read(`notifications/${noticeId(follower, bystander)}`)).exists());
    r.expect('no doorbell for someone you blocked yourself',
      !(await read(`notifications/${noticeId(follower, followed)}`)).exists());
  }

  await env.cleanup();
  r.finish();
})().catch((e) => { console.error(e); process.exit(2); });
