import { describe, expect, it } from "vitest";

import { KOKORO_VOICES, resolveVoice } from "./voices.js";

describe("voices", () => {
  it("has af_heart as default voice", () => {
    const heart = KOKORO_VOICES.find((v) => v.id === "af_heart");
    expect(heart).toBeDefined();
    expect(heart!.grade).toBe("A");
  });

  it("maps OpenAI voice names to Kokoro IDs", () => {
    expect(resolveVoice("alloy")).toBe("af_heart");
    expect(resolveVoice("echo")).toBe("am_adam");
    expect(resolveVoice("nova")).toBe("af_bella");
    expect(resolveVoice("shimmer")).toBe("af_nicole");
  });

  it("passes through Kokoro voice IDs unchanged", () => {
    expect(resolveVoice("af_heart")).toBe("af_heart");
    expect(resolveVoice("bf_emma")).toBe("bf_emma");
  });

  it("passes through unknown voices unchanged", () => {
    expect(resolveVoice("custom_voice")).toBe("custom_voice");
  });
});
