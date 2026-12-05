export interface User {
  uid: string;
  email?: string;
  firstName: string;
  lastName: string;
  // Unique @handle for mentions. Lowercase [a-z0-9_], 3–20 chars. The
  // authoritative uniqueness/lookup lives in the `usernames/{username}` registry;
  // this field is the denormalized display copy. Optional: legacy users may not
  // have one until migrated.
  username?: string;
  // Optional short bio shown on the profile header.
  bio?: string;
  nationality: string;
  countryCode: string;
  location: string;
  photoURL?: string;
  languages?: string[];
  // Self-declared at onboarding and never checked against anything. It must
  // not gate anything that matters: a student badge is a claim, not a fact.
  // The university email and student number behind the claim are deliberately
  // *not* here — this document is readable by every signed-in user, and a
  // student number is not something to publish. They live in
  // `users/{uid}/private/student`, which only the owner can read.
  isStudent?: boolean;
  points?: number;
  createdAt: number;
  // Record of the Terms of Use acceptance taken at signup: when it happened and
  // which published version was in force. GDPR Art. 7(1) asks the controller to
  // be able to demonstrate consent, and a bare "the button was disabled" is not
  // a record. Written once, at creation, and immutable afterwards: firestore.rules
  // refuses any client update touching these two, so they are evidence rather
  // than an audit note. A re-consent flow has to write them server-side.
  acceptedTermsAt?: number;
  acceptedTermsVersion?: string;
  following?: string[];
  // Moderation — written only by onReportUpdated through the Admin SDK, and
  // rejected by firestore.rules if a client tries to change them. Read-only on
  // the client in fact, not just by convention: until 2026-11-27 the owner could
  // clear their own ban here.
  // epoch-ms until which the user may not comment/reply; how many removals have
  // accrued since the last ban; how many bans they've served (drives escalation).
  commentBlockedUntil?: number;
  moderationStrikes?: number;
  banCount?: number;
}

export type PostCategory = 'news' | 'events' | 'places' | 'lifestyle';

export const POST_CATEGORIES: PostCategory[] = ['news', 'events', 'places', 'lifestyle'];

export interface Post {
  id: string;
  authorId: string;
  authorName: string;
  authorPhoto?: string;
  authorNationality: string;
  authorCountryCode: string;
  title: string;
  description: string;
  category: PostCategory;
  imageURLs?: string[];
  // A post carries either photos or a single short video (mutually exclusive).
  // videoPoster is a small JPEG still shown in the feed so the video itself is
  // only fetched when the user taps to play.
  videoURL?: string;
  videoPoster?: string;
  location: string;
  createdAt: number;
  likes?: string[];
  dislikes?: string[];
  commentCount?: number;
  savedBy?: string[];
  // Event RSVP. Only set on `events` posts whose author turned on a sign-up
  // sheet. `participantLimit` null/absent = unlimited; `participants` holds the
  // UIDs of everyone who tapped "I'm going".
  signupEnabled?: boolean;
  participantLimit?: number | null;
  participants?: string[];
  // Optional event start (ms timestamp). Only meaningful on `events` posts; older
  // events created before this field simply have no date block.
  eventDate?: number;
}

export interface PostComment {
  id: string;
  postId: string;
  authorId: string;
  authorName: string;
  authorPhoto?: string;
  authorNationality: string;
  authorCountryCode: string;
  text: string;
  createdAt: number;
  // UIDs that liked the comment. Only the count is shown; the array is the
  // same shape as a post's so the security rule can be reused verbatim.
  likes?: string[];
}

export interface Discussion {
  id: string;
  authorId: string;
  authorName: string;
  authorPhoto?: string;
  authorNationality: string;
  authorCountryCode: string;
  question: string;
  imageURLs?: string[];
  // Optional single short video (mutually exclusive with photos). See Post.
  videoURL?: string;
  videoPoster?: string;
  location?: string;
  createdAt: number;
  replyCount: number;
  // Total activity under the question (replies + their likes/dislikes), kept by
  // Cloud Functions. Used to pick the "question of the day".
  engagement?: number;
  savedBy?: string[];
  acceptedReplyId?: string;
  acceptedReplyText?: string;
  acceptedReplyAuthorName?: string;
  isAnswered?: boolean;
}

export interface Reply {
  id: string;
  discussionId: string;
  authorId: string;
  authorName: string;
  authorPhoto?: string;
  authorNationality: string;
  authorCountryCode: string;
  text: string;
  createdAt: number;
  likes?: string[];
  dislikes?: string[];
  // Reddit-style threading: null/absent = top-level reply to the question,
  // otherwise the id of the reply this one answers.
  parentReplyId?: string | null;
}

export interface AppNotification {
  id: string;
  // 'participant' is someone signing up for *your* event; 'event' is someone
  // you follow posting one. Both carry postId/postTitle.
  // 'follow' carries neither a post nor a discussion — it points at the
  // person, so it routes to their profile instead.
  type: 'reply' | 'accepted' | 'participant' | 'removed' | 'blocked' | 'mention' | 'event' | 'follow';
  toUserId: string;
  fromUserId: string;
  fromUserName: string;
  fromUserPhoto?: string;
  // Forum notifications (reply/accepted) carry the discussion they belong to.
  discussionId?: string;
  discussionQuestion?: string;
  // Event sign-up notifications (participant) carry the post instead.
  postId?: string;
  postTitle?: string;
  // Moderation notifications (removed/blocked), created server-side.
  // contentSnippet: a short excerpt of the removed item; blockDays: ban length.
  contentSnippet?: string;
  blockDays?: number;
  createdAt: number;
  read: boolean;
}

export type ReportStatus = 'pending' | 'removed' | 'kept';

export type ReportTargetType = 'post' | 'discussion' | 'comment' | 'reply';

// Instagram-style report reasons. Keys map to `report.reasons.<key>` strings.
export const REPORT_REASONS = [
  'spam',
  'hate',
  'violence',
  'harassment',
  'nudity',
  'falseInfo',
  'scam',
  'selfHarm',
  'ip',
  'other',
] as const;

export type ReportReason = (typeof REPORT_REASONS)[number];

// `users/{uid}/private/student`, written at onboarding by whoever claims to be
// one. Kept out of the profile document because that is world-readable to
// signed-in users; see `isStudent` on User. Neither field is verified — the
// email is never sent to, and the number is never checked — so this is a record
// of what somebody typed, nothing more.
export interface StudentInfo {
  universityEmail: string;
  studentId: string;
}

export interface Report {
  id: string;
  targetType: ReportTargetType;
  targetId: string;
  // Full Firestore document path of the target, so a moderator can remove a
  // nested comment/reply without reconstructing its parent ids.
  targetPath?: string;
  targetTitle: string;
  targetAuthorId: string;
  reportedBy: string;
  reason: string;
  status: ReportStatus;
  createdAt: number;
}
