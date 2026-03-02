import { describe, expect, it } from "vitest";

import { LocalVoiceConfigSchema, parseLocalVoiceConfig } from "./config.js";

describe("LocalVoiceConfig", () => {
  it("parses defaults from empty object", () => {
    const config = parseLocalVoiceConfig({});
    expect(config.enabled).toBe(true);
    expect(config.port).toBe(8880);
    expect(config.host).toBe("127.0.0.1");
    expect(config.ttsModel).toBe("mlx-community/Kokoro-82M-bf16");
    expect(config.ttsVoice).toBe("af_heart");
    expect(config.sttModel).toBe("mlx-community/whisper-large-v3-turbo-asr-fp16");
    expect(config.autoStart).toBe(true);
    expect(config.pythonPath).toBeUndefined();
  });

  it("parses valid config", () => {
    const config = parseLocalVoiceConfig({
      enabled: false,
      port: 9000,
      ttsVoice: "af_bella",
      pythonPath: "/usr/bin/python3.13",
    });
    expect(config.enabled).toBe(false);
    expect(config.port).toBe(9000);
    expect(config.ttsVoice).toBe("af_bella");
    expect(config.pythonPath).toBe("/usr/bin/python3.13");
  });

  it("rejects invalid port", () => {
    expect(() => parseLocalVoiceConfig({ port: -1 })).toThrow();
    expect(() => parseLocalVoiceConfig({ port: 70000 })).toThrow();
  });

  it("handles null/undefined input", () => {
    const config = parseLocalVoiceConfig(null);
    expect(config.enabled).toBe(true);
  });
});
