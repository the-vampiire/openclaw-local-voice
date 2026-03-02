# Proposal: Local Voice for OpenClaw

> Fully-local STT and TTS for the OpenClaw iOS app and Mac gateway. No cloud APIs. No Apple Private Compute. Speed and quality prioritized.

---

## Goal

Replace ElevenLabs (cloud TTS) and supplement Apple SFSpeechRecognizer (cloud-capable STT) with fully-local models that run on Apple Silicon — both on the Mac gateway and on-device on iPhone.

## Constraints

- **Fully local**: No external server access, no Apple Private Cloud Compute
- **Apple Silicon**: Gateway is Mac (M-series), device is iPhone
- **Speed**: Conversational latency — target <500ms time-to-first-audio (TTS), <500ms hypothesis latency (STT)
- **Quality**: Competitive with cloud APIs for English

---

## Recommended Stack

### TTS: Kokoro-82M

| | Gateway | iOS |
|---|---|---|
| **Package** | `kokoro-js` (npm, ONNX Runtime) | `mlx-audio-swift` (SPM, Metal GPU) |
| **Model** | Kokoro-82M q8 | Kokoro-82M q8 |
| **Size** | ~160MB | ~160MB |
| **Latency** | Sub-200ms | Sub-300ms (iPhone 13+) |
| **Streaming** | Yes (`TextSplitterStream`) | Yes (chunked generation) |
| **License** | Apache 2.0 | Apache 2.0 |

**Why Kokoro**: Only model with native packages for both Node.js AND Swift. 82M params is tiny but ranked #1 on TTS Arena. 54 voice presets. Apache 2.0. Proven on iPhone hardware.

**Fallbacks**: AVSpeechSynthesizer (iOS, zero-cost system TTS), Edge TTS (gateway, already built-in).

### STT: Whisper family

| | Gateway | iOS |
|---|---|---|
| **Engine** | whisper.cpp via `@kutalia/whisper-node-addon` | WhisperKit (SPM) |
| **Model** | `large-v3-turbo-q5_0` | `large-v3-turbo` (CoreML) |
| **Size** | ~1.5GB | ~1.5GB (auto-downloaded) |
| **Latency** | ~1.2s per chunk | 0.46s hypothesis |
| **Streaming** | Pseudo (VAD + sliding window) | True (modified encoder) |
| **WER** | 7.4% (mixed) | 2.2% |
| **License** | MIT | MIT |

**Why split engines**: whisper.cpp has the best Node.js native addon story (in-process, no subprocess). WhisperKit has the best iOS story (ANE-native, true streaming, Swift SPM). Both use Whisper model family so accuracy is comparable.

**Fallback**: Keep Apple `SFSpeechRecognizer` as fallback for wake word (works offline for basic commands, no model download needed).

---

## Architecture

```
                        ┌──────────────────────────────────┐
                        │     MAC GATEWAY (Apple Silicon)   │
                        │                                  │
                        │  Node.js Gateway Process         │
                        │  ┌────────────────────────────┐  │
                        │  │ whisper-node-addon (N-API)  │  │
  Audio from            │  │  whisper.cpp + CoreML       │  │
  iOS node  ──────────> │  │  large-v3-turbo-q5_0       │  │
  (WebSocket)           │  │  + Silero VAD              │  │
                        │  └────────────┬───────────────┘  │
                        │               │ transcription     │
                        │               v                  │
                        │  ┌────────────────────────────┐  │
                        │  │     LLM / Agent Pipeline    │  │
                        │  └────────────┬───────────────┘  │
                        │               │ response text     │
                        │               v                  │
                        │  ┌────────────────────────────┐  │
                        │  │ kokoro-js (ONNX Runtime)    │  │
  Audio to              │  │  Kokoro-82M q8              │  │
  iOS node  <────────── │  │  TextSplitterStream         │  │
  (WebSocket)           │  │  PCM/Opus output            │  │
                        │  └────────────────────────────┘  │
                        └──────────────────────────────────┘

                        ┌──────────────────────────────────┐
                        │     iOS DEVICE (iPhone)           │
                        │                                  │
                        │  ┌────────────────────────────┐  │
  Microphone ─────────> │  │ WhisperKit (ANE)            │  │
                        │  │  large-v3-turbo (CoreML)    │  │
                        │  │  True streaming             │  │
                        │  └────────────┬───────────────┘  │
                        │               │ transcription     │
                        │               v                  │
                        │  [Send to gateway OR local LLM]  │
                        │               │ response text     │
                        │               v                  │
                        │  ┌────────────────────────────┐  │
                        │  │ mlx-audio-swift (Metal GPU) │  │
                        │  │  Kokoro-82M q8              │  │
  Speaker / ──────────< │  │  Streaming playback         │  │
  AirPods               │  └────────────────────────────┘  │
                        └──────────────────────────────────┘
```

### Two operating modes

**Mode A: Gateway-centric** (default, best quality)
- iOS captures audio, runs on-device STT (WhisperKit), sends transcription text to gateway
- Gateway runs LLM, generates response, runs TTS (Kokoro), streams audio back
- Lowest bandwidth (text over WebSocket, not raw audio)

**Mode B: Fully on-device** (offline capable)
- iOS captures audio, runs WhisperKit STT locally
- Response generated locally (or from cache)
- Kokoro TTS runs on-device via mlx-audio-swift
- Works with no network at all

---

## Implementation Plan

### Phase 1: Gateway TTS (Kokoro replaces ElevenLabs) — ~2 days

**Goal**: Local TTS on the gateway, zero cloud dependency for speech output.

1. **Quick win: `OPENAI_TTS_BASE_URL` approach**
   - Stand up a local Kokoro HTTP server (e.g. `avr-tts-kokoro` Express.js wrapper or custom)
   - Set `OPENAI_TTS_BASE_URL=http://localhost:8880/v1`
   - Gateway uses existing OpenAI TTS code path with relaxed validation
   - Zero gateway code changes needed

2. **Better: Native `kokoro-js` provider**
   - Add `"local"` (or `"kokoro"`) to `TtsProvider` in `src/config/types.tts.ts`
   - Implement `kokoroTTS()` in `src/tts/tts-core.ts`:
     ```typescript
     import { KokoroTTS } from "kokoro-js";
     const tts = await KokoroTTS.from_pretrained("onnx-community/Kokoro-82M-v1.0-ONNX", { dtype: "q8" });
     const audio = await tts.generate(text, { voice: "af_heart" });
     // Write to file or stream
     ```
   - Add to provider resolution chain in `src/tts/tts.ts`
   - Add config schema for voice selection

3. **Talk mode integration**
   - Update `src/gateway/server-methods/talk.ts` to support `provider: "kokoro"`
   - Return Kokoro voice list in `talk.config` response

**Deliverable**: `openclaw config set messages.tts.provider kokoro` switches all TTS to local Kokoro.

### Phase 2: iOS TTS (Kokoro on-device) — ~3 days

**Goal**: On-device TTS playback without gateway roundtrip.

1. **Add `mlx-audio-swift` SPM dependency** to `apps/shared/OpenClawKit/Package.swift`

2. **Create `LocalTTSProvider`** conforming to `StreamingAudioPlaying`:
   ```swift
   class LocalTTSProvider: StreamingAudioPlaying {
       private let model: KokoroTTS  // from mlx-audio-swift

       func play(stream: AsyncThrowingStream<Data, Error>) async -> StreamingPlaybackResult {
           // Generate PCM audio, feed to AVAudioEngine
       }

       func stop() -> Double? {
           // Return interrupted timestamp
       }
   }
   ```

3. **Wire into TalkModeManager**:
   - Add provider selection in `playAssistant()` (after line 1000)
   - When `provider == "local"` or `provider == "kokoro"`, use `LocalTTSProvider`
   - Keep ElevenLabs and system TTS as fallbacks

4. **Model management**:
   - Download Kokoro-82M on first use (~160MB)
   - Store in app's Documents directory
   - Show download progress in settings

**Deliverable**: Talk mode plays responses using on-device Kokoro. No ElevenLabs API key needed.

### Phase 3: iOS STT (WhisperKit replaces SFSpeechRecognizer) — ~5 days

**Goal**: On-device STT with better accuracy and no Apple cloud dependency.

1. **Add WhisperKit SPM dependency** to the iOS project

2. **Create `WhisperKitSTTEngine`** adapter:
   ```swift
   class WhisperKitSTTEngine {
       private var whisperKit: WhisperKit?

       func startStreaming(audioBuffer: AVAudioPCMBuffer) async -> AsyncStream<TranscriptionResult>
       func stopStreaming() -> String  // final transcript
   }
   ```

3. **Integrate with VoiceWakeManager**:
   - Replace `SFSpeechAudioBufferRecognitionRequest` with WhisperKit streaming
   - WhisperKit provides word-level timestamps — compatible with `WakeWordGate`
   - Same `AudioBufferQueue` + tap pipeline, different recognizer backend

4. **Integrate with TalkModeManager**:
   - Replace `SFSpeechRecognizer` recognition task with WhisperKit streaming
   - Maintain silence detection logic (already audio-level based, not recognizer-dependent)
   - PTT state machine unchanged

5. **Model management**:
   - Auto-download `large-v3-turbo` CoreML model (~1.5GB) on first use
   - Offer `small.en` (~466MB) as a lighter alternative
   - Store in app's Documents directory

6. **Fallback**: Keep `SFSpeechRecognizer` as fallback if WhisperKit model isn't downloaded yet.

**Deliverable**: Voice wake and talk mode use WhisperKit. Better accuracy (2.2% vs SFSpeech), fully offline.

### Phase 4: Gateway STT (whisper.cpp) — ~3 days

**Goal**: Gateway can transcribe audio sent from nodes (enables audio-forwarding from channels without on-device STT).

1. **Add `@kutalia/whisper-node-addon`** to gateway dependencies

2. **Create gateway STT service** (`src/stt/stt-local.ts`):
   - Initialize whisper.cpp with CoreML backend
   - Load `large-v3-turbo-q5_0` model
   - Expose `transcribe(audioBuffer: Buffer): Promise<string>`

3. **Add gateway method** `stt.transcribe` in `src/gateway/server-methods/stt.ts`

4. **Wire into talk flow**: When iOS node sends raw audio (instead of transcription), gateway transcribes locally.

**Deliverable**: Gateway can handle STT for any connected node, not just iOS devices with on-device models.

### Phase 5: Streaming & Polish — ~3 days

1. **Audio streaming over WebSocket**: Replace file-based TTS delivery with real-time audio chunks
2. **Voice selection UI**: Add Kokoro voice picker in iOS settings
3. **Model management UI**: Download/delete models, show sizes, switch between models
4. **Latency optimization**: Prefetch TTS for incremental LLM responses
5. **Barge-in with local STT**: WhisperKit can run during Kokoro playback (separate audio paths)

---

## Risks & Mitigations

| Risk | Impact | Mitigation |
|------|--------|-----------|
| Kokoro quality not matching ElevenLabs | User-noticeable regression | Keep ElevenLabs as optional provider; evaluate Chatterbox Turbo as upgrade path |
| WhisperKit model download is 1.5GB | Poor first-run experience | Offer `small.en` (466MB) as default; download `large-v3-turbo` in background |
| Memory pressure on older iPhones | Crashes or degraded performance | Use quantized models (q4/q8); fall back to system APIs on low-memory devices |
| `kokoro-js` ONNX perf gap vs MLX | Higher latency on gateway | Phase 2: add MLX-Audio Python sidecar for production speed |
| whisper.cpp CoreML first-run compilation | Minutes-long delay on first use | Pre-compile models at install time; show progress indicator |
| Voice cloning demand | Kokoro has no cloning | Upgrade path: Chatterbox Turbo (Phase 2+) or Qwen3-TTS via MLX |

---

## Future Upgrades

Once the base local voice stack is working:

1. **Qwen3-TTS via MLX-Audio**: Voice cloning from 3s sample, 97ms streaming latency, voice design via natural language descriptions. Upgrade Kokoro when voice cloning is needed.

2. **Chatterbox Turbo**: If highest quality + emotion control is needed. MIT license, ONNX export, beats ElevenLabs in blind tests.

3. **Moonshine v2**: If English-only STT with 107ms latency is attractive. True streaming, works on both platforms, 6.65% WER at only 245M params.

4. **Apple SpeechAnalyzer**: When iOS 26+ is the minimum target. Zero dependencies, powers Apple's own transcription features.

5. **Real-time audio streaming protocol**: Replace file-based TTS with WebSocket audio frames for sub-second end-to-end voice conversations.

---

## Timeline Estimate

| Phase | Scope | Effort |
|-------|-------|--------|
| Phase 1 | Gateway TTS (Kokoro) | ~2 days |
| Phase 2 | iOS TTS (Kokoro on-device) | ~3 days |
| Phase 3 | iOS STT (WhisperKit) | ~5 days |
| Phase 4 | Gateway STT (whisper.cpp) | ~3 days |
| Phase 5 | Streaming & polish | ~3 days |
| **Total** | | **~16 days** |

Phases 1 and 2 can run in parallel. Phase 1 alone gives immediate value (local TTS on gateway).
