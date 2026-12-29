// The key sets on content creates — `postKeys()`, `discussionKeys()`,
// `commentKeys()`, `replyKeys()` in firestore.rules.
//
// Those rules used to validate the fields they cared about and ignore the rest,
// so a client could attach anything it liked to a post, question, comment or
// reply: up to Firestore's 1 MiB per document, stored and billed for ever, and
// served to every reader.
//
// The deny cases are the point of the change. **The allow cases are the point of
// this file.** A `hasOnly` list is a claim that it names every field the app
// writes, and the only way that claim is worth anything is if the exact payloads
// the screens send are replayed here — an incomplete list does not leak, it
// stops people posting. Each object below mirrors one screen plus what its
// service layer adds, field for field:
//
//   post        NewPostModal `data` + createPost's likes/dislikes/commentCount/
//               feedScore/createdAt
//   discussion  NewDiscussionModal `data` + createDiscussion's replyCount/
//               feedScore/engagement/isAnswered/createdAt
//   comment     PostDetailModal `data` + addComment's createdAt
//   reply       DiscussionDetailScreen `replyData` + addReply's likes/dislikes/
//               createdAt
const {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails,
} = require('@firebase/rules-unit-testing');
const { firestoreConfig, reporter } = require('./helpers');
const { doc, setDoc, serverTimestamp } = require('firebase/firestore');

const r = reporter();

const A = 'uidA';
const verified = (uid) => ({ sub: uid, email_verified: true });

const author = {
  authorId: A,
  authorName: 'F L',
  authorPhoto: '',
  authorNationality: 'Poland',
  authorCountryCode: 'PL',
};

const post = () => ({
  ...author,
  title: 'A title',
  description: 'A description',
  category: 'news',
  imageURLs: [],
  location: 'Poland',
  likes: [],
  dislikes: [],
  commentCount: 0,
  feedScore: 0,
  createdAt: serverTimestamp(),
});

const discussion = () => ({
  ...author,
  location: 'Poland',
  question: 'Why?',
  imageURLs: [],
  replyCount: 0,
  feedScore: 0,
  engagement: 0,
  isAnswered: false,
  createdAt: serverTimestamp(),
});

const comment = () => ({
  postId: 'p1',
  ...author,
  text: 'a comment',
  createdAt: serverTimestamp(),
});

const reply = () => ({
  discussionId: 'q1',
  ...author,
  text: 'an answer',
  likes: [],
  dislikes: [],
  parentReplyId: null,
  createdAt: serverTimestamp(),
});

(async () => {
  const env = await initializeTestEnvironment({
    projectId: 'demo-yodin',
    firestore: firestoreConfig(),
  });

  const as = (uid) => env.authenticatedContext(uid, verified(uid)).firestore();
  const check = (name, expect, fn) => r.check(name, expect, fn, { assertSucceeds, assertFails });

  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const d = ctx.firestore();
    // A profile has to exist: the reply rule reads the question's author to
    // check the block relationship.
    await setDoc(doc(d, 'users', A), {
      uid: A, firstName: 'F', lastName: 'L', points: 0,
      nationality: 'Poland', countryCode: 'PL', location: 'Poland', following: [],
    });
    await setDoc(doc(d, 'posts', 'p1'), post());
    await setDoc(doc(d, 'discussions', 'q1'), discussion());
  });

  r.section('What the app actually writes still goes through');
  await check('a plain post', 'allow',
    () => setDoc(doc(as(A), 'posts', 'new_plain'), post()));
  await check('a post with video', 'allow',
    () => setDoc(doc(as(A), 'posts', 'new_video'),
      { ...post(), videoURL: 'https://x/v.mp4', videoPoster: 'https://x/p.jpg' }));
  await check('an event post with a sign-up sheet', 'allow',
    () => setDoc(doc(as(A), 'posts', 'new_event'), {
      ...post(), category: 'events', eventDate: Date.now(),
      signupEnabled: true, participantLimit: 10, participants: [],
    }));
  await check('a plain question', 'allow',
    () => setDoc(doc(as(A), 'discussions', 'new_q'), discussion()));
  await check('a question with video', 'allow',
    () => setDoc(doc(as(A), 'discussions', 'new_qv'),
      { ...discussion(), videoURL: 'https://x/v.mp4', videoPoster: 'https://x/p.jpg' }));
  await check('a comment', 'allow',
    () => setDoc(doc(as(A), 'posts/p1/comments', 'new_c'), comment()));
  await check('a reply', 'allow',
    () => setDoc(doc(as(A), 'discussions/q1/replies', 'new_r'), reply()));

  r.section('Anything else attached to the document is refused');
  // 1 MiB of whatever the client felt like, on a document every reader fetches.
  await check('a post with one extra field', 'deny',
    () => setDoc(doc(as(A), 'posts', 'junk_post'), { ...post(), payload: 'x'.repeat(1000) }));
  await check('a question with one extra field', 'deny',
    () => setDoc(doc(as(A), 'discussions', 'junk_q'), { ...discussion(), payload: 'x' }));
  await check('a comment with one extra field', 'deny',
    () => setDoc(doc(as(A), 'posts/p1/comments', 'junk_c'), { ...comment(), payload: 'x' }));
  await check('a reply with one extra field', 'deny',
    () => setDoc(doc(as(A), 'discussions/q1/replies', 'junk_r'), { ...reply(), payload: 'x' }));
  // Not a field the app writes anywhere, and the one most worth refusing: the
  // moderation ladder reads it.
  await check('a post trying to carry moderation state', 'deny',
    () => setDoc(doc(as(A), 'posts', 'junk_mod'), { ...post(), moderationStrikes: 0 }));

  await env.cleanup();
  r.finish();
})();
