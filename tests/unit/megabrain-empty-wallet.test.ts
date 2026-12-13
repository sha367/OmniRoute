/**
 * An account on MegaBrain pays for every model from one credit balance. Its 402 must park
 * the connection with the refusal's own text and link, not lock one model and leave the
 * connection looking healthy, and it must come back soon after a top-up.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TEST_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "omniroute-megabrain-402-"));
process.env.DATA_DIR = TEST_DATA_DIR;

const core = await import("../../src/lib/db/core.ts");
const providersDb = await import("../../src/lib/db/providers.ts");
const auth = await import("../../src/sse/services/auth.ts");
const accountFallback = await import("../../open-sse/services/accountFallback.ts");
const { handleNoCredentials } = await import("../../src/sse/handlers/chatHelpers.ts");
const { isCreditsExhaustedReprobeCandidate } =
  await import("../../src/lib/quota/connectionRecovery.ts");
const { findMegabrainUrl, megabrainTopUpLink, megabrainWalletError, safeMegabrainUrl } =
  await import("../../open-sse/services/accountFallback/megabrainWallet.ts");

const LINK =
  "https://getmegabrain.com/api-access?utm_source=api&utm_medium=refusal&utm_campaign=api-no-credits";
// The refusal as api.getmegabrain.com sends it to an account that never topped up.
const NO_CREDITS_YET =
  "Your MegaBrain account has no credits yet, so this request was refused; your key is fine. " +
  "The API is paid per request from your balance, with no subscription: top up from $5 and a " +
  "first top-up of $50 or more gets $5 of bonus credit; the same key then works at once. " +
  `How to start: ${LINK}`;
const MODEL = "anthropic/claude-opus-5.5";

async function seed(name = "main") {
  const connection = await providersDb.createProviderConnection({
    provider: "megabrain",
    authType: "apikey",
    name,
    apiKey: `mb-v1-${name}`,
    isActive: true,
    testStatus: "active",
  });
  return (connection as { id: string }).id;
}

test.beforeEach(() => {
  core.resetDbInstance();
  fs.rmSync(TEST_DATA_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  fs.mkdirSync(TEST_DATA_DIR, { recursive: true });
});

test.after(() => {
  core.resetDbInstance();
  fs.rmSync(TEST_DATA_DIR, { recursive: true, force: true });
});

test("a 402 parks the connection with the refusal and its link, and locks no model", async () => {
  const id = await seed();
  const result = await auth.markAccountUnavailable(id, 402, NO_CREDITS_YET, "megabrain", MODEL);
  assert.equal(result.shouldFallback, true);

  const after = await providersDb.getProviderConnectionById(id);
  assert.equal(after.testStatus, "credits_exhausted");
  assert.equal(after.lastError, NO_CREDITS_YET);
  assert.equal(accountFallback.getModelLockoutInfo("megabrain", id, MODEL), null);
  assert.equal(megabrainTopUpLink(after), LINK);
});

test("a combo that owns transient cooldowns still parks an empty wallet", async () => {
  const id = await seed();
  await auth.markAccountUnavailable(id, 402, NO_CREDITS_YET, "megabrain", MODEL, null, {
    persistUnavailableState: false,
    isCombo: true,
  });
  const after = await providersDb.getProviderConnectionById(id);
  assert.equal(after.testStatus, "credits_exhausted");
  assert.equal(after.lastError, NO_CREDITS_YET);
});

test("another MegaBrain account keeps serving", async () => {
  const empty = await seed("empty");
  const funded = await seed("funded");
  await auth.markAccountUnavailable(empty, 402, NO_CREDITS_YET, "megabrain", MODEL);
  const selected = await auth.getProviderCredentials("megabrain", null, null, MODEL);
  assert.equal(selected?.connectionId, funded);
});

test("while parked, clients get the refusal and its link, not a hint to reconnect", async () => {
  const id = await seed();
  await auth.markAccountUnavailable(id, 402, NO_CREDITS_YET, "megabrain", MODEL);
  const credentials = await auth.getProviderCredentials("megabrain", null, null, MODEL);
  const response = handleNoCredentials(credentials, null, "megabrain", MODEL, null, null);
  assert.equal(response.status, 402);
  const { error } = (await response.json()) as { error: { message: string } };
  assert.ok(error.message.includes(LINK), error.message);
  assert.doesNotMatch(error.message, /reconnect/);
});

test("the account's own vendor key running dry locks that model only", async () => {
  const id = await seed();
  await auth.markAccountUnavailable(
    id,
    402,
    "[BYOK] Your API account has insufficient funds. Please check your billing details with your API provider.",
    "megabrain",
    MODEL
  );
  const after = await providersDb.getProviderConnectionById(id);
  assert.equal(after.testStatus, "active");
  assert.equal(accountFallback.getModelLockoutInfo("megabrain", id, MODEL)?.reason, "credits");
});

test("a parked MegaBrain connection is re-admitted minutes after a top-up, others wait", () => {
  const parkedAt = Date.parse("2026-12-13T09:00:00.000Z");
  const row = {
    id: "c1",
    testStatus: "credits_exhausted",
    lastErrorAt: new Date(parkedAt).toISOString(),
  };
  const minutes = (n: number) => parkedAt + n * 60_000;
  const megabrain = { ...row, provider: "megabrain" };
  assert.equal(isCreditsExhaustedReprobeCandidate(megabrain, minutes(1)), false);
  assert.equal(isCreditsExhaustedReprobeCandidate(megabrain, minutes(2)), true);
  assert.equal(
    isCreditsExhaustedReprobeCandidate({ ...row, provider: "openai" }, minutes(29)),
    false
  );
  assert.equal(isCreditsExhaustedReprobeCandidate(row, minutes(30)), true);
});

test("the stored error always carries a link, whatever form the refusal takes", () => {
  assert.equal(
    megabrainWalletError(JSON.stringify({ error: { code: 402, message: NO_CREDITS_YET } })),
    NO_CREDITS_YET
  );
  for (const text of ["", null, "{broken", "This key is over its spend limit."]) {
    assert.ok(findMegabrainUrl(megabrainWalletError(text)), String(text));
  }
  const long = megabrainWalletError(`${"x".repeat(900)} ${LINK}`);
  assert.ok(long.length < 400 && long.endsWith(LINK));
});

test("only an https getmegabrain.com address becomes a link", () => {
  assert.equal(
    safeMegabrainUrl("https://app.getmegabrain.com/x"),
    "https://app.getmegabrain.com/x"
  );
  for (const bad of [
    "http://getmegabrain.com/credits",
    "https://getmegabrain.com.evil.example/credits",
    "https://evilgetmegabrain.com/credits",
    "https://getmegabrain.com@evil.example/",
    "javascript:alert(1)",
    undefined,
  ]) {
    assert.equal(safeMegabrainUrl(bad), null, String(bad));
  }
  assert.equal(findMegabrainUrl(`See https://evil.example/ or (${LINK}).`), LINK);
  assert.equal(
    megabrainTopUpLink({ provider: "openai", testStatus: "credits_exhausted", lastError: LINK }),
    null
  );
  assert.equal(megabrainTopUpLink({ provider: "megabrain", testStatus: "active" }), null);
});
