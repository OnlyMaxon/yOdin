import { Platform, Share } from 'react-native';

// The outgoing half of shared links. Uses React Native's own Share, so there is
// no new dependency: it opens the system sheet, which is what people expect.
//
// The two platforms disagree about the payload, and getting it wrong is how a
// shared link arrives with no link in it:
//   iOS   shows `message` and `url` as separate items, and the receiving app
//         composes them — passing the URL inside the text as well would paste
//         it twice.
//   Android ignores `url` entirely. Whatever is not in `message` is lost.
export async function shareUrl(url: string, message: string): Promise<void> {
  try {
    await Share.share(
      Platform.OS === 'ios' ? { message, url } : { message: `${message}\n${url}` },
    );
  } catch {
    // Dismissing the sheet rejects on some Android OEM implementations, and a
    // failed share is not worth an alert — the user either sent it or did not.
  }
}
