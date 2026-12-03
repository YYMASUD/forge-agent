import assert from "node:assert/strict";
import { test } from "node:test";
import { credentialScope, readApiKey } from "../webview/credentialScope";

test("provider and effective endpoint both scope a credential", () => {
  const route = { provider: "openai", baseUrl: "https://example.org/v1/" };
  const key = credentialScope(route).key;
  assert.equal(credentialScope({ ...route, baseUrl: "HTTPS://EXAMPLE.ORG:443/v1" }).key, key);
  for (const baseUrl of [
    "https://other.example/v1",
    "http://example.org/v1",
    "https://example.org:8443/v1",
    "https://example.org/v2",
    "https://example.org/v1?api-version=preview",
  ]) {
    assert.notEqual(credentialScope({ ...route, baseUrl }).key, key);
  }
  assert.notEqual(credentialScope({ ...route, provider: "custom" }).key, key);
});

test("new endpoints never fall back to a legacy key or a different endpoint's key", async () => {
  const preset = { provider: "openai", baseUrl: "" };
  const old = { ...preset, baseUrl: "https://old.example/v1" };
  const next = { ...preset, baseUrl: "https://new.example/v1" };
  const values = new Map([
    ["forge.apiKey.openai", "legacy"],
    [credentialScope(old).key, "old-site-key"],
  ]);
  const secrets = { get: async (name: string) => values.get(name) };
  // A failed rotation leaves no key in the new slot, even if configuration changed.
  assert.equal(await readApiKey(secrets, next), "");
  assert.equal(await readApiKey(secrets, old), "old-site-key");
  assert.equal(await readApiKey(secrets, preset), "legacy");
  const explicitDefault = { ...preset, baseUrl: "https://API.OPENAI.COM:443/v1/" };
  assert.equal(await readApiKey(secrets, explicitDefault), "legacy");
  values.set(credentialScope(preset).key, "rotated-default");
  assert.equal(await readApiKey(secrets, explicitDefault), "rotated-default");
  assert.equal(await readApiKey(secrets, next), "");
});

test("only genuine defaults can use legacy credentials", () => {
  const endpoint = "https://tenant.example/v1";
  for (const provider of ["azure", "custom"]) {
    assert.throws(() => credentialScope({ provider, baseUrl: "" }));
    assert.equal(credentialScope({ provider, baseUrl: endpoint }).legacy, undefined);
  }
  assert.equal(
    credentialScope({ provider: "bedrock", baseUrl: "" }).legacy,
    "forge.apiKey.bedrock",
  );
  assert.equal(credentialScope({ provider: "bedrock", baseUrl: endpoint }).legacy, undefined);
});
