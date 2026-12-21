package forge.ai.commander;

import java.util.LinkedHashMap;
import java.util.Map;

/**
 * External JSON-configurable personality parameters for Commander AI bots.
 */
public class BotPersonality {
    public String id = "default";
    public String name = "デフォルト";
    public String description = "標準的なバランス型Bot";
    public String baseForgeProfile = "Default";
    public PersonalityParams personality = new PersonalityParams();
    public WeightParams weights = new WeightParams();
    /** Optional Phase B experience map: lower-case commander English name -> threat bias (-30..+50). */
    public Map<String, Double> commanderThreatBias = new LinkedHashMap<>();
    /** Optional Phase B deck-specific heuristic parameters. */
    public DeckParams deckParams = null;

    public static class DeckParams {
        /** Phase aggression multipliers (0.0..2.0, default 1.0). */
        public Double earlyAggression = null;
        public Double midAggression = null;
        public Double lateAggression = null;
        public Double mulliganMinLands = null;
        public Double mulliganMaxLands = null;
        public Double commanderCastPriority = null;
        public Double boardWipeThreshold = null;
        /** Optional card name (lower-case or exact) -> importance bonus weight (-20..50). */
        public Map<String, Double> cardImportanceWeights = new LinkedHashMap<>();
    }

    public static class PersonalityParams {
        /** 0.0 (defensive) to 1.0 (very aggressive). */
        public double aggression = 0.50;
        /** 0.0 (always develops) to 1.0 (holds back when ahead to avoid drawing hate). */
        public double stealth = 0.30;
        /** 0.0 (forgiving) to 1.0 (relentlessly retaliates against anyone who harms it). */
        public double vengefulness = 0.40;
        /** 0.0 (selfish/opportunistic) to 1.0 (focuses table leader and spares allies). */
        public double cooperation = 0.50;
        /** 0.0 (purely deterministic) to 1.0 (highly whimsical/chaotic targeting). */
        public double randomness = 0.10;
    }

    public static class WeightParams {
        public double threatBoardWeight = 1.0;
        public double threatLifeWeight = 0.8;
        public double grudgeDamageWeight = 12.0;
        public double grudgeRemovalWeight = 45.0;
        public double grudgeDecayPerTurn = 0.85;
        public double leaderFocusBonus = 180.0;
        public double stealthBoardLeadRatio = 1.25;
        public int stealthMinCreatures = 3;
    }

    public static BotPersonality defaultPersonality() {
        return new BotPersonality();
    }

    public PersonalityParams getPersonality() {
        if (personality == null) {
            personality = new PersonalityParams();
        }
        return personality;
    }

    public WeightParams getWeights() {
        if (weights == null) {
            weights = new WeightParams();
        }
        return weights;
    }

    public double getAggression() {
        return clamp01(getPersonality().aggression);
    }

    public double getStealth() {
        return clamp01(getPersonality().stealth);
    }

    public double getVengefulness() {
        return clamp01(getPersonality().vengefulness);
    }

    public double getCooperation() {
        return clamp01(getPersonality().cooperation);
    }

    public double getRandomness() {
        return clamp01(getPersonality().randomness);
    }

    /** Returns learned threat bias (-30..+50) for the given commander English name. */
    public double getCommanderThreatBias(final String commanderName) {
        if (commanderName == null || commanderThreatBias == null || commanderThreatBias.isEmpty()) {
            return 0.0;
        }
        final String trimmed = commanderName.trim();
        Double val = commanderThreatBias.get(trimmed.toLowerCase());
        if (val == null) {
            val = commanderThreatBias.get(trimmed);
        }
        if (val == null && trimmed.contains(" // ")) {
            val = commanderThreatBias.get(trimmed.split(" // ")[0].trim().toLowerCase());
        }
        if (val == null || val.isNaN() || val.isInfinite()) {
            return 0.0;
        }
        return Math.max(-30.0, Math.min(50.0, val));
    }

    /** Returns phase aggression multiplier (0.5..1.5 clamped around 1.0) for the current round. */
    public double getPhaseAggressionMultiplier(final int round) {
        if (deckParams == null) {
            return 1.0;
        }
        final Double raw = round <= 3
                ? deckParams.earlyAggression
                : (round <= 6 ? deckParams.midAggression : deckParams.lateAggression);
        if (raw == null || raw.isNaN() || raw.isInfinite()) {
            return 1.0;
        }
        return Math.max(0.0, Math.min(2.0, raw));
    }

    /** Returns optional card importance weight (-20..50) from deck knowledge. */
    public double getCardImportanceWeight(final String cardName) {
        if (cardName == null || deckParams == null || deckParams.cardImportanceWeights == null
                || deckParams.cardImportanceWeights.isEmpty()) {
            return 0.0;
        }
        final String trimmed = cardName.trim();
        Double val = deckParams.cardImportanceWeights.get(trimmed.toLowerCase());
        if (val == null) {
            val = deckParams.cardImportanceWeights.get(trimmed);
        }
        if (val == null || val.isNaN() || val.isInfinite()) {
            return 0.0;
        }
        return Math.max(-20.0, Math.min(50.0, val));
    }

    /** Returns optional mulligan min lands (0..6) or null if unset. */
    public Integer getMulliganMinLands() {
        if (deckParams == null || deckParams.mulliganMinLands == null) {
            return null;
        }
        final double v = deckParams.mulliganMinLands;
        if (Double.isNaN(v) || Double.isInfinite(v)) {
            return null;
        }
        return Math.max(0, Math.min(6, (int) Math.round(v)));
    }

    /** Returns optional mulligan max lands (1..7) or null if unset. */
    public Integer getMulliganMaxLands() {
        if (deckParams == null || deckParams.mulliganMaxLands == null) {
            return null;
        }
        final double v = deckParams.mulliganMaxLands;
        if (Double.isNaN(v) || Double.isInfinite(v)) {
            return null;
        }
        return Math.max(1, Math.min(7, (int) Math.round(v)));
    }

    /** Returns optional commander cast priority multiplier (0.0..2.0, default 1.0). */
    public double getCommanderCastPriority() {
        if (deckParams == null || deckParams.commanderCastPriority == null) {
            return 1.0;
        }
        final double v = deckParams.commanderCastPriority;
        if (Double.isNaN(v) || Double.isInfinite(v)) {
            return 1.0;
        }
        return Math.max(0.0, Math.min(2.0, v));
    }

    /** Returns optional board wipe threshold (0.0..5.0, baseline 2.0) or null if unset. */
    public Double getBoardWipeThreshold() {
        if (deckParams == null || deckParams.boardWipeThreshold == null) {
            return null;
        }
        final double v = deckParams.boardWipeThreshold;
        if (Double.isNaN(v) || Double.isInfinite(v)) {
            return null;
        }
        return Math.max(0.0, Math.min(5.0, v));
    }

    private static double clamp01(final double v) {
        return Math.max(0.0, Math.min(1.0, v));
    }
}
