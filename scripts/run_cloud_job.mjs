#!/usr/bin/env node
/**
 * MtgCmdBot Cloud Worker for GitHub Actions + Supabase integration.
 *
 * Designed for PUBLIC GitHub repositories:
 * - Zero npm dependencies (Node 20+ built-in fetch / fs / child_process).
 * - Never prints user deck lists, private card lists, tokens, or raw match logs to stdout.
 * - Reads job config from Supabase `sim_jobs`, runs Forge headless sim in a temp directory,
 *   executes `analyze_batch.mjs` & `generate_spectator.mjs`, uploads artifacts to Supabase
 *   Storage bucket `sim-artifacts`, and updates `sim_jobs` status/progress/summary.
 *
 * Environment variables (Supabase mode):
 *   SUPABASE_URL              (e.g. https://xxxx.supabase.co)
 *   SUPABASE_SERVICE_ROLE_KEY (service role key, stored in GitHub Secrets)
 *   SIM_JOB_ID                (UUID of row in public.sim_jobs)
 *   SIM_STORAGE_BUCKET        (optional, default: "sim-artifacts")
 *   FORGE_JAR_PATH            (optional, auto-detected under forge/forge-gui-desktop/target)
 *   FORGE_GUI_DIR             (optional, default: <repo>/forge/forge-gui)
 *
 * Local dry-run mode (no Supabase calls):
 *   node scripts/run_cloud_job.mjs --dry-run --input job.json [--skip-sim --raw-log logs/v6.json]
 */

import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

const DEFAULT_BOTS = ["cautious", "hunter", "avenger", "calm"];
const DEFAULT_NAMES = ["Seat1", "Seat2", "Seat3", "Seat4"];
const ALLOWED_FORMATS = new Set(["commander"]);

function parseArgs(argv) {
  const opts = {
    dryRun: false,
    input: null,
    jobId: process.env.SIM_JOB_ID || null,
    skipSim: false,
    rawLog: null,
    outDir: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--input" && argv[i + 1]) opts.input = argv[++i];
    else if (a === "--job-id" && argv[i + 1]) opts.jobId = argv[++i];
    else if (a === "--skip-sim") opts.skipSim = true;
    else if (a === "--raw-log" && argv[i + 1]) opts.rawLog = argv[++i];
    else if (a === "--out" && argv[i + 1]) opts.outDir = argv[++i];
  }
  return opts;
}

function logInfo(msg) {
  console.log(`[sim-worker] ${msg}`);
}

function sanitizeErrorMessage(err) {
  const raw = err instanceof Error ? err.message : String(err);
  // Strip any bearer tokens, URLs with query strings, or overly long output
  return raw
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]")
    .replace(/eyJ[A-Za-z0-9._-]{20,}/g, "[REDACTED_JWT]")
    .replace(/sb_secret_[A-Za-z0-9_-]+/g, "[REDACTED_SECRET_KEY]")
    .slice(0, 500);
}

function sanitizeSlug(str, fallback = "item") {
  const s = String(str || "")
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64);
  return s || fallback;
}

/**
 * Supabase Storage object keys reject non-ASCII characters (HTTP 400 InvalidKey).
 * Keep pure ASCII filenames unchanged; convert non-ASCII filenames into a collision-safe ASCII key.
 */
function toSafeStorageFileName(fname) {
  const base = path.basename(String(fname || ""));
  if (/^[A-Za-z0-9._-]+$/.test(base)) {
    return base;
  }
  const ext = path.extname(base).replace(/[^a-zA-Z0-9.]/g, "").slice(0, 12);
  const stem = base.slice(0, base.length - path.extname(base).length);
  const asciiStem = stem
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
  const hash = crypto.createHash("sha1").update(base, "utf8").digest("hex").slice(0, 8);
  return `${asciiStem ? `${asciiStem}_` : "file_"}${hash}${ext}`;
}

function findForgeJar() {
  if (process.env.FORGE_JAR_PATH && fs.existsSync(process.env.FORGE_JAR_PATH)) {
    return path.resolve(process.env.FORGE_JAR_PATH);
  }
  const candidates = [
    path.join(REPO_ROOT, "forge-bundle", "forge-commander.jar"),
    path.join(REPO_ROOT, "forge", "forge-gui-desktop", "target"),
  ];
  for (const c of candidates) {
    if (!fs.existsSync(c)) continue;
    const stat = fs.statSync(c);
    if (stat.isFile()) return c;
    const hit = fs
      .readdirSync(c)
      .find((f) => /^forge-gui-desktop-.*-jar-with-dependencies\.jar$/.test(f));
    if (hit) return path.join(c, hit);
  }
  throw new Error("Forge jar-with-dependencies not found. Set FORGE_JAR_PATH or run build_forge.");
}

function findForgeGuiDir() {
  if (process.env.FORGE_GUI_DIR && fs.existsSync(process.env.FORGE_GUI_DIR)) {
    return path.resolve(process.env.FORGE_GUI_DIR);
  }
  const bundleGui = path.join(REPO_ROOT, "forge-bundle", "forge-gui");
  if (fs.existsSync(bundleGui)) return bundleGui;
  const repoGui = path.join(REPO_ROOT, "forge", "forge-gui");
  if (fs.existsSync(repoGui)) return repoGui;
  throw new Error("Forge GUI resource directory not found. Set FORGE_GUI_DIR.");
}

function findJavaExe() {
  if (process.env.JAVA_HOME) {
    const exeName = process.platform === "win32" ? "java.exe" : "java";
    const candidate = path.join(process.env.JAVA_HOME, "bin", exeName);
    if (fs.existsSync(candidate)) return candidate;
  }
  return process.platform === "win32" ? "java.exe" : "java";
}

function createSupabaseClient({ url, serviceRoleKey, bucket }) {
  const baseUrl = url.replace(/\/+$/, "");
  // New Supabase Secret keys (sb_secret_...) use `apikey` header only;
  // legacy JWT service_role keys (eyJ...) require both `apikey` and `Authorization: Bearer`.
  const isNewSecretKey = String(serviceRoleKey || "").startsWith("sb_secret_");
  const headers = isNewSecretKey
    ? { apikey: serviceRoleKey }
    : {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
      };

  return {
    async getJob(jobId) {
      const res = await fetch(
        `${baseUrl}/rest/v1/sim_jobs?id=eq.${encodeURIComponent(jobId)}&select=*`,
        { headers }
      );
      if (!res.ok) {
        throw new Error(`Supabase getJob failed: HTTP ${res.status}`);
      }
      const rows = await res.json();
      if (!Array.isArray(rows) || rows.length === 0) {
        throw new Error(`sim_jobs row not found for id=${jobId}`);
      }
      return rows[0];
    },

    async updateJob(jobId, patch) {
      const res = await fetch(
        `${baseUrl}/rest/v1/sim_jobs?id=eq.${encodeURIComponent(jobId)}`,
        {
          method: "PATCH",
          headers: {
            ...headers,
            "Content-Type": "application/json",
            Prefer: "return=minimal",
          },
          body: JSON.stringify(patch),
        }
      );
      if (!res.ok) {
        throw new Error(`Supabase updateJob failed: HTTP ${res.status}`);
      }
    },

    async uploadArtifact(storagePath, contentBuffer, contentType = "application/json") {
      const encodedPath = storagePath
        .split("/")
        .map((seg) => encodeURIComponent(seg))
        .join("/");
      const res = await fetch(
        `${baseUrl}/storage/v1/object/${encodeURIComponent(bucket)}/${encodedPath}`,
        {
          method: "POST",
          headers: {
            ...headers,
            "Content-Type": contentType,
            "x-upsert": "true",
          },
          body: contentBuffer,
        }
      );
      if (!res.ok) {
        throw new Error(`Supabase uploadArtifact failed (${storagePath}): HTTP ${res.status}`);
      }
      return storagePath;
    },
  };
}

function normalizeConfig(rawConfig) {
  const cfg = rawConfig && typeof rawConfig === "object" ? rawConfig : {};
  const seats = Array.isArray(cfg.seats) ? cfg.seats : [];
  if (seats.length !== 4) {
    throw new Error(`config_json.seats must contain exactly 4 seats (got ${seats.length})`);
  }

  const games = Math.max(1, Math.min(50, Math.floor(Number(cfg.games) || 1)));
  const bracket = Math.max(1, Math.min(5, Math.floor(Number(cfg.bracket) || 2)));
  const timeoutSec = Math.max(30, Math.min(600, Math.floor(Number(cfg.timeoutSec) || 180)));
  const format = ALLOWED_FORMATS.has(String(cfg.format || "commander").toLowerCase())
    ? String(cfg.format || "commander").toLowerCase()
    : "commander";
  const rotateSeats = Boolean(cfg.rotateSeats) && games >= 4;
  const seed =
    cfg.seed !== null && cfg.seed !== undefined && cfg.seed !== ""
      ? Math.floor(Number(cfg.seed))
      : null;
  const replayGameIndex = Math.max(1, Math.floor(Number(cfg.replayGameIndex) || 1));
  const saveRawLog = Boolean(cfg.saveRawLog);
  const useKnowledge = cfg.useKnowledge !== false;

  return {
    batchName: sanitizeSlug(cfg.batchName, "cloud_batch"),
    format,
    games,
    bracket,
    timeoutSec,
    rotateSeats,
    seed: Number.isFinite(seed) ? seed : null,
    replayGameIndex,
    saveRawLog,
    useKnowledge,
    seats: seats.map((s, idx) => ({
      seat: idx + 1,
      bot: sanitizeSlug(s?.bot || DEFAULT_BOTS[idx], DEFAULT_BOTS[idx]),
      name: String(s?.name || DEFAULT_NAMES[idx]).trim().slice(0, 24) || DEFAULT_NAMES[idx],
      presetFile: s?.presetFile ? path.basename(String(s.presetFile)) : null,
      deckContent: typeof s?.deckContent === "string" ? s.deckContent : null,
      deckFileName: sanitizeSlug(s?.deckFileName || `seat_${idx + 1}`, `seat_${idx + 1}`),
      knowledge:
        s?.knowledge && typeof s.knowledge === "object"
          ? s.knowledge
          : null,
    })),
    profilesOverride:
      cfg.profilesOverride && typeof cfg.profilesOverride === "object"
        ? cfg.profilesOverride
        : null,
  };
}

function prepareWorkDir(jobId, config) {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), `mtgcmdbot-${sanitizeSlug(jobId)}-`));
  const decksDir = path.join(workDir, "decks");
  const profilesDir = path.join(workDir, "profiles");
  const logsDir = path.join(workDir, "logs");
  const reportsDir = path.join(workDir, "reports");
  fs.mkdirSync(decksDir, { recursive: true });
  fs.mkdirSync(profilesDir, { recursive: true });
  fs.mkdirSync(logsDir, { recursive: true });
  fs.mkdirSync(reportsDir, { recursive: true });

  // Copy default bot profiles, then apply any job-level overrides
  const srcProfilesDir = path.join(REPO_ROOT, "profiles");
  if (fs.existsSync(srcProfilesDir)) {
    for (const f of fs.readdirSync(srcProfilesDir)) {
      if (f.endsWith(".json")) {
        fs.copyFileSync(path.join(srcProfilesDir, f), path.join(profilesDir, f));
      }
    }
  }
  if (config.profilesOverride) {
    for (const [id, data] of Object.entries(config.profilesOverride)) {
      const safeId = sanitizeSlug(id, "");
      if (!safeId || !data || typeof data !== "object") continue;
      fs.writeFileSync(path.join(profilesDir, `${safeId}.json`), JSON.stringify(data, null, 2), "utf8");
    }
  }

  // Phase B: Materialize per-seat profile JSON with learned commanderThreatBias & deckParams
  // Keeps original persona `id` so batch reports and stats aggregate cleanly by base personality.
  const seatBotSpecs = [];
  for (const seat of config.seats) {
    const k = config.useKnowledge ? seat.knowledge : null;
    const hasCmdBias =
      k &&
      k.commanderThreatBias &&
      typeof k.commanderThreatBias === "object" &&
      Object.keys(k.commanderThreatBias).length > 0;
    const hasDeckParams =
      k && k.deckParams && typeof k.deckParams === "object" && Object.keys(k.deckParams).length > 0;

    if (!hasCmdBias && !hasDeckParams) {
      seatBotSpecs.push(seat.bot);
      continue;
    }

    const basePath = path.join(profilesDir, `${seat.bot}.json`);
    let baseObj = { id: seat.bot };
    if (fs.existsSync(basePath)) {
      try {
        baseObj = JSON.parse(fs.readFileSync(basePath, "utf8"));
      } catch {
        baseObj = { id: seat.bot };
      }
    }

    const merged = {
      ...baseObj,
      id: baseObj.id || seat.bot,
      ...(hasCmdBias ? { commanderThreatBias: k.commanderThreatBias } : {}),
      ...(hasDeckParams ? { deckParams: k.deckParams } : {}),
    };
    const specName = `seat${seat.seat}_${seat.bot}`;
    fs.writeFileSync(path.join(profilesDir, `${specName}.json`), JSON.stringify(merged, null, 2), "utf8");
    seatBotSpecs.push(specName);
  }

  // Materialize each seat's .dck file inside temp workDir (never logged to stdout)
  const deckFiles = [];
  for (const seat of config.seats) {
    let targetFile = "";
    if (seat.deckContent && seat.deckContent.trim().length > 0) {
      targetFile = `seat${seat.seat}_${seat.deckFileName}.dck`;
      fs.writeFileSync(path.join(decksDir, targetFile), seat.deckContent, "utf8");
    } else if (seat.presetFile) {
      const presetSrc = path.join(REPO_ROOT, "decks", seat.presetFile);
      if (!fs.existsSync(presetSrc)) {
        throw new Error(`Preset deck not found for seat ${seat.seat}`);
      }
      targetFile = seat.presetFile;
      fs.copyFileSync(presetSrc, path.join(decksDir, targetFile));
    } else {
      throw new Error(`Seat ${seat.seat} is missing both deckContent and presetFile`);
    }
    deckFiles.push(targetFile);
  }

  return { workDir, decksDir, profilesDir, logsDir, reportsDir, deckFiles, seatBotSpecs };
}

function rotateArray(arr, offset) {
  const n = arr.length;
  const out = [];
  for (let i = 0; i < n; i++) out.push(arr[(i + offset) % n]);
  return out;
}

function runForgeBatch({
  javaExe,
  jarPath,
  guiDir,
  decksDir,
  profilesDir,
  decks,
  bots,
  names,
  games,
  format,
  timeoutSec,
  seed,
  logFile,
  jsonLogFile,
}) {
  const args = [
    `-Xmx${process.env.FORGE_XMX || "4096m"}`,
    "-Dio.netty.tryReflectionSetAccessible=true",
    "-Dfile.encoding=UTF-8",
    "--add-opens", "java.base/java.util=ALL-UNNAMED",
    "--add-opens", "java.base/java.lang=ALL-UNNAMED",
    "--add-opens", "java.base/java.lang.reflect=ALL-UNNAMED",
    "--add-opens", "java.base/java.text=ALL-UNNAMED",
    "--add-opens", "java.base/java.nio=ALL-UNNAMED",
    "--add-opens", "java.base/java.math=ALL-UNNAMED",
    "--add-opens", "java.base/java.util.concurrent=ALL-UNNAMED",
    "--add-opens", "java.base/java.net=ALL-UNNAMED",
    "--add-opens", "java.desktop/java.beans=ALL-UNNAMED",
    "--add-opens", "java.desktop/javax.swing=ALL-UNNAMED",
    "--add-opens", "java.desktop/java.awt=ALL-UNNAMED",
    "-jar", jarPath,
    "sim",
    "-d", ...decks,
    "-D", decksDir,
    "-f", format,
    "-n", String(games),
    "-c", String(timeoutSec),
    "-P", profilesDir,
    "-b", ...bots,
    "-N", ...names,
    "-J", jsonLogFile,
  ];
  if (seed !== null) {
    args.push("-s", String(seed));
  }

  return new Promise((resolve, reject) => {
    const outStream = fs.createWriteStream(logFile);
    const errStream = fs.createWriteStream(`${logFile}.stderr.log`);
    const child = spawn(javaExe, args, { cwd: guiDir, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.pipe(outStream);
    child.stderr.pipe(errStream);
    child.on("error", (err) => {
      outStream.end();
      errStream.end();
      reject(err);
    });
    child.on("close", (code) => {
      outStream.end();
      errStream.end();
      if (code !== 0) {
        reject(new Error(`Forge simulation exited with code ${code}`));
      } else {
        resolve();
      }
    });
  });
}

function contentTypeFor(fileName) {
  if (fileName.endsWith(".json")) return "application/json; charset=utf-8";
  if (fileName.endsWith(".md")) return "text/markdown; charset=utf-8";
  if (fileName.endsWith(".txt")) return "text/plain; charset=utf-8";
  return "application/octet-stream";
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const bucket = process.env.SIM_STORAGE_BUCKET || "sim-artifacts";

  let sb = null;
  let jobRow = null;

  if (opts.dryRun) {
    if (!opts.input) {
      throw new Error("--dry-run requires --input <job.json>");
    }
    jobRow = JSON.parse(fs.readFileSync(path.resolve(opts.input), "utf8"));
  } else {
    if (!supabaseUrl || !serviceKey || !opts.jobId) {
      throw new Error("Missing required env vars: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SIM_JOB_ID");
    }
    sb = createSupabaseClient({ url: supabaseUrl, serviceRoleKey: serviceKey, bucket });
    jobRow = await sb.getJob(opts.jobId);
  }

  const jobId = String(jobRow.id || opts.jobId || "dryrun");
  const userId = sanitizeSlug(jobRow.user_id || "local", "local");
  const config = normalizeConfig(jobRow.config_json || jobRow.config);
  const startedAt = new Date().toISOString();

  logInfo(`Starting job=${jobId} format=${config.format} games=${config.games} bracket=${config.bracket} rotate=${config.rotateSeats}`);

  let workDir = null;
  const createdReplayFiles = [];

  try {
    if (sb) {
      await sb.updateJob(jobId, {
        status: "running",
        progress_done: 0,
        progress_total: config.games,
        started_at: startedAt,
        error_message: null,
      });
    }

    const prepared = prepareWorkDir(jobId, config);
    workDir = prepared.workDir;
    const { decksDir, profilesDir, logsDir, reportsDir, deckFiles, seatBotSpecs } = prepared;

    // 1. Run Forge simulation(s) (or reuse --raw-log during --dry-run --skip-sim)
    const jsonLogFiles = [];
    if (opts.skipSim && opts.rawLog) {
      const src = path.resolve(opts.rawLog);
      const dst = path.join(logsDir, "batch.json");
      fs.copyFileSync(src, dst);
      jsonLogFiles.push(dst);
      logInfo(`Skipped Forge sim (reusing supplied raw log)`);
    } else {
      const javaExe = findJavaExe();
      const jarPath = findForgeJar();
      const guiDir = findForgeGuiDir();
      const bots = seatBotSpecs;
      const names = config.seats.map((s) => s.name);

      if (config.rotateSeats) {
        const base = Math.floor(config.games / 4);
        const rem = config.games % 4;
        let done = 0;
        for (let rot = 0; rot < 4; rot++) {
          const gCount = base + (rot < rem ? 1 : 0);
          if (gCount <= 0) continue;
          const t0 = Date.now();
          const logFile = path.join(logsDir, `rot${rot}.log`);
          const jsonFile = path.join(logsDir, `rot${rot}.json`);
          await runForgeBatch({
            javaExe,
            jarPath,
            guiDir,
            decksDir,
            profilesDir,
            decks: rotateArray(deckFiles, rot),
            bots: rotateArray(bots, rot),
            names: rotateArray(names, rot),
            games: gCount,
            format: config.format,
            timeoutSec: config.timeoutSec,
            seed: config.seed !== null ? config.seed + rot * 1000 : null,
            logFile,
            jsonLogFile: jsonFile,
          });
          jsonLogFiles.push(jsonFile);
          done += gCount;
          logInfo(`Rotation ${rot + 1}/4 finished (${done}/${config.games} games, ${Math.round((Date.now() - t0) / 1000)}s)`);
          if (sb) {
            await sb.updateJob(jobId, { progress_done: done });
          }
        }
      } else {
        const t0 = Date.now();
        const logFile = path.join(logsDir, "batch.log");
        const jsonFile = path.join(logsDir, "batch.json");
        await runForgeBatch({
          javaExe,
          jarPath,
          guiDir,
          decksDir,
          profilesDir,
          decks: deckFiles,
          bots,
          names,
          games: config.games,
          format: config.format,
          timeoutSec: config.timeoutSec,
          seed: config.seed,
          logFile,
          jsonLogFile: jsonFile,
        });
        jsonLogFiles.push(jsonFile);
        logInfo(`Simulation finished (${config.games}/${config.games} games, ${Math.round((Date.now() - t0) / 1000)}s)`);
        if (sb) {
          await sb.updateJob(jobId, { progress_done: config.games });
        }
      }
    }

    // 2. Analyze batch -> summary.json / report.md / prompts
    execFileSync(
      process.execPath,
      [
        path.join(REPO_ROOT, "scripts", "analyze_batch.mjs"),
        "--bracket", String(config.bracket),
        "--out", reportsDir,
        ...jsonLogFiles,
      ],
      { stdio: "ignore" }
    );
    const summaryPath = path.join(reportsDir, "summary.json");
    const summary = JSON.parse(fs.readFileSync(summaryPath, "utf8"));
    logInfo(`Analysis complete: bracket=${config.bracket} verdict=${summary.scorecard?.verdict} score=${summary.scorecard?.overallScore}`);

    // 3. Generate spectator replay JSON for representative game (first log, specified gameIndex)
    const replayId = `job_${sanitizeSlug(jobId).slice(0, 12)}_g${config.replayGameIndex}`;
    const replaysDir = path.join(REPO_ROOT, "viewer", "replays");
    const localReplayPath = path.join(replaysDir, `${replayId}.json`);
    const localPromptPath = path.join(replaysDir, `${replayId}_llm_prompt.md`);
    execFileSync(
      process.execPath,
      [
        path.join(REPO_ROOT, "scripts", "generate_spectator.mjs"),
        jsonLogFiles[0],
        "--game", String(config.replayGameIndex),
        "--name", replayId,
      ],
      { stdio: "ignore" }
    );
    createdReplayFiles.push(localReplayPath, localPromptPath);

    // 4. Upload artifacts (or write to --out in dry-run)
    const prefix = `${userId}/${sanitizeSlug(jobId)}`;
    const uploadedPaths = [];
    const replayStoragePaths = [];

    if (sb) {
      for (const fname of fs.readdirSync(reportsDir)) {
        const fpath = path.join(reportsDir, fname);
        if (!fs.statSync(fpath).isFile()) continue;
        const safeName = toSafeStorageFileName(fname);
        const storagePath = `${prefix}/reports/${safeName}`;
        await sb.uploadArtifact(storagePath, fs.readFileSync(fpath), contentTypeFor(fname));
        uploadedPaths.push(storagePath);
      }

      if (fs.existsSync(localReplayPath)) {
        const rPath = `${prefix}/replays/${replayId}.json`;
        await sb.uploadArtifact(rPath, fs.readFileSync(localReplayPath), "application/json; charset=utf-8");
        replayStoragePaths.push(rPath);
        uploadedPaths.push(rPath);
      }
      if (fs.existsSync(localPromptPath)) {
        const pPath = `${prefix}/replays/${replayId}_llm_prompt.md`;
        await sb.uploadArtifact(pPath, fs.readFileSync(localPromptPath), "text/markdown; charset=utf-8");
        uploadedPaths.push(pPath);
      }

      if (config.saveRawLog) {
        for (const jf of jsonLogFiles) {
          const rLogPath = `${prefix}/raw/${path.basename(jf)}`;
          await sb.uploadArtifact(rLogPath, fs.readFileSync(jf), "application/json; charset=utf-8");
          uploadedPaths.push(rLogPath);
        }
      }

      const m = summary.scorecard?.metrics || {};
      const compactSummary = {
        totalGames: summary.meta?.totalGames ?? config.games,
        bracket: config.bracket,
        bracketName: summary.meta?.bracketName ?? null,
        verdict: summary.scorecard?.verdict ?? null,
        overallScore: summary.scorecard?.overallScore ?? null,
        avgEndRound: m.avgRounds ?? null,
        medianEndRound: m.medianRounds ?? null,
        drawRate: m.drawRate ?? null,
      };

      await sb.updateJob(jobId, {
        status: "completed",
        progress_done: config.games,
        progress_total: config.games,
        summary_json: compactSummary,
        report_path: `${prefix}/reports/summary.json`,
        replay_paths: replayStoragePaths,
        finished_at: new Date().toISOString(),
      });
      logInfo(`Uploaded ${uploadedPaths.length} artifact(s) and marked job completed.`);
    } else {
      const targetOut = opts.outDir ? path.resolve(opts.outDir) : path.join(REPO_ROOT, "tmp_cloud_job");
      fs.mkdirSync(targetOut, { recursive: true });
      fs.cpSync(reportsDir, path.join(targetOut, "reports"), { recursive: true });
      fs.mkdirSync(path.join(targetOut, "replays"), { recursive: true });
      if (fs.existsSync(localReplayPath)) {
        fs.copyFileSync(localReplayPath, path.join(targetOut, "replays", `${replayId}.json`));
      }
      logInfo(`Dry-run artifacts written to ${targetOut}`);
    }
  } catch (err) {
    const safeMsg = sanitizeErrorMessage(err);
    logInfo(`Job failed: ${safeMsg}`);
    if (sb) {
      try {
        await sb.updateJob(jobId, {
          status: "failed",
          error_message: safeMsg,
          finished_at: new Date().toISOString(),
        });
      } catch (updateErr) {
        logInfo(`Failed to update failure status: ${sanitizeErrorMessage(updateErr)}`);
      }
    }
    process.exitCode = 1;
  } finally {
    // Clean up temporary files & generated replay inside repo working tree
    if (workDir && fs.existsSync(workDir)) {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
    for (const f of createdReplayFiles) {
      if (fs.existsSync(f)) {
        fs.rmSync(f, { force: true });
      }
    }
  }
}

main();
