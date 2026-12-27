import { lexWithOracle } from "../scripts/lib/extension-oracle.mjs";

/** True when the pinned Craftland extension bundle is available locally. */
export function hasOracle() {
  try {
    lexWithOracle("graph Demo {}\n");
    return true;
  } catch {
    return false;
  }
}

export function skipIfNoOracle(t) {
  if (!hasOracle()) {
    t.skip("Craftland extension bundle not available (headless environment)");
    return true;
  }
  return false;
}
