import * as AuthSession from 'expo-auth-session';
import * as Crypto from 'expo-crypto';
import { signInWithCustomToken } from 'firebase/auth';
import { httpsCallable } from 'firebase/functions';
import { auth, functions } from './firebase';
import { TERMS_VERSION } from '../config/links';
import {
  MICROSOFT_CLIENT_ID,
  MICROSOFT_ISSUER,
  MICROSOFT_REDIRECT_URI,
} from '../config/microsoft';

// The app drives the whole OAuth code+PKCE flow itself because Firebase's own
// Microsoft provider is unreachable from React Native (its popup/redirect
// methods are web-only, and it rejects a token obtained elsewhere). The
// id_token that comes back is worthless on its own — only the
// `microsoftSignIn` function can turn it into a session, and it verifies the
// signature, audience, issuer and nonce before it does.
//
// Errors are thrown with machine-readable messages for the screen to map onto
// translated text: 'cancelled' (user backed out — not worth showing),
// 'email-exists', 'email-unverified', 'microsoft-failed'.
export async function signInWithMicrosoft(): Promise<void> {
  const discovery = await AuthSession.fetchDiscoveryAsync(MICROSOFT_ISSUER);

  // Fresh per attempt. Microsoft echoes it into the id_token, and the function
  // refuses a token whose nonce doesn't match the one we just sent — that is
  // what stops a token captured from another session being replayed.
  const nonce = Crypto.randomUUID();

  const request = new AuthSession.AuthRequest({
    clientId: MICROSOFT_CLIENT_ID,
    redirectUri: MICROSOFT_REDIRECT_URI,
    scopes: ['openid', 'profile', 'email'],
    responseType: AuthSession.ResponseType.Code,
    usePKCE: true,
    // Without this the flow silently uses whichever account the device
    // browser is already signed into, and there is no way back: the sign-in
    // happens in a Custom Tab (Android) / SFSafariViewController (iOS), which
    // shares cookies with the real browser, so a student who opened their
    // university portal once is signed in as that account before the page is
    // even drawn. No picker, no "use another account", and nothing in this app
    // to change it — logging out would mean logging out of Microsoft itself.
    //
    // `select_account` makes Entra always offer the choice. It costs one tap
    // for somebody with a single account, and it is the difference between
    // working and not for everybody else — which here is most people, since
    // the audience is students who have a university account and a personal
    // one. It is also what makes a blocked university tenant diagnosable at
    // all: you can try the same app with a personal account.
    prompt: AuthSession.Prompt.SelectAccount,
    extraParams: { nonce },
  });

  const result = await request.promptAsync(discovery);
  if (result.type === 'cancel' || result.type === 'dismiss') throw new Error('cancelled');
  if (result.type !== 'success' || result.params.error) throw new Error('microsoft-failed');

  const code = result.params.code;
  // Generated inside promptAsync, so it can only be read afterwards.
  const codeVerifier = request.codeVerifier;
  if (!code || !codeVerifier) throw new Error('microsoft-failed');

  const tokens = await AuthSession.exchangeCodeAsync(
    {
      clientId: MICROSOFT_CLIENT_ID,
      code,
      redirectUri: MICROSOFT_REDIRECT_URI,
      extraParams: { code_verifier: codeVerifier },
    },
    discovery,
  );
  if (!tokens.idToken) throw new Error('microsoft-failed');

  const exchange = httpsCallable<
    { idToken: string; nonce: string; termsVersion: string },
    { token: string }
  >(functions, 'microsoftSignIn');

  // TERMS_VERSION travels with the request so the server records which revision
  // the user accepted when it creates their profile.
  const { data } = await exchange({ idToken: tokens.idToken, nonce, termsVersion: TERMS_VERSION });
  await signInWithCustomToken(auth, data.token);
}
