/** Kokoro-82M voice presets with metadata. */
export type KokoroVoice = {
  id: string;
  name: string;
  gender: "female" | "male";
  accent: string;
  grade: string;
};

export const KOKORO_VOICES: KokoroVoice[] = [
  { id: "af_heart", name: "Heart", gender: "female", accent: "american", grade: "A" },
  { id: "af_bella", name: "Bella", gender: "female", accent: "american", grade: "A-" },
  { id: "af_nicole", name: "Nicole", gender: "female", accent: "american", grade: "B" },
  { id: "af_sarah", name: "Sarah", gender: "female", accent: "american", grade: "B-" },
  { id: "af_sky", name: "Sky", gender: "female", accent: "american", grade: "B-" },
  { id: "am_adam", name: "Adam", gender: "male", accent: "american", grade: "B" },
  { id: "am_michael", name: "Michael", gender: "male", accent: "american", grade: "B-" },
  { id: "bf_emma", name: "Emma", gender: "female", accent: "british", grade: "B" },
  { id: "bf_isabella", name: "Isabella", gender: "female", accent: "british", grade: "B-" },
  { id: "bm_george", name: "George", gender: "male", accent: "british", grade: "B-" },
  { id: "bm_lewis", name: "Lewis", gender: "male", accent: "british", grade: "C" },
];

/** Map OpenAI voice names to the closest Kokoro equivalent. */
const OPENAI_TO_KOKORO: Record<string, string> = {
  alloy: "af_heart",
  echo: "am_adam",
  fable: "bf_emma",
  onyx: "am_michael",
  nova: "af_bella",
  shimmer: "af_nicole",
};

/** Resolve a voice name — pass through Kokoro IDs, map OpenAI names. */
export function resolveVoice(voice: string): string {
  return OPENAI_TO_KOKORO[voice.toLowerCase()] ?? voice;
}
