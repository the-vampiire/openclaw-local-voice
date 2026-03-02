# Local Voice Research: STT & TTS for OpenClaw

> Research compiled 2026-03-02. Covers current architecture, local model options, and integration paths for fully-local voice on Apple Silicon gateway + iOS device.

---

## Table of Contents

1. [Current Architecture](#1-current-architecture)
2. [Local STT Options](#2-local-stt-options)
3. [Local TTS Options](#3-local-tts-options)
4. [Integration Points](#4-integration-points)
5. [Recommendations Summary](#5-recommendations-summary)

---

## 1. Current Architecture

### How Voice Works Today

OpenClaw's voice system has two layers:
- **iOS app** handles audio capture (microphone), STT (Apple Speech framework), and TTS playback (ElevenLabs streaming or AVSpeechSynthesizer fallback)
- **Gateway** (Node.js on Mac) orchestrates TTS provider selection, manages talk mode state, and serves TTS audio as files (not streamed over WebSocket)

### STT Pipeline (iOS App)

**Voice Wake** (`apps/ios/Sources/Voice/VoiceWakeManager.swift`):
1. `AVAudioEngine.inputNode` installs tap (1024-frame buffers)
2. Custom `AudioBufferQueue` (thread-safe, deep copy) drains every 40ms
3. Buffers fed to `SFSpeechAudioBufferRecognitionRequest` (partial results enabled)
4. `SFTranscription.segments` provide timestamped words
5. `WakeWordGate.match()` (`Swabble/Sources/SwabbleKit/WakeWordGate.swift:65-101`) checks:
   - Trigger word presence (default: "openclaw", "claude")
   - Minimum 0.45s pause after trigger (gap validation)
   - Extracts command text after trigger
6. Command forwarded to gateway via `onCommand` callback

**Talk Mode STT** (`apps/ios/Sources/Voice/TalkModeManager.swift`):
- Two capture modes: `continuous` (auto-send on silence) and `pushToTalk` (manual)
- Same `AVAudioEngine` + `SFSpeechRecognizer` pipeline
- Silence detection: adaptive threshold (`noiseFloor + 0.10`, clamped 0.12-0.35), checked every 200ms
- PTT commands: `talk.ptt.start`, `talk.ptt.stop`, `talk.ptt.cancel`, `talk.ptt.once`
- Transcriptions sent to gateway via `chat.send` RPC

**Audio Session**:
- Voice Wake: `.playAndRecord`, mode `.measurement`, options: `.duckOthers`, `.mixWithOthers`, `.allowBluetoothHFP`, `.defaultToSpeaker`
- Talk Mode: `.playAndRecord`, mode `.spokenAudio`, 48kHz sample rate, 20ms buffer
- Only one holds the mic at a time (`setSuppressedByTalk()`)

### TTS Pipeline

**iOS App** (`TalkModeManager.swift:970-1110`):
1. Parse `TalkDirective` JSON from first line of assistant response (voice/model/speed/language)
2. If ElevenLabs API key + voiceId available:
   - Streaming synthesis via `ElevenLabsTTSClient.streamSynthesize()`
   - PCM playback at 44.1kHz (preferred) or MP3 fallback
   - Supports interrupt-on-speech (barge-in, headphones/BT only)
3. Fallback: `AVSpeechSynthesizer` (system TTS)

**Incremental TTS** (`TalkModeManager.swift:1425-1604`):
- Subscribe to `agent` server events
- `IncrementalSpeechBuffer` segments text on sentence boundaries
- Prefetch next segment while current plays
- Enables speaking before full LLM response arrives

**Gateway TTS** (`src/tts/tts-core.ts`, `src/tts/tts.ts`):
- Three providers: `elevenlabs`, `openai`, `edge` (Microsoft Edge, no API key)
- Provider selection: user prefs > config > auto-detect by API key availability
- Fallback chain: primary > secondary > edge
- Audio output: files in `~/.openclaw/tmp/tts-*/` (cleaned after 5min)
- Format: Opus for voice-bubble channels (Telegram), MP3 for others, PCM for telephony
- **Key escape hatch**: `OPENAI_TTS_BASE_URL` env var relaxes model/voice validation — any OpenAI-compatible TTS server works

**Talk Config** (`src/config/types.gateway.ts:49-81`):
```json
{
  "talk": {
    "provider": "elevenlabs",
    "interruptOnSpeech": true,
    "providers": {
      "elevenlabs": {
        "voiceId": "pMsXgVXv3BLzUgSXRplE",
        "modelId": "eleven_multilingual_v2",
        "outputFormat": "pcm_44100",
        "apiKey": "..."
      }
    }
  }
}
```

### Key Protocols & Interfaces

**`StreamingAudioPlaying`** (`apps/shared/OpenClawKit/Sources/OpenClawKit/AudioStreamingProtocols.swift`):
```swift
protocol StreamingAudioPlaying {
    func play(stream: AsyncThrowingStream<Data, Error>) async -> StreamingPlaybackResult
    func stop() -> Double?  // Returns interrupted timestamp
}
```
Any local TTS just needs to conform to this protocol.

**Gateway TTS provider**: Add to `TtsProvider` type (`src/config/types.tts.ts:1`), implement function in `tts-core.ts`, add to resolution chain in `tts.ts:429-445`.

---

## 2. Local STT Options

### Comparison Table

| Option | WER (English) | Latency | Model Size | True Streaming | Node.js Integration | iOS Integration | HW Accel |
|--------|--------------|---------|------------|---------------|--------------------|-----------------|-----------|
| **whisper.cpp** | 2.7-7.4% | ~1.2s (large-v3-turbo-q5, CoreML) | 75MB-2.9GB | Pseudo (VAD+sliding window) | Native addon (`@kutalia/whisper-node-addon`) | C library | Metal + CoreML + ANE |
| **WhisperKit** | 2.2% | 0.46s hypothesis | CoreML-optimized | Yes (modified encoder) | No direct (needs bridge) | Swift SPM (first-class) | ANE-native |
| **Moonshine v2** | 6.65% (medium) | 107ms | 26-245MB | Yes (cached computation) | `@usefulsensors/moonshine-js` (WASM, beta) | Swift SPM (`moonshine-swift`) | CPU-only |
| **Apple SpeechAnalyzer** | ~Whisper mid-tier | 2.2x faster than large-v3-turbo | System (on-demand packs) | Yes | Not available | Native framework (iOS 26+) | Full ANE/CoreML |
| **sherpa-onnx** | 4-8% (Zipformer) | Real-time on ARM64 | 60-200MB | Yes (transducer) | Official npm (native addon) | Swift via C bridge | CPU-only (ONNX) |
| **MLX Whisper** | Same as Whisper | ~1.0s (large-v3-turbo) | Same as Whisper | Batch-oriented | Python subprocess only | N/A (macOS only) | MLX (GPU) |
| **faster-whisper** | Same as Whisper | Poor on Apple Silicon | Same as Whisper | Chunked | Python subprocess | N/A | No Metal/ANE |
| **Parakeet TDT** | ~8% | 0.19s (CoreML, fastest bench) | ~600MB | Via FluidAudio | Needs bridge | Swift SPM (FluidAudio) | Full ANE/CoreML |

### Detailed Notes

#### whisper.cpp (Gateway recommendation)
- Most mature ecosystem (38k GitHub stars)
- `@kutalia/whisper-node-addon`: prebuilt N-API addon, supports PCM streaming, GPU accel, VAD, multi-threaded CPU
- CoreML + Metal gives 8-12x real-time speedup
- `large-v3-turbo-q5_0` model: best quality/speed balance (6x faster than large-v3, within 1-2% WER)
- Pseudo-streaming via Silero VAD + sliding window (process every 500ms-1s)
- Risk: first CoreML compilation is slow; not true streaming

#### WhisperKit (iOS recommendation)
- Purpose-built for Apple Silicon by Argmax, ICML 2025 paper
- Modified Whisper encoder supports true streaming on partial audio
- 2.2% WER matches gpt-4o-transcribe
- 0.46s hypothesis latency — well under 500ms target
- MIT license (open source), Pro features are commercial
- Integration: `import WhisperKit` via SPM, models auto-download from HuggingFace
- Risk: no direct Node.js path; Pro/enterprise features gated

#### Moonshine v2 (Cross-platform wildcard)
- True streaming with cached computation, built-in VAD
- 6.65% WER with only 245M params (vs Whisper large-v3 at 1.55B params = 7.44% WER)
- 107ms latency on MacBook Pro
- Works on both platforms: `moonshine-swift` (SPM) + `@usefulsensors/moonshine-js` (npm)
- English-only for commercial use
- Risk: JS package is beta, v2 released Feb 2026

#### Apple SpeechAnalyzer (Future option)
- iOS 26+ / macOS 26+ only (released Sep 2025)
- Zero dependencies, powers Notes/Voice Memos transcription
- 2.2x faster than Whisper large-v3-turbo
- No Node.js path, no custom vocabulary
- Requires iPhone 15 Pro+ for some features

---

## 3. Local TTS Options

### Comparison Table

| Model | Params | Quality | Speed | Streaming | Voices | Voice Cloning | Node.js Path | iOS Path | License |
|-------|--------|---------|-------|-----------|--------|--------------|-------------|----------|---------|
| **Kokoro-82M** | 82M | Very Good (Arena #1) | Sub-200ms | Yes (TextSplitterStream) | 54 presets | No | `kokoro-js` npm | `mlx-audio-swift` SPM | Apache 2.0 |
| **Chatterbox Turbo** | 350M | Excellent (beats EL 63.8%) | Faster-than-RT | Yes | Unlimited (cloning) | Yes (5-10s) | Python/ONNX subprocess | ONNX Runtime / CoreML | MIT |
| **Qwen3-TTS** | 0.6-1.7B | Excellent | 97ms streaming | Yes (native) | 9 built-in + cloning | Yes (3s sample) | MLX-Audio HTTP | mlx-audio-swift | Apache 2.0 |
| **Orpheus TTS** | 150M-3B | Excellent (human-level) | 200ms TTFA | Yes | 4+ built-in | Yes (zero-shot) | llama.cpp HTTP | Too large for iPhone | Apache 2.0 |
| **Marvis TTS** | 100-250M | Very Good | Real-time on AS | Yes (native) | Cloning | Yes (10s) | MLX-Audio HTTP | `marvis-tts-swift` SPM | Apache 2.0 |
| **Piper** | Small (VITS) | Good | Real-time CPU | Sentence-level | 100+ voices | No | Subprocess | Not practical | MIT |
| **F5-TTS** | ~500M | Very Good | 7x RT | Limited | Cloning | Yes (10s) | Python subprocess | N/A | MIT |
| **Dia 1.6B** | 1.6B | Excellent (dialogue) | ~40 tok/s | Yes (Dia2) | Multi-speaker | Yes | Python subprocess | Too large | Apache 2.0 |
| **AVSpeechSynthesizer** | System | OK-Good | Instant | No streaming input | 150+ system | Personal Voice | N/A | Native | Proprietary |
| **Coqui/XTTS v2** | 467M | Very Good | Moderate | Yes | Cloning | Yes (6s) | Python subprocess | N/A | **NC model license** |

### Detailed Notes

#### Kokoro-82M (Top recommendation for both platforms)
- **Only model with native npm AND native Swift SPM packages** — same weights, both platforms
- `kokoro-js` (npm): ONNX Runtime, `TextSplitterStream` for incremental text feeding, `fp32`/`fp16`/`q8`/`q4` quantizations
- `mlx-audio-swift` (SPM): Metal GPU on iPhone, tested on iPhone 13 mini
- 54 voice presets, no cloning
- ~160MB model, low memory footprint
- Risk: ONNX on CPU in Node.js has perf gap vs MLX; no voice cloning

#### Chatterbox Turbo (Best quality + cloning)
- MIT license, outperforms ElevenLabs in blind tests
- 350M params with one-step decoder, 23 languages, emotion control
- ONNX export available, peak RAM ~3.2GB on-device
- One developer already built iOS app running it on-device
- Risk: MPS (Apple Silicon GPU) buggy, falls back to CPU; larger model

#### Qwen3-TTS (Best with MLX streaming)
- 97ms streaming latency on Apple Silicon via MLX
- Voice cloning from 3s audio, voice design via natural language
- 0.6B model needs ~2.3GB memory
- Risk: newer (Jan 2026), MLX optimization community-driven

#### Marvis TTS (Purpose-built for Apple edge)
- Built on Sesame CSM-1B architecture, designed for edge devices
- Swift package: `marvis-tts-swift`, streaming: `for try await result in model.generate(text:)`
- 100M backbone + 60M decoder = ~300MB quantized
- Risk: very new, less battle-tested

#### Gateway escape hatch (existing)
The gateway already supports `OPENAI_TTS_BASE_URL` which accepts any OpenAI-compatible TTS server. This means Kokoro, Piper, or any model exposed via an OpenAI-compatible HTTP API works with **zero gateway code changes**.

---

## 4. Integration Points

### iOS App — STT Replacement

**Where**: `VoiceWakeManager.swift:268-311` and `TalkModeManager.swift:467-601`

**Interface needed** (to replace `SFSpeechRecognizer`):
- Input: `AVAudioPCMBuffer` stream (already captured via `installTap`)
- Output: Partial transcripts with timestamps, final transcript
- For wake word: timestamped segments (`WakeWordSegment` with `start`, `duration`, `text`)

**Simpler path**: Use `WakeWordGate.matchesTextOnly()` (line 125) to bypass timestamp requirement for wake word detection. Trade-off: more false positives.

### iOS App — TTS Replacement

**Where**: `TalkModeManager.swift:1000-1110`

**Interface**: Conform to `StreamingAudioPlaying` protocol:
```swift
func play(stream: AsyncThrowingStream<Data, Error>) async -> StreamingPlaybackResult
func stop() -> Double?
```

**Or**: Add new provider branch in `playAssistant()` after line 1000, alongside ElevenLabs.

**Incremental TTS**: Already segments text at sentence boundaries via `IncrementalSpeechBuffer`. Local model receives complete sentences.

### Gateway — TTS Provider

**Option 1**: Add `"local"` to `TtsProvider` type, implement `localTTS()` in `tts-core.ts`, add to provider chain.

**Option 2** (zero code change): Set `OPENAI_TTS_BASE_URL=http://localhost:8880/v1` to point at a local OpenAI-compatible TTS server.

### Gateway — STT

Currently no gateway-side STT at all. All STT is client-side. To add:
- Create `src/gateway/server-methods/stt.ts` with `stt.transcribe` handler
- Use whisper.cpp via native Node.js addon in-process

---

## 5. Recommendations Summary

### Gateway (Mac Apple Silicon / Node.js)

| Role | Recommendation | Rationale |
|------|---------------|-----------|
| **STT** | whisper.cpp via `@kutalia/whisper-node-addon` | Native N-API addon, CoreML+Metal, ~1.2s latency, mature ecosystem |
| **STT model** | `large-v3-turbo-q5_0` | Best quality/speed balance (7.4% WER, 6x faster than large-v3) |
| **TTS** | Kokoro-82M via `kokoro-js` (Phase 1) | Pure npm, no dependencies, streaming, Apache 2.0 |
| **TTS upgrade** | MLX-Audio sidecar with Kokoro/Qwen3-TTS (Phase 2) | Metal GPU acceleration, voice cloning option |

### iOS On-Device

| Role | Recommendation | Rationale |
|------|---------------|-----------|
| **STT** | WhisperKit (primary) | True streaming, 0.46s latency, 2.2% WER, ANE-native, Swift SPM |
| **STT fallback** | Moonshine Swift (older devices) | 107ms, CPU-only, 245MB, true streaming |
| **TTS** | Kokoro-82M via `mlx-audio-swift` | Same model as gateway, proven on iPhone, 160MB, Metal GPU |
| **TTS fallback** | AVSpeechSynthesizer | Zero cost, always available, no model download |

### Unified Strategy

**Kokoro-82M** is the only TTS model that works natively on both Node.js (`kokoro-js` npm) and iOS (`mlx-audio-swift` SPM) using the same weights. This makes it the strongest candidate for a unified cross-platform TTS strategy.

For STT, different models per platform makes sense: whisper.cpp (optimized for Node.js/CoreML) on gateway, WhisperKit (optimized for ANE/streaming) on iOS. Both use Whisper model family so accuracy profiles are comparable.
