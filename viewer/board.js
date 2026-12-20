/**
 * Top-Down Overhead Tabletop Replay Board (Step 2) for MtgCmdBot Studio.
 * Renders a 2x2 clockwise 4-player Commander tabletop with:
 *  - 2-tier card image zones (Upper: Creatures/Non-lands/Tokens, Lower: Land card images)
 *  - Authentic tapped state rotation & indicator for both non-lands and lands
 *  - Token creation events & distinct token card styling
 *  - Center stack overlay with Japanese trigger/ability effect descriptions
 *  - SVG attack arrows, damage flashes, step-by-step playback, and synced commentary
 */
(() => {
  const PERSONA_STYLE = {
    cautious: { emoji: "🛡️", label: "慎重派", color: "#38bdf8" },
    hunter: { emoji: "🎯", label: "最強ハンター", color: "#f59e0b" },
    avenger: { emoji: "🔥", label: "復讐鬼", color: "#ef4444" },
    chaotic: { emoji: "🎲", label: "気まぐれ", color: "#c084fc" },
    calm: { emoji: "🧠", label: "冷静", color: "#34d399" },
    default: { emoji: "⚔️", label: "標準", color: "#94a3b8" },
  };

  const PHASE_LABELS = {
    UNTAP: "アンタップ",
    UPKEEP: "アップキープ",
    DRAW: "ドロー",
    MAIN1: "第1メイン",
    COMBAT_BEGIN: "戦闘開始",
    COMBAT_DECLARE_ATTACKERS: "攻撃宣言",
    COMBAT_DECLARE_BLOCKERS: "ブロック宣言",
    COMBAT_FIRST_STRIKE_DAMAGE: "先制ダメージ",
    COMBAT_DAMAGE: "戦闘ダメージ",
    COMBAT_END: "戦闘終了",
    MAIN2: "第2メイン",
    END_OF_TURN: "終了ステップ",
    CLEANUP: "クリンナップ",
  };

  const BOARD_EVENT_TYPES = new Set([
    "PLAY_LAND",
    "TOKEN_CREATED",
    "CAST_SPELL",
    "CAST_TARGETED_SPELL",
    "ACTIVATE_ABILITY",
    "TRIGGER_ABILITY",
    "SPELL_RESOLVED",
    "DECLARE_ATTACKERS",
    "DECLARE_BLOCKERS",
    "PLAYER_DAMAGED",
    "PLAYER_ELIMINATED",
    "CHOOSE_ATTACK_TARGET",
    "SPARE_ALLY_COOPERATION",
    "HOLD_BACK_STEALTH",
  ]);

  const bState = {
    replay: null,
    container: null,
    steps: [],
    stepIndex: 0,
    playTimer: null,
    speedMs: 1400,
  };

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function trCard(name) {
    return window.CardI18n ? window.CardI18n.tr(name) : String(name ?? "");
  }

  function formatEffectJa(cardName, stackDesc, isSpell = false) {
    if (!stackDesc && !cardName) return "";
    if (window.CardI18n?.formatResolutionJa) {
      return window.CardI18n.formatResolutionJa(cardName, stackDesc || "", isSpell);
    }
    return String(stackDesc || "").replace(/\s*\(\d+\)/g, "");
  }

  function personaInfo(id) {
    return PERSONA_STYLE[id] || PERSONA_STYLE.default;
  }

  function scryfallSmallUrl(enName) {
    const clean = String(enName || "").trim();
    if (!clean) return "";
    return `https://api.scryfall.com/cards/named?exact=${encodeURIComponent(clean)}&format=image&version=small`;
  }

  const COUNTER_JA_MAP = {
    "+1/+1": "+1/+1",
    "-1/-1": "-1/-1",
    loyalty: "忠誠",
    charge: "蓄積",
    flying: "飛行",
    firststrike: "先制",
    "first strike": "先制",
    doublestrike: "二段",
    "double strike": "二段",
    deathtouch: "接死",
    lifelink: "絆魂",
    trample: "トランプル",
    vigilance: "警戒",
    hexproof: "呪禁",
    indestructible: "破壊不能",
    menace: "威迫",
    reach: "到達",
    shield: "盾",
    stun: "麻痺",
    oil: "油",
    lore: "伝承",
    time: "時間",
    energy: "エネルギー",
    finality: "最終",
  };

  function formatCounterBadge(c) {
    const label = COUNTER_JA_MAP[String(c.type || "").toLowerCase()] || c.type;
    if (label === "+1/+1" || label === "-1/-1") {
      return c.count > 1 ? `${label}×${c.count}` : label;
    }
    return c.count > 1 ? `${label} ${c.count}` : label;
  }

  /**
   * Parses Forge snapshot strings like:
   *  - "Plains[T]"
   *  - "Giada, Font of Hope (2/2)[C:+1/+1=2][T]"
   *  - "Thopter (1/1)[TOK]"
   *  - "Thopter (1/1)[TOK][T]"
   */
  function parseCardEntry(raw) {
    let str = String(raw || "").trim();
    const tapped = /\[T\]/.test(str);
    const isToken = /\[TOK\]/.test(str) || /\btoken\b/i.test(str);
    const counters = [];
    const cMatch = str.match(/\[C:([^\]]+)\]/);
    if (cMatch) {
      for (const part of cMatch[1].split(",")) {
        const eqIdx = part.lastIndexOf("=");
        if (eqIdx > 0) {
          const type = part.slice(0, eqIdx).trim();
          const count = Number(part.slice(eqIdx + 1).trim()) || 0;
          if (type && count > 0) counters.push({ type, count });
        }
      }
    }
    str = str
      .replace(/\[C:[^\]]+\]/g, "")
      .replace(/\[T\]/g, "")
      .replace(/\[TOK\]/g, "")
      .trim();
    const m = str.match(/^(.+?)\s*\((\d+\/\d+|\*\/\*|[+\-\d*]+\/[+\-\d*]+)\)$/);
    if (m) {
      return { name: m[1].trim(), pt: m[2].trim(), isCreature: true, tapped, isToken, counters };
    }
    return { name: str, pt: null, isCreature: false, tapped, isToken, counters };
  }

  function cardRefHtml(enName) {
    const raw = String(enName ?? "").trim();
    if (!raw) return "";
    const ja = trCard(raw);
    return `<span class="card-ref" data-card-en="${esc(raw)}">《${esc(ja)}》</span>`;
  }

  function formatTargetHtml(targetDesc) {
    if (!targetDesc) return "";
    return String(targetDesc).replace(/\[([^\]]+)\]/g, (_, inner) => {
      const cleaned = inner.replace(/\s*\(\d+\)\s*$/, "").trim();
      if (!cleaned) return "";
      const ja = trCard(cleaned);
      if (ja !== cleaned || /^[A-Za-z]/.test(cleaned)) {
        return `<span class="card-ref" data-card-en="${esc(cleaned)}">《${esc(ja)}》</span>`;
      }
      return esc(cleaned);
    });
  }

  function buildSteps(replay) {
    const steps = [];
    const rounds = replay?.rounds || [];

    for (let rIdx = 0; rIdx < rounds.length; rIdx++) {
      const roundObj = rounds[rIdx];
      const turns = Array.isArray(roundObj.turns) && roundObj.turns.length > 0 ? roundObj.turns : null;

      if (turns) {
        for (let tIdx = 0; tIdx < turns.length; tIdx++) {
          const turn = turns[tIdx];
          steps.push({
            kind: "TURN_START",
            round: roundObj.round,
            roundIndex: rIdx,
            rawTurn: turn.rawTurn,
            activePlayer: turn.activePlayer,
            activePlayerShort: turn.activePlayerShort,
            activePlayerPersonality: turn.activePlayerPersonality,
            phase: "UPKEEP",
            turn,
            roundObj,
            ev: null,
          });

          for (const ev of turn.events || []) {
            if (!BOARD_EVENT_TYPES.has(ev.actionType)) continue;
            steps.push({
              kind: ev.actionType,
              round: roundObj.round,
              roundIndex: rIdx,
              rawTurn: turn.rawTurn,
              activePlayer: turn.activePlayer,
              activePlayerShort: turn.activePlayerShort,
              activePlayerPersonality: turn.activePlayerPersonality,
              phase: ev.phase || "MAIN1",
              turn,
              roundObj,
              ev,
            });
          }
        }
      } else {
        steps.push({
          kind: "TURN_START",
          round: roundObj.round,
          roundIndex: rIdx,
          rawTurn: roundObj.round,
          activePlayer: replay.players?.[0]?.name || "",
          activePlayerShort: replay.players?.[0]?.shortName || "",
          activePlayerPersonality: replay.players?.[0]?.personalityId || "default",
          phase: "MAIN1",
          turn: null,
          roundObj,
          ev: null,
        });
      }
    }
    return steps;
  }

  /**
   * Fallback for older replays without stackDescription on TRIGGER_ABILITY:
   * looks ahead for the matching SPELL_RESOLVED event's stackDescription.
   */
  function findResolvedStackDesc(steps, fromIdx, cardName) {
    const targetLower = String(cardName || "").trim().toLowerCase();
    if (!targetLower) return "";
    for (let j = fromIdx + 1; j < Math.min(steps.length, fromIdx + 12); j++) {
      const s = steps[j];
      if (s.kind === "TURN_START") break;
      if (
        s.kind === "SPELL_RESOLVED" &&
        String(s.ev?.cardName || "").trim().toLowerCase() === targetLower &&
        s.ev?.metrics?.stackDescription
      ) {
        return s.ev.metrics.stackDescription;
      }
    }
    return "";
  }

  function willBeOnBattlefieldNextTurn(steps, fromIdx, actorName, cardName) {
    const targetLower = String(cardName || "").trim().toLowerCase();
    if (!targetLower) return false;
    for (let j = fromIdx + 1; j < steps.length; j++) {
      const s = steps[j];
      if (s.kind === "TURN_START") {
        const snap =
          s.turn?.boardStateSnapshot?.nonLands?.[actorName] ||
          s.turn?.battlefieldNonLandsSnapshot?.[actorName];
        if (Array.isArray(snap)) {
          return snap.some((entry) => parseCardEntry(entry).name.toLowerCase() === targetLower);
        }
        const ps = (s.roundObj?.playerStates || []).find((p) => p.name === actorName);
        if (Array.isArray(ps?.battlefieldNonLands)) {
          return ps.battlefieldNonLands.some((entry) => parseCardEntry(entry).name.toLowerCase() === targetLower);
        }
        return false;
      }
    }
    const lastRound = steps[fromIdx]?.roundObj;
    const ps = (lastRound?.playerStates || []).find((p) => p.name === actorName);
    if (Array.isArray(ps?.battlefieldNonLands)) {
      return ps.battlefieldNonLands.some((entry) => parseCardEntry(entry).name.toLowerCase() === targetLower);
    }
    return false;
  }

  function applyBoardSnapshot(playerOrder, boardSnap, untapPlayerName = null) {
    if (!boardSnap) return { applied: false, hasZones: false };
    let applied = false;
    let hasZones = false;
    for (const p of playerOrder) {
      if (boardSnap.lands && Array.isArray(boardSnap.lands[p.name])) {
        p.lands = boardSnap.lands[p.name].map((entry) => {
          const parsed = parseCardEntry(entry);
          if (untapPlayerName && p.name === untapPlayerName) parsed.tapped = false;
          return { ...parsed, isNew: false };
        });
        applied = true;
      }
      if (boardSnap.nonLands && Array.isArray(boardSnap.nonLands[p.name])) {
        p.battlefield = boardSnap.nonLands[p.name].map((entry) => {
          const parsed = parseCardEntry(entry);
          if (untapPlayerName && p.name === untapPlayerName) parsed.tapped = false;
          return { ...parsed, isNew: false };
        });
        applied = true;
      }
      if (boardSnap.hand && typeof boardSnap.hand[p.name] === "number") {
        p.handCount = boardSnap.hand[p.name];
        hasZones = true;
      }
      if (boardSnap.lib && typeof boardSnap.lib[p.name] === "number") {
        p.libraryCount = boardSnap.lib[p.name];
        hasZones = true;
      }
      if (boardSnap.gy && Array.isArray(boardSnap.gy[p.name])) {
        p.graveyard = [...boardSnap.gy[p.name]];
        hasZones = true;
      }
    }
    return { applied, hasZones };
  }

  function computeBoardState(replay, steps, targetIdx) {
    const playersByName = new Map();
    const playerOrder = (replay.players || []).map((p) => {
      const obj = {
        seat: p.seat,
        name: p.name,
        shortName: p.shortName,
        personalityId: p.personalityId,
        personalityName: p.personalityName,
        commander: p.commander || "",
        life: 40,
        lands: [], // [{ name, pt, isCreature, tapped, isToken, isNew }]
        battlefield: [], // [{ name, pt, isCreature, tapped, isToken, isNew }]
        graveyard: [],
        handCount: 7,
        libraryCount: 92,
        commanderDamageTaken: {},
        grudges: {},
        alive: true,
        eliminatedRound: null,
        isLeader: false,
        boardScore: null,
        damageFlash: null,
      };
      playersByName.set(p.name, obj);
      return obj;
    });

    const stack = [];
    let activeAttacks = [];
    let activeBlocks = [];
    let activePlayer = playerOrder[0]?.name || "";
    let currentPhase = "UPKEEP";
    let currentRoundObj = replay.rounds?.[0] || null;
    let highlightedCard = null; // { player, card, kind }

    const endIdx = Math.min(targetIdx, steps.length - 1);

    for (let i = 0; i <= endIdx; i++) {
      const step = steps[i];
      const isCurrent = i === endIdx;
      currentRoundObj = step.roundObj;
      if (step.activePlayer) activePlayer = step.activePlayer;
      if (step.phase) currentPhase = step.phase;

      for (const p of playerOrder) p.damageFlash = null;
      highlightedCard = null;

      if (
        step.phase === "MAIN2" ||
        step.phase === "END_OF_TURN" ||
        step.phase === "CLEANUP" ||
        step.phase === "COMBAT_END"
      ) {
        activeAttacks = [];
        activeBlocks = [];
      }

      if (step.kind === "TURN_START") {
        stack.length = 0;
        activeAttacks = [];
        activeBlocks = [];
        const turn = step.turn;
        const rStates = step.roundObj?.playerStates || [];

        const snapRes = applyBoardSnapshot(
          playerOrder,
          turn?.boardStateSnapshot,
          step.activePlayer
        );
        const hasFullBoardSnap = snapRes.applied;

        for (const p of playerOrder) {
          const ps = rStates.find((x) => x.name === p.name);
          if (ps) {
            p.isLeader = Boolean(ps.isLeader);
            p.boardScore = ps.boardScore;
            p.grudges = ps.grudges || {};
            if (ps.eliminatedBefore) {
              p.alive = false;
              if (p.eliminatedRound == null) p.eliminatedRound = Math.max(1, step.round - 1);
            }
          }

          if (turn?.lifeSnapshot && typeof turn.lifeSnapshot[p.name] === "number") {
            p.life = turn.lifeSnapshot[p.name];
          } else if (ps && typeof ps.life === "number") {
            p.life = ps.life;
          }

          if (!hasFullBoardSnap) {
            if (turn?.landsListSnapshot && Array.isArray(turn.landsListSnapshot[p.name])) {
              p.lands = turn.landsListSnapshot[p.name].map((e) => ({ ...parseCardEntry(e), isNew: false }));
            } else if (ps && Array.isArray(ps.landsList)) {
              p.lands = ps.landsList.map((e) => ({ ...parseCardEntry(e), isNew: false }));
            }

            if (turn?.battlefieldNonLandsSnapshot && Array.isArray(turn.battlefieldNonLandsSnapshot[p.name])) {
              p.battlefield = turn.battlefieldNonLandsSnapshot[p.name].map((e) => ({
                ...parseCardEntry(e),
                isNew: false,
              }));
            } else if (ps && Array.isArray(ps.battlefieldNonLands)) {
              p.battlefield = ps.battlefieldNonLands.map((e) => ({
                ...parseCardEntry(e),
                isNew: false,
              }));
            }
          }

          if (turn?.graveyardSnapshot && Array.isArray(turn.graveyardSnapshot[p.name])) {
            p.graveyard = [...turn.graveyardSnapshot[p.name]];
          } else if (ps && Array.isArray(ps.graveyardList)) {
            p.graveyard = [...ps.graveyardList];
          }

          if (turn?.handCountSnapshot && typeof turn.handCountSnapshot[p.name] === "number") {
            p.handCount = turn.handCountSnapshot[p.name];
          } else if (turn?.debugZones?.hand && Array.isArray(turn.debugZones.hand[p.name])) {
            p.handCount = turn.debugZones.hand[p.name].length;
          } else if (ps && typeof ps.handCount === "number") {
            p.handCount = ps.handCount;
          }

          if (turn?.libraryCountSnapshot && typeof turn.libraryCountSnapshot[p.name] === "number") {
            p.libraryCount = turn.libraryCountSnapshot[p.name];
          } else if (turn?.debugZones?.libraryCount && typeof turn.debugZones.libraryCount[p.name] === "number") {
            p.libraryCount = turn.debugZones.libraryCount[p.name];
          } else if (ps && typeof ps.libraryCount === "number") {
            p.libraryCount = ps.libraryCount;
          }

          if (turn?.commanderDamageSnapshot && turn.commanderDamageSnapshot[p.name]) {
            p.commanderDamageTaken = { ...turn.commanderDamageSnapshot[p.name] };
          } else if (ps && ps.commanderDamageTaken) {
            p.commanderDamageTaken = { ...ps.commanderDamageTaken };
          }

          // Forge's GameEventTurnBegan fires before the Draw step; in multiplayer Commander
          // every player draws 1 card on their turn (including Turn 1), so reflect the
          // active player's draw step now instead of lagging by 1 turn.
          if (p.name === step.activePlayer && p.alive && p.libraryCount > 0) {
            p.handCount += 1;
            p.libraryCount -= 1;
          }
        }
        continue;
      }

      const ev = step.ev;
      if (!ev) continue;
      const actor = playersByName.get(ev.actor);
      const evSnapRes = applyBoardSnapshot(playerOrder, ev.metrics?.boardStateSnapshot, null);
      const hasEvBoardSnap = evSnapRes.applied;
      const hasEvZoneSnap = evSnapRes.hasZones;

      switch (ev.actionType) {
        case "PLAY_LAND": {
          if (actor && ev.cardName) {
            if (!hasEvBoardSnap) {
              actor.lands.push({
                name: ev.cardName,
                pt: null,
                isCreature: false,
                tapped: Boolean(ev.metrics?.tapped),
                isToken: false,
                counters: [],
                isNew: true,
              });
            }
            if (!hasEvZoneSnap && actor.handCount > 0) actor.handCount -= 1;
            if (isCurrent) highlightedCard = { player: ev.actor, card: ev.cardName, kind: "land" };
          }
          break;
        }
        case "TOKEN_CREATED": {
          if (actor && ev.cardName) {
            if (!hasEvBoardSnap) {
              actor.battlefield.push({
                name: ev.cardName,
                pt: ev.metrics?.pt || null,
                isCreature: Boolean(ev.metrics?.isCreature),
                tapped: Boolean(ev.metrics?.tapped),
                isToken: true,
                counters: [],
                isNew: true,
              });
            }
            if (isCurrent) highlightedCard = { player: ev.actor, card: ev.cardName, kind: "token" };
          }
          break;
        }
        case "CAST_SPELL":
        case "CAST_TARGETED_SPELL":
        case "ACTIVATE_ABILITY":
        case "TRIGGER_ABILITY": {
          if (
            !hasEvZoneSnap &&
            actor &&
            (ev.actionType === "CAST_SPELL" || ev.actionType === "CAST_TARGETED_SPELL") &&
            !ev.metrics?.isCommander &&
            actor.handCount > 0
          ) {
            actor.handCount -= 1;
          }
          const rawDesc =
            ev.metrics?.stackDescription ||
            findResolvedStackDesc(steps, i, ev.cardName) ||
            "";
          stack.push({
            actionType: ev.actionType,
            actor: ev.actor,
            actorShort: ev.actorShort,
            personalityId: ev.actorPersonality,
            cardName: ev.cardName || "",
            isCommander: Boolean(ev.metrics?.isCommander),
            xValue: ev.metrics?.xValue ?? null,
            targetPlayer: ev.targetPlayer || null,
            targetShort: ev.targetShort || null,
            targetDescription: ev.metrics?.targetDescription || "",
            stackDescription: rawDesc,
            stackDepth: Number(ev.metrics?.stackDepth || stack.length + 1),
            respondingToCard: ev.metrics?.respondingToCard || "",
            respondingToShort: ev.metrics?.respondingToShort || "",
          });
          if (isCurrent && ev.cardName) {
            highlightedCard = { player: ev.actor, card: ev.cardName, kind: "cast" };
          }
          break;
        }
        case "SPELL_RESOLVED": {
          const idx = findStackMatch(stack, ev.cardName);
          if (idx >= 0) {
            stack.splice(idx, 1);
          } else if (stack.length > 0) {
            stack.pop();
          }
          const fizzled = Boolean(ev.metrics?.hasFizzled);
          if (!hasEvBoardSnap && actor && ev.cardName && !fizzled && ev.metrics?.isSpell) {
            if (willBeOnBattlefieldNextTurn(steps, i, ev.actor, ev.cardName)) {
              actor.battlefield.push({
                name: ev.cardName,
                pt: null,
                isCreature: false,
                tapped: false,
                isToken: false,
                isNew: true,
              });
            }
          }
          if (isCurrent && !fizzled && ev.cardName) {
            highlightedCard = { player: ev.actor, card: ev.cardName, kind: "resolved" };
          }
          break;
        }
        case "DECLARE_ATTACKERS": {
          const attackers = Array.isArray(ev.metrics?.attackers)
            ? ev.metrics.attackers
            : ev.cardName
              ? [ev.cardName]
              : [];
          if (ev.actor && ev.targetPlayer) {
            activeAttacks.push({
              from: ev.actor,
              to: ev.targetPlayer,
              attackers,
            });
          }
          break;
        }
        case "DECLARE_BLOCKERS": {
          if (ev.cardName) {
            const pairs = String(ev.cardName)
              .split(", ")
              .map((seg) => {
                const [blk, atk] = seg.split(" -> ").map((s) => (s || "").trim());
                return blk && atk ? { blocker: blk, attacker: atk } : null;
              })
              .filter(Boolean);
            if (pairs.length > 0) {
              activeBlocks.push({ defender: ev.actor, pairs });
            }
          }
          break;
        }
        case "PLAYER_DAMAGED": {
          const victim = playersByName.get(ev.targetPlayer);
          const dmg = Number(ev.metrics?.amount ?? ev.metrics?.damage ?? 0);
          const isCmd = Boolean(ev.metrics?.isCommanderDamage);
          if (victim) {
            if (typeof ev.metrics?.victimLifeAfter === "number") {
              victim.life = ev.metrics.victimLifeAfter;
            } else {
              victim.life -= dmg;
            }
            if (isCmd && ev.cardName && typeof ev.metrics?.commanderDamageTotal === "number") {
              victim.commanderDamageTaken[ev.cardName] = ev.metrics.commanderDamageTotal;
            }
            if (isCurrent && dmg > 0) {
              victim.damageFlash = { amount: dmg, isCommander: isCmd };
            }
          }
          break;
        }
        case "PLAYER_ELIMINATED": {
          if (actor) {
            actor.alive = false;
            actor.eliminatedRound = step.round;
          }
          break;
        }
      }
    }

    return {
      players: playerOrder,
      playersByName,
      stack,
      activeAttacks,
      activeBlocks,
      activePlayer,
      currentPhase,
      currentStep: steps[endIdx] || null,
      currentRoundObj,
      highlightedCard,
    };
  }

  function findStackMatch(stack, cardName) {
    const target = String(cardName || "").trim().toLowerCase();
    for (let i = stack.length - 1; i >= 0; i--) {
      if (stack[i].cardName.trim().toLowerCase() === target) return i;
    }
    return -1;
  }

  function renderStepCaptionHtml(step, steps, stepIdx) {
    if (!step) return `<span class="board-caption-text">リプレイデータがありません</span>`;
    const phaseLabel = PHASE_LABELS[step.phase] || step.phase || "";
    const meta = `<span class="board-caption-meta">R${step.round} / Turn ${step.rawTurn}</span><span class="phase-pill">${esc(phaseLabel)}</span>`;

    if (step.kind === "TURN_START") {
      const pInfo = personaInfo(step.activePlayerPersonality);
      return `${meta}<span class="board-caption-text">${pInfo.emoji} <strong>${esc(step.activePlayerShort)}</strong> のターン開始（アンタップ・ドロー＋1＆盤面同期）</span>`;
    }

    const ev = step.ev;
    const pInfo = personaInfo(ev.actorPersonality);
    const xVal = ev.metrics?.xValue;
    const xBadge = xVal != null ? ` <span class="badge badge-gold">X=${esc(xVal)}</span>` : "";
    const stackResp =
      Number(ev.metrics?.stackDepth || 0) >= 2 && ev.metrics?.respondingToCard
        ? `<span class="board-caption-resp">⚡ 応答: ${esc(ev.metrics.respondingToShort || "")}の${cardRefHtml(ev.metrics.respondingToCard)}に割込</span> `
        : "";

    let desc = "";
    switch (ev.actionType) {
      case "PLAY_LAND": {
        const tapNote = ev.metrics?.tapped ? "（タップイン）" : "";
        desc = `🏔️ <strong>${esc(ev.actorShort)}</strong> が土地 ${cardRefHtml(ev.cardName)} をプレイ${tapNote}`;
        break;
      }
      case "TOKEN_CREATED": {
        const ptNote = ev.metrics?.pt ? ` (${ev.metrics.pt})` : "";
        desc = `🪙 <strong>${esc(ev.actorShort)}</strong> がトークン <strong>《${esc(trCard(ev.cardName))}》${esc(ptNote)}</strong> を生成！`;
        break;
      }
      case "CAST_SPELL": {
        const tgt = ev.metrics?.targetDescription ? `（対象: ${formatTargetHtml(ev.metrics.targetDescription)}）` : "";
        desc = `${ev.metrics?.isCommander ? "👑 " : "🃏 "}<strong>${esc(ev.actorShort)}</strong> が ${cardRefHtml(ev.cardName)}${xBadge} を詠唱${tgt}`;
        break;
      }
      case "CAST_TARGETED_SPELL": {
        const tgt = ev.metrics?.targetDescription ? `（対象: ${formatTargetHtml(ev.metrics.targetDescription)}）` : "";
        desc = `✨ <strong>${esc(ev.actorShort)}</strong> が ${cardRefHtml(ev.cardName)}${xBadge} を <strong>${esc(ev.targetShort || "")}</strong> へ使用${tgt}`;
        break;
      }
      case "ACTIVATE_ABILITY": {
        const tgt = ev.metrics?.targetDescription ? `（対象: ${formatTargetHtml(ev.metrics.targetDescription)}）` : "";
        const rawDesc = ev.metrics?.stackDescription || findResolvedStackDesc(steps, stepIdx, ev.cardName);
        const eff = rawDesc ? ` — <span class="board-caption-eff">${esc(formatEffectJa(ev.cardName, rawDesc, false))}</span>` : "";
        desc = `⚙️ <strong>${esc(ev.actorShort)}</strong> が ${cardRefHtml(ev.cardName)}${xBadge} の能力を起動${tgt}${eff}`;
        break;
      }
      case "TRIGGER_ABILITY": {
        const tgt = ev.metrics?.targetDescription ? `（対象: ${formatTargetHtml(ev.metrics.targetDescription)}）` : "";
        const rawDesc = ev.metrics?.stackDescription || findResolvedStackDesc(steps, stepIdx, ev.cardName);
        const eff = rawDesc ? ` — <span class="board-caption-eff">${esc(formatEffectJa(ev.cardName, rawDesc, false))}</span>` : "";
        desc = `🔔 <strong>${esc(ev.actorShort)}</strong> の ${cardRefHtml(ev.cardName)} が誘発${tgt}${eff}`;
        break;
      }
      case "SPELL_RESOLVED": {
        const fizz = ev.metrics?.hasFizzled ? "（立ち消え）" : "が解決";
        const eff =
          !ev.metrics?.hasFizzled && ev.metrics?.stackDescription
            ? ` — <span class="board-caption-eff">${esc(formatEffectJa(ev.cardName, ev.metrics.stackDescription, Boolean(ev.metrics?.isSpell)))}</span>`
            : "";
        desc = `${ev.metrics?.hasFizzled ? "❌" : "✅"} ${cardRefHtml(ev.cardName)} ${fizz}${eff}`;
        break;
      }
      case "DECLARE_ATTACKERS": {
        const atkList = Array.isArray(ev.metrics?.attackers) ? ev.metrics.attackers : [ev.cardName];
        const cards = atkList.map((c) => cardRefHtml(c)).join(", ");
        desc = `⚔️ <strong>${esc(ev.actorShort)}</strong> → <strong>${esc(ev.targetShort)}</strong> へ総攻撃（${atkList.length}体: ${cards}）`;
        break;
      }
      case "DECLARE_BLOCKERS":
        desc = `🛡️ <strong>${esc(ev.actorShort)}</strong> がブロック宣言（${esc(trCard(ev.cardName))}）`;
        break;
      case "PLAYER_DAMAGED": {
        const dmg = ev.metrics?.amount ?? ev.metrics?.damage ?? 0;
        const lifeAfter = ev.metrics?.victimLifeAfter;
        const cmdNote = ev.metrics?.isCommanderDamage
          ? ` <span class="badge badge-gold">👑 統率者ダメ ${ev.metrics.commanderDamageTotal}/21</span>`
          : "";
        desc = `💥 <strong>${esc(ev.actorShort)}</strong> → <strong>${esc(ev.targetShort)}</strong> に <strong>${dmg}点ダメージ</strong>（残ライフ ${lifeAfter ?? "?"}）${cmdNote}`;
        break;
      }
      case "PLAYER_ELIMINATED":
        desc = `💀 <strong>${esc(ev.actorShort)}</strong> が脱落！`;
        break;
      case "CHOOSE_ATTACK_TARGET":
        desc = `🎯 <strong>${esc(ev.actorShort)}</strong> のAI判断: 攻撃先を <strong>${esc(ev.targetShort)}</strong> に決定`;
        break;
      case "SPARE_ALLY_COOPERATION":
        desc = `🤝 <strong>${esc(ev.actorShort)}</strong> が <strong>${esc(ev.targetShort)}</strong> への攻撃を見送り（魔王警戒）`;
        break;
      case "HOLD_BACK_STEALTH":
        desc = `🥷 <strong>${esc(ev.actorShort)}</strong> がヘイト管理のため攻撃を控える`;
        break;
      default:
        desc = esc(ev.summary || ev.actionType);
    }

    return `${meta}<span class="board-caption-text">${stackResp}${pInfo.emoji} ${desc}</span>`;
  }

  function renderCardTileHtml(
    cardObj,
    { isLand = false, isAttacking = false, isBlocking = false, isHighlighted = false, stackCount = 1 } = {}
  ) {
    const en = cardObj.name;
    const ja = trCard(en);
    const imgUrl = cardObj.isToken ? "" : scryfallSmallUrl(en);
    const classes = [
      isLand ? "board-land-tile" : "board-card-tile",
      !cardObj.isToken ? "card-ref" : "",
      cardObj.tapped ? "is-tapped" : "",
      cardObj.isToken ? "is-token" : "",
      isAttacking ? "is-attacking" : "",
      isBlocking ? "is-blocking" : "",
      cardObj.isNew ? "is-new" : "",
      isHighlighted ? "is-highlighted" : "",
    ]
      .filter(Boolean)
      .join(" ");

    const ctrs = Array.isArray(cardObj.counters) ? cardObj.counters : [];
    const ctrTitle = ctrs.length > 0 ? ` [${ctrs.map(formatCounterBadge).join(", ")}]` : "";
    const tapTitle = cardObj.tapped ? " [タップ状態]" : "";
    const tokTitle = cardObj.isToken ? " [トークン]" : "";
    const countTitle = stackCount > 1 ? ` ×${stackCount}` : "";

    const countersHtml =
      ctrs.length > 0
        ? `<div class="board-counter-badges">${ctrs
            .map((c) => `<span class="board-counter-pill">${esc(formatCounterBadge(c))}</span>`)
            .join("")}</div>`
        : "";

    const tileHtml = `
      <div class="${classes}" data-card-en="${esc(en)}" title="${esc(ja)} (${esc(en)})${countTitle}${tokTitle}${ctrTitle}${tapTitle}">
        ${
          imgUrl
            ? `<img class="board-card-img" src="${esc(imgUrl)}" alt="${esc(ja)}" loading="lazy"
                 onerror="this.classList.add('is-broken'); this.nextElementSibling.classList.remove('hidden');" />`
            : ""
        }
        <div class="board-card-fallback ${imgUrl ? "hidden" : ""} ${cardObj.isToken ? "is-token-art" : ""}">
          ${cardObj.isToken ? `<span class="board-token-badge">🪙 TOKEN</span>` : ""}
          <span class="board-card-fallback-name">${esc(ja)}</span>
        </div>
        ${countersHtml}
        <div class="board-card-label">
          <span class="board-card-name">${esc(ja)}</span>
          ${cardObj.pt ? `<span class="board-card-pt">${esc(cardObj.pt)}</span>` : ""}
        </div>
        ${cardObj.tapped ? `<span class="board-card-tag tag-tap" title="タップ状態">⤵</span>` : ""}
        ${isAttacking ? `<span class="board-card-tag tag-atk" title="攻撃中">⚔️</span>` : ""}
        ${isBlocking ? `<span class="board-card-tag tag-blk" title="ブロック中">🛡️</span>` : ""}
        ${stackCount > 1 ? `<span class="board-stack-count">×${stackCount}</span>` : ""}
      </div>
    `;

    const slotCls = [
      "board-card-slot",
      isLand ? "is-land-slot" : "",
      cardObj.tapped ? "is-tapped-slot" : "",
      stackCount > 1 ? "is-stacked-slot" : "",
    ]
      .filter(Boolean)
      .join(" ");

    if (stackCount <= 1) {
      return `<div class="${slotCls}">${tileHtml}</div>`;
    }

    // Offset ghost layers behind the top card to show stacked duplicates
    const backLayers = Math.min(stackCount - 1, 3);
    let ghostsHtml = "";
    for (let g = backLayers; g >= 1; g--) {
      const ghostCls = [
        isLand ? "board-land-tile" : "board-card-tile",
        "board-stack-ghost",
        cardObj.tapped ? "is-tapped" : "",
        cardObj.isToken ? "is-token" : "",
      ]
        .filter(Boolean)
        .join(" ");
      ghostsHtml += `<div class="${ghostCls}" style="--stack-layer:${g}" aria-hidden="true">${
        imgUrl ? `<img class="board-card-img" src="${esc(imgUrl)}" alt="" loading="lazy" />` : `<div class="board-card-fallback ${cardObj.isToken ? "is-token-art" : ""}"></div>`
      }</div>`;
    }

    return `
      <div class="${slotCls}">
        <div class="board-card-stack" style="--stack-depth:${backLayers}">
          ${ghostsHtml}
          <div class="board-stack-front">${tileHtml}</div>
        </div>
      </div>
    `;
  }

  function groupIdenticalItems(items) {
    const groups = [];
    const byKey = new Map();
    for (const item of items) {
      const c = item.cardObj;
      const ctrKey = (c.counters || []).map((x) => `${x.type}=${x.count}`).join(",");
      const key = [
        c.name.toLowerCase(),
        c.pt || "",
        c.tapped ? "T" : "U",
        c.isToken ? "TOK" : "N",
        ctrKey,
        item.isAttacking ? "A" : "",
        item.isBlocking ? "B" : "",
        item.isHighlighted ? "H" : "",
      ].join("|");
      const existing = byKey.get(key);
      if (existing) {
        existing.stackCount += 1;
      } else {
        const g = { ...item, stackCount: 1 };
        byKey.set(key, g);
        groups.push(g);
      }
    }
    return groups;
  }

  function renderPlayerMatHtml(p, boardState) {
    const pInfo = personaInfo(p.personalityId);
    const isActiveTurn = boardState.activePlayer === p.name && p.alive;
    const isBeingAttacked = boardState.activeAttacks.some((a) => a.to === p.name);

    const attackingCounts = new Map();
    for (const atk of boardState.activeAttacks) {
      if (atk.from === p.name) {
        for (const c of atk.attackers) {
          const k = c.toLowerCase();
          attackingCounts.set(k, (attackingCounts.get(k) || 0) + 1);
        }
      }
    }
    const blockingNames = new Set();
    for (const blk of boardState.activeBlocks) {
      if (blk.defender === p.name) {
        for (const pair of blk.pairs) blockingNames.add(pair.blocker.toLowerCase());
      }
    }

    const hiCard =
      boardState.highlightedCard && boardState.highlightedCard.player === p.name
        ? boardState.highlightedCard.card
        : null;

    // Upper tier: Creatures, Artifacts, Enchantments, Tokens (stacked when identical)
    const bfPrepared = p.battlefield.map((cardObj) => {
      const k = cardObj.name.toLowerCase();
      let isAtk = false;
      if ((attackingCounts.get(k) || 0) > 0) {
        isAtk = true;
        attackingCounts.set(k, attackingCounts.get(k) - 1);
      }
      return {
        cardObj,
        isLand: false,
        isAttacking: isAtk,
        isBlocking: blockingNames.has(k),
        isHighlighted: Boolean(hiCard && hiCard.toLowerCase() === k),
      };
    });
    const bfCardsHtml =
      bfPrepared.length > 0
        ? groupIdenticalItems(bfPrepared)
            .map((g) => renderCardTileHtml(g.cardObj, g))
            .join("")
        : `<div class="board-empty-bf">戦場（クリーチャー・非土地）なし</div>`;

    // Lower tier: Lands as card images with tapped state (stacked when identical)
    const tappedLandsCount = p.lands.filter((l) => l.tapped).length;
    const landsPrepared = p.lands.map((landObj) => ({
      cardObj: landObj,
      isLand: true,
      isAttacking: false,
      isBlocking: false,
      isHighlighted: Boolean(
        hiCard &&
          boardState.highlightedCard?.kind === "land" &&
          hiCard.toLowerCase() === landObj.name.toLowerCase()
      ),
    }));
    const landsCardsHtml =
      landsPrepared.length > 0
        ? groupIdenticalItems(landsPrepared)
            .map((g) => renderCardTileHtml(g.cardObj, g))
            .join("")
        : `<div class="board-empty-bf">土地なし</div>`;

    const cmdLower = p.commander.toLowerCase();
    const cmdOnBoard = p.battlefield.some((c) => c.name.toLowerCase() === cmdLower);
    const cmdHtml = p.commander
      ? `
        <div class="board-cmd-zone ${cmdOnBoard ? "is-deployed" : ""}" title="統率者領域: ${esc(trCard(p.commander))}">
          <span class="board-zone-label">👑 統率者</span>
          <span class="board-cmd-name card-ref" data-card-en="${esc(p.commander)}">${esc(trCard(p.commander))}</span>
          ${cmdOnBoard ? `<span class="board-cmd-tag">戦場</span>` : `<span class="board-cmd-tag in-cz">領域</span>`}
        </div>
      `
      : "";

    const cmdDmgEntries = Object.entries(p.commanderDamageTaken || {}).filter(([, v]) => v > 0);
    const cmdDmgHtml =
      cmdDmgEntries.length > 0
        ? `<span class="board-stat-pill cmd-dmg" title="受けた統率者ダメージ">${cmdDmgEntries
            .map(([c, v]) => `👑${esc(trCard(c).slice(0, 6))} ${v}/21`)
            .join(" / ")}</span>`
        : "";

    const gyTop = p.graveyard.length > 0 ? p.graveyard[p.graveyard.length - 1] : null;
    const gyTip = p.graveyard.map((c) => trCard(c)).join("\n");

    const matClasses = [
      "board-mat",
      `seat-${p.seat}`,
      isActiveTurn ? "is-active-turn" : "",
      isBeingAttacked ? "is-under-attack" : "",
      p.isLeader ? "is-leader" : "",
      !p.alive ? "is-dead" : "",
    ]
      .filter(Boolean)
      .join(" ");

    return `
      <div class="${matClasses}" data-player-name="${esc(p.name)}" data-seat="${p.seat}" style="--seat-color:${pInfo.color}">
        ${
          p.damageFlash
            ? `<div class="board-dmg-flash ${p.damageFlash.isCommander ? "is-cmd" : ""}">-${p.damageFlash.amount}${p.damageFlash.isCommander ? " 👑" : ""}</div>`
            : ""
        }
        ${!p.alive ? `<div class="board-dead-banner">💀 R${p.eliminatedRound ?? "-"} 脱落</div>` : ""}

        <div class="board-mat-head">
          <div class="board-mat-identity">
            <span class="board-seat-num">S${p.seat}</span>
            <span class="board-player-name">${pInfo.emoji} ${esc(p.shortName)}</span>
            <span class="board-persona-chip">${esc(pInfo.label)}</span>
            ${p.isLeader ? `<span class="board-leader-chip">👑 魔王</span>` : ""}
            ${isActiveTurn ? `<span class="board-turn-chip">▶ ターン中</span>` : ""}
          </div>
          <div class="board-mat-stats">
            <span class="board-stat-pill life ${p.life <= 10 ? "is-low" : ""}">❤️ ${p.life}</span>
            <span class="board-stat-pill" title="手札枚数">✋ ${p.handCount}</span>
            <span class="board-stat-pill" title="山札枚数">📚 ${p.libraryCount}</span>
            <span class="board-stat-pill" title="墓地:\n${esc(gyTip || "なし")}">🪦 ${p.graveyard.length}</span>
            ${cmdDmgHtml}
          </div>
        </div>

        <div class="board-zone-tier">
          <div class="board-tier-label">⚔️ 戦場（${p.battlefield.length}）</div>
          <div class="board-bf-grid">${bfCardsHtml}</div>
        </div>

        <div class="board-zone-tier board-lands-tier">
          <div class="board-tier-label">🏔️ 土地（${p.lands.length}枚${tappedLandsCount > 0 ? ` / ⤵${tappedLandsCount}タップ` : ""}）</div>
          <div class="board-lands-grid">${landsCardsHtml}</div>
        </div>

        <div class="board-mat-footer">
          ${cmdHtml}
          ${
            gyTop
              ? `<div class="board-gy-chip" title="墓地 (${p.graveyard.length}枚):\n${esc(gyTip)}">🪦 <span class="card-ref" data-card-en="${esc(gyTop)}">${esc(trCard(gyTop))}</span>${p.graveyard.length > 1 ? ` +${p.graveyard.length - 1}` : ""}</div>`
              : ""
          }
        </div>
      </div>
    `;
  }

  function renderStackOverlayHtml(stack) {
    if (!stack || stack.length === 0) return "";
    const items = [...stack]
      .reverse()
      .map((item, idx) => {
        const pInfo = personaInfo(item.personalityId);
        const ja = trCard(item.cardName);
        const isTop = idx === 0;
        const typeLabel =
          item.actionType === "TRIGGER_ABILITY"
            ? "🔔 誘発能力"
            : item.actionType === "ACTIVATE_ABILITY"
              ? "⚙️ 起動能力"
              : item.isCommander
                ? "👑 統率者"
                : "✨ 呪文";
        const xTxt = item.xValue != null ? ` (X=${item.xValue})` : "";
        const respBadge =
          item.stackDepth >= 2 && item.respondingToCard
            ? `<span class="stack-resp-tag">⚡ 割込</span>`
            : "";

        const isSpell = item.actionType === "CAST_SPELL" || item.actionType === "CAST_TARGETED_SPELL";
        const effectText =
          item.stackDescription || item.actionType === "TRIGGER_ABILITY" || item.actionType === "ACTIVATE_ABILITY"
            ? formatEffectJa(item.cardName, item.stackDescription, isSpell)
            : "";

        const targetLine = item.targetDescription
          ? `<div class="board-stack-target">🎯 対象: ${
              item.targetShort && item.targetShort !== item.actorShort ? `${esc(item.targetShort)} の ` : ""
            }${formatTargetHtml(item.targetDescription)}</div>`
          : item.targetShort
            ? `<div class="board-stack-target">🎯 対象: ${esc(item.targetShort)}</div>`
            : "";

        return `
          <div class="board-stack-item ${isTop ? "is-top" : ""}" style="--seat-color:${pInfo.color}">
            <div class="board-stack-item-head">
              <span>${pInfo.emoji} ${esc(item.actorShort)}</span>
              <span>${typeLabel} ${respBadge}</span>
            </div>
            <div class="board-stack-card card-ref" data-card-en="${esc(item.cardName)}">
              《${esc(ja)}》${esc(xTxt)}
            </div>
            ${effectText ? `<div class="board-stack-effect">${esc(effectText)}</div>` : ""}
            ${targetLine}
          </div>
        `;
      })
      .join("");

    return `
      <div class="board-stack-overlay">
        <div class="board-stack-title">⚡ スタック（${stack.length}）<span class="board-stack-hint">上から解決</span></div>
        <div class="board-stack-list">${items}</div>
      </div>
    `;
  }

  function renderSyncedCommentaryHtml(roundObj) {
    if (!roundObj || !roundObj.commentary) return "";
    const c = roundObj.commentary;
    const talkHtml = (c.tableTalk || [])
      .map((t) => {
        const pInfo = personaInfo(t.personalityId);
        return `<span class="board-comm-pill" style="--seat-color:${pInfo.color}"><strong>${pInfo.emoji} ${esc(t.speakerShort)}:</strong> 「${esc(t.line)}」</span>`;
      })
      .join("");
    const innerHtml = (c.innerVoices || [])
      .slice(0, 2)
      .map((v) => {
        const pInfo = personaInfo(v.personalityId);
        return `<span class="board-comm-pill is-inner" style="--seat-color:${pInfo.color}">💭 <strong>${esc(v.speakerShort)}:</strong> ${esc(v.thought)}</span>`;
      })
      .join("");

    return `
      <div class="board-commentary-strip">
        <div class="board-comm-announcer">🎙️ <strong>Round ${roundObj.round} 実況:</strong> ${esc(c.announcer || "")}</div>
        ${talkHtml || innerHtml ? `<div class="board-comm-pills">${talkHtml}${innerHtml}</div>` : ""}
      </div>
    `;
  }

  function drawAttackArrows(tableEl, activeAttacks) {
    const svg = tableEl?.querySelector(".board-svg-arrows");
    if (!svg) return;
    if (!activeAttacks || activeAttacks.length === 0) {
      svg.innerHTML = "";
      return;
    }

    const tableRect = tableEl.getBoundingClientRect();
    if (tableRect.width === 0 || tableRect.height === 0) return;

    svg.setAttribute("viewBox", `0 0 ${tableRect.width} ${tableRect.height}`);

    const defs = `
      <defs>
        <marker id="boardArrowHead" markerWidth="10" markerHeight="10" refX="7" refY="3.5" orient="auto">
          <polygon points="0 0, 9 3.5, 0 7" fill="#f97316" />
        </marker>
      </defs>
    `;

    const paths = [];
    for (const atk of activeAttacks) {
      const fromEl = tableEl.querySelector(`.board-mat[data-player-name="${CSS.escape(atk.from)}"]`);
      const toEl = tableEl.querySelector(`.board-mat[data-player-name="${CSS.escape(atk.to)}"]`);
      if (!fromEl || !toEl) continue;

      const fr = fromEl.getBoundingClientRect();
      const tr = toEl.getBoundingClientRect();

      const x1 = fr.left - tableRect.left + fr.width / 2;
      const y1 = fr.top - tableRect.top + fr.height / 2;
      const x2 = tr.left - tableRect.left + tr.width / 2;
      const y2 = tr.top - tableRect.top + tr.height / 2;

      const dx = x2 - x1;
      const dy = y2 - y1;
      const dist = Math.hypot(dx, dy) || 1;
      const ux = dx / dist;
      const uy = dy / dist;
      const sx = x1 + ux * Math.min(80, dist * 0.22);
      const sy = y1 + uy * Math.min(60, dist * 0.22);
      const ex = x2 - ux * Math.min(80, dist * 0.22);
      const ey = y2 - uy * Math.min(60, dist * 0.22);

      const mx = (sx + ex) / 2 - uy * 36;
      const my = (sy + ey) / 2 + ux * 36;

      const lx = (sx + 2 * mx + ex) / 4;
      const ly = (sy + 2 * my + ey) / 4;

      paths.push(`
        <path d="M ${sx.toFixed(1)} ${sy.toFixed(1)} Q ${mx.toFixed(1)} ${my.toFixed(1)} ${ex.toFixed(1)} ${ey.toFixed(1)}"
              fill="none" stroke="#f97316" stroke-width="4" stroke-linecap="round"
              stroke-dasharray="10 5" marker-end="url(#boardArrowHead)" class="board-arrow-path" />
        <g transform="translate(${lx.toFixed(1)}, ${ly.toFixed(1)})">
          <rect x="-32" y="-13" width="64" height="24" rx="12" fill="rgba(15, 23, 42, 0.92)" stroke="#f97316" stroke-width="1.5" />
          <text x="0" y="3" text-anchor="middle" fill="#fde68a" font-size="12" font-weight="700">⚔️ ${atk.attackers.length}体</text>
        </g>
      `);
    }

    svg.innerHTML = defs + paths.join("");
  }

  function stopPlay() {
    if (bState.playTimer) {
      clearInterval(bState.playTimer);
      bState.playTimer = null;
      const btn = bState.container?.querySelector("#boardBtnPlay");
      if (btn) btn.textContent = "▶ 自動再生";
    }
  }

  function togglePlay() {
    if (bState.playTimer) {
      stopPlay();
      return;
    }
    if (!bState.replay || bState.steps.length === 0) return;
    if (bState.stepIndex >= bState.steps.length - 1) {
      bState.stepIndex = 0;
      renderCurrentStep();
    }
    const btn = bState.container?.querySelector("#boardBtnPlay");
    if (btn) btn.textContent = "⏸ 停止";
    bState.playTimer = setInterval(() => {
      if (bState.stepIndex < bState.steps.length - 1) {
        bState.stepIndex++;
        renderCurrentStep();
      } else {
        stopPlay();
      }
    }, bState.speedMs);
  }

  function stepBy(delta) {
    stopPlay();
    if (!bState.steps.length) return;
    bState.stepIndex = Math.max(0, Math.min(bState.steps.length - 1, bState.stepIndex + delta));
    renderCurrentStep();
  }

  function jumpToTurn(delta) {
    stopPlay();
    if (!bState.steps.length) return;
    if (delta > 0) {
      for (let i = bState.stepIndex + 1; i < bState.steps.length; i++) {
        if (bState.steps[i].kind === "TURN_START") {
          bState.stepIndex = i;
          renderCurrentStep();
          return;
        }
      }
      bState.stepIndex = bState.steps.length - 1;
    } else {
      for (let i = bState.stepIndex - 1; i >= 0; i--) {
        if (bState.steps[i].kind === "TURN_START") {
          bState.stepIndex = i;
          renderCurrentStep();
          return;
        }
      }
      bState.stepIndex = 0;
    }
    renderCurrentStep();
  }

  function renderCurrentStep() {
    const container = bState.container;
    const replay = bState.replay;
    if (!container || !replay) return;

    if (bState.steps.length === 0) {
      container.innerHTML = `<div class="empty-state">このリプレイには俯瞰ボード用のイベントがありません。</div>`;
      return;
    }

    const boardState = computeBoardState(replay, bState.steps, bState.stepIndex);
    const step = boardState.currentStep;

    // Clockwise 2x2 order: Top-Left (Seat 1), Top-Right (Seat 2), Bottom-Left (Seat 4), Bottom-Right (Seat 3)
    const seatOrder = [1, 2, 4, 3];
    const orderedPlayers = [];
    for (const sNum of seatOrder) {
      const found = boardState.players.find((p) => p.seat === sNum);
      if (found) orderedPlayers.push(found);
    }
    for (const p of boardState.players) {
      if (!orderedPlayers.includes(p)) orderedPlayers.push(p);
    }

    const turnOptions = bState.steps
      .map((s, idx) =>
        s.kind === "TURN_START"
          ? `<option value="${idx}">R${s.round} / T${s.rawTurn} — ${esc(s.activePlayerShort)}</option>`
          : ""
      )
      .filter(Boolean)
      .join("");

    let currentTurnStartIdx = 0;
    for (let i = bState.stepIndex; i >= 0; i--) {
      if (bState.steps[i].kind === "TURN_START") {
        currentTurnStartIdx = i;
        break;
      }
    }

    container.innerHTML = `
      <div class="board-controls-bar">
        <div class="board-controls-left">
          <button id="boardBtnFirst" class="btn btn-icon" title="最初へ">⏮</button>
          <button id="boardBtnPrevTurn" class="btn btn-icon" title="前のターンへ">⏪ T</button>
          <button id="boardBtnPrev" class="btn btn-icon" title="前の手 (←)">◀ 前の手</button>
          <button id="boardBtnPlay" class="btn btn-primary" title="自動再生 (Space)">${bState.playTimer ? "⏸ 停止" : "▶ 自動再生"}</button>
          <button id="boardBtnNext" class="btn btn-icon" title="次の手 (→)">次の手 ▶</button>
          <button id="boardBtnNextTurn" class="btn btn-icon" title="次のターンへ">T ⏩</button>
          <button id="boardBtnLast" class="btn btn-icon" title="最後へ">⏭</button>
        </div>
        <div class="board-controls-right">
          <select id="boardTurnJump" class="control-select board-select" aria-label="ターンへ移動">${turnOptions}</select>
          <select id="boardSpeedSelect" class="control-select board-select" aria-label="再生速度">
            <option value="900" ${bState.speedMs === 900 ? "selected" : ""}>速い (0.9s)</option>
            <option value="1400" ${bState.speedMs === 1400 ? "selected" : ""}>標準 (1.4s)</option>
            <option value="2400" ${bState.speedMs === 2400 ? "selected" : ""}>ゆっくり (2.4s)</option>
          </select>
          <span class="board-step-counter">Step ${bState.stepIndex + 1} / ${bState.steps.length}</span>
        </div>
      </div>

      <div class="board-scrubber-row">
        <input id="boardScrubber" type="range" min="0" max="${Math.max(0, bState.steps.length - 1)}" value="${bState.stepIndex}" class="board-scrubber" />
      </div>

      <div class="board-caption-bar">${renderStepCaptionHtml(step, bState.steps, bState.stepIndex)}</div>

      <div class="board-table-wrap">
        <div class="board-table-grid">
          ${orderedPlayers.map((p) => renderPlayerMatHtml(p, boardState)).join("")}
        </div>
        ${renderStackOverlayHtml(boardState.stack)}
        <svg class="board-svg-arrows" aria-hidden="true"></svg>
      </div>

      ${renderSyncedCommentaryHtml(boardState.currentRoundObj)}
    `;

    const turnSel = container.querySelector("#boardTurnJump");
    if (turnSel) turnSel.value = String(currentTurnStartIdx);

    container.querySelector("#boardBtnFirst")?.addEventListener("click", () => {
      stopPlay();
      bState.stepIndex = 0;
      renderCurrentStep();
    });
    container.querySelector("#boardBtnLast")?.addEventListener("click", () => {
      stopPlay();
      bState.stepIndex = bState.steps.length - 1;
      renderCurrentStep();
    });
    container.querySelector("#boardBtnPrev")?.addEventListener("click", () => stepBy(-1));
    container.querySelector("#boardBtnNext")?.addEventListener("click", () => stepBy(1));
    container.querySelector("#boardBtnPrevTurn")?.addEventListener("click", () => jumpToTurn(-1));
    container.querySelector("#boardBtnNextTurn")?.addEventListener("click", () => jumpToTurn(1));
    container.querySelector("#boardBtnPlay")?.addEventListener("click", togglePlay);

    container.querySelector("#boardTurnJump")?.addEventListener("change", (e) => {
      stopPlay();
      bState.stepIndex = Number(e.target.value) || 0;
      renderCurrentStep();
    });
    container.querySelector("#boardSpeedSelect")?.addEventListener("change", (e) => {
      bState.speedMs = Number(e.target.value) || 1400;
      if (bState.playTimer) {
        stopPlay();
        togglePlay();
      }
    });
    container.querySelector("#boardScrubber")?.addEventListener("input", (e) => {
      stopPlay();
      bState.stepIndex = Number(e.target.value) || 0;
      renderCurrentStep();
    });

    const tableWrap = container.querySelector(".board-table-wrap");
    requestAnimationFrame(() => drawAttackArrows(tableWrap, boardState.activeAttacks));
  }

  window.addEventListener("resize", () => {
    if (!bState.container || bState.container.classList.contains("hidden") || !bState.replay) return;
    const boardState = computeBoardState(bState.replay, bState.steps, bState.stepIndex);
    const tableWrap = bState.container.querySelector(".board-table-wrap");
    drawAttackArrows(tableWrap, boardState.activeAttacks);
  });

  window.TabletopBoard = {
    async mount(containerEl, replay, initialRound = null) {
      stopPlay();
      bState.container = containerEl;
      bState.replay = replay;
      bState.steps = buildSteps(replay);
      bState.stepIndex = 0;

      if (initialRound != null) {
        const idx = bState.steps.findIndex((s) => s.round === initialRound && s.kind === "TURN_START");
        if (idx >= 0) bState.stepIndex = idx;
      }

      // Preload Japanese oracle texts for triggered/activated cards so stack descriptions render in Japanese
      if (window.CardI18n?.loadOracleForCards) {
        const cardNames = new Set();
        for (const s of bState.steps) {
          if (s.ev?.cardName) cardNames.add(s.ev.cardName);
        }
        renderCurrentStep();
        await window.CardI18n.loadOracleForCards([...cardNames]);
        if (bState.replay === replay && !containerEl.classList.contains("hidden")) {
          renderCurrentStep();
        }
        return;
      }

      renderCurrentStep();
    },
    stop: stopPlay,
    handleKey(e) {
      if (e.key === "ArrowLeft") {
        stepBy(-1);
        return true;
      }
      if (e.key === "ArrowRight") {
        stepBy(1);
        return true;
      }
      if (e.key === " ") {
        e.preventDefault();
        togglePlay();
        return true;
      }
      return false;
    },
  };
})();
