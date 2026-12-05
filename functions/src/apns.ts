import http2 from 'node:http2';
import { defineSecret } from 'firebase-functions/params';
import { SignJWT, importPKCS8 } from 'jose';

// Push to iOS goes straight to Apple rather than through firebase-admin.
//
// `expo-notifications` hands back a native token: an FCM registration token on
// Android, but a raw APNs device token on iOS. firebase-admin only speaks FCM
// tokens, so the iOS half would silently go nowhere if it were sent the same
// way. Rather than add the Firebase iOS SDK to the app just to get an FCM
// token out of it, the function talks APNs directly.
//
// The same key as Sign in with Apple, which Apple allows outright — "one key is
// used for all of your apps" — but only because APNs was *added* to it in
// Keys ▸ Edit. A key's services are chosen at creation and a SIWA-only key is
// refused by APNs with 403 InvalidProviderToken, so this is a property of that
// particular key, not of Apple keys in general. The team id is shared either
// way, so that secret is reused.
const APPLE_APNS_KEY = defineSecret('APPLE_APNS_KEY');
const APPLE_APNS_KEY_ID = defineSecret('APPLE_APNS_KEY_ID');
const APPLE_TEAM_ID = defineSecret('APPLE_TEAM_ID');

// Bound onto whichever trigger calls sendApns — a secret not declared on the
// function is simply absent at runtime, and the send would fail on a key that
// reads as undefined.
export const APNS_SECRETS = [APPLE_APNS_KEY, APPLE_APNS_KEY_ID, APPLE_TEAM_ID];

const BUNDLE_ID = 'app.yodin';
const PROD_HOST = 'https://api.push.apple.com';
const SANDBOX_HOST = 'https://api.sandbox.push.apple.com';

// Apple rejects a provider token regenerated more often than once every 20
// minutes and expires it after 60, so it is minted once per warm instance and
// reused. Well inside both bounds.
const TOKEN_TTL_MS = 30 * 60 * 1000;
let cached: { jwt: string; at: number } | null = null;

async function providerToken(): Promise<string> {
  if (cached && Date.now() - cached.at < TOKEN_TTL_MS) return cached.jwt;
  const key = await importPKCS8(APPLE_APNS_KEY.value().replace(/\\n/g, '\n'), 'ES256');
  const jwt = await new SignJWT({})
    .setProtectedHeader({ alg: 'ES256', kid: APPLE_APNS_KEY_ID.value() })
    .setIssuer(APPLE_TEAM_ID.value())
    .setIssuedAt(Math.floor(Date.now() / 1000))
    .sign(key);
  cached = { jwt, at: Date.now() };
  return jwt;
}

type ApnsResult = { ok: boolean; stale: boolean; why: string };

// Status and reason, for the caller to log. Never the token: a push token is a
// device identifier, and Cloud Logging is not a place to keep one.
const describe = (r: { status: number; reason: string }) => `${r.status} ${r.reason || '-'}`;

// A send has to finish or give up on its own. Apple answers in milliseconds;
// ten seconds is only the point past which something is wrong with the socket
// rather than with us.
const REQUEST_TIMEOUT_MS = 10_000;

function postOnce(
  host: string,
  token: string,
  jwt: string,
  payload: string,
): Promise<{ status: number; reason: string }> {
  return new Promise((resolve) => {
    const session = http2.connect(host);
    let settled = false;
    // Without this a dead socket keeps the function alive until the platform
    // timeout, which on a trigger means paying for the whole window. `destroy`
    // and not `close`: a session that errored or never answered is not going
    // to shut down gracefully, and every path through here ends the request.
    let timer: NodeJS.Timeout | undefined;
    const done = (status: number, reason: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      session.destroy();
      resolve({ status, reason });
    };
    timer = setTimeout(() => done(0, 'timeout'), REQUEST_TIMEOUT_MS);
    session.on('error', () => done(0, 'session-error'));

    let status = 0;
    let body = '';

    let req: http2.ClientHttp2Stream;
    try {
      req = session.request({
        ':method': 'POST',
        ':path': `/3/device/${token}`,
        authorization: `bearer ${jwt}`,
        'apns-topic': BUNDLE_ID,
        'apns-push-type': 'alert',
        'apns-priority': '10',
        'content-type': 'application/json',
      });
    } catch {
      // `request` throws outright on a session that is already gone — a DNS
      // failure or a refused connection can land before this line runs. The
      // timeout above would still settle the promise, but only after holding
      // the socket and the invocation open for ten seconds over nothing.
      done(0, 'request-failed');
      return;
    }

    req.on('response', (headers) => {
      status = Number(headers[':status'] ?? 0);
    });
    req.on('error', () => done(0, 'request-error'));
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      let reason = '';
      try {
        reason = body ? (JSON.parse(body).reason ?? '') : '';
      } catch {
        reason = body.slice(0, 120);
      }
      done(status, reason);
    });
    // A reset stream closes without ever ending its readable side, and then
    // only the timeout would answer. `done` ignores this once `end` has fired,
    // so the normal path is unaffected.
    req.on('close', () => done(status, 'stream-closed'));
    req.end(payload);
  });
}

// A token is only valid against the environment it was issued in. Release and
// TestFlight builds are production; a build run from Xcode is sandbox, and
// Apple answers BadDeviceToken rather than saying which. Trying production
// first and falling back keeps a developer's own device working without
// storing the environment alongside every token.
//
// The *key* carries an environment too, and that is the trap. A key is enabled
// for "Sandbox & Production" or for one of them, and the host it has no standing
// on answers 403 BadEnvironmentKeyInToken for every send — a dead end with no
// symptom anywhere: the function returns, nothing is delivered, nothing is
// logged as wrong. Our key serves production only, which is what ships:
// `mode: production` in app.json means every build — TestFlight, App Store, and
// a local EAS build — registers in that environment. The sandbox leg stays anyway: it costs one
// request on a path nothing currently takes, and dropping it is exactly how this
// becomes invisible again if the key is ever replaced.
const ENV_MISMATCH = (r: { status: number; reason: string }) =>
  r.status === 403 && r.reason === 'BadEnvironmentKeyInToken';
const WRONG_ENV_TOKEN = (r: { status: number; reason: string }) =>
  r.status === 400 && r.reason === 'BadDeviceToken';

async function post(token: string, jwt: string, payload: string): Promise<ApnsResult> {
  const prod = await postOnce(PROD_HOST, token, jwt, payload);
  if (prod.status === 200) return { ok: true, stale: false, why: '' };
  // 410 Unregistered is Apple saying the app is gone from that device.
  if (prod.status === 410) return { ok: false, stale: true, why: describe(prod) };
  // Anything else — a throttle, a 500, a timeout — is not about this token.
  if (!ENV_MISMATCH(prod) && !WRONG_ENV_TOKEN(prod)) {
    return { ok: false, stale: false, why: describe(prod) };
  }

  const sand = await postOnce(SANDBOX_HOST, token, jwt, payload);
  if (sand.status === 200) return { ok: true, stale: false, why: '' };
  if (sand.status === 410) return { ok: false, stale: true, why: describe(sand) };

  // Delete only when both environments were reachable with this key and both
  // called the token bad. If either answered BadEnvironmentKeyInToken the key
  // has no standing there, so its verdict on the token means nothing — and
  // acting on it would delete the live tokens of the environment the key *does*
  // serve, on every notification. A misconfigured key must never cost data.
  return {
    ok: false,
    stale: !ENV_MISMATCH(prod) && !ENV_MISMATCH(sand) && WRONG_ENV_TOKEN(prod) && WRONG_ENV_TOKEN(sand),
    why: `prod ${describe(prod)} / sandbox ${describe(sand)}`,
  };
}

export async function sendApns(
  tokens: string[],
  title: string,
  body: string,
  data: Record<string, string>,
): Promise<{ stale: string[]; failed: string[] }> {
  if (tokens.length === 0) return { stale: [], failed: [] };
  const jwt = await providerToken();
  // Nested under `body`, not spread at the top level, because that is the only
  // place expo-notifications looks: `serializedNotificationData` in its
  // NotificationRecords.swift returns `userInfo["body"]` for anything whose
  // trigger is a UNPushNotificationTrigger — i.e. every remote notification.
  // Top-level keys do arrive in the payload and are then invisible to JS, so
  // the alert shows correctly and a tap has nothing to route on. Android is
  // the opposite: FCM's flat data map is what reaches `content.data` there,
  // which is why push.ts sends the same object two different ways.
  const payload = JSON.stringify({
    aps: { alert: { title, body }, sound: 'default' },
    body: data,
  });

  const results = await Promise.all(
    tokens.map(async (t) => ({ token: t, res: await post(t, jwt, payload) })),
  );
  return {
    stale: results.filter((r) => r.res.stale).map((r) => r.token),
    // Why each send failed, for the caller to log. A wrong key fails every
    // send with the same reason and is otherwise invisible — see the APNs
    // environment note in ARCHITECTURE.md.
    failed: results.filter((r) => !r.res.ok).map((r) => r.res.why),
  };
}
