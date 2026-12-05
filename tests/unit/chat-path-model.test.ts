import test from "node:test";
import assert from "node:assert/strict";

const { chatPathForModel } = await import("../../open-sse/executors/base.ts");
const { DefaultExecutor } = await import("../../open-sse/executors/default.ts");
const { resolveChatUrl } = await import("../../src/lib/providers/validation/urlHelpers.ts");

const KIE = {
  providerSpecificData: { baseUrl: "https://api.kie.ai", chatPath: "/{model}/v1/chat/completions" },
};

test("chatPathForModel fills {model} and keeps other paths", () => {
  assert.equal(
    chatPathForModel("/{model}/v1/chat/completions", "gemini-4-neon-openai"),
    "/gemini-4-neon-openai/v1/chat/completions"
  );
  assert.equal(chatPathForModel("/v1/chat", "x"), "/v1/chat");
  assert.equal(chatPathForModel("/{model}/v1", "a/b"), "/a%2Fb/v1");
  assert.equal(chatPathForModel("/{model}/v1", "../x"), null);
  assert.equal(chatPathForModel("/{model}/v1", ""), null);
  assert.equal(chatPathForModel("no-slash", "x"), null);
});

test("an openai-compatible node with {model} in its path calls the model's own path", () => {
  const exec = new DefaultExecutor("openai-compatible-chat-test");
  assert.equal(
    exec.buildUrl("gemini-4-neon-openai", true, 0, KIE as any),
    "https://api.kie.ai/gemini-4-neon-openai/v1/chat/completions"
  );
  assert.equal(
    exec.buildUrl("gpt-5-2", false, 0, KIE as any),
    "https://api.kie.ai/gpt-5-2/v1/chat/completions"
  );
});

test("key validation probes the path of the model it tests", () => {
  assert.equal(
    resolveChatUrl("openai-compatible-chat-test", "https://api.kie.ai", KIE.providerSpecificData, "gemini-4-neon-openai"),
    "https://api.kie.ai/gemini-4-neon-openai/v1/chat/completions"
  );
});
