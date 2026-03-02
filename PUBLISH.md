# Pre-Publish Checklist

Tasks to complete before publishing this plugin to npm.

## Must Have

- [ ] **Python setup automation** — Post-install script or `openclaw localvoice setup` command that creates the venv and installs mlx-audio. Users shouldn't need to run manual uv commands.
- [ ] **npm package scope** — Decide between `@openclaw/local-voice` (requires org access) or `openclaw-local-voice` (personal scope). Update `package.json` name accordingly.
- [ ] **License** — Add a LICENSE file (currently MIT in README, needs the actual file).
- [ ] **First-run model download UX** — Models download on first server start (~2GB total). Add progress indication or a pre-download command.

## Should Have

- [ ] **CI/CD** — GitHub Actions for TypeScript type-checking (`tsc --noEmit`). Note: tests that need mlx-audio can't run on GitHub Actions (x86 runners, no Apple Silicon).
- [ ] **WAV-only STT limitation** — Document prominently or add automatic conversion. mlx-audio 0.3.x fails on MP3 format detection.
- [ ] **Test strategy without Apple Silicon** — Unit tests (config, voices) run anywhere. Integration tests need Apple Silicon. Consider mocking the server for CI.

## Nice to Have

- [ ] **CLI commands** — `openclaw localvoice status/voices/test-tts/test-stt` for diagnostics.
- [ ] **Versioning strategy** — Align with OpenClaw version calendar (`YYYY.M.D`) or use semver independently.
- [ ] **Changelog** — Add CHANGELOG.md before first publish.
