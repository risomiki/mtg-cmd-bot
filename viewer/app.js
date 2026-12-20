(() => {
  const PERSONA_STYLE = {
    cautious: { emoji: "🛡️", label: "慎重派", color: "#38bdf8" },
    hunter: { emoji: "🎯", label: "最強ハンター", color: "#f59e0b" },
    avenger: { emoji: "🔥", label: "復讐鬼", color: "#ef4444" },
    chaotic: { emoji: "🎲", label: "気まぐれ", color: "#c084fc" },
    calm: { emoji: "🧠", label: "冷静", color: "#34d399" },
    default: { emoji: "⚔️", label: "標準", color: "#94a3b8" },
  };

  const REASON_LABELS = {
    COOPERATE_AGAINST_LEADER: { text: "魔王包囲・協調", cls: "reason-coop" },
    COOPERATE_CONSERVE_FOR_LEADER: { text: "魔王対策で温存", cls: "reason-coop" },
    GRUDGE_RETALIATION: { text: "怨恨報復", cls: "reason-grudge" },
    STEALTH_LOW_PROFILE: { text: "ヘイト管理・潜伏", cls: "reason-stealth" },
    CAUTIOUS_HOLD: { text: "慎重・守勢維持", cls: "reason-stealth" },
    AGGRESSIVE_PUSH: { text: "強気プッシュ", cls: "reason-grudge" },
    CHAOTIC_WHIM: { text: "気まぐれ選択", cls: "reason-chaos" },
    LOW_LIFE_FINISH: { text: "トドメ狙い", cls: "reason-grudge" },
    HIGHEST_THREAT: { text: "最大脅威評価", cls: "" },
    TARGETED_INTERACTION: { text: "妨害スペル", cls: "reason-grudge" },
    STACK_RESPONSE: { text: "⚡ スタック応答", cls: "reason-chaos" },
    TRIGGERED: { text: "🔔 誘発", cls: "reason-coop" },
    RESOLVED: { text: "解決", cls: "reason-coop" },
    FIZZLED: { text: "立ち消え", cls: "reason-grudge" },
    COMMANDER_DAMAGE: { text: "👑 統率者ダメ", cls: "reason-grudge" },
    SPELL_CAST: { text: "呪文詠唱", cls: "" },
    ABILITY_ACTIVATED: { text: "能力起動", cls: "" },
    LAND_DROP: { text: "土地プレイ", cls: "" },
    TOKEN_CREATED: { text: "🪙 トークン生成", cls: "reason-coop" },
    COMBAT_COMMIT: { text: "攻撃宣言", cls: "" },
    COMBAT_BLOCK: { text: "ブロック宣言", cls: "reason-stealth" },
    COMBAT_DAMAGE: { text: "戦闘ダメージ", cls: "reason-grudge" },
    NONCOMBAT_DAMAGE: { text: "効果ダメージ", cls: "reason-grudge" },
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

  const state = {
    replays: [],
    currentReplay: null,
    currentRoundIndex: 0,
    viewMode: "single", // single | all
    timelineFilter: "key", // key | all | ai
    showDebugZones: false,
    playTimer: null,
  };

  const el = {
    replaySelect: document.getElementById("replaySelect"),
    fileInput: document.getElementById("fileInput"),
    btnModeSingle: document.getElementById("btnModeSingle"),
    btnModeAll: document.getElementById("btnModeAll"),
    btnModeBoard: document.getElementById("btnModeBoard"),
    emptyState: document.getElementById("emptyState"),
    viewerContent: document.getElementById("viewerContent"),
    heroBadges: document.getElementById("heroBadges"),
    matchTitle: document.getElementById("matchTitle"),
    matchSummary: document.getElementById("matchSummary"),
    mvpQuote: document.getElementById("mvpQuote"),
    tableStatusSection: document.getElementById("tableStatusSection"),
    tableRoundLabel: document.getElementById("tableRoundLabel"),
    tableLeaderBanner: document.getElementById("tableLeaderBanner"),
    tableGrid: document.getElementById("tableGrid"),
    playbackBar: document.getElementById("playbackBar"),
    btnFirst: document.getElementById("btnFirst"),
    btnPrev: document.getElementById("btnPrev"),
    btnPlay: document.getElementById("btnPlay"),
    btnNext: document.getElementById("btnNext"),
    btnLast: document.getElementById("btnLast"),
    roundPills: document.getElementById("roundPills"),
    singleStage: document.getElementById("singleStage"),
    allRoundsStage: document.getElementById("allRoundsStage"),
    boardStage: document.getElementById("boardStage"),
    postGameStats: document.getElementById("postGameStats"),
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

  function cardRefHtml(enName) {
    const raw = String(enName ?? "").trim();
    if (!raw) return "";
    const ja = trCard(raw);
    return `<span class="card-ref" data-card-en="${esc(raw)}">《${esc(ja)}》</span>`;
  }

  function formatTargetHtml(targetDesc) {
    if (!targetDesc) return "";
    const raw = String(targetDesc);
    return raw.replace(/\[([^\]]+)\]/g, (_, inner) => {
      const cleaned = inner.replace(/\s*\(\d+\)\s*$/, "").trim();
      if (!cleaned) return "";
      const ja = trCard(cleaned);
      const isCard = ja !== cleaned || /^[A-Za-z]/.test(cleaned);
      if (isCard) {
        return `<span class="card-ref" data-card-en="${esc(cleaned)}">《${esc(ja)}》</span>`;
      }
      return esc(cleaned);
    });
  }

  function formatCardListWithCounts(cardList) {
    if (!Array.isArray(cardList) || cardList.length === 0) return "";
    const counts = new Map();
    for (const item of cardList) {
      // Preserve optional " (P/T)" suffix for creatures on battlefield
      const ptMatch = String(item).match(/^(.+?)\s*(\([^)]+\))$/);
      const label = ptMatch ? `${trCard(ptMatch[1])} ${ptMatch[2]}` : trCard(item);
      counts.set(label, (counts.get(label) || 0) + 1);
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([name, cnt]) => (cnt > 1 ? `${name} ×${cnt}` : name))
      .join("\n");
  }

  function formatLandListTooltip(landsList) {
    return formatCardListWithCounts(landsList);
  }

  function personaInfo(id) {
    return PERSONA_STYLE[id] || PERSONA_STYLE.default;
  }

  function shortByFullName(replay, fullName) {
    const p = (replay.players || []).find((x) => x.name === fullName);
    return p ? p.shortName : fullName;
  }

  function stopAutoPlay() {
    if (state.playTimer) {
      clearInterval(state.playTimer);
      state.playTimer = null;
      el.btnPlay.textContent = "▶ 自動再生";
    }
  }

  function toggleAutoPlay() {
    if (state.playTimer) {
      stopAutoPlay();
      return;
    }
    if (!state.currentReplay) return;
    if (state.currentRoundIndex >= state.currentReplay.rounds.length - 1) {
      state.currentRoundIndex = 0;
      renderCurrentRound();
    }
    el.btnPlay.textContent = "⏸ 停止";
    state.playTimer = setInterval(() => {
      if (!state.currentReplay) {
        stopAutoPlay();
        return;
      }
      if (state.currentRoundIndex < state.currentReplay.rounds.length - 1) {
        state.currentRoundIndex++;
        renderCurrentRound();
      } else {
        stopAutoPlay();
      }
    }, 3500);
  }

  async function init() {
    if (window.CardI18n) {
      await window.CardI18n.load();
    }
    try {
      const res = await fetch("/api/replays");
      if (res.ok) {
        const data = await res.json();
        state.replays = data.replays || [];
      } else {
        throw new Error("fallback");
      }
    } catch {
      try {
        const res2 = await fetch("replays/index.json");
        if (res2.ok) {
          const data2 = await res2.json();
          state.replays = data2.replays || [];
        }
      } catch {
        state.replays = [];
      }
    }

    populateReplaySelect();
    if (state.replays.length > 0) {
      // Always default to the most recently generated replay (listReplays sorts newest first)
      el.replaySelect.value = state.replays[0].file;
      await loadReplayFile(state.replays[0].file);
    } else {
      el.emptyState.classList.remove("hidden");
    }
  }

  function populateReplaySelect() {
    el.replaySelect.innerHTML = "";
    if (state.replays.length === 0) {
      const opt = document.createElement("option");
      opt.textContent = "リプレイなし";
      el.replaySelect.appendChild(opt);
      return;
    }
    for (const r of state.replays) {
      const opt = document.createElement("option");
      opt.value = r.file;
      const tag = String(r.commentarySource || "").includes("llm") ? "✨LLM" : "📝自動";
      opt.textContent = `[${tag}] ${r.title} (${r.totalRounds}R)`;
      el.replaySelect.appendChild(opt);
    }
  }

  async function loadReplayFile(fileName) {
    stopAutoPlay();
    const res = await fetch(`replays/${encodeURIComponent(fileName)}`);
    if (!res.ok) {
      alert(`リプレイ読み込み失敗: ${fileName}`);
      return;
    }
    const replay = await res.json();
    setReplay(replay);
  }

  async function setReplay(replay) {
    stopAutoPlay();
    state.currentReplay = replay;
    state.currentRoundIndex = 0;
    el.emptyState.classList.add("hidden");
    el.viewerContent.classList.remove("hidden");

    // Preload Japanese oracle texts for cards appearing in this replay (~5ms)
    if (window.CardI18n && window.CardI18n.loadOracleForCards) {
      const names = new Set();
      for (const rd of replay.rounds || []) {
        for (const ev of rd.events || []) {
          if (ev.cardName) names.add(ev.cardName);
        }
      }
      await window.CardI18n.loadOracleForCards([...names]);
    }

    renderHero();
    renderRoundPills();
    renderPostGameStats();
    renderView();
  }

  function renderHero() {
    const r = state.currentReplay;
    const meta = r.commentaryMeta || {};
    const isLlm = String(meta.source || "").includes("llm");
    const badges = [];
    badges.push(
      `<span class="badge ${isLlm ? "badge-llm" : ""}">${isLlm ? "✨ LLM実況・心の声" : "📝 テンプレート実況"} (${esc(meta.source || "-")})</span>`
    );
    badges.push(`<span class="badge badge-gold">⏱ 全 ${r.totalRounds} ラウンド</span>`);
    if (r.winner) {
      const pInfo = personaInfo(r.winner.personalityId);
      badges.push(
        `<span class="badge badge-win">🏆 勝者: ${esc(r.winner.shortName)} (${pInfo.emoji} ${esc(r.winner.personalityName)})</span>`
      );
    } else if (r.isDraw) {
      badges.push(`<span class="badge">🤝 引き分け (DRAW)</span>`);
    }
    el.heroBadges.innerHTML = badges.join("");
    el.matchTitle.textContent = meta.matchTitle || r.id || "MTG統率者戦リプレイ";
    el.matchSummary.textContent = meta.matchSummary || "";
    if (meta.mvpQuote) {
      el.mvpQuote.textContent = meta.mvpQuote;
      el.mvpQuote.classList.remove("hidden");
    } else {
      el.mvpQuote.classList.add("hidden");
    }
  }

  function renderRoundPills() {
    const r = state.currentReplay;
    el.roundPills.innerHTML = "";
    r.rounds.forEach((roundObj, idx) => {
      const hasElim = (roundObj.events || []).some((e) => e.actionType === "PLAYER_ELIMINATED");
      const isLast = idx === r.rounds.length - 1;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "round-pill" + (hasElim ? " has-elim" : "");
      btn.dataset.idx = String(idx);
      btn.textContent = `R${roundObj.round}${hasElim ? " 💀" : ""}${isLast && !r.isDraw ? " 🏆" : ""}`;
      btn.addEventListener("click", () => {
        stopAutoPlay();
        state.currentRoundIndex = idx;
        renderCurrentRound();
      });
      el.roundPills.appendChild(btn);
    });
  }

  function renderTableState(roundObj) {
    const r = state.currentReplay;
    const isFinalRound = roundObj.round === r.totalRounds;
    el.tableRoundLabel.textContent = `Round ${roundObj.round} / ${r.totalRounds}`;

    if (roundObj.tableLeaderShort) {
      el.tableLeaderBanner.textContent = `👑 現在の魔王（トップ脅威）: ${roundObj.tableLeaderShort}`;
      el.tableLeaderBanner.classList.remove("hidden");
    } else {
      el.tableLeaderBanner.classList.add("hidden");
    }

    const playerMetaByName = new Map(r.players.map((p) => [p.name, p]));
    el.tableGrid.innerHTML = roundObj.playerStates
      .map((ps) => {
        const pm = playerMetaByName.get(ps.name) || {};
        const pInfo = personaInfo(ps.personalityId);
        const isWinnerNow = isFinalRound && pm.won;
        const dead = !ps.alive;

        const classes = ["seat-card"];
        if (ps.isLeader && ps.alive) classes.push("is-leader");
        if (dead) classes.push("is-eliminated");
        if (isWinnerNow) classes.push("is-winner");

        let statusChip = `<span class="metric-chip">生存中</span>`;
        if (isWinnerNow) {
          statusChip = `<span class="metric-chip status-win">🏆 WINNER</span>`;
        } else if (ps.eliminatedThisRound) {
          statusChip = `<span class="metric-chip status-dead">💀 このRで脱落</span>`;
        } else if (ps.eliminatedBefore) {
          statusChip = `<span class="metric-chip status-dead">💀 R${pm.eliminatedTurn} 脱落</span>`;
        } else if (ps.isLeader) {
          statusChip = `<span class="metric-chip status-leader">👑 魔王</span>`;
        }

        const lifeChip =
          ps.life != null
            ? `<span class="metric-chip">❤️ <strong>${ps.life}</strong></span>`
            : "";
        const bfListText = formatCardListWithCounts(ps.battlefieldNonLands);
        const boardTooltip = bfListText
          ? `【戦場（非土地） ${ps.battlefieldNonLands.length}枚】\n${bfListText}\n\n（AI盤面脅威度スコア: ${Math.round(ps.boardScore ?? 0)}）`
          : `戦場に非土地パーマネントなし（AI盤面脅威度スコア: ${Math.round(ps.boardScore ?? 0)}）`;
        const boardChip =
          ps.boardScore != null
            ? `<span class="metric-chip has-tooltip" title="${esc(boardTooltip)}">盤面 <strong>${Math.round(ps.boardScore)}</strong> ⓘ</span>`
            : "";
        const landTooltip = formatLandListTooltip(ps.landsList);
        const landChip =
          ps.lands != null
            ? `<span class="metric-chip ${landTooltip ? "has-tooltip" : ""}" ${landTooltip ? `title="${esc(landTooltip)}"` : ""}>土地 <strong>${ps.lands}</strong>${landTooltip ? " ⓘ" : ""}</span>`
            : "";
        const handChip =
          ps.handCount != null
            ? `<span class="metric-chip">手札 <strong>${ps.handCount}</strong></span>`
            : "";
        const libChip =
          ps.libraryCount != null
            ? `<span class="metric-chip">山札 <strong>${ps.libraryCount}</strong></span>`
            : "";
        const gyTooltip = formatCardListWithCounts(ps.graveyardList);
        const gyChip =
          ps.graveyardCount != null
            ? `<span class="metric-chip ${gyTooltip ? "has-tooltip" : ""}" ${gyTooltip ? `title="${esc("【墓地】\n" + gyTooltip)}"` : ""}>墓地 <strong>${ps.graveyardCount}</strong>${gyTooltip ? " ⓘ" : ""}</span>`
            : "";

        const cmdDmgEntries = Object.entries(ps.commanderDamageTaken || {}).filter(([, v]) => v > 0);
        const cmdDmgHtml = cmdDmgEntries.length
          ? `<div class="cmd-dmg-strip">👑 統率者ダメ: ${cmdDmgEntries
              .map(([cmdName, v]) => `${cardRefHtml(cmdName)} <strong>${v}/21</strong>`)
              .join(" / ")}</div>`
          : "";

        const grudgeEntries = Object.entries(ps.grudges || {})
          .filter(([, v]) => v >= 20)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 2);
        const grudgeHtml = grudgeEntries.length
          ? `<div class="grudge-strip">🔥 怨恨: ${grudgeEntries
              .map(([k, v]) => `${esc(shortByFullName(r, k))}(${Math.round(v)})`)
              .join(" / ")}</div>`
          : "";

        return `
          <div class="${classes.join(" ")}" style="--seat-color: ${pInfo.color}">
            <div class="seat-top">
              <span class="seat-name">${esc(ps.shortName)}</span>
              <span class="persona-pill">${pInfo.emoji} ${esc(pm.personalityName || pInfo.label)}</span>
            </div>
            <div class="seat-commander" title="${esc(pm.commander || "")}">統率者: ${pm.commander ? cardRefHtml(pm.commander) : "-"}</div>
            <div class="seat-metrics">
              ${statusChip}
              ${lifeChip}
              ${boardChip}
              ${landChip}
              ${handChip}
              ${libChip}
              ${gyChip}
            </div>
            ${cmdDmgHtml}
            ${grudgeHtml}
          </div>
        `;
      })
      .join("");
  }

  function renderScoreBars(replay, event) {
    const scores = event.metrics?.opponentScores;
    if (!scores) return "";
    const entries = Object.entries(scores).sort((a, b) => (b[1].total || 0) - (a[1].total || 0));
    const maxTotal = Math.max(100, ...entries.map(([, s]) => Math.max(0, s.total || 0)));

    const rows = entries
      .map(([oppName, s]) => {
        const boardW = Math.max(0, ((s.weightedBoard || 0) / maxTotal) * 100);
        const grudgeW = Math.max(0, ((s.grudgeBonus || 0) / maxTotal) * 100);
        const leaderW = Math.max(0, ((s.leaderBonus || 0) / maxTotal) * 100);
        const lifeW = Math.max(0, ((s.lifePressure || 0) / maxTotal) * 100);
        const chosenMark = oppName === event.targetPlayer ? "▶ " : "";
        return `
          <div class="score-row">
            <span>${chosenMark}${esc(shortByFullName(replay, oppName))}</span>
            <div class="score-track" title="盤面:${s.weightedBoard} 怨恨:${s.grudgeBonus} 魔王:${s.leaderBonus} ライフ:${s.lifePressure} 乱数:${s.chaosNoise}">
              <div class="seg-board" style="width:${boardW}%"></div>
              <div class="seg-grudge" style="width:${grudgeW}%"></div>
              <div class="seg-leader" style="width:${leaderW}%"></div>
              <div class="seg-life" style="width:${lifeW}%"></div>
            </div>
            <span style="text-align:right;font-weight:700;">${Math.round(s.total || 0)}</span>
          </div>
        `;
      })
      .join("");

    return `
      <div class="score-bars">${rows}</div>
      <div class="score-legend">
        <span><i class="legend-dot seg-board"></i>盤面</span>
        <span><i class="legend-dot seg-grudge"></i>怨恨</span>
        <span><i class="legend-dot seg-leader"></i>魔王協調</span>
        <span><i class="legend-dot seg-life"></i>ライフ圧</span>
      </div>
    `;
  }

  function shouldShowEvent(ev) {
    if (state.timelineFilter === "all") return true;
    if (state.timelineFilter === "ai") {
      return [
        "CHOOSE_ATTACK_TARGET",
        "ADJUST_AGGRESSION",
        "SPARE_ALLY_COOPERATION",
        "HOLD_BACK_STEALTH",
        "PLAYER_ELIMINATED",
      ].includes(ev.actionType);
    }
    // "key": include PLAY_LAND, spells, abilities, resolutions, combat, damage, stack responses, and AI decisions
    return true;
  }

  function splitCardListPreservingCommas(raw) {
    const parts = String(raw || "").split(", ").filter(Boolean);
    const out = [];
    let i = 0;
    while (i < parts.length) {
      if (i + 1 < parts.length) {
        const two = `${parts[i]}, ${parts[i + 1]}`;
        if (trCard(two) !== two) {
          out.push(two);
          i += 2;
          continue;
        }
      }
      out.push(parts[i]);
      i += 1;
    }
    return out;
  }

  function renderDecisionItemHtml(replay, ev) {
    const pInfo = personaInfo(ev.actorPersonality);
    const rMeta = REASON_LABELS[ev.reason] || { text: ev.reason || ev.actionType, cls: "" };
    const isStackResp = Number(ev.metrics?.stackDepth || 0) >= 2 && ev.metrics?.respondingToCard;
    let extraCls = "";
    if (ev.actionType === "PLAYER_ELIMINATED") extraCls = "type-elim";
    else if (isStackResp) extraCls = "type-stack-resp";
    else if (ev.actionType === "SPELL_RESOLVED") extraCls = "type-resolved";
    else if (ev.actionType === "SPARE_ALLY_COOPERATION") extraCls = "type-spare";
    else if (ev.actionType === "HOLD_BACK_STEALTH") extraCls = "type-stealth";

    const phaseLabel = ev.phase && PHASE_LABELS[ev.phase] ? `<span class="phase-tag">${esc(PHASE_LABELS[ev.phase])}</span>` : "";

    let desc = "";
    if (ev.actionType === "PLAY_LAND") {
      desc = `🏔️ <strong>${esc(ev.actorShort)}</strong> が土地 ${cardRefHtml(ev.cardName)} をプレイ`;
    } else if (ev.actionType === "TOKEN_CREATED") {
      const ptNote = ev.metrics?.pt ? ` (${ev.metrics.pt})` : "";
      desc = `🪙 <strong>${esc(ev.actorShort)}</strong> がトークン <strong>《${esc(trCard(ev.cardName))}》${esc(ptNote)}</strong> を生成`;
    } else if (ev.actionType === "CAST_SPELL") {
      const cmdMark = ev.metrics?.isCommander ? "👑 " : "🃏 ";
      const xTag = ev.metrics?.xValue != null ? ` <span class="x-val-badge">X=${ev.metrics.xValue}</span>` : "";
      const tgt = ev.metrics?.targetDescription ? ` → 対象: ${formatTargetHtml(ev.metrics.targetDescription)}` : "";
      desc = `${cmdMark}<strong>${esc(ev.actorShort)}</strong> が ${cardRefHtml(ev.cardName)}${xTag} を詠唱${tgt}`;
    } else if (ev.actionType === "ACTIVATE_ABILITY") {
      const tgt = ev.metrics?.targetDescription ? ` → 対象: ${formatTargetHtml(ev.metrics.targetDescription)}` : "";
      desc = `⚙️ <strong>${esc(ev.actorShort)}</strong> が ${cardRefHtml(ev.cardName)} の能力を起動${tgt}`;
    } else if (ev.actionType === "TRIGGER_ABILITY") {
      const tgt = ev.metrics?.targetDescription ? ` → 対象: ${formatTargetHtml(ev.metrics.targetDescription)}` : "";
      const rawTrig = String(ev.metrics?.stackDescription || "").trim();
      const jaTrig = rawTrig && window.CardI18n?.formatResolutionJa
        ? `: <span class="resolve-desc">${esc(window.CardI18n.formatResolutionJa(ev.cardName, rawTrig, false))}</span>`
        : "";
      desc = `🔔 <strong>${esc(ev.actorShort)}</strong> の ${cardRefHtml(ev.cardName)} が誘発（スタックへ）${tgt}${jaTrig}`;
    } else if (ev.actionType === "SPELL_RESOLVED") {
      const fizzled = Boolean(ev.metrics?.hasFizzled);
      const rawDetail = String(ev.metrics?.stackDescription || "").trim();
      const jaDetail = window.CardI18n && window.CardI18n.formatResolutionJa
        ? window.CardI18n.formatResolutionJa(ev.cardName, rawDetail, Boolean(ev.metrics?.isSpell))
        : rawDetail;
      desc = fizzled
        ? `↳ ❌ ${cardRefHtml(ev.cardName)} は立ち消え`
        : `↳ ✅ ${cardRefHtml(ev.cardName)} 解決${jaDetail ? `: <span class="resolve-desc">${esc(jaDetail)}</span>` : ""}`;
    } else if (ev.actionType === "CHOOSE_ATTACK_TARGET") {
      desc = `🎯 <strong>${esc(ev.actorShort)}</strong> が攻撃先を <strong>${esc(ev.targetShort)}</strong> に決定`;
    } else if (ev.actionType === "DECLARE_ATTACKERS") {
      // Use structured metrics.attackers[] so card names with commas (e.g. "Giada, Font of Hope") are NOT split!
      const atkList = Array.isArray(ev.metrics?.attackers) && ev.metrics.attackers.length > 0
        ? ev.metrics.attackers
        : splitCardListPreservingCommas(ev.cardName);
      const cardsHtml = atkList.map((n) => cardRefHtml(n)).join(", ");
      desc = `⚔️ <strong>${esc(ev.actorShort)}</strong> → <strong>${esc(ev.targetShort)}</strong>（${ev.metrics?.attackerCount || atkList.length || 1}体: ${cardsHtml}）`;
    } else if (ev.actionType === "DECLARE_BLOCKERS") {
      const blockText = String(ev.cardName || "")
        .split(", ")
        .filter(Boolean)
        .map((pair) => {
          const parts = pair.split(" -> ");
          if (parts.length === 2) {
            return `${cardRefHtml(parts[0])} → ${cardRefHtml(parts[1])}`;
          }
          return esc(trCard(pair));
        })
        .join(", ");
      desc = `🛡️ <strong>${esc(ev.actorShort)}</strong> がブロック宣言（${blockText}）`;
    } else if (ev.actionType === "PLAYER_DAMAGED") {
      const lifeNote = ev.metrics?.victimLifeAfter != null ? `（残ライフ <strong>${ev.metrics.victimLifeAfter}</strong>）` : "";
      const cmdNote = ev.metrics?.isCommanderDamage
        ? ` <span class="cmd-dmg-badge">👑 統率者ダメ ${ev.metrics.commanderDamageTotal ?? "?"}/21</span>`
        : "";
      desc = `💥 <strong>${esc(ev.actorShort)}</strong> → <strong>${esc(ev.targetShort)}</strong> に <strong>${ev.metrics?.amount ?? "?"}点</strong>ダメージ${lifeNote}${cmdNote}`;
    } else if (ev.actionType === "SPARE_ALLY_COOPERATION") {
      desc = `🤝 <strong>${esc(ev.actorShort)}</strong> が <strong>${esc(ev.targetShort)}</strong> への攻撃を見送り（魔王 ${esc(shortByFullName(replay, ev.metrics?.tableLeader))} 警戒）`;
    } else if (ev.actionType === "HOLD_BACK_STEALTH") {
      desc = `🥷 <strong>${esc(ev.actorShort)}</strong> が ${cardRefHtml(ev.cardName)} の展開を温存（ヘイト管理）`;
    } else if (ev.actionType === "ADJUST_AGGRESSION") {
      desc = `🎚️ <strong>${esc(ev.actorShort)}</strong> の攻撃性シフト: ${ev.metrics?.baseAggression} → ${ev.metrics?.adjustedAggression}（対 ${esc(ev.targetShort)}）`;
    } else if (ev.actionType === "CAST_TARGETED_SPELL") {
      const xTag = ev.metrics?.xValue != null ? ` <span class="x-val-badge">X=${ev.metrics.xValue}</span>` : "";
      const tgt = ev.metrics?.targetDescription ? `（対象: ${formatTargetHtml(ev.metrics.targetDescription)}）` : "";
      desc = `✨ <strong>${esc(ev.actorShort)}</strong> が ${cardRefHtml(ev.cardName)}${xTag} を <strong>${esc(ev.targetShort)}</strong> へ使用${tgt}`;
    } else if (ev.actionType === "PLAYER_ELIMINATED") {
      desc = `💀 <strong>${esc(ev.actorShort)}</strong> が脱落（${esc(ev.reason)}）`;
    } else {
      desc = esc(ev.summary);
    }

    const stackBanner = isStackResp
      ? `<div class="stack-response-banner">↳ ⚡ スタック応答（深さ${ev.metrics.stackDepth}）: <strong>${esc(ev.metrics.respondingToShort || ev.metrics.respondingToPlayer || "")}</strong> の${cardRefHtml(ev.metrics.respondingToCard)}に割り込み！</div>`
      : "";
    const bars = ev.actionType === "CHOOSE_ATTACK_TARGET" ? renderScoreBars(replay, ev) : "";

    return `
      <div class="decision-item ${extraCls}">
        ${stackBanner}
        <div class="decision-top">
          <span>${phaseLabel}${pInfo.emoji} ${desc}</span>
          <span class="reason-badge ${rMeta.cls}">${esc(rMeta.text)}</span>
        </div>
        ${bars}
      </div>
    `;
  }

  function buildTurnsTimelineHtml(replay, roundObj) {
    // Use structured turns[] if available, else synthesize from events by rawTurn
    let turns = Array.isArray(roundObj.turns) && roundObj.turns.length > 0 ? roundObj.turns : null;
    if (!turns) {
      const byTurn = new Map();
      for (const ev of roundObj.events || []) {
        const t = ev.rawTurn || roundObj.round;
        if (!byTurn.has(t)) {
          byTurn.set(t, {
            rawTurn: t,
            activePlayerShort: ev.activePlayerShort || ev.actorShort,
            activePlayerPersonality: ev.actorPersonality,
            lifeSnapshot: null,
            events: [],
          });
        }
        byTurn.get(t).events.push(ev);
      }
      turns = [...byTurn.values()].sort((a, b) => a.rawTurn - b.rawTurn);
    }

    if (turns.length === 0) {
      return `<p style="color:var(--text-muted);font-size:0.82rem;margin:0;">このラウンドの特筆アクションなし</p>`;
    }

    return turns
      .map((t) => {
        const ownerMeta = personaInfo(t.activePlayerPersonality);
        const visibleEvents = (t.events || []).filter(shouldShowEvent);
        const lifeHtml = t.lifeSnapshot
          ? `<div class="turn-life-strip">${Object.entries(t.lifeSnapshot)
              .map(([name, life]) => `<span>${esc(shortByFullName(replay, name))}: <strong>${life}</strong></span>`)
              .join("")}</div>`
          : "";
        const evHtml = visibleEvents.length
          ? visibleEvents.map((ev) => renderDecisionItemHtml(replay, ev)).join("")
          : `<p class="turn-empty">（このターンはフィルタ対象のアクションなし）</p>`;
        const debugHtml = state.showDebugZones && t.debugZones
          ? `<div class="debug-zones-box">
              ${Object.entries(t.debugZones.hand || {})
                .map(([pName, cards]) => {
                  const libCnt = t.debugZones.libraryCount?.[pName] ?? "?";
                  const libTop = (t.debugZones.libraryTop?.[pName] || []).slice(0, 3).map((c) => cardRefHtml(c)).join(", ");
                  const handStr = (cards || []).map((c) => cardRefHtml(c)).join(", ");
                  return `<div class="debug-zone-row">
                    <strong>${esc(shortByFullName(replay, pName))}</strong>
                    <span>手札(${(cards || []).length}): ${handStr || "なし"}</span>
                    <span>山札(${libCnt}) Top: ${libTop || "-"}</span>
                  </div>`;
                })
                .join("")}
            </div>`
          : "";
        return `
          <div class="turn-block" style="--seat-color:${ownerMeta.color}">
            <div class="turn-block-head">
              <span class="turn-owner">${ownerMeta.emoji} Turn ${t.rawTurn} — <strong>${esc(t.activePlayerShort || "")}</strong> のターン</span>
              ${lifeHtml}
            </div>
            ${debugHtml}
            <div class="turn-events">${evHtml}</div>
          </div>
        `;
      })
      .join("");
  }

  function buildRoundCardHtml(replay, roundObj) {
    const c = roundObj.commentary || { announcer: "", innerVoices: [], tableTalk: [] };

    const talkHtml = (c.tableTalk || []).length
      ? c.tableTalk
          .map((t) => {
            const pInfo = personaInfo(t.personalityId);
            const targetTag = t.targetShort ? `<span class="talk-target">→ ${esc(t.targetShort)}へ</span>` : "";
            return `
              <div class="talk-item" style="--seat-color: ${pInfo.color}">
                <div class="talk-header">
                  <span class="talk-speaker">${pInfo.emoji} ${esc(t.speakerShort || t.speaker)}</span>
                  ${targetTag}
                </div>
                <p class="talk-line">「${esc(t.line)}」</p>
              </div>
            `;
          })
          .join("")
      : `<p style="color:var(--text-muted);font-size:0.84rem;margin:0;">（このラウンドは静かな展開で発言なし）</p>`;

    const thoughtHtml = (c.innerVoices || []).length
      ? c.innerVoices
          .map((iv) => {
            const pInfo = personaInfo(iv.personalityId);
            return `
              <div class="thought-item">
                <div class="thought-header">
                  <span style="font-weight:700;color:${pInfo.color}">${pInfo.emoji} ${esc(iv.actorShort || iv.actor)} の本音</span>
                  <span class="mood-tag">${esc(iv.mood || "思考")}</span>
                </div>
                <p class="thought-text">（${esc(iv.thought)}）</p>
              </div>
            `;
          })
          .join("")
      : `<p style="color:var(--text-muted);font-size:0.84rem;margin:0;">（特筆すべき心の声なし）</p>`;

    const timelineHtml = buildTurnsTimelineHtml(replay, roundObj);

    return `
      <div class="round-card">
        <div class="panel">
          <h4 class="panel-title">
            <span>🎬 Round ${roundObj.round} 観戦ブース</span>
            ${roundObj.tableLeaderShort ? `<span class="badge badge-gold">👑 魔王: ${esc(roundObj.tableLeaderShort)}</span>` : ""}
          </h4>
          <div class="announcer-box">
            <div class="announcer-label">🎙️ 実況アナウンス</div>
            <p class="announcer-text">${esc(c.announcer || "このラウンドの実況はありません。")}</p>
          </div>
          <div class="feed-group">
            <div class="feed-group-title">💬 テーブルトーク（卓上の発言・駆け引き）</div>
            ${talkHtml}
          </div>
          <div class="feed-group" style="margin-bottom:0">
            <div class="feed-group-title">💭 Botたちの心の声（本音・思考）</div>
            ${thoughtHtml}
          </div>
        </div>
        <div class="panel">
          <h4 class="panel-title">
            <span>⏱️ ターン別・時系列タイムライン（スタック応答付）</span>
            <div class="timeline-filter-bar">
              <button type="button" class="btn btn-chip tl-filter ${state.timelineFilter === "key" ? "active" : ""}" data-filter="key">主要＋スタック</button>
              <button type="button" class="btn btn-chip tl-filter ${state.timelineFilter === "all" ? "active" : ""}" data-filter="all">すべて</button>
              <button type="button" class="btn btn-chip tl-filter ${state.timelineFilter === "ai" ? "active" : ""}" data-filter="ai">AI判断のみ</button>
              <button type="button" class="btn btn-chip tl-debug ${state.showDebugZones ? "active" : ""}" title="手札・山札トップを表示">🐞 デバッグ</button>
            </div>
          </h4>
          ${timelineHtml}
        </div>
      </div>
    `;
  }

  function renderCurrentRound() {
    const r = state.currentReplay;
    if (!r || !r.rounds.length) return;
    const roundObj = r.rounds[state.currentRoundIndex];

    // Sync round pills
    el.roundPills.querySelectorAll(".round-pill").forEach((pill, idx) => {
      pill.classList.toggle("active", idx === state.currentRoundIndex);
    });
    el.btnFirst.disabled = state.currentRoundIndex === 0;
    el.btnPrev.disabled = state.currentRoundIndex === 0;
    el.btnNext.disabled = state.currentRoundIndex >= r.rounds.length - 1;
    el.btnLast.disabled = state.currentRoundIndex >= r.rounds.length - 1;

    renderTableState(roundObj);
    el.singleStage.innerHTML = buildRoundCardHtml(r, roundObj);
    bindTimelineFilters(el.singleStage);
  }

  function renderAllRounds() {
    const r = state.currentReplay;
    if (!r) return;
    const lastRound = r.rounds[r.rounds.length - 1];
    if (lastRound) renderTableState(lastRound);
    el.allRoundsStage.innerHTML = r.rounds.map((ro) => buildRoundCardHtml(r, ro)).join("");
    bindTimelineFilters(el.allRoundsStage);
  }

  function bindTimelineFilters(container) {
    container.querySelectorAll(".tl-filter").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.timelineFilter = btn.dataset.filter;
        renderView();
      });
    });
    container.querySelectorAll(".tl-debug").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.showDebugZones = !state.showDebugZones;
        renderView();
      });
    });
  }

  // ==================== CARD IMAGE HOVER PREVIEW (Scryfall lazy + cached) ====================
  const imgPreviewEl = document.createElement("div");
  imgPreviewEl.id = "cardImagePreview";
  imgPreviewEl.className = "card-image-preview hidden";
  imgPreviewEl.innerHTML = `<img alt="card preview" /><div class="card-preview-caption"></div>`;
  document.body.appendChild(imgPreviewEl);
  const previewImg = imgPreviewEl.querySelector("img");
  const previewCap = imgPreviewEl.querySelector(".card-preview-caption");
  let activeHoverCard = "";

  function positionPreview(x, y) {
    const pad = 16;
    const w = 220;
    const h = 310;
    const left = x + pad + w > window.innerWidth ? Math.max(8, x - w - pad) : x + pad;
    const top = y + pad + h > window.innerHeight ? Math.max(8, window.innerHeight - h - 8) : y + pad;
    imgPreviewEl.style.left = `${left}px`;
    imgPreviewEl.style.top = `${top}px`;
  }

  document.addEventListener("mouseover", (e) => {
    const target = e.target.closest?.(".card-ref");
    if (!target) return;
    const enName = target.dataset.cardEn;
    if (!enName) return;
    activeHoverCard = enName;
    previewCap.textContent = `${trCard(enName)} (${enName})`;
    previewImg.src = `https://api.scryfall.com/cards/named?exact=${encodeURIComponent(enName)}&format=image&version=small`;
    imgPreviewEl.classList.remove("hidden");
    positionPreview(e.clientX, e.clientY);
  });

  document.addEventListener("mousemove", (e) => {
    if (!activeHoverCard) return;
    positionPreview(e.clientX, e.clientY);
  });

  document.addEventListener("mouseout", (e) => {
    const target = e.target.closest?.(".card-ref");
    if (!target) return;
    activeHoverCard = "";
    imgPreviewEl.classList.add("hidden");
  });

  function renderView() {
    if (state.viewMode === "single") {
      window.TabletopBoard?.stop();
      el.tableStatusSection?.classList.remove("hidden");
      el.playbackBar.classList.remove("hidden");
      el.singleStage.classList.remove("hidden");
      el.allRoundsStage.classList.add("hidden");
      el.boardStage?.classList.add("hidden");
      renderCurrentRound();
    } else if (state.viewMode === "board") {
      stopAutoPlay();
      el.tableStatusSection?.classList.add("hidden");
      el.playbackBar.classList.add("hidden");
      el.singleStage.classList.add("hidden");
      el.allRoundsStage.classList.add("hidden");
      el.boardStage?.classList.remove("hidden");
      const currentRoundObj = state.currentReplay?.rounds?.[state.currentRoundIndex];
      window.TabletopBoard?.mount(
        el.boardStage,
        state.currentReplay,
        currentRoundObj ? currentRoundObj.round : null
      );
    } else {
      stopAutoPlay();
      window.TabletopBoard?.stop();
      el.tableStatusSection?.classList.remove("hidden");
      el.playbackBar.classList.add("hidden");
      el.singleStage.classList.add("hidden");
      el.allRoundsStage.classList.remove("hidden");
      el.boardStage?.classList.add("hidden");
      renderAllRounds();
    }
  }

  function renderPostGameStats() {
    const r = state.currentReplay;
    el.postGameStats.innerHTML = r.players
      .map((p) => {
        const pInfo = personaInfo(p.personalityId);
        const cs = p.cardStats || {};
        const dealt = Object.values(p.damageDealtTo || {}).reduce((a, b) => a + b, 0);
        const taken = Object.values(p.damageTakenFrom || {}).reduce((a, b) => a + b, 0);
        const unused = (cs.unusedCardsInHandAtEnd || [])
          .filter((u) => !u.isLand)
          .map((u) => `${trCard(u.cardName)}(CMC${u.cmc}, ${u.turnsHeld}T)`)
          .join(", ");
        const bf = (cs.battlefieldNonLandsAtEnd || []).slice(0, 10).map((n) => trCard(n)).join(", ");
        return `
          <div class="postgame-card" style="--seat-color:${pInfo.color}">
            <h4>${pInfo.emoji} ${esc(p.shortName)} — ${esc(p.personalityName)} ${p.won ? "🏆" : `(R${p.eliminatedTurn ?? "-"}脱落)`}</h4>
            <p><strong>統率者:</strong> ${esc(trCard(p.commander) || "-")}（召喚 ${p.commanderCasts}回）</p>
            <p><strong>総与ダメ / 総被ダメ:</strong> ${dealt} / ${taken}　|　<strong>最終ライフ:</strong> ${p.finalLife}</p>
            <p><strong>土地推移:</strong> 最大${cs.maxLandsPlayed ?? "-"}枚　|　<strong>土地詰まり:</strong> ${cs.manaScrew ? "あり" : "なし"}　|　<strong>色事故:</strong> ${cs.colorScrew ? "あり" : "なし"}</p>
            <p><strong>初手:</strong> ${esc((cs.openingHand || []).map((n) => trCard(n)).join(", ") || "-")}</p>
            <p><strong>終了時の手札残留（非土地）:</strong> ${esc(unused || "なし")}</p>
            <p><strong>終了時の場（非土地）:</strong> ${esc(bf || "なし")}</p>
          </div>
        `;
      })
      .join("");
  }

  // Event listeners
  el.replaySelect.addEventListener("change", () => {
    if (el.replaySelect.value) loadReplayFile(el.replaySelect.value);
  });

  el.fileInput.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      if (!parsed.rounds || !parsed.players) {
        alert("観戦リプレイ形式のJSONではありません（scripts/generate_spectator.mjs の出力を選択してください）。");
        return;
      }
      setReplay(parsed);
    } catch (err) {
      alert(`JSON読み込みエラー: ${err.message}`);
    }
  });

  function setModeButtonActive(mode) {
    el.btnModeSingle.classList.toggle("active", mode === "single");
    el.btnModeAll.classList.toggle("active", mode === "all");
    el.btnModeBoard?.classList.toggle("active", mode === "board");
  }

  el.btnModeSingle.addEventListener("click", () => {
    state.viewMode = "single";
    setModeButtonActive("single");
    renderView();
  });

  el.btnModeAll.addEventListener("click", () => {
    state.viewMode = "all";
    setModeButtonActive("all");
    renderView();
  });

  el.btnModeBoard?.addEventListener("click", () => {
    state.viewMode = "board";
    setModeButtonActive("board");
    renderView();
  });

  el.btnFirst.addEventListener("click", () => {
    stopAutoPlay();
    state.currentRoundIndex = 0;
    renderCurrentRound();
  });
  el.btnPrev.addEventListener("click", () => {
    stopAutoPlay();
    if (state.currentRoundIndex > 0) {
      state.currentRoundIndex--;
      renderCurrentRound();
    }
  });
  el.btnNext.addEventListener("click", () => {
    stopAutoPlay();
    if (state.currentReplay && state.currentRoundIndex < state.currentReplay.rounds.length - 1) {
      state.currentRoundIndex++;
      renderCurrentRound();
    }
  });
  el.btnLast.addEventListener("click", () => {
    stopAutoPlay();
    if (state.currentReplay) {
      state.currentRoundIndex = state.currentReplay.rounds.length - 1;
      renderCurrentRound();
    }
  });
  el.btnPlay.addEventListener("click", toggleAutoPlay);

  document.addEventListener("keydown", (e) => {
    const spectatorTab = document.getElementById("tab-spectator");
    if (spectatorTab && spectatorTab.classList.contains("hidden")) return;
    if (!state.currentReplay) return;
    if (e.target && ["INPUT", "SELECT", "TEXTAREA"].includes(e.target.tagName)) return;
    if (state.viewMode === "board") {
      window.TabletopBoard?.handleKey(e);
      return;
    }
    if (state.viewMode !== "single") return;
    if (e.key === "ArrowLeft") {
      el.btnPrev.click();
    } else if (e.key === "ArrowRight") {
      el.btnNext.click();
    } else if (e.key === " ") {
      e.preventDefault();
      toggleAutoPlay();
    }
  });

  window.SpectatorViewer = {
    async reloadReplays(selectFile = null) {
      await init();
      if (selectFile) {
        el.replaySelect.value = selectFile;
        await loadReplayFile(selectFile);
      }
    },
    async openReplay(fileName) {
      await init();
      if (fileName) {
        el.replaySelect.value = fileName;
        await loadReplayFile(fileName);
      }
    },
  };

  init();
})();
