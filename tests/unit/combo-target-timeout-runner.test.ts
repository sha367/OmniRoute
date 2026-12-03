import { test } from "node:test";
import assert from "node:assert/strict";
import { buildTargetTimeoutRunner } from "../../open-sse/services/combo/targetTimeoutRunner.ts";
import type { ComboLogger, SingleModelTarget } from "../../open-sse/services/combo/types.ts";

const noopLog: ComboLogger = { warn() {}, info() {}, error() {}, debug() {} };

test("timeout<=0: passthrough direto (sem timer)", async () => {
  let called = false;
  const runner = buildTargetTimeoutRunner({
    handleSingleModel: async () => {
      called = true;
      return new Response("ok");
    },
    comboTargetTimeoutMs: 0,
    log: noopLog,
  });
  const res = await runner({}, "m");
  assert.equal(called, true);
  assert.equal(await res.text(), "ok");
});

test("timeout<=0: erro do upstream vira errorResponse 502", async () => {
  const runner = buildTargetTimeoutRunner({
    handleSingleModel: async () => {
      throw new Error("boom");
    },
    comboTargetTimeoutMs: 0,
    log: noopLog,
  });
  const res = await runner({}, "m");
  assert.equal(res.status, 502);
});

test("excede o limite: aborta e retorna 504 combo_target_timeout", async () => {
  let aborted = false;
  const runner = buildTargetTimeoutRunner({
    handleSingleModel: (_b, _m, target) =>
      new Promise<Response>((resolve) => {
        // resolve só se abortado (simula um upstream que respeita o signal)
        const sig = target?.modelAbortSignal ?? undefined;
        sig?.addEventListener("abort", () => {
          aborted = true;
          resolve(new Response(null, { status: 599 }));
        });
      }),
    comboTargetTimeoutMs: 20,
    log: noopLog,
  });
  const res = await runner({}, "slow-model");
  assert.equal(res.status, 504);
  assert.equal(aborted, true, "per-target timeout must abort the in-flight target");
  const body = await res.json();
  assert.match(JSON.stringify(body), /timed out/i);
  assert.equal(body?.error?.code, "combo_target_timeout");
  assert.equal(body?.error?.type, "combo_target_timeout");
});

test("sucesso rápido vence a corrida do timeout", async () => {
  const runner = buildTargetTimeoutRunner({
    handleSingleModel: async () => new Response("fast", { status: 200 }),
    comboTargetTimeoutMs: 1000,
    log: noopLog,
  });
  const res = await runner({}, "m");
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "fast");
});

test("hedge do parent já abortado propaga o abort ao filho", async () => {
  const parent = new AbortController();
  parent.abort(new Error("hedge-cancelled"));
  let sawAbort = false;
  const runner = buildTargetTimeoutRunner({
    handleSingleModel: (_b, _m, target) =>
      new Promise<Response>((resolve) => {
        const sig = target?.modelAbortSignal ?? undefined;
        if (sig?.aborted) sawAbort = true;
        resolve(new Response("ok"));
      }),
    comboTargetTimeoutMs: 1000,
    log: noopLog,
  });
  const parentTarget: SingleModelTarget = { modelAbortSignal: parent.signal };
  await runner({}, "m", parentTarget);
  assert.equal(sawAbort, true);
});

// --- split timeouts (streamTargetTimeoutMs / exemptFinalTarget) ---

function hangingUntilAbort(onAbort?: () => void) {
  return (_b: Record<string, unknown>, _m: string, target?: SingleModelTarget) =>
    new Promise<Response>((resolve) => {
      target?.modelAbortSignal?.addEventListener("abort", () => {
        onAbort?.();
        resolve(new Response(null, { status: 599 }));
      });
    });
}

test("streaming request uses streamTargetTimeoutMs instead of comboTargetTimeoutMs", async () => {
  const runner = buildTargetTimeoutRunner({
    handleSingleModel: hangingUntilAbort(),
    comboTargetTimeoutMs: 60_000,
    streamTargetTimeoutMs: 20,
    isStreaming: true,
    log: noopLog,
  });
  const started = Date.now();
  const res = await runner({}, "slow-stream");
  assert.equal(res.status, 504);
  assert.ok(Date.now() - started < 5_000, "stream timeout must win over the long combo timeout");
});

test("non-streaming request ignores streamTargetTimeoutMs", async () => {
  const runner = buildTargetTimeoutRunner({
    handleSingleModel: async () => {
      await new Promise((r) => setTimeout(r, 60));
      return new Response("done");
    },
    comboTargetTimeoutMs: 5_000,
    streamTargetTimeoutMs: 20,
    isStreaming: false,
    log: noopLog,
  });
  const res = await runner({}, "slow-but-fine");
  assert.equal(await res.text(), "done");
});

test("exemptFinalTarget: the final target runs without the per-target timer", async () => {
  const runner = buildTargetTimeoutRunner({
    handleSingleModel: async () => {
      await new Promise((r) => setTimeout(r, 80));
      return new Response("long answer");
    },
    comboTargetTimeoutMs: 20,
    streamTargetTimeoutMs: 20,
    isStreaming: true,
    exemptFinalTarget: true,
    log: noopLog,
  });
  const res = await runner({}, "last", {
    isFinalTarget: true,
    modelAbortSignal: new AbortController().signal,
  } as SingleModelTarget);
  assert.equal(await res.text(), "long answer");
});

test("exemptFinalTarget: non-final targets keep their timer", async () => {
  const runner = buildTargetTimeoutRunner({
    handleSingleModel: hangingUntilAbort(),
    comboTargetTimeoutMs: 20,
    exemptFinalTarget: true,
    log: noopLog,
  });
  const res = await runner({}, "middle", {
    isFinalTarget: false,
    modelAbortSignal: new AbortController().signal,
  } as SingleModelTarget);
  assert.equal(res.status, 504);
});

test("isFinalTarget without exemptFinalTarget keeps the timer (upstream behaviour)", async () => {
  const runner = buildTargetTimeoutRunner({
    handleSingleModel: hangingUntilAbort(),
    comboTargetTimeoutMs: 20,
    log: noopLog,
  });
  const res = await runner({}, "last", {
    isFinalTarget: true,
    modelAbortSignal: new AbortController().signal,
  } as SingleModelTarget);
  assert.equal(res.status, 504);
});
