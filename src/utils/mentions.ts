// Username / @mention helpers, shared by registration, profile editing and the
// four places a mention can be written (post body, discussion body, post
// comments, discussion replies).

const USERNAME_RE = /^[a-z0-9_]{3,20}$/;
// A mention is @username preceded by start-of-text or a non-word char, so the
// "@" inside an email (foo@bar) is not treated as a mention.
//
// The trailing lookahead matters: usernames are capped at 20 characters, and
// without it "@" followed by 21 word characters matched the first 20 and
// notified whoever owns *that* handle — a different person from the one the
// writer was typing at. Now an over-long run matches nothing, which is the
// honest answer, since no such username can exist.
const MENTION_RE = /(^|[^a-zA-Z0-9_])@([a-zA-Z0-9_]{3,20})(?![a-zA-Z0-9_])/g;

const MAX_MENTIONS_PER_MESSAGE = 10;

// Trim + lowercase. Usernames are always stored/compared in lowercase.
export function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase();
}

export function isValidUsername(name: string): boolean {
  return USERNAME_RE.test(name);
}

// Extract the unique, normalized usernames mentioned in a piece of text,
// capped so one message can't fan out to an unbounded number of notifications.
export function parseMentions(text: string): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(MENTION_RE)) {
    found.add(match[2].toLowerCase());
    if (found.size >= MAX_MENTIONS_PER_MESSAGE) break;
  }
  return Array.from(found);
}
