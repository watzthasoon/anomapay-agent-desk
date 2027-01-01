import { describe, it, expect, beforeAll } from "vitest";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
// Node-only shim: arm-bindings loads its .wasm via fetch(file://), which Node lacks.
beforeAll(() => {
  const orig = globalThis.fetch;
  globalThis.fetch = (async (u: any, o: any) => {
    const s = String(u?.url ?? u);
    if (s.startsWith("file:")) return new Response(await readFile(fileURLToPath(s)), { headers: { "content-type": "application/wasm" } });
    return orig(u, o);
  }) as typeof fetch;
});
describe("real AnomaPay SDK identity layer", () => {
  it("creates keyring, encodes + validates + decodes Pay Address", async () => {
    const { initAnoma, newAgentIdentity, isValidPayAddress, decodePayAddress } = await import("./anoma");
    await initAnoma();
    const { payAddress } = await newAgentIdentity();
    expect(payAddress.length).toBeGreaterThan(100);
    expect(isValidPayAddress(payAddress)).toBe(true);
    expect(decodePayAddress(payAddress)).toBeTruthy();
    expect(isValidPayAddress("not-an-address")).toBe(false);
  });
});
