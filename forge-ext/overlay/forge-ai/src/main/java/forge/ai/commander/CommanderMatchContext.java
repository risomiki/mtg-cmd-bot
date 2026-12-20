package forge.ai.commander;

import com.google.common.collect.Multimap;
import com.google.common.collect.Multiset;
import com.google.common.eventbus.Subscribe;
import forge.card.MagicColor;
import forge.game.Game;
import forge.game.GameEntityView;
import forge.game.GameOutcome;
import forge.game.card.Card;
import forge.game.card.CardCollectionView;
import forge.game.card.CardView;
import forge.game.card.CounterType;
import forge.game.event.GameEventAttackersDeclared;
import forge.game.event.GameEventBlockersDeclared;
import forge.game.event.GameEventCardChangeZone;
import forge.game.event.GameEventLandPlayed;
import forge.game.event.GameEventPlayerDamaged;
import forge.game.event.GameEventPlayerLivesChanged;
import forge.game.event.GameEventSpellAbilityCast;
import forge.game.event.GameEventSpellResolved;
import forge.game.event.GameEventTurnBegan;
import forge.game.event.GameEventTurnEnded;
import forge.game.phase.PhaseType;
import forge.game.player.Player;
import forge.game.player.PlayerOutcome;
import forge.game.player.PlayerView;
import forge.game.spellability.SpellAbility;
import forge.game.spellability.SpellAbilityStackInstance;
import forge.game.zone.ZoneType;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Tracks per-game Commander bot state (grudges, elimination turns, card performance,
 * mana/color screw detection, and structured AI decision rationales).
 */
public class CommanderMatchContext {
    private static final Map<Integer, CommanderMatchContext> ACTIVE_BY_GAME_ID = new ConcurrentHashMap<>();

    private final Game game;
    private final int gameIndex;
    private final int totalSeats;
    private final Map<String, String> deckNamesByPlayer = new LinkedHashMap<>();
    private final Map<String, Integer> seatByPlayer = new LinkedHashMap<>();

    /** grudgeMatrix.get(victim).get(aggressor) = accumulated grudge score. */
    private final Map<String, Map<String, Double>> grudgeMatrix = new HashMap<>();
    private final Map<String, PlayerTracker> playerTrackers = new LinkedHashMap<>();
    private final List<DecisionRecord> decisions = new ArrayList<>();

    /** Per-turn stealth hold-back decision cache (playerName -> turnNumber -> holdBack). */
    private final Map<String, Map<Integer, Boolean>> stealthDecisionCache = new HashMap<>();
    /** Prevent duplicate decision logs for the same (turn, actor, actionType). */
    private final Map<String, Integer> lastLoggedTurnByKey = new HashMap<>();
    /** Live life tracker to account for Forge's queued simultaneousDamage before life subtraction. */
    private final Map<String, Integer> liveLifeMap = new HashMap<>();

    private int currentRawTurn = 0;
    private int currentRound = 0;
    private String activePlayerName = null;
    private int lastDecayRound = 0;
    private boolean landPlayedThisTurn = false;
    private boolean spellCastThisTurn = false;
    private int decisionSeq = 0;

    public static class DecisionRecord {
        public int seq;
        public int round;
        public int rawTurn;
        public String activePlayer;
        public String phase;
        public String actor;
        public String actorPersonality;
        public String actionType;
        public String targetPlayer;
        public String cardName;
        public String reason;
        public String summary;
        public Map<String, Object> metrics = new LinkedHashMap<>();
    }

    public static class CardPlayEntry {
        public int round;
        public int rawTurn;
        public String cardName;
        public int cmc;
        public boolean isCommander;
        public String target;
    }

    public static class UnusedHandCard {
        public String cardName;
        public int cmc;
        public int turnsHeld;
        public boolean isLand;
    }

    public static class PlayerTracker {
        public int seat;
        public String name;
        public String deckName;
        public String commander;
        public BotPersonality personality;
        public boolean won;
        public Integer eliminatedTurn;
        public Integer eliminatedRawTurn;
        public String eliminationReason;
        public int finalLife;
        public int commanderCasts;
        public final Map<String, Integer> damageDealtTo = new LinkedHashMap<>();
        public final Map<String, Integer> damageTakenFrom = new LinkedHashMap<>();
        public final List<String> openingHand = new ArrayList<>();
        public boolean openingHandCaptured = false;
        public final Map<Integer, Integer> landsByPlayerTurn = new LinkedHashMap<>();
        public int playerTurnCount = 0;
        public int maxLandsPlayed = 0;
        public int missedLandDropsFirst5Turns = 0;
        public boolean manaScrew = false;
        public boolean colorScrew = false;
        public int colorScrewTurns = 0;
        public int unplayableTurns = 0;
        public final List<CardPlayEntry> cardsPlayed = new ArrayList<>();
        public final Map<Integer, Integer> cardTurnsInHand = new HashMap<>();
        public final List<UnusedHandCard> unusedCardsInHandAtEnd = new ArrayList<>();
        public final List<String> battlefieldNonLandsAtEnd = new ArrayList<>();
        public int battlefieldLandsAtEnd = 0;
        public final List<UnusedHandCard> lastKnownHand = new ArrayList<>();
        public final List<String> lastKnownBattlefieldNonLands = new ArrayList<>();
        public int lastKnownBattlefieldLands = 0;
        public boolean endSnapshotTaken = false;
    }

    public CommanderMatchContext(final Game game, final int gameIndex, final Map<String, String> deckNamesByPlayer) {
        this.game = game;
        this.gameIndex = gameIndex;
        if (deckNamesByPlayer != null) {
            this.deckNamesByPlayer.putAll(deckNamesByPlayer);
        }

        int seat = 1;
        for (final Player p : game.getRegisteredPlayers()) {
            final String pName = p.getName();
            this.seatByPlayer.put(pName, seat);
            final PlayerTracker tracker = new PlayerTracker();
            tracker.seat = seat;
            tracker.name = pName;
            tracker.deckName = this.deckNamesByPlayer.getOrDefault(pName, pName);
            tracker.personality = BotPersonalityRegistry.getForPlayer(p);
            tracker.commander = resolveCommanderName(p);
            this.playerTrackers.put(pName, tracker);
            this.grudgeMatrix.put(pName, new HashMap<>());
            seat++;
        }
        this.totalSeats = Math.max(1, this.playerTrackers.size());
    }

    public static CommanderMatchContext attach(final Game game, final int gameIndex, final Map<String, String> deckNamesByPlayer) {
        final CommanderMatchContext ctx = new CommanderMatchContext(game, gameIndex, deckNamesByPlayer);
        ACTIVE_BY_GAME_ID.put(game.getId(), ctx);
        game.subscribeToEvents(ctx);
        return ctx;
    }

    public static CommanderMatchContext get(final Game game) {
        if (game == null) {
            return null;
        }
        return ACTIVE_BY_GAME_ID.get(game.getId());
    }

    public static void detach(final Game game) {
        if (game != null) {
            ACTIVE_BY_GAME_ID.remove(game.getId());
        }
    }

    public Game getGame() {
        return game;
    }

    public int getGameIndex() {
        return gameIndex;
    }

    public int getCurrentRawTurn() {
        return currentRawTurn;
    }

    public int getCurrentRound() {
        return currentRound;
    }

    public String getActivePlayerName() {
        return activePlayerName;
    }

    public Map<String, PlayerTracker> getPlayerTrackers() {
        return Collections.unmodifiableMap(playerTrackers);
    }

    public List<DecisionRecord> getDecisions() {
        return Collections.unmodifiableList(decisions);
    }

    public double getGrudge(final Player victim, final Player aggressor) {
        if (victim == null || aggressor == null) {
            return 0.0;
        }
        return getGrudge(victim.getName(), aggressor.getName());
    }

    public double getGrudge(final String victimName, final String aggressorName) {
        final Map<String, Double> row = grudgeMatrix.get(victimName);
        if (row == null) {
            return 0.0;
        }
        return row.getOrDefault(aggressorName, 0.0);
    }

    public Map<String, Double> getGrudgesFor(final String victimName) {
        final Map<String, Double> row = grudgeMatrix.get(victimName);
        if (row == null) {
            return Collections.emptyMap();
        }
        final Map<String, Double> rounded = new LinkedHashMap<>();
        for (final Map.Entry<String, Double> e : row.entrySet()) {
            rounded.put(e.getKey(), Math.round(e.getValue() * 10.0) / 10.0);
        }
        return rounded;
    }

    public void addGrudge(final String victimName, final String aggressorName, final double amount) {
        if (victimName == null || aggressorName == null || victimName.equals(aggressorName) || amount <= 0.0) {
            return;
        }
        final Map<String, Double> row = grudgeMatrix.computeIfAbsent(victimName, k -> new HashMap<>());
        row.put(aggressorName, row.getOrDefault(aggressorName, 0.0) + amount);
    }

    public Boolean getCachedStealthDecision(final String playerName, final int rawTurn) {
        final Map<Integer, Boolean> perTurn = stealthDecisionCache.get(playerName);
        return perTurn != null ? perTurn.get(rawTurn) : null;
    }

    public void cacheStealthDecision(final String playerName, final int rawTurn, final boolean holdBack) {
        stealthDecisionCache.computeIfAbsent(playerName, k -> new HashMap<>()).put(rawTurn, holdBack);
    }

    public void recordDecisionOncePerTurn(final String dedupeKey, final DecisionRecord record) {
        final Integer prevTurn = lastLoggedTurnByKey.get(dedupeKey);
        if (prevTurn != null && prevTurn == currentRawTurn) {
            return;
        }
        lastLoggedTurnByKey.put(dedupeKey, currentRawTurn);
        recordDecision(record);
    }

    public synchronized void recordDecision(final DecisionRecord record) {
        if (record == null) {
            return;
        }
        record.seq = ++decisionSeq;
        record.round = currentRound;
        record.rawTurn = currentRawTurn;
        record.activePlayer = activePlayerName;
        final PhaseType pt = game.getPhaseHandler() != null ? game.getPhaseHandler().getPhase() : null;
        record.phase = pt != null ? pt.name() : "UNKNOWN";
        decisions.add(record);
    }

    @Subscribe
    public void onTurnBegan(final GameEventTurnBegan ev) {
        currentRawTurn = ev.turnNumber();
        currentRound = ((Math.max(1, currentRawTurn) - 1) / totalSeats) + 1;
        activePlayerName = ev.turnOwner() != null ? ev.turnOwner().getName() : null;
        landPlayedThisTurn = false;
        spellCastThisTurn = false;

        if (currentRound > lastDecayRound) {
            decayGrudges();
            lastDecayRound = currentRound;
        }

        checkEliminations();
        refreshAllLivingSnapshots();

        // Record TURN_START snapshot (life, lands list, commander damage, debug hand & library top)
        if (activePlayerName != null) {
            final Map<String, Integer> lifeSnap = new LinkedHashMap<>();
            final Map<String, Integer> landSnap = new LinkedHashMap<>();
            final Map<String, List<String>> landsListSnap = new LinkedHashMap<>();
            final Map<String, List<String>> bfNonLandsSnap = new LinkedHashMap<>();
            final Map<String, List<String>> graveyardSnap = new LinkedHashMap<>();
            final Map<String, Map<String, Integer>> cmdDmgSnap = new LinkedHashMap<>();
            final Map<String, List<String>> handSnap = new LinkedHashMap<>();
            final Map<String, Integer> libCountSnap = new LinkedHashMap<>();
            final Map<String, List<String>> libTopSnap = new LinkedHashMap<>();

            for (final Player pl : game.getRegisteredPlayers()) {
                final String pName = pl.getName();
                final int curLife = pl.getLife();
                lifeSnap.put(pName, curLife);
                liveLifeMap.put(pName, curLife);

                final List<String> landNames = new ArrayList<>();
                final List<String> nonLandNames = new ArrayList<>();
                for (final Card bc : pl.getCardsIn(ZoneType.Battlefield)) {
                    if (bc.isLand()) {
                        landNames.add(bc.getName());
                    } else if (bc.isCreature()) {
                        nonLandNames.add(bc.getName() + " (" + bc.getNetPower() + "/" + bc.getNetToughness() + ")");
                    } else {
                        nonLandNames.add(bc.getName());
                    }
                }
                landSnap.put(pName, landNames.size());
                landsListSnap.put(pName, landNames);
                bfNonLandsSnap.put(pName, nonLandNames);

                final List<String> gyNames = new ArrayList<>();
                for (final Card gc : pl.getCardsIn(ZoneType.Graveyard)) {
                    gyNames.add(gc.getName());
                }
                graveyardSnap.put(pName, gyNames);

                final Map<String, Integer> dmgByOppCmd = new LinkedHashMap<>();
                for (final Map.Entry<Card, Integer> entry : pl.getCommanderDamage()) {
                    if (entry.getValue() != null && entry.getValue() > 0 && entry.getKey() != null) {
                        final String cmdName = entry.getKey().getName();
                        dmgByOppCmd.put(cmdName, entry.getValue());
                    }
                }
                if (!dmgByOppCmd.isEmpty()) {
                    cmdDmgSnap.put(pName, dmgByOppCmd);
                }

                // Debug zone snapshots (hand & top 5 of library; hidden in LLM prompts / toggleable in UI)
                final List<String> handNames = new ArrayList<>();
                for (final Card hc : pl.getCardsIn(ZoneType.Hand)) {
                    handNames.add(hc.getName());
                }
                handSnap.put(pName, handNames);

                final CardCollectionView libCards = pl.getCardsIn(ZoneType.Library);
                libCountSnap.put(pName, libCards.size());
                final List<String> topNames = new ArrayList<>();
                for (int i = 0; i < Math.min(5, libCards.size()); i++) {
                    topNames.add(libCards.get(i).getName());
                }
                libTopSnap.put(pName, topNames);
            }
            final DecisionRecord turnRec = new DecisionRecord();
            turnRec.actor = activePlayerName;
            turnRec.actorPersonality = BotPersonalityRegistry.getForPlayerName(activePlayerName).id;
            turnRec.actionType = "TURN_START";
            turnRec.reason = "TURN_BEGAN";
            turnRec.summary = "Turn " + currentRawTurn + " (Round " + currentRound + "): " + activePlayerName + "'s turn";
            turnRec.metrics.put("lifeSnapshot", lifeSnap);
            turnRec.metrics.put("landsSnapshot", landSnap);
            turnRec.metrics.put("landsListSnapshot", landsListSnap);
            turnRec.metrics.put("battlefieldNonLandsSnapshot", bfNonLandsSnap);
            turnRec.metrics.put("graveyardSnapshot", graveyardSnap);
            turnRec.metrics.put("commanderDamageSnapshot", cmdDmgSnap);
            turnRec.metrics.put("handSnapshot", handSnap);
            turnRec.metrics.put("libraryCountSnapshot", libCountSnap);
            turnRec.metrics.put("libraryTopSnapshot", libTopSnap);
            turnRec.metrics.put("boardStateSnapshot", captureBoardSnapshot());
            recordDecision(turnRec);
        }

        final Player active = findPlayerByName(activePlayerName);
        if (active != null && !active.hasLost()) {
            final PlayerTracker tracker = playerTrackers.get(activePlayerName);
            if (tracker != null) {
                tracker.playerTurnCount++;
                if (tracker.commander == null || tracker.commander.isEmpty()) {
                    tracker.commander = resolveCommanderName(active);
                }
                if (!tracker.openingHandCaptured) {
                    for (final Card c : active.getCardsIn(ZoneType.Hand)) {
                        tracker.openingHand.add(c.getName());
                    }
                    tracker.openingHandCaptured = true;
                }
                for (final Card c : active.getCardsIn(ZoneType.Hand)) {
                    tracker.cardTurnsInHand.put(c.getId(), tracker.cardTurnsInHand.getOrDefault(c.getId(), 0) + 1);
                }
            }
        }
    }

    @Subscribe
    public void onTurnEnded(final GameEventTurnEnded ev) {
        final Player active = findPlayerByName(activePlayerName);
        if (active != null && !active.hasLost()) {
            final PlayerTracker tracker = playerTrackers.get(activePlayerName);
            if (tracker != null) {
                final int lands = active.getLandsInPlay().size();
                if (lands > tracker.maxLandsPlayed) {
                    tracker.maxLandsPlayed = lands;
                }
                if (tracker.playerTurnCount <= 8) {
                    tracker.landsByPlayerTurn.put(tracker.playerTurnCount, lands);
                }
                if (tracker.playerTurnCount <= 5 && !landPlayedThisTurn && lands < tracker.playerTurnCount) {
                    tracker.missedLandDropsFirst5Turns++;
                }
                if (tracker.playerTurnCount == 4 && lands <= 2) {
                    tracker.manaScrew = true;
                } else if (tracker.playerTurnCount == 5 && lands <= 3) {
                    tracker.manaScrew = true;
                }

                // Detect color screw & completely unplayable turns
                if (!spellCastThisTurn && lands >= 2) {
                    boolean hasCheapNonLand = false;
                    boolean hasColorBlockedSpell = false;
                    final byte producible = computeProducibleColors(active);
                    for (final Card c : active.getCardsIn(ZoneType.Hand)) {
                        if (c.isLand()) {
                            continue;
                        }
                        final int cmc = c.getManaCost() != null ? c.getManaCost().getCMC() : 0;
                        if (cmc > 0 && cmc <= lands) {
                            hasCheapNonLand = true;
                            final byte needed = c.getManaCost().getColorProfile();
                            if ((needed & ~producible) != 0) {
                                hasColorBlockedSpell = true;
                            }
                        }
                    }
                    if (hasColorBlockedSpell) {
                        tracker.colorScrew = true;
                        tracker.colorScrewTurns++;
                    }
                    if (hasCheapNonLand) {
                        tracker.unplayableTurns++;
                    }
                }
            }
        }
        checkEliminations();
        refreshAllLivingSnapshots();
    }

    @Subscribe
    public void onLandPlayed(final GameEventLandPlayed ev) {
        if (ev.player() == null) {
            return;
        }
        final String pName = ev.player().getName();
        if (pName.equals(activePlayerName)) {
            landPlayedThisTurn = true;
        }
        final PlayerTracker tracker = playerTrackers.get(pName);
        if (tracker != null && ev.land() != null) {
            final CardPlayEntry entry = new CardPlayEntry();
            entry.round = currentRound;
            entry.rawTurn = currentRawTurn;
            entry.cardName = ev.land().getName();
            entry.cmc = 0;
            entry.isCommander = false;
            tracker.cardsPlayed.add(entry);

            final DecisionRecord rec = new DecisionRecord();
            rec.actor = pName;
            rec.actorPersonality = BotPersonalityRegistry.getForPlayerName(pName).id;
            rec.actionType = "PLAY_LAND";
            rec.cardName = ev.land().getName();
            rec.reason = "LAND_DROP";
            rec.summary = pName + " played land " + ev.land().getName();
            rec.metrics.put("tapped", ev.land().isTapped());
            rec.metrics.put("boardStateSnapshot", captureBoardSnapshot());
            recordDecision(rec);
        }
    }

    @Subscribe
    public void onCardChangeZone(final GameEventCardChangeZone ev) {
        if (ev.card() == null || ev.to() == null || ev.to().zoneType() != ZoneType.Battlefield) {
            return;
        }
        if (!ev.card().isToken()) {
            return;
        }
        final PlayerView ctrl = ev.card().getController();
        final String controllerName = ctrl != null ? ctrl.getName() : activePlayerName;
        if (controllerName == null) {
            return;
        }
        final String tokenName = ev.card().getName();
        final DecisionRecord rec = new DecisionRecord();
        rec.actor = controllerName;
        rec.actorPersonality = BotPersonalityRegistry.getForPlayerName(controllerName).id;
        rec.actionType = "TOKEN_CREATED";
        rec.cardName = tokenName;
        rec.reason = "TOKEN_CREATED";
        rec.summary = controllerName + " created token " + tokenName;
        final boolean isCreature = ev.card().getCurrentState() != null && ev.card().getCurrentState().isCreature();
        rec.metrics.put("isCreature", isCreature);
        if (isCreature) {
            rec.metrics.put("pt", ev.card().getCurrentState().getPower() + "/" + ev.card().getCurrentState().getToughness());
        }
        rec.metrics.put("tapped", ev.card().isTapped());
        rec.metrics.put("boardStateSnapshot", captureBoardSnapshot());
        recordDecision(rec);
    }

    @Subscribe
    public void onPlayerLivesChanged(final GameEventPlayerLivesChanged ev) {
        if (ev.player() == null) {
            return;
        }
        liveLifeMap.put(ev.player().getName(), ev.newLives());
    }

    @Subscribe
    public void onPlayerDamaged(final GameEventPlayerDamaged ev) {
        if (ev.target() == null || ev.amount() <= 0) {
            return;
        }
        final String victimName = ev.target().getName();
        final CardView src = ev.source();
        final PlayerView srcController = src != null ? src.getController() : null;
        final String attackerName = srcController != null ? srcController.getName() : null;

        // Compute exact post-damage life because Forge queues damage into simultaneousDamage before subtracting life
        final Player victim = findPlayerByName(victimName);
        int lifeAfter;
        if (!ev.infect()) {
            final int baseLife = liveLifeMap.getOrDefault(victimName, victim != null ? victim.getLife() : 0);
            lifeAfter = baseLife - ev.amount();
            liveLifeMap.put(victimName, lifeAfter);
        } else {
            lifeAfter = victim != null ? victim.getLife() : liveLifeMap.getOrDefault(victimName, 0);
        }

        // Commander damage tracking (21-damage loss rule)
        final boolean isCmdDamage = ev.combat() && src != null && src.isCommander();
        int cmdDmgTotal = 0;
        if (isCmdDamage && victim != null) {
            for (final Map.Entry<Card, Integer> entry : victim.getCommanderDamage()) {
                if (entry.getKey() != null && entry.getKey().getName().equals(src.getName())) {
                    cmdDmgTotal = entry.getValue() != null ? entry.getValue() : 0;
                    break;
                }
            }
        }

        if (attackerName != null && !attackerName.equals(victimName)) {
            final BotPersonality victimPersona = BotPersonalityRegistry.getForPlayerName(victimName);
            final double weight = victimPersona.getWeights().grudgeDamageWeight;
            addGrudge(victimName, attackerName, ev.amount() * weight);

            final PlayerTracker attackerTracker = playerTrackers.get(attackerName);
            if (attackerTracker != null) {
                attackerTracker.damageDealtTo.put(
                        victimName,
                        attackerTracker.damageDealtTo.getOrDefault(victimName, 0) + ev.amount()
                );
            }
            final PlayerTracker victimTracker = playerTrackers.get(victimName);
            if (victimTracker != null) {
                victimTracker.damageTakenFrom.put(
                        attackerName,
                        victimTracker.damageTakenFrom.getOrDefault(attackerName, 0) + ev.amount()
                );
            }
        }
        // Snapshot victim's zones before state-based actions clear them on multiplayer loss
        if (victim != null && !victim.hasLost()) {
            final PlayerTracker vt = playerTrackers.get(victimName);
            if (vt != null) {
                updateLivingSnapshot(victim, vt);
            }
        }
        if (attackerName != null && !attackerName.equals(victimName)) {
            final DecisionRecord dmgRec = new DecisionRecord();
            dmgRec.actor = attackerName;
            dmgRec.actorPersonality = BotPersonalityRegistry.getForPlayerName(attackerName).id;
            dmgRec.actionType = "PLAYER_DAMAGED";
            dmgRec.targetPlayer = victimName;
            dmgRec.cardName = src != null ? src.getName() : null;
            dmgRec.reason = isCmdDamage ? "COMMANDER_DAMAGE" : (ev.combat() ? "COMBAT_DAMAGE" : "NONCOMBAT_DAMAGE");
            dmgRec.summary = attackerName + " dealt " + ev.amount()
                    + (ev.combat() ? " combat" : "") + " damage to " + victimName
                    + (src != null ? " with " + src.getName() : "");
            dmgRec.metrics.put("amount", ev.amount());
            dmgRec.metrics.put("combat", ev.combat());
            dmgRec.metrics.put("infect", ev.infect());
            dmgRec.metrics.put("victimLifeAfter", lifeAfter);
            if (isCmdDamage) {
                dmgRec.metrics.put("isCommanderDamage", true);
                dmgRec.metrics.put("commanderDamageTotal", cmdDmgTotal);
            }
            dmgRec.metrics.put("boardStateSnapshot", captureBoardSnapshot());
            recordDecision(dmgRec);
        }
        checkEliminations();
    }

    @Subscribe
    public void onSpellAbilityCast(final GameEventSpellAbilityCast ev) {
        if (ev.si() == null || ev.sa() == null || ev.si().getActivatingPlayer() == null) {
            return;
        }
        final String casterName = ev.si().getActivatingPlayer().getName();
        final CardView host = ev.sa().getHostCard();
        final String cardName = host != null ? host.getName() : ev.sa().toString();
        final boolean isSpell = ev.sa().isSpell();

        if (isSpell && casterName.equals(activePlayerName)) {
            spellCastThisTurn = true;
        }

        final PlayerTracker tracker = playerTrackers.get(casterName);
        if (isSpell && tracker != null) {
            final CardPlayEntry entry = new CardPlayEntry();
            entry.round = currentRound;
            entry.rawTurn = currentRawTurn;
            entry.cardName = cardName;
            entry.cmc = host != null && host.getCurrentState() != null && host.getCurrentState().getManaCost() != null
                    ? host.getCurrentState().getManaCost().getCMC() : 0;
            entry.isCommander = tracker.commander != null && tracker.commander.equals(cardName);
            entry.target = ev.targetDescription();
            tracker.cardsPlayed.add(entry);
            if (entry.isCommander) {
                tracker.commanderCasts++;
            }
        }

        // Inspect stack to capture X mana cost paid (for X-spells like Shivan Devastator)
        // and detect whether this cast/activation is a response to an item already on the stack
        final int stackDepth = game.getStack() != null ? game.getStack().size() : 0;
        Integer xValue = null;
        if (isSpell && stackDepth >= 1) {
            final SpellAbilityStackInstance topItem = game.getStack().peek();
            if (topItem != null && topItem.getSpellAbility() != null) {
                xValue = topItem.getSpellAbility().getXManaCostPaid();
            }
        }
        String respondingToCard = null;
        String respondingToPlayer = null;
        Boolean respondingToIsSpell = null;
        if (stackDepth >= 2) {
            int idx = 0;
            for (final SpellAbilityStackInstance stackItem : game.getStack()) {
                if (idx == 1) {
                    respondingToCard = stackItem.getSourceCard() != null
                            ? stackItem.getSourceCard().getName()
                            : stackItem.getStackDescription();
                    respondingToPlayer = stackItem.getActivatingPlayer() != null
                            ? stackItem.getActivatingPlayer().getName()
                            : null;
                    respondingToIsSpell = stackItem.isSpell();
                    break;
                }
                idx++;
            }
        }

        // Detect hostile targeting of opponent or opponent's permanent for grudge tracking & chronological logging
        final String targetDesc = ev.targetDescription();
        final boolean isTrigger = ev.si().isTrigger();
        String stackDesc = ev.si().getText() != null ? ev.si().getText().trim() : "";
        if (stackDesc.isEmpty() && game.getStack() != null && !game.getStack().isEmpty()) {
            final SpellAbilityStackInstance top = game.getStack().peek();
            if (top != null && top.getStackDescription() != null) {
                stackDesc = top.getStackDescription().trim();
            }
        }
        final String targetOwner = (targetDesc != null && !targetDesc.isEmpty())
                ? inferTargetOwner(casterName, targetDesc) : null;
        final boolean hostileTarget = targetOwner != null && !targetOwner.equals(casterName);

        if (isSpell && hostileTarget) {
            final BotPersonality victimPersona = BotPersonalityRegistry.getForPlayerName(targetOwner);
            addGrudge(targetOwner, casterName, victimPersona.getWeights().grudgeRemovalWeight);

            final DecisionRecord rec = new DecisionRecord();
            rec.actor = casterName;
            rec.actorPersonality = BotPersonalityRegistry.getForPlayerName(casterName).id;
            rec.actionType = "CAST_TARGETED_SPELL";
            rec.targetPlayer = targetOwner;
            rec.cardName = cardName;
            rec.reason = stackDepth >= 2 ? "STACK_RESPONSE" : "TARGETED_INTERACTION";
            rec.summary = casterName + " cast " + cardName + " targeting " + targetDesc;
            rec.metrics.put("targetDescription", targetDesc);
            rec.metrics.put("grudgeAddedToTarget", victimPersona.getWeights().grudgeRemovalWeight);
            rec.metrics.put("isCommander", tracker != null && tracker.commander != null && tracker.commander.equals(cardName));
            if (!stackDesc.isEmpty()) {
                rec.metrics.put("stackDescription", stackDesc);
            }
            if (xValue != null) {
                rec.metrics.put("xValue", xValue);
            }
            if (stackDepth >= 2) {
                rec.metrics.put("stackDepth", stackDepth);
                rec.metrics.put("respondingToCard", respondingToCard);
                rec.metrics.put("respondingToPlayer", respondingToPlayer);
                rec.metrics.put("respondingToIsSpell", respondingToIsSpell);
            }
            rec.metrics.put("boardStateSnapshot", captureBoardSnapshot());
            recordDecision(rec);
        } else if (isSpell) {
            final DecisionRecord rec = new DecisionRecord();
            rec.actor = casterName;
            rec.actorPersonality = BotPersonalityRegistry.getForPlayerName(casterName).id;
            rec.actionType = "CAST_SPELL";
            rec.targetPlayer = targetOwner;
            rec.cardName = cardName;
            rec.reason = stackDepth >= 2 ? "STACK_RESPONSE" : "SPELL_CAST";
            rec.summary = casterName + " cast " + cardName + (targetDesc != null ? " targeting " + targetDesc : "");
            rec.metrics.put("isCommander", tracker != null && tracker.commander != null && tracker.commander.equals(cardName));
            if (!stackDesc.isEmpty()) {
                rec.metrics.put("stackDescription", stackDesc);
            }
            if (xValue != null) {
                rec.metrics.put("xValue", xValue);
            }
            if (targetDesc != null) {
                rec.metrics.put("targetDescription", targetDesc);
            }
            if (stackDepth >= 2) {
                rec.metrics.put("stackDepth", stackDepth);
                rec.metrics.put("respondingToCard", respondingToCard);
                rec.metrics.put("respondingToPlayer", respondingToPlayer);
                rec.metrics.put("respondingToIsSpell", respondingToIsSpell);
            }
            rec.metrics.put("boardStateSnapshot", captureBoardSnapshot());
            recordDecision(rec);
        } else if (!isTrigger) {
            // Non-mana activated ability (mana abilities don't use the stack)
            final DecisionRecord rec = new DecisionRecord();
            rec.actor = casterName;
            rec.actorPersonality = BotPersonalityRegistry.getForPlayerName(casterName).id;
            rec.actionType = "ACTIVATE_ABILITY";
            rec.targetPlayer = targetOwner;
            rec.cardName = cardName;
            rec.reason = stackDepth >= 2 ? "STACK_RESPONSE" : "ABILITY_ACTIVATED";
            rec.summary = casterName + " activated " + cardName + (targetDesc != null ? " targeting " + targetDesc : "");
            if (!stackDesc.isEmpty()) {
                rec.metrics.put("stackDescription", stackDesc);
            }
            if (targetDesc != null) {
                rec.metrics.put("targetDescription", targetDesc);
            }
            if (stackDepth >= 2) {
                rec.metrics.put("stackDepth", stackDepth);
                rec.metrics.put("respondingToCard", respondingToCard);
                rec.metrics.put("respondingToPlayer", respondingToPlayer);
                rec.metrics.put("respondingToIsSpell", respondingToIsSpell);
            }
            rec.metrics.put("boardStateSnapshot", captureBoardSnapshot());
            recordDecision(rec);
        } else {
            // Triggered ability placed on the stack (makes stack responses crystal clear)
            final DecisionRecord rec = new DecisionRecord();
            rec.actor = casterName;
            rec.actorPersonality = BotPersonalityRegistry.getForPlayerName(casterName).id;
            rec.actionType = "TRIGGER_ABILITY";
            rec.targetPlayer = targetOwner;
            rec.cardName = cardName;
            rec.reason = stackDepth >= 2 ? "STACK_RESPONSE" : "TRIGGERED";
            rec.summary = casterName + "'s " + cardName + " triggered" + (targetDesc != null ? " targeting " + targetDesc : "");
            if (!stackDesc.isEmpty()) {
                rec.metrics.put("stackDescription", stackDesc);
            }
            if (targetDesc != null) {
                rec.metrics.put("targetDescription", targetDesc);
            }
            if (stackDepth >= 2) {
                rec.metrics.put("stackDepth", stackDepth);
                rec.metrics.put("respondingToCard", respondingToCard);
                rec.metrics.put("respondingToPlayer", respondingToPlayer);
                rec.metrics.put("respondingToIsSpell", respondingToIsSpell);
            }
            rec.metrics.put("boardStateSnapshot", captureBoardSnapshot());
            recordDecision(rec);
        }
    }

    @Subscribe
    public void onSpellResolved(final GameEventSpellResolved ev) {
        if (ev.spell() == null) {
            return;
        }
        final CardView host = ev.spell().getHostCard();
        final String cardName = host != null ? host.getName() : "Spell";
        final String stackDesc = ev.stackDescription() != null ? ev.stackDescription().trim() : "";
        final String controllerName = host != null && host.getController() != null
                ? host.getController().getName() : activePlayerName;
        if (controllerName == null) {
            return;
        }
        final DecisionRecord rec = new DecisionRecord();
        rec.actor = controllerName;
        rec.actorPersonality = BotPersonalityRegistry.getForPlayerName(controllerName).id;
        rec.actionType = "SPELL_RESOLVED";
        rec.cardName = cardName;
        rec.reason = ev.hasFizzled() ? "FIZZLED" : "RESOLVED";
        rec.summary = ev.hasFizzled()
                ? cardName + " fizzled"
                : (stackDesc.isEmpty() ? cardName + " resolved" : stackDesc);
        rec.metrics.put("hasFizzled", ev.hasFizzled());
        rec.metrics.put("stackDescription", stackDesc);
        rec.metrics.put("isSpell", ev.spell().isSpell());
        rec.metrics.put("boardStateSnapshot", captureBoardSnapshot());
        recordDecision(rec);
    }

    @Subscribe
    public void onBlockersDeclared(final GameEventBlockersDeclared ev) {
        if (ev.defendingPlayer() == null || ev.blockers() == null || ev.blockers().isEmpty()) {
            return;
        }
        final String defenderName = ev.defendingPlayer().getName();
        final List<String> blockPairs = new ArrayList<>();
        final List<String> unblocked = new ArrayList<>();
        for (final Multimap<CardView, CardView> mm : ev.blockers().values()) {
            for (final Map.Entry<CardView, CardView> entry : mm.entries()) {
                final CardView atk = entry.getKey();
                final CardView blk = entry.getValue();
                if (atk == null) {
                    continue;
                }
                // Forge puts (attacker, attacker) as a sentinel when an attacker is NOT blocked
                if (blk == null || atk.getId() == blk.getId()) {
                    unblocked.add(atk.getName());
                } else {
                    blockPairs.add(blk.getName() + " -> " + atk.getName());
                }
            }
        }
        if (blockPairs.isEmpty()) {
            // Do not emit a misleading "declared blockers" entry when nobody actually blocked
            return;
        }
        final DecisionRecord rec = new DecisionRecord();
        rec.actor = defenderName;
        rec.actorPersonality = BotPersonalityRegistry.getForPlayerName(defenderName).id;
        rec.actionType = "DECLARE_BLOCKERS";
        rec.targetPlayer = activePlayerName;
        rec.cardName = String.join(", ", blockPairs);
        rec.reason = "COMBAT_BLOCK";
        rec.summary = defenderName + " declared blockers: " + String.join(", ", blockPairs);
        rec.metrics.put("blocks", blockPairs);
        if (!unblocked.isEmpty()) {
            rec.metrics.put("unblocked", unblocked);
        }
        recordDecision(rec);
    }

    @Subscribe
    public void onAttackersDeclared(final GameEventAttackersDeclared ev) {
        if (ev.player() == null || ev.attackersMap() == null || ev.attackersMap().isEmpty()) {
            return;
        }
        final String attackerName = ev.player().getName();
        final Map<String, List<String>> attacksByDefender = new LinkedHashMap<>();
        for (final Map.Entry<GameEntityView, CardView> entry : ev.attackersMap().entries()) {
            final String defName = entry.getKey() != null ? entry.getKey().getName() : "Unknown";
            final String cardName = entry.getValue() != null ? entry.getValue().getName() : "Creature";
            attacksByDefender.computeIfAbsent(defName, k -> new ArrayList<>()).add(cardName);
        }

        for (final Map.Entry<String, List<String>> e : attacksByDefender.entrySet()) {
            final DecisionRecord rec = new DecisionRecord();
            rec.actor = attackerName;
            rec.actorPersonality = BotPersonalityRegistry.getForPlayerName(attackerName).id;
            rec.actionType = "DECLARE_ATTACKERS";
            rec.targetPlayer = e.getKey();
            rec.cardName = String.join(", ", e.getValue());
            rec.reason = "COMBAT_COMMIT";
            rec.summary = attackerName + " attacked " + e.getKey() + " with " + e.getValue().size() + " creature(s)";
            rec.metrics.put("attackerCount", e.getValue().size());
            rec.metrics.put("attackers", e.getValue());
            rec.metrics.put("boardStateSnapshot", captureBoardSnapshot());
            recordDecision(rec);
        }
    }

    private Map<String, Object> captureBoardSnapshot() {
        final Map<String, List<String>> landsByPlayer = new LinkedHashMap<>();
        final Map<String, List<String>> nonLandsByPlayer = new LinkedHashMap<>();
        final Map<String, Integer> handByPlayer = new LinkedHashMap<>();
        final Map<String, Integer> libByPlayer = new LinkedHashMap<>();
        final Map<String, List<String>> gyByPlayer = new LinkedHashMap<>();
        for (final Player pl : game.getRegisteredPlayers()) {
            final String pName = pl.getName();
            final List<String> lands = new ArrayList<>();
            final List<String> nonLands = new ArrayList<>();
            for (final Card bc : pl.getCardsIn(ZoneType.Battlefield)) {
                final StringBuilder sb = new StringBuilder(bc.getName());
                if (bc.isLand()) {
                    appendCountersTag(sb, bc);
                    if (bc.isToken()) {
                        sb.append("[TOK]");
                    }
                    if (bc.isTapped()) {
                        sb.append("[T]");
                    }
                    lands.add(sb.toString());
                } else {
                    if (bc.isCreature()) {
                        sb.append(" (").append(bc.getNetPower()).append("/").append(bc.getNetToughness()).append(")");
                    }
                    appendCountersTag(sb, bc);
                    if (bc.isToken()) {
                        sb.append("[TOK]");
                    }
                    if (bc.isTapped()) {
                        sb.append("[T]");
                    }
                    nonLands.add(sb.toString());
                }
            }
            landsByPlayer.put(pName, lands);
            nonLandsByPlayer.put(pName, nonLands);
            handByPlayer.put(pName, pl.getCardsIn(ZoneType.Hand).size());
            libByPlayer.put(pName, pl.getCardsIn(ZoneType.Library).size());
            final List<String> gyNames = new ArrayList<>();
            for (final Card gc : pl.getCardsIn(ZoneType.Graveyard)) {
                gyNames.add(gc.getName());
            }
            gyByPlayer.put(pName, gyNames);
        }
        final Map<String, Object> snap = new LinkedHashMap<>();
        snap.put("lands", landsByPlayer);
        snap.put("nonLands", nonLandsByPlayer);
        snap.put("hand", handByPlayer);
        snap.put("lib", libByPlayer);
        snap.put("gy", gyByPlayer);
        return snap;
    }

    private void appendCountersTag(final StringBuilder sb, final Card bc) {
        final Multiset<CounterType> ctrs = bc.getCounters();
        if (ctrs == null || ctrs.isEmpty()) {
            return;
        }
        final List<String> parts = new ArrayList<>();
        for (final Multiset.Entry<CounterType> entry : ctrs.entrySet()) {
            if (entry.getCount() > 0 && entry.getElement() != null) {
                parts.add(entry.getElement().getName() + "=" + entry.getCount());
            }
        }
        if (!parts.isEmpty()) {
            sb.append("[C:").append(String.join(",", parts)).append("]");
        }
    }

    public void finalizeGame(final long durationMs) {
        checkEliminations();
        for (final Player p : game.getRegisteredPlayers()) {
            final PlayerTracker tracker = playerTrackers.get(p.getName());
            if (tracker == null) {
                continue;
            }
            if (tracker.commander == null || tracker.commander.isEmpty()) {
                tracker.commander = resolveCommanderName(p);
            }
            final PlayerOutcome po = p.getOutcome();
            if (po != null) {
                tracker.won = po.hasWon();
                if (!tracker.won && tracker.eliminationReason == null && po.lossState != null) {
                    tracker.eliminationReason = po.lossState.name();
                }
            }
            if (!tracker.endSnapshotTaken) {
                captureEndSnapshot(p, tracker);
            }
            final int lands = p.getLandsInPlay().size();
            if (lands > tracker.maxLandsPlayed) {
                tracker.maxLandsPlayed = lands;
            }
        }
    }

    public void checkEliminations() {
        for (final Player p : game.getRegisteredPlayers()) {
            final PlayerTracker tracker = playerTrackers.get(p.getName());
            if (tracker == null || tracker.endSnapshotTaken) {
                continue;
            }
            if (p.hasLost()) {
                tracker.eliminatedTurn = currentRound;
                tracker.eliminatedRawTurn = currentRawTurn;
                final PlayerOutcome po = p.getOutcome();
                tracker.eliminationReason = (po != null && po.lossState != null) ? po.lossState.name() : "LOST";
                captureEndSnapshot(p, tracker);

                final DecisionRecord rec = new DecisionRecord();
                rec.actor = p.getName();
                rec.actorPersonality = tracker.personality != null ? tracker.personality.id : "default";
                rec.actionType = "PLAYER_ELIMINATED";
                rec.targetPlayer = p.getName();
                rec.reason = tracker.eliminationReason;
                rec.summary = p.getName() + " was eliminated on round " + currentRound + " (" + tracker.eliminationReason + ")";
                rec.metrics.put("finalLife", p.getLife());
                recordDecision(rec);
            }
        }
    }

    private void refreshAllLivingSnapshots() {
        for (final Player p : game.getRegisteredPlayers()) {
            if (!p.hasLost()) {
                final PlayerTracker tracker = playerTrackers.get(p.getName());
                if (tracker != null && !tracker.endSnapshotTaken) {
                    updateLivingSnapshot(p, tracker);
                }
            }
        }
    }

    private void updateLivingSnapshot(final Player p, final PlayerTracker tracker) {
        tracker.lastKnownHand.clear();
        for (final Card c : p.getCardsIn(ZoneType.Hand)) {
            final UnusedHandCard uhc = new UnusedHandCard();
            uhc.cardName = c.getName();
            uhc.cmc = c.getManaCost() != null ? c.getManaCost().getCMC() : 0;
            uhc.turnsHeld = tracker.cardTurnsInHand.getOrDefault(c.getId(), 1);
            uhc.isLand = c.isLand();
            tracker.lastKnownHand.add(uhc);
        }
        tracker.lastKnownBattlefieldNonLands.clear();
        int lands = 0;
        for (final Card c : p.getCardsIn(ZoneType.Battlefield)) {
            if (c.isLand()) {
                lands++;
            } else {
                tracker.lastKnownBattlefieldNonLands.add(c.getName());
            }
        }
        tracker.lastKnownBattlefieldLands = lands;
    }

    private void captureEndSnapshot(final Player p, final PlayerTracker tracker) {
        tracker.finalLife = p.getLife();
        tracker.unusedCardsInHandAtEnd.clear();
        final boolean zonesClearedByLoss = p.getCardsIn(ZoneType.Hand).isEmpty()
                && p.getCardsIn(ZoneType.Battlefield).isEmpty()
                && (!tracker.lastKnownHand.isEmpty() || !tracker.lastKnownBattlefieldNonLands.isEmpty() || tracker.lastKnownBattlefieldLands > 0);
        if (zonesClearedByLoss) {
            tracker.unusedCardsInHandAtEnd.addAll(tracker.lastKnownHand);
            tracker.battlefieldNonLandsAtEnd.clear();
            tracker.battlefieldNonLandsAtEnd.addAll(tracker.lastKnownBattlefieldNonLands);
            tracker.battlefieldLandsAtEnd = tracker.lastKnownBattlefieldLands;
        } else {
            for (final Card c : p.getCardsIn(ZoneType.Hand)) {
                final UnusedHandCard uhc = new UnusedHandCard();
                uhc.cardName = c.getName();
                uhc.cmc = c.getManaCost() != null ? c.getManaCost().getCMC() : 0;
                uhc.turnsHeld = tracker.cardTurnsInHand.getOrDefault(c.getId(), 1);
                uhc.isLand = c.isLand();
                tracker.unusedCardsInHandAtEnd.add(uhc);
            }
            tracker.battlefieldNonLandsAtEnd.clear();
            int lands = 0;
            for (final Card c : p.getCardsIn(ZoneType.Battlefield)) {
                if (c.isLand()) {
                    lands++;
                } else {
                    tracker.battlefieldNonLandsAtEnd.add(c.getName());
                }
            }
            tracker.battlefieldLandsAtEnd = lands;
        }
        tracker.endSnapshotTaken = true;
    }

    private void decayGrudges() {
        for (final Map.Entry<String, Map<String, Double>> entry : grudgeMatrix.entrySet()) {
            final BotPersonality persona = BotPersonalityRegistry.getForPlayerName(entry.getKey());
            final double decay = persona.getWeights().grudgeDecayPerTurn;
            final Map<String, Double> row = entry.getValue();
            for (final Map.Entry<String, Double> agg : row.entrySet()) {
                final double next = agg.getValue() * decay;
                agg.setValue(next < 0.5 ? 0.0 : next);
            }
        }
    }

    private Player findPlayerByName(final String name) {
        if (name == null) {
            return null;
        }
        for (final Player p : game.getRegisteredPlayers()) {
            if (name.equals(p.getName())) {
                return p;
            }
        }
        return null;
    }

    private String resolveCommanderName(final Player p) {
        final List<Card> cmds = p.getCommanders();
        if (cmds == null || cmds.isEmpty()) {
            return "";
        }
        final List<String> names = new ArrayList<>();
        for (final Card c : cmds) {
            names.add(c.getName());
        }
        return String.join(" / ", names);
    }

    private String inferTargetOwner(final String casterName, final String targetDesc) {
        // 1. Direct player name match
        for (final Player p : game.getRegisteredPlayers()) {
            if (!p.getName().equals(casterName) && targetDesc.contains(p.getName())) {
                return p.getName();
            }
        }
        // 2. Match a permanent currently on an opponent's battlefield
        for (final Player p : game.getRegisteredPlayers()) {
            if (p.getName().equals(casterName)) {
                continue;
            }
            for (final Card c : p.getCardsIn(ZoneType.Battlefield)) {
                if (targetDesc.contains(c.getName())) {
                    return p.getName();
                }
            }
        }
        return null;
    }

    private static byte computeProducibleColors(final Player p) {
        byte mask = 0;
        for (final Card c : p.getCardsIn(ZoneType.Battlefield)) {
            for (final SpellAbility sa : c.getManaAbilities()) {
                if (sa.getManaPart() == null) {
                    continue;
                }
                for (final byte color : MagicColor.WUBRG) {
                    if ((mask & color) == 0 && sa.getManaPart().canProduce(MagicColor.toShortString(color), sa)) {
                        mask |= color;
                    }
                }
            }
        }
        return mask;
    }

    public String getEndReason() {
        final GameOutcome outcome = game.getOutcome();
        if (outcome == null) {
            return "UNKNOWN";
        }
        if (outcome.isDraw()) {
            return "DRAW";
        }
        return outcome.getWinCondition() != null ? outcome.getWinCondition().name() : "WIN";
    }
}
