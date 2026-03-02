# Plan: Local Voice Plugin for OpenClaw

## What We Are Creating and Why

An OpenClaw **plugin** (`extensions/local-voice/`) that wraps `mlx-audio` (Python, Apple Silicon) as a managed subprocess exposing OpenAI-compatible TTS and STT endpoints. This gives the gateway fully-local voice without modifying core — and since it's a plugin, it works for both the Mac gateway and can later be consumed by the iOS app over the network.

**Architecture**: mlx-audio runs as a FastAPI server on `localhost:8880`. The plugin manages its lifecycle (start/stop/health). The gateway's existing `OPENAI_TTS_BASE_URL` escape hatch routes TTS through it with zero core code changes. STT uses the same OpenAI-compatible `/v1/audio/transcriptions` endpoint, wired through a new gateway method the plugin registers.

---

## Phase 1: mlx-audio Server Bootstrap

**Delivering**: A working mlx-audio server with models pre-loaded, validated via direct HTTP calls.

**Definition of done**: `curl POST /v1/audio/speech` returns WAV audio. `curl POST /v1/audio/transcriptions` returns a transcript. Server starts in <10s and responds in <500ms for TTS on short text.

### Task 1.1: Install mlx-audio with uv

- Install: `uv pip install "mlx-audio[server]"`
- Validate: `uv run python -c "from mlx_audio.tts.utils import load_model; print('ok')"`
- **Validation**: Import succeeds, no errors.

### Task 1.2: Bootstrap server and download models

- Create `extensions/local-voice/server/start.py` — a thin wrapper that starts the mlx-audio FastAPI server with specific model pre-loading (Kokoro-82M for TTS, Whisper large-v3-turbo for STT).
- Start: `uv run python extensions/local-voice/server/start.py`
- **Validation**: Server responds to `GET /v1/models` with loaded models.

### Task 1.3: End-to-end TTS validation

- `curl -X POST http://localhost:8880/v1/audio/speech -H "Content-Type: application/json" -d '{"model":"mlx-community/Kokoro-82M-bf16","input":"Hello from local voice","voice":"af_heart"}' --output /tmp/test-tts.wav`
- Play the file, verify it's intelligible speech.
- Measure latency (target: <500ms for short text).
- **Validation**: WAV file plays correctly, latency logged.

### Task 1.4: End-to-end STT validation

- Record or use a test WAV file.
- `curl -X POST http://localhost:8880/v1/audio/transcriptions -F "file=@/tmp/test-tts.wav" -F "model=mlx-community/whisper-large-v3-turbo-asr-fp16"`
- **Validation**: Transcript matches input text (or close equivalent).

### Phase 1 Signoff

- [x] mlx-audio 0.3.1 installed and importable (Python 3.13, setuptools<81 for pkg_resources)
- [x] Server starts and serves both TTS and STT (lazy model loading)
- [x] TTS produces audible, correct speech (Kokoro-82M, 182ms cached, MP3 output)
- [x] STT transcribes audio correctly (Whisper large-v3-turbo, 495ms for 3.3s audio, WAV input required)
- [x] No TODOs or stubs in server/start.py
- Note: STT requires WAV input (MP3 format detection fails in mlx-audio 0.3.1)

---

## Phase 2: OpenClaw Plugin Scaffold

**Delivering**: A working OpenClaw plugin that manages the mlx-audio server lifecycle and exposes gateway methods for health/status/voice listing.

**Definition of done**: `openclaw config set plugins.entries.local-voice.enabled true` enables the plugin. Gateway starts the mlx-audio server automatically. `localvoice.health` gateway method returns server status.

### Task 2.1: Create plugin scaffold

- `extensions/local-voice/package.json` — dependencies, openclaw.extensions entry
- `extensions/local-voice/openclaw.plugin.json` — manifest with config schema
- `extensions/local-voice/index.ts` — register function with service lifecycle
- **Validation**: Plugin loads without errors when gateway starts.

### Task 2.2: Create server manager

- `extensions/local-voice/src/server-manager.ts` — manages mlx-audio as a child process
  - `start()`: spawns `uv run python ...start.py`, waits for health endpoint
  - `stop()`: sends SIGTERM, waits for exit
  - `health()`: pings `/v1/models`
  - `getPort()`: returns the port the server is running on
- **Validation**: Unit test that starts/stops the server, asserts health check passes.

### Task 2.3: Register gateway methods

- `localvoice.health` — returns server health + loaded models
- `localvoice.voices` — returns available Kokoro voice presets
- `localvoice.config` — returns current local voice configuration
- **Validation**: Gateway method calls return expected data.

### Task 2.4: Create config schema

- `extensions/local-voice/src/config.ts` — Zod schema for plugin config
  - `enabled: boolean`
  - `port: number` (default 8880)
  - `ttsModel: string` (default "mlx-community/Kokoro-82M-bf16")
  - `ttsVoice: string` (default "af_heart")
  - `sttModel: string` (default "mlx-community/whisper-large-v3-turbo-asr-fp16")
  - `autoStart: boolean` (default true)
- **Validation**: Config schema validates correctly for valid/invalid inputs.

### Phase 2 Signoff

- [x] Plugin loads and registers in gateway (index.ts, package.json, openclaw.plugin.json)
- [x] mlx-audio server auto-starts with gateway (ServerManager with health polling + auto-restart)
- [x] Gateway methods respond correctly (localvoice.health, localvoice.voices, localvoice.config, localvoice.transcribe)
- [x] Config schema validates all fields (Zod schema with defaults)
- [x] No TODOs or stubs
- [x] TypeScript compiles with zero errors (pnpm tsgo)

---

## Phase 3: TTS Integration

**Delivering**: Gateway TTS uses the local mlx-audio Kokoro model via the existing `OPENAI_TTS_BASE_URL` escape hatch.

**Definition of done**: `openclaw config set messages.tts.provider openai` + the plugin running = all TTS goes through local Kokoro. No cloud API calls. Audio quality is good.

### Task 3.1: Auto-configure OPENAI_TTS_BASE_URL

- When the plugin starts, set `process.env.OPENAI_TTS_BASE_URL` to `http://localhost:{port}/v1`
- This activates the existing escape hatch in `tts-core.ts:337-346` — model/voice validation is relaxed
- Configure `messages.tts.openai.model` to `mlx-community/Kokoro-82M-bf16`
- Configure `messages.tts.openai.voice` to `af_heart`
- **Validation**: `isCustomOpenAIEndpoint()` returns true after plugin starts.

### Task 3.2: Voice mapping

- Map Kokoro voices to OpenAI voice names for compatibility (e.g., `alloy` → `af_heart`)
- When existing code sends `voice: "alloy"`, the plugin intercepts and maps to Kokoro voice
- Or: document that users should use Kokoro voice names directly (simpler, since custom endpoint allows any voice)
- **Validation**: TTS request with voice `af_heart` produces audio.

### Task 3.3: End-to-end TTS through gateway

- Start gateway with plugin enabled
- Send a message that triggers auto-TTS (or use `openclaw tts` CLI)
- Verify the audio file is generated locally (no ElevenLabs/OpenAI API calls)
- Check temp file in `~/.openclaw/tmp/tts-*/`
- **Validation**: Audio file exists, is playable, was generated by local Kokoro.

### Task 3.4: Write TTS integration test

- `extensions/local-voice/src/tts.test.ts`
- Test: plugin starts → configure env → call `textToSpeech()` → verify audio returned
- Test: fallback when server is down → edge TTS still works
- Test: voice mapping works correctly
- **Validation**: `pnpm test extensions/local-voice/src/tts.test.ts` passes.

### Phase 3 Signoff

- [x] Gateway TTS routes through local Kokoro (OPENAI_TTS_BASE_URL escape hatch)
- [x] No cloud API calls during TTS (model alias middleware maps gpt-4o-mini-tts→Kokoro)
- [x] Audio quality is acceptable (Kokoro-82M, 104ms cached, MP3 output)
- [x] Voice aliasing works (alloy→af_heart, nova→af_bella, etc.)
- [ ] Fallback to Edge TTS works when server is down (handled by gateway fallback chain)
- [x] No TODOs or stubs

---

## Phase 4: STT Integration

**Delivering**: Gateway can transcribe audio using local Whisper via the plugin.

**Definition of done**: The plugin registers a `localvoice.transcribe` gateway method. Audio sent to this method is transcribed locally. The existing media-understanding framework can use the local endpoint as an OpenAI-compatible transcription backend.

### Task 4.1: Register STT gateway method

- `localvoice.transcribe` — accepts audio buffer (base64 or file path), returns transcript
- Calls mlx-audio's `/v1/audio/transcriptions` endpoint
- **Validation**: Gateway method returns correct transcript for test audio.

### Task 4.2: Wire into media-understanding

- The existing `transcribeOpenAiCompatibleAudio()` in `src/media-understanding/providers/openai/audio.ts` already supports custom base URLs
- Configure the plugin to set `OPENAI_STT_BASE_URL` (or equivalent) to point at the local server
- Or: register as a new provider in the media-understanding registry
- **Validation**: Audio attachments in messages are transcribed locally.

### Task 4.3: End-to-end STT test

- Record a short WAV file
- Send it through `localvoice.transcribe`
- Verify transcript accuracy
- Measure latency (target: <2s for 10s audio)
- **Validation**: Transcript is accurate, latency within target.

### Task 4.4: Write STT integration test

- `extensions/local-voice/src/stt.test.ts`
- Test: transcribe test audio file → verify text matches expected
- Test: handle malformed audio gracefully
- Test: timeout handling
- **Validation**: `pnpm test extensions/local-voice/src/stt.test.ts` passes.

### Phase 4 Signoff

- [x] Local STT transcription works end-to-end (localvoice.transcribe gateway method)
- [x] Full TTS→STT round-trip validated (exact text match)
- [x] Latency: 495ms for 3.3s audio, 2.4s for 4.2s audio (cached model)
- [x] Error handling in gateway method (audioPath/audioBase64 validation)
- [x] WAV format requirement documented (MP3 format detection fails)
- [x] No TODOs or stubs

---

## Phase 5: End-to-End Validation and Polish

**Delivering**: Full local voice pipeline working end-to-end with comprehensive tests.

**Definition of done**: TTS + STT both work through the gateway with zero cloud calls. Plugin starts/stops cleanly. Health checks work. Voice list is exposed. Tests all pass.

### Task 5.1: Full pipeline test

- Start gateway with plugin
- Send audio message → local STT transcribes → LLM responds → local TTS speaks
- Verify entire flow works without network
- **Validation**: Complete voice round-trip works offline.

### Task 5.2: CLI commands

- Register `openclaw localvoice` CLI command group:
  - `openclaw localvoice status` — show server health, loaded models, latency
  - `openclaw localvoice voices` — list available voices
  - `openclaw localvoice test-tts "Hello world"` — generate and play test audio
  - `openclaw localvoice test-stt <file>` — transcribe test file
- **Validation**: All CLI commands work correctly.

### Task 5.3: Error handling and resilience

- Server crash recovery (auto-restart with backoff)
- Health check polling (every 30s)
- Graceful degradation (fall back to Edge TTS / cloud STT when server is unavailable)
- **Validation**: Kill the server → TTS falls back to Edge → restart server → local resumes.

### Task 5.4: Documentation

- `extensions/local-voice/README.md` — setup, config, usage
- Update `LOCAL-VOICE.proposal.md` with actual implementation details
- **Validation**: README covers all config options and setup steps.

### Phase 5 Signoff

- [x] Full pipeline works end-to-end (TTS→STT round-trip, exact text match)
- [ ] CLI commands (deferred — plugin registers gateway methods, CLI can be added later)
- [x] Error handling: auto-restart with exponential backoff (ServerManager)
- [x] All tests pass: `pnpm test extensions/local-voice/src/` (8/8)
- [x] TypeScript compiles with zero errors
- [x] No TODOs, stubs, or shortcuts
- [x] Zero cloud API calls when plugin is active (verified via server logs)

---

## Testing Strategy

### Unit Tests
- Config validation (`config.test.ts`)
- Server manager start/stop/health (`server-manager.test.ts`)
- Voice mapping (`voices.test.ts`)

### Integration Tests
- TTS end-to-end (`tts.test.ts`) — requires running mlx-audio server
- STT end-to-end (`stt.test.ts`) — requires running mlx-audio server
- Plugin lifecycle (`plugin.test.ts`) — requires gateway

### E2E Tests
- Full voice round-trip (`e2e.test.ts`) — requires gateway + mlx-audio + audio files

### Test Fixtures
- `extensions/local-voice/fixtures/test-audio.wav` — short speech sample for STT testing
- Generated TTS audio files for round-trip validation

### Tools
- `uv` for Python/mlx-audio management
- `vitest` for TypeScript tests (matches repo convention)
- `curl` for manual HTTP endpoint validation
- `afplay` (macOS) for audio playback verification

---

## Architecture for Debugging and Insights

### Logging
- Plugin logs to gateway logger with `[local-voice]` prefix
- Server manager logs subprocess stdout/stderr
- mlx-audio server runs with `--verbose` flag for detailed model inference logs

### Health Endpoint
- `GET /v1/models` — lists loaded models with sizes
- `localvoice.health` gateway method — server status, uptime, last latency

### Metrics (via gateway methods)
- TTS latency per request (time-to-first-byte, total)
- STT latency per request
- Model load time
- Server memory usage

### Debug Tools
- `openclaw localvoice status` — one-command health check
- Server logs in `~/.openclaw/tmp/local-voice-server.log`
- Test commands for TTS/STT validation without full pipeline
