package forge.ai.commander;

import forge.ai.ComputerUtil;
import forge.game.Game;
import forge.game.card.Card;
import forge.game.card.CardCollectionView;
import forge.game.keyword.Keyword;
import forge.game.phase.PhaseType;
import forge.game.player.Player;
import forge.game.player.PlayerCollection;
import forge.game.spellability.SpellAbility;
import forge.game.zone.ZoneType;
import forge.util.MyRandom;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Evaluates multiplayer opponent threats and modifies AI combat/development/removal decisions
 * according to each Bot's external JSON personality parameters.
 */
public final class CommanderThreatEvaluator {

    private CommanderThreatEvaluator() {
    }

    public static class ThreatBreakdown {
        public String playerName;
        public double rawBoardScore;
        public double weightedBoardScore;
        public double lifePressureScore;
        public double grudgeRaw;
        public double grudgeBonus;
        public double leaderBonus;
        public double commanderExpBonus;
        public double chaosNoise;
        public double totalScore;
        public String primaryReason;

        public Map<String, Object> toMetricsMap() {
            final Map<String, Object> m = new LinkedHashMap<>();
            m.put("rawBoard", round1(rawBoardScore));
            m.put("weightedBoard", round1(weightedBoardScore));
            m.put("lifePressure", round1(lifePressureScore));
            m.put("grudgeRaw", round1(grudgeRaw));
            m.put("grudgeBonus", round1(grudgeBonus));
            m.put("leaderBonus", round1(leaderBonus));
            m.put("commanderExpBonus", round1(commanderExpBonus));
            m.put("chaosNoise", round1(chaosNoise));
            m.put("total", round1(totalScore));
            m.put("primaryReason", primaryReason);
            return m;
        }
    }

    public static boolean isActiveFor(final Player ai) {
        return ai != null
                && BotPersonalityRegistry.hasCustomPersonality(ai)
                && ai.getGame() != null
                && ai.getOpponents().size() >= 2;
    }

    /**
     * Identifies the clearest table leader (Archenemy) among opponents, or null if board scores are close.
     */
    public static Player findTableLeader(final Player ai, final PlayerCollection opponents) {
        if (opponents == null || opponents.size() < 2) {
            return null;
        }
        Player leader = null;
        int best = Integer.MIN_VALUE;
        int second = Integer.MIN_VALUE;
        for (final Player opp : opponents) {
            final int score = ComputerUtil.evaluateBoardPosition(ai, opp) + opp.getLife() * 2;
            if (score > best) {
                second = best;
                best = score;
                leader = opp;
            } else if (score > second) {
                second = score;
            }
        }
        if (leader != null && (best - second >= 45 || (second > 0 && best >= second * 1.15))) {
            return leader;
        }
        return null;
    }

    /**
     * Evaluates all candidate opponents and selects the preferred defender based on personality,
     * threat score, grudges, cooperation against the leader, and randomness.
     */
    public static Player choosePreferredDefender(
            final Player ai,
            final boolean forCombatDmg,
            final PlayerCollection opponents,
            final boolean logDecision
    ) {
        if (opponents == null || opponents.isEmpty()) {
            return null;
        }
        if (opponents.size() == 1) {
            return opponents.getFirst();
        }

        final BotPersonality persona = BotPersonalityRegistry.getForPlayer(ai);
        final BotPersonality.WeightParams weights = persona.getWeights();
        final CommanderMatchContext ctx = CommanderMatchContext.get(ai.getGame());
        final Player tableLeader = findTableLeader(ai, opponents);

        Player chosen = null;
        ThreatBreakdown chosenBreakdown = null;
        Player rawBoardBest = null;
        double rawBoardMax = Double.NEGATIVE_INFINITY;
        final Map<String, Object> allBreakdowns = new LinkedHashMap<>();

        for (final Player opp : opponents) {
            final ThreatBreakdown tb = new ThreatBreakdown();
            tb.playerName = opp.getName();

            final int rawBoard = ComputerUtil.evaluateBoardPosition(ai, opp);
            tb.rawBoardScore = rawBoard;
            tb.weightedBoardScore = rawBoard * weights.threatBoardWeight;
            if (rawBoard > rawBoardMax) {
                rawBoardMax = rawBoard;
                rawBoardBest = opp;
            }

            // Life pressure & commander damage lethal pressure (21-damage rule)
            double lifeScore = 0.0;
            final int life = opp.getLife();
            final int lowLifeThreshold = Math.min(20, opp.getStartingLife());
            if (life > 0 && life < lowLifeThreshold) {
                final int deficit = lowLifeThreshold - life;
                lifeScore += (deficit * deficit) * weights.threatLifeWeight;
            }
            if (forCombatDmg) {
                // Factor in our commander damage dealt to this opponent (close to 21 = lethal opportunity)
                int maxCmdDmgDealt = 0;
                for (final Card cmd : ai.getCommanders()) {
                    final int cd = opp.getCommanderDamage(cmd);
                    if (cd > maxCmdDmgDealt) {
                        maxCmdDmgDealt = cd;
                    }
                }
                if (maxCmdDmgDealt >= 7) {
                    lifeScore += (maxCmdDmgDealt * 10.0) * weights.threatLifeWeight;
                }
                if (maxCmdDmgDealt >= 14) {
                    lifeScore += 120.0 * weights.threatLifeWeight;
                }
                if (opp.isMonarch() && ai.canBecomeMonarch()) {
                    lifeScore += 80.0;
                }
                if (opp.hasInitiative()) {
                    lifeScore += 80.0;
                }
                if (!opp.canLoseLife()) {
                    lifeScore -= 100.0;
                }
                if (opp.cantLoseForZeroOrLessLife()) {
                    lifeScore -= 50.0;
                }
            }
            tb.lifePressureScore = lifeScore;

            // Vengefulness (grudge retaliation) + extra alarm if opponent threatens lethal commander damage on us
            tb.grudgeRaw = ctx != null ? ctx.getGrudge(ai, opp) : 0.0;
            tb.grudgeBonus = tb.grudgeRaw * persona.getVengefulness();
            int maxCmdDmgTakenFromOpp = 0;
            for (final Card oppCmd : opp.getCommanders()) {
                final int cd = ai.getCommanderDamage(oppCmd);
                if (cd > maxCmdDmgTakenFromOpp) {
                    maxCmdDmgTakenFromOpp = cd;
                }
            }
            if (maxCmdDmgTakenFromOpp >= 10) {
                tb.grudgeBonus += (maxCmdDmgTakenFromOpp * 8.0) * Math.max(0.5, persona.getVengefulness());
            }

            // Cooperation (focus-fire the table leader / archenemy)
            if (tableLeader != null && tableLeader.equals(opp)) {
                tb.leaderBonus = weights.leaderFocusBonus * persona.getCooperation();
            } else {
                tb.leaderBonus = 0.0;
            }

            // Learned experience bias against opponent's commander(s) (Phase B)
            double cmdExpBias = 0.0;
            for (final Card oppCmd : opp.getCommanders()) {
                cmdExpBias += persona.getCommanderThreatBias(oppCmd.getName()) * 2.5;
            }
            tb.commanderExpBonus = cmdExpBias;

            // Controlled chaos / whimsy (deterministic with Forge's MyRandom seed)
            final double randRange = 240.0 * persona.getRandomness();
            tb.chaosNoise = randRange > 0.0 ? (MyRandom.getRandom().nextDouble() - 0.5) * 2.0 * randRange : 0.0;

            tb.totalScore = tb.weightedBoardScore + tb.lifePressureScore + tb.grudgeBonus + tb.leaderBonus + tb.commanderExpBonus + tb.chaosNoise;
            tb.primaryReason = classifyReason(tb, opp.equals(tableLeader));

            allBreakdowns.put(opp.getName(), tb.toMetricsMap());

            if (chosenBreakdown == null || tb.totalScore > chosenBreakdown.totalScore) {
                chosen = opp;
                chosenBreakdown = tb;
            }
        }

        if (chosen != null && chosenBreakdown != null) {
            // Refine reason if chaos flipped the choice away from the raw board leader without grudge/leader cause
            if (rawBoardBest != null && !chosen.equals(rawBoardBest)
                    && chosenBreakdown.chaosNoise > 40.0
                    && chosenBreakdown.chaosNoise >= chosenBreakdown.grudgeBonus
                    && chosenBreakdown.chaosNoise >= chosenBreakdown.leaderBonus) {
                chosenBreakdown.primaryReason = "CHAOTIC_WHIM";
            }

            if (logDecision && ctx != null && forCombatDmg
                    && ai.getGame().getPhaseHandler().isPlayerTurn(ai)
                    && ai.getGame().getPhaseHandler().is(PhaseType.COMBAT_DECLARE_ATTACKERS)) {
                final CommanderMatchContext.DecisionRecord rec = new CommanderMatchContext.DecisionRecord();
                rec.actor = ai.getName();
                rec.actorPersonality = persona.id;
                rec.actionType = "CHOOSE_ATTACK_TARGET";
                rec.targetPlayer = chosen.getName();
                rec.reason = chosenBreakdown.primaryReason;
                rec.summary = ai.getName() + " (" + persona.name + ") targeted " + chosen.getName()
                        + " [" + chosenBreakdown.primaryReason + ", score=" + round1(chosenBreakdown.totalScore) + "]";
                rec.metrics.put("tableLeader", tableLeader != null ? tableLeader.getName() : null);
                rec.metrics.put("chosenScore", round1(chosenBreakdown.totalScore));
                rec.metrics.put("opponentScores", allBreakdowns);
                ctx.recordDecisionOncePerTurn("ATTACK_TARGET:" + ai.getName(), rec);
            }
        }

        return chosen != null ? chosen : opponents.getFirst();
    }

    /**
     * Adjusts Forge's computed combat aggression level (0..5) according to Bot personality.
     */
    public static int adjustAttackAggression(
            final Player ai,
            final Player defendingOpponent,
            final int baseAggression,
            final boolean isPrediction
    ) {
        if (isPrediction || !isActiveFor(ai) || baseAggression >= 5) {
            return baseAggression;
        }
        final BotPersonality persona = BotPersonalityRegistry.getForPlayer(ai);
        final double agg = persona.getAggression();
        final int turnNum = ai.getGame().getPhaseHandler().getTurn();
        final int playerCount = Math.max(1, ai.getGame().getPlayers().size());
        final int approxRound = Math.max(1, (turnNum + playerCount - 1) / playerCount);
        final double phaseMult = persona.getPhaseAggressionMultiplier(approxRound);
        final double effectiveAgg = Math.max(0.0, Math.min(1.0, agg * phaseMult));
        int adjusted = baseAggression;
        String shiftReason = null;

        if (effectiveAgg >= 0.70 && baseAggression >= 1 && baseAggression <= 3 && ai.getLife() > 14) {
            adjusted = Math.min(4, baseAggression + 1);
            shiftReason = "AGGRESSIVE_PUSH";
        } else if (effectiveAgg <= 0.30 && baseAggression >= 2 && baseAggression <= 4) {
            adjusted = Math.max(1, baseAggression - 1);
            shiftReason = "CAUTIOUS_HOLD";
        }

        // High cooperation Bots avoid over-committing into a non-leader when a clear archenemy exists
        final Player leader = findTableLeader(ai, ai.getOpponents());
        if (leader != null && defendingOpponent != null && !leader.equals(defendingOpponent)
                && persona.getCooperation() >= 0.70 && adjusted >= 2) {
            adjusted = Math.max(1, adjusted - 1);
            shiftReason = "COOPERATE_CONSERVE_FOR_LEADER";
        }

        if (adjusted != baseAggression && shiftReason != null && ai.getGame().getPhaseHandler().isPlayerTurn(ai)) {
            final CommanderMatchContext ctx = CommanderMatchContext.get(ai.getGame());
            if (ctx != null) {
                final CommanderMatchContext.DecisionRecord rec = new CommanderMatchContext.DecisionRecord();
                rec.actor = ai.getName();
                rec.actorPersonality = persona.id;
                rec.actionType = "ADJUST_AGGRESSION";
                rec.targetPlayer = defendingOpponent != null ? defendingOpponent.getName() : null;
                rec.reason = shiftReason;
                rec.summary = ai.getName() + " (" + persona.name + ") shifted combat aggression "
                        + baseAggression + " -> " + adjusted + " (" + shiftReason + ")";
                rec.metrics.put("baseAggression", baseAggression);
                rec.metrics.put("adjustedAggression", adjusted);
                rec.metrics.put("aggressionParam", agg);
                rec.metrics.put("cooperationParam", persona.getCooperation());
                ctx.recordDecisionOncePerTurn("AGGRESSION:" + ai.getName() + ":" + rec.targetPlayer, rec);
            }
        }
        return adjusted;
    }

    /**
     * In multiplayer secondary attack passes, cooperative Bots can spare non-leader opponents
     * to preserve blockers and keep allies alive to fight the table leader.
     */
    public static boolean shouldSpareSecondaryTarget(
            final Player ai,
            final Player candidateTarget,
            final boolean isPrediction
    ) {
        if (isPrediction || !isActiveFor(ai) || candidateTarget == null) {
            return false;
        }
        final BotPersonality persona = BotPersonalityRegistry.getForPlayer(ai);
        final double coop = persona.getCooperation();
        if (coop < 0.55) {
            return false;
        }
        final Player leader = findTableLeader(ai, ai.getOpponents());
        if (leader == null || leader.equals(candidateTarget)) {
            return false;
        }
        // Do not spare a nemesis we strongly hold a grudge against
        final CommanderMatchContext ctx = CommanderMatchContext.get(ai.getGame());
        final double grudge = ctx != null ? ctx.getGrudge(ai, candidateTarget) * persona.getVengefulness() : 0.0;
        if (grudge >= 80.0) {
            return false;
        }
        // Spare with probability proportional to cooperation (e.g. coop=0.70 -> 70%)
        final boolean spare = MyRandom.getRandom().nextDouble() < coop;
        if (spare && ctx != null && ai.getGame().getPhaseHandler().isPlayerTurn(ai)) {
            final CommanderMatchContext.DecisionRecord rec = new CommanderMatchContext.DecisionRecord();
            rec.actor = ai.getName();
            rec.actorPersonality = persona.id;
            rec.actionType = "SPARE_ALLY_COOPERATION";
            rec.targetPlayer = candidateTarget.getName();
            rec.reason = "COOPERATE_AGAINST_LEADER";
            rec.summary = ai.getName() + " (" + persona.name + ") spared " + candidateTarget.getName()
                    + " to focus on table leader " + leader.getName();
            rec.metrics.put("tableLeader", leader.getName());
            rec.metrics.put("cooperationParam", coop);
            rec.metrics.put("grudgeTowardSpared", round1(grudge));
            ctx.recordDecisionOncePerTurn("SPARE:" + ai.getName() + ":" + candidateTarget.getName(), rec);
        }
        return spare;
    }

    /**
     * Stealth / low-profile hate management: if the Bot is already visibly ahead on board
     * in a 3+ player game, it may hold back an extra non-commander creature to avoid becoming archenemy.
     */
    public static boolean shouldHoldBackCreatureForStealth(final Player ai, final SpellAbility chosenSa) {
        if (chosenSa == null || !isActiveFor(ai)) {
            return false;
        }
        final Game game = ai.getGame();
        if (!game.getPhaseHandler().isPlayerTurn(ai) || !game.getStack().isEmpty()) {
            return false;
        }
        final Card host = chosenSa.getHostCard();
        if (host == null || !chosenSa.isSpell() || !host.isCreature() || host.isCommander()) {
            return false;
        }
        final BotPersonality personaCheck = BotPersonalityRegistry.getForPlayer(ai);
        // If deck knowledge marks this creature as a core/important piece (weight >= 20), do not suppress it unless necessary
        if (personaCheck.getCardImportanceWeight(host.getName()) >= 20.0) {
            return false;
        }
        if (host.hasKeyword(Keyword.FLASH) || ai.getLife() < 20) {
            return false;
        }

        final BotPersonality persona = BotPersonalityRegistry.getForPlayer(ai);
        final double stealth = persona.getStealth();
        if (stealth < 0.45) {
            return false;
        }
        final BotPersonality.WeightParams weights = persona.getWeights();
        final int ownCreatures = ai.getCreaturesInPlay().size();
        if (ownCreatures < weights.stealthMinCreatures) {
            return false;
        }

        final int ownBoard = ComputerUtil.evaluateBoardPosition(null, ai);
        double oppSum = 0.0;
        int oppCount = 0;
        for (final Player opp : ai.getOpponents()) {
            oppSum += ComputerUtil.evaluateBoardPosition(null, opp);
            oppCount++;
        }
        if (oppCount < 2) {
            return false;
        }
        final double oppAvg = oppSum / oppCount;
        if (ownBoard <= oppAvg * weights.stealthBoardLeadRatio) {
            return false;
        }

        final CommanderMatchContext ctx = CommanderMatchContext.get(game);
        final int rawTurn = game.getPhaseHandler().getTurn();
        boolean holdBack;
        if (ctx != null) {
            final Boolean cached = ctx.getCachedStealthDecision(ai.getName(), rawTurn);
            if (cached != null) {
                holdBack = cached;
            } else {
                holdBack = MyRandom.getRandom().nextDouble() < (stealth * 0.75);
                ctx.cacheStealthDecision(ai.getName(), rawTurn, holdBack);
            }
        } else {
            holdBack = MyRandom.getRandom().nextDouble() < (stealth * 0.75);
        }

        if (holdBack && ctx != null) {
            final CommanderMatchContext.DecisionRecord rec = new CommanderMatchContext.DecisionRecord();
            rec.actor = ai.getName();
            rec.actorPersonality = persona.id;
            rec.actionType = "HOLD_BACK_STEALTH";
            rec.cardName = host.getName();
            rec.reason = "STEALTH_LOW_PROFILE";
            rec.summary = ai.getName() + " (" + persona.name + ") held back " + host.getName()
                    + " to stay low-profile (ownBoard=" + ownBoard + ", avgOppBoard=" + round1(oppAvg) + ")";
            rec.metrics.put("ownBoardScore", ownBoard);
            rec.metrics.put("avgOpponentBoardScore", round1(oppAvg));
            rec.metrics.put("ownCreatures", ownCreatures);
            rec.metrics.put("stealthParam", stealth);
            ctx.recordDecisionOncePerTurn("STEALTH:" + ai.getName(), rec);
        }
        return holdBack;
    }

    /**
     * Adds personality-driven targeting bias (grudge retaliation + leader focus) to removal spell evaluation.
     */
    public static int getRemovalTargetPersonalityBonus(final Player ai, final Card targetCard) {
        if (targetCard == null || !isActiveFor(ai)) {
            return 0;
        }
        final Player controller = targetCard.getController();
        if (controller == null || !controller.isOpponentOf(ai)) {
            return 0;
        }
        final BotPersonality persona = BotPersonalityRegistry.getForPlayer(ai);
        final CommanderMatchContext ctx = CommanderMatchContext.get(ai.getGame());

        double bonus = 0.0;
        if (ctx != null) {
            bonus += (ctx.getGrudge(ai, controller) * persona.getVengefulness()) * 0.35;
        }
        final Player leader = findTableLeader(ai, ai.getOpponents());
        if (leader != null && leader.equals(controller)) {
            bonus += (persona.getWeights().leaderFocusBonus * persona.getCooperation()) * 0.35;
        }
        // Phase B: learned commander threat bias also nudges removal prioritization
        for (final Card oppCmd : controller.getCommanders()) {
            final double bias = persona.getCommanderThreatBias(oppCmd.getName());
            if (oppCmd.equals(targetCard)) {
                bonus += bias * 1.2;
            } else {
                bonus += bias * 0.4;
            }
        }
        return (int) Math.round(bonus);
    }

    /**
     * Phase B-2: Optional deck-knowledge mulligan override (returns true/false to override, or null to fall back).
     * Guards against endlessly mulliganing down below 4 cards.
     */
    public static Boolean shouldMulliganByDeckParams(
            final Player ai,
            final CardCollectionView handList,
            final int cardsToReturn
    ) {
        if (ai == null || handList == null || !BotPersonalityRegistry.hasCustomPersonality(ai)) {
            return null;
        }
        // Avoid over-mulliganing on deep mulligans (London mulligan: cardsToReturn >= 3 means keeping <= 4)
        if (cardsToReturn >= 3 || handList.isEmpty()) {
            return null;
        }
        final BotPersonality persona = BotPersonalityRegistry.getForPlayer(ai);
        final Integer minLands = persona.getMulliganMinLands();
        final Integer maxLands = persona.getMulliganMaxLands();
        if (minLands == null && maxLands == null) {
            return null;
        }
        int landCount = 0;
        for (final Card c : handList) {
            if (c.isLand()) {
                landCount++;
            }
        }
        final int effectiveMin = minLands != null ? Math.max(0, minLands - (cardsToReturn >= 2 ? 1 : 0)) : 0;
        final int effectiveMax = maxLands != null ? Math.min(7, maxLands) : 7;
        final boolean outOfRange = landCount < effectiveMin || landCount > effectiveMax;

        final CommanderMatchContext ctx = CommanderMatchContext.get(ai.getGame());
        if (ctx != null) {
            final CommanderMatchContext.DecisionRecord rec = new CommanderMatchContext.DecisionRecord();
            rec.actor = ai.getName();
            rec.actorPersonality = persona.id;
            rec.actionType = outOfRange ? "MULLIGAN_DECK_RULE" : "KEEP_DECK_RULE";
            rec.reason = outOfRange ? "MULLIGAN_LAND_RANGE" : "KEEP_LAND_RANGE";
            rec.summary = ai.getName() + " (" + persona.name + ") "
                    + (outOfRange ? "mulliganed" : "kept")
                    + " hand (" + landCount + " lands, range " + effectiveMin + "-" + effectiveMax + ")";
            rec.metrics.put("landCount", landCount);
            rec.metrics.put("minLands", effectiveMin);
            rec.metrics.put("maxLands", effectiveMax);
            rec.metrics.put("cardsToReturn", cardsToReturn);
            ctx.recordDecisionOncePerTurn("MULLIGAN:" + ai.getName() + ":" + cardsToReturn, rec);
        }
        return outOfRange;
    }

    /**
     * Phase B-2: Adjusts DestroyAllAi's board wipe evaluation threshold based on deckParams.boardWipeThreshold
     * (0.0..5.0, baseline 2.0 -> 1.0x). Lower fires wipes sooner; higher holds them longer.
     */
    public static int adjustBoardWipeThreshold(final Player ai, final int baseThreshold) {
        if (ai == null || !BotPersonalityRegistry.hasCustomPersonality(ai)) {
            return baseThreshold;
        }
        final BotPersonality persona = BotPersonalityRegistry.getForPlayer(ai);
        final Double raw = persona.getBoardWipeThreshold();
        if (raw == null) {
            return baseThreshold;
        }
        // Map 0.0 -> 0.5x, 2.0 -> 1.0x, 5.0 -> 1.75x
        final double mult = Math.max(0.5, Math.min(1.75, 0.5 + raw * 0.25));
        return Math.max(20, (int) Math.round(baseThreshold * mult));
    }

    /**
     * Phase B-2: Nudges commander cast / recast choice using deckParams.commanderCastPriority (0.0..2.0, default 1.0).
     * - >= 1.25: prefer casting a commander spell from command zone if available in saList.
     * - <= 0.70: when commander tax is high (castCount >= 2), prefer another non-commander play if available.
     */
    public static SpellAbility adjustCommanderCastChoice(
            final Player ai,
            final List<SpellAbility> saList,
            final SpellAbility chosenSa
    ) {
        if (ai == null || saList == null || saList.isEmpty() || !BotPersonalityRegistry.hasCustomPersonality(ai)) {
            return chosenSa;
        }
        final BotPersonality persona = BotPersonalityRegistry.getForPlayer(ai);
        final double priority = persona.getCommanderCastPriority();
        if (priority > 0.70 && priority < 1.25) {
            return chosenSa;
        }

        // High priority: prefer casting commander from command zone when available
        if (priority >= 1.25) {
            if (chosenSa != null && isCommanderCastFromCommandZone(chosenSa)) {
                return chosenSa;
            }
            for (final SpellAbility sa : saList) {
                if (isCommanderCastFromCommandZone(sa)) {
                    final CommanderMatchContext ctx = CommanderMatchContext.get(ai.getGame());
                    if (ctx != null) {
                        final CommanderMatchContext.DecisionRecord rec = new CommanderMatchContext.DecisionRecord();
                        rec.actor = ai.getName();
                        rec.actorPersonality = persona.id;
                        rec.actionType = "COMMANDER_PRIORITY_CAST";
                        rec.cardName = sa.getHostCard().getName();
                        rec.reason = "HIGHEST_THREAT";
                        rec.summary = ai.getName() + " prioritized casting commander " + sa.getHostCard().getName()
                                + " (priority=" + round1(priority) + ")";
                        ctx.recordDecisionOncePerTurn("CMD_PRIO:" + ai.getName(), rec);
                    }
                    return sa;
                }
            }
            return chosenSa;
        }

        // Low priority (<= 0.70): avoid over-paying heavy commander tax (2+ previous casts) if another play exists
        if (chosenSa != null && isCommanderCastFromCommandZone(chosenSa)) {
            final int castCount = ai.getCommanderCast(chosenSa.getHostCard());
            if (castCount >= 2) {
                for (final SpellAbility alt : saList) {
                    if (!isCommanderCastFromCommandZone(alt) && alt.isSpell()) {
                        return alt;
                    }
                }
            }
        }
        return chosenSa;
    }

    private static boolean isCommanderCastFromCommandZone(final SpellAbility sa) {
        if (sa == null || !sa.isSpell()) {
            return false;
        }
        final Card host = sa.getHostCard();
        return host != null && host.isCommander() && host.getZone() != null && host.getZone().is(ZoneType.Command);
    }

    private static String classifyReason(final ThreatBreakdown tb, final boolean isLeader) {
        if (tb.grudgeBonus >= 60.0 && tb.grudgeBonus >= tb.leaderBonus && tb.grudgeBonus >= tb.lifePressureScore) {
            return "GRUDGE_RETALIATION";
        }
        if (isLeader && tb.leaderBonus >= 80.0 && tb.leaderBonus >= tb.grudgeBonus) {
            return "COOPERATE_AGAINST_LEADER";
        }
        if (tb.lifePressureScore >= 100.0 && tb.lifePressureScore >= tb.grudgeBonus) {
            return "LOW_LIFE_FINISH";
        }
        return "HIGHEST_THREAT";
    }

    private static double round1(final double val) {
        return Math.round(val * 10.0) / 10.0;
    }
}
