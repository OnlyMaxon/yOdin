// ── The region, named once ───────────────────────────────────────────────────
// Every function in this project runs in europe-west1, next to the Firestore
// database, and the literal was repeated in eight modules.
//
// It is repeated *as a per-module constant* for a reason worth keeping: index.ts
// calls `setGlobalOptions({ region })` in its body, but it imports these modules
// at the top of the file, so their function definitions run first and never see
// that global. Firestore triggers still land correctly — their region comes from
// the database location — but a callable would silently deploy to us-central1,
// sending an EU user's data through the US. So each definition pins the region
// explicitly; what changes here is only that they all pin the *same named*
// value instead of nine copies of a string.
//
// The client has its own copy in src/services/firebase.ts (`getFunctions(app,
// 'europe-west1')`) and cannot import this — different package, different
// bundle. A callable's region is part of its URL, so those two must agree.
export const REGION = 'europe-west1';
