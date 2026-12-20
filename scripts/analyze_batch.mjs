#!/usr/bin/env node
/**
 * MtgCmdBot Phase 3: Batch Log Analyzer, Bracket Evaluator & Diagnostic Reporter
 *
 * Usage:
 *   node scripts/analyze_batch.mjs [--bracket 2] [--out reports/my_batch] logs/batch.json [logs/batch2.json ...]
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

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

function parseArgs(argv) {
  const opts = {
    bracket: 2,
    outDir: null,
    inputs: [],
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--bracket" || arg === "-b") {
      opts.bracket = Number(argv[++i]);
    } else if (arg === "--out" || arg === "-o") {
      opts.outDir = argv[++i];
    } else if (!arg.startsWith("-")) {
      opts.inputs.push(arg);
    }
  }
  return opts;
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function round(val, digits = 2) {
  const f = 10 ** digits;
  return Math.round(val * f) / f;
}

function pct(ratio) {
  return `${round(ratio * 100, 1)}%`;
}

function median(nums) {
  if (!nums.length) return 0;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

function avg(nums) {
  if (!nums.length) return 0;
  return nums.reduce((a, b) => a + b, 0) / nums.length;
}

function clamp01(val) {
  return round(Math.max(0.0, Math.min(1.0, val)), 2);
}

/**
 * Parses all .dck files in decks/ so deck analysis can inspect land counts and Game Changers.
 */
function loadDeckCatalog(decksDir, gameChangersSet, fastManaSet) {
  const catalogByName = new Map();
  if (!fs.existsSync(decksDir)) return catalogByName;

  for (const file of fs.readdirSync(decksDir)) {
    if (!file.toLowerCase().endsWith(".dck")) continue;
    const fullPath = path.join(decksDir, file);
    const lines = fs.readFileSync(fullPath, "utf8").split(/\r?\n/);

    let section = "";
    let name = file.replace(/\.dck$/i, "");
    const commanders = [];
    const mainCards = new Map();
    let totalCards = 0;
    let basicLandCount = 0;
    const foundGameChangers = [];
    const foundFastMana = [];

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      if (line.startsWith("[") && line.endsWith("]")) {
        section = line.slice(1, -1).toLowerCase();
        continue;
      }
      if (section === "metadata") {
        if (line.startsWith("Name=")) {
          name = line.slice(5).trim();
        }
        continue;
      }
      if (section === "commander" || section === "main") {
        const m = line.match(/^(\d+)\s+([^|]+)/);
        if (!m) continue;
        const count = Number(m[1]);
        const cardName = m[2].trim();
        totalCards += count;
        if (section === "commander") {
          commanders.push(cardName);
        } else {
          mainCards.set(cardName, (mainCards.get(cardName) || 0) + count);
        }
        if (BASIC_LANDS.has(cardName)) {
          basicLandCount += count;
        }
        if (gameChangersSet.has(cardName.toLowerCase())) {
          foundGameChangers.push(cardName);
        }
        if (fastManaSet.has(cardName.toLowerCase())) {
          foundFastMana.push(cardName);
        }
      }
    }

    const info = {
      fileName: file,
      name,
      commanders,
      totalCards,
      basicLandCount,
      estimatedNonBasicLands: [...mainCards.keys()].filter(
        (c) =>
          !BASIC_LANDS.has(c) &&
          /(Tower|Beacon|Path|Gate|Temple|Sanctuary|Citadel|Wilds|Expanse|Foothills|Mire|Vista|Passage|Caverns|Quarry|Orchard|Keep|Castle|Grove|Bazaar|Reliquary|Myriad|War Room|Rogue's Passage|Blighted|Cycling|Barrens|Lair|Haven|Falls|Glade|Marsh|Vortex|Plaza|Bridge|Campus|Archway|Wastes)/i.test(
            c
          )
      ).length,
      gameChangers: [...new Set(foundGameChangers)],
      permanentFastMana: [...new Set(foundFastMana)],
      cardCounts: Object.fromEntries(mainCards),
    };
    info.estimatedTotalLands = info.basicLandCount + info.estimatedNonBasicLands;
    catalogByName.set(name, info);
    catalogByName.set(file, info);
  }
  return catalogByName;
}

function loadCurrentProfiles(profilesDir) {
  const map = new Map();
  if (!fs.existsSync(profilesDir)) return map;
  for (const file of fs.readdirSync(profilesDir)) {
    if (!file.toLowerCase().endsWith(".json")) continue;
    try {
      const p = readJson(path.join(profilesDir, file));
      if (p && p.id) {
        map.set(p.id, { fileName: file, data: p });
      }
    } catch {
      // ignore malformed file
    }
  }
  return map;
}

function loadGames(inputFiles) {
  const games = [];
  const sources = [];
  for (const rawFile of inputFiles) {
    const resolved = path.resolve(rawFile);
    if (!fs.existsSync(resolved)) {
      throw new Error(`Input JSON log not found: ${resolved}`);
    }
    const batch = readJson(resolved);
    sources.push(path.basename(resolved));
    if (Array.isArray(batch.games)) {
      for (const g of batch.games) {
        games.push({
          ...g,
          _sourceFile: path.basename(resolved),
          _globalIndex: games.length + 1,
        });
      }
    }
  }
  return { games, sources };
}

function evaluateStatus(ok, warn) {
  if (ok) return "PASS";
  if (warn) return "WARN";
  return "FAIL";
}

function isEffectiveDraw(g) {
  if (g.isDraw) return true;
  if (String(g.endReason || "").toLowerCase() === "draw") return true;
  const winners = (g.players || []).filter((p) => p.won);
  return winners.length !== 1;
}

function analyzeBatch(games, bracketCfg, bracketNum, deckCatalog, currentProfiles) {
  const totalGames = games.length;
  if (totalGames === 0) {
    throw new Error("No games found in input JSON log(s).");
  }

  const normalizedGames = games.map((g) => {
    const draw = isEffectiveDraw(g);
    return {
      ...g,
      isDraw: draw,
      winner: draw ? null : g.winner,
    };
  });
  games = normalizedGames;

  const finishedGames = games.filter((g) => !g.isDraw);
  const drawGames = games.filter((g) => g.isDraw);
  const drawRate = drawGames.length / totalGames;

  const finishedRounds = finishedGames.map((g) => g.totalRounds);
  const allRounds = games.map((g) => g.totalRounds);
  const avgRounds = avg(finishedRounds.length ? finishedRounds : allRounds);
  const medianRounds = median(finishedRounds.length ? finishedRounds : allRounds);
  const minRounds = Math.min(...(finishedRounds.length ? finishedRounds : allRounds));
  const maxRounds = Math.max(...(finishedRounds.length ? finishedRounds : allRounds));

  const tooFastGames = finishedGames.filter(
    (g) => g.totalRounds <= bracketCfg.rounds.tooFastMax
  );
  const tooSlowGames = games.filter(
    (g) => g.totalRounds >= bracketCfg.rounds.tooSlowMin
  );
  const tooFastRate = tooFastGames.length / totalGames;
  const tooSlowRate = tooSlowGames.length / totalGames;

  // Per-Bot (personality.id) & Per-Deck aggregation
  const botStats = new Map();
  const deckStats = new Map();
  const seatStats = new Map();

  let gamesWithEarlyElim = 0;
  const firstElimWaitGaps = [];
  const earlyElimByBot = new Map();
  const earlyElimByDeck = new Map();
  let totalEarlyElims = 0;

  function ensureBot(p) {
    const id = p.personality?.id || "default";
    if (!botStats.has(id)) {
      botStats.set(id, {
        id,
        name: p.personality?.name || id,
        baseForgeProfile: p.personality?.baseForgeProfile || "Default",
        params: p.personality?.params || {},
        games: 0,
        wins: 0,
        draws: 0,
        survivalRounds: [],
        firstOutCount: 0,
        earlyElimCount: 0,
        totalDamageDealt: 0,
        totalDamageTaken: 0,
        commanderCasts: 0,
        decksPiloted: new Set(),
        actionCounts: {},
        reasonCounts: {},
        targetedLeaderCount: 0,
        attackTargetChoices: 0,
      });
    }
    return botStats.get(id);
  }

  function ensureDeck(p) {
    const deckName = p.deckName || p.name;
    if (!deckStats.has(deckName)) {
      const cat = deckCatalog.get(deckName) || null;
      deckStats.set(deckName, {
        deckName,
        commander: p.commander || (cat?.commanders?.join(" / ") ?? ""),
        catalog: cat,
        games: 0,
        wins: 0,
        tooFastWins: 0,
        survivalRounds: [],
        firstOutCount: 0,
        earlyElimCount: 0,
        manaScrewGames: 0,
        colorScrewGames: 0,
        landsTurn4: [],
        landsTurn5: [],
        maxLands: [],
        missedLandDropsFirst5: [],
        unplayableTurns: [],
        commanderCasts: 0,
        stuckCards: new Map(), // cardName -> { games, totalTurnsHeld, cmc, isLand }
        playedCards: new Map(), // cardName -> { plays, winPlays }
        battlefieldEndCards: new Map(), // cardName -> { appearances, winAppearances }
      });
    }
    return deckStats.get(deckName);
  }

  function ensureSeat(seat) {
    if (!seatStats.has(seat)) {
      seatStats.set(seat, { seat, games: 0, wins: 0 });
    }
    return seatStats.get(seat);
  }

  for (const g of games) {
    // Identify first eliminated player(s) in this game
    const elimTurns = g.players
      .filter((p) => p.eliminatedTurn != null)
      .map((p) => p.eliminatedTurn);
    const minElimTurn = elimTurns.length ? Math.min(...elimTurns) : null;
    if (minElimTurn != null && !g.isDraw) {
      firstElimWaitGaps.push(Math.max(0, g.totalRounds - minElimTurn));
    }

    let gameHadEarlyElim = false;
    const playerNameToBotId = new Map();

    for (const p of g.players) {
      const bs = ensureBot(p);
      const ds = ensureDeck(p);
      const ss = ensureSeat(p.seat);
      playerNameToBotId.set(p.name, bs.id);

      bs.games++;
      ds.games++;
      ss.games++;
      bs.decksPiloted.add(ds.deckName);

      if (g.isDraw) {
        bs.draws++;
      } else if (p.won) {
        bs.wins++;
        ds.wins++;
        ss.wins++;
        if (g.totalRounds <= bracketCfg.rounds.tooFastMax) {
          ds.tooFastWins++;
        }
      }

      const survived = p.eliminatedTurn != null ? p.eliminatedTurn : g.totalRounds;
      bs.survivalRounds.push(survived);
      ds.survivalRounds.push(survived);

      if (minElimTurn != null && p.eliminatedTurn === minElimTurn) {
        bs.firstOutCount++;
        ds.firstOutCount++;
      }

      if (
        p.eliminatedTurn != null &&
        p.eliminatedTurn <= bracketCfg.elimination.earlyEliminationMaxRound
      ) {
        gameHadEarlyElim = true;
        totalEarlyElims++;
        bs.earlyElimCount++;
        ds.earlyElimCount++;
        earlyElimByBot.set(bs.id, (earlyElimByBot.get(bs.id) || 0) + 1);
        earlyElimByDeck.set(ds.deckName, (earlyElimByDeck.get(ds.deckName) || 0) + 1);
      }

      const dealt = Object.values(p.damageDealtTo || {}).reduce((a, b) => a + b, 0);
      const taken = Object.values(p.damageTakenFrom || {}).reduce((a, b) => a + b, 0);
      bs.totalDamageDealt += dealt;
      bs.totalDamageTaken += taken;
      bs.commanderCasts += p.commanderCasts || 0;
      ds.commanderCasts += p.commanderCasts || 0;

      // Deck cardStats
      const cs = p.cardStats || {};
      if (cs.manaScrew) ds.manaScrewGames++;
      if (cs.colorScrew) ds.colorScrewGames++;
      if (cs.landsByPlayerTurn?.["4"] != null) ds.landsTurn4.push(cs.landsByPlayerTurn["4"]);
      if (cs.landsByPlayerTurn?.["5"] != null) ds.landsTurn5.push(cs.landsByPlayerTurn["5"]);
      if (cs.maxLandsPlayed != null) ds.maxLands.push(cs.maxLandsPlayed);
      if (cs.missedLandDropsFirst5Turns != null) {
        ds.missedLandDropsFirst5.push(cs.missedLandDropsFirst5Turns);
      }
      if (cs.unplayableTurns != null) ds.unplayableTurns.push(cs.unplayableTurns);

      // Stuck cards in hand at end (non-land)
      const seenStuckThisGame = new Set();
      for (const uhc of cs.unusedCardsInHandAtEnd || []) {
        if (uhc.isLand) continue;
        if (seenStuckThisGame.has(uhc.cardName)) continue;
        seenStuckThisGame.add(uhc.cardName);
        if (!ds.stuckCards.has(uhc.cardName)) {
          ds.stuckCards.set(uhc.cardName, {
            cardName: uhc.cardName,
            cmc: uhc.cmc,
            gamesStuck: 0,
            totalTurnsHeld: 0,
          });
        }
        const entry = ds.stuckCards.get(uhc.cardName);
        entry.gamesStuck++;
        entry.totalTurnsHeld += uhc.turnsHeld || 1;
      }

      // Played non-land cards
      const playedThisGame = new Set();
      for (const cp of cs.cardsPlayed || []) {
        if (cp.cmc === 0 && BASIC_LANDS.has(cp.cardName)) continue;
        playedThisGame.add(cp.cardName);
      }
      for (const cardName of playedThisGame) {
        if (!ds.playedCards.has(cardName)) {
          ds.playedCards.set(cardName, { cardName, gamesPlayed: 0, winGames: 0 });
        }
        const entry = ds.playedCards.get(cardName);
        entry.gamesPlayed++;
        if (p.won && !g.isDraw) entry.winGames++;
      }

      // Battlefield non-lands at end
      const bfThisGame = new Set(cs.battlefieldNonLandsAtEnd || []);
      for (const cardName of bfThisGame) {
        if (!ds.battlefieldEndCards.has(cardName)) {
          ds.battlefieldEndCards.set(cardName, {
            cardName,
            appearances: 0,
            winAppearances: 0,
          });
        }
        const entry = ds.battlefieldEndCards.get(cardName);
        entry.appearances++;
        if (p.won && !g.isDraw) entry.winAppearances++;
      }
    }

    if (gameHadEarlyElim) {
      gamesWithEarlyElim++;
    }

    // Aggregate decision rationales per Bot
    for (const d of g.decisions || []) {
      const botId = d.actorPersonality || playerNameToBotId.get(d.actor);
      if (!botId || !botStats.has(botId)) continue;
      const bs = botStats.get(botId);
      bs.actionCounts[d.actionType] = (bs.actionCounts[d.actionType] || 0) + 1;
      if (
        d.actionType === "CHOOSE_ATTACK_TARGET" ||
        d.actionType === "ADJUST_AGGRESSION" ||
        d.actionType === "SPARE_ALLY_COOPERATION" ||
        d.actionType === "HOLD_BACK_STEALTH"
      ) {
        bs.reasonCounts[d.reason] = (bs.reasonCounts[d.reason] || 0) + 1;
      }
      if (d.actionType === "CHOOSE_ATTACK_TARGET") {
        bs.attackTargetChoices++;
        if (d.metrics?.tableLeader && d.targetPlayer === d.metrics.tableLeader) {
          bs.targetedLeaderCount++;
        }
      }
    }
  }

  // Finalize Bot summaries
  const botSummaries = [...botStats.values()].map((bs) => {
    const winRate = bs.games ? bs.wins / bs.games : 0;
    const avgSurvival = avg(bs.survivalRounds);
    const avgDealt = bs.games ? bs.totalDamageDealt / bs.games : 0;
    const avgTaken = bs.games ? bs.totalDamageTaken / bs.games : 0;
    const hateRatio = avgDealt > 0 ? avgTaken / avgDealt : avgTaken > 0 ? 9.9 : 1.0;
    const leaderFocusRate = bs.attackTargetChoices
      ? bs.targetedLeaderCount / bs.attackTargetChoices
      : 0;
    return {
      id: bs.id,
      name: bs.name,
      baseForgeProfile: bs.baseForgeProfile,
      params: bs.params,
      decksPiloted: [...bs.decksPiloted],
      games: bs.games,
      wins: bs.wins,
      winRate: round(winRate, 3),
      avgSurvivalRounds: round(avgSurvival, 2),
      firstOutRate: round(bs.games ? bs.firstOutCount / bs.games : 0, 3),
      earlyElimRate: round(bs.games ? bs.earlyElimCount / bs.games : 0, 3),
      avgDamageDealt: round(avgDealt, 1),
      avgDamageTaken: round(avgTaken, 1),
      hateRatio: round(hateRatio, 2),
      avgCommanderCasts: round(bs.games ? bs.commanderCasts / bs.games : 0, 2),
      leaderFocusRate: round(leaderFocusRate, 3),
      actionCounts: bs.actionCounts,
      reasonCounts: bs.reasonCounts,
    };
  });

  // Finalize Deck summaries
  const deckSummaries = [...deckStats.values()].map((ds) => {
    const winRate = ds.games ? ds.wins / ds.games : 0;
    const manaScrewRate = ds.games ? ds.manaScrewGames / ds.games : 0;
    const colorScrewRate = ds.games ? ds.colorScrewGames / ds.games : 0;

    const stuckCandidates = [...ds.stuckCards.values()]
      .map((c) => ({
        cardName: c.cardName,
        cmc: c.cmc,
        gamesStuck: c.gamesStuck,
        stuckRate: round(c.gamesStuck / ds.games, 3),
        avgTurnsHeld: round(c.totalTurnsHeld / c.gamesStuck, 2),
      }))
      .filter(
        (c) =>
          c.gamesStuck >= bracketCfg.deckHealth.stuckCardMinGames ||
          (ds.games < 4 && c.avgTurnsHeld >= bracketCfg.deckHealth.stuckCardMinAvgTurnsHeld)
      )
      .sort((a, b) => b.gamesStuck - a.gamesStuck || b.avgTurnsHeld - a.avgTurnsHeld)
      .slice(0, 8);

    const mvpCards = [...ds.battlefieldEndCards.values()]
      .map((c) => ({
        cardName: c.cardName,
        appearances: c.appearances,
        winAppearances: c.winAppearances,
        winRateWhenPresent: round(c.appearances ? c.winAppearances / c.appearances : 0, 3),
      }))
      .sort((a, b) => b.winAppearances - a.winAppearances || b.appearances - a.appearances)
      .slice(0, 8);

    const issues = [];
    if (manaScrewRate > bracketCfg.deckHealth.maxManaScrewRate) {
      issues.push({
        type: "HIGH_MANA_SCREW",
        severity: "HIGH",
        message: `土地詰まり率が ${pct(manaScrewRate)}（基準 ${pct(bracketCfg.deckHealth.maxManaScrewRate)} 以下）と高めです。土地・2マナ以下マナ加速の増量を検討してください。`,
      });
    }
    if (colorScrewRate > bracketCfg.deckHealth.maxColorScrewRate) {
      issues.push({
        type: "HIGH_COLOR_SCREW",
        severity: "HIGH",
        message: `色事故率が ${pct(colorScrewRate)}（基準 ${pct(bracketCfg.deckHealth.maxColorScrewRate)} 以下）です。多色土地や色マナ基盤の見直しが必要です。`,
      });
    }
    if (ds.catalog) {
      if (ds.catalog.estimatedTotalLands < bracketCfg.deckHealth.recommendedLandMin) {
        issues.push({
          type: "LOW_LAND_COUNT",
          severity: "MEDIUM",
          message: `推定土地枚数が ${ds.catalog.estimatedTotalLands} 枚で推奨下限（${bracketCfg.deckHealth.recommendedLandMin}枚）を下回っています。`,
        });
      }
      const maxGC = bracketCfg.maxGameChangers ?? 0;
      const maxFM = bracketCfg.maxPermanentFastMana ?? 0;
      if (maxGC >= 0 && ds.catalog.gameChangers.length > maxGC) {
        issues.push({
          type: "BRACKET_GAME_CHANGERS",
          severity: "HIGH",
          message: `ブラケット${bracketNum}上限（${maxGC}枚）を超える Game Changers を検出 (${ds.catalog.gameChangers.length}枚): ${ds.catalog.gameChangers.join(", ")}`,
        });
      }
      if (maxFM >= 0 && (ds.catalog.permanentFastMana || []).length > maxFM) {
        issues.push({
          type: "BRACKET_FAST_MANA",
          severity: "HIGH",
          message: `ブラケット${bracketNum}上限（${maxFM}枚）を超える永続ファストマナを検出: ${ds.catalog.permanentFastMana.join(", ")}`,
        });
      }
    }
    if (ds.tooFastWins > 0) {
      issues.push({
        type: "TOO_FAST_WINS",
        severity: "HIGH",
        message: `${bracketCfg.rounds.tooFastMax}ターン以内での高速勝利が ${ds.tooFastWins} 回発生しています（ブラケット${bracketNum}逸脱の恐れ）。`,
      });
    }
    if (winRate > bracketCfg.winRate.acceptableMax && ds.games >= 4) {
      issues.push({
        type: "OVERPERFORMING_DECK",
        severity: "MEDIUM",
        message: `勝率が ${pct(winRate)} と基準上限（${pct(bracketCfg.winRate.acceptableMax)}）を超えています。デッキパワー過多か他デッキの妨害不足の可能性があります。`,
      });
    }
    if (winRate < bracketCfg.winRate.acceptableMin && ds.games >= 4) {
      issues.push({
        type: "UNDERPERFORMING_DECK",
        severity: "MEDIUM",
        message: `勝率が ${pct(winRate)} と基準下限（${pct(bracketCfg.winRate.acceptableMin)}）を下回っています。フィニッシャー不足・ドロー不足・マナカーブ過重を確認してください。`,
      });
    }
    if (stuckCandidates.length >= 3) {
      issues.push({
        type: "STUCK_CARDS",
        severity: "LOW",
        message: `手札で腐りやすいカード候補が ${stuckCandidates.length} 種見つかりました（上位: ${stuckCandidates
          .slice(0, 3)
          .map((c) => `${c.cardName}(CMC${c.cmc})`)
          .join(", ")}）。`,
      });
    }

    return {
      deckName: ds.deckName,
      commander: ds.commander,
      fileName: ds.catalog?.fileName || null,
      totalCards: ds.catalog?.totalCards || null,
      basicLandCount: ds.catalog?.basicLandCount ?? null,
      estimatedTotalLands: ds.catalog?.estimatedTotalLands ?? null,
      gameChangers: ds.catalog?.gameChangers || [],
      permanentFastMana: ds.catalog?.permanentFastMana || [],
      games: ds.games,
      wins: ds.wins,
      winRate: round(winRate, 3),
      tooFastWins: ds.tooFastWins,
      avgSurvivalRounds: round(avg(ds.survivalRounds), 2),
      firstOutRate: round(ds.games ? ds.firstOutCount / ds.games : 0, 3),
      manaScrewRate: round(manaScrewRate, 3),
      colorScrewRate: round(colorScrewRate, 3),
      avgLandsTurn4: round(avg(ds.landsTurn4), 2),
      avgLandsTurn5: round(avg(ds.landsTurn5), 2),
      avgMaxLands: round(avg(ds.maxLands), 2),
      avgMissedLandDropsFirst5: round(avg(ds.missedLandDropsFirst5), 2),
      avgUnplayableTurns: round(avg(ds.unplayableTurns), 2),
      avgCommanderCasts: round(ds.games ? ds.commanderCasts / ds.games : 0, 2),
      stuckCardCandidates: stuckCandidates,
      mvpCards,
      issues,
    };
  });

  // Evaluate Bracket 2 Scorecard
  const winRates = deckSummaries.map((d) => d.winRate);
  const maxWinRate = winRates.length ? Math.max(...winRates) : 0;
  const minWinRate = winRates.length ? Math.min(...winRates) : 0;
  const winRateSpread = round(maxWinRate - minWinRate, 3);

  const earlyElimGameRate = gamesWithEarlyElim / totalGames;
  const maxSingleEarlyElim = totalEarlyElims
    ? Math.max(...earlyElimByDeck.values(), 0) / totalEarlyElims
    : 0;
  const avgWaitAfterFirstElim = avg(firstElimWaitGaps);

  const avgManaScrewRate = avg(deckSummaries.map((d) => d.manaScrewRate));
  const avgColorScrewRate = avg(deckSummaries.map((d) => d.colorScrewRate));
  const totalGameChangers = deckSummaries.reduce((sum, d) => sum + d.gameChangers.length, 0);
  const maxGC = bracketCfg.maxGameChangers ?? 0;
  const maxFM = bracketCfg.maxPermanentFastMana ?? 0;
  const anyGcViolation = maxGC >= 0 && deckSummaries.some((d) => d.gameChangers.length > maxGC);
  const anyFmViolation = maxFM >= 0 && deckSummaries.some((d) => (d.permanentFastMana || []).length > maxFM);

  const checks = [
    {
      id: "turn_pace",
      label: "決着ターン数（ブラケット適性）",
      target: `平均 ${bracketCfg.rounds.idealMin}〜${bracketCfg.rounds.idealMax}R / 高速決着(${bracketCfg.rounds.tooFastMax}R以内) <= ${pct(bracketCfg.rounds.maxTooFastRate)}`,
      actual: `平均 ${round(avgRounds, 2)}R (中央値 ${round(medianRounds, 1)}R, 範囲 ${minRounds}〜${maxRounds}R) / 高速 ${pct(tooFastRate)} / 長期 ${pct(tooSlowRate)}`,
      status: evaluateStatus(
        avgRounds >= bracketCfg.rounds.idealMin &&
          avgRounds <= bracketCfg.rounds.idealMax &&
          tooFastRate <= bracketCfg.rounds.maxTooFastRate &&
          tooSlowRate <= bracketCfg.rounds.maxTooSlowRate,
        avgRounds >= bracketCfg.rounds.idealMin - 1 &&
          avgRounds <= bracketCfg.rounds.idealMax + 2 &&
          tooFastRate <= bracketCfg.rounds.maxTooFastRate * 2
      ),
      weight: 25,
    },
    {
      id: "win_rate_balance",
      label: "勝率バランス（4人均衡）",
      target: `各プレイヤー ${pct(bracketCfg.winRate.acceptableMin)}〜${pct(bracketCfg.winRate.acceptableMax)} / 格差 <= ${pct(bracketCfg.winRate.maxSpread)}`,
      actual: `最小 ${pct(minWinRate)} 〜 最大 ${pct(maxWinRate)} (格差 ${pct(winRateSpread)}) / 引分 ${pct(drawRate)}`,
      status: evaluateStatus(
        minWinRate >= bracketCfg.winRate.acceptableMin &&
          maxWinRate <= bracketCfg.winRate.acceptableMax &&
          winRateSpread <= bracketCfg.winRate.maxSpread &&
          drawRate <= bracketCfg.winRate.maxDrawRate,
        winRateSpread <= bracketCfg.winRate.maxSpread + 0.15 &&
          drawRate <= bracketCfg.winRate.maxDrawRate + 0.1
      ),
      weight: 30,
    },
    {
      id: "elimination_fairness",
      label: "早期脱落の防止・観戦待ち時間",
      target: `${bracketCfg.elimination.earlyEliminationMaxRound}R以内脱落 <= ${pct(bracketCfg.elimination.maxEarlyEliminationGameRate)} / 最初脱落後の待ち <= ${bracketCfg.elimination.maxAvgWaitAfterFirstElimRounds}R`,
      actual: `早期脱落試合 ${pct(earlyElimGameRate)} (最多集中 ${pct(maxSingleEarlyElim)}) / 脱落後平均待ち ${round(avgWaitAfterFirstElim, 2)}R`,
      status: evaluateStatus(
        earlyElimGameRate <= bracketCfg.elimination.maxEarlyEliminationGameRate &&
          avgWaitAfterFirstElim <= bracketCfg.elimination.maxAvgWaitAfterFirstElimRounds &&
          (totalEarlyElims < 2 || maxSingleEarlyElim <= bracketCfg.elimination.maxSinglePlayerEarlyElimShare),
        earlyElimGameRate <= bracketCfg.elimination.maxEarlyEliminationGameRate + 0.15 &&
          avgWaitAfterFirstElim <= bracketCfg.elimination.maxAvgWaitAfterFirstElimRounds + 1.5
      ),
      weight: 25,
    },
    {
      id: "deck_health",
      label: "デッキ安定性・ブラケット準拠",
      target: `土地詰まり <= ${pct(bracketCfg.deckHealth.maxManaScrewRate)} / 色事故 <= ${pct(bracketCfg.deckHealth.maxColorScrewRate)} / GC <= ${maxGC < 0 ? "無制限" : maxGC + "枚"} (永続加速 <= ${maxFM < 0 ? "無制限" : maxFM + "枚"})`,
      actual: `平均土地詰まり ${pct(avgManaScrewRate)} / 平均色事故 ${pct(avgColorScrewRate)} / 検出GC計 ${totalGameChangers}枚`,
      status: evaluateStatus(
        avgManaScrewRate <= bracketCfg.deckHealth.maxManaScrewRate &&
          avgColorScrewRate <= bracketCfg.deckHealth.maxColorScrewRate &&
          !anyGcViolation &&
          !anyFmViolation,
        avgManaScrewRate <= bracketCfg.deckHealth.maxManaScrewRate + 0.1 &&
          avgColorScrewRate <= bracketCfg.deckHealth.maxColorScrewRate + 0.1
      ),
      weight: 20,
    },
  ];

  const totalScore = Math.round(
    checks.reduce((acc, c) => {
      const mult = c.status === "PASS" ? 1.0 : c.status === "WARN" ? 0.55 : 0.15;
      return acc + c.weight * mult;
    }, 0)
  );
  const overallVerdict =
    totalScore >= 80 && checks.every((c) => c.status !== "FAIL")
      ? "PASS"
      : totalScore >= 55
      ? "WARN"
      : "FAIL";

  // Diagnose Bot Play Issues & Generate Rule-Based Parameter Tuning Patch
  const dominantBot = [...botSummaries].sort((a, b) => b.winRate - a.winRate)[0];
  const hasDominantWinner = dominantBot && dominantBot.winRate > bracketCfg.winRate.acceptableMax;

  const botDiagnostics = [];
  const tuningProposals = [];

  for (const bs of botSummaries) {
    const profileObj = currentProfiles.get(bs.id)?.data;
    const curParams = profileObj?.personality || bs.params || {};
    const issues = [];
    const proposedParams = {};
    const reasons = [];

    // 1. Over-drawing hate / early target
    if ((bs.firstOutRate >= 0.4 || bs.hateRatio >= 1.45) && bs.winRate < 0.25) {
      issues.push(
        `ヘイトの買いすぎ傾向（被ダメ/与ダメ比=${bs.hateRatio}, 最初脱落率=${pct(bs.firstOutRate)}）`
      );
      if ((curParams.stealth ?? 0.3) < 0.85) {
        proposedParams.stealth = clamp01((curParams.stealth ?? 0.3) + 0.12);
        reasons.push("ヘイトを抑えるため stealth を引き上げ");
      }
      if ((curParams.aggression ?? 0.5) > 0.35) {
        proposedParams.aggression = clamp01((curParams.aggression ?? 0.5) - 0.1);
        reasons.push("不要な反撃を避けるため aggression をやや抑制");
      }
    }

    // 2. Failing to check dominant table leader
    if (
      hasDominantWinner &&
      bs.id !== dominantBot.id &&
      bs.leaderFocusRate < 0.55 &&
      (curParams.cooperation ?? 0.5) < 0.9
    ) {
      issues.push(
        `トップ脅威（${dominantBot.name}: 勝率${pct(dominantBot.winRate)}）への集中率が低い（leaderFocusRate=${pct(bs.leaderFocusRate)}）`
      );
      proposedParams.cooperation = clamp01((curParams.cooperation ?? 0.5) + 0.15);
      reasons.push("盤面トップを止める協調性を強化");
    }

    // 3. Too passive / unable to close games
    const cautiousHolds = bs.reasonCounts.CAUTIOUS_HOLD || 0;
    const stealthHolds = bs.reasonCounts.HOLD_BACK_STEALTH || 0;
    if (bs.winRate < 0.15 && (cautiousHolds >= bs.games * 2 || stealthHolds >= bs.games) && bs.hateRatio < 1.25) {
      issues.push(
        `過剰に受け身で勝ち切れていない（勝率=${pct(bs.winRate)}, CAUTIOUS_HOLD=${cautiousHolds}回, STEALTH見送り=${stealthHolds}回）`
      );
      proposedParams.aggression = clamp01((curParams.aggression ?? 0.3) + 0.12);
      if ((curParams.stealth ?? 0.5) > 0.3) {
        proposedParams.stealth = clamp01((curParams.stealth ?? 0.5) - 0.1);
      }
      reasons.push("終盤に押し切るため aggression を上げ stealth をやや緩和");
    }

    // 4. Tunnel-vision grudge hurting win rate
    const grudgeCount = bs.reasonCounts.GRUDGE_RETALIATION || 0;
    if (grudgeCount >= bs.games * 1.5 && bs.winRate < 0.2 && hasDominantWinner && bs.id !== dominantBot.id) {
      issues.push(
        `報復に固執して真の脅威を取り逃している可能性（GRUDGE_RETALIATION=${grudgeCount}回, 勝率=${pct(bs.winRate)}）`
      );
      proposedParams.vengefulness = clamp01((curParams.vengefulness ?? 0.8) - 0.12);
      proposedParams.cooperation = clamp01((curParams.cooperation ?? 0.2) + 0.12);
      reasons.push("復讐の個性を残しつつトップ警戒を少し増やす");
    }

    // 5. Chaotic scatter
    const chaosCount = bs.reasonCounts.CHAOTIC_WHIM || 0;
    if (chaosCount >= bs.games * 2 && bs.winRate < 0.15) {
      issues.push(`ランダム性が強すぎて勝率が低下（CHAOTIC_WHIM=${chaosCount}回, 勝率=${pct(bs.winRate)}）`);
      proposedParams.randomness = clamp01((curParams.randomness ?? 0.85) - 0.15);
      reasons.push("気まぐれ感を維持しつつ極端な悪手を減らすため randomness を調整");
    }

    // 6. Dominant winner check (if fast pace too)
    if (bs.winRate > bracketCfg.winRate.acceptableMax && avgRounds < bracketCfg.rounds.idealMin) {
      issues.push(
        `勝率${pct(bs.winRate)}かつ平均決着が早め（${round(avgRounds, 1)}R）。攻撃性過多またはデッキ差の疑い。`
      );
    }

    botDiagnostics.push({
      botId: bs.id,
      botName: bs.name,
      issues,
      proposedParams,
      reasons,
    });

    if (Object.keys(proposedParams).length > 0) {
      tuningProposals.push({
        profileId: bs.id,
        personality: proposedParams,
        rationale: reasons.join(" / "),
      });
    }
  }

  return {
    meta: {
      analyzedAt: new Date().toISOString(),
      bracket: bracketNum,
      bracketName: bracketCfg.name,
      totalGames,
      finishedGames: finishedGames.length,
      drawGames: drawGames.length,
    },
    scorecard: {
      overallScore: totalScore,
      verdict: overallVerdict,
      metrics: {
        avgRounds: round(avgRounds, 2),
        medianRounds: round(medianRounds, 2),
        minRounds,
        maxRounds,
        tooFastRate: round(tooFastRate, 3),
        tooSlowRate: round(tooSlowRate, 3),
        drawRate: round(drawRate, 3),
        winRateSpread,
        earlyElimGameRate: round(earlyElimGameRate, 3),
        avgWaitAfterFirstElimRounds: round(avgWaitAfterFirstElim, 2),
        avgManaScrewRate: round(avgManaScrewRate, 3),
        avgColorScrewRate: round(avgColorScrewRate, 3),
      },
      checks,
    },
    seatBalance: [...seatStats.values()]
      .sort((a, b) => a.seat - b.seat)
      .map((s) => ({
        seat: s.seat,
        games: s.games,
        wins: s.wins,
        winRate: round(s.games ? s.wins / s.games : 0, 3),
      })),
    bots: botSummaries,
    botDiagnostics,
    ruleBasedTuningPatch: {
      generatedAt: new Date().toISOString(),
      source: "rule-based-diagnostics",
      bracket: bracketNum,
      updates: tuningProposals,
    },
    decks: deckSummaries,
    gamesOverview: games.map((g) => ({
      gameIndex: g._globalIndex,
      sourceFile: g._sourceFile,
      rounds: g.totalRounds,
      durationSec: round((g.durationMs || 0) / 1000, 1),
      isDraw: g.isDraw,
      winnerDeck: g.winner?.deckName || "DRAW",
      winnerBot: g.winner?.personalityId || "-",
      eliminations: g.players
        .filter((p) => p.eliminatedTurn != null)
        .sort((a, b) => a.eliminatedTurn - b.eliminatedTurn)
        .map((p) => `${p.personality?.id || p.seat}(R${p.eliminatedTurn})`),
    })),
  };
}

function buildMarkdownReport(summary, sources) {
  const sc = summary.scorecard;
  const lines = [];
  lines.push(`# MTG統率者戦 バッチ評価・育成レポート（${summary.meta.bracketName}）`);
  lines.push("");
  lines.push(`- **解析日時**: ${summary.meta.analyzedAt}`);
  lines.push(`- **対象ログ**: ${sources.join(", ")}`);
  lines.push(`- **試合数**: ${summary.meta.totalGames}試合（決着 ${summary.meta.finishedGames} / 引分 ${summary.meta.drawGames}）`);
  lines.push(`- **ブラケット${summary.meta.bracket} 総合評価**: **${sc.verdict} (${sc.overallScore} / 100点)**`);
  lines.push("");

  lines.push("## 1. ブラケット評価スコアカード");
  lines.push("");
  lines.push("| 評価項目 | 判定 | 合格ライン | 実測値 |");
  lines.push("|---|---|---|---|");
  for (const c of sc.checks) {
    lines.push(`| ${c.label} | **${c.status}** | ${c.target} | ${c.actual} |`);
  }
  lines.push("");

  lines.push("## 2. Bot プレイング分析（性格別）");
  lines.push("");
  lines.push("| Bot | 試合 | 勝利 | 勝率 | 平均生存R | 最初脱落率 | 平均与ダメ | 平均被ダメ | ヘイト比 | 首位集中率 | 主な判断理由 |");
  lines.push("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|");
  for (const b of summary.bots) {
    const topReasons = Object.entries(b.reasonCounts)
      .sort((a, b2) => b2[1] - a[1])
      .slice(0, 3)
      .map(([k, v]) => `${k}:${v}`)
      .join(", ");
    lines.push(
      `| ${b.name} (\`${b.id}\`) | ${b.games} | ${b.wins} | ${pct(b.winRate)} | ${b.avgSurvivalRounds} | ${pct(b.firstOutRate)} | ${b.avgDamageDealt} | ${b.avgDamageTaken} | ${b.hateRatio} | ${pct(b.leaderFocusRate)} | ${topReasons || "-"} |`
    );
  }
  lines.push("");

  lines.push("### 検出されたプレイング課題とパラメータ改善案（ルールベース初案）");
  lines.push("");
  let anyBotIssue = false;
  for (const diag of summary.botDiagnostics) {
    if (diag.issues.length === 0) continue;
    anyBotIssue = true;
    lines.push(`- **${diag.botName} (\`${diag.botId}\`)**`);
    for (const iss of diag.issues) {
      lines.push(`  - 課題: ${iss}`);
    }
    if (Object.keys(diag.proposedParams).length > 0) {
      const paramStr = Object.entries(diag.proposedParams)
        .map(([k, v]) => `\`${k}: ${v}\``)
        .join(", ");
      lines.push(`  - 提案パラメータ変更: ${paramStr}（${diag.reasons.join(" / ")}）`);
    }
  }
  if (!anyBotIssue) {
    lines.push("- 大きなプレイング偏りは検出されませんでした。");
  }
  lines.push("");

  lines.push("## 3. デッキ構築分析（事故率・腐りやすいカード・活躍カード）");
  lines.push("");
  lines.push("| デッキ | 統率者 | 推定土地 | 勝率 | 土地詰まり | 色事故 | T4平均土地 | 序盤土地ミス | 不発ターン | 検出課題 |");
  lines.push("|---|---|---:|---:|---:|---:|---:|---:|---:|---|");
  for (const d of summary.decks) {
    const issueSummary = d.issues.length
      ? d.issues.map((i) => i.type).join(", ")
      : "良好";
    lines.push(
      `| ${d.deckName} | ${d.commander || "-"} | ${d.estimatedTotalLands ?? "-"} | ${pct(d.winRate)} | ${pct(d.manaScrewRate)} | ${pct(d.colorScrewRate)} | ${d.avgLandsTurn4} | ${d.avgMissedLandDropsFirst5} | ${d.avgUnplayableTurns} | ${issueSummary} |`
    );
  }
  lines.push("");

  for (const d of summary.decks) {
    lines.push(`### ${d.deckName}（統率者: ${d.commander || "-"}）`);
    if (d.issues.length > 0) {
      for (const iss of d.issues) {
        lines.push(`- **[${iss.severity}]** ${iss.message}`);
      }
    } else {
      lines.push("- 構築上の重大な問題は検出されませんでした。");
    }
    if (d.stuckCardCandidates.length > 0) {
      const stuckStr = d.stuckCardCandidates
        .slice(0, 5)
        .map((c) => `${c.cardName} (CMC${c.cmc}, ${c.gamesStuck}/${d.games}試合残留, 平均${c.avgTurnsHeld}T保持)`)
        .join(" / ");
      lines.push(`- **抜き候補（手札で腐りやすいカード）**: ${stuckStr}`);
    }
    if (d.mvpCards.length > 0) {
      const mvpStr = d.mvpCards
        .slice(0, 5)
        .map((c) => `${c.cardName} (勝利盤面${c.winAppearances}回 / 出現${c.appearances}回)`)
        .join(" / ");
      lines.push(`- **活躍カード（終盤盤面）**: ${mvpStr}`);
    }
    lines.push("");
  }

  lines.push("## 4. 席順バランス・試合一覧");
  lines.push("");
  lines.push(
    "- **席順別勝率**: " +
      summary.seatBalance.map((s) => `Seat${s.seat}: ${s.wins}/${s.games} (${pct(s.winRate)})`).join(" | ")
  );
  lines.push("");
  lines.push("| # | 決着R | 時間(秒) | 勝者デッキ | 勝者Bot | 脱落順 |");
  lines.push("|---:|---:|---:|---|---|---|");
  for (const g of summary.gamesOverview) {
    lines.push(
      `| ${g.gameIndex} | ${g.rounds} | ${g.durationSec} | ${g.winnerDeck} | ${g.winnerBot} | ${g.eliminations.join(" → ") || "-"} |`
    );
  }
  lines.push("");

  return lines.join("\n");
}

function buildBotTuningPrompt(summary) {
  const payload = {
    bracket: summary.meta.bracket,
    bracketName: summary.meta.bracketName,
    totalGames: summary.meta.totalGames,
    scorecard: summary.scorecard,
    bots: summary.bots,
    ruleBasedDiagnostics: summary.botDiagnostics,
  };
  return `# LLM用プロンプト：統率者戦Bot 性格パラメータ育成

あなたはマジック：ザ・ギャザリング（統率者戦・4人対戦）のAIバランス設計者です。
以下の **${summary.meta.totalGames}試合シミュレーション集計データ** を分析し、**${summary.meta.bracketName}** として「駆け引きが面白く、勝率が25%前後に近づき、1人だけが早期脱落しない」理想のゲーム体験に近づけるため、各Botの性格パラメータ（\`profiles/*.json\`）の改善案を作成してください。

## 制約条件
- 各Botのキャラクター性（慎重派・最強ハンター・復讐鬼・気まぐれ・冷静）を壊さず、個性を保ったまま弱点や極端なヘイト買いを改善すること。
- パラメータ範囲はすべて \`0.00\` 〜 \`1.00\`（\`aggression\`, \`stealth\`, \`vengefulness\`, \`cooperation\`, \`randomness\`）。
- プレイングで解決すべき問題と、デッキ構築差が原因の問題を明確に切り分けること。
- 出力の最後に、\`scripts/apply_tuning.mjs\` にそのまま渡せる **JSON パッチ** をコードブロックで出力すること。

## 出力JSONパッチ形式
\`\`\`json
{
  "source": "llm-bot-tuning",
  "notes": "今回の育成方針の要約",
  "updates": [
    {
      "profileId": "cautious",
      "personality": {
        "aggression": 0.35,
        "stealth": 0.75
      },
      "rationale": "変更理由"
    }
  ]
}
\`\`\`

## シミュレーション集計データ
\`\`\`json
${JSON.stringify(payload, null, 2)}
\`\`\`
`;
}

function sanitizeSlug(name) {
  return String(name || "deck")
    .trim()
    .replace(/\.dck$/i, "")
    .replace(/[^a-zA-Z0-9\u3040-\u30ff\u4e00-\u9faf_-]+/g, "_")
    .replace(/^_+|_+$/g, "") || "deck";
}

function buildRepresentativeGamesSummary(games, deckName, maxSamples = 2) {
  const losses = games
    .filter((g) => !g.isDraw && g.players.some((p) => p.deckName === deckName && !p.won))
    .slice(0, maxSamples);
  const wins = games
    .filter((g) => !g.isDraw && g.players.some((p) => p.deckName === deckName && p.won))
    .slice(0, 1);

  const summarizeGame = (g) => {
    const me = g.players.find((p) => p.deckName === deckName);
    if (!me) return null;
    const cs = me.cardStats || {};
    const played = (cs.cardsPlayed || [])
      .filter((c) => c.cmc > 0 || c.isCommander)
      .slice(0, 12)
      .map((c) => `R${c.round}:${c.cardName}`);
    const stuck = (cs.unusedCardsInHandAtEnd || [])
      .filter((u) => !u.isLand)
      .map((u) => `${u.cardName}(CMC${u.cmc},${u.turnsHeld}T)`);
    return {
      gameIndex: g._globalIndex,
      result: me.won ? "WIN" : `LOSE(R${me.eliminatedTurn ?? g.totalRounds})`,
      totalRounds: g.totalRounds,
      winnerDeck: g.winner?.deckName || "DRAW",
      manaScrew: Boolean(cs.manaScrew),
      colorScrew: Boolean(cs.colorScrew),
      landsT4: cs.landsByPlayerTurn?.["4"] ?? null,
      commanderCasts: me.commanderCasts || 0,
      damageDealt: Object.values(me.damageDealtTo || {}).reduce((a, b) => a + b, 0),
      damageTaken: Object.values(me.damageTakenFrom || {}).reduce((a, b) => a + b, 0),
      openingHand: cs.openingHand || [],
      keyPlays: played,
      stuckInHandAtEnd: stuck,
      finalBoard: (cs.battlefieldNonLandsAtEnd || []).slice(0, 10),
    };
  };

  return {
    sampleLosses: losses.map(summarizeGame).filter(Boolean),
    sampleWin: wins.map(summarizeGame).filter(Boolean),
  };
}

function buildPerDeckTuningPrompt(summary, deckSummary, deckCatalogEntry, games) {
  const fullCardList = deckCatalogEntry
    ? [
        `[Commander]`,
        ...(deckCatalogEntry.commanders || []).map((c) => `1 ${c}`),
        `[Main]`,
        ...Object.entries(deckCatalogEntry.cardCounts || {}).map(([c, n]) => `${n} ${c}`),
      ].join("\n")
    : "（decks/ 内に該当 .dck ファイルが見つかりませんでした）";

  const repGames = buildRepresentativeGamesSummary(games, deckSummary.deckName);
  const metaData = {
    bracket: summary.meta.bracket,
    bracketName: summary.meta.bracketName,
    totalGamesInBatch: summary.meta.totalGames,
    deckStats: {
      deckName: deckSummary.deckName,
      commander: deckSummary.commander,
      estimatedTotalLands: deckSummary.estimatedTotalLands,
      gameChangers: deckSummary.gameChangers,
      permanentFastMana: deckSummary.permanentFastMana,
      winRate: deckSummary.winRate,
      tooFastWins: deckSummary.tooFastWins,
      avgSurvivalRounds: deckSummary.avgSurvivalRounds,
      manaScrewRate: deckSummary.manaScrewRate,
      colorScrewRate: deckSummary.colorScrewRate,
      avgLandsTurn4: deckSummary.avgLandsTurn4,
      avgMissedLandDropsFirst5: deckSummary.avgMissedLandDropsFirst5,
      avgUnplayableTurns: deckSummary.avgUnplayableTurns,
      avgCommanderCasts: deckSummary.avgCommanderCasts,
      stuckCardCandidates: deckSummary.stuckCardCandidates,
      mvpCards: deckSummary.mvpCards,
      issues: deckSummary.issues,
    },
    representativeGames: repGames,
  };

  return `# 個別デッキ徹底分析・改造＆回し方ガイド生成プロンプト：${deckSummary.deckName}

あなたはマジック：ザ・ギャザリング（統率者戦）の経験豊富なデッキビルダー兼コーチです。
以下の **「100枚フルデッキリスト」「${summary.meta.totalGames}試合の集計データ」「代表的な負け試合・勝ち試合ログ要約」** を読み込み、**${summary.meta.bracketName}** の理想体験に合致する分析・改造案を作成してください。

## 出力してほしい項目
1. **デッキのコンセプト・勝ち筋（2〜4文）**: このデッキが何を目指して戦うデッキか。
2. **回し方ガイド（序盤・中盤・終盤＋マリガン基準）**: 次回の対戦や Bot の方針調整（性格パラメータ調整含む）に活かせる具体的な立ち回り。
3. **推奨 Bot 性格パラメータの示唆**: このデッキを最も輝かせる（かつブラケット2で面白い）性格パラメータ方針（攻撃性・目立ちにくさ・執念深さ・協調性）。
4. **構築診断（強み・弱み・敗因パターン）**: 代表的な負け試合の傾向を踏まえた原因分析。
5. **具体的な改造案（IN / OUT 最大5〜8枚）**: フルリストに **既に含まれているカードを入れ替え候補（IN）に出さないこと**。土地・マナ加速・ドロー・除去・フィニッシャーのバランスやブラケット制限（Game Changers上限）も考慮すること。

## 集計データ＆代表試合サマリー
\`\`\`json
${JSON.stringify(metaData, null, 2)}
\`\`\`

## 100枚フルデッキリスト（${deckSummary.fileName || deckSummary.deckName}）
\`\`\`text
${fullCardList}
\`\`\`
`;
}

function buildDeckTuningPrompt(summary) {
  const payload = {
    bracket: summary.meta.bracket,
    bracketName: summary.meta.bracketName,
    totalGames: summary.meta.totalGames,
    scorecard: summary.scorecard,
    decks: summary.decks.map((d) => ({
      deckName: d.deckName,
      commander: d.commander,
      estimatedTotalLands: d.estimatedTotalLands,
      gameChangers: d.gameChangers,
      winRate: d.winRate,
      tooFastWins: d.tooFastWins,
      manaScrewRate: d.manaScrewRate,
      colorScrewRate: d.colorScrewRate,
      avgLandsTurn4: d.avgLandsTurn4,
      avgMissedLandDropsFirst5: d.avgMissedLandDropsFirst5,
      avgUnplayableTurns: d.avgUnplayableTurns,
      stuckCardCandidates: d.stuckCardCandidates,
      mvpCards: d.mvpCards,
      issues: d.issues,
    })),
  };
  return `# LLM用プロンプト：統率者戦デッキ分析・改造提案（4デッキ比較）

あなたはマジック：ザ・ギャザリング（統率者戦）のデッキビルダーです。
以下の **${summary.meta.totalGames}試合シミュレーション集計データ** をもとに、**${summary.meta.bracketName}** の理想体験に合致するよう、4デッキ全体のパワーバランスと各デッキの課題・コンセプト・回し方の改善案を提案してください。

## 分析観点
1. **各デッキのコンセプトと勝ち筋・回し方の要点**: 次に活かすための立ち回り方針（序盤・中盤・終盤）と、適した Bot 性格方針。
2. **勝率・速度のブラケット適合**: 強すぎる/早すぎるデッキのパワー調整（Game Changersや過剰な爆発力の見直し）と、弱すぎるデッキの底上げ。
3. **事故率の改善**: 土地詰まり（manaScrew）・色事故（colorScrew）・序盤土地ドロップ漏れへの対策。
4. **腐りやすいカードの入れ替え**: \`stuckCardCandidates\` に挙がったカードの抜き候補と、同マナ域または低マナ域の汎用的な入れ替え候補。
5. **AIが扱いやすい構築**: Forge AI が効果的に使える素直なカード（ドロー・除去・展開力・回避能力など）の優先。

※各デッキの100枚フルリスト付き詳細分析には、同フォルダの \`llm_prompt_deck_<デッキ名>.md\` を利用できます。

## デッキ分析データ
\`\`\`json
${JSON.stringify(payload, null, 2)}
\`\`\`
`;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.inputs.length === 0) {
    console.error(
      "Usage: node scripts/analyze_batch.mjs [--bracket 2] [--out reports/<name>] <log1.json> [log2.json ...]"
    );
    process.exit(1);
  }

  const bracketsPath = path.join(REPO_ROOT, "config", "brackets.json");
  const bracketsFile = readJson(bracketsPath);
  const bracketCfg = bracketsFile.brackets[String(opts.bracket)];
  if (!bracketCfg) {
    throw new Error(`Unsupported bracket: ${opts.bracket}`);
  }
  const gameChangersSet = new Set(
    (bracketsFile.gameChangersWatchlist || []).map((c) => c.toLowerCase())
  );
  const fastManaSet = new Set(
    (bracketsFile.permanentFastManaWatchlist || []).map((c) => c.toLowerCase())
  );

  const deckCatalog = loadDeckCatalog(path.join(REPO_ROOT, "decks"), gameChangersSet, fastManaSet);
  const currentProfiles = loadCurrentProfiles(path.join(REPO_ROOT, "profiles"));
  const { games, sources } = loadGames(opts.inputs);

  const summary = analyzeBatch(games, bracketCfg, opts.bracket, deckCatalog, currentProfiles);

  const defaultOutName = path.basename(opts.inputs[0], ".json");
  const outDir = opts.outDir
    ? path.resolve(opts.outDir)
    : path.join(REPO_ROOT, "reports", defaultOutName);
  fs.mkdirSync(outDir, { recursive: true });

  const summaryPath = path.join(outDir, "summary.json");
  const reportPath = path.join(outDir, "report.md");
  const patchPath = path.join(outDir, "bot_tuning_patch.json");
  const botPromptPath = path.join(outDir, "llm_prompt_bot_tuning.md");
  const deckPromptPath = path.join(outDir, "llm_prompt_deck_tuning.md");

  fs.writeFileSync(summaryPath, JSON.stringify(summary, null, 2), "utf8");
  fs.writeFileSync(reportPath, buildMarkdownReport(summary, sources), "utf8");
  fs.writeFileSync(patchPath, JSON.stringify(summary.ruleBasedTuningPatch, null, 2), "utf8");
  fs.writeFileSync(botPromptPath, buildBotTuningPrompt(summary), "utf8");
  fs.writeFileSync(deckPromptPath, buildDeckTuningPrompt(summary), "utf8");

  // Emit per-deck deep-dive prompts containing the full 100-card list + representative games
  const perDeckFiles = [];
  for (const ds of summary.decks) {
    const slug = sanitizeSlug(ds.fileName || ds.deckName);
    const outFile = `llm_prompt_deck_${slug}.md`;
    const entry = deckCatalog.get(ds.fileName) || deckCatalog.get(ds.deckName) || null;
    fs.writeFileSync(
      path.join(outDir, outFile),
      buildPerDeckTuningPrompt(summary, ds, entry, games),
      "utf8"
    );
    perDeckFiles.push(outFile);
  }

  console.log(`=== Bracket ${opts.bracket} Verdict: ${summary.scorecard.verdict} (${summary.scorecard.overallScore}/100) ===`);
  for (const c of summary.scorecard.checks) {
    console.log(`  [${c.status}] ${c.label}: ${c.actual}`);
  }
  console.log("");
  console.log(`Generated reports in: ${outDir}`);
  console.log(`  - ${path.basename(reportPath)}`);
  console.log(`  - ${path.basename(summaryPath)}`);
  console.log(`  - ${path.basename(patchPath)} (${summary.ruleBasedTuningPatch.updates.length} proposal(s))`);
  console.log(`  - ${path.basename(botPromptPath)}`);
  console.log(`  - ${path.basename(deckPromptPath)}`);
  for (const pf of perDeckFiles) {
    console.log(`  - ${pf}`);
  }
}

main();
