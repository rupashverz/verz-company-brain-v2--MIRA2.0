import { createMoonshotProvider } from "./moonshot";
import { settingOrEnv } from "../../settings";
import type { LlmProvider } from "./types";

export * from "./types";

/**
 * Provider selection.
 *
 * Set BRAIN_LLM_PROVIDER in the environment. Everything else in the codebase
 * imports getLlmProvider() and never names a vendor, so switching is a config
 * change and the Section 5 benchmark can point the same eval suite at each
 * provider in turn.
 *
 *   moonshot  Kimi via api.moonshot.ai — currently the default
 *   anthropic Claude — adapter not written yet, see below
 */
let cached: LlmProvider | null = null;

export function getLlmProvider(): LlmProvider {
  if (cached) return cached;

  // Settings table first, environment second (0061).
  const name = (settingOrEnv("BRAIN_LLM_PROVIDER") || "moonshot").toLowerCase();

  switch (name) {
    case "moonshot":
      cached = createMoonshotProvider();
      return cached;

    case "anthropic":
      // Deliberately not stubbed with a fake. Writing the adapter is
      // straightforward, but doing it before there is anything to benchmark
      // would be building an untested second path. It goes in alongside the
      // eval suite, where it can be compared against Moonshot on the nine v1
      // questions rather than assumed better.
      throw new Error(
        "BRAIN_LLM_PROVIDER=anthropic: adapter not implemented yet. " +
          "It lands with the eval suite so the two can be compared on the same " +
          "questions. Use moonshot until then."
      );

    default:
      throw new Error(
        `Unknown BRAIN_LLM_PROVIDER "${name}". Supported: moonshot, anthropic.`
      );
  }
}

/** Test seam. Resets the cached provider so env changes take effect. */
export function resetLlmProvider(): void {
  cached = null;
}
