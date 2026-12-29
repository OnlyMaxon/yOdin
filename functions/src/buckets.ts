// ── The two Storage buckets, named once ──────────────────────────────────────
// The app's media lives in the EU bucket. The project's default bucket is a
// stale US one that still holds a few old avatars, so anything that sweeps a
// user's files has to sweep both — which is why this is a pair and not a single
// name, and why it cannot come from one environment variable the way the client
// reads `EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET`.
//
// It lives here because it was starting to spread: `accountDeletion.ts` declared
// both names for its deleteFiles sweep, and the superseded-avatar cleanup in
// `identitySweep.ts` then declared them again. Two copies of a bucket name is
// how a future migration half-happens.
//
// These are not secrets — a bucket name is in every download URL the app hands
// out. What matters is that the client's env var names the same EU bucket as
// MEDIA_BUCKET; if those two ever disagree, uploads land where nothing looks for
// them.
export const MEDIA_BUCKET = 'yodin-23362';
export const LEGACY_BUCKET = 'yodin-23362.firebasestorage.app';

// Everything that has ever held this project's media, for sweeps that must not
// miss the stale one.
export const STORAGE_BUCKETS = [MEDIA_BUCKET, LEGACY_BUCKET] as const;
