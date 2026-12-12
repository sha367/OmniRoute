import { test } from "node:test";
import assert from "node:assert/strict";

const { PROVIDER_MODELS, getProviderModel } =
  await import("../../open-sse/config/providerModels.ts");

test("the cached global model lookup follows registry changes", () => {
  const id = "cache-probe-model-zz";
  assert.equal(getProviderModel("no-such-node", id), undefined);
  assert.equal(getProviderModel("no-such-node", id), undefined);
  PROVIDER_MODELS["cache-probe"] = [{ id, name: "Probe", contextLength: 1234 }];
  assert.equal(getProviderModel("no-such-node", id)?.contextLength, 1234);
  assert.equal(getProviderModel("no-such-node", id)?.contextLength, 1234);
  delete PROVIDER_MODELS["cache-probe"];
  assert.equal(getProviderModel("no-such-node", id), undefined);
});
