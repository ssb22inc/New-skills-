import { defineConfig } from "vitest/config";

/** THE LIVE CHECK RUNNER — separate on purpose, like the drill. The files it
 * runs make real, billed calls to the provisioned services with real keys, so
 * they must never run under `npm test`: `vitest.config.ts` matches only
 * `*.test.ts`, and an invariant asserts that `*.live.ts` is outside it. In CI
 * this runs only from `.github/workflows/fullburn-live.yml`. */
export default defineConfig({
  test: {
    include: ["engine/test/live/**/*.live.ts"],
    environment: "node",
    retry: 0,
    // 600 s: the Langfuse read-back may wait 180 s and a sleeping warehouse
    // may take its full 180 s wake window (engine/src/warehouse.ts).
    testTimeout: 600_000,
    fileParallelism: false,
  },
});
