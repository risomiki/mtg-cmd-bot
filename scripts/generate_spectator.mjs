#!/usr/bin/env node
/**
 * MtgCmdBot Phase 4: Spectator Replay Builder & 1-Shot LLM Commentary Generator
 *
 * Usage:
 *   # 1) Build replay + 1-shot LLM prompt (+ built-in personality fallback commentary)
 *   node scripts/generate_spectator.mjs logs/phase3_baseline_10games.json --game 2 --name demo_game2
 *
 *   # 2) Merge an LLM-generated commentary JSON into an existing replay
 *   node scripts/generate_spectator.mjs --merge commentary.json --target viewer/replays/demo_game2.json
 *
 *   # 3) Direct 1-shot API call (requires GEMINI_API_KEY or OPENAI_API_KEY)
 *   node scripts/generate_spectator.mjs logs/phase3_baseline_10games.json --game 2 --mode gemini
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");
const REPLAYS_DIR = path.join(REPO_ROOT, "viewer", "replays");

const PERSONALITY_META = {
  cautious: {
    label: "慎重派",
    emoji: "🛡️",
    color: "#38bdf8",
    speechStyle: "丁寧で控えめ。目立ちたがらず、内心では常に盤面のリスクを計算している。",
  },
  hunter: {
    label: "最強ハンター",
    emoji: "🎯",
    color: "#f59e0b",
    speechStyle: "強気で挑発的。トップ（魔王）を見定めて包囲網を呼びかけるハンター気質。",
  },
  avenger: {
    label: "復讐鬼",
    emoji: "🔥",
    color: "#ef4444",
    speechStyle: "執念深く感情的。自分を殴ったり除去してきた相手を絶対に忘れず報復を誓う。",
  },
  chaotic: {
    label: "気まぐれ",
    emoji: "🎲",
    color: "#c084fc",
    speechStyle: "ノリと勢い重視のトリックスター。予想外のターゲット選びを面白がる。",
  },
  calm: {
    label: "冷静",
    emoji: "🧠",
    color: "#34d399",
    speechStyle: "淡々とした分析家。確率や脅威度を静かに語り、感情に流されない。",
  },
  default: {
    label: "標準",
    emoji: "⚔️",
    color: "#94a3b8",
    speechStyle: "オーソドックスな統率者戦プレイヤー。",
  },
};

function parseArgs(argv) {
  const opts = {
    input: null,
    game: 1,
    name: null,
    mode: "prompt", // prompt | gemini | openai
    model: null,
    merge: null,
    target: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--game" || a === "-g") opts.game = Number(argv[++i]);
    else if (a === "--name" || a === "-n") opts.name = argv[++i];
    else if (a === "--mode" || a === "-m") opts.mode = argv[++i];
    else if (a === "--model") opts.model = argv[++i];
    else if (a === "--merge") opts.merge = argv[++i];
    else if (a === "--target") opts.target = argv[++i];
    else if (!a.startsWith("-") && !opts.input) opts.input = a;
  }
  return opts;
}

function shortPlayerName(fullName, deckName) {
  if (!fullName) return "Unknown";
  // Preserve custom Bot names (names that do not use Forge's default "Ai(1)-..." format)
  if (!/^Ai\(\d+\)-/.test(fullName)) {
    return fullName;
  }
  if (deckName) {
    const m = fullName.match(/^Ai\((\d+)\)-/);
    const seat = m ? `P${m[1]}` : "";
    const colorShort = deckName.replace(/^Starter Commander\s*-\s*/i, "");
    return seat ? `${seat} ${colorShort}` : colorShort;
  }
  return fullName.replace(/^Ai\((\d+)\)-/, "P$1 ");
}

function buildRoundTimeline(game) {
  const playerByName = new Map();
  for (const p of game.players) {
    const pid = p.personality?.id || "default";
    const meta = PERSONALITY_META[pid] || PERSONALITY_META.default;
    playerByName.set(p.name, {
      seat: p.seat,
      name: p.name,
      shortName: shortPlayerName(p.name, p.deckName),
      deckName: p.deckName,
      commander: p.commander,
      personalityId: pid,
      personalityName: p.personality?.name || meta.label,
      emoji: meta.emoji,
      color: meta.color,
      params: p.personality?.params || {},
      won: Boolean(p.won && !game.isDraw),
      eliminatedTurn: p.eliminatedTurn,
      eliminationReason: p.eliminationReason,
      finalLife: p.finalLife,
      commanderCasts: p.commanderCasts || 0,
      damageDealtTo: p.damageDealtTo || {},
      damageTakenFrom: p.damageTakenFrom || {},
      finalGrudges: p.finalGrudges || {},
      cardStats: p.cardStats || {},
    });
  }

  const maxRound = Math.max(
    game.totalRounds || 1,
    ...(game.decisions || []).map((d) => d.round || 1)
  );

  // Group card plays and decisions by round
  const playsByRound = new Map();
  for (const p of game.players) {
    const pInfo = playerByName.get(p.name);
    for (const cp of p.cardStats?.cardsPlayed || []) {
      const r = Math.max(1, cp.round || 1);
      if (!playsByRound.has(r)) playsByRound.set(r, []);
      if (cp.cmc > 0 || cp.isCommander) {
        playsByRound.get(r).push({
          actor: p.name,
          actorShort: pInfo.shortName,
          personalityId: pInfo.personalityId,
          cardName: cp.cardName,
          cmc: cp.cmc,
          isCommander: Boolean(cp.isCommander),
          target: cp.target || null,
        });
      }
    }
  }

  const decisionsByRound = new Map();
  for (const d of game.decisions || []) {
    const r = Math.max(1, d.round || 1);
    if (!decisionsByRound.has(r)) decisionsByRound.set(r, []);
    decisionsByRound.get(r).push(d);
  }

  const rounds = [];
  for (let r = 1; r <= maxRound; r++) {
    const rDecisions = decisionsByRound.get(r) || [];
    const rPlays = playsByRound.get(r) || [];

    // Determine who was perceived as tableLeader most often this round
    const leaderVotes = new Map();
    const boardSnapshots = new Map();
    const grudgeSnapshots = new Map();

    for (const d of rDecisions) {
      if (d.metrics?.tableLeader) {
        leaderVotes.set(
          d.metrics.tableLeader,
          (leaderVotes.get(d.metrics.tableLeader) || 0) + 1
        );
      }
      if (d.actionType === "CHOOSE_ATTACK_TARGET" && d.metrics?.opponentScores) {
        for (const [oppName, sc] of Object.entries(d.metrics.opponentScores)) {
          if (typeof sc.rawBoard === "number") {
            boardSnapshots.set(oppName, sc.rawBoard);
          }
          if (typeof sc.grudgeRaw === "number" && sc.grudgeRaw > 0) {
            if (!grudgeSnapshots.has(d.actor)) grudgeSnapshots.set(d.actor, {});
            grudgeSnapshots.get(d.actor)[oppName] = sc.grudgeRaw;
          }
        }
      }
    }

    let tableLeader = null;
    let bestVotes = 0;
    for (const [name, votes] of leaderVotes.entries()) {
      if (votes > bestVotes) {
        bestVotes = votes;
        tableLeader = name;
      }
    }

    const playerStates = [...playerByName.values()].map((p) => {
      const eliminatedBefore = p.eliminatedTurn != null && p.eliminatedTurn < r;
      const eliminatedThisRound = p.eliminatedTurn === r;
      const lands =
        p.cardStats?.landsByPlayerTurn?.[String(r)] ??
        (r > 8 ? p.cardStats?.maxLandsPlayed : null);
      return {
        seat: p.seat,
        name: p.name,
        shortName: p.shortName,
        personalityId: p.personalityId,
        alive: !eliminatedBefore && !eliminatedThisRound,
        eliminatedThisRound,
        eliminatedBefore,
        isLeader: tableLeader === p.name,
        boardScore: boardSnapshots.get(p.name) ?? null,
        lands,
        grudges: grudgeSnapshots.get(p.name) || {},
      };
    });

    const compactEvents = rDecisions.map((d) => {
      const actorInfo = playerByName.get(d.actor);
      const targetInfo = d.targetPlayer ? playerByName.get(d.targetPlayer) : null;
      const activeInfo = d.activePlayer ? playerByName.get(d.activePlayer) : null;
      const metrics = { ...(d.metrics || {}) };
      if (metrics.respondingToPlayer) {
        metrics.respondingToShort =
          playerByName.get(metrics.respondingToPlayer)?.shortName || metrics.respondingToPlayer;
      }
      return {
        seq: d.seq || 0,
        rawTurn: d.rawTurn || 0,
        activePlayer: d.activePlayer || null,
        activePlayerShort: activeInfo?.shortName || d.activePlayer || null,
        phase: d.phase || null,
        actor: d.actor,
        actorShort: actorInfo?.shortName || d.actor,
        actorPersonality: d.actorPersonality || actorInfo?.personalityId || "default",
        actionType: d.actionType,
        targetPlayer: d.targetPlayer || null,
        targetShort: targetInfo?.shortName || d.targetPlayer || null,
        cardName: d.cardName || null,
        reason: d.reason || null,
        summary: d.summary || "",
        metrics,
      };
    });

    // Build chronological per-turn buckets inside this Round (Turn 1 -> Turn 2 -> Turn 3 -> Turn 4)
    const turnsMap = new Map();
    const roundLifeSnapshot = {};
    const roundLandsListSnapshot = {};
    const roundBfNonLandsSnapshot = {};
    const roundGraveyardSnapshot = {};
    const roundHandCountSnapshot = {};
    const roundLibCountSnapshot = {};
    const roundCmdDmgSnapshot = {};
    for (const ev of compactEvents) {
      const tNum = ev.rawTurn || r;
      if (!turnsMap.has(tNum)) {
        const ownerName = ev.activePlayer || ev.actor;
        const ownerInfo = playerByName.get(ownerName);
        turnsMap.set(tNum, {
          rawTurn: tNum,
          activePlayer: ownerName,
          activePlayerShort: ownerInfo?.shortName || ownerName,
          activePlayerPersonality: ownerInfo?.personalityId || "default",
          lifeSnapshot: null,
          landsListSnapshot: null,
          battlefieldNonLandsSnapshot: null,
          graveyardSnapshot: null,
          handCountSnapshot: null,
          libraryCountSnapshot: null,
          commanderDamageSnapshot: null,
          boardStateSnapshot: null,
          debugZones: null,
          events: [],
        });
      }
      const turnBucket = turnsMap.get(tNum);
      if (ev.actionType === "TURN_START") {
        if (ev.metrics?.boardStateSnapshot) {
          turnBucket.boardStateSnapshot = ev.metrics.boardStateSnapshot;
        }
        if (ev.metrics?.lifeSnapshot) {
          turnBucket.lifeSnapshot = ev.metrics.lifeSnapshot;
          Object.assign(roundLifeSnapshot, ev.metrics.lifeSnapshot);
        }
        if (ev.metrics?.landsListSnapshot) {
          turnBucket.landsListSnapshot = ev.metrics.landsListSnapshot;
          Object.assign(roundLandsListSnapshot, ev.metrics.landsListSnapshot);
        }
        if (ev.metrics?.battlefieldNonLandsSnapshot) {
          turnBucket.battlefieldNonLandsSnapshot = ev.metrics.battlefieldNonLandsSnapshot;
          Object.assign(roundBfNonLandsSnapshot, ev.metrics.battlefieldNonLandsSnapshot);
        }
        if (ev.metrics?.graveyardSnapshot) {
          turnBucket.graveyardSnapshot = ev.metrics.graveyardSnapshot;
          Object.assign(roundGraveyardSnapshot, ev.metrics.graveyardSnapshot);
        }
        if (ev.metrics?.handSnapshot) {
          const hSnap = {};
          for (const [pName, arr] of Object.entries(ev.metrics.handSnapshot)) {
            const cnt = Array.isArray(arr) ? arr.length : 0;
            hSnap[pName] = cnt;
            roundHandCountSnapshot[pName] = cnt;
          }
          turnBucket.handCountSnapshot = hSnap;
        }
        if (ev.metrics?.libraryCountSnapshot) {
          turnBucket.libraryCountSnapshot = ev.metrics.libraryCountSnapshot;
          Object.assign(roundLibCountSnapshot, ev.metrics.libraryCountSnapshot);
        }
        if (ev.metrics?.commanderDamageSnapshot) {
          turnBucket.commanderDamageSnapshot = ev.metrics.commanderDamageSnapshot;
          Object.assign(roundCmdDmgSnapshot, ev.metrics.commanderDamageSnapshot);
        }
        if (ev.metrics?.handSnapshot || ev.metrics?.libraryTopSnapshot) {
          turnBucket.debugZones = {
            hand: ev.metrics.handSnapshot || {},
            libraryCount: ev.metrics.libraryCountSnapshot || {},
            libraryTop: ev.metrics.libraryTopSnapshot || {},
          };
        }
      } else {
        turnBucket.events.push(ev);
      }
    }
    const turns = [...turnsMap.values()].sort((a, b) => a.rawTurn - b.rawTurn);

    // Track each player's land list sequentially across the round (TURN_START overwrites, PLAY_LAND appends)
    const liveLandsByPlayer = new Map();
    for (const ev of compactEvents) {
      if (ev.actionType === "TURN_START" && ev.metrics?.landsListSnapshot) {
        for (const [pName, landsArr] of Object.entries(ev.metrics.landsListSnapshot)) {
          liveLandsByPlayer.set(pName, [...landsArr]);
        }
      } else if (ev.actionType === "PLAY_LAND" && ev.cardName) {
        const cur = liveLandsByPlayer.get(ev.actor) || [];
        cur.push(ev.cardName);
        liveLandsByPlayer.set(ev.actor, cur);
      }
    }
    for (const ps of playerStates) {
      if (roundLifeSnapshot[ps.name] != null) {
        ps.life = roundLifeSnapshot[ps.name];
      }
      if (liveLandsByPlayer.has(ps.name)) {
        ps.landsList = liveLandsByPlayer.get(ps.name);
        ps.lands = ps.landsList.length;
      }
      if (roundBfNonLandsSnapshot[ps.name]) {
        ps.battlefieldNonLands = roundBfNonLandsSnapshot[ps.name];
      }
      if (roundGraveyardSnapshot[ps.name]) {
        ps.graveyardList = roundGraveyardSnapshot[ps.name];
        ps.graveyardCount = ps.graveyardList.length;
      }
      if (roundHandCountSnapshot[ps.name] != null) {
        ps.handCount = roundHandCountSnapshot[ps.name];
      }
      if (roundLibCountSnapshot[ps.name] != null) {
        ps.libraryCount = roundLibCountSnapshot[ps.name];
      }
      if (roundCmdDmgSnapshot[ps.name]) {
        ps.commanderDamageTaken = roundCmdDmgSnapshot[ps.name];
      }
    }

    rounds.push({
      round: r,
      tableLeader,
      tableLeaderShort: tableLeader ? playerByName.get(tableLeader)?.shortName : null,
      playerStates,
      keyPlays: rPlays,
      turns,
      events: compactEvents.filter((e) => e.actionType !== "TURN_START"),
      commentary: null, // populated below
    });
  }

  return {
    players: [...playerByName.values()],
    rounds,
  };
}

/**
 * Generates immediate personality-flavored Japanese commentary from structured metrics
 * so the replay is watchable immediately before or without an external LLM call.
 */
function buildTemplateCommentary(game, players, rounds) {
  const playerMap = new Map(players.map((p) => [p.name, p]));
  const winner = players.find((p) => p.won);
  const matchTitle = winner
    ? `【${winner.personalityName}】${winner.commander || winner.shortName}、${game.totalRounds}ラウンドの混戦を制す！`
    : `決着つかず！${game.totalRounds}ラウンドの大消耗戦`;

  const matchSummary = winner
    ? `${players.map((p) => `${p.shortName}(${p.personalityName})`).join("・")}の4人による統率者戦。最後は${winner.shortName}（${winner.personalityName}）が${game.totalRounds}ラウンド目で卓を制圧しました。`
    : `4人の駆け引きが拮抗し、${game.totalRounds}ラウンドに及ぶ長期戦の末に引き分けとなりました。`;

  const roundCommentaries = rounds.map((r) => {
    const elims = r.events.filter((e) => e.actionType === "PLAYER_ELIMINATED");
    const cmdCasts = r.keyPlays.filter((k) => k.isCommander);
    const stealths = r.events.filter((e) => e.actionType === "HOLD_BACK_STEALTH");
    const spares = r.events.filter((e) => e.actionType === "SPARE_ALLY_COOPERATION");
    const grudges = r.events.filter(
      (e) => e.actionType === "CHOOSE_ATTACK_TARGET" && e.reason === "GRUDGE_RETALIATION"
    );
    const attacks = r.events.filter((e) => e.actionType === "DECLARE_ATTACKERS");

    // Announcer line
    const parts = [];
    if (r.round === 1) {
      parts.push("さあ、4人統率者戦の開幕です！まずは各プレイヤーがマナ基盤を整え、序盤の主導権を伺います。");
    } else if (elims.length > 0) {
      const names = elims.map((e) => e.actorShort).join("・");
      parts.push(`第${r.round}ラウンド、ついに激動の瞬間！${names}が戦線から脱落しました！`);
    } else if (r.tableLeaderShort) {
      parts.push(`第${r.round}ラウンド、現在のトップ脅威は${r.tableLeaderShort}！卓全体の視線が一点に集まります。`);
    } else {
      parts.push(`第${r.round}ラウンド、盤面は均衡を保ちつつ中盤の駆け引きが続きます。`);
    }

    if (cmdCasts.length > 0) {
      parts.push(
        cmdCasts
          .slice(0, 2)
          .map((c) => `${c.actorShort}が統率者《${c.cardName}》を戦場へ送り出します。`)
          .join("")
      );
    }
    if (attacks.length > 0) {
      const bigAtk = [...attacks].sort(
        (a, b) => (b.metrics?.attackerCount || 0) - (a.metrics?.attackerCount || 0)
      )[0];
      parts.push(
        `${bigAtk.actorShort}が${bigAtk.targetShort}へ${bigAtk.metrics?.attackerCount || 1}体でアタック！`
      );
    }

    const innerVoices = [];
    const tableTalk = [];

    for (const g of grudges.slice(0, 2)) {
      const p = playerMap.get(g.actor);
      const grudgeVal = g.metrics?.opponentScores?.[g.targetPlayer]?.grudgeBonus ?? 0;
      innerVoices.push({
        actor: g.actor,
        actorShort: g.actorShort,
        personalityId: g.actorPersonality,
        mood: "報復",
        thought: `${g.targetShort}め…さっきの恨み（怨恨ボーナス+${grudgeVal}）は絶対に返してやる。他のやつは後回しだ！`,
      });
      tableTalk.push({
        speaker: g.actor,
        speakerShort: g.actorShort,
        personalityId: g.actorPersonality,
        targetShort: g.targetShort,
        line: p?.personalityId === "avenger"
          ? `おい${g.targetShort}、さっきの借りを返しに来たぞ！覚悟しろ！`
          : `${g.targetShort}、やり返させてもらうよ。`,
      });
    }

    for (const sp of spares.slice(0, 1)) {
      const actualLeaderName = sp.metrics?.tableLeader
        ? playerMap.get(sp.metrics.tableLeader)?.shortName || sp.metrics.tableLeader
        : r.tableLeaderShort && r.tableLeaderShort !== sp.actorShort
        ? r.tableLeaderShort
        : "トップの相手";
      innerVoices.push({
        actor: sp.actor,
        actorShort: sp.actorShort,
        personalityId: sp.actorPersonality,
        mood: "協調",
        thought: `今は${sp.targetShort}を削る場合じゃない。トップの${actualLeaderName}を止めるために戦力を温存しよう。`,
      });
      tableTalk.push({
        speaker: sp.actor,
        speakerShort: sp.actorShort,
        personalityId: sp.actorPersonality,
        targetShort: sp.targetShort,
        line: `${sp.targetShort}、今回は殴らずに見逃すよ。一緒に${actualLeaderName}を止めよう！`,
      });
    }

    for (const st of stealths.slice(0, 1)) {
      innerVoices.push({
        actor: st.actor,
        actorShort: st.actorShort,
        personalityId: st.actorPersonality,
        mood: "潜伏",
        thought: `今《${st.cardName}》まで出すと目立ちすぎて3人から袋叩きにされる…。ここは手札に温存してヘイトを逸らそう。`,
      });
    }

    // Add at least one inner voice for the primary attacker or leader targeter if none yet
    if (innerVoices.length === 0) {
      const choice = r.events.find((e) => e.actionType === "CHOOSE_ATTACK_TARGET");
      if (choice) {
        const thoughtByReason = {
          COOPERATE_AGAINST_LEADER: `${choice.targetShort}がこのまま走ると止まらない。今は最優先で圧力をかけるべきだ。`,
          LOW_LIFE_FINISH: `${choice.targetShort}のライフはもうわずか…ここで一気に落とし切れる！`,
          CHAOTIC_WHIM: `計算なんてつまらない！なんとなく${choice.targetShort}に突っ込んでみるか！`,
          HIGHEST_THREAT: `盤面評価で一番危険なのは${choice.targetShort}だな。ここを削っておこう。`,
        };
        innerVoices.push({
          actor: choice.actor,
          actorShort: choice.actorShort,
          personalityId: choice.actorPersonality,
          mood: choice.reason === "COOPERATE_AGAINST_LEADER" ? "警戒" : "狙撃",
          thought: thoughtByReason[choice.reason] || thoughtByReason.HIGHEST_THREAT,
        });
      }
    }

    if (elims.length > 0) {
      const el = elims[0];
      tableTalk.push({
        speaker: el.actor,
        speakerShort: el.actorShort,
        personalityId: el.actorPersonality,
        targetShort: null,
        line: "くっ、ここまでか…！あとは頼んだぞ。",
      });
    }

    return {
      round: r.round,
      announcer: parts.join(" "),
      innerVoices,
      tableTalk,
    };
  });

  return {
    source: "template-fallback",
    matchTitle,
    matchSummary,
    mvpQuote: winner
      ? `${winner.shortName}（${winner.personalityName}）: 「最後まで生き残った者が勝者だ。」`
      : "「誰一人として譲らない壮絶な一戦だった。」",
    rounds: roundCommentaries,
  };
}

function buildOneShotLlmPrompt(game, players, rounds) {
  const compactRounds = rounds.map((r) => ({
    round: r.round,
    tableLeader: r.tableLeaderShort,
    commanderCasts: r.keyPlays
      .filter((k) => k.isCommander)
      .map((k) => `${k.actorShort}:${k.cardName}`),
    notableSpells: r.keyPlays
      .filter((k) => !k.isCommander && k.cmc >= 3)
      .slice(0, 6)
      .map((k) => `${k.actorShort}:${k.cardName}(CMC${k.cmc})`),
    keyDecisions: r.events
      .filter((e) =>
        [
          "CHOOSE_ATTACK_TARGET",
          "DECLARE_ATTACKERS",
          "SPARE_ALLY_COOPERATION",
          "HOLD_BACK_STEALTH",
          "ADJUST_AGGRESSION",
          "CAST_TARGETED_SPELL",
          "PLAYER_ELIMINATED",
        ].includes(e.actionType)
      )
      .map((e) => {
        const base = {
          actor: e.actorShort,
          persona: e.actorPersonality,
          type: e.actionType,
          target: e.targetShort,
          card: e.cardName,
          reason: e.reason,
        };
        if (e.actionType === "CHOOSE_ATTACK_TARGET" && e.targetPlayer && e.metrics?.opponentScores?.[e.targetPlayer]) {
          const sc = e.metrics.opponentScores[e.targetPlayer];
          base.score = {
            board: sc.rawBoard,
            grudge: sc.grudgeBonus,
            leader: sc.leaderBonus,
            total: sc.total,
          };
        }
        return base;
      }),
  }));

  const payload = {
    totalRounds: game.totalRounds,
    isDraw: game.isDraw,
    winner: players.find((p) => p.won)
      ? {
          shortName: players.find((p) => p.won).shortName,
          commander: players.find((p) => p.won).commander,
          personality: players.find((p) => p.won).personalityName,
        }
      : null,
    players: players.map((p) => ({
      seat: p.seat,
      name: p.name,
      shortName: p.shortName,
      commander: p.commander,
      personalityId: p.personalityId,
      personalityName: p.personalityName,
      speechStyle: (PERSONALITY_META[p.personalityId] || PERSONALITY_META.default).speechStyle,
      eliminatedTurn: p.eliminatedTurn,
      won: p.won,
    })),
    rounds: compactRounds,
  };

  return `# 1回呼び出し用プロンプト：MTG統率者戦 観戦実況・心の声・テーブルトーク生成

あなたはマジック：ザ・ギャザリング（統率者戦）の熱い実況アナウンサー兼脚本家です。
以下の試合ログ（1試合分）を読み、観戦者が思わず笑ったり熱くなったりする **「試合の実況（announcer）」「各Botの心の声（innerVoices）」「卓上のテーブルトーク（tableTalk）」** を、**1回の応答でJSON形式のみ** で生成してください。

## 演出ルール
- 各Botの性格と口調を明確に描き分けること（特に「表向きのテーブルトーク」と「裏の本音（心の声）」のギャップを面白くする！）。
  - **慎重派 (\`cautious\`)**: 表は丁寧で控えめだが、内心は計算高くヘイト管理や温存（HOLD_BACK_STEALTH）を重視。
  - **最強ハンター (\`hunter\`)**: 盤面のトップ（魔王）を指差し、他プレイヤーに包囲網を呼びかける強気な狩人。
  - **復讐鬼 (\`avenger\`)**: 自分を殴った・妨害した相手への怨恨（GRUDGE_RETALIATION）を根に持ち、熱く報復を宣言。
  - **気まぐれ (\`chaotic\`)**: 予測不能なノリで場をかき回すトリックスター。
  - **冷静 (\`calm\`)**: 淡々と盤面確率を分析するクールな軍師。
- 必ず実在のカード名・統率者名・判断根拠（怨恨・トップ警戒・見逃し協調・ステルス温存など）を自然に織り込むこと。
- 全ラウンド（1〜${game.totalRounds}）分を漏れなく生成すること。各ラウンドは実況1文〜2文、心の声1〜3件、テーブルトーク1〜2件程度に凝縮する。

## 出力JSONスキーマ（このJSONのみ出力すること）
\`\`\`json
{
  "source": "llm-commentary",
  "matchTitle": "キャッチーな日本語の試合タイトル",
  "matchSummary": "試合全体の流れと名場面をまとめた2〜3文のあらすじ",
  "mvpQuote": "この試合を象徴する名セリフ1つ",
  "rounds": [
    {
      "round": 1,
      "announcer": "実況コメント",
      "innerVoices": [
        {
          "actor": "プレイヤーのフル名（例: Ai(1)-Starter Commander - White）",
          "actorShort": "P1 White",
          "personalityId": "cautious",
          "mood": "警戒 / 報復 / 協調 / 潜伏 / 余裕 / 焦り / 闘志 など2〜3文字",
          "thought": "本音・心の声"
        }
      ],
      "tableTalk": [
        {
          "speaker": "プレイヤーのフル名",
          "speakerShort": "P2 Blue",
          "personalityId": "hunter",
          "targetShort": "P1 White または null",
          "line": "卓上での発言・交渉・煽り"
        }
      ]
    }
  ]
}
\`\`\`

## 試合ログデータ
\`\`\`json
${JSON.stringify(payload, null, 2)}
\`\`\`
`;
}

async function callLlmOneShot(mode, model, prompt) {
  if (mode === "gemini") {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) throw new Error("GEMINI_API_KEY environment variable is not set.");
    const modelName = model || "gemini-2.5-flash";
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { responseMimeType: "application/json", temperature: 0.8 },
      }),
    });
    if (!res.ok) throw new Error(`Gemini API error ${res.status}: ${await res.text()}`);
    const data = await res.json();
    const text = data.candidates?.[0]?.content?.parts?.[0]?.text || "";
    return extractJson(text);
  }

  if (mode === "openai") {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) throw new Error("OPENAI_API_KEY environment variable is not set.");
    const modelName = model || "gpt-4o-mini";
    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: modelName,
        response_format: { type: "json_object" },
        messages: [{ role: "user", content: prompt }],
        temperature: 0.8,
      }),
    });
    if (!res.ok) throw new Error(`OpenAI API error ${res.status}: ${await res.text()}`);
    const data = await res.json();
    const text = data.choices?.[0]?.message?.content || "";
    return extractJson(text);
  }

  throw new Error(`Unsupported LLM mode: ${mode}`);
}

function extractJson(text) {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const raw = fenced ? fenced[1].trim() : text.trim();
  return JSON.parse(raw);
}

function applyCommentary(replay, commentary) {
  replay.commentaryMeta = {
    source: commentary.source || "llm-commentary",
    matchTitle: commentary.matchTitle || replay.commentaryMeta?.matchTitle || "MTG統率者戦リプレイ",
    matchSummary: commentary.matchSummary || replay.commentaryMeta?.matchSummary || "",
    mvpQuote: commentary.mvpQuote || replay.commentaryMeta?.mvpQuote || "",
    updatedAt: new Date().toISOString(),
  };

  const byRound = new Map();
  for (const rc of commentary.rounds || []) {
    byRound.set(Number(rc.round), rc);
  }
  for (const r of replay.rounds) {
    const rc = byRound.get(r.round);
    if (rc) {
      r.commentary = {
        announcer: rc.announcer || "",
        innerVoices: Array.isArray(rc.innerVoices) ? rc.innerVoices : [],
        tableTalk: Array.isArray(rc.tableTalk) ? rc.tableTalk : [],
      };
    }
  }
}

function updateReplayManifest() {
  fs.mkdirSync(REPLAYS_DIR, { recursive: true });
  const entries = [];
  for (const file of fs.readdirSync(REPLAYS_DIR)) {
    if (!file.endsWith(".json") || file === "index.json") continue;
    try {
      const data = JSON.parse(fs.readFileSync(path.join(REPLAYS_DIR, file), "utf8"));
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
      // skip invalid file
    }
  }
  entries.sort((a, b) => (b.generatedAt || "").localeCompare(a.generatedAt || ""));
  fs.writeFileSync(
    path.join(REPLAYS_DIR, "index.json"),
    JSON.stringify({ updatedAt: new Date().toISOString(), replays: entries }, null, 2),
    "utf8"
  );
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  fs.mkdirSync(REPLAYS_DIR, { recursive: true });

  // Merge mode: inject LLM commentary JSON into an existing replay
  if (opts.merge) {
    if (!opts.target) {
      throw new Error("--merge requires --target <replay.json>");
    }
    const commentary = extractJson(fs.readFileSync(path.resolve(opts.merge), "utf8"));
    const targetPath = path.resolve(opts.target);
    const replay = JSON.parse(fs.readFileSync(targetPath, "utf8"));
    applyCommentary(replay, commentary);
    fs.writeFileSync(targetPath, JSON.stringify(replay, null, 2), "utf8");
    updateReplayManifest();
    console.log(`Merged commentary (${replay.commentaryMeta.source}) into ${targetPath}`);
    return;
  }

  if (!opts.input) {
    console.error("Usage: node scripts/generate_spectator.mjs <matchLog.json> [--game 1] [--name replay_id] [--mode prompt|gemini|openai]");
    process.exit(1);
  }

  const batch = JSON.parse(fs.readFileSync(path.resolve(opts.input), "utf8"));
  const games = batch.games || [];
  const game = games.find((g) => g.gameIndex === opts.game) || games[opts.game - 1];
  if (!game) {
    throw new Error(`Game #${opts.game} not found in ${opts.input} (total: ${games.length})`);
  }

  // Normalize timeout draw if reading pre-fix logs
  const winners = (game.players || []).filter((p) => p.won);
  const effectiveDraw =
    Boolean(game.isDraw) ||
    String(game.endReason || "").toLowerCase() === "draw" ||
    winners.length !== 1;
  const normalizedGame = {
    ...game,
    isDraw: effectiveDraw,
    winner: effectiveDraw ? null : game.winner,
  };

  const { players, rounds } = buildRoundTimeline(normalizedGame);
  const baseName =
    opts.name || `${path.basename(opts.input, ".json")}_game${normalizedGame.gameIndex}`;
  const outReplayPath = path.join(REPLAYS_DIR, `${baseName}.json`);
  const outPromptPath = path.join(REPLAYS_DIR, `${baseName}_llm_prompt.md`);

  const winnerPlayer = players.find((p) => p.won) || null;
  const replay = {
    schemaVersion: "1.0",
    id: baseName,
    generatedAt: new Date().toISOString(),
    sourceLog: path.basename(opts.input),
    gameIndex: normalizedGame.gameIndex,
    totalRounds: normalizedGame.totalRounds,
    durationMs: normalizedGame.durationMs,
    isDraw: normalizedGame.isDraw,
    endReason: normalizedGame.endReason,
    winner: winnerPlayer
      ? {
          seat: winnerPlayer.seat,
          name: winnerPlayer.name,
          shortName: winnerPlayer.shortName,
          deckName: winnerPlayer.deckName,
          commander: winnerPlayer.commander,
          personalityId: winnerPlayer.personalityId,
          personalityName: winnerPlayer.personalityName,
        }
      : null,
    players,
    rounds,
    commentaryMeta: null,
  };

  const promptText = buildOneShotLlmPrompt(normalizedGame, players, rounds);
  fs.writeFileSync(outPromptPath, promptText, "utf8");

  if (opts.mode === "gemini" || opts.mode === "openai") {
    console.log(`Calling ${opts.mode} API (1-shot commentary for ${rounds.length} rounds)...`);
    const llmCommentary = await callLlmOneShot(opts.mode, opts.model, promptText);
    applyCommentary(replay, llmCommentary);
  } else {
    const fallback = buildTemplateCommentary(normalizedGame, players, rounds);
    applyCommentary(replay, fallback);
  }

  fs.writeFileSync(outReplayPath, JSON.stringify(replay, null, 2), "utf8");
  updateReplayManifest();

  console.log(`Spectator replay written to: ${outReplayPath}`);
  console.log(`1-shot LLM prompt saved to:  ${outPromptPath}`);
  console.log(`Commentary source:           ${replay.commentaryMeta.source}`);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
