package forge.ai.commander;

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

    private static double clamp01(final double v) {
        return Math.max(0.0, Math.min(1.0, v));
    }
}
