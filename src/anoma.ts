// Real AnomaPay SDK integration (@anomaorg/anoma-app-sdk 2.0.1, Apache-2.0).
// Local identity layer only: keyring + Pay Address encode/validate/decode run
// in-browser via the Rust ARM WASM bindings. Shielded settlement needs the
// Heliax proving backend + indexer credentials, which we do not have yet —
// this module never fabricates a transaction.
import { initSdk, createUserKeyring, getPayAddressFromKeyring, isValidPayAddress, decodePayAddress } from "@anomaorg/anoma-app-sdk";
let ready: Promise<void> | null = null;
export function initAnoma(): Promise<void> { ready ??= initSdk(); return ready; }
export async function newAgentIdentity(): Promise<{ payAddress: string }> {
  await initAnoma();
  const keyring = createUserKeyring(); // private keys stay in memory, never persisted/logged
  return { payAddress: getPayAddressFromKeyring(keyring) };
}
export { isValidPayAddress, decodePayAddress };
