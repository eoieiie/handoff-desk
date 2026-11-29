import { test } from "node:test";
import assert from "node:assert/strict";
import { validateNetwork, AgentNetwork } from "../runtime/kernel.js";

test("runtime kernel loads in Node and validates a tiny network", () => {
  const net = new AgentNetwork({ tools: [{ name: "front", function: { description: "d" }, instructions: "i", tools: [] }] }, "tiny");
  const result = validateNetwork(net);
  assert.deepEqual(result.errors, []);
});
