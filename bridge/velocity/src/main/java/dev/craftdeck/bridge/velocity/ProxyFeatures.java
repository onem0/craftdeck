package dev.craftdeck.bridge.velocity;

import com.google.gson.Gson;
import com.velocitypowered.api.event.ResultedEvent;
import com.velocitypowered.api.event.Subscribe;
import com.velocitypowered.api.event.connection.LoginEvent;
import com.velocitypowered.api.event.proxy.ProxyPingEvent;
import com.velocitypowered.api.proxy.Player;
import com.velocitypowered.api.proxy.ProxyServer;
import com.velocitypowered.api.proxy.server.ServerPing;
import com.velocitypowered.api.scheduler.ScheduledTask;
import dev.craftdeck.sdk.Craftdeck;
import dev.craftdeck.sdk.ServiceInfo;
import dev.craftdeck.sdk.settings.Settings;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.ThreadLocalRandom;
import java.util.concurrent.TimeUnit;
import java.util.function.Supplier;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.minimessage.MiniMessage;
import net.kyori.adventure.text.serializer.legacy.LegacyComponentSerializer;

/**
 * The proxy features of the core (like CloudNet's SyncProxy): maintenance, server list (MOTD) and tab list, with
 * {placeholder} texts. All texts are MiniMessage; settings come from the bridge module (panel: Proxy page).
 */
final class ProxyFeatures {
    static final String BYPASS_DEFAULT = "craftdeck.maintenance.bypass";
    private static final Pattern PH = Pattern.compile("\\{([a-z0-9_]{1,48})}");
    private static final Gson GSON = new Gson();
    private final VelocityBridge bridge;
    private final ProxyServer proxy;
    private final MiniMessage mm = MiniMessage.miniMessage();
    private ScheduledTask tabTask;
    private long tabInterval = -1;
    private long tick;

    ProxyFeatures(VelocityBridge bridge, ProxyServer proxy) {
        this.bridge = bridge;
        this.proxy = proxy;
    }

    private Settings s() {
        return bridge.settings();
    }

    /** Called when the settings change: (re)starts the tab list loop with the configured interval. */
    void apply() {
        long interval = Math.max(250, s().getLong("tablist.interval-ms", 1000));
        boolean on = s().getBool("tablist.enabled", false);
        if (tabTask != null && (!on || interval != tabInterval)) {
            tabTask.cancel();
            tabTask = null;
        }
        if (on && tabTask == null) {
            tabInterval = interval;
            tabTask = proxy.getScheduler().buildTask(bridge, this::tablist).repeat(interval, TimeUnit.MILLISECONDS).schedule();
        }
        if (!on) for (Player p : proxy.getAllPlayers()) p.sendPlayerListHeaderAndFooter(Component.empty(), Component.empty());
    }

    // ------------------------------------------------------------------ placeholders

    /** Built-in placeholders (player may be null) plus the ones plugins registered through the SDK. */
    Map<String, Supplier<String>> builtins(Player p, String versionName) {
        Map<String, Supplier<String>> m = new LinkedHashMap<>();
        m.put("online", () -> Integer.toString(proxy.getPlayerCount()));
        m.put("max", () -> Integer.toString(maxPlayers()));
        m.put("version", () -> versionName != null ? versionName : p != null ? p.getProtocolVersion().getMostRecentSupportedVersion() : proxy.getVersion().getVersion());
        m.put("proxy", () -> Craftdeck.available() ? Craftdeck.get().self().name() : "");
        m.put("services", () -> Craftdeck.available() ? Long.toString(Craftdeck.get().services().stream().filter(ServiceInfo::running).count()) : "0");
        m.put("date", () -> LocalDateTime.now().format(DateTimeFormatter.ofPattern("yyyy-MM-dd", Locale.ROOT)));
        m.put("time", () -> LocalDateTime.now().format(DateTimeFormatter.ofPattern("HH:mm", Locale.ROOT)));
        if (p != null) {
            String server = p.getCurrentServer().map(c -> c.getServerInfo().getName()).orElse("");
            String group = bridge.groupOf(server);
            m.put("player", p::getUsername);
            m.put("server", () -> server);
            m.put("group", () -> group);
            m.put("ping", () -> Long.toString(p.getPing()));
            m.put("group_online", () -> Integer.toString(proxy.getAllServers().stream()
                    .filter(rs -> group.equals(bridge.groupOf(rs.getServerInfo().getName())))
                    .mapToInt(rs -> rs.getPlayersConnected().size()).sum()));
        }
        return m;
    }

    private int maxPlayers() {
        int max = s().getInt("motd.max-players", 0);
        return max > 0 ? max : proxy.getConfiguration().getShowMaxPlayers();
    }

    /** Replaces {name} with its value (escaped for MiniMessage); unknown placeholders stay as they are. */
    String fill(String text, Player p, String versionName) {
        if (text == null || text.indexOf('{') < 0) return text == null ? "" : text;
        Map<String, Supplier<String>> b = builtins(p, versionName);
        Matcher m = PH.matcher(text);
        StringBuilder out = new StringBuilder();
        while (m.find()) {
            String name = m.group(1);
            String v = null;
            if (b.containsKey(name)) v = b.get(name).get();
            else if (Craftdeck.available()) {
                String x = Craftdeck.get().placeholderValue(name);
                if (x != null && !x.isEmpty()) v = x;
                else if (Craftdeck.get().placeholders().containsKey(name)) v = "";
            }
            m.appendReplacement(out, Matcher.quoteReplacement(v == null ? m.group() : mm.escapeTags(v)));
        }
        m.appendTail(out);
        return out.toString();
    }

    Component render(String text, Player p) {
        return mm.deserialize(fill(text, p, null).replace("\\n", "\n"));
    }

    private boolean truthy(String placeholder) {
        if (placeholder == null || placeholder.isBlank() || !Craftdeck.available()) return true;
        boolean negate = placeholder.startsWith("!");
        String name = negate ? placeholder.substring(1) : placeholder;
        String v = builtins(null, null).containsKey(name) ? builtins(null, null).get(name).get() : Craftdeck.get().placeholderValue(name);
        boolean t = v != null && !v.isBlank() && !v.equalsIgnoreCase("false") && !v.equals("0");
        return negate != t;
    }

    // ------------------------------------------------------------------ maintenance

    boolean bypass(Player p) {
        String perm = s().getString("maintenance.bypass-permission", BYPASS_DEFAULT);
        if (!perm.isBlank() && p.hasPermission(perm)) return true;
        for (String e : s().getStringList("maintenance.bypass-players")) {
            if (e.equalsIgnoreCase(p.getUsername())) return true;
            try {
                if (UUID.fromString(e.trim()).equals(p.getUniqueId())) return true;
            } catch (IllegalArgumentException ignored) {
                // a name
            }
        }
        return false;
    }

    /** Guard for services in maintenance (their group or task is in maintenance). */
    Optional<Component> guard(Player p, String server) {
        if (!Craftdeck.available()) return Optional.empty();
        boolean maint = Craftdeck.get().service(server).map(ServiceInfo::maintenance).orElse(false);
        if (!maint || bypass(p)) return Optional.empty();
        return Optional.of(render(s().getString("maintenance.denied", ""), p));
    }

    @Subscribe(priority = -100)
    public void onLogin(LoginEvent e) {
        if (!e.getResult().isAllowed() || !Craftdeck.available() || !Craftdeck.get().networkMaintenance()) return;
        if (bypass(e.getPlayer())) return;
        e.setResult(ResultedEvent.ComponentResult.denied(render(s().getString("maintenance.kick", ""), e.getPlayer())));
    }

    // ------------------------------------------------------------------ server list

    @SuppressWarnings("unchecked")
    List<Map<String, Object>> variants() {
        Object v = s().get("motd.variants");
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

    /** Runs late, so the core's texts win over other plugins' server list texts. */
    @Subscribe(priority = Short.MIN_VALUE + 5)
    public void onPing(ProxyPingEvent e) {
        boolean maint = Craftdeck.available() && Craftdeck.get().networkMaintenance();
        boolean motd = s().getBool("motd.enabled", false);
        if (!maint && !motd) return;
        ServerPing ping = e.getPing();
        ServerPing.Builder b = ping.asBuilder();
        String versionName = ping.getVersion().getName();
        String l1, l2;
        if (maint) {
            l1 = s().getString("maintenance.motd-line1", "");
            l2 = s().getString("maintenance.motd-line2", "");
            String vt = s().getString("maintenance.version-text", "");
            if (!vt.isBlank()) b.version(new ServerPing.Version(-1, legacy(fill(vt, null, versionName))));
        } else {
            List<Map<String, Object>> all = variants().stream().filter(x -> truthy(str(x.get("if")))).toList();
            if (all.isEmpty()) return;
            int idx = "random".equals(s().getString("motd.mode", "rotate"))
                    ? ThreadLocalRandom.current().nextInt(all.size())
                    : (int) ((System.currentTimeMillis() / 1000 / Math.max(1, s().getLong("motd.rotate-seconds", 10))) % all.size());
            Map<String, Object> v = all.get(idx);
            l1 = str(v.get("line1"));
            l2 = str(v.get("line2"));
            String vt = s().getString("motd.version-text", "");
            if (!vt.isBlank()) b.version(new ServerPing.Version(ping.getVersion().getProtocol(), legacy(fill(vt, null, versionName))));
        }
        b.description(mm.deserialize(fill(l1, null, versionName)).append(Component.newline()).append(mm.deserialize(fill(l2, null, versionName))));
        int max = s().getInt("motd.max-players", 0);
        if (max > 0) b.maximumPlayers(max);
        if (s().getBool("motd.hover", false)) {
            List<String> lines = s().getStringList("motd.hover-lines");
            List<ServerPing.SamplePlayer> sample = new ArrayList<>();
            if (!lines.isEmpty()) {
                for (String l : lines) sample.add(new ServerPing.SamplePlayer(legacy(fill(l, null, versionName)), new UUID(0, 0)));
            } else {
                int limit = Math.max(0, s().getInt("motd.hover-max", 10));
                proxy.getAllPlayers().stream().limit(limit).forEach(p -> sample.add(new ServerPing.SamplePlayer(p.getUsername(), p.getUniqueId())));
                int more = proxy.getPlayerCount() - sample.size();
                if (more > 0) sample.add(new ServerPing.SamplePlayer("… +" + more, new UUID(0, 0)));
            }
            b.clearSamplePlayers();
            b.samplePlayers(sample.toArray(ServerPing.SamplePlayer[]::new));
        }
        e.setPing(b.build());
    }

    private String legacy(String miniMessage) {
        return LegacyComponentSerializer.legacySection().serialize(mm.deserialize(miniMessage));
    }

    private static String str(Object o) {
        return o == null ? "" : String.valueOf(o);
    }

    // ------------------------------------------------------------------ tab list

    @SuppressWarnings("unchecked")
    private List<String> frames(String key, String group) {
        Object groups = s().get("tablist.groups");
        if (groups instanceof String str && !str.isBlank()) {
            try {
                groups = GSON.fromJson(str, Map.class);
            } catch (RuntimeException e) {
                groups = null;
            }
        }
        if (groups instanceof Map<?, ?> gm && gm.get(group) instanceof Map<?, ?> g && g.get(key) != null) return asFrames(g.get(key));
        return asFrames(s().get("tablist." + key));
    }

    private static List<String> asFrames(Object o) {
        if (o instanceof List<?> l) return l.stream().map(String::valueOf).toList();
        if (o instanceof String str) {
            if (str.trim().startsWith("[")) {
                try {
                    return ((List<?>) GSON.fromJson(str, List.class)).stream().map(String::valueOf).toList();
                } catch (RuntimeException ignored) {
                    // a plain text
                }
            }
            return List.of(str);
        }
        return List.of("");
    }

    private void tablist() {
        long t = tick++;
        for (Player p : proxy.getAllPlayers()) {
            String group = bridge.groupOf(p.getCurrentServer().map(c -> c.getServerInfo().getName()).orElse(""));
            List<String> h = frames("header", group), f = frames("footer", group);
            p.sendPlayerListHeaderAndFooter(render(h.get((int) (t % h.size())), p), render(f.get((int) (t % f.size())), p));
        }
    }
}
