import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

import type { LocalVoiceConfig } from "./config.js";

export type ServerHealth = {
  running: boolean;
  port: number;
  models: string[];
  latencyMs?: number;
  pid?: number;
  error?: string;
};

type Logger = {
  info: (msg: string) => void;
  warn: (msg: string) => void;
  error: (msg: string) => void;
  debug?: (msg: string) => void;
};

const HEALTH_POLL_INTERVAL_MS = 5_000;
const STARTUP_TIMEOUT_MS = 30_000;
const SHUTDOWN_TIMEOUT_MS = 10_000;
const RESTART_BACKOFF_MS = [1_000, 2_000, 4_000, 8_000, 16_000];

export class ServerManager {
  private proc: ChildProcess | null = null;
  private healthy = false;
  private healthPollTimer: ReturnType<typeof setInterval> | null = null;
  private restartCount = 0;
  private stopping = false;
  private lastModels: string[] = [];

  constructor(
    private config: LocalVoiceConfig,
    private logger: Logger,
    private pluginDir: string,
  ) {}

  get baseUrl(): string {
    return `http://${this.config.host}:${this.config.port}`;
  }

  get apiUrl(): string {
    return `${this.baseUrl}/v1`;
  }

  get isRunning(): boolean {
    return this.proc !== null && !this.proc.killed;
  }

  get isHealthy(): boolean {
    return this.healthy;
  }

  get port(): number {
    return this.config.port;
  }

  async start(): Promise<void> {
    if (this.isRunning) {
      this.logger.warn("[local-voice] Server already running");
      return;
    }
    this.stopping = false;
    this.restartCount = 0;
    await this.spawnServer();
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.healthPollTimer) {
      clearInterval(this.healthPollTimer);
      this.healthPollTimer = null;
    }
    if (!this.proc) return;

    const proc = this.proc;
    this.proc = null;
    this.healthy = false;

    return new Promise<void>((resolve) => {
      const timeout = setTimeout(() => {
        this.logger.warn("[local-voice] Server did not exit gracefully, sending SIGKILL");
        proc.kill("SIGKILL");
        resolve();
      }, SHUTDOWN_TIMEOUT_MS);

      proc.once("exit", () => {
        clearTimeout(timeout);
        this.logger.info("[local-voice] Server stopped");
        resolve();
      });

      proc.kill("SIGTERM");
    });
  }

  async health(): Promise<ServerHealth> {
    const base: ServerHealth = {
      running: this.isRunning,
      port: this.config.port,
      models: this.lastModels,
      pid: this.proc?.pid,
    };

    if (!this.isRunning) {
      return { ...base, error: "Server not running" };
    }

    try {
      const start = Date.now();
      const res = await fetch(`${this.apiUrl}/models`, {
        signal: AbortSignal.timeout(5_000),
      });
      const latencyMs = Date.now() - start;

      if (!res.ok) {
        return { ...base, latencyMs, error: `HTTP ${res.status}` };
      }

      const body = (await res.json()) as { data?: Array<{ id: string }> };
      const models = (body.data ?? []).map((m) => m.id);
      this.lastModels = models;
      this.healthy = true;

      return { ...base, running: true, models, latencyMs };
    } catch (err) {
      this.healthy = false;
      return {
        ...base,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private resolvePythonPath(): string {
    if (this.config.pythonPath) return this.config.pythonPath;

    // Check for venv in the plugin directory
    const venvPython = join(this.pluginDir, ".venv", "bin", "python");
    if (existsSync(venvPython)) return venvPython;

    return "python3";
  }

  private async spawnServer(): Promise<void> {
    const pythonPath = this.resolvePythonPath();
    const scriptPath = resolve(this.pluginDir, "server", "start.py");

    if (!existsSync(scriptPath)) {
      throw new Error(`Server script not found: ${scriptPath}`);
    }

    const args = [
      scriptPath,
      "--host",
      this.config.host,
      "--port",
      String(this.config.port),
      "--tts-model",
      this.config.ttsModel,
      "--stt-model",
      this.config.sttModel,
    ];

    this.logger.info(
      `[local-voice] Starting server: ${pythonPath} ${args.join(" ")}`,
    );

    const proc = spawn(pythonPath, args, {
      stdio: ["ignore", "pipe", "pipe"],
      cwd: this.pluginDir,
    });

    this.proc = proc;

    proc.stdout?.on("data", (data: Buffer) => {
      const line = data.toString().trim();
      if (line) this.logger.debug?.(`[local-voice:server] ${line}`);
    });

    proc.stderr?.on("data", (data: Buffer) => {
      const line = data.toString().trim();
      if (line) this.logger.debug?.(`[local-voice:server:err] ${line}`);
    });

    proc.on("exit", (code, signal) => {
      this.logger.info(
        `[local-voice] Server exited (code=${code}, signal=${signal})`,
      );
      this.healthy = false;
      this.proc = null;

      if (!this.stopping) {
        this.scheduleRestart();
      }
    });

    proc.on("error", (err) => {
      this.logger.error(`[local-voice] Server process error: ${err.message}`);
      this.healthy = false;
    });

    // Wait for server to become healthy
    await this.waitForHealthy();

    // Start health polling
    this.startHealthPolling();
  }

  private async waitForHealthy(): Promise<void> {
    const deadline = Date.now() + STARTUP_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (!this.isRunning) {
        throw new Error("Server process exited during startup");
      }
      try {
        const res = await fetch(`${this.baseUrl}/docs`, {
          signal: AbortSignal.timeout(2_000),
        });
        if (res.ok) {
          this.healthy = true;
          this.logger.info(
            `[local-voice] Server healthy on port ${this.config.port}`,
          );
          return;
        }
      } catch {
        // Not ready yet
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error(
      `Server did not become healthy within ${STARTUP_TIMEOUT_MS}ms`,
    );
  }

  private startHealthPolling(): void {
    if (this.healthPollTimer) clearInterval(this.healthPollTimer);

    this.healthPollTimer = setInterval(async () => {
      if (this.stopping) return;
      const h = await this.health();
      if (!h.running || h.error) {
        this.logger.warn(
          `[local-voice] Health check failed: ${h.error ?? "unknown"}`,
        );
      }
    }, HEALTH_POLL_INTERVAL_MS);
  }

  private scheduleRestart(): void {
    const backoff =
      RESTART_BACKOFF_MS[Math.min(this.restartCount, RESTART_BACKOFF_MS.length - 1)]!;
    this.restartCount++;
    this.logger.warn(
      `[local-voice] Scheduling restart #${this.restartCount} in ${backoff}ms`,
    );
    setTimeout(async () => {
      if (this.stopping) return;
      try {
        await this.spawnServer();
        this.restartCount = 0;
      } catch (err) {
        this.logger.error(
          `[local-voice] Restart failed: ${err instanceof Error ? err.message : String(err)}`,
        );
        this.scheduleRestart();
      }
    }, backoff);
  }
}
