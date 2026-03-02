"""
Local Voice server — thin wrapper around mlx-audio's FastAPI server.

Starts an OpenAI-compatible audio API on localhost with configurable port.
Supports both TTS (Kokoro) and STT (Whisper) endpoints.

Adds model-name aliasing so the gateway can send `model=gpt-4o-mini-tts`
and the server transparently maps it to the configured Kokoro model.

Usage:
    python start.py [--port 8880] [--host 127.0.0.1]
    python start.py --tts-model mlx-community/Kokoro-82M-bf16
"""

import argparse
import json
import logging
import sys

logging.basicConfig(
    level=logging.INFO,
    format="[local-voice] %(asctime)s %(levelname)s %(message)s",
    datefmt="%H:%M:%S",
)
log = logging.getLogger("local-voice")


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(description="Local Voice mlx-audio server")
    p.add_argument("--host", default="127.0.0.1", help="Bind address")
    p.add_argument("--port", type=int, default=8880, help="Listen port")
    p.add_argument(
        "--tts-model",
        default="mlx-community/Kokoro-82M-bf16",
        help="TTS model ID (HuggingFace)",
    )
    p.add_argument(
        "--stt-model",
        default="mlx-community/whisper-large-v3-turbo-asr-fp16",
        help="STT model ID (HuggingFace)",
    )
    p.add_argument("--verbose", action="store_true", help="Enable verbose logging")
    return p.parse_args()


def create_model_alias_middleware(app, tts_model: str, stt_model: str):
    """ASGI middleware that rewrites model names in TTS request bodies.

    The gateway sends OpenAI model names (e.g. gpt-4o-mini-tts).
    This middleware transparently maps them to the configured local models.
    """

    # Models that should be mapped to local TTS model
    tts_aliases = {
        "gpt-4o-mini-tts",
        "tts-1",
        "tts-1-hd",
    }

    # OpenAI voice names → Kokoro voice IDs
    voice_aliases = {
        "alloy": "af_heart",
        "echo": "am_adam",
        "fable": "bf_emma",
        "onyx": "am_michael",
        "nova": "af_bella",
        "shimmer": "af_nicole",
        "ash": "af_heart",
        "ballad": "af_bella",
        "coral": "af_nicole",
        "sage": "bf_emma",
        "verse": "am_adam",
    }

    async def middleware(scope, receive, send):
        if scope["type"] != "http":
            await app(scope, receive, send)
            return

        path = scope.get("path", "")
        method = scope.get("method", "")

        # Only intercept POST to /v1/audio/speech (TTS)
        if method != "POST" or "/audio/speech" not in path:
            await app(scope, receive, send)
            return

        # Collect the full request body
        body_chunks = []
        more_body = True

        async def receive_and_buffer():
            nonlocal more_body
            message = await receive()
            if message["type"] == "http.request":
                body_chunks.append(message.get("body", b""))
                more_body = message.get("more_body", False)
            return message

        # Read all body chunks
        while more_body:
            msg = await receive_and_buffer()
            if msg["type"] == "http.disconnect":
                return

        full_body = b"".join(body_chunks)

        # Try to parse and rewrite the model field
        try:
            data = json.loads(full_body)
            if isinstance(data, dict):
                changed = False
                if data.get("model") in tts_aliases:
                    original_model = data["model"]
                    data["model"] = tts_model
                    log.info("Aliased TTS model: %s → %s", original_model, tts_model)
                    changed = True
                if data.get("voice") in voice_aliases:
                    original_voice = data["voice"]
                    data["voice"] = voice_aliases[original_voice]
                    log.info("Aliased TTS voice: %s → %s", original_voice, data["voice"])
                    changed = True
                if changed:
                    full_body = json.dumps(data).encode()
        except (json.JSONDecodeError, UnicodeDecodeError):
            pass

        # Create a new receive that returns the (potentially modified) body
        body_sent = False

        async def new_receive():
            nonlocal body_sent
            if not body_sent:
                body_sent = True
                return {
                    "type": "http.request",
                    "body": full_body,
                    "more_body": False,
                }
            # After body is sent, wait for disconnect
            return await receive()

        await app(scope, new_receive, send)

    return middleware


def main() -> None:
    args = parse_args()

    if args.verbose:
        logging.getLogger().setLevel(logging.DEBUG)

    log.info("Starting local voice server on %s:%d", args.host, args.port)
    log.info("TTS model: %s", args.tts_model)
    log.info("STT model: %s", args.stt_model)

    # Import here so arg parsing is fast even if mlx_audio is slow to import
    import uvicorn

    from mlx_audio.server import app

    # Wrap the app with model aliasing middleware
    wrapped_app = create_model_alias_middleware(app, args.tts_model, args.stt_model)
    log.info("Model alias middleware installed (TTS→%s, STT→%s)", args.tts_model, args.stt_model)

    log.info("Server ready — listening on http://%s:%d", args.host, args.port)
    uvicorn.run(wrapped_app, host=args.host, port=args.port, log_level="info")


if __name__ == "__main__":
    main()
