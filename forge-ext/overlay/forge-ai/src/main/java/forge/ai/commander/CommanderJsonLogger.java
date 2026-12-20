package forge.ai.commander;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import forge.game.Game;
import forge.game.GameOutcome;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStreamWriter;
import java.io.Writer;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Collects per-game Commander simulation results and exports structured JSON logs
 * for Bot training, deck analysis, and spectator commentary.
 */
public class CommanderJsonLogger {
    private static final Gson GSON = new GsonBuilder()
            .setPrettyPrinting()
            .serializeNulls()
            .disableHtmlEscaping()
            .create();

    public static class BatchReport {
        public String schemaVersion = "1.0";
        public String generatedAt;
        public String format;
        public Long seed;
        public int totalGames;
        public List<GameReport> games = new ArrayList<>();
    }

    public static class GameReport {
        public int gameIndex;
        public long durationMs;
        public boolean isDraw;
        public String endReason;
        public int totalRounds;
        public int rawTurnCount;
        public WinnerSummary winner;
        public List<PlayerReport> players = new ArrayList<>();
        public List<CommanderMatchContext.DecisionRecord> decisions = new ArrayList<>();
    }

    public static class WinnerSummary {
        public int seat;
        public String name;
        public String deckName;
        public String commander;
        public String personalityId;
        public String personalityName;
    }

    public static class PlayerReport {
        public int seat;
        public String name;
        public String deckName;
        public String commander;
        public PersonalitySummary personality;
        public boolean won;
        public Integer eliminatedTurn;
        public Integer eliminatedRawTurn;
        public String eliminationReason;
        public int finalLife;
        public int commanderCasts;
        public Map<String, Integer> damageDealtTo = new LinkedHashMap<>();
        public Map<String, Integer> damageTakenFrom = new LinkedHashMap<>();
        public Map<String, Double> finalGrudges = new LinkedHashMap<>();
        public CardStatsReport cardStats = new CardStatsReport();
    }

    public static class PersonalitySummary {
        public String id;
        public String name;
        public String baseForgeProfile;
        public BotPersonality.PersonalityParams params;
    }

    public static class CardStatsReport {
        public List<String> openingHand = new ArrayList<>();
        public Map<Integer, Integer> landsByPlayerTurn = new LinkedHashMap<>();
        public int maxLandsPlayed;
        public int missedLandDropsFirst5Turns;
        public boolean manaScrew;
        public boolean colorScrew;
        public int colorScrewTurns;
        public int unplayableTurns;
        public int cardsPlayedCount;
        public List<CommanderMatchContext.CardPlayEntry> cardsPlayed = new ArrayList<>();
        public List<CommanderMatchContext.UnusedHandCard> unusedCardsInHandAtEnd = new ArrayList<>();
        public int battlefieldLandsAtEnd;
        public List<String> battlefieldNonLandsAtEnd = new ArrayList<>();
    }

    private final BatchReport batch = new BatchReport();

    public CommanderJsonLogger(final String format, final Long seed) {
        this.batch.generatedAt = Instant.now().toString();
        this.batch.format = format;
        this.batch.seed = seed;
    }

    public void addGame(final CommanderMatchContext ctx, final long durationMs) {
        if (ctx == null) {
            return;
        }
        ctx.finalizeGame(durationMs);

        final Game game = ctx.getGame();
        final GameOutcome outcome = game.getOutcome();

        final GameReport report = new GameReport();
        report.gameIndex = ctx.getGameIndex() + 1;
        report.durationMs = durationMs;
        int winnersCount = 0;
        for (final CommanderMatchContext.PlayerTracker pt : ctx.getPlayerTrackers().values()) {
            if (pt.won) {
                winnersCount++;
            }
        }
        report.endReason = ctx.getEndReason();
        report.isDraw = outcome == null
                || outcome.isDraw()
                || "Draw".equalsIgnoreCase(report.endReason)
                || winnersCount != 1;
        report.totalRounds = ctx.getCurrentRound();
        report.rawTurnCount = ctx.getCurrentRawTurn();

        for (final CommanderMatchContext.PlayerTracker pt : ctx.getPlayerTrackers().values()) {
            final PlayerReport pr = new PlayerReport();
            pr.seat = pt.seat;
            pr.name = pt.name;
            pr.deckName = pt.deckName;
            pr.commander = pt.commander;
            pr.won = pt.won;
            pr.eliminatedTurn = pt.eliminatedTurn;
            pr.eliminatedRawTurn = pt.eliminatedRawTurn;
            pr.eliminationReason = pt.eliminationReason;
            pr.finalLife = pt.finalLife;
            pr.commanderCasts = pt.commanderCasts;
            pr.damageDealtTo.putAll(pt.damageDealtTo);
            pr.damageTakenFrom.putAll(pt.damageTakenFrom);
            pr.finalGrudges.putAll(ctx.getGrudgesFor(pt.name));

            final BotPersonality bp = pt.personality != null ? pt.personality : BotPersonality.defaultPersonality();
            final PersonalitySummary ps = new PersonalitySummary();
            ps.id = bp.id;
            ps.name = bp.name;
            ps.baseForgeProfile = bp.baseForgeProfile;
            ps.params = bp.getPersonality();
            pr.personality = ps;

            pr.cardStats.openingHand.addAll(pt.openingHand);
            pr.cardStats.landsByPlayerTurn.putAll(pt.landsByPlayerTurn);
            pr.cardStats.maxLandsPlayed = pt.maxLandsPlayed;
            pr.cardStats.missedLandDropsFirst5Turns = pt.missedLandDropsFirst5Turns;
            pr.cardStats.manaScrew = pt.manaScrew;
            pr.cardStats.colorScrew = pt.colorScrew;
            pr.cardStats.colorScrewTurns = pt.colorScrewTurns;
            pr.cardStats.unplayableTurns = pt.unplayableTurns;
            pr.cardStats.cardsPlayedCount = pt.cardsPlayed.size();
            pr.cardStats.cardsPlayed.addAll(pt.cardsPlayed);
            pr.cardStats.unusedCardsInHandAtEnd.addAll(pt.unusedCardsInHandAtEnd);
            pr.cardStats.battlefieldLandsAtEnd = pt.battlefieldLandsAtEnd;
            pr.cardStats.battlefieldNonLandsAtEnd.addAll(pt.battlefieldNonLandsAtEnd);

            report.players.add(pr);

            if (pt.won && !report.isDraw) {
                final WinnerSummary ws = new WinnerSummary();
                ws.seat = pt.seat;
                ws.name = pt.name;
                ws.deckName = pt.deckName;
                ws.commander = pt.commander;
                ws.personalityId = bp.id;
                ws.personalityName = bp.name;
                report.winner = ws;
            }
        }

        report.decisions.addAll(ctx.getDecisions());
        batch.games.add(report);
        batch.totalGames = batch.games.size();
    }

    public void writeToFile(final File outFile) throws IOException {
        if (outFile == null) {
            return;
        }
        final File parent = outFile.getParentFile();
        if (parent != null && !parent.exists()) {
            parent.mkdirs();
        }
        batch.generatedAt = Instant.now().toString();
        try (Writer writer = new OutputStreamWriter(new FileOutputStream(outFile), StandardCharsets.UTF_8)) {
            GSON.toJson(batch, writer);
        }
    }
}
