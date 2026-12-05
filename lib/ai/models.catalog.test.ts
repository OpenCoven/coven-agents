import assert from "node:assert/strict";
import test from "node:test";
import {
  allowedModelIds,
  chatModels,
  DEFAULT_CHAT_MODEL,
  modelsByProvider,
  titleModel,
} from "./models";

test("Astra is available as the GPT-6.2 Astra model", () => {
  const astra = chatModels.find((model) => model.id === "openai/gpt-6.2-astra");

  assert.ok(astra);
  assert.deepEqual(astra, {
    description: "OpenAI's flagship agentic model",
    id: "openai/gpt-6.2-astra",
    name: "Astra 6.2",
    provider: "openai",
    reasoningEffort: "high",
  });
  assert.ok(allowedModelIds.has(astra.id));
  assert.ok(modelsByProvider.openai?.includes(astra));
});

test("new chats and generated titles default to Astra 6.2", () => {
  assert.equal(DEFAULT_CHAT_MODEL, "openai/gpt-6.2-astra");
  assert.equal(titleModel.id, DEFAULT_CHAT_MODEL);
});
