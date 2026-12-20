(() => {
  const PERSONA_META = {
    cautious: { emoji: "🛡️", color: "#38bdf8" },
    hunter: { emoji: "🎯", color: "#f59e0b" },
    avenger: { emoji: "🔥", color: "#ef4444" },
    chaotic: { emoji: "🎲", color: "#c084fc" },
    calm: { emoji: "🧠", color: "#34d399" },
    default: { emoji: "⚔️", color: "#94a3b8" },
  };

  const SLIDER_LABELS = [
    ["aggression", "攻撃性"],
    ["stealth", "目立ちにくさ"],
    ["vengefulness", "執念深さ"],
    ["cooperation", "協調性"],
    ["randomness", "気まぐれ度"],
  ];

  const state = {
    activeTab: "run",
    decks: [],
    profiles: [],
    history: [],
    reports: [],
    currentReportDetail: null,
    seats: [
      { name: "アリス", deck: "starter_white.dck", bot: "cautious" },
      { name: "ボブ", deck: "starter_blue.dck", bot: "hunter" },
      { name: "ケンジ", deck: "starter_red.dck", bot: "avenger" },
      { name: "ミナ", deck: "starter_green.dck", bot: "calm" },
    ],
    pollTimer: null,
    lastCompletedJobId: null,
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

  function pct(ratio) {
    return `${Math.round((Number(ratio) || 0) * 1000) / 10}%`;
  }

  async function api(url, opts = {}) {
    const res = await fetch(url, {
      headers: { "Content-Type": "application/json" },
      ...opts,
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    return data;
  }

  // ==================== TAB NAVIGATION ====================
  function switchTab(tabName) {
    state.activeTab = tabName;
    document.querySelectorAll(".nav-tab").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.tab === tabName);
    });
    document.querySelectorAll(".tab-panel").forEach((panel) => {
      panel.classList.toggle("hidden", panel.id !== `tab-${tabName}`);
    });
  }

  document.querySelectorAll(".nav-tab").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  // ==================== SETUP & RUN TAB ====================
  function renderSetupSeats() {
    const grid = document.getElementById("setupSeatsGrid");
    if (!grid) return;

    // Ensure selected decks exist in loaded decks list
    if (state.decks.length > 0) {
      const deckNames = new Set(state.decks.map((d) => d.fileName));
      state.seats.forEach((s, idx) => {
        if (!deckNames.has(s.deck)) {
          s.deck = state.decks[idx % state.decks.length].fileName;
        }
      });
    }

    grid.innerHTML = state.seats
      .map((seat, idx) => {
        const meta = PERSONA_META[seat.bot] || PERSONA_META.default;
        const deckOpts = state.decks
          .map(
            (d) =>
              `<option value="${esc(d.fileName)}" ${d.fileName === seat.deck ? "selected" : ""}>${esc(d.name)} (${esc(d.fileName)})</option>`
          )
          .join("");
        const botOpts = state.profiles
          .map((p) => {
            const pm = PERSONA_META[p.id] || PERSONA_META.default;
            return `<option value="${esc(p.id)}" ${p.id === seat.bot ? "selected" : ""}>${pm.emoji} ${esc(p.name)} (${esc(p.id)})</option>`;
          })
          .join("");

        const selDeck = state.decks.find((d) => d.fileName === seat.deck);
        const selProf = state.profiles.find((p) => p.id === seat.bot);
        const pp = selProf?.personality || {};

        return `
          <div class="setup-seat-card" style="--seat-color:${meta.color}">
            <div class="seat-top">
              <span class="seat-name">Seat ${idx + 1}</span>
              <span class="persona-pill">${meta.emoji} ${esc(selProf?.name || seat.bot)}</span>
            </div>
            <label class="form-field">
              <span>Bot名（表示名）</span>
              <input class="form-input seat-name-input" type="text" data-seat="${idx}" value="${esc(seat.name || "")}" placeholder="空欄でデッキ名を使用" />
            </label>
            <label class="form-field">
              <span>デッキ</span>
              <select class="control-select seat-deck-select" data-seat="${idx}">${deckOpts}</select>
            </label>
            <div class="seat-commander" title="${esc(selDeck?.commander || "")}">統率者: ${esc(trCard(selDeck?.commander) || "-")}</div>
            <label class="form-field">
              <span>Bot 性格</span>
              <select class="control-select seat-bot-select" data-seat="${idx}">${botOpts}</select>
            </label>
            <div class="seat-metrics">
              <span class="metric-chip">攻 <strong>${pp.aggression ?? "-"}</strong></span>
              <span class="metric-chip">潜 <strong>${pp.stealth ?? "-"}</strong></span>
              <span class="metric-chip">怨 <strong>${pp.vengefulness ?? "-"}</strong></span>
              <span class="metric-chip">協 <strong>${pp.cooperation ?? "-"}</strong></span>
            </div>
          </div>
        `;
      })
      .join("");

    grid.querySelectorAll(".seat-name-input").forEach((inp) => {
      inp.addEventListener("input", (e) => {
        state.seats[Number(e.target.dataset.seat)].name = e.target.value;
      });
    });

    grid.querySelectorAll(".seat-deck-select").forEach((sel) => {
      sel.addEventListener("change", (e) => {
        state.seats[Number(e.target.dataset.seat)].deck = e.target.value;
        renderSetupSeats();
      });
    });
    grid.querySelectorAll(".seat-bot-select").forEach((sel) => {
      sel.addEventListener("change", (e) => {
        state.seats[Number(e.target.dataset.seat)].bot = e.target.value;
        renderSetupSeats();
      });
    });
  }

  document.getElementById("btnShuffleBots").addEventListener("click", () => {
    const ids = state.profiles.map((p) => p.id);
    if (ids.length === 0) return;
    const shuffled = [...ids].sort(() => Math.random() - 0.5);
    state.seats.forEach((s, i) => {
      s.bot = shuffled[i % shuffled.length];
    });
    renderSetupSeats();
  });

  document.getElementById("btnRotateSetup").addEventListener("click", () => {
    const first = state.seats.shift();
    state.seats.push(first);
    renderSetupSeats();
  });

  document.querySelectorAll(".btn-chip[data-games]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.getElementById("runGames").value = btn.dataset.games;
    });
  });

  async function startSimulation() {
    const payload = {
      batchName: document.getElementById("runBatchName").value.trim(),
      names: state.seats.map((s) => (s.name || "").trim()),
      decks: state.seats.map((s) => s.deck),
      bots: state.seats.map((s) => s.bot),
      games: Number(document.getElementById("runGames").value) || 1,
      bracket: Number(document.getElementById("runBracket").value) || 2,
      timeout: Number(document.getElementById("runTimeout").value) || 180,
      seed: document.getElementById("runSeed").value.trim(),
      rotateSeats: document.getElementById("runRotateSeats").checked,
      autoReplay: document.getElementById("runAutoReplay").checked,
    };

    try {
      const { job } = await api("/api/jobs/start", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      renderJobState(job);
      ensurePolling();
    } catch (err) {
      alert(`開始エラー: ${err.message}`);
    }
  }

  async function stopSimulation() {
    try {
      await api("/api/jobs/stop", { method: "POST" });
      await pollJobOnce();
    } catch (err) {
      alert(`停止エラー: ${err.message}`);
    }
  }

  document.getElementById("btnStartSim").addEventListener("click", startSimulation);
  document.getElementById("btnStopSim").addEventListener("click", stopSimulation);

  function renderJobState(job) {
    const btnStart = document.getElementById("btnStartSim");
    const btnStop = document.getElementById("btnStopSim");
    const statusText = document.getElementById("runStatusText");
    const card = document.getElementById("jobProgressCard");
    const title = document.getElementById("jobProgressTitle");
    const count = document.getElementById("jobProgressCount");
    const bar = document.getElementById("jobProgressBar");
    const consoleBox = document.getElementById("jobConsole");
    const resultActions = document.getElementById("jobResultActions");
    const btnReport = document.getElementById("btnOpenJobReport");
    const btnReplay = document.getElementById("btnOpenJobReplay");
    const navDot = document.getElementById("navJobBadge");

    if (!job) {
      btnStart.disabled = false;
      btnStop.classList.add("hidden");
      navDot.classList.add("hidden");
      statusText.textContent = "待機中";
      return;
    }

    card.classList.remove("hidden");
    const isRunning = job.status === "running";
    btnStart.disabled = isRunning;
    btnStop.classList.toggle("hidden", !isRunning);
    navDot.classList.toggle("hidden", !isRunning);

    const completed = job.progress?.completedGames || 0;
    const total = Math.max(1, job.progress?.totalGames || 1);
    const percent = job.status === "completed" ? 100 : Math.min(98, Math.round((completed / total) * 100));
    bar.style.width = `${percent}%`;
    count.textContent = `${completed} / ${total} 試合`;

    if (isRunning) {
      const elapsedSec = job.startedAt
        ? Math.max(0, Math.floor((Date.now() - Date.parse(job.startedAt)) / 1000))
        : 0;
      const em = Math.floor(elapsedSec / 60);
      const es = elapsedSec % 60;
      const elapsedStr = `${em}分${String(es).padStart(2, "0")}秒`;
      const chunkNote = job.progress?.totalChunks > 1
        ? ` (ローテーション ${job.progress.currentChunk}/${job.progress.totalChunks})`
        : "";
      title.textContent = `⏳ 実行中: ${job.id}${chunkNote}（経過 ${elapsedStr}）`;
      statusText.textContent = `実行中 (${completed}/${total} 試合完了・経過 ${elapsedStr})...`;
      resultActions.classList.add("hidden");
    } else if (job.status === "completed") {
      title.textContent = `✅ 完了: ${job.id}`;
      statusText.textContent = `完了しました (${job.id})`;
      resultActions.classList.remove("hidden");
      btnReport.onclick = async () => {
        await loadReports(job.result?.reportName);
        switchTab("reports");
      };
      if (job.result?.replayFile) {
        btnReplay.classList.remove("hidden");
        btnReplay.onclick = async () => {
          switchTab("spectator");
          if (window.SpectatorViewer) {
            await window.SpectatorViewer.openReplay(job.result.replayFile);
          }
        };
      } else {
        btnReplay.classList.add("hidden");
      }

      if (state.lastCompletedJobId !== job.id) {
        state.lastCompletedJobId = job.id;
        loadReports();
        if (window.SpectatorViewer) window.SpectatorViewer.reloadReplays();
      }
    } else if (job.status === "cancelled") {
      title.textContent = `⏹ 停止済み: ${job.id}`;
      statusText.textContent = "ユーザーにより停止されました";
      resultActions.classList.add("hidden");
    } else {
      title.textContent = `❌ エラー終了: ${job.id}`;
      statusText.textContent = job.error || "エラーで終了しました";
      resultActions.classList.add("hidden");
    }

    consoleBox.textContent = (job.logs || []).join("\n");
    consoleBox.scrollTop = consoleBox.scrollHeight;
  }

  async function pollJobOnce() {
    try {
      const data = await api("/api/jobs/current");
      renderJobState(data.current);
      if (!data.current || data.current.status !== "running") {
        if (state.pollTimer) {
          clearInterval(state.pollTimer);
          state.pollTimer = null;
        }
      }
    } catch {
      // ignore transient error
    }
  }

  function ensurePolling() {
    if (state.pollTimer) return;
    state.pollTimer = setInterval(pollJobOnce, 2000);
  }

  // ==================== DECKS TAB ====================
  async function loadDecks() {
    const data = await api("/api/decks");
    state.decks = data.decks || [];
    renderDecksList();
    renderSetupSeats();
  }

  function renderDecksList() {
    const grid = document.getElementById("decksListGrid");
    if (state.decks.length === 0) {
      grid.innerHTML = `<p class="helper-text">デッキが見つかりません。</p>`;
      return;
    }
    grid.innerHTML = state.decks
      .map((d) => {
        const gcBadge = d.gameChangers.length
          ? `<span class="badge" style="color:#fca5a5;border-color:rgba(248,113,113,0.5);">⚠️ GC: ${esc(d.gameChangers.join(", "))}</span>`
          : `<span class="badge badge-win">✅ Bracket 2 OK</span>`;
        return `
          <div class="deck-card">
            <h4>${esc(d.name)}</h4>
            <p class="helper-text" style="margin-bottom:6px;">ファイル: <code>${esc(d.fileName)}</code></p>
            <p style="margin:0 0 8px 0;">統率者: <strong title="${esc(d.commander || "")}">${esc(trCard(d.commander) || "-")}</strong></p>
            <div class="seat-metrics">
              <span class="metric-chip">合計 <strong>${d.totalCards}</strong>枚</span>
              <span class="metric-chip">推定土地 <strong>${d.estimatedLands}</strong>枚</span>
              ${gcBadge}
            </div>
          </div>
        `;
      })
      .join("");
  }

  async function submitDeckImport(dryRun) {
    const box = document.getElementById("impResultBox");
    const payload = {
      fileName: document.getElementById("impFileName").value.trim(),
      name: document.getElementById("impDeckName").value.trim(),
      commander: document.getElementById("impCommander").value.trim(),
      rawText: document.getElementById("impRawText").value,
      dryRun,
    };
    try {
      const res = await api("/api/decks/import", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      box.classList.remove("hidden");
      const warnHtml = res.warnings.length
        ? `<ul style="margin:6px 0;padding-left:18px;color:#fde68a;">${res.warnings.map((w) => `<li>${esc(w)}</li>`).join("")}</ul>`
        : `<p style="color:var(--success);margin:6px 0;">✅ 全カードが Forge DB に一致し、統率者戦形式として問題ありません！</p>`;
      const missHtml = res.missingCards.length
        ? `<p style="color:#fca5a5;margin:6px 0;">未一致カード: <code>${esc(res.missingCards.join(", "))}</code></p>`
        : "";
      box.innerHTML = `
        <strong>${res.saved ? `💾 保存完了: decks/${esc(res.fileName)}` : `🔍 検証プレビュー: ${esc(res.fileName)}`}</strong>
        <p style="margin:4px 0;">デッキ名: ${esc(res.name)} / 統率者: ${esc(res.commander || "-")} / 合計: ${res.totalCards}枚 (統率者${res.commanderCount} + メイン${res.mainCount})</p>
        ${warnHtml}
        ${missHtml}
      `;
      if (res.saved) {
        await loadDecks();
      }
    } catch (err) {
      box.classList.remove("hidden");
      box.innerHTML = `<span style="color:#fca5a5;">エラー: ${esc(err.message)}</span>`;
    }
  }

  document.getElementById("btnRefreshDecks").addEventListener("click", loadDecks);
  document.getElementById("btnValidateDeck").addEventListener("click", () => submitDeckImport(true));
  document.getElementById("btnSaveDeck").addEventListener("click", () => submitDeckImport(false));

  // ==================== PROFILES TAB ====================
  async function loadProfiles() {
    const data = await api("/api/profiles");
    state.profiles = data.profiles || [];
    state.history = data.history || [];
    renderProfiles();
    renderSetupSeats();
  }

  function renderProfiles() {
    const histSel = document.getElementById("historySelect");
    histSel.innerHTML = state.history.length
      ? state.history.map((h) => `<option value="${esc(h)}">📦 ${esc(h)}</option>`).join("")
      : `<option value="">バックアップ履歴なし</option>`;

    const grid = document.getElementById("profilesGrid");
    grid.innerHTML = state.profiles
      .map((p) => {
        const meta = PERSONA_META[p.id] || PERSONA_META.default;
        const pp = p.personality || {};
        const slidersHtml = SLIDER_LABELS.map(([key, label]) => {
          const val = pp[key] ?? 0.5;
          return `
            <div class="slider-row">
              <span>${label}</span>
              <input type="range" min="0" max="1" step="0.05" value="${val}" data-prof="${esc(p.id)}" data-key="${key}" />
              <strong id="val-${esc(p.id)}-${key}">${Number(val).toFixed(2)}</strong>
            </div>
          `;
        }).join("");

        return `
          <div class="profile-card" style="--seat-color:${meta.color}">
            <div class="seat-top" style="margin-bottom:6px;">
              <span class="seat-name">${meta.emoji} ${esc(p.name)} (<code>${esc(p.id)}</code>)</span>
              <span class="badge">Base: ${esc(p.baseForgeProfile || "Default")}</span>
            </div>
            <p class="helper-text" style="margin-bottom:10px;">${esc(p.description || "")}</p>
            ${slidersHtml}
            <div class="inline-actions" style="margin-top:10px;">
              <button class="btn btn-primary btn-save-prof" data-prof="${esc(p.id)}" type="button">💾 保存</button>
              <span id="msg-${esc(p.id)}" class="status-text"></span>
            </div>
          </div>
        `;
      })
      .join("");

    grid.querySelectorAll('input[type="range"]').forEach((inp) => {
      inp.addEventListener("input", (e) => {
        const { prof, key } = e.target.dataset;
        const out = document.getElementById(`val-${prof}-${key}`);
        if (out) out.textContent = Number(e.target.value).toFixed(2);
      });
    });

    grid.querySelectorAll(".btn-save-prof").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.prof;
        const personality = {};
        grid.querySelectorAll(`input[type="range"][data-prof="${id}"]`).forEach((inp) => {
          personality[inp.dataset.key] = Number(inp.value);
        });
        const msg = document.getElementById(`msg-${id}`);
        try {
          const res = await api(`/api/profiles/${encodeURIComponent(id)}`, {
            method: "PUT",
            body: JSON.stringify({ personality }),
          });
          msg.textContent = `✅ 保存完了（退避: ${res.backupSnapshot}）`;
          await loadProfiles();
        } catch (err) {
          msg.textContent = `❌ ${err.message}`;
        }
      });
    });
  }

  document.getElementById("btnRollbackProfile").addEventListener("click", async () => {
    const snap = document.getElementById("historySelect").value;
    if (!snap) return;
    if (!confirm(`世代 ${snap} の性格設定へ復元しますか？`)) return;
    try {
      const res = await api("/api/profiles/rollback", {
        method: "POST",
        body: JSON.stringify({ snapshot: snap }),
      });
      alert(`${res.restored} 件のプロフィールを復元しました。`);
      await loadProfiles();
    } catch (err) {
      alert(`復元エラー: ${err.message}`);
    }
  });

  // ==================== ANALYTICS REPORTS TAB ====================
  async function loadReports(selectName = null) {
    const data = await api("/api/reports");
    state.reports = data.reports || [];
    const sel = document.getElementById("reportSelect");
    const empty = document.getElementById("reportEmpty");
    const body = document.getElementById("reportBody");

    sel.innerHTML = "";
    if (state.reports.length === 0) {
      empty.classList.remove("hidden");
      body.classList.add("hidden");
      return;
    }
    empty.classList.add("hidden");
    body.classList.remove("hidden");

    for (const r of state.reports) {
      const opt = document.createElement("option");
      opt.value = r.name;
      opt.textContent = `${r.name} [${r.verdict} ${r.overallScore}点 / ${r.totalGames}試合]`;
      sel.appendChild(opt);
    }
    const target = selectName && state.reports.some((r) => r.name === selectName)
      ? selectName
      : state.reports[0].name;
    sel.value = target;
    await loadReportDetail(target);
  }

  async function loadReportDetail(name) {
    const detail = await api(`/api/reports/${encodeURIComponent(name)}`);
    state.currentReportDetail = detail;
    const s = detail.summary;
    const sc = s.scorecard;

    const vCls = sc.verdict === "PASS" ? "pill-pass" : sc.verdict === "WARN" ? "pill-warn" : "pill-fail";
    document.getElementById("reportVerdictBanner").innerHTML = `
      <div class="hero-badges">
        <span class="badge badge-gold">${esc(s.meta.bracketName)}</span>
        <span class="badge">試合数: ${s.meta.totalGames} (決着 ${s.meta.finishedGames} / 引分 ${s.meta.drawGames})</span>
      </div>
      <h3 style="margin:4px 0;">総合評価: <span class="${vCls}">${esc(sc.verdict)} (${sc.overallScore} / 100点)</span></h3>
      <p class="helper-text" style="margin:0;">平均決着 ${sc.metrics.avgRounds}R (中央値 ${sc.metrics.medianRounds}R) / 勝率格差 ${pct(sc.metrics.winRateSpread)} / 早期脱落 ${pct(sc.metrics.earlyElimGameRate)}</p>
    `;

    document.getElementById("reportScorecardTable").innerHTML = `
      <table class="data-table">
        <thead><tr><th>評価項目</th><th>判定</th><th>合格ライン</th><th>実測値</th></tr></thead>
        <tbody>
          ${sc.checks
            .map((c) => {
              const cls = c.status === "PASS" ? "pill-pass" : c.status === "WARN" ? "pill-warn" : "pill-fail";
              return `<tr><td>${esc(c.label)}</td><td class="${cls}">${esc(c.status)}</td><td>${esc(c.target)}</td><td>${esc(c.actual)}</td></tr>`;
            })
            .join("")}
        </tbody>
      </table>
    `;

    document.getElementById("reportBotsTable").innerHTML = `
      <table class="data-table">
        <thead><tr><th>Bot</th><th>勝率</th><th>平均生存R</th><th>最初脱落</th><th>与ダメ/被ダメ</th><th>ヘイト比</th><th>首位集中</th></tr></thead>
        <tbody>
          ${s.bots
            .map((b) => {
              const meta = PERSONA_META[b.id] || PERSONA_META.default;
              return `<tr>
                <td>${meta.emoji} ${esc(b.name)} (<code>${esc(b.id)}</code>)</td>
                <td><strong>${pct(b.winRate)}</strong> (${b.wins}/${b.games})</td>
                <td>${b.avgSurvivalRounds}R</td>
                <td>${pct(b.firstOutRate)}</td>
                <td>${b.avgDamageDealt} / ${b.avgDamageTaken}</td>
                <td>${b.hateRatio}</td>
                <td>${pct(b.leaderFocusRate)}</td>
              </tr>`;
            })
            .join("")}
        </tbody>
      </table>
    `;

    const updates = detail.tuningPatch?.updates || [];
    const patchBox = document.getElementById("reportPatchBox");
    if (updates.length > 0) {
      patchBox.innerHTML = `
        <div class="seat-top" style="margin-bottom:6px;">
          <strong>✨ ルールベース改善案（${updates.length}件）</strong>
          <button id="btnApplyReportPatch" class="btn btn-primary" type="button">✨ この改善案を profiles/ に適用</button>
        </div>
        <ul style="margin:6px 0 0 0;padding-left:18px;">
          ${updates
            .map(
              (u) =>
                `<li><code>${esc(u.profileId)}</code>: ${esc(JSON.stringify(u.personality))} — ${esc(u.rationale)}</li>`
            )
            .join("")}
        </ul>
      `;
      document.getElementById("btnApplyReportPatch").addEventListener("click", async () => {
        if (!confirm("この改善案を profiles/*.json に適用しますか？（自動バックアップされます）")) return;
        try {
          const res = await api(`/api/reports/${encodeURIComponent(detail.name)}/apply-patch`, {
            method: "POST",
          });
          alert(`適用しました！\n${res.output}`);
          await loadProfiles();
        } catch (err) {
          alert(`適用エラー: ${err.message}`);
        }
      });
    } else {
      patchBox.innerHTML = `<span>大きなBotパラメータ偏りは検出されませんでした。</span>`;
    }

    const perDeckPrompts = detail.perDeckPrompts || {};
    const perDeckKeys = Object.keys(perDeckPrompts);

    document.getElementById("reportDecksTable").innerHTML = `
      <table class="data-table">
        <thead><tr><th>デッキ</th><th>勝率</th><th>土地詰まり / 色事故</th><th>抜き候補（腐りやすいカード）</th><th>活躍カード</th><th>個別分析</th></tr></thead>
        <tbody>
          ${s.decks
            .map((d) => {
              const stuck = (d.stuckCardCandidates || [])
                .slice(0, 3)
                .map((c) => `${trCard(c.cardName)}(CMC${c.cmc}, ${c.gamesStuck}/${d.games})`)
                .join("<br>");
              const mvp = (d.mvpCards || [])
                .slice(0, 3)
                .map((c) => `${trCard(c.cardName)}(勝${c.winAppearances}/${c.appearances})`)
                .join("<br>");
              const baseSlug = String(d.fileName || d.deckName || "").replace(/\.dck$/i, "");
              const matchKey = perDeckKeys.find((k) => k === `llm_prompt_deck_${baseSlug}.md` || k.includes(baseSlug));
              const btnHtml = matchKey
                ? `<button class="btn btn-chip btn-copy-perdeck" data-key="${esc(matchKey)}" type="button">📋 改造＆回し方</button>`
                : `<span style="color:var(--text-muted);font-size:0.74rem;">再集計で生成</span>`;
              return `<tr>
                <td><strong>${esc(d.deckName)}</strong><br><span style="color:var(--text-muted);font-size:0.76rem;" title="${esc(d.commander || "")}">${esc(trCard(d.commander) || "-")}</span></td>
                <td>${pct(d.winRate)}</td>
                <td>${pct(d.manaScrewRate)} / ${pct(d.colorScrewRate)}</td>
                <td>${stuck || "-"}</td>
                <td>${mvp || "-"}</td>
                <td>${btnHtml}</td>
              </tr>`;
            })
            .join("")}
        </tbody>
      </table>
    `;

    document.querySelectorAll(".btn-copy-perdeck").forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.dataset.key;
        copyPrompt(perDeckPrompts[key], `${key}`);
      });
    });

    document.getElementById("reportGamesTable").innerHTML = `
      <table class="data-table">
        <thead><tr><th>#</th><th>決着R</th><th>勝者デッキ</th><th>勝者Bot</th><th>脱落順</th><th>観戦リプレイ</th></tr></thead>
        <tbody>
          ${(s.gamesOverview || [])
            .map(
              (g) => `<tr>
                <td>${g.gameIndex}</td>
                <td>${g.rounds}R</td>
                <td>${esc(g.winnerDeck)}</td>
                <td>${esc(g.winnerBot)}</td>
                <td>${esc((g.eliminations || []).join(" → ") || "-")}</td>
                <td><button class="btn btn-chip btn-gen-replay" data-log="${esc(g.sourceFile)}" data-game="${g.gameIndex}" type="button">🎬 観戦する</button></td>
              </tr>`
            )
            .join("")}
        </tbody>
      </table>
    `;

    document.querySelectorAll(".btn-gen-replay").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const logFile = btn.dataset.log;
        const gameIndex = Number(btn.dataset.game);
        btn.disabled = true;
        btn.textContent = "生成中...";
        try {
          const res = await api("/api/replays/generate", {
            method: "POST",
            body: JSON.stringify({ logFile, gameIndex }),
          });
          switchTab("spectator");
          if (window.SpectatorViewer) {
            await window.SpectatorViewer.openReplay(res.replayFile);
          }
        } catch (err) {
          alert(`リプレイ生成エラー: ${err.message}`);
        } finally {
          btn.disabled = false;
          btn.textContent = "🎬 観戦する";
        }
      });
    });
  }

  document.getElementById("reportSelect").addEventListener("change", (e) => {
    if (e.target.value) loadReportDetail(e.target.value);
  });
  document.getElementById("btnRefreshReports").addEventListener("click", () => loadReports());

  async function copyPrompt(text, label) {
    const fb = document.getElementById("copyFeedback");
    try {
      await navigator.clipboard.writeText(text || "");
      fb.textContent = `✅ ${label}をコピーしました`;
      setTimeout(() => (fb.textContent = ""), 3000);
    } catch {
      fb.textContent = "クリップボードへのコピーに失敗しました";
    }
  }

  document.getElementById("btnCopyBotPrompt").addEventListener("click", () => {
    copyPrompt(state.currentReportDetail?.botPrompt, "Bot育成プロンプト");
  });
  document.getElementById("btnCopyDeckPrompt").addEventListener("click", () => {
    copyPrompt(state.currentReportDetail?.deckPrompt, "デッキ改造プロンプト");
  });

  // ==================== INIT ====================
  async function initStudio() {
    if (window.CardI18n) {
      await window.CardI18n.load();
    }
    await Promise.all([loadDecks(), loadProfiles(), loadReports(), pollJobOnce()]);
    // If a job is currently running, keep polling
    if (document.getElementById("btnStopSim") && !document.getElementById("btnStopSim").classList.contains("hidden")) {
      ensurePolling();
    }
  }

  initStudio();
})();
