#!/usr/bin/env node
/**
 * MtgCmdBot Studio Server (Local HTTP + REST API)
 *
 * Serves the 5-tab Studio UI (Setup & Run, Decks, Bot Profiles, Analytics, Spectator)
 * and provides clean JSON APIs designed to be portable to Supabase + GitHub Actions later.
 *
 * Usage:
 *   node scripts/start_viewer.mjs [--port 4173]
 */

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");
const VIEWER_DIR = path.join(REPO_ROOT, "viewer");
const REPLAYS_DIR = path.join(VIEWER_DIR, "replays");
const DECKS_DIR = path.join(REPO_ROOT, "decks");
const PROFILES_DIR = path.join(REPO_ROOT, "profiles");
const HISTORY_DIR = path.join(PROFILES_DIR, "history");
const LOGS_DIR = path.join(REPO_ROOT, "logs");
const REPORTS_DIR = path.join(REPO_ROOT, "reports");
const CONFIG_DIR = path.join(REPO_ROOT, "config");
const CARDS_FOLDER_DIR = path.join(REPO_ROOT, "forge", "forge-gui", "res", "cardsfolder");
const JA_CARD_NAMES_PATH = path.join(REPO_ROOT, "forge", "forge-gui", "res", "languages", "cardnames-ja-JP.txt");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

const BASIC_LANDS = new Set([
  "Plains",
  "Island",
  "Swamp",
  "Mountain",
  "Forest",
  "Wastes",
  "Snow-Covered Plains",
  "Snow-Covered Island",
  "Snow-Covered Swamp",
  "Snow-Covered Mountain",
  "Snow-Covered Forest",
  "Snow-Covered Wastes",
]);

const PERSONALITY_KEYS = new Set([
  "aggression",
  "stealth",
  "vengefulness",
  "cooperation",
  "randomness",
]);

let port = 4173;
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  if ((args[i] === "--port" || args[i] === "-p") && args[i + 1]) {
    port = Number(args[++i]);
  }
}

// Lazy-built set of normalized Forge card filenames for fast deck import validation
let forgeCardKeySet = null;
function normalizeCardKey(name) {
  return String(name || "")
    .toLowerCase()
    .replace(/\/\/.*$/, "")
    .replace(/['’",.!?:;-]/g, "")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function getForgeCardKeySet() {
  if (forgeCardKeySet) return forgeCardKeySet;
  const set = new Set();
  if (fs.existsSync(CARDS_FOLDER_DIR)) {
    for (const entry of fs.readdirSync(CARDS_FOLDER_DIR, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const subDir = path.join(CARDS_FOLDER_DIR, entry.name);
      for (const file of fs.readdirSync(subDir)) {
        if (!file.endsWith(".txt")) continue;
        const base = file.slice(0, -4).toLowerCase();
        set.add(base);
        set.add(base.replace(/_/g, ""));
      }
    }
  }
  forgeCardKeySet = set;
  return set;
}

// Lazy-loaded English -> Japanese card name & oracle text dictionaries from Forge's bundled language file
let jaCardNamesJson = null;
let jaCardOracleMap = null;
function ensureJaDictionaries() {
  if (jaCardNamesJson && jaCardOracleMap) return;
  const nameMap = {};
  const oracleMap = {};
  if (fs.existsSync(JA_CARD_NAMES_PATH)) {
    const lines = fs.readFileSync(JA_CARD_NAMES_PATH, "utf8").split(/\r?\n/);
    for (const line of lines) {
      if (!line) continue;
      const parts = line.split("|");
      if (parts.length < 2) continue;
      const en = parts[0].trim();
      const ja = parts[1].trim();
      const type = (parts[2] || "").trim();
      const text = (parts[3] || "").replace(/\\n/g, "\n").trim();
      if (!en) continue;
      const key = en.toLowerCase();
      if (ja && en !== ja) {
        nameMap[key] = ja;
      }
      oracleMap[key] = { ja: ja || en, type, text };
    }
  }
  jaCardNamesJson = JSON.stringify(nameMap);
  jaCardOracleMap = oracleMap;
}

function getJaCardNamesJson() {
  ensureJaDictionaries();
  return jaCardNamesJson;
}

function lookupJaOracleBatch(names) {
  ensureJaDictionaries();
  const result = {};
  for (const raw of names || []) {
    const clean = String(raw || "").trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (jaCardOracleMap[key]) {
      result[key] = jaCardOracleMap[key];
    } else if (clean.includes(" // ")) {
      const fk = clean.split(" // ")[0].trim().toLowerCase();
      if (jaCardOracleMap[fk]) result[fk] = jaCardOracleMap[fk];
    }
  }
  return result;
}

function cardExistsInForge(cardName) {
  const set = getForgeCardKeySet();
  if (set.size === 0) return true; // skip check if cardsfolder unavailable
  const key = normalizeCardKey(cardName);
  return set.has(key) || set.has(key.replace(/_/g, ""));
}

function loadGameChangersSet() {
  const p = path.join(CONFIG_DIR, "brackets.json");
  if (!fs.existsSync(p)) return new Set();
  try {
    const data = JSON.parse(fs.readFileSync(p, "utf8"));
    return new Set((data.gameChangersWatchlist || []).map((c) => c.toLowerCase()));
  } catch {
    return new Set();
  }
}

function parseDckFile(fullPath, gameChangersSet) {
  const fileName = path.basename(fullPath);
  const lines = fs.readFileSync(fullPath, "utf8").split(/\r?\n/);
  let section = "";
  let name = fileName.replace(/\.dck$/i, "");
  const commanders = [];
  let totalCards = 0;
  let basicLandCount = 0;
  let nonBasicLandEst = 0;
  const gameChangers = [];

  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    if (line.startsWith("[") && line.endsWith("]")) {
      section = line.slice(1, -1).toLowerCase();
      continue;
    }
    if (section === "metadata") {
      if (line.startsWith("Name=")) name = line.slice(5).trim();
      continue;
    }
    if (section === "commander" || section === "main") {
      const m = line.match(/^(\d+)\s+([^|]+)/);
      if (!m) continue;
      const cnt = Number(m[1]);
      const cardName = m[2].trim();
      totalCards += cnt;
      if (section === "commander") commanders.push(cardName);
      if (BASIC_LANDS.has(cardName)) {
        basicLandCount += cnt;
      } else if (
        /(Tower|Beacon|Path|Gate|Temple|Sanctuary|Citadel|Wilds|Expanse|Foothills|Mire|Vista|Passage|Caverns|Quarry|Orchard|Keep|Castle|Grove|Bazaar|Reliquary|Myriad|War Room|Blighted|Barrens|Lair|Haven|Falls|Glade|Marsh|Plaza|Bridge|Campus|Archway)/i.test(
          cardName
        )
      ) {
        nonBasicLandEst += cnt;
      }
      if (gameChangersSet.has(cardName.toLowerCase())) {
        gameChangers.push(cardName);
      }
    }
  }

  return {
    fileName,
    name,
    commander: commanders.join(" / "),
    totalCards,
    estimatedLands: basicLandCount + nonBasicLandEst,
    gameChangers: [...new Set(gameChangers)],
  };
}

function listDecks() {
  if (!fs.existsSync(DECKS_DIR)) return [];
  const gc = loadGameChangersSet();
  const list = [];
  for (const file of fs.readdirSync(DECKS_DIR)) {
    if (!file.toLowerCase().endsWith(".dck")) continue;
    try {
      list.push(parseDckFile(path.join(DECKS_DIR, file), gc));
    } catch {
      // skip
    }
  }
  list.sort((a, b) => a.fileName.localeCompare(b.fileName));
  return list;
}

/**
 * Parses plain text (Moxfield / Archidekt / MTG Vault / Forge .dck) into Forge .dck format
 * and validates card count + card existence in Forge's cardsfolder.
 */
function parseAndValidateDeckImport({ fileName, name, commander, rawText }) {
  const lines = String(rawText || "").split(/\r?\n/);
  const commanders = [];
  const mainCards = [];
  let section = "main";
  let detectedName = name ? String(name).trim() : "";

  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || line.startsWith("//")) continue;
    if (/^\[metadata\]$/i.test(line)) {
      section = "metadata";
      continue;
    }
    if (/^\[commander\]$|^commander:?$/i.test(line)) {
      section = "commander";
      continue;
    }
    if (/^\[main\]$|^deck:?$|^mainboard:?$/i.test(line)) {
      section = "main";
      continue;
    }
    if (/^\[sideboard\]$|^sideboard:?$|^maybeboard:?$/i.test(line)) {
      section = "ignore";
      continue;
    }
    if (section === "ignore") continue;
    if (section === "metadata") {
      if (line.startsWith("Name=") && !detectedName) detectedName = line.slice(5).trim();
      continue;
    }

    // Match formats like:
    //   1 Sol Ring
    //   1x Sol Ring (CMM) 123 *F*
    //   1 Sol Ring|CMM|1
    const m = line.match(/^(\d+)x?\s+(.+)$/i);
    if (!m) continue;
    const count = Number(m[1]);
    let rest = m[2].trim();
    // Strip Forge |SET|NUM, Moxfield (SET) 123, foil markers, tags
    rest = rest
      .replace(/\|.*$/, "")
      .replace(/\s+\([A-Z0-9]{2,6}\)\s*\S*.*$/i, "")
      .replace(/\s+\*[^*]+\*.*$/, "")
      .replace(/\s+#.*$/, "")
      .trim();
    // For DFC "Front // Back", check if full split exists, else use front face
    if (rest.includes(" // ") && !cardExistsInForge(rest)) {
      const front = rest.split(" // ")[0].trim();
      if (cardExistsInForge(front)) {
        rest = front;
      }
    }
    if (!rest) continue;

    if (section === "commander") {
      commanders.push({ count, cardName: rest });
    } else {
      mainCards.push({ count, cardName: rest });
    }
  }

  // If commander was explicitly passed in form and not in [Commander] section
  if (commander && String(commander).trim() && commanders.length === 0) {
    const cmdName = String(commander).trim();
    commanders.push({ count: 1, cardName: cmdName });
    // Remove 1 copy from mainCards if user pasted full 100-card list including commander
    const idx = mainCards.findIndex((c) => c.cardName.toLowerCase() === cmdName.toLowerCase());
    if (idx >= 0) {
      if (mainCards[idx].count > 1) mainCards[idx].count -= 1;
      else mainCards.splice(idx, 1);
    }
  }

  const commanderCount = commanders.reduce((s, c) => s + c.count, 0);
  const mainCount = mainCards.reduce((s, c) => s + c.count, 0);
  const totalCards = commanderCount + mainCount;

  const missingCards = [];
  const gcSet = loadGameChangersSet();
  const gameChangers = [];
  for (const entry of [...commanders, ...mainCards]) {
    if (!cardExistsInForge(entry.cardName)) {
      missingCards.push(entry.cardName);
    }
    if (gcSet.has(entry.cardName.toLowerCase())) {
      gameChangers.push(entry.cardName);
    }
  }

  const safeBase = String(fileName || detectedName || "custom_deck")
    .trim()
    .replace(/\.dck$/i, "")
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "") || "custom_deck";
  const finalFileName = `${safeBase}.dck`;
  const finalName = detectedName || safeBase;

  const dckLines = [
    "[metadata]",
    `Name=${finalName}`,
    "[Commander]",
    ...commanders.map((c) => `${c.count} ${c.cardName}`),
    "[Main]",
    ...mainCards.map((c) => `${c.count} ${c.cardName}`),
    "",
  ];

  const warnings = [];
  if (commanderCount === 0) warnings.push("統率者（[Commander]）が指定されていません。");
  if (totalCards !== 100) warnings.push(`合計枚数が ${totalCards} 枚です（統率者戦は100枚が標準です）。`);
  if (missingCards.length > 0) {
    warnings.push(`Forge カードDBに一致しないカードが ${missingCards.length} 件あります。`);
  }
  if (gameChangers.length > 0) {
    warnings.push(`ブラケット2非推奨の Game Changers を含みます: ${[...new Set(gameChangers)].join(", ")}`);
  }

  return {
    fileName: finalFileName,
    name: finalName,
    commander: commanders.map((c) => c.cardName).join(" / "),
    commanderCount,
    mainCount,
    totalCards,
    missingCards: [...new Set(missingCards)],
    gameChangers: [...new Set(gameChangers)],
    warnings,
    valid: commanderCount >= 1 && missingCards.length === 0,
    dckContent: dckLines.join("\n"),
  };
}

function listProfiles() {
  if (!fs.existsSync(PROFILES_DIR)) return { profiles: [], history: [] };
  const profiles = [];
  for (const file of fs.readdirSync(PROFILES_DIR)) {
    if (!file.toLowerCase().endsWith(".json")) continue;
    try {
      const data = JSON.parse(fs.readFileSync(path.join(PROFILES_DIR, file), "utf8"));
      profiles.push({ fileName: file, ...data });
    } catch {
      // skip
    }
  }
  profiles.sort((a, b) => (a.id || "").localeCompare(b.id || ""));

  const history = [];
  if (fs.existsSync(HISTORY_DIR)) {
    for (const entry of fs.readdirSync(HISTORY_DIR, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        history.push(entry.name);
      }
    }
  }
  history.sort().reverse();
  return { profiles, history };
}

function timestampSlug() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function backupProfiles(slug) {
  const backupDir = path.join(HISTORY_DIR, slug);
  fs.mkdirSync(backupDir, { recursive: true });
  for (const file of fs.readdirSync(PROFILES_DIR)) {
    if (!file.toLowerCase().endsWith(".json")) continue;
    fs.copyFileSync(path.join(PROFILES_DIR, file), path.join(backupDir, file));
  }
  return backupDir;
}

function clamp01(v) {
  return Math.round(Math.max(0.0, Math.min(1.0, Number(v))) * 100) / 100;
}

function updateProfile(profileId, body) {
  const safeId = String(profileId || "").replace(/[^a-zA-Z0-9_-]/g, "");
  const profilePath = path.join(PROFILES_DIR, `${safeId}.json`);
  if (!fs.existsSync(profilePath)) {
    throw new Error(`Profile not found: ${safeId}`);
  }
  const current = JSON.parse(fs.readFileSync(profilePath, "utf8"));
  const diffs = [];

  if (typeof body.name === "string" && body.name.trim()) current.name = body.name.trim();
  if (typeof body.description === "string") current.description = body.description.trim();
  if (typeof body.baseForgeProfile === "string" && body.baseForgeProfile.trim()) {
    current.baseForgeProfile = body.baseForgeProfile.trim();
  }
  if (body.personality && typeof body.personality === "object") {
    current.personality = current.personality || {};
    for (const [k, v] of Object.entries(body.personality)) {
      if (!PERSONALITY_KEYS.has(k)) continue;
      const next = clamp01(v);
      if (current.personality[k] !== next) {
        diffs.push({ section: "personality", key: k, from: current.personality[k], to: next });
        current.personality[k] = next;
      }
    }
  }

  const slug = timestampSlug();
  backupProfiles(slug);
  fs.writeFileSync(profilePath, JSON.stringify(current, null, 2) + "\n", "utf8");
  fs.mkdirSync(HISTORY_DIR, { recursive: true });
  fs.appendFileSync(
    path.join(HISTORY_DIR, "changelog.jsonl"),
    JSON.stringify({
      appliedAt: new Date().toISOString(),
      backupSnapshot: slug,
      patchSource: "studio-ui",
      changes: [{ profileId: safeId, diffs }],
    }) + "\n",
    "utf8"
  );
  return { profile: current, backupSnapshot: slug, diffs };
}

function rollbackProfiles(snapshotName) {
  const safe = path.basename(String(snapshotName || ""));
  const snapDir = path.join(HISTORY_DIR, safe);
  if (!safe || !fs.existsSync(snapDir) || !fs.statSync(snapDir).isDirectory()) {
    throw new Error(`Snapshot not found: ${safe}`);
  }
  let count = 0;
  for (const file of fs.readdirSync(snapDir)) {
    if (!file.toLowerCase().endsWith(".json")) continue;
    fs.copyFileSync(path.join(snapDir, file), path.join(PROFILES_DIR, file));
    count++;
  }
  return { restored: count, snapshot: safe };
}

function listReports() {
  if (!fs.existsSync(REPORTS_DIR)) return [];
  const items = [];
  for (const entry of fs.readdirSync(REPORTS_DIR, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const sumPath = path.join(REPORTS_DIR, entry.name, "summary.json");
    if (!fs.existsSync(sumPath)) continue;
    try {
      const s = JSON.parse(fs.readFileSync(sumPath, "utf8"));
      items.push({
        name: entry.name,
        analyzedAt: s.meta?.analyzedAt || "",
        bracket: s.meta?.bracket || 2,
        totalGames: s.meta?.totalGames || 0,
        verdict: s.scorecard?.verdict || "-",
        overallScore: s.scorecard?.overallScore ?? 0,
      });
    } catch {
      // skip
    }
  }
  items.sort((a, b) => (b.analyzedAt || "").localeCompare(a.analyzedAt || ""));
  return items;
}

function getReportDetail(name) {
  const safe = path.basename(String(name || ""));
  const dir = path.join(REPORTS_DIR, safe);
  const sumPath = path.join(dir, "summary.json");
  if (!safe || !fs.existsSync(sumPath)) {
    throw new Error(`Report not found: ${safe}`);
  }
  const readOpt = (f) => {
    const fp = path.join(dir, f);
    return fs.existsSync(fp) ? fs.readFileSync(fp, "utf8") : "";
  };
  const summary = JSON.parse(fs.readFileSync(sumPath, "utf8"));
  const patchRaw = readOpt("bot_tuning_patch.json");
  const perDeckPrompts = {};
  for (const f of fs.readdirSync(dir)) {
    if (f.startsWith("llm_prompt_deck_") && f !== "llm_prompt_deck_tuning.md" && f.endsWith(".md")) {
      perDeckPrompts[f] = fs.readFileSync(path.join(dir, f), "utf8");
    }
  }
  return {
    name: safe,
    summary,
    tuningPatch: patchRaw ? JSON.parse(patchRaw) : null,
    botPrompt: readOpt("llm_prompt_bot_tuning.md"),
    deckPrompt: readOpt("llm_prompt_deck_tuning.md"),
    perDeckPrompts,
  };
}

function listReplays() {
  if (!fs.existsSync(REPLAYS_DIR)) return [];
  const entries = [];
  for (const file of fs.readdirSync(REPLAYS_DIR)) {
    if (!file.endsWith(".json") || file === "index.json") continue;
    try {
      const data = JSON.parse(fs.readFileSync(path.join(REPLAYS_DIR, file), "utf8"));
      if (!Array.isArray(data.rounds) || !Array.isArray(data.players)) continue;
      entries.push({
        file,
        id: data.id || file.replace(/\.json$/, ""),
        title: data.commentaryMeta?.matchTitle || file,
        commentarySource: data.commentaryMeta?.source || "unknown",
        totalRounds: data.totalRounds,
        isDraw: Boolean(data.isDraw),
        winner: data.winner?.shortName || (data.isDraw ? "DRAW" : "-"),
        winnerPersonality: data.winner?.personalityName || "",
        generatedAt: data.generatedAt,
      });
    } catch {
      // skip invalid json
    }
  }
  entries.sort((a, b) => (b.generatedAt || "").localeCompare(a.generatedAt || ""));
  return entries;
}

// Active & recent Simulation Job Runner (mirrors future Supabase sim_jobs contract)
let activeProc = null;
const jobState = {
  current: null,
  history: [],
};

function appendJobLog(job, line) {
  const clean = String(line || "").trimEnd();
  if (!clean) return;
  job.logs.push(clean);
  if (job.logs.length > 300) {
    job.logs.splice(0, job.logs.length - 300);
  }
  const rotMatch = clean.match(/^--- Rotation (\d+)\/(\d+)/);
  if (rotMatch) {
    job.progress.currentChunk = Number(rotMatch[1]);
    job.progress.totalChunks = Number(rotMatch[2]);
  }
}

/**
 * Tails the active Forge log file(s) while a job is running so progress (completedGames)
 * and per-game outcome lines appear in the Studio UI in real time.
 */
function syncJobLogFiles(job) {
  if (!job || !job.config) return;
  const safeBatch = job.config.batchName;
  const logFiles = job.config.rotateSeats
    ? [0, 1, 2, 3].map((i) => path.join(LOGS_DIR, `${safeBatch}_rot${i}.log`))
    : [path.join(LOGS_DIR, `${safeBatch}.log`)];

  if (!job._fileOffsets) job._fileOffsets = {};
  let totalCompleted = 0;

  for (const lf of logFiles) {
    if (!fs.existsSync(lf)) continue;
    let content = "";
    try {
      content = fs.readFileSync(lf, "utf8");
    } catch {
      continue;
    }
    const matches = content.match(/^Game Result: Game \d+ ended/gm);
    if (matches) totalCompleted += matches.length;

    const prevLen = job._fileOffsets[lf] || 0;
    if (content.length > prevLen) {
      const delta = content.slice(prevLen);
      job._fileOffsets[lf] = content.length;
      for (const line of delta.split(/\r?\n/)) {
        const t = line.trim();
        if (
          /^(Loaded |Stopping slow match|Game Outcome:|Match Result:|Game Result:|Structured JSON match log)/.test(t)
        ) {
          appendJobLog(job, `[Forge] ${t}`);
        }
      }
    }
  }

  if (totalCompleted > job.progress.completedGames) {
    job.progress.completedGames = totalCompleted;
  }
}

function serializeJob(job) {
  if (!job) return null;
  const { _fileOffsets, ...pub } = job;
  return pub;
}

function runNodeHelper(scriptName, scriptArgs) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(__dirname, scriptName), ...scriptArgs], {
      cwd: REPO_ROOT,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d.toString("utf8")));
    child.stderr.on("data", (d) => (err += d.toString("utf8")));
    child.on("close", (code) => {
      if (code === 0) resolve({ out, err });
      else reject(new Error(err || out || `${scriptName} exited with code ${code}`));
    });
  });
}

function startSimulationJob(config) {
  if (activeProc && jobState.current && jobState.current.status === "running") {
    throw new Error("別のシミュレーションジョブがすでに実行中です。完了または停止してから開始してください。");
  }

  const decks = Array.isArray(config.decks) && config.decks.length === 4 ? config.decks : null;
  if (!decks) throw new Error("デッキは4つ指定してください。");
  const bots = Array.isArray(config.bots) && config.bots.length === 4
    ? config.bots
    : ["cautious", "hunter", "avenger", "calm"];
  const names = Array.isArray(config.names) && config.names.length === 4
    ? config.names.map((n) => String(n || "").trim())
    : [];
  const hasCustomNames = names.some((n) => n.length > 0);
  const games = Math.max(1, Math.min(50, Number(config.games) || 1));
  const bracket = Math.max(1, Math.min(5, Number(config.bracket) || 2));
  const timeout = Math.max(30, Math.min(600, Number(config.timeout) || 180));
  const rotateSeats = Boolean(config.rotateSeats) && games >= 4;
  const autoReplay = config.autoReplay !== false;
  const seed = config.seed !== "" && config.seed != null ? Number(config.seed) : null;
  const safeBatch = String(config.batchName || `studio_${timestampSlug()}`)
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "") || `studio_${timestampSlug()}`;

  const job = {
    id: safeBatch,
    status: "running",
    startedAt: new Date().toISOString(),
    finishedAt: null,
    config: { batchName: safeBatch, decks, bots, names, games, bracket, timeout, seed, rotateSeats, autoReplay },
    progress: {
      completedGames: 0,
      totalGames: games,
      currentChunk: 1,
      totalChunks: rotateSeats ? 4 : 1,
    },
    logs: [],
    result: null,
    error: null,
    _fileOffsets: {},
  };
  jobState.current = job;

  const psQuote = (s) => `'${String(s).replace(/'/g, "''")}'`;
  const cmdParts = [
    `& ${psQuote(path.join(__dirname, "run_batch.ps1"))}`,
    `-Decks @(${decks.map(psQuote).join(",")})`,
    `-Bots @(${bots.map(psQuote).join(",")})`,
    `-Games ${games}`,
    `-Bracket ${bracket}`,
    `-Timeout ${timeout}`,
    `-BatchName ${psQuote(safeBatch)}`,
  ];
  if (hasCustomNames) {
    cmdParts.push(`-Names @(${names.map(psQuote).join(",")})`);
  }
  if (seed != null && !Number.isNaN(seed)) cmdParts.push(`-Seed ${seed}`);
  if (rotateSeats) cmdParts.push("-RotateSeats");

  const child = spawn(
    "powershell.exe",
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", cmdParts.join(" ")],
    { cwd: REPO_ROOT, stdio: ["ignore", "pipe", "pipe"] }
  );
  activeProc = child;

  const tailTimer = setInterval(() => {
    if (job.status === "running") {
      syncJobLogFiles(job);
    } else {
      clearInterval(tailTimer);
    }
  }, 1500);

  const handleChunk = (buf) => {
    for (const line of buf.toString("utf8").split(/\r?\n/)) {
      appendJobLog(job, line);
    }
  };
  child.stdout.on("data", handleChunk);
  child.stderr.on("data", handleChunk);

  child.on("close", async (code) => {
    clearInterval(tailTimer);
    syncJobLogFiles(job);
    activeProc = null;
    if (job.status === "cancelled") {
      job.finishedAt = new Date().toISOString();
      jobState.history.unshift({ ...serializeJob(job), logs: job.logs.slice(-20) });
      return;
    }
    if (code !== 0) {
      job.status = "failed";
      job.error = `Simulation process exited with code ${code}`;
      job.finishedAt = new Date().toISOString();
      jobState.history.unshift({ ...serializeJob(job), logs: job.logs.slice(-20) });
      return;
    }

    let replayFile = null;
    if (autoReplay) {
      try {
        const candidateLog = rotateSeats
          ? path.join(LOGS_DIR, `${safeBatch}_rot0.json`)
          : path.join(LOGS_DIR, `${safeBatch}.json`);
        if (fs.existsSync(candidateLog)) {
          const replayName = `${safeBatch}_g1`;
          await runNodeHelper("generate_spectator.mjs", [
            candidateLog,
            "--game",
            "1",
            "--name",
            replayName,
          ]);
          replayFile = `${replayName}.json`;
          appendJobLog(job, `Auto-generated spectator replay: ${replayFile}`);
        }
      } catch (e) {
        appendJobLog(job, `Replay auto-generation skipped: ${e.message}`);
      }
    }

    job.status = "completed";
    job.finishedAt = new Date().toISOString();
    job.result = {
      reportName: safeBatch,
      replayFile,
    };
    jobState.history.unshift({ ...serializeJob(job), logs: job.logs.slice(-20) });
    if (jobState.history.length > 20) jobState.history.pop();
  });

  return serializeJob(job);
}

function stopSimulationJob() {
  if (!activeProc || !jobState.current) {
    return { stopped: false, message: "実行中のジョブはありません。" };
  }
  jobState.current.status = "cancelled";
  appendJobLog(jobState.current, "[Studio] User requested stop. Terminating process tree...");
  try {
    // Kill entire process tree on Windows so Forge java.exe also stops cleanly
    spawn("taskkill", ["/PID", String(activeProc.pid), "/T", "/F"], { stdio: "ignore" });
  } catch {
    try {
      activeProc.kill();
    } catch {
      // ignore
    }
  }
  return { stopped: true, jobId: jobState.current.id };
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk.toString("utf8");
      if (raw.length > 2 * 1024 * 1024) {
        reject(new Error("Payload too large"));
      }
    });
    req.on("end", () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (e) {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, status, data) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(data, null, 2));
}

const server = http.createServer(async (req, res) => {
  const method = req.method || "GET";
  const urlPath = decodeURIComponent((req.url || "/").split("?")[0]);

  try {
    // --- REST API ---
    if (urlPath === "/api/card-names-ja" && method === "GET") {
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "public, max-age=3600",
      });
      res.end(getJaCardNamesJson());
      return;
    }
    if (urlPath === "/api/card-oracle-ja" && method === "POST") {
      const body = await readJsonBody(req);
      return sendJson(res, 200, lookupJaOracleBatch(body.names || []));
    }

    if (urlPath === "/api/replays" && method === "GET") {
      return sendJson(res, 200, { replays: listReplays() });
    }
    if (urlPath === "/api/replays/generate" && method === "POST") {
      const body = await readJsonBody(req);
      const safeLog = path.basename(String(body.logFile || ""));
      const logPath = path.join(LOGS_DIR, safeLog);
      if (!safeLog || !fs.existsSync(logPath)) {
        return sendJson(res, 404, { error: `Log file not found: ${safeLog}` });
      }
      const gameIdx = Math.max(1, Number(body.gameIndex) || 1);
      const replayName = String(body.name || `${safeLog.replace(/\.json$/i, "")}_g${gameIdx}`).replace(
        /[^a-zA-Z0-9_-]+/g,
        "_"
      );
      const { out } = await runNodeHelper("generate_spectator.mjs", [
        logPath,
        "--game",
        String(gameIdx),
        "--name",
        replayName,
      ]);
      return sendJson(res, 200, { ok: true, replayFile: `${replayName}.json`, output: out });
    }

    if (urlPath === "/api/decks" && method === "GET") {
      return sendJson(res, 200, { decks: listDecks() });
    }
    if (urlPath === "/api/decks/import" && method === "POST") {
      const body = await readJsonBody(req);
      const parsed = parseAndValidateDeckImport(body);
      if (!body.dryRun) {
        fs.mkdirSync(DECKS_DIR, { recursive: true });
        fs.writeFileSync(path.join(DECKS_DIR, parsed.fileName), parsed.dckContent, "utf8");
      }
      return sendJson(res, 200, { saved: !body.dryRun, ...parsed });
    }

    if (urlPath === "/api/profiles" && method === "GET") {
      return sendJson(res, 200, listProfiles());
    }
    if (urlPath === "/api/profiles/rollback" && method === "POST") {
      const body = await readJsonBody(req);
      return sendJson(res, 200, rollbackProfiles(body.snapshot));
    }
    if (urlPath.startsWith("/api/profiles/") && method === "PUT") {
      const id = urlPath.slice("/api/profiles/".length);
      const body = await readJsonBody(req);
      return sendJson(res, 200, updateProfile(id, body));
    }

    if (urlPath === "/api/jobs/current" && method === "GET") {
      if (jobState.current && jobState.current.status === "running") {
        syncJobLogFiles(jobState.current);
      }
      return sendJson(res, 200, { current: serializeJob(jobState.current), history: jobState.history });
    }
    if (urlPath === "/api/jobs/start" && method === "POST") {
      const body = await readJsonBody(req);
      const job = startSimulationJob(body);
      return sendJson(res, 200, { job });
    }
    if (urlPath === "/api/jobs/stop" && method === "POST") {
      return sendJson(res, 200, stopSimulationJob());
    }

    if (urlPath === "/api/reports" && method === "GET") {
      return sendJson(res, 200, { reports: listReports() });
    }
    if (urlPath.startsWith("/api/reports/") && urlPath.endsWith("/apply-patch") && method === "POST") {
      const reportName = urlPath.slice("/api/reports/".length, -"/apply-patch".length);
      const safe = path.basename(reportName);
      const patchPath = path.join(REPORTS_DIR, safe, "bot_tuning_patch.json");
      if (!fs.existsSync(patchPath)) {
        return sendJson(res, 404, { error: "Tuning patch not found." });
      }
      const { out } = await runNodeHelper("apply_tuning.mjs", [patchPath]);
      return sendJson(res, 200, { ok: true, output: out });
    }
    if (urlPath.startsWith("/api/reports/") && method === "GET") {
      const reportName = urlPath.slice("/api/reports/".length);
      return sendJson(res, 200, getReportDetail(reportName));
    }

    // --- Static Files ---
    const relPath = urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
    const safePath = path.resolve(VIEWER_DIR, relPath);
    if (!safePath.startsWith(VIEWER_DIR) || !fs.existsSync(safePath) || fs.statSync(safePath).isDirectory()) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not Found");
      return;
    }
    const ext = path.extname(safePath).toLowerCase();
    res.writeHead(200, {
      "Content-Type": MIME[ext] || "application/octet-stream",
      "Cache-Control": "no-store",
    });
    fs.createReadStream(safePath).pipe(res);
  } catch (err) {
    sendJson(res, 400, { error: err.message || String(err) });
  }
});

server.listen(port, "127.0.0.1", () => {
  console.log(`MtgCmdBot Studio running at http://127.0.0.1:${port}`);
  console.log(`Workspace: ${REPO_ROOT}`);
});
