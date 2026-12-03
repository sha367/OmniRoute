/**
 * Combo split timeouts (fork mb/combo-split-timeouts):
 *  - `streamTargetTimeoutMs` bounds streaming targets instead of `targetTimeoutMs`
 *  - `exemptFinalTarget` lets the combo's last target run without the per-target timer
 * Orchestration through the public handleComboChat with an injected handleSingleModel.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TEST_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "omniroute-combo-split-timeouts-"));
process.env.DATA_DIR = TEST_DATA_DIR;
process.env.API_KEY_SECRET = process.env.API_KEY_SECRET || "combo-split-timeouts-secret";

const { handleComboChat } = await import("../../../open-sse/services/combo.ts");
const { resetAllCircuitBreakers } = await import("../../../src/shared/utils/circuitBreaker.ts");

const noop = () => {};
const log = { info: noop, warn: noop, debug: noop, error: noop };
type Body = Record<string, unknown>;
type Target = { modelAbortSignal?: AbortSignal | null; isFinalTarget?: boolean } | undefined;

function okResponse(content: string) {
  return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content } }] }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function hangUntilAbort(target: Target) {
  return new Promise<Response>((resolve) => {
    const sig = target?.modelAbortSignal;
    const onAbort = () => resolve(new Response(null, { status: 599 }));
    if (sig?.aborted) return onAbort();
    sig?.addEventListener("abort", onAbort, { once: true });
  });
}

const baseConfig = { maxRetries: 0, retryDelayMs: 0, fallbackDelayMs: 0 };

test.beforeEach(() => resetAllCircuitBreakers());

test("exemptFinalTarget: a slow final target is not cut by the per-target timer", async () => {
  const finalFlags: Array<boolean | undefined> = [];
  const res = await handleComboChat({
    body: { messages: [{ role: "user", content: "ping" }] },
    combo: {
      name: "split-exempt-final",
      strategy: "priority",
      models: ["openai/hangs", "claude/slow-final"],
      config: { ...baseConfig, targetTimeoutMs: 40, exemptFinalTarget: true },
    },
    handleSingleModel: async (_b: Body, modelStr: string, target: Target) => {
      finalFlags.push(target?.isFinalTarget);
      if (modelStr === "openai/hangs") return hangUntilAbort(target);
      await new Promise((r) => setTimeout(r, 150));
      return okResponse("long-final-answer");
    },
    isModelAvailable: async () => true,
    log,
    settings: null,
    allCombos: null,
  });
  assert.equal(res.status, 200);
  assert.deepEqual(finalFlags, [false, true]);
  const body = (await res.json()) as { choices: Array<{ message: { content: string } }> };
  assert.equal(body.choices[0].message.content, "long-final-answer");
});

test("without exemptFinalTarget the same slow final target times out (upstream behaviour)", async () => {
  const res = await handleComboChat({
    body: { messages: [{ role: "user", content: "ping" }] },
    combo: {
      name: "split-no-exempt",
      strategy: "priority",
      models: ["openai/hangs", "claude/slow-final"],
      config: { ...baseConfig, targetTimeoutMs: 40 },
    },
    handleSingleModel: async (_b: Body, modelStr: string, target: Target) => {
      if (modelStr === "openai/hangs") return hangUntilAbort(target);
      await new Promise((r) => setTimeout(r, 150));
      return okResponse("never-seen");
    },
    isModelAvailable: async () => true,
    log,
    settings: null,
    allCombos: null,
  });
  assert.notEqual(res.status, 200);
});

test("streamTargetTimeoutMs fails a hung streaming target over fast despite a long targetTimeoutMs", async () => {
  const calls: string[] = [];
  const started = Date.now();
  const res = await handleComboChat({
    body: { stream: true, messages: [{ role: "user", content: "ping" }] },
    combo: {
      name: "split-stream",
      strategy: "priority",
      models: ["openai/hangs", "claude/backup"],
      config: { ...baseConfig, targetTimeoutMs: 60_000, streamTargetTimeoutMs: 40 },
    },
    handleSingleModel: async (_b: Body, modelStr: string, target: Target) => {
      calls.push(modelStr);
      if (modelStr === "openai/hangs") return hangUntilAbort(target);
      return okResponse("from-backup");
    },
    isModelAvailable: async () => true,
    log,
    settings: null,
    allCombos: null,
  });
  assert.deepEqual(calls, ["openai/hangs", "claude/backup"]);
  assert.equal(res.status, 200);
  assert.ok(Date.now() - started < 5_000, "must not wait for the 60 s non-streaming timeout");
});
