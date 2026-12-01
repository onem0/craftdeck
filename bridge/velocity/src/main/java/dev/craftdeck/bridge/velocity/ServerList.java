package dev.craftdeck.bridge.velocity;

import com.google.gson.Gson;
import com.velocitypowered.api.event.Subscribe;
import com.velocitypowered.api.event.proxy.ProxyPingEvent;
import com.velocitypowered.api.network.ProtocolVersion;
import com.velocitypowered.api.proxy.InboundConnection;
import com.velocitypowered.api.proxy.ProxyServer;
import com.velocitypowered.api.proxy.server.ServerPing;
import com.velocitypowered.api.util.Favicon;
import dev.craftdeck.sdk.Craftdeck;
import dev.craftdeck.sdk.internal.SdkRuntime;
import dev.craftdeck.sdk.settings.Settings;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.file.DirectoryStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ThreadLocalRandom;
import java.util.regex.Pattern;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.minimessage.MiniMessage;
import net.kyori.adventure.text.serializer.legacy.LegacyComponentSerializer;

/**
 * The server list of the proxy: texts (motd.variants) and icons (motd.icons), each entry with conditions (days, time,
 * dates, players online, address, client version, placeholders) and a priority – see {@link ServerListRules}. The
 * entries that hold with the highest priority take turns: every few seconds (rotate), on every ping of a client
 * (sequence) or randomly. During network maintenance the maintenance texts and icon. Icons are fetched from the node
 * once (by id = start of their sha256) and kept in plugins/craftdeck-bridge/icons, so they also work without the node.
 */
final class ServerList {
    private static final Pattern ICON_ID = Pattern.compile("[0-9a-f]{32}");
    private static final Gson GSON = new Gson();
    private static final long RETRY_MS = 30_000;
    private final VelocityBridge bridge;
    private final ProxyServer proxy;
    private final ProxyFeatures features;
    private final SdkRuntime runtime;
    private final Path iconDir;
    private final MiniMessage mm = MiniMessage.miniMessage();
    private final Map<String, Favicon> icons = new ConcurrentHashMap<>();
    private final Map<String, Long> tried = new ConcurrentHashMap<>();
    /** Per client address: how often it pinged (texts, icons) – for the mode "sequence". Only in memory. */
    private final Map<String, long[]> pings = new LinkedHashMap<>(256, 0.75f, true) {
        @Override
        protected boolean removeEldestEntry(Map.Entry<String, long[]> eldest) {
            return size() > 4096;
        }
    };

    ServerList(VelocityBridge bridge, ProxyServer proxy, ProxyFeatures features, SdkRuntime runtime, Path dataDir) {
        this.bridge = bridge;
        this.proxy = proxy;
        this.features = features;
        this.runtime = runtime;
        this.iconDir = dataDir.resolve("icons");
    }

    private Settings s() {
        return bridge.settings();
    }

    // ------------------------------------------------------------------ icons

    /** Called when the settings change: loads the icons they use (from disk or the node), forgets the others. */
    void apply() {
        Set<String> want = referencedIcons();
        icons.keySet().retainAll(want);
        List<String> missing = new ArrayList<>();
        for (String id : want) if (!icons.containsKey(id) && !loadFromDisk(id)) missing.add(id);
        fetch(missing);
        try (DirectoryStream<Path> ds = Files.isDirectory(iconDir) ? Files.newDirectoryStream(iconDir, "*.png") : null) {
            if (ds != null) for (Path f : ds) {
                String n = f.getFileName().toString();
                if (!want.contains(n.substring(0, n.length() - 4))) Files.deleteIfExists(f);
            }
        } catch (IOException e) {
            bridge.log().warn("Server list icons: {}", e.toString());
        }
    }

    private Set<String> referencedIcons() {
        Set<String> out = new LinkedHashSet<>();
        for (Map<String, Object> e : entries(s().get("motd.icons"))) out.add(str(e.get("icon")));
        for (Map<String, Object> e : entries(s().get("motd.variants"))) out.add(str(e.get("icon")));
        out.add(s().getString("maintenance.icon", ""));
        out.removeIf(id -> !ICON_ID.matcher(id).matches());
        return out;
    }

    private boolean loadFromDisk(String id) {
        Path f = iconDir.resolve(id + ".png");
        try {
            if (!Files.isRegularFile(f)) return false;
            byte[] png = Files.readAllBytes(f);
            if (!sha256(png).startsWith(id)) return false;
            icons.put(id, new Favicon("data:image/png;base64," + Base64.getEncoder().encodeToString(png)));
            return true;
        } catch (IOException e) {
            return false;
        }
    }

    /** Asks the node for icons (each one at most every 30 s while it cannot be fetched). */
    private void fetch(List<String> ids) {
        long now = System.currentTimeMillis();
        List<String> todo = ids.stream().filter(id -> now - tried.getOrDefault(id, 0L) > RETRY_MS).toList();
        if (todo.isEmpty()) return;
        for (String id : todo) tried.put(id, now);
        runtime.icons(todo).thenAccept(m -> m.forEach(this::store));
    }

    private void store(String id, String base64) {
        if (!ICON_ID.matcher(id).matches()) return;
        byte[] png;
        try {
            png = Base64.getDecoder().decode(base64);
        } catch (IllegalArgumentException e) {
            return;
        }
        if (!sha256(png).startsWith(id)) {
            bridge.log().warn("Server list icon {} does not match its id – ignored", id);
            return;
        }
        icons.put(id, new Favicon("data:image/png;base64," + base64));
        tried.remove(id);
        try {
            Files.createDirectories(iconDir);
            Files.write(iconDir.resolve(id + ".png"), png);
        } catch (IOException e) {
            bridge.log().warn("Server list icon {} not cached: {}", id, e.toString());
        }
    }

    /** The icon if it is loaded (null otherwise – then it is fetched for the next pings). */
    private Favicon icon(String id) {
        if (id == null || !ICON_ID.matcher(id).matches()) return null;
        Favicon f = icons.get(id);
        if (f == null && !loadFromDisk(id)) fetch(List.of(id));
        return icons.get(id);
    }

    private static String sha256(byte[] b) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(b));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    // ------------------------------------------------------------------ ping

    ServerListRules.Ctx ctx(InboundConnection c) {
        String host = c.getVirtualHost().map(InetSocketAddress::getHostString).orElse("");
        ProtocolVersion pv = c.getProtocolVersion();
        String version = pv == null || pv.isUnknown() || pv.isLegacy() ? "" : pv.getMostRecentSupportedVersion();
        return new ServerListRules.Ctx(LocalDateTime.now(features.zone()), proxy.getPlayerCount(), host, version, features::value);
    }

    /** Runs late, so the core's texts win over other plugins' server list texts. */
    @Subscribe(priority = Short.MIN_VALUE + 5)
    public void onPing(ProxyPingEvent e) {
        boolean maint = Craftdeck.available() && Craftdeck.get().networkMaintenance();
        boolean motd = s().getBool("motd.enabled", false);
        if (!maint && !motd) return;
        ServerPing ping = e.getPing();
        ServerPing.Builder b = ping.asBuilder();
        String versionName = ping.getVersion().getName();
        ServerListRules.Ctx ctx = ctx(e.getConnection());
        String client = e.getConnection().getRemoteAddress() != null && e.getConnection().getRemoteAddress().getAddress() != null
                ? e.getConnection().getRemoteAddress().getAddress().getHostAddress() : "";
        Favicon icon = null;
        List<String> hover = null;
        if (maint) {
            b.description(lines(s().getString("maintenance.motd-line1", ""), s().getString("maintenance.motd-line2", ""), versionName));
            String vt = s().getString("maintenance.version-text", "");
            if (!vt.isBlank()) b.version(new ServerPing.Version(-1, legacy(features.fill(vt, null, versionName))));
            icon = icon(s().getString("maintenance.icon", ""));
        } else {
            String vt = s().getString("motd.version-text", "");
            List<Map<String, Object>> texts = entries(s().get("motd.variants"));
            List<Integer> cand = ServerListRules.candidates(texts, ctx);
            if (!cand.isEmpty()) {
                Map<String, Object> v = texts.get(cand.get(pick(cand.size(), s().getString("motd.mode", "rotate"), s().getLong("motd.rotate-seconds", 10), client, 0)));
                b.description(lines(str(v.get("line1")), str(v.get("line2")), versionName));
                if (!str(v.get("version")).isBlank()) vt = str(v.get("version"));
                List<String> h = strings(v.get("hover"));
                if (!h.isEmpty()) hover = h;
                icon = icon(str(v.get("icon")));
            }
            if (!vt.isBlank()) b.version(new ServerPing.Version(ping.getVersion().getProtocol(), legacy(features.fill(vt, null, versionName))));
        }
        if (icon == null && motd) {
            List<Map<String, Object>> list = entries(s().get("motd.icons"));
            List<Integer> cand = ServerListRules.candidates(list, ctx);
            if (!cand.isEmpty()) icon = icon(str(list.get(cand.get(pick(cand.size(), s().getString("motd.icon-mode", "rotate"), s().getLong("motd.icon-seconds", 10), client, 1))).get("icon")));
        }
        if (icon != null) b.favicon(icon);
        int max = s().getInt("motd.max-players", 0);
        if (max > 0) b.maximumPlayers(max);
        if (hover == null && s().getBool("motd.hover", false)) {
            List<String> lines = s().getStringList("motd.hover-lines");
            if (!lines.isEmpty()) hover = lines;
            else {
                List<ServerPing.SamplePlayer> sample = new ArrayList<>();
                int limit = Math.max(0, s().getInt("motd.hover-max", 10));
                proxy.getAllPlayers().stream().limit(limit).forEach(p -> sample.add(new ServerPing.SamplePlayer(p.getUsername(), p.getUniqueId())));
                int more = proxy.getPlayerCount() - sample.size();
                if (more > 0) sample.add(new ServerPing.SamplePlayer("… +" + more, new UUID(0, 0)));
                b.clearSamplePlayers();
                b.samplePlayers(sample.toArray(ServerPing.SamplePlayer[]::new));
            }
        }
        if (hover != null) {
            b.clearSamplePlayers();
            b.samplePlayers(hover.stream().map(l -> new ServerPing.SamplePlayer(legacy(features.fill(l, null, versionName)), new UUID(0, 0))).toArray(ServerPing.SamplePlayer[]::new));
        }
        e.setPing(b.build());
    }

    /** Which of n entries: per time (the same for everybody), per ping of this client, or random. */
    private int pick(int n, String mode, long seconds, String client, int slot) {
        if (n <= 1) return 0;
        return switch (mode) {
            case "random" -> ThreadLocalRandom.current().nextInt(n);
            case "sequence" -> {
                long count;
                synchronized (pings) {
                    count = pings.computeIfAbsent(client, k -> new long[2])[slot]++;
                }
                yield (int) (count % n);
            }
            default -> (int) ((System.currentTimeMillis() / 1000 / Math.max(1, seconds)) % n);
        };
    }

    private Component lines(String l1, String l2, String versionName) {
        return mm.deserialize(features.fill(l1, null, versionName)).append(Component.newline()).append(mm.deserialize(features.fill(l2, null, versionName)));
    }

    private String legacy(String miniMessage) {
        return LegacyComponentSerializer.legacySection().serialize(mm.deserialize(miniMessage));
    }

    // ------------------------------------------------------------------ values

    @SuppressWarnings("unchecked")
    static List<Map<String, Object>> entries(Object v) {
        if (v instanceof String str && !str.isBlank()) {
            try {
                v = GSON.fromJson(str, List.class);
            } catch (RuntimeException e) {
                return List.of();
            }
        }
        List<Map<String, Object>> out = new ArrayList<>();
        if (v instanceof List<?> l) for (Object o : l) if (o instanceof Map<?, ?> m) out.add((Map<String, Object>) m);
        return out;
    }

    private static List<String> strings(Object o) {
        List<String> out = new ArrayList<>();
        if (o instanceof List<?> l) for (Object x : l) if (x != null) out.add(String.valueOf(x));
        return out;
    }

    private static String str(Object o) {
        return o == null ? "" : String.valueOf(o);
    }
}
