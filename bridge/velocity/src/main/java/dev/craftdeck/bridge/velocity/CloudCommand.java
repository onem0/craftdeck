package dev.craftdeck.bridge.velocity;

import com.google.gson.Gson;
import com.google.gson.reflect.TypeToken;
import com.velocitypowered.api.command.BrigadierCommand;
import com.velocitypowered.api.command.CommandMeta;
import com.velocitypowered.api.command.CommandSource;
import com.velocitypowered.api.proxy.Player;
import com.velocitypowered.api.proxy.ProxyServer;
import com.velocitypowered.api.proxy.server.RegisteredServer;
import dev.craftdeck.sdk.Craftdeck;
import dev.craftdeck.sdk.GroupInfo;
import dev.craftdeck.sdk.NetworkEvent;
import dev.craftdeck.sdk.PlayerInfo;
import dev.craftdeck.sdk.ServiceInfo;
import dev.craftdeck.sdk.internal.SdkRuntime;
import dev.craftdeck.sdk.settings.Settings;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.TreeSet;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Consumer;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.minimessage.MiniMessage;

/**
 * The in-game admin command (default /cloud, aliases /craftdeck and /cd): everything the panel and the CLI can do
 * with the cloud, from any server of the network and from the proxy console. The proxy checks the permissions
 * (LuckPerms), the node runs the actions (POST /sdk/admin – only proxies may, always with the player as actor) and
 * records them in the audit log. Nothing here blocks the proxy: all node requests are asynchronous.
 */
final class CloudCommand implements CloudTree.Data {
    private static final Gson GSON = new Gson();
    private final VelocityBridge bridge;
    private final ProxyServer proxy;
    private final SdkRuntime runtime;
    private final MiniMessage mm = MiniMessage.miniMessage();
    private final List<CloudTree.Sub> subs = CloudTree.subs();
    private final Map<String, Pending> pending = new ConcurrentHashMap<>();
    private final Set<UUID> notifyOff = ConcurrentHashMap.newKeySet();
    private final Path notifyFile;
    private volatile List<String> cachedTasks = List.of(), cachedTemplates = List.of();
    private volatile long cacheTime;
    private final List<CommandMeta> metas = new ArrayList<>();
    private List<String> names = List.of();

    private record Pending(String what, Runnable action, long until) {
    }

    /** Result of a node request: ok + data, or an error text for the sender. */
    private record R(boolean ok, Object data, String error) {
        @SuppressWarnings("unchecked")
        Map<String, Object> map() {
            return data instanceof Map<?, ?> m ? (Map<String, Object>) m : Map.of();
        }

        @SuppressWarnings("unchecked")
        List<Map<String, Object>> list() {
            return data instanceof List<?> l ? (List<Map<String, Object>>) l : List.of();
        }
    }

    CloudCommand(VelocityBridge bridge, ProxyServer proxy, SdkRuntime runtime, Path dataDir) {
        this.bridge = bridge;
        this.proxy = proxy;
        this.runtime = runtime;
        this.notifyFile = dataDir.resolve("notify-off.json");
        try {
            if (Files.exists(notifyFile)) {
                List<String> l = GSON.fromJson(Files.readString(notifyFile), new TypeToken<List<String>>() { }.getType());
                for (String u : l) notifyOff.add(UUID.fromString(u));
            }
        } catch (Exception ignored) {
            // no or broken file: everybody gets notifications
        }
        Craftdeck c = Craftdeck.get();
        for (String t : List.of("service.starting", "service.online", "service.stopped", "service.crashed")) c.on(t, this::notifyEvent);
        proxy.getScheduler().buildTask(bridge, () -> pending.values().removeIf(p -> p.until() < System.currentTimeMillis())).repeat(Duration.ofSeconds(10)).schedule();
    }

    private Settings s() {
        return bridge.settings();
    }

    private String root() {
        return names.isEmpty() ? "cloud" : names.get(0);
    }

    // ------------------------------------------------------------------ registration

    /** (Re-)registers the command and its aliases when the names change. Names another plugin owns are skipped. */
    synchronized void register() {
        List<String> want = new ArrayList<>();
        String n = s().getString("command.name", "cloud").trim().toLowerCase(Locale.ROOT);
        if (!n.isEmpty()) want.add(n);
        for (String a : s().getStringList("command.aliases")) {
            String x = a.trim().toLowerCase(Locale.ROOT);
            if (!x.isEmpty() && !want.contains(x)) want.add(x);
        }
        if (want.equals(names)) return;
        for (CommandMeta m : metas) proxy.getCommandManager().unregister(m);
        metas.clear();
        List<String> ok = new ArrayList<>();
        for (String x : want) {
            if (!x.matches("[a-z0-9_-]{1,32}")) {
                bridge.log().warn("/cloud: invalid command name \"{}\" – skipped", x);
                continue;
            }
            CommandMeta other = proxy.getCommandManager().getCommandMeta(x);
            if (other != null && other.getPlugin() != bridge) {
                bridge.log().warn("/cloud: the command \"{}\" belongs to another plugin – not registered (choose another name in the bridge settings)", x);
                continue;
            }
            ok.add(x);
        }
        names = ok.isEmpty() ? want : ok; // keep the wish list when nothing is free, so we retry on the next change
        for (String x : ok) {
            BrigadierCommand cmd = new BrigadierCommand(CloudTree.build(x, subs, this, this::run));
            CommandMeta meta = proxy.getCommandManager().metaBuilder(cmd).plugin(bridge).build();
            proxy.getCommandManager().register(meta, cmd);
            metas.add(meta);
        }
        if (!ok.isEmpty()) bridge.log().info("Admin command /{} registered{}", ok.get(0), ok.size() > 1 ? " (aliases " + String.join(", ", ok.subList(1, ok.size())) + ")" : "");
    }

    // ------------------------------------------------------------------ tab completion data (from memory)

    @Override
    public Collection<String> services() {
        return Craftdeck.available() ? Craftdeck.get().services().stream().map(ServiceInfo::name).toList() : List.of();
    }

    @Override
    public Collection<String> tasks() {
        refreshCache();
        Set<String> t = new TreeSet<>(cachedTasks);
        if (Craftdeck.available()) for (ServiceInfo s : Craftdeck.get().services()) if (s.task() != null && !s.task().isEmpty()) t.add(s.task());
        return t;
    }

    @Override
    public Collection<String> groups() {
        return Craftdeck.available() ? Craftdeck.get().groups().stream().map(GroupInfo::name).toList() : List.of();
    }

    @Override
    public Collection<String> players() {
        Set<String> p = new TreeSet<>(String.CASE_INSENSITIVE_ORDER);
        for (Player x : proxy.getAllPlayers()) p.add(x.getUsername());
        if (Craftdeck.available()) for (PlayerInfo x : Craftdeck.get().players()) if (x.name() != null) p.add(x.name());
        return p;
    }

    @Override
    public Collection<String> templates() {
        refreshCache();
        return cachedTemplates;
    }

    /** Tasks and templates are not part of the network view: fetched in the background, at most every 30 s. */
    private void refreshCache() {
        if (System.currentTimeMillis() - cacheTime < 30_000) return;
        cacheTime = System.currentTimeMillis();
        CommandSource console = proxy.getConsoleCommandSource();
        get(console, "/cloud/tasks").thenAccept(r -> {
            if (r.ok()) cachedTasks = r.list().stream().map(m -> str(m.get("name"))).filter(x -> !x.isEmpty()).toList();
        });
        get(console, "/cloud/templates").thenAccept(r -> {
            if (r.ok()) cachedTemplates = r.list().stream().map(m -> str(m.get("ref"))).filter(x -> !x.isEmpty()).toList();
        });
    }

    // ------------------------------------------------------------------ node requests

    private Map<String, Object> actor(CommandSource src) {
        return src instanceof Player p ? Map.of("kind", "player", "name", p.getUsername()) : Map.of("kind", "console");
    }

    private CompletableFuture<R> call(CommandSource src, Map<String, Object> body, int timeout) {
        Map<String, Object> b = new LinkedHashMap<>(body);
        b.put("actor", actor(src));
        return runtime.admin(b, timeout).thenApply(m -> {
            if (m.get("error") != null) return new R(false, null, str(m.get("error")));
            Object status = m.get("status");
            int st = status instanceof Number x ? x.intValue() : 200;
            Object data = m.containsKey("data") ? m.get("data") : m;
            if (st >= 300) {
                String msg = data instanceof Map<?, ?> dm ? str(dm.get("statusMessage") != null ? dm.get("statusMessage") : dm.get("message")) : "";
                return new R(false, data, msg.isEmpty() ? "HTTP " + st : msg);
            }
            return new R(true, data, null);
        });
    }

    private CompletableFuture<R> get(CommandSource src, String path) {
        return call(src, Map.of("op", "request", "method", "GET", "path", path), 30);
    }

    private CompletableFuture<R> change(CommandSource src, String method, String path, Map<String, Object> body, String command, String target) {
        Map<String, Object> b = new LinkedHashMap<>();
        b.put("op", "request");
        b.put("method", method);
        b.put("path", path);
        b.put("body", body);
        b.put("command", command);
        b.put("target", target);
        return call(src, b, 40);
    }

    private void auditLocal(CommandSource src, String action, String target, boolean ok, String message, String command) {
        Map<String, Object> b = new LinkedHashMap<>();
        b.put("op", "audit");
        b.put("action", action);
        b.put("target", target);
        b.put("ok", ok);
        b.put("message", message);
        b.put("command", command);
        call(src, b, 10);
    }

    /** Follows a job until it is done (polls every 2 s, at most 10 minutes). */
    private void follow(CommandSource src, String job, Consumer<Map<String, Object>> done, Consumer<String> failed) {
        follow(src, job, System.currentTimeMillis() + 600_000, done, failed);
    }

    private void follow(CommandSource src, String job, long until, Consumer<Map<String, Object>> done, Consumer<String> failed) {
        CompletableFuture.runAsync(() -> { }, CompletableFuture.delayedExecutor(2, TimeUnit.SECONDS))
                .thenCompose(v -> get(src, "/jobs/" + job))
                .thenAccept(r -> {
                    if (!r.ok()) {
                        failed.accept(r.error());
                        return;
                    }
                    String state = str(r.map().get("state"));
                    if ("done".equals(state)) done.accept(r.map());
                    else if ("failed".equals(state)) failed.accept(str(r.map().get("error")));
                    else if (System.currentTimeMillis() > until) failed.accept("still running after 10 minutes – see the panel");
                    else follow(src, job, until, done, failed);
                });
    }

    // ------------------------------------------------------------------ output

    private String prefix() {
        return s().getString("command.prefix", "");
    }

    private void say(CommandSource s, String mmText) {
        s.sendMessage(mm.deserialize(prefix() + mmText));
    }

    private void line(CommandSource s, String mmText) {
        s.sendMessage(mm.deserialize("  " + mmText));
    }

    private void err(CommandSource s, String text) {
        say(s, "<red>" + esc(text) + "</red>");
    }

    private String esc(String t) {
        return mm.escapeTags(t == null ? "" : t);
    }

    /** For names inside click/hover tags: only characters service, task, group and player names can have. */
    private static String id(String t) {
        return t == null ? "" : t.replaceAll("[^A-Za-z0-9_.:/-]", "");
    }

    private String cmd(String rest) {
        return "/" + root() + " " + rest;
    }

    private String suggestBtn(String label, String command, String hover) {
        return "<click:suggest_command:'" + command + "'><hover:show_text:'<gray>" + esc(hover) + "</gray>'><gray>[" + label + "]</gray></hover></click>";
    }

    private String runBtn(String label, String command, String hover) {
        return "<click:run_command:'" + command + "'><hover:show_text:'<gray>" + esc(hover) + "</gray>'><aqua>[" + label + "]</aqua></hover></click>";
    }

    private static String str(Object o) {
        return o == null ? "" : o instanceof Double d && d == Math.floor(d) && !d.isInfinite() ? String.valueOf(d.longValue()) : String.valueOf(o);
    }

    private static int num(Object o) {
        return o instanceof Number n ? n.intValue() : 0;
    }

    private static String uptime(Object secs) {
        if (!(secs instanceof Number n)) return "-";
        long s = n.longValue();
        if (s < 60) return s + "s";
        if (s < 3600) return (s / 60) + "m";
        if (s < 86400) return (s / 3600) + "h " + (s % 3600 / 60) + "m";
        return (s / 86400) + "d " + (s % 86400 / 3600) + "h";
    }

    private static String stateColor(String state) {
        return switch (state) {
            case "running" -> "green";
            case "starting", "prepared", "stopping" -> "yellow";
            case "crashed" -> "red";
            default -> "gray";
        };
    }

    // ------------------------------------------------------------------ dispatch

    void run(CloudTree.Sub sub, CommandSource src, List<String> a) {
        try {
            switch (sub.name()) {
                case "help" -> help(src);
                case "list", "services" -> list(src, a);
                case "service" -> service(src, a);
                case "tasks" -> tasks(src);
                case "task" -> task(src, a);
                case "groups" -> groupsCmd(src);
                case "start" -> start(src, a);
                case "stop" -> stopOrRestart(src, a, false);
                case "restart" -> stopOrRestart(src, a, true);
                case "confirm" -> confirm(src);
                case "send" -> send(src, a);
                case "connect" -> connect(src, a);
                case "find" -> find(src, a);
                case "players" -> playersCmd(src, a);
                case "cmd" -> console(src, a);
                case "copy" -> copy(src, a);
                case "maintenance" -> maintenance(src, a);
                case "notify" -> notifyCmd(src, a);
                case "exec" -> exec(src, a);
                default -> err(src, "unknown sub command");
            }
        } catch (RuntimeException e) {
            err(src, "error: " + e.getMessage());
            bridge.log().warn("/cloud {} failed", sub.name(), e);
        }
    }

    private void usage(CommandSource src, CloudTree.Sub sub) {
        say(src, "<gray>Usage:</gray> <white>" + esc(cmd(sub.name() + (sub.usage().isEmpty() ? "" : " " + sub.usage()))) + "</white>");
    }

    private CloudTree.Sub sub(String name) {
        return subs.stream().filter(x -> x.name().equals(name)).findFirst().orElseThrow();
    }

    private void help(CommandSource src) {
        say(src, "<white>craftdeck cloud</white> <gray>– the commands you may use (click to type them):</gray>");
        for (CloudTree.Sub x : subs) {
            if (!CloudTree.allowed(src, x) || x.name().equals("services")) continue;
            String c = cmd(x.name() + (x.usage().isEmpty() ? "" : " "));
            line(src, "<click:suggest_command:'" + c.trim() + (x.usage().isEmpty() ? "" : " ") + "'><hover:show_text:'<gray>" + esc(x.description()) + "</gray>'><aqua>" + esc(cmd(x.name()))
                    + "</aqua> <gray>" + esc(x.usage()) + "</gray></hover></click> <dark_gray>–</dark_gray> <gray>" + esc(x.description()) + "</gray>");
        }
    }

    // ------------------------------------------------------------------ services, tasks, groups

    private void list(CommandSource src, List<String> a) {
        String filter = a.isEmpty() ? null : a.get(0);
        get(src, "/cloud/services").thenAccept(r -> {
            if (!r.ok()) {
                err(src, r.error());
                return;
            }
            List<Map<String, Object>> l = new ArrayList<>(r.list());
            if (filter != null) l.removeIf(m -> !filter.equalsIgnoreCase(str(m.get("group"))) && !filter.equalsIgnoreCase(str(m.get("task"))));
            l.sort(Comparator.comparing((Map<String, Object> m) -> str(m.get("task"))).thenComparing(m -> str(m.get("id"))));
            say(src, "<white>" + l.size() + " services</white>" + (filter == null ? "" : " <gray>in " + esc(filter) + "</gray>")
                    + " <dark_gray>·</dark_gray> <gray>" + proxy.getPlayerCount() + " players online</gray>");
            for (Map<String, Object> m : l) line(src, serviceLine(src, m));
        });
    }

    private String serviceLine(CommandSource src, Map<String, Object> m) {
        String sid = id(str(m.get("id")));
        String state = str(m.get("state"));
        boolean paper = !"velocity".equals(str(m.get("type")));
        int max = num(m.get("maxPlayers"));
        String hover = "<white>" + esc(sid) + "</white>\n<gray>task</gray> " + esc(str(m.get("task"))) + "\n<gray>group</gray> " + esc(str(m.get("group")))
                + "\n<gray>node</gray> " + esc(str(m.get("node"))) + "\n<gray>type</gray> " + esc(str(m.get("type"))) + (Boolean.TRUE.equals(m.get("dynamic")) ? " (dynamic)" : " (static)")
                + "\n<gray>state</gray> " + esc(state) + " <gray>(wanted: " + esc(str(m.get("desired"))) + ")</gray>"
                + "\n<gray>port</gray> " + esc(str(m.get("port")))
                + (m.get("rssMb") != null ? "\n<gray>RAM</gray> " + esc(str(m.get("rssMb"))) + " MB" : "")
                + (m.get("tps") != null ? "\n<gray>TPS</gray> " + esc(str(m.get("tps"))) : "")
                + "\n<gray>up</gray> " + uptime(m.get("uptimeS"))
                + "\n\n<aqua>" + (paper && src instanceof Player ? "Click to join" : "Click for details") + "</aqua>";
        String click = paper && src instanceof Player && "running".equals(state) ? "run_command:'" + cmd("connect " + sid) + "'" : "run_command:'" + cmd("service " + sid) + "'";
        String players = num(m.get("players")) + (max > 0 ? "/" + max : "");
        return "<" + stateColor(state) + ">●</" + stateColor(state) + "> <click:" + click + "><hover:show_text:'" + hover.replace("'", "\\'") + "'><white>" + esc(sid) + "</white></hover></click>"
                + " <gray>" + esc(state) + " · " + players + " players · " + (m.get("rssMb") != null ? esc(str(m.get("rssMb"))) + " MB" : "- MB")
                + " · " + esc(str(m.get("node"))) + " · up " + uptime(m.get("uptimeS")) + "</gray> "
                + suggestBtn("stop", cmd("stop " + sid), "stop " + sid) + " " + suggestBtn("restart", cmd("restart " + sid), "restart " + sid);
    }

    private void service(CommandSource src, List<String> a) {
        if (a.isEmpty()) {
            usage(src, sub("service"));
            return;
        }
        String sid = a.get(0);
        get(src, "/cloud/services").thenCombine(get(src, "/servers/" + sid), (sv, srv) -> {
            Map<String, Object> m = sv.list().stream().filter(x -> sid.equalsIgnoreCase(str(x.get("id")))).findFirst().orElse(null);
            if (!sv.ok()) err(src, sv.error());
            else if (m == null) err(src, "Unknown service " + sid + " – " + cmd("list") + " shows all");
            else showService(src, m, srv.ok() ? srv.map() : Map.of());
            return null;
        });
    }

    private void showService(CommandSource src, Map<String, Object> m, Map<String, Object> srv) {
        String sid = id(str(m.get("id")));
        String state = str(m.get("state"));
        say(src, "<white>" + esc(sid) + "</white> <" + stateColor(state) + ">" + esc(state) + "</" + stateColor(state) + ">"
                + (Boolean.TRUE.equals(m.get("busy")) ? " <yellow>(busy)</yellow>" : ""));
        line(src, "<gray>task</gray> " + esc(str(m.get("task"))) + " <gray>· group</gray> " + esc(str(m.get("group"))) + " <gray>· node</gray> " + esc(str(m.get("node")))
                + " <gray>·</gray> " + esc(str(srv.getOrDefault("type", m.get("type")))) + (Boolean.TRUE.equals(m.get("dynamic")) ? " dynamic" : " static"));
        List<String> ps = new ArrayList<>();
        if (Craftdeck.available()) for (PlayerInfo p : Craftdeck.get().players()) if (sid.equalsIgnoreCase(p.service())) ps.add(p.name());
        int max = num(m.get("maxPlayers"));
        line(src, "<gray>players</gray> " + ps.size() + (max > 0 ? "/" + max : "") + (ps.isEmpty() ? "" : ": <white>" + esc(String.join(", ", ps)) + "</white>"));
        Map<String, Object> stats = srv.get("stats") instanceof Map<?, ?> x ? castMap(x) : Map.of();
        String tps = srv.get("tps") instanceof List<?> t && !t.isEmpty() ? str(t.get(0)) : m.get("tps") != null ? str(m.get("tps")) : "";
        line(src, (tps.isEmpty() ? "" : "<gray>TPS</gray> " + esc(tps) + (srv.get("mspt") != null ? " <gray>(" + esc(str(srv.get("mspt"))) + " ms/tick)</gray>" : "") + " <gray>·</gray> ")
                + "<gray>RAM</gray> " + (stats.get("rssMb") != null ? esc(str(stats.get("rssMb"))) + " MB" : "-")
                + " <gray>· port</gray> " + esc(str(m.get("port"))) + " <gray>· up</gray> " + uptime(stats.getOrDefault("uptimeS", m.get("uptimeS")))
                + (srv.get("version") != null ? " <gray>· version</gray> " + esc(str(srv.get("version"))) : ""));
        String task = str(m.get("task"));
        if (!task.isEmpty()) {
            get(src, "/cloud/tasks/" + task).thenAccept(t -> {
                if (t.ok() && t.map().get("templates") instanceof List<?> tl) line(src, "<gray>templates</gray> " + esc(tl.isEmpty() ? "-" : String.join(", ", tl.stream().map(String::valueOf).toList())));
                serviceButtons(src, m);
            });
        } else serviceButtons(src, m);
    }

    private void serviceButtons(CommandSource src, Map<String, Object> m) {
        String sid = id(str(m.get("id")));
        boolean paper = !"velocity".equals(str(m.get("type")));
        line(src, (paper && src instanceof Player ? runBtn("join", cmd("connect " + sid), "go to " + sid) + " " : "")
                + suggestBtn("send here", cmd("send here " + sid), "move everyone on your server to " + sid) + " "
                + suggestBtn("cmd", cmd("cmd " + sid + " "), "console command") + " "
                + suggestBtn("stop", cmd("stop " + sid), "stop " + sid) + " " + suggestBtn("restart", cmd("restart " + sid), "restart " + sid));
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> castMap(Map<?, ?> m) {
        return (Map<String, Object>) m;
    }

    private void tasks(CommandSource src) {
        get(src, "/cloud").thenAccept(r -> {
            if (!r.ok()) {
                err(src, r.error());
                return;
            }
            List<Map<String, Object>> services = r.map().get("services") instanceof List<?> l ? l.stream().map(x -> castMap((Map<?, ?>) x)).toList() : List.of();
            List<?> ts = r.map().get("tasks") instanceof List<?> l ? l : List.of();
            say(src, "<white>" + ts.size() + " tasks</white>");
            for (Object o : ts) {
                Map<String, Object> t = castMap((Map<?, ?>) o);
                String name = id(str(t.get("name")));
                long running = services.stream().filter(s -> name.equals(str(s.get("task"))) && "running".equals(str(s.get("state")))).count();
                boolean on = !Boolean.FALSE.equals(t.get("enabled"));
                String groups = t.get("groups") instanceof List<?> g ? String.join(", ", g.stream().map(String::valueOf).toList()) : "";
                String hover = "<white>" + esc(name) + "</white>\n<gray>type</gray> " + esc(str(t.get("type"))) + " " + esc(str(t.get("version")))
                        + "\n<gray>memory</gray> " + esc(str(t.get("memory"))) + "\n<gray>groups</gray> " + esc(groups)
                        + "\n<gray>autostart</gray> " + esc(str(t.get("autostart"))) + "\n\n<aqua>Click for details</aqua>";
                line(src, "<click:run_command:'" + cmd("task " + name) + "'><hover:show_text:'" + hover.replace("'", "\\'") + "'><white>" + esc(name) + "</white></hover></click>"
                        + " <gray>" + esc(groups) + " · " + running + " running · min " + num(t.get("minServices")) + " / max " + num(t.get("maxServices")) + "</gray>"
                        + (on ? "" : " <red>disabled</red>") + " " + suggestBtn("start", cmd("start " + name + " 1"), "start one more service"));
            }
        });
    }

    private void task(CommandSource src, List<String> a) {
        if (a.isEmpty()) {
            usage(src, sub("task"));
            return;
        }
        String name = a.get(0);
        if (a.size() == 1) {
            get(src, "/cloud/tasks/" + name).thenAccept(r -> {
                if (!r.ok()) {
                    err(src, r.error());
                    return;
                }
                Map<String, Object> t = r.map();
                say(src, "<white>Task " + esc(str(t.get("name"))) + "</white>" + (Boolean.FALSE.equals(t.get("enabled")) ? " <red>disabled</red>" : ""));
                line(src, "<gray>type</gray> " + esc(str(t.get("type"))) + " " + esc(str(t.get("version"))) + " <gray>· memory</gray> " + esc(str(t.get("memory")))
                        + " <gray>· groups</gray> " + esc(listText(t.get("groups"))) + " <gray>· templates</gray> " + esc(listText(t.get("templates"))));
                line(src, "<gray>services</gray> min " + num(t.get("minServices")) + " / max " + num(t.get("maxServices")) + " <gray>· autostart</gray> " + esc(str(t.get("autostart")))
                        + (t.get("autoscale") instanceof Map<?, ?> as && Boolean.TRUE.equals(as.get("enabled")) ? " <gray>· autoscale</gray> " + esc(str(as.get("playersPerService"))) + " players/service" : ""));
                List<?> sv = t.get("services") instanceof List<?> l ? l : List.of();
                for (Object o : sv) line(src, serviceLine(src, castMap((Map<?, ?>) o)));
                String tn = id(str(t.get("name")));
                line(src, suggestBtn("start", cmd("start " + tn + " 1"), "start one more service") + " " + suggestBtn("min", cmd("task " + tn + " set min "), "minimum services")
                        + " " + suggestBtn("max", cmd("task " + tn + " set max "), "maximum services") + " "
                        + suggestBtn(Boolean.FALSE.equals(t.get("enabled")) ? "enable" : "disable", cmd("task " + tn + (Boolean.FALSE.equals(t.get("enabled")) ? " enable" : " disable")), "switch the task on/off"));
            });
            return;
        }
        String what = a.get(1);
        Map<String, Object> body = new LinkedHashMap<>();
        if (what.equals("enable") || what.equals("disable")) body.put("enabled", what.equals("enable"));
        else if (what.equals("set") && a.size() >= 4 && (a.get(2).equals("min") || a.get(2).equals("max"))) {
            int n;
            try {
                n = Integer.parseInt(a.get(3));
            } catch (NumberFormatException e) {
                err(src, "not a number: " + a.get(3));
                return;
            }
            body.put(a.get(2).equals("min") ? "minServices" : "maxServices", n);
        } else {
            usage(src, sub("task"));
            return;
        }
        change(src, "PUT", "/cloud/tasks/" + name, body, cmd(String.join(" ", a)), name).thenAccept(r -> {
            if (!r.ok()) err(src, r.error());
            else say(src, "<green>Task " + esc(name) + " changed</green> <gray>(min " + num(r.map().get("minServices")) + " / max " + num(r.map().get("maxServices"))
                    + (Boolean.FALSE.equals(r.map().get("enabled")) ? ", disabled" : ", enabled") + ")</gray>");
        });
    }

    private static String listText(Object o) {
        return o instanceof List<?> l && !l.isEmpty() ? String.join(", ", l.stream().map(String::valueOf).toList()) : "-";
    }

    private void groupsCmd(CommandSource src) {
        get(src, "/cloud/groups").thenAccept(r -> {
            if (!r.ok()) {
                err(src, r.error());
                return;
            }
            say(src, "<white>" + r.list().size() + " groups</white>");
            for (Map<String, Object> g : r.list()) {
                String name = str(g.get("name"));
                Optional<GroupInfo> gi = Craftdeck.available() ? Craftdeck.get().group(name) : Optional.empty();
                line(src, "<white>" + esc(name) + "</white> <gray>" + gi.map(x -> x.runningServices() + "/" + x.services() + " running · " + x.players() + " players").orElse("")
                        + "</gray>" + (Boolean.TRUE.equals(g.get("fallback")) ? " <aqua>fallback</aqua>" : "") + (Boolean.TRUE.equals(g.get("maintenance")) ? " <red>maintenance</red>" : "")
                        + " " + runBtn("list", cmd("list " + id(name)), "services of " + name));
            }
        });
    }

    // ------------------------------------------------------------------ start / stop / restart

    private void start(CommandSource src, List<String> a) {
        if (a.isEmpty()) {
            usage(src, sub("start"));
            return;
        }
        String task = a.get(0);
        int count = 1;
        if (a.size() > 1) {
            try {
                count = Integer.parseInt(a.get(1));
            } catch (NumberFormatException e) {
                err(src, "not a number: " + a.get(1));
                return;
            }
        }
        if (count < 1 || count > 10) {
            err(src, "count: 1 to 10");
            return;
        }
        int n = count;
        get(src, "/cloud/tasks/" + task).thenAccept(r -> {
            if (!r.ok()) {
                err(src, r.error());
                return;
            }
            String name = str(r.map().get("name"));
            say(src, "<gray>Starting " + n + " service" + (n == 1 ? "" : "s") + " of</gray> <white>" + esc(name) + "</white><gray>…</gray>");
            launch(src, name, n, cmd("start " + task + " " + n));
        });
    }

    /** Starts the services one after the other (the task limits are checked for each). */
    private void launch(CommandSource src, String task, int left, String command) {
        change(src, "POST", "/cloud/tasks/" + task + "/launch", Map.of(), command, task).thenAccept(r -> {
            if (!r.ok()) {
                err(src, r.error());
                return;
            }
            String job = str(r.map().get("id"));
            follow(src, job, j -> {
                Map<String, Object> res = j.get("result") instanceof Map<?, ?> x ? castMap(x) : Map.of();
                String sid = id(str(res.getOrDefault("id", j.get("target"))));
                say(src, "<green>" + esc(sid) + " is online</green>" + (src instanceof Player ? " " + runBtn("click to join", cmd("connect " + sid), "go to " + sid) : ""));
                if (left > 1) launch(src, task, left - 1, command);
            }, e -> err(src, task + ": " + e));
        });
    }

    private void stopOrRestart(CommandSource src, List<String> a, boolean restart) {
        CloudTree.Sub sub = sub(restart ? "restart" : "stop");
        if (a.isEmpty()) {
            usage(src, sub);
            return;
        }
        String sid = a.get(0);
        boolean noRestart = a.contains("--no-restart");
        Integer warn = null;
        int wi = a.indexOf("--warn");
        if (wi >= 0) {
            try {
                warn = Integer.parseInt(a.get(wi + 1));
            } catch (RuntimeException e) {
                err(src, "--warn <seconds>");
                return;
            }
        }
        Integer warnSeconds = warn;
        String command = cmd(sub.name() + " " + String.join(" ", a));
        get(src, "/cloud/services").thenAccept(r -> {
            if (!r.ok()) {
                err(src, r.error());
                return;
            }
            Map<String, Object> m = r.list().stream().filter(x -> sid.equalsIgnoreCase(str(x.get("id")))).findFirst().orElse(null);
            if (m == null) {
                err(src, "Unknown service " + sid + " – " + cmd("list") + " shows all");
                return;
            }
            String real = str(m.get("id"));
            int players = num(m.get("players"));
            Runnable action = () -> doStop(src, m, restart, noRestart, warnSeconds, command);
            if (players > 0) {
                ask(src, (restart ? "Restart " : "Stop ") + real + " – " + players + " player" + (players == 1 ? " is" : "s are") + " on it (they get the usual warning"
                        + (Boolean.TRUE.equals(m.get("dynamic")) || !restart ? " and are moved to a lobby" : "") + ")", action);
            } else action.run();
        });
    }

    private void doStop(CommandSource src, Map<String, Object> m, boolean restart, boolean noRestart, Integer warn, String command) {
        String sid = str(m.get("id"));
        String task = str(m.get("task"));
        boolean dynamic = Boolean.TRUE.equals(m.get("dynamic"));
        Map<String, Object> body = new LinkedHashMap<>();
        if (warn != null) body.put("warnSeconds", warn);
        if (restart) {
            say(src, "<gray>Restarting</gray> <white>" + esc(sid) + "</white><gray>…</gray>");
            change(src, "POST", "/cloud/services/" + sid + "/restart", body, command, sid).thenAccept(r -> {
                if (!r.ok()) {
                    err(src, r.error());
                    return;
                }
                follow(src, str(r.map().get("id")), j -> {
                    Map<String, Object> res = j.get("result") instanceof Map<?, ?> x ? castMap(x) : Map.of();
                    String nid = id(str(res.get("replacedBy")));
                    String by = nid.equalsIgnoreCase(sid) ? "a fresh " + nid + " from the templates" : nid;
                    if (!nid.isEmpty()) say(src, "<green>" + esc(sid) + " was replaced by " + esc(by) + "</green>" + (src instanceof Player ? " " + runBtn("join", cmd("connect " + nid), "go to " + nid) : ""));
                    else say(src, "<green>" + esc(sid) + " was restarted</green>");
                }, e -> err(src, sid + ": " + e));
            });
            return;
        }
        if (!dynamic) {
            stopNow(src, sid, body, command, " <gray>(it stays stopped until it is started again)</gray>");
            return;
        }
        // dynamic: the task keeps its minimum – a fresh service replaces this one unless --no-restart lowers the minimum
        get(src, "/cloud/tasks/" + task).thenAccept(t -> {
            int min = num(t.map().get("minServices"));
            List<?> sv = t.map().get("services") instanceof List<?> l ? l : List.of();
            long active = sv.stream().filter(o -> "running".equals(str(castMap((Map<?, ?>) o).get("desired")))).count();
            boolean replaced = t.ok() && active - 1 < min;
            if (replaced && noRestart) {
                int newMin = (int) Math.max(0, active - 1);
                change(src, "PUT", "/cloud/tasks/" + task, Map.of("minServices", newMin), command, task).thenAccept(x -> {
                    if (!x.ok()) {
                        err(src, x.error());
                        return;
                    }
                    say(src, "<yellow>minServices of " + esc(task) + " lowered to " + newMin + "</yellow> <gray>(so that no fresh service replaces " + esc(sid) + ")</gray>");
                    stopNow(src, sid, body, command, "");
                });
            } else {
                stopNow(src, sid, body, command, replaced ? " <gray>– a fresh service of " + esc(task) + " starts (min " + min + "; use --no-restart to keep it down)</gray>" : "");
            }
        });
    }

    private void stopNow(CommandSource src, String sid, Map<String, Object> body, String command, String note) {
        say(src, "<gray>Stopping</gray> <white>" + esc(sid) + "</white><gray>…</gray>");
        change(src, "POST", "/cloud/services/" + sid + "/stop", body, command, sid).thenAccept(r -> {
            if (!r.ok()) {
                err(src, r.error());
                return;
            }
            follow(src, str(r.map().get("id")), j -> say(src, "<green>" + esc(sid) + " stopped</green>" + note), e -> err(src, sid + ": " + e));
        });
    }

    private String key(CommandSource src) {
        return src instanceof Player p ? p.getUniqueId().toString() : "console";
    }

    private void ask(CommandSource src, String what, Runnable action) {
        int secs = Math.max(5, s().getInt("command.confirm-seconds", 30));
        pending.put(key(src), new Pending(what, action, System.currentTimeMillis() + secs * 1000L));
        say(src, "<yellow>" + esc(what) + ".</yellow> <gray>Type</gray> " + suggestBtn(cmd("confirm"), cmd("confirm"), "confirm") + " <gray>within " + secs + " s.</gray>");
    }

    private void confirm(CommandSource src) {
        Pending p = pending.remove(key(src));
        if (p == null || p.until() < System.currentTimeMillis()) {
            err(src, "Nothing to confirm (or it timed out).");
            return;
        }
        p.action().run();
    }

    // ------------------------------------------------------------------ players

    /** Players by name, network-wide (local ones first). */
    private Optional<Player> local(String name) {
        return proxy.getPlayer(name);
    }

    private void send(CommandSource src, List<String> a) {
        if (a.size() < 2) {
            usage(src, sub("send"));
            return;
        }
        String who = a.get(0), target = a.get(1);
        String command = cmd("send " + who + " " + target);
        List<Player> list = new ArrayList<>();
        String lw = who.toLowerCase(Locale.ROOT);
        if (lw.equals("all")) list.addAll(proxy.getAllPlayers());
        else if (lw.equals("here")) {
            if (!(src instanceof Player me) || me.getCurrentServer().isEmpty()) {
                err(src, "\"here\" needs a player on a server");
                return;
            }
            String cur = me.getCurrentServer().get().getServerInfo().getName();
            for (Player p : proxy.getAllPlayers()) if (p.getCurrentServer().map(x -> x.getServerInfo().getName().equals(cur)).orElse(false)) list.add(p);
        } else if (lw.startsWith("service:") || lw.startsWith("server:")) {
            String sv = who.substring(who.indexOf(':') + 1);
            for (Player p : proxy.getAllPlayers()) if (p.getCurrentServer().map(x -> x.getServerInfo().getName().equalsIgnoreCase(sv)).orElse(false)) list.add(p);
        } else if (lw.startsWith("group:")) {
            String g = who.substring(6);
            for (Player p : proxy.getAllPlayers()) if (p.getCurrentServer().map(x -> bridge.groupOf(x.getServerInfo().getName()).equalsIgnoreCase(g)).orElse(false)) list.add(p);
        } else {
            Optional<Player> p = local(who);
            if (p.isEmpty()) {
                boolean elsewhere = Craftdeck.available() && Craftdeck.get().players().stream().anyMatch(x -> who.equalsIgnoreCase(x.name()));
                err(src, elsewhere ? who + " is on another proxy – use the panel or " + cmd("exec send <uuid> " + target) : who + " is not online");
                return;
            }
            list.add(p.get());
        }
        if (list.isEmpty()) {
            err(src, "Nobody to send.");
            return;
        }
        String t = target.contains(":") ? target : "service:" + target;
        if (t.startsWith("service:") && proxy.getServer(t.substring(8)).isEmpty()) {
            err(src, "Unknown or offline service " + t.substring(8));
            return;
        }
        AtomicInteger sent = new AtomicInteger(), already = new AtomicInteger(), failed = new AtomicInteger();
        Set<String> reasons = ConcurrentHashMap.newKeySet();
        Set<String> places = ConcurrentHashMap.newKeySet();
        List<CompletableFuture<Void>> all = new ArrayList<>();
        for (Player p : list) {
            Optional<RegisteredServer> rs = bridge.resolve(p, t);
            if (rs.isEmpty()) {
                failed.incrementAndGet();
                reasons.add(t.startsWith("group:") ? "no reachable service in " + t.substring(6) : "target not reachable");
                continue;
            }
            String to = rs.get().getServerInfo().getName();
            if (p.getCurrentServer().map(x -> x.getServerInfo().getName().equals(to)).orElse(false)) {
                already.incrementAndGet();
                continue;
            }
            Optional<Component> deny = CraftdeckProxy.check(p, to, false);
            if (deny.isPresent()) {
                failed.incrementAndGet();
                reasons.add(net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer.plainText().serialize(deny.get()));
                continue;
            }
            all.add(p.createConnectionRequest(rs.get()).connect().thenAccept(res -> {
                if (res.isSuccessful()) {
                    sent.incrementAndGet();
                    places.add(to);
                } else {
                    failed.incrementAndGet();
                    res.getReasonComponent().ifPresent(c -> reasons.add(net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer.plainText().serialize(c)));
                }
            }).exceptionally(ex -> {
                failed.incrementAndGet();
                reasons.add("connection failed");
                return null;
            }));
        }
        CompletableFuture.allOf(all.toArray(CompletableFuture[]::new)).orTimeout(30, TimeUnit.SECONDS).whenComplete((v, ex) -> {
            String msg = "sent " + sent.get() + (places.isEmpty() ? "" : " to " + String.join(", ", new TreeSet<>(places)))
                    + (already.get() > 0 ? ", " + already.get() + " already there" : "") + (failed.get() > 0 ? ", " + failed.get() + " failed" : "");
            say(src, (sent.get() > 0 || failed.get() == 0 ? "<green>" : "<red>") + "Sent " + sent.get() + " player" + (sent.get() == 1 ? "" : "s")
                    + (places.isEmpty() ? "" : " to " + esc(String.join(", ", new TreeSet<>(places)))) + (sent.get() > 0 || failed.get() == 0 ? "</green>" : "</red>")
                    + (already.get() > 0 ? " <gray>(" + already.get() + " already there)</gray>" : "")
                    + (failed.get() > 0 ? " <red>" + failed.get() + " failed: " + esc(String.join("; ", reasons)) + "</red>" : ""));
            auditLocal(src, "send", who + " -> " + target, failed.get() == 0, msg, command);
        });
    }

    private void connect(CommandSource src, List<String> a) {
        if (!(src instanceof Player p)) {
            err(src, "Only players can connect.");
            return;
        }
        if (a.isEmpty()) {
            usage(src, sub("connect"));
            return;
        }
        String t = a.get(0).contains(":") ? a.get(0) : "service:" + a.get(0);
        bridge.connect(p, t);
    }

    private void find(CommandSource src, List<String> a) {
        if (a.isEmpty()) {
            usage(src, sub("find"));
            return;
        }
        String name = a.get(0);
        Optional<Player> lp = local(name);
        String service = lp.flatMap(Player::getCurrentServer).map(x -> x.getServerInfo().getName()).orElse(null);
        String realName = lp.map(Player::getUsername).orElse(name);
        String proxyName = "this proxy";
        long since = 0;
        if (Craftdeck.available()) {
            for (PlayerInfo pi : Craftdeck.get().players()) {
                if (!name.equalsIgnoreCase(pi.name())) continue;
                realName = pi.name();
                if (service == null) service = pi.service();
                proxyName = pi.proxy();
                since = pi.since();
            }
        }
        if (service == null) {
            err(src, name + " is not online");
            return;
        }
        String rn = id(realName);
        say(src, "<white>" + esc(rn) + "</white> <gray>is on</gray> <white>" + esc(service) + "</white> <gray>(" + esc(proxyName)
                + (since > 0 ? ", since " + uptime((System.currentTimeMillis() - since) / 1000) + " ago" : "") + ")</gray> "
                + suggestBtn("send", cmd("send " + rn + " "), "move " + rn) + (src instanceof Player ? " " + runBtn("join", cmd("connect " + id(service)), "go there yourself") : ""));
    }

    private void playersCmd(CommandSource src, List<String> a) {
        String only = a.isEmpty() ? null : a.get(0);
        Map<String, List<String>> by = new java.util.TreeMap<>();
        Set<String> seen = new HashSet<>();
        for (Player p : proxy.getAllPlayers()) {
            String sv = p.getCurrentServer().map(x -> x.getServerInfo().getName()).orElse("(connecting)");
            by.computeIfAbsent(sv, k -> new ArrayList<>()).add(p.getUsername());
            seen.add(p.getUsername().toLowerCase(Locale.ROOT));
        }
        if (Craftdeck.available()) for (PlayerInfo pi : Craftdeck.get().players()) {
            if (pi.name() == null || seen.contains(pi.name().toLowerCase(Locale.ROOT))) continue;
            by.computeIfAbsent(pi.service() == null || pi.service().isEmpty() ? "(unknown)" : pi.service(), k -> new ArrayList<>()).add(pi.name());
        }
        if (only != null) by.keySet().removeIf(k -> !k.equalsIgnoreCase(only));
        int total = by.values().stream().mapToInt(List::size).sum();
        say(src, "<white>" + total + " player" + (total == 1 ? "" : "s") + "</white>" + (only == null ? "" : " <gray>on " + esc(only) + "</gray>"));
        for (Map.Entry<String, List<String>> e : by.entrySet()) {
            List<String> names = new ArrayList<>(e.getValue());
            names.sort(String.CASE_INSENSITIVE_ORDER);
            StringBuilder b = new StringBuilder();
            for (String n : names) {
                if (b.length() > 0) b.append("<gray>, </gray>");
                b.append("<click:suggest_command:'").append(cmd("send " + id(n) + " ")).append("'><hover:show_text:'<gray>move ").append(esc(id(n))).append("</gray>'><white>")
                        .append(esc(n)).append("</white></hover></click>");
            }
            line(src, "<aqua>" + esc(e.getKey()) + "</aqua> <gray>(" + names.size() + "):</gray> " + b);
        }
    }

    // ------------------------------------------------------------------ console, templates

    private void console(CommandSource src, List<String> a) {
        if (a.size() < 2) {
            usage(src, sub("cmd"));
            return;
        }
        String sid = a.get(0);
        String command = String.join(" ", a.subList(1, a.size()));
        if (command.startsWith("/")) command = command.substring(1);
        String c = command;
        change(src, "POST", "/servers/" + sid + "/command", Map.of("command", c), cmd("cmd " + sid + " " + c), sid).thenAccept(r -> {
            if (!r.ok()) {
                err(src, r.error());
                return;
            }
            Object out = r.map().get("output");
            if (out == null) {
                say(src, "<green>Sent to the console of " + esc(sid) + "</green> <gray>(no output for this server type)</gray>");
                return;
            }
            say(src, "<gray>" + esc(sid) + " ›</gray> <white>" + esc(c) + "</white>");
            output(src, str(out), 15, 1500);
        });
    }

    /** Prints text output, shortened to some lines/characters. */
    private void output(CommandSource src, String text, int maxLines, int maxChars) {
        String t = text.replaceAll("§.", "").replace("\r", "").strip();
        if (t.isEmpty()) {
            line(src, "<gray>(no output)</gray>");
            return;
        }
        String[] lines = t.split("\n");
        int chars = 0, shown = 0;
        for (String l : lines) {
            if (shown >= maxLines || chars + l.length() > maxChars) break;
            line(src, "<gray>" + esc(l) + "</gray>");
            chars += l.length();
            shown++;
        }
        if (shown < lines.length) line(src, "<dark_gray>… " + (lines.length - shown) + " more line" + (lines.length - shown == 1 ? "" : "s") + " (see the panel)</dark_gray>");
    }

    private void copy(CommandSource src, List<String> a) {
        if (a.isEmpty()) {
            usage(src, sub("copy"));
            return;
        }
        String sid = a.get(0);
        get(src, "/cloud/services").thenAccept(r -> {
            Map<String, Object> m = r.list().stream().filter(x -> sid.equalsIgnoreCase(str(x.get("id")))).findFirst().orElse(null);
            if (!r.ok() || m == null) {
                err(src, r.ok() ? "Unknown service " + sid : r.error());
                return;
            }
            String real = str(m.get("id"));
            if (a.size() > 1) {
                ask(src, "Copy " + real + " into the template " + a.get(1) + " (files there are overwritten)", () -> doCopy(src, real, a.get(1)));
                return;
            }
            get(src, "/cloud/tasks/" + str(m.get("task"))).thenAccept(t -> {
                List<?> tl = t.map().get("templates") instanceof List<?> l ? l : List.of();
                if (tl.isEmpty()) {
                    err(src, "The task has no template – name one: " + cmd("copy " + real + " <group/template>"));
                    return;
                }
                String tpl = String.valueOf(tl.get(0));
                ask(src, "Copy " + real + " into the template " + tpl + " (files there are overwritten)", () -> doCopy(src, real, tpl));
            });
        });
    }

    private void doCopy(CommandSource src, String sid, String template) {
        change(src, "POST", "/cloud/services/" + sid + "/copy-to-template", Map.of("template", template), cmd("copy " + sid + " " + template), sid).thenAccept(r -> {
            if (!r.ok()) {
                err(src, r.error());
                return;
            }
            follow(src, str(r.map().get("id")), j -> say(src, "<green>" + esc(sid) + " copied into " + esc(template) + "</green>"), e -> err(src, e));
        });
    }

    // ------------------------------------------------------------------ maintenance

    private void maintenance(CommandSource src, List<String> a) {
        if (a.isEmpty()) {
            get(src, "/cloud").thenCombine(get(src, "/modules/bridge"), (c, b) -> {
                if (!c.ok()) {
                    err(src, c.error());
                    return null;
                }
                Map<String, Object> cm = c.map();
                List<String> groups = new ArrayList<>(), tasks = new ArrayList<>();
                if (cm.get("groups") instanceof List<?> l) for (Object o : l) if (Boolean.TRUE.equals(castMap((Map<?, ?>) o).get("maintenance"))) groups.add(str(castMap((Map<?, ?>) o).get("name")));
                if (cm.get("tasks") instanceof List<?> l) for (Object o : l) if (Boolean.TRUE.equals(castMap((Map<?, ?>) o).get("maintenance"))) tasks.add(str(castMap((Map<?, ?>) o).get("name")));
                boolean net = Boolean.TRUE.equals(cm.get("maintenance"));
                say(src, "<white>Maintenance</white> <gray>network:</gray> " + (net ? "<red>on</red>" : "<green>off</green>")
                        + (groups.isEmpty() ? "" : " <gray>· groups:</gray> <red>" + esc(String.join(", ", groups)) + "</red>")
                        + (tasks.isEmpty() ? "" : " <gray>· tasks:</gray> <red>" + esc(String.join(", ", tasks)) + "</red>"));
                line(src, "<gray>bypass list:</gray> " + esc(String.join(", ", bypassList(b))) + " <gray>· bypass permission:</gray> " + esc(s().getString("maintenance.bypass-permission", "")));
                line(src, suggestBtn(net ? "off" : "on", cmd("maintenance " + (net ? "off" : "on")), "network maintenance") + " " + suggestBtn("bypass add", cmd("maintenance bypass add "), "add a player"));
                return null;
            });
            return;
        }
        String w = a.get(0);
        if (w.equals("bypass")) {
            bypass(src, a);
            return;
        }
        if (!w.equals("on") && !w.equals("off")) {
            usage(src, sub("maintenance"));
            return;
        }
        boolean on = w.equals("on");
        String scope = a.size() > 1 ? a.get(1) : "";
        String command = cmd("maintenance " + String.join(" ", a));
        CompletableFuture<R> f;
        String what;
        if (scope.isEmpty()) {
            f = change(src, "PUT", "/cloud/maintenance", Map.of("enabled", on), command, "network");
            what = "the network";
        } else if (scope.startsWith("group:")) {
            f = change(src, "PUT", "/cloud/groups/" + scope.substring(6), Map.of("maintenance", on), command, scope);
            what = "group " + scope.substring(6);
        } else if (scope.startsWith("task:")) {
            f = change(src, "PUT", "/cloud/tasks/" + scope.substring(5), Map.of("maintenance", on), command, scope);
            what = "task " + scope.substring(5);
        } else {
            usage(src, sub("maintenance"));
            return;
        }
        f.thenAccept(r -> {
            if (!r.ok()) err(src, r.error());
            else say(src, (on ? "<red>Maintenance on</red>" : "<green>Maintenance off</green>") + " <gray>for " + esc(what)
                    + (on ? " – players who are online stay; new joins need the bypass permission or the bypass list" : "") + "</gray>");
        });
    }

    @SuppressWarnings("unchecked")
    private List<String> bypassList(R module) {
        Object v = module.map().get("values") instanceof Map<?, ?> vals && vals.get("network") instanceof Map<?, ?> net ? net.get("maintenance.bypass-players") : null;
        return v instanceof List<?> l ? new ArrayList<>(l.stream().map(String::valueOf).toList()) : new ArrayList<>(s().getStringList("maintenance.bypass-players"));
    }

    private void bypass(CommandSource src, List<String> a) {
        String op = a.size() > 1 ? a.get(1) : "list";
        get(src, "/modules/bridge").thenAccept(b -> {
            if (!b.ok()) {
                err(src, b.error());
                return;
            }
            List<String> l = bypassList(b);
            if (op.equals("list")) {
                say(src, "<white>Maintenance bypass list</white> <gray>(" + l.size() + "):</gray> " + esc(l.isEmpty() ? "-" : String.join(", ", l)));
                return;
            }
            if (a.size() < 3 || (!op.equals("add") && !op.equals("remove"))) {
                usage(src, sub("maintenance"));
                return;
            }
            String name = a.get(2);
            if (!name.matches("[A-Za-z0-9_]{1,16}|[0-9a-fA-F-]{36}")) {
                err(src, "player name or UUID");
                return;
            }
            boolean has = l.stream().anyMatch(x -> x.equalsIgnoreCase(name));
            if (op.equals("add") && has || op.equals("remove") && !has) {
                say(src, "<gray>" + esc(name) + (has ? " is already on the list" : " is not on the list") + "</gray>");
                return;
            }
            if (op.equals("add")) l.add(name);
            else l.removeIf(x -> x.equalsIgnoreCase(name));
            Map<String, Object> vals = new LinkedHashMap<>();
            vals.put("maintenance.bypass-players", l);
            change(src, "PUT", "/modules/bridge/settings", Map.of("scope", "network", "scopeId", "", "values", vals), cmd("maintenance bypass " + op + " " + name), name).thenAccept(r -> {
                if (!r.ok()) err(src, r.error());
                else say(src, "<green>" + esc(name) + (op.equals("add") ? " added to" : " removed from") + " the maintenance bypass list</green>");
            });
        });
    }

    // ------------------------------------------------------------------ notifications

    private void notifyCmd(CommandSource src, List<String> a) {
        if (!(src instanceof Player p)) {
            err(src, "Notifications are for players (the console has the proxy log).");
            return;
        }
        if (!s().getBool("command.notify", true)) {
            err(src, "Notifications are switched off for the network (bridge setting command.notify).");
            return;
        }
        if (a.isEmpty()) {
            say(src, "<gray>Notifications are</gray> " + (notifyOff.contains(p.getUniqueId()) ? "<red>off</red>" : "<green>on</green>") + " " + suggestBtn("toggle",
                    cmd("notify " + (notifyOff.contains(p.getUniqueId()) ? "on" : "off")), "switch"));
            return;
        }
        boolean on = a.get(0).equals("on");
        if (on) notifyOff.remove(p.getUniqueId());
        else notifyOff.add(p.getUniqueId());
        saveNotify();
        say(src, "<gray>Notifications</gray> " + (on ? "<green>on</green>" : "<red>off</red>"));
    }

    private void saveNotify() {
        try {
            Files.createDirectories(notifyFile.getParent());
            Files.writeString(notifyFile, GSON.toJson(notifyOff.stream().map(UUID::toString).toList()));
        } catch (Exception e) {
            bridge.log().warn("notify-off.json not written: {}", e.toString());
        }
    }

    private void notifyEvent(NetworkEvent ev) {
        if (!s().getBool("command.notify", true)) return;
        String sid = id(str(ev.data().get("service")));
        if (sid.isEmpty()) return;
        String task = str(ev.data().get("task"));
        String text = switch (ev.type()) {
            case "service.starting" -> "<yellow>" + esc(sid) + " is starting</yellow>" + (task.isEmpty() ? "" : " <gray>(" + esc(task) + ")</gray>");
            case "service.online" -> "<green>" + esc(sid) + " is online</green> %JOIN%";
            case "service.stopped" -> "<gray>" + esc(sid) + " stopped</gray>";
            case "service.crashed" -> "<red>" + esc(sid) + " crashed</red> <gray>(" + (Boolean.TRUE.equals(ev.data().get("restart")) ? "restarting / replaced" : "not restarted") + ")</gray>";
            default -> null;
        };
        if (text == null) return;
        String perm = CloudTree.PERM + ".notify";
        boolean paper = Craftdeck.available() && Craftdeck.get().service(sid).map(x -> !"velocity".equals(x.type())).orElse(true);
        for (Player p : proxy.getAllPlayers()) {
            if (notifyOff.contains(p.getUniqueId()) || !p.hasPermission(CloudTree.PERM) || !p.hasPermission(perm)) continue;
            String t = text.replace("%JOIN%", paper ? runBtn("join", cmd("connect " + sid), "go to " + sid) : "");
            p.sendMessage(mm.deserialize(prefix() + t));
        }
    }

    // ------------------------------------------------------------------ exec

    private void exec(CommandSource src, List<String> a) {
        if (a.isEmpty()) {
            usage(src, sub("exec"));
            return;
        }
        int timeout = Math.max(5, Math.min(300, s().getInt("command.exec-timeout-seconds", 60)));
        say(src, "<gray>craftdeck " + esc(String.join(" ", a)) + " …</gray>");
        Map<String, Object> b = new LinkedHashMap<>();
        b.put("op", "exec");
        b.put("args", a);
        b.put("timeoutSeconds", timeout);
        b.put("command", cmd("exec " + String.join(" ", a)));
        call(src, b, timeout + 10).thenAccept(r -> {
            if (!r.ok()) {
                err(src, r.error());
                return;
            }
            Map<String, Object> m = r.map();
            output(src, str(m.get("output")), 20, 2000);
            if (Boolean.TRUE.equals(m.get("timedOut"))) err(src, "timed out after " + timeout + " s (a started job keeps running – see the panel)");
            else if (!Boolean.TRUE.equals(m.get("ok"))) err(src, "exit code " + str(m.get("code")));
        });
    }

    /** All names, for the docs and tests. */
    List<String> names() {
        return List.copyOf(new LinkedHashSet<>(names));
    }
}
