# openclaw-local-voice

Local TTS and STT plugin for [OpenClaw](https://github.com/openclaw/openclaw) via [mlx-audio](https://github.com/ml-explore/mlx-audio) on Apple Silicon.

Runs Kokoro-82M for text-to-speech and Whisper large-v3-turbo for speech-to-text entirely on-device. No cloud API calls. Latency is ~100ms for TTS and ~500ms for STT on Apple Silicon.

## Prerequisites

- Apple Silicon Mac (M1+)
- Python 3.13
- [uv](https://docs.astral.sh/uv/) (Python package manager)
- [OpenClaw](https://github.com/openclaw/openclaw) installed and running

## Install

Clone the repo and create a Python virtual environment:

```sh
git clone https://github.com/the-vampiire/openclaw-local-voice.git
cd openclaw-local-voice
uv venv --python 3.13
uv pip install "mlx-audio[server]"
```

> **Note:** mlx-audio 0.3.x requires `setuptools<81` for `pkg_resources`. If you hit import errors, run `uv pip install "setuptools<81"`.

Install the plugin in OpenClaw:

```sh
openclaw plugins install /path/to/openclaw-local-voice
```

Enable the plugin:

```sh
openclaw config set plugins.entries.local-voice.enabled true
```

Restart the gateway. The mlx-audio server starts automatically and models download on first use.

## Configuration

All options have sensible defaults. Override via `openclaw config set plugins.entries.local-voice.<key> <value>`.

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `enabled` | boolean | `true` | Enable/disable the plugin |
| `port` | number | `8880` | Server listen port |
| `host` | string | `127.0.0.1` | Server bind address |
| `ttsModel` | string | `mlx-community/Kokoro-82M-bf16` | HuggingFace TTS model ID |
| `ttsVoice` | string | `af_heart` | Default Kokoro voice preset |
| `sttModel` | string | `mlx-community/whisper-large-v3-turbo-asr-fp16` | HuggingFace STT model ID |
| `autoStart` | boolean | `true` | Start mlx-audio server with gateway |
| `pythonPath` | string | (auto-detect) | Path to Python binary or venv python |

## Voices

The plugin ships with Kokoro voice presets. OpenAI voice names are aliased automatically.

| ID | Name | Gender | Accent | Grade | OpenAI Alias |
|----|------|--------|--------|-------|-------------|
| `af_heart` | Heart | Female | American | A | alloy |
| `af_bella` | Bella | Female | American | A- | nova |
| `af_nicole` | Nicole | Female | American | B | shimmer |
| `af_sarah` | Sarah | Female | American | B- | — |
| `af_sky` | Sky | Female | American | B- | — |
| `am_adam` | Adam | Male | American | B | echo |
| `am_michael` | Michael | Male | American | B- | onyx |
| `bf_emma` | Emma | Female | British | B | fable |
| `bf_isabella` | Isabella | Female | British | B- | — |
| `bm_george` | George | Male | British | B- | — |
| `bm_lewis` | Lewis | Male | British | C | — |

## How It Works

The plugin manages an mlx-audio FastAPI server as a subprocess. On gateway startup:

1. Spawns `server/start.py` which runs mlx-audio with model aliasing middleware
2. Sets `OPENAI_TTS_BASE_URL` so the gateway routes TTS through the local server
3. Registers gateway methods for health checks, voice listing, config, and transcription
4. Monitors server health with auto-restart on failure (exponential backoff)

Gateway methods:
- `localvoice.health` — server health, loaded models, latency
- `localvoice.voices` — available voice presets
- `localvoice.config` — current configuration and server status
- `localvoice.transcribe` — transcribe audio (accepts `audioPath` or `audioBase64`)

## Known Limitations

- **STT requires WAV input.** MP3 format detection fails in mlx-audio 0.3.x. Convert audio to WAV before transcribing.
- **Apple Silicon only.** mlx-audio uses MLX which requires Apple Silicon hardware.
- **First-run model download.** Models are downloaded from HuggingFace on first use (~500MB for TTS, ~1.5GB for STT).

## Architecture

See interactive architecture diagrams in `docs/`:
- `docs/local-voice-architecture.html` — plugin architecture
- `docs/openclaw-voice-architecture.html` — full voice pipeline

## License

MIT
