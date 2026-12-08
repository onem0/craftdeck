package dev.craftdeck.bridge.velocity;

import com.google.inject.Inject;
import com.velocitypowered.api.command.SimpleCommand;
import com.velocitypowered.api.event.Subscribe;
import com.velocitypowered.api.event.connection.DisconnectEvent;
import com.velocitypowered.api.event.connection.PluginMessageEvent;
import com.velocitypowered.api.event.connection.PostLoginEvent;
import com.velocitypowered.api.event.player.KickedFromServerEvent;
import com.velocitypowered.api.event.player.PlayerChooseInitialServerEvent;
import com.velocitypowered.api.event.player.ServerConnectedEvent;
import com.velocitypowered.api.event.player.ServerPreConnectEvent;
import com.velocitypowered.api.event.proxy.ProxyInitializeEvent;
import com.velocitypowered.api.event.proxy.ProxyShutdownEvent;
import com.velocitypowered.api.plugin.Dependency;
import com.velocitypowered.api.plugin.Plugin;
import com.velocitypowered.api.plugin.annotation.DataDirectory;
import com.velocitypowered.api.proxy.Player;
import com.velocitypowered.api.proxy.ProxyServer;
import com.velocitypowered.api.proxy.ServerConnection;
import com.velocitypowered.api.proxy.messages.MinecraftChannelIdentifier;
import com.velocitypowered.api.proxy.server.RegisteredServer;
import com.velocitypowered.api.proxy.server.ServerInfo;
import dev.craftdeck.sdk.Craftdeck;
import dev.craftdeck.sdk.GroupInfo;
import dev.craftdeck.sdk.Module;
import dev.craftdeck.sdk.ServiceInfo;
import dev.craftdeck.sdk.internal.Platform;
import dev.craftdeck.sdk.internal.SdkRuntime;
import dev.craftdeck.sdk.settings.FieldType;
import dev.craftdeck.sdk.settings.Settings;
import dev.craftdeck.sdk.settings.SettingsSchema;
import java.io.ByteArrayInputStream;
import java.io.DataInputStream;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.logging.Logger;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.minimessage.MiniMessage;
import net.kyori.adventure.text.minimessage.tag.resolver.Placeholder;

/**
 * craftdeck bridge for Velocity – the proxy side of a craftdeck network:
 * <ul>
 *   <li>registers the services of the node (dynamic and static) at the proxy and removes them when they stop</li>
 *   <li>fallback groups with load balancing: first join and kicks go to the fallback service with the fewest players</li>
 *   <li>/hub, sending players (SDK, backend plugins), player tracking for the node</li>
 *   <li>{@link ConnectGuard}s: other plugins may deny connections (gates, …)</li>
 *   <li>maintenance (network, group, task) with bypass and tab list (animated header/footer) with {placeholders} –
 *       see {@link ProxyFeatures}; server list texts and icons with conditions – see {@link ServerList}</li>
 *   <li>permissions of the whole network through LuckPerms on the proxy (if installed) – see {@link Permissions}</li>
 * </ul>
 */
@Plugin(id = "craftdeck-bridge", name = "craftdeck bridge", version = "1.0.0",
        description = "craftdeck proxy bridge: dynamic services, fallback groups, maintenance, server list, tab list, permissions, SDK",
        authors = {"craftdeck"}, dependencies = {@Dependency(id = "luckperms", optional = true)})
public final class VelocityBridge implements Platform {

    static final MinecraftChannelIdentifier CHANNEL = MinecraftChannelIdentifier.from("craftdeck:bridge");
    private final ProxyServer proxy;
    private final org.slf4j.Logger log;
    private final Path dataDir;
    private final Logger julLogger = Logger.getLogger("craftdeck-bridge");
    private final MiniMessage mm = MiniMessage.miniMessage();
    private final Set<String> registered = new HashSet<>();
    private final Map<String, String> skipped = new HashMap<>(); // service -> why it is not registered (logged once)
    private SdkRuntime runtime;
    private Module module;
    private volatile Settings settings = new Settings(Map.of());
    private ProxyFeatures features;
    private ServerList serverList;
    private CloudCommand cloudCommand;
    private boolean luckperms;

    Settings settings() {
        return settings;
    }

    org.slf4j.Logger log() {
        return log;
    }

    @Inject
    public VelocityBridge(ProxyServer proxy, org.slf4j.Logger log, @DataDirectory Path dataDir) {
        this.proxy = proxy;
        this.log = log;
        this.dataDir = dataDir;
    }

    @Subscribe
    public void onInit(ProxyInitializeEvent e) throws IOException {
        CraftdeckProxy.bridge = this;
        runtime = new SdkRuntime(this);
        runtime.start();
        proxy.getChannelRegistrar().register(CHANNEL);
        Craftdeck c = Craftdeck.get();
        module = c.module("bridge", "Proxy bridge");
        module.settings(SettingsSchema.builder()
                .section("fallback", "Fallback")
                .list("fallback.groups", FieldType.STRING, List.of(), "Fallback groups (empty = all groups marked as fallback)")
                .description("Players join the service of these groups with the fewest players and come back to them when they are kicked.")
                .section("hub", "Hub command")
                .list("hub.commands", FieldType.STRING, List.of("hub", "l"), "Commands that send a player to a fallback service")
                .string("hub.permission", "", "Permission needed for the hub command (empty = everyone)")
                .section("messages", "Messages")
                .minimessage("messages.fallback", "<yellow>You were moved to <server></yellow> <gray>(<reason>)</gray>", "Message after a fallback")
                .minimessage("messages.hub-none", "<red>No fallback service is reachable right now.</red>", "No fallback service")
                .minimessage("messages.already", "<gray>You are already there.</gray>", "Already on a fallback service")
                .minimessage("messages.unreachable", "<red>That service is not reachable right now.</red>", "Target not reachable")
                .minimessage("messages.refused", "<red>Could not connect you to <server>:</red> <reason>", "A send from the panel: the server refused the player (<reason>)")
                .section("command", "Admin command (/cloud)")
                .description("In-game administration of the cloud, from every server of the network and from the proxy console. Permissions: craftdeck.command.cloud and craftdeck.command.cloud.<sub command>.")
                .string("command.name", "cloud", "Command name")
                .list("command.aliases", FieldType.STRING, List.of("craftdeck", "cd"), "Aliases (names another plugin owns are skipped)")
                .minimessage("command.prefix", "<dark_gray>[</dark_gray><gradient:#7bd3ff:#b18cff>cloud</gradient><dark_gray>]</dark_gray> ", "Prefix of its messages")
                .integer("command.confirm-seconds", 30, "Seconds to /cloud confirm a stop/restart with players on the service").min(5)
                .bool("command.notify", true, "Live messages about services (starting, online, stopped, crashed) for players with craftdeck.command.cloud.notify")
                .integer("command.exec-timeout-seconds", 60, "Time limit of /cloud exec").min(5).max(300)
                .section("maintenance", "Maintenance")
                .description("Switched on in the panel for the whole network, a group or a task. Players with the bypass permission or on the bypass list may still join.")
                .string("maintenance.bypass-permission", ProxyFeatures.BYPASS_DEFAULT, "Bypass permission")
                .list("maintenance.bypass-players", FieldType.STRING, List.of(), "Bypass list (player names or UUIDs)")
                .minimessage("maintenance.kick", "<red>The network is in maintenance.</red>\n<gray>Please try again later.</gray>", "Kick message (network maintenance)")
                .minimessage("maintenance.denied", "<red>This server is in maintenance right now.</red>", "Message for services in maintenance")
                .minimessage("maintenance.motd-line1", "<red><bold>Maintenance</bold></red>", "Server list, line 1 (during maintenance)")
                .minimessage("maintenance.motd-line2", "<gray>We are back soon.</gray>", "Server list, line 2 (during maintenance)")
                .string("maintenance.version-text", "<red>Maintenance</red>", "Version text during maintenance (shown instead of the player count; empty = unchanged)")
                .string("maintenance.icon", "", "Server list icon during maintenance (id of an uploaded icon; empty = the usual icon)")
                .section("motd", "Server list (MOTD)")
                .description("Texts and icons, each with conditions (days, time, dates, players online, address, client version, placeholders) and a priority: the entries that hold with the highest priority take turns. Panel: Proxy → Server list.")
                .bool("motd.enabled", false, "Set the server list (texts and icons)")
                .json("motd.variants", List.of(Map.of("line1", "<gradient:#7bd3ff:#b18cff><bold>A craftdeck network</bold></gradient>", "line2", "<gray>{online} players online</gray>")),
                        "Texts: [{\"line1\", \"line2\", \"name\", \"version\", \"hover\": [...], \"icon\": id, \"priority\", \"enabled\", conditions: \"days\": [\"sat\", \"sun\"], \"time\": \"18:00-23:00\", \"from\"/\"until\": \"12-24\" or \"2026-12-24 18:00\", \"minOnline\", \"maxOnline\", \"hosts\": [\"*.example.net\"], \"minVersion\", \"maxVersion\", \"if\": \"name\" | \"!name\" | \"name=value\" | \"name>5\" (&& joins)}]")
                .enumeration("motd.mode", "rotate", List.of("rotate", "sequence", "random"), "Change the text (rotate: every few seconds, sequence: the next one on every refresh of a player, random: on every ping)")
                .integer("motd.rotate-seconds", 10, "Seconds per text (rotate)").min(1)
                .json("motd.icons", List.of(), "Icons: [{\"icon\": id (uploaded in the panel), \"name\", \"priority\", \"enabled\", conditions like the texts}]")
                .enumeration("motd.icon-mode", "rotate", List.of("rotate", "sequence", "random"), "Change the icon (rotate, sequence, random)")
                .integer("motd.icon-seconds", 10, "Seconds per icon (rotate)").min(1)
                .timezone("motd.timezone", "", "Time zone of the conditions and of {date}/{time} (empty = the proxy's)")
                .string("motd.version-text", "", "Version text (shown to clients with another version; empty = unchanged)")
                .integer("motd.max-players", 0, "Shown max players (0 = unchanged)").min(0)
                .bool("motd.hover", false, "Player list on hover")
                .list("motd.hover-lines", FieldType.STRING, List.of(), "Own hover lines instead of the player names")
                .integer("motd.hover-max", 10, "Player names on hover (max)").min(0)
                .section("tablist", "Tab list")
                .bool("tablist.enabled", false, "Set header and footer")
                .json("tablist.header", List.of("<gradient:#7bd3ff:#b18cff><bold>A craftdeck network</bold></gradient>"), "Header frames (one text per frame, \\n = new line)")
                .json("tablist.footer", List.of("<gray>You are on <white>{server}</white> · <white>{online}</white> online</gray>"), "Footer frames")
                .integer("tablist.interval-ms", 1000, "Milliseconds per frame").min(250)
                .json("tablist.groups", Map.of(), "Per group: {\"lobby\": {\"header\": [...], \"footer\": [...]}}")
                .build(), s -> {
                    settings = s;
                    registerHubCommands();
                    if (features != null) features.apply();
                    if (serverList != null) serverList.apply();
                    if (cloudCommand != null) cloudCommand.register();
                });
        settings = module.settings();
        features = new ProxyFeatures(this, proxy);
        proxy.getEventManager().register(this, features);
        serverList = new ServerList(this, proxy, features, runtime, dataDir);
        proxy.getEventManager().register(this, serverList);
        serverList.apply();
        CraftdeckProxy.addGuard((player, server, group, initial) -> features.guard(player, server));
        features.apply();
        luckperms = proxy.getPluginManager().isLoaded("luckperms");
        if (luckperms) {
            Permissions.register(runtime);
            log.info("LuckPerms found – network permissions are managed through craftdeck");
        }
        module.status(() -> {
            List<List<Object>> rows = new ArrayList<>();
            for (RegisteredServer rs : proxy.getAllServers()) {
                String n = rs.getServerInfo().getName();
                String kind = !registered.contains(n) ? "static"
                        : Craftdeck.get().service(n).map(ServiceInfo::dynamic).orElse(true) ? "dynamic" : "static (bridge)";
                rows.add(List.of(n, groupOf(n), kind, rs.getPlayersConnected().size()));
            }
            return Module.Status.of("players", proxy.getPlayerCount(), "registered services", registered.size(), "time zone", features.zone().getId())
                    .table("Servers", List.of("server", "group", "kind", "players"), rows);
        });
        cloudCommand = new CloudCommand(this, proxy, runtime, dataDir);
        cloudCommand.register();
        // sends of the panel with an answer (unknown or unreachable targets are errors, see SendRequest)
        runtime.handleAsync(SendRequest.OP, params -> SendRequest.handle(this, proxy, params));
        c.on("network", ev -> syncServers());
        syncServers();
        registerHubCommands();
        proxy.getScheduler().buildTask(this, this::syncServers).repeat(java.time.Duration.ofSeconds(10)).schedule();
        log.info("craftdeck bridge ready – {} services known, node {}", c.services().size(), c.connected() ? "connected" : "not connected yet");
    }

    @Subscribe
    public void onShutdown(ProxyShutdownEvent e) {
        if (runtime != null) runtime.stop();
    }

    // ------------------------------------------------------------------ services

    String groupOf(String server) {
        return Craftdeck.available() ? Craftdeck.get().service(server).map(ServiceInfo::group).orElse("") : "";
    }

    private boolean online(String server) {
        if (!Craftdeck.available()) return true;
        return Craftdeck.get().service(server).map(ServiceInfo::running).orElse(true);
    }

    /**
     * Registers running services that sit behind the proxy (Paper, Purpur, Folia, Fabric – not vanilla), dynamic and
     * static, on this machine and on remote nodes, and removes the ones that are gone. Servers in velocity.toml stay as
     * they are and are never registered a second time (see {@link ServiceSync}).
     */
    synchronized void syncServers() {
        if (!Craftdeck.available()) return;
        Map<String, InetSocketAddress> current = new LinkedHashMap<>();
        for (RegisteredServer rs : proxy.getAllServers()) current.put(rs.getServerInfo().getName(), rs.getServerInfo().getAddress());
        ServiceSync.Plan plan = ServiceSync.plan(Craftdeck.get().services(), current, registered);
        for (ServiceSync.Register r : plan.register()) {
            if (r.replace()) proxy.getServer(r.name()).ifPresent(rs -> proxy.unregisterServer(rs.getServerInfo()));
            proxy.registerServer(new ServerInfo(r.name(), r.address()));
            registered.add(r.name());
            log.info("Service {} registered ({}:{}, group {})", r.name(), r.address().getHostString(), r.address().getPort(), r.group());
        }
        for (String n : plan.unregister()) {
            proxy.getServer(n).ifPresent(rs -> proxy.unregisterServer(rs.getServerInfo()));
            registered.remove(n);
            log.info("Service {} unregistered", n);
        }
        // reasons for services left out: logged once per change, not every 10 seconds
        for (Map.Entry<String, ServiceSync.Skip> e : plan.skipped().entrySet()) {
            if (e.getValue().reason().equals(skipped.put(e.getKey(), e.getValue().reason()))) continue;
            if (e.getValue().warning()) log.warn("Service {}: {}", e.getKey(), e.getValue().reason());
            else log.info("Service {} not registered by the bridge ({})", e.getKey(), e.getValue().reason());
        }
        skipped.keySet().retainAll(plan.skipped().keySet());
    }

    private List<String> fallbackGroups() {
        List<String> l = settings.getStringList("fallback.groups");
        if (!l.isEmpty() || !Craftdeck.available()) return l;
        return Craftdeck.get().groups().stream().filter(GroupInfo::fallback).map(GroupInfo::name).toList();
    }

    Optional<RegisteredServer> best(Player p, String group, String exclude, boolean initial) {
        if (!Craftdeck.available()) return Optional.empty();
        return Craftdeck.get().services().stream()
                .filter(s -> s.groups().contains(group) && s.running())
                .filter(s -> exclude == null || !s.name().equalsIgnoreCase(exclude))
                .map(s -> proxy.getServer(s.name()).orElse(null))
                .filter(rs -> rs != null && (p == null || CraftdeckProxy.check(p, rs.getServerInfo().getName(), initial).isEmpty()))
                .min(Comparator.<RegisteredServer>comparingInt(rs -> rs.getPlayersConnected().size()).thenComparing(rs -> rs.getServerInfo().getName()));
    }

    private Optional<RegisteredServer> fallback(Player p, String exclude, boolean initial) {
        for (String g : fallbackGroups()) {
            Optional<RegisteredServer> b = best(p, g, exclude, initial);
            if (b.isPresent()) return b;
        }
        return Optional.empty();
    }

    private boolean isFallback(String server) {
        return fallbackGroups().contains(groupOf(server));
    }

    Optional<RegisteredServer> resolve(Player p, String target) {
        String t = target.trim();
        if (t.startsWith("group:")) {
            String current = p.getCurrentServer().map(s -> s.getServerInfo().getName()).orElse(null);
            return best(p, t.substring(6), current, false);
        }
        if (t.startsWith("service:")) t = t.substring(8);
        else if (t.startsWith("server:")) t = t.substring(7);
        return proxy.getServer(t);
    }

    CompletableFuture<Boolean> connect(Player p, String target) {
        RegisteredServer rs = resolve(p, target).orElse(null);
        if (rs == null) {
            // a group whose running services are all denied by a guard: show the guard's reason
            if (target.startsWith("group:") && Craftdeck.available()) {
                String g = target.substring(6);
                for (ServiceInfo s : Craftdeck.get().services()) {
                    if (!s.groups().contains(g) || !s.running()) continue;
                    Optional<Component> deny = CraftdeckProxy.check(p, s.name(), false);
                    if (deny.isPresent()) {
                        p.sendMessage(deny.get());
                        return CompletableFuture.completedFuture(false);
                    }
                }
            }
            p.sendMessage(msg("messages.unreachable", null, null));
            return CompletableFuture.completedFuture(false);
        }
        Optional<Component> deny = CraftdeckProxy.check(p, rs.getServerInfo().getName(), false);
        if (deny.isPresent()) {
            p.sendMessage(deny.get());
            return CompletableFuture.completedFuture(false);
        }
        return p.createConnectionRequest(rs).connectWithIndication();
    }

    Component msg(String key, String server, Component reason) {
        return mm.deserialize(settings.getString(key, ""),
                Placeholder.unparsed("server", server == null ? "" : server),
                Placeholder.component("reason", reason == null ? Component.empty() : reason));
    }

    private com.velocitypowered.api.command.CommandMeta hubMeta;
    private List<String> hubNames = List.of();

    /** (Re-)registers the hub commands when the list changes (settings are applied live). */
    private synchronized void registerHubCommands() {
        List<String> names = settings.getStringList("hub.commands");
        if (names.equals(hubNames)) return;
        if (hubMeta != null) proxy.getCommandManager().unregister(hubMeta);
        hubMeta = null;
        hubNames = names;
        if (names.isEmpty()) return;
        String first = names.get(0);
        SimpleCommand hub = inv -> {
            if (!(inv.source() instanceof Player p)) return;
            String perm = settings.getString("hub.permission", "");
            if (!perm.isBlank() && !p.hasPermission(perm)) return;
            String cur = p.getCurrentServer().map(s -> s.getServerInfo().getName()).orElse("");
            if (isFallback(cur)) {
                p.sendMessage(msg("messages.already", cur, null));
                return;
            }
            Optional<RegisteredServer> f = fallback(p, null, false);
            if (f.isEmpty()) p.sendMessage(msg("messages.hub-none", null, null));
            else p.createConnectionRequest(f.get()).fireAndForget();
        };
        hubMeta = proxy.getCommandManager().metaBuilder(first).aliases(names.subList(1, names.size()).toArray(String[]::new)).plugin(this).build();
        proxy.getCommandManager().register(hubMeta, hub);
    }

    // ------------------------------------------------------------------ events

    @Subscribe(priority = Short.MIN_VALUE + 10)
    public void onChooseInitial(PlayerChooseInitialServerEvent e) {
        fallback(e.getPlayer(), null, true).ifPresent(e::setInitialServer);
    }

    @Subscribe(priority = Short.MIN_VALUE + 10)
    public void onPreConnect(ServerPreConnectEvent e) {
        RegisteredServer target = e.getResult().getServer().orElse(null);
        if (target == null) return;
        Player p = e.getPlayer();
        boolean initial = e.getPreviousServer() == null;
        Optional<Component> deny = CraftdeckProxy.check(p, target.getServerInfo().getName(), initial);
        if (deny.isEmpty()) return;
        e.setResult(ServerPreConnectEvent.ServerResult.denied());
        p.sendMessage(deny.get());
        if (initial) fallback(p, target.getServerInfo().getName(), true).ifPresent(f -> e.setResult(ServerPreConnectEvent.ServerResult.allowed(f)));
    }

    @Subscribe(priority = Short.MIN_VALUE + 10)
    public void onKicked(KickedFromServerEvent e) {
        Player p = e.getPlayer();
        String from = e.getServer().getServerInfo().getName();
        if (e.kickedDuringServerConnect() && p.getCurrentServer().isPresent()) return; // stays where it is
        Component reason = e.getServerKickReason().orElse(Component.text("connection lost"));
        Optional<RegisteredServer> f = fallback(p, from, false);
        if (f.isEmpty()) return; // no fallback: Velocity disconnects
        log.info("{} left {} ({}) – fallback to {}", p.getUsername(), from, net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer.plainText().serialize(reason), f.get().getServerInfo().getName());
        e.setResult(KickedFromServerEvent.RedirectPlayer.create(f.get(), msg("messages.fallback", f.get().getServerInfo().getName(), reason)));
    }

    @Subscribe
    public void onPostLogin(PostLoginEvent e) {
        if (runtime != null) runtime.report("player.join", Map.of("uuid", e.getPlayer().getUniqueId().toString(), "name", e.getPlayer().getUsername()));
    }

    @Subscribe
    public void onConnected(ServerConnectedEvent e) {
        if (runtime == null) return;
        Map<String, Object> d = new LinkedHashMap<>();
        d.put("uuid", e.getPlayer().getUniqueId().toString());
        d.put("name", e.getPlayer().getUsername());
        d.put("to", e.getServer().getServerInfo().getName());
        d.put("from", e.getPreviousServer().map(s -> s.getServerInfo().getName()).orElse(""));
        runtime.report("player.switch", d);
    }

    @Subscribe
    public void onDisconnect(DisconnectEvent e) {
        if (runtime != null) runtime.report("player.quit", Map.of("uuid", e.getPlayer().getUniqueId().toString(), "name", e.getPlayer().getUsername()));
    }

    /** SEND requests from backend servers (Paper bridge): "SEND" + target. Messages from clients are ignored. */
    @Subscribe
    public void onPluginMessage(PluginMessageEvent e) {
        if (!e.getIdentifier().equals(CHANNEL)) return;
        e.setResult(PluginMessageEvent.ForwardResult.handled());
        if (!(e.getSource() instanceof ServerConnection sc)) return;
        try {
            DataInputStream in = new DataInputStream(new ByteArrayInputStream(e.getData()));
            if ("SEND".equals(in.readUTF())) connect(sc.getPlayer(), in.readUTF());
        } catch (IOException ex) {
            log.warn("Invalid bridge message from {}", sc.getServerInfo().getName());
        }
    }

    // ------------------------------------------------------------------ Platform

    @Override
    public String platform() {
        return "velocity";
    }

    @Override
    public void runMain(Runnable task) {
        proxy.getScheduler().buildTask(this, task).schedule();
    }

    @Override
    public CompletableFuture<Boolean> sendPlayerLocal(UUID player, String target) {
        Player p = proxy.getPlayer(player).orElse(null);
        return p == null ? null : connect(p, target); // null: not on this proxy – the SDK asks the node (other proxies)
    }

    @Override
    public Map<String, Object> serverStatus() {
        Map<String, Object> m = new LinkedHashMap<>();
        List<Map<String, Object>> players = new ArrayList<>();
        for (Player p : proxy.getAllPlayers()) {
            players.add(Map.of("name", p.getUsername(), "uuid", p.getUniqueId().toString(),
                    "service", p.getCurrentServer().map(s -> s.getServerInfo().getName()).orElse(""), "ping", p.getPing()));
        }
        m.put("players", players);
        m.put("proxy", true);
        if (luckperms) {
            try {
                m.put("luckperms", Permissions.status());
            } catch (RuntimeException | LinkageError ignored) {
                // LuckPerms not ready
            }
        }
        return m;
    }

    @Override
    @SuppressWarnings("unchecked")
    public void onPlatformEvent(String type, Map<String, Object> data) {
        if (type.equals("send")) {
            try {
                proxy.getPlayer(UUID.fromString(String.valueOf(data.get("uuid")))).ifPresent(p -> connect(p, String.valueOf(data.get("target"))));
            } catch (IllegalArgumentException ignored) {
                // bad uuid
            }
        }
    }

    @Override
    public Logger logger() {
        return julLogger;
    }

    @Override
    public Path dataDir() {
        return dataDir;
    }
}
