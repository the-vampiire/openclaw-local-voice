import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import type { GatewayRequestHandlerOptions, OpenClawPluginApi } from "openclaw/plugin-sdk";

import { LocalVoiceConfigSchema, parseLocalVoiceConfig, type LocalVoiceConfig } from "./src/config.js";
import { ServerManager } from "./src/server-manager.js";
import { KOKORO_VOICES, resolveVoice } from "./src/voices.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

const localVoiceConfigSchema = {
  parse(value: unknown): LocalVoiceConfig {
    return parseLocalVoiceConfig(value);
  },
  uiHints: {
    port: { label: "Server Port", placeholder: "8880" },
    ttsModel: { label: "TTS Model", help: "HuggingFace model ID for Kokoro TTS" },
    ttsVoice: { label: "TTS Voice", help: "Kokoro voice preset (e.g. af_heart)" },
    sttModel: { label: "STT Model", help: "HuggingFace model ID for Whisper STT" },
    autoStart: { label: "Auto-Start Server" },
    pythonPath: { label: "Python Path", advanced: true },
  },
};

const localVoicePlugin = {
  id: "local-voice",
  name: "Local Voice",
  description: "Local TTS and STT via mlx-audio on Apple Silicon",
  configSchema: localVoiceConfigSchema,

  register(api: OpenClawPluginApi) {
    const config = parseLocalVoiceConfig(api.pluginConfig);
    let manager: ServerManager | null = null;

    const ensureManager = (): ServerManager => {
      if (!manager) {
        manager = new ServerManager(config, api.logger, __dirname);
      }
      return manager;
    };

    const ensureHealthy = async (): Promise<ServerManager> => {
      const mgr = ensureManager();
      if (!mgr.isRunning) {
        throw new Error("Local voice server is not running");
      }
      return mgr;
    };

    // Gateway method: health check
    api.registerGatewayMethod(
      "localvoice.health",
      async ({ respond }: GatewayRequestHandlerOptions) => {
        try {
          const mgr = ensureManager();
          const health = await mgr.health();
          respond(true, health);
        } catch (err) {
          respond(false, {
            error: err instanceof Error ? err.message : String(err),
          });
        }
      },
    );

    // Gateway method: list available voices
    api.registerGatewayMethod(
      "localvoice.voices",
      async ({ respond }: GatewayRequestHandlerOptions) => {
        respond(true, {
          voices: KOKORO_VOICES,
          defaultVoice: config.ttsVoice,
        });
      },
    );

    // Gateway method: current configuration
    api.registerGatewayMethod(
      "localvoice.config",
      async ({ respond }: GatewayRequestHandlerOptions) => {
        respond(true, {
          enabled: config.enabled,
          port: config.port,
          host: config.host,
          ttsModel: config.ttsModel,
          ttsVoice: config.ttsVoice,
          sttModel: config.sttModel,
          autoStart: config.autoStart,
          serverRunning: manager?.isRunning ?? false,
          serverHealthy: manager?.isHealthy ?? false,
          baseUrl: manager?.apiUrl ?? `http://${config.host}:${config.port}/v1`,
        });
      },
    );

    // Gateway method: transcribe audio (STT)
    api.registerGatewayMethod(
      "localvoice.transcribe",
      async ({ params, respond }: GatewayRequestHandlerOptions) => {
        try {
          const mgr = await ensureHealthy();
          const audioPath = typeof params?.audioPath === "string" ? params.audioPath : "";
          const audioBase64 = typeof params?.audioBase64 === "string" ? params.audioBase64 : "";

          if (!audioPath && !audioBase64) {
            respond(false, { error: "audioPath or audioBase64 required" });
            return;
          }

          let audioBuffer: Buffer;
          if (audioBase64) {
            audioBuffer = Buffer.from(audioBase64, "base64");
          } else {
            const { readFile } = await import("node:fs/promises");
            audioBuffer = await readFile(audioPath);
          }

          const formData = new FormData();
          formData.append(
            "file",
            new Blob([new Uint8Array(audioBuffer)], { type: "audio/wav" }),
            "audio.wav",
          );
          formData.append("model", config.sttModel);

          const res = await fetch(`${mgr.apiUrl}/audio/transcriptions`, {
            method: "POST",
            body: formData,
          });

          if (!res.ok) {
            const text = await res.text();
            respond(false, { error: `STT failed: ${res.status} ${text}` });
            return;
          }

          const result = (await res.json()) as { text: string; segments?: unknown[] };
          respond(true, result);
        } catch (err) {
          respond(false, {
            error: err instanceof Error ? err.message : String(err),
          });
        }
      },
    );

    // Service lifecycle: start/stop the mlx-audio server
    api.registerService({
      id: "local-voice",
      start: async () => {
        if (!config.enabled) {
          api.logger.info("[local-voice] Plugin disabled, skipping server start");
          return;
        }
        if (!config.autoStart) {
          api.logger.info("[local-voice] autoStart=false, skipping server start");
          return;
        }

        try {
          const mgr = ensureManager();
          await mgr.start();

          // Set OPENAI_TTS_BASE_URL so gateway TTS routes through local server
          process.env.OPENAI_TTS_BASE_URL = mgr.apiUrl;
          api.logger.info(
            `[local-voice] Set OPENAI_TTS_BASE_URL=${mgr.apiUrl}`,
          );
        } catch (err) {
          api.logger.error(
            `[local-voice] Failed to start server: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }
      },
      stop: async () => {
        if (manager) {
          await manager.stop();
          manager = null;
        }
        // Clean up env var
        if (process.env.OPENAI_TTS_BASE_URL?.includes(`${config.host}:${config.port}`)) {
          delete process.env.OPENAI_TTS_BASE_URL;
        }
      },
    });
  },
};

export default localVoicePlugin;
