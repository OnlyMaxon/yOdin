import { onRequest } from 'firebase-functions/v2/https';
import { getFirestore } from 'firebase-admin/firestore';
import { REGION } from './region';

// ── Shared links ─────────────────────────────────────────────────────────────
// Everything behind https://yodin.app/p/<id>, /q/<id> and /u/<handle-or-uid>.
//
// With the app installed, this code never runs: iOS Universal Links and Android
// App Links hand the URL straight to the app (see web/.well-known/). It runs for
// everyone else — someone on a desktop, someone without the app, and, most
// importantly, the crawlers that build the preview card in WhatsApp, Telegram
// and iMessage. So the job here is two things: emit Open Graph tags that
// describe the actual content, and give a human a way in.
//
// Why a function rather than a static page: posts and profiles are behind
// `request.auth != null` in firestore.rules, so no client-side page could read
// them. The Admin SDK can, which is exactly why this file has to be careful
// about what it puts on the open web.
const db = () => getFirestore();


const SITE = 'https://yodin.app';
const APP_STORE = 'https://apps.apple.com/app/id6825844614';
const PLAY_STORE = 'https://play.google.com/store/apps/details?id=app.yodin';
const FALLBACK_IMAGE = `${SITE}/img/og.jpg`;

// A preview image is pasted into other people's pages, so the host is checked
// rather than trusted: these are the only places our own media can come from
// (Storage for uploads, Google's CDN for a Google sign-in avatar). Anything
// else falls back to the site card instead of letting a stored string point a
// crawler wherever it likes.
const IMAGE_HOSTS = new Set([
  'firebasestorage.googleapis.com',
  'storage.googleapis.com',
  'lh3.googleusercontent.com',
]);

// ── Security headers, because Hosting's do not reach here ────────────────────
// `firebase.json` declares CSP, HSTS, Referrer-Policy, Permissions-Policy and
// nosniff for `**`, and every one of them applies to content Hosting serves
// itself. A path rewritten to this function is answered by the function, and
// those headers are simply absent from the response — verified against the live
// site: the landing page carries all five, `/u/…` and `/p/…` carried none.
//
// Which is backwards, because these are the only pages in the project that put
// user-written strings on the open web for anonymous readers. `esc()` is what
// keeps that safe; this is the second line, for the day `esc()` is wrong.
//
// The image hosts come from IMAGE_HOSTS rather than being spelled out again.
// Writing the list twice is how the two drift apart, and the version in
// `firebase.json` already did: it named two of the three, which would have
// blocked previews served from the legacy bucket.
const SECURITY_HEADERS: Record<string, string> = {
  'Content-Security-Policy': [
    "default-src 'none'",
    `img-src 'self' ${[...IMAGE_HOSTS].map((h) => `https://${h}`).join(' ')}`,
    // One inline <style> block, and the page uses a system font stack, so no
    // font-src is needed.
    "style-src 'unsafe-inline'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; '),
  'Strict-Transport-Security': 'max-age=31556926',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Content-Type-Options': 'nosniff',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
};

function safeImage(url: unknown): string {
  if (typeof url !== 'string' || !url) return FALLBACK_IMAGE;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && IMAGE_HOSTS.has(parsed.hostname) ? url : FALLBACK_IMAGE;
  } catch {
    return FALLBACK_IMAGE;
  }
}

function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function clamp(text: unknown, max: number): string {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length <= max ? s : `${s.slice(0, max - 1).trimEnd()}…`;
}

interface Preview {
  title: string;
  description: string;
  image: string;
  /** Deep link the "Open in yOdin" button fires, for browsers that swallow universal links. */
  appUrl: string;
}

function page(p: Preview, canonical: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(p.title)} — yOdin</title>
<meta name="description" content="${esc(p.description)}">
<!-- User content is readable only to signed-in people inside the app. A link
     preview is for whoever was handed the link, not a decision to publish this
     to search, so these pages stay out of the index while remaining crawlable
     (facebookexternalhit obeys robots.txt, so a Disallow would kill previews). -->
<meta name="robots" content="noindex, nofollow">
<link rel="canonical" href="${esc(canonical)}">
<meta name="theme-color" content="#6C35DE">
<meta property="og:type" content="article">
<meta property="og:site_name" content="yOdin">
<meta property="og:title" content="${esc(p.title)}">
<meta property="og:description" content="${esc(p.description)}">
<meta property="og:url" content="${esc(canonical)}">
<meta property="og:image" content="${esc(p.image)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(p.title)}">
<meta name="twitter:description" content="${esc(p.description)}">
<meta name="twitter:image" content="${esc(p.image)}">
<link rel="icon" href="/img/favicon-32.png" sizes="32x32">
<link rel="apple-touch-icon" href="/img/apple-touch-icon.png">
<style>
:root{--primary:#6C35DE;--bg:#F3F0FB;--surface:#FFFFFF;--text:#18132A;--text-dim:#7B6FA0;--border:#E2DCF3}
@media (prefers-color-scheme:dark){:root{--primary:#8B5CF6;--bg:#0F0A1E;--surface:#1C1530;--text:#F0ECF9;--text-dim:#9B8FC4;--border:#2E2248}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;background:var(--bg);color:var(--text);
  font-family:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;line-height:1.55}
.card{width:min(460px,100%);background:var(--surface);border:1px solid var(--border);border-radius:24px;padding:32px;text-align:center}
.logo{display:flex;align-items:center;justify-content:center;gap:9px;font-weight:700;font-size:17px;margin-bottom:22px}
.logo img{width:28px;height:28px;border-radius:8px}
.shot{width:100%;aspect-ratio:1.91/1;object-fit:cover;border-radius:16px;margin-bottom:20px;background:var(--bg)}
h1{font-size:21px;line-height:1.3;margin:0 0 10px;font-weight:700}
.desc{color:var(--text-dim);font-size:15.5px;margin:0 0 26px}
.open{display:block;padding:14px;border-radius:999px;background:var(--primary);color:#fff;font-weight:600;text-decoration:none;margin-bottom:22px}
.get{font-size:13.5px;color:var(--text-dim);margin:0 0 14px}
.stores{display:flex;gap:12px;justify-content:center;flex-wrap:wrap}
.stores img{height:44px;width:auto}
.home{display:block;margin-top:24px;font-size:13.5px;color:var(--text-dim)}
</style>
</head>
<body>
<div class="card">
  <div class="logo"><img src="/img/favicon-32.png" alt="" width="28" height="28">yOdin</div>
  <img class="shot" src="${esc(p.image)}" alt="">
  <h1>${esc(p.title)}</h1>
  <p class="desc">${esc(p.description)}</p>
  <!-- Deliberately a button and not an automatic redirect: with the app
       installed this page is never reached, so an auto-jump would only fire in
       the in-app browsers (Instagram, Facebook) that swallow universal links,
       where it produces a confusing system prompt and breaks the back gesture. -->
  <a class="open" href="${esc(p.appUrl)}">Open in yOdin</a>
  <p class="get">Don't have the app?</p>
  <div class="stores">
    <a href="${APP_STORE}"><img src="/img/appstore-badge.svg" alt="Download on the App Store" width="132" height="44"></a>
    <a href="${PLAY_STORE}"><img src="/img/googleplay-badge.png" alt="Get it on Google Play" width="114" height="44"></a>
  </div>
  <a class="home" href="${SITE}/">What is yOdin?</a>
</div>
</body>
</html>`;
}

const NOT_FOUND: Preview = {
  title: 'This content is no longer available',
  description: 'It may have been deleted by its author or removed by a moderator.',
  image: FALLBACK_IMAGE,
  appUrl: 'app.yodin://',
};

async function previewPost(id: string): Promise<Preview | null> {
  const snap = await db().doc(`posts/${id}`).get();
  if (!snap.exists) return null;
  const d = snap.data() ?? {};
  const photo = Array.isArray(d.imageURLs) && d.imageURLs.length ? d.imageURLs[0] : d.videoPoster;
  return {
    title: clamp(d.title, 90) || 'A post on yOdin',
    description: clamp(d.description, 180) || `Shared by ${clamp(d.authorName, 40)} on yOdin.`,
    image: safeImage(photo),
    appUrl: `app.yodin://p/${encodeURIComponent(id)}`,
  };
}

async function previewDiscussion(id: string): Promise<Preview | null> {
  const snap = await db().doc(`discussions/${id}`).get();
  if (!snap.exists) return null;
  const d = snap.data() ?? {};
  const photo = Array.isArray(d.imageURLs) && d.imageURLs.length ? d.imageURLs[0] : d.videoPoster;
  const asked = clamp(d.authorName, 40);
  return {
    title: clamp(d.question, 90) || 'A question on yOdin',
    description: asked
      ? `${asked} asked this in the yOdin forum. Open the app to answer.`
      : 'A question in the yOdin forum.',
    image: safeImage(photo),
    appUrl: `app.yodin://q/${encodeURIComponent(id)}`,
  };
}

async function previewUser(segment: string): Promise<Preview | null> {
  // The segment is a handle or a uid, and the two cannot be confused: a handle
  // matches ^[a-z0-9_]{3,20}$ (enforced in firestore.rules), while a uid is
  // 28 characters or, for a Microsoft account, `ms:<tid>:<oid>`. The registry
  // is asked first and is authoritative — users.username is only a denormalised
  // copy and can lag behind a rename.
  let uid = segment;
  if (/^[a-z0-9_]{3,20}$/.test(segment)) {
    const handle = await db().doc(`usernames/${segment}`).get();
    if (!handle.exists) return null;
    uid = String(handle.data()?.uid ?? '');
    if (!uid) return null;
  }

  const snap = await db().doc(`users/${uid}`).get();
  if (!snap.exists) return null;
  const d = snap.data() ?? {};
  const name = clamp(`${d.firstName ?? ''} ${d.lastName ?? ''}`, 60) || 'A member of yOdin';
  const handle = typeof d.username === 'string' && d.username ? ` (@${d.username})` : '';
  // Nationality and city are deliberately left out of the description. They are
  // visible to signed-in users in the app, but a preview card is pasted into
  // group chats, and where somebody is from and where they now live is not
  // something to volunteer on their behalf. A bio is theirs to write, so it is
  // used when present.
  return {
    title: `${name}${handle}`,
    description: clamp(d.bio, 180) || 'See their posts and questions on yOdin.',
    image: safeImage(d.photoURL),
    appUrl: `app.yodin://u/${encodeURIComponent(segment)}`,
  };
}

export const shareLink = onRequest(
  // Public on purpose: every reader is an anonymous crawler or a person who may
  // not have an account. The Cloud Run service therefore needs the allUsers
  // invoker binding, which has to be granted in the console once — a redeploy
  // does not restore it (that is how deleteAccount broke in production).
  // The region is pinned here for one reason beyond the usual (see region.ts):
  // the Hosting rewrite in firebase.json names europe-west1 explicitly, so a
  // function that deployed anywhere else would simply never be reached by
  // /p/**, /q/** and /u/**.
  { region: REGION, invoker: 'public', memory: '256MiB', maxInstances: 10 },
  async (req, res) => {
    const match = /^\/(p|q|u)\/([^/?#]+)\/?$/.exec(req.path);
    let preview: Preview | null = null;

    if (match) {
      const [, kind, raw] = match;
      let id: string;
      try {
        id = decodeURIComponent(raw);
      } catch {
        id = raw;
      }
      // Firestore document ids cannot contain a slash and are capped at 1500
      // bytes; anything else is a crawler probing paths, not one of our links.
      if (id && id.length <= 200 && !id.includes('/')) {
        try {
          preview =
            kind === 'p'
              ? await previewPost(id)
              : kind === 'q'
                ? await previewDiscussion(id)
                : await previewUser(id);
        } catch (e) {
          console.error('shareLink lookup failed', { path: req.path, error: String(e) });
          preview = null;
        }
      }
    }

    const canonical = `${SITE}${req.path}`;
    // A 404 on deleted content is the point: crawlers stop showing a card for
    // something that no longer exists, and a moderated post stops being
    // previewable the moment it is removed. The page body is still friendly.
    // Repeats are served by the Hosting CDN rather than waking this function,
    // which is what keeps a widely forwarded link from costing anything.
    res
      .status(preview ? 200 : 404)
      .set(SECURITY_HEADERS)
      .set('Content-Type', 'text/html; charset=utf-8')
      .set('Cache-Control', preview ? 'public, max-age=300, s-maxage=3600' : 'public, max-age=60')
      .send(page(preview ?? NOT_FOUND, canonical));
  },
);
