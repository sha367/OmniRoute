/**
 * MegaBrain bills every model of an account against one credit balance, so its 402 is an
 * empty wallet, not a per-model billing miss. The refusal says what to do and links to the
 * page where credits are bought; that text belongs on the connection row, where the owner
 * of the account looks, and not only in the failed response a client may swallow.
 *
 * Client-safe: pure string helpers, also imported by the dashboard.
 */
const MEGABRAIN_IDS = new Set(["megabrain", "mb"]);
export const MEGABRAIN_TOP_UP_URL = "https://getmegabrain.com/credits";
const MAX_REFUSAL_LENGTH = 600;

// The account's own key for another vendor (BYOK on MegaBrain) ran dry: the MegaBrain
// balance is not involved and the other models keep working.
const BYOK_REFUSAL = /\[BYOK\]/i;

export function isMegabrainProvider(provider: string | null | undefined): boolean {
  return typeof provider === "string" && MEGABRAIN_IDS.has(provider);
}

/** A 402 from MegaBrain about the account's credits. The caller has checked the status. */
export function isMegabrainWalletRefusal(
  provider: string | null | undefined,
  errorText?: string | null
): boolean {
  return isMegabrainProvider(provider) && !BYOK_REFUSAL.test(String(errorText ?? ""));
}

/** An https link on getmegabrain.com, or null: upstream text never becomes a link elsewhere. */
export function safeMegabrainUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    const ownHost =
      url.hostname === "getmegabrain.com" || url.hostname.endsWith(".getmegabrain.com");
    return url.protocol === "https:" && ownHost && !url.username && !url.port ? url.href : null;
  } catch {
    return null;
  }
}

/** The first MegaBrain link in a text, without the punctuation that follows it. */
export function findMegabrainUrl(text: string | null | undefined): string | null {
  for (const match of String(text ?? "").matchAll(/https:\/\/[^\s"'<>\\]+/g)) {
    const url = safeMegabrainUrl(match[0].replace(/[.,;:!?)\]}]+$/, ""));
    if (url) return url;
  }
  return null;
}

function refusalMessage(errorText: string | null | undefined): string {
  const text = String(errorText ?? "").trim();
  if (!text.startsWith("{")) return text;
  try {
    const message = (JSON.parse(text) as { error?: { message?: unknown } }).error?.message;
    return typeof message === "string" ? message.trim() : "";
  } catch {
    return "";
  }
}

/**
 * The connection's last error for an empty MegaBrain wallet: the refusal in full (the
 * generic path keeps 100 characters and loses the link at its end), always with a link.
 */
export function megabrainWalletError(errorText: string | null | undefined): string {
  const message =
    refusalMessage(errorText).replace(/\s+/g, " ") || "Your MegaBrain account is out of credits.";
  if (message.length <= MAX_REFUSAL_LENGTH && findMegabrainUrl(message)) return message;
  return `${message.slice(0, 200).trimEnd()} Top up: ${findMegabrainUrl(message) ?? MEGABRAIN_TOP_UP_URL}`;
}

/** What to open from a connection row whose MegaBrain account is out of credits, else null. */
export function megabrainTopUpLink(connection: {
  provider?: string | null;
  testStatus?: string | null;
  lastError?: string | null;
}): string | null {
  if (!isMegabrainProvider(connection.provider)) return null;
  if (connection.testStatus !== "credits_exhausted") return null;
  return findMegabrainUrl(connection.lastError) ?? MEGABRAIN_TOP_UP_URL;
}
