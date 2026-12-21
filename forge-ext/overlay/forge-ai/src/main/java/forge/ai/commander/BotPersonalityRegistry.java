package forge.ai.commander;

import com.google.gson.Gson;
import forge.game.player.Player;

import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.Reader;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Loads external Bot personality JSON files and maps in-game player names to their personalities.
 */
public final class BotPersonalityRegistry {
    private static final Gson GSON = new Gson();

    private static final Map<String, BotPersonality> LOADED_PROFILES = new ConcurrentHashMap<>();
    private static final Map<String, BotPersonality> PLAYER_BINDINGS = new ConcurrentHashMap<>();
    private static volatile boolean enabled = false;

    private BotPersonalityRegistry() {
    }

    public static void clearAll() {
        LOADED_PROFILES.clear();
        PLAYER_BINDINGS.clear();
        enabled = false;
    }

    public static void clearPlayerBindings() {
        PLAYER_BINDINGS.clear();
    }

    public static boolean isEnabled() {
        return enabled && !PLAYER_BINDINGS.isEmpty();
    }

    public static int loadDirectory(final File dir) throws IOException {
        if (dir == null || !dir.isDirectory()) {
            throw new IOException("Bot profile directory not found: " + dir);
        }
        final File[] files = dir.listFiles((d, name) -> name.toLowerCase().endsWith(".json"));
        if (files == null) {
            return 0;
        }
        int count = 0;
        for (final File f : files) {
            final BotPersonality p = loadFile(f);
            if (p != null) {
                final String baseName = stripJsonExt(f.getName());
                if (p.id == null || p.id.isEmpty()) {
                    p.id = baseName;
                }
                LOADED_PROFILES.put(baseName.toLowerCase(), p);
                LOADED_PROFILES.putIfAbsent(p.id.toLowerCase(), p);
                count++;
            }
        }
        return count;
    }

    public static BotPersonality loadFile(final File file) throws IOException {
        try (Reader reader = new InputStreamReader(new FileInputStream(file), StandardCharsets.UTF_8)) {
            final BotPersonality p = GSON.fromJson(reader, BotPersonality.class);
            if (p == null) {
                return null;
            }
            if (p.id == null || p.id.isEmpty()) {
                p.id = stripJsonExt(file.getName());
            }
            p.getPersonality();
            p.getWeights();
            return p;
        }
    }

    public static BotPersonality resolve(final String spec, final File profileDir) throws IOException {
        if (spec == null || spec.trim().isEmpty()) {
            return BotPersonality.defaultPersonality();
        }
        final String trimmed = spec.trim();
        final String key = stripJsonExt(trimmed).toLowerCase();
        final BotPersonality cached = LOADED_PROFILES.get(key);
        if (cached != null) {
            return cached;
        }

        File direct = new File(trimmed);
        if (!direct.isFile() && profileDir != null) {
            direct = new File(profileDir, trimmed.endsWith(".json") ? trimmed : trimmed + ".json");
        }
        if (direct.isFile()) {
            final BotPersonality loaded = loadFile(direct);
            if (loaded != null) {
                LOADED_PROFILES.put(loaded.id.toLowerCase(), loaded);
                LOADED_PROFILES.put(key, loaded);
                return loaded;
            }
        }
        throw new IOException("Unknown bot personality profile: " + spec
                + " (loaded: " + LOADED_PROFILES.keySet() + ")");
    }

    public static void bindPlayer(final String playerName, final BotPersonality personality) {
        if (playerName == null || personality == null) {
            return;
        }
        PLAYER_BINDINGS.put(playerName, personality);
        enabled = true;
    }

    public static BotPersonality getForPlayer(final Player player) {
        if (player == null) {
            return BotPersonality.defaultPersonality();
        }
        final BotPersonality p = PLAYER_BINDINGS.get(player.getName());
        return p != null ? p : BotPersonality.defaultPersonality();
    }

    public static BotPersonality getForPlayerName(final String playerName) {
        if (playerName == null) {
            return BotPersonality.defaultPersonality();
        }
        final BotPersonality p = PLAYER_BINDINGS.get(playerName);
        return p != null ? p : BotPersonality.defaultPersonality();
    }

    public static boolean hasCustomPersonality(final Player player) {
        return enabled && player != null && PLAYER_BINDINGS.containsKey(player.getName());
    }

    public static Map<String, BotPersonality> getLoadedProfiles() {
        return Collections.unmodifiableMap(new LinkedHashMap<>(LOADED_PROFILES));
    }

    private static String stripJsonExt(final String name) {
        return name.toLowerCase().endsWith(".json") ? name.substring(0, name.length() - 5) : name;
    }
}
