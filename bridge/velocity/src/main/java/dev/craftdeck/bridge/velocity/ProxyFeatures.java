package dev.craftdeck.bridge.velocity;

import com.google.gson.Gson;
import com.velocitypowered.api.event.ResultedEvent;
import com.velocitypowered.api.event.Subscribe;
import com.velocitypowered.api.event.connection.LoginEvent;
import com.velocitypowered.api.proxy.Player;
import com.velocitypowered.api.proxy.ProxyServer;
import com.velocitypowered.api.scheduler.ScheduledTask;
import dev.craftdeck.sdk.Craftdeck;
import dev.craftdeck.sdk.ServiceInfo;
import dev.craftdeck.sdk.settings.Settings;
import java.time.DateTimeException;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import java.util.function.Supplier;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.minimessage.MiniMessage;

/**
 * The proxy features of the core (like CloudNet's SyncProxy): maintenance and tab list, with {placeholder} texts (the
 * server list is {@link ServerList}). All texts are MiniMessage; settings come from the bridge module (panel: Proxy page).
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
        m.put("date", () -> LocalDateTime.now(zone()).format(DateTimeFormatter.ofPattern("yyyy-MM-dd", Locale.ROOT)));
        m.put("time", () -> LocalDateTime.now(zone()).format(DateTimeFormatter.ofPattern("HH:mm", Locale.ROOT)));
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

    /** Value of a placeholder for conditions: built-in ones (without a player) and the ones of the network; "" if unknown. */
    String value(String name) {
        Supplier<String> b = builtins(null, null).get(name);
        if (b != null) return b.get();
        String v = Craftdeck.available() ? Craftdeck.get().placeholderValue(name) : null;
        return v == null ? "" : v;
    }

    /** Time zone of the server list conditions and of {date}/{time}: motd.timezone, else the proxy's. */
    ZoneId zone() {
        String z = s().getString("motd.timezone", "");
        if (!z.isBlank()) {
            try {
                return ZoneId.of(z.trim());
            } catch (DateTimeException ignored) {
                // unknown zone: the proxy's
            }
        }
        return ZoneId.systemDefault();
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
