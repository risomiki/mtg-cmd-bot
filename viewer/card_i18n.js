/**
 * Lightweight English -> Japanese card name translator for MtgCmdBot Studio.
 * Currently backed by Forge's bundled cardnames-ja-JP.txt via /api/card-names-ja.
 * Later, when integrated with MTG-Vault, only this loader needs to swap to card_catalog.
 */
(() => {
  let dict = {};
  let oracleDict = {};
  let readyPromise = null;

  function load() {
    if (readyPromise) return readyPromise;
    readyPromise = fetch("/api/card-names-ja")
      .then((res) => (res.ok ? res.json() : {}))
      .then((data) => {
        if (data && typeof data === "object") {
          dict = data;
        }
        return dict;
      })
      .catch(() => ({}));
    return readyPromise;
  }

  async function loadOracleForCards(enNames) {
    const missing = [];
    const seen = new Set();
    for (const raw of enNames || []) {
      const clean = String(raw || "").trim();
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (oracleDict[key] || seen.has(key)) continue;
      seen.add(key);
      missing.push(clean);
    }
    if (missing.length === 0) return oracleDict;
    try {
      const res = await fetch("/api/card-oracle-ja", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ names: missing }),
      });
      if (res.ok) {
        const data = await res.json();
        Object.assign(oracleDict, data || {});
      }
    } catch {
      // ignore network errors
    }
    return oracleDict;
  }

  function lookupOracle(cardName) {
    const clean = String(cardName || "").trim();
    if (!clean) return null;
    const key = clean.toLowerCase();
    if (oracleDict[key]) return oracleDict[key];
    if (clean.includes(" // ")) {
      const fk = clean.split(" // ")[0].trim().toLowerCase();
      if (oracleDict[fk]) return oracleDict[fk];
    }
    return null;
  }

  function lookupSingle(name) {
    const trimmed = String(name || "").trim();
    if (!trimmed) return trimmed;
    const hit = dict[trimmed.toLowerCase()];
    if (hit) return hit;
    if (trimmed.includes(" // ")) {
      const front = trimmed.split(" // ")[0].trim();
      const fHit = dict[front.toLowerCase()];
      if (fHit) return fHit;
    }
    return trimmed;
  }

  /**
   * Translates a single card name or a comma-separated list of card names (e.g. attackers list).
   * Also handles "Blocker -> Attacker" pairs used in DECLARE_BLOCKERS.
   */
  function tr(text) {
    const raw = String(text ?? "");
    if (!raw) return raw;
    // Direct hit first (handles card names that contain commas, like "Daxos, Blessed by the Sun"!)
    const direct = dict[raw.trim().toLowerCase()];
    if (direct) return direct;

    // Handle block pair format "Card A -> Card B, Card C -> Card D"
    if (raw.includes(" -> ")) {
      return raw
        .split(", ")
        .map((pair) =>
          pair
            .split(" -> ")
            .map((part) => lookupSingle(part))
            .join(" → ")
        )
        .join(", ");
    }

    // Handle partner commanders separated by " / "
    if (raw.includes(" / ")) {
      return raw
        .split(" / ")
        .map((part) => lookupSingle(part))
        .join(" / ");
    }

    // Handle comma-separated list (preserving card names that contain commas via greedy join check)
    if (raw.includes(", ")) {
      const parts = raw.split(", ");
      const out = [];
      let i = 0;
      while (i < parts.length) {
        if (i + 1 < parts.length) {
          const two = `${parts[i]}, ${parts[i + 1]}`;
          if (dict[two.toLowerCase()]) {
            out.push(dict[two.toLowerCase()]);
            i += 2;
            continue;
          }
        }
        out.push(lookupSingle(parts[i]));
        i += 1;
      }
      return out.join(", ");
    }

    return lookupSingle(raw);
  }

  /**
   * Formats Forge targetDescription strings like "[Aether Adept (105)]" or "[Plains (12)] [Daxos, Blessed by the Sun (40)]"
   * by stripping internal object IDs "(105)" and translating card names into Japanese.
   */
  function trTarget(targetDesc) {
    const raw = String(targetDesc ?? "").trim();
    if (!raw) return "";
    // Replace every bracketed item "[Card Name (123)]" or "[Player]"
    const replaced = raw.replace(/\[([^\]]+)\]/g, (_, inner) => {
      const cleaned = inner.replace(/\s*\(\d+\)\s*$/, "").trim();
      if (!cleaned) return "";
      const ja = lookupSingle(cleaned);
      // If it matched a card in the dictionary, wrap with 《》
      if (dict[cleaned.toLowerCase()] || (cleaned.includes(" // ") && dict[cleaned.split(" // ")[0].trim().toLowerCase()])) {
        return `《${ja}》`;
      }
      return cleaned;
    });
    return replaced.trim();
  }

  function extractTargetCardNames(targetDesc) {
    const raw = String(targetDesc ?? "").trim();
    if (!raw) return [];
    const names = [];
    const re = /\[([^\]]+)\]/g;
    let m;
    while ((m = re.exec(raw)) !== null) {
      const cleaned = m[1].replace(/\s*\(\d+\)\s*$/, "").trim();
      if (cleaned) names.push(cleaned);
    }
    return names;
  }

  const KEYWORD_MATCHERS = [
    [/draw/i, /引く/],
    [/sacrifice/i, /生け贄/],
    [/token/i, /トークン/],
    [/loses?\s+\d+\s+life|lose life/i, /ライフを失う/],
    [/gains?\s+.*life|gain life/i, /ライフを得る/],
    [/damage/i, /ダメージ/],
    [/counter/i, /カウンター/],
    [/exile/i, /追放/],
    [/destroy/i, /破壊/],
    [/search/i, /探す/],
    [/combat/i, /戦闘/],
    [/double/i, /倍/],
    [/cast/i, /唱える/],
    [/enters/i, /戦場に出た/],
    [/dies/i, /死亡/],
    [/attacks/i, /攻撃/],
    [/upkeep/i, /アップキープ/],
    [/end step/i, /終了ステップ/],
    [/whenever|when/i, /たび|とき/],
    [/at the beginning/i, /開始時/],
  ];

  function pickBestJapaneseLine(rawEn, jaOracleText) {
    if (!jaOracleText) return "";
    const lines = jaOracleText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) return "";
    if (lines.length === 1) return lines[0];

    let bestLine = lines[0];
    let bestScore = -1;
    for (const line of lines) {
      let score = 0;
      for (const [enRe, jaRe] of KEYWORD_MATCHERS) {
        if (enRe.test(rawEn) && jaRe.test(line)) {
          score += 2;
        }
      }
      // Prefer longer non-keyword-only lines when resolving an ability
      if (line.length > 14) score += 0.5;
      if (score > bestScore) {
        bestScore = score;
        bestLine = line;
      }
    }
    return bestLine;
  }

  /**
   * Formats Forge's GameEventSpellResolved stackDescription into clean Japanese.
   * Strips Forge's debug brackets like "[Card: Challenger Troll (312), Activator: ミナ, ...]"
   * and maps triggered/activated effects to official Japanese oracle text from cardnames-ja-JP.txt.
   */
  function formatResolutionJa(cardName, rawStackDesc, isSpell) {
    const raw = String(rawStackDesc || "").trim();
    const oracle = lookupOracle(cardName);

    // 1. Permanent spell resolving onto the battlefield (e.g. "Giada, Font of Hope - Creature 2 / 2")
    const permMatch = raw.match(/\s-\s(Creature\s+\d+\s*\/\s*\d+|Artifact|Enchantment|Planeswalker|Battle|Kindred|Land)/i);
    if (isSpell && permMatch) {
      const ptMatch = permMatch[1].match(/Creature\s+(\d+)\s*\/\s*(\d+)/i);
      if (ptMatch) {
        return `戦場に出た（クリーチャー ${ptMatch[1]}/${ptMatch[2]}）`;
      }
      const typeJa = oracle?.type ? oracle.type.split("—")[0].trim() : permMatch[1];
      return `戦場に出た（${typeJa}）`;
    }

    // 2. Extract clean context from Forge's trailing bracket "[Card: X (123), Activator: Y, ...]" or "[Player: Z]"
    let contextNote = "";
    const bracketMatch = raw.match(/\[([^\]]+)\]$/);
    const cleanEn = raw.replace(/\s*\[[^\]]+\]\s*$/, "").trim();
    if (bracketMatch) {
      const inner = bracketMatch[1];
      const cardM = inner.match(/Card:\s*([^,\]]+?)(?:\s*\(\d+\))?(?:,|$)/);
      const playerM = inner.match(/Player:\s*([^,\]]+?)(?:,|$)/);
      if (cardM) {
        const trigCardEn = cardM[1].trim();
        contextNote = `（誘発元: 《${lookupSingle(trigCardEn)}》）`;
      } else if (playerM) {
        contextNote = `（対象: ${playerM[1].trim()}）`;
      }
    }

    // 3. Look up matching Japanese oracle text line
    if (oracle && oracle.text) {
      const jaLine = pickBestJapaneseLine(cleanEn, oracle.text);
      if (jaLine) {
        const clipped = jaLine.length > 110 ? jaLine.slice(0, 110) + "…" : jaLine;
        return `${clipped}${contextNote}`;
      }
    }

    // 4. Fallback: clean up Forge "(123)" IDs from English text
    const fallback = cleanEn.replace(/\s*\(\d+\)/g, "");
    const clipped = fallback.length > 110 ? fallback.slice(0, 110) + "…" : fallback;
    return `${clipped}${contextNote}`;
  }

  window.CardI18n = { load, loadOracleForCards, tr, trTarget, extractTargetCardNames, formatResolutionJa };
})();
