import { z } from "zod";

export const LocalVoiceConfigSchema = z.object({
  enabled: z.boolean().default(true),
  port: z.number().int().min(1).max(65535).default(8880),
  host: z.string().default("127.0.0.1"),
  ttsModel: z.string().default("mlx-community/Kokoro-82M-bf16"),
  ttsVoice: z.string().default("af_heart"),
  sttModel: z.string().default("mlx-community/whisper-large-v3-turbo-asr-fp16"),
  autoStart: z.boolean().default(true),
  pythonPath: z.string().optional(),
});

export type LocalVoiceConfig = z.infer<typeof LocalVoiceConfigSchema>;

export function parseLocalVoiceConfig(raw: unknown): LocalVoiceConfig {
  const obj =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  return LocalVoiceConfigSchema.parse(obj);
}
