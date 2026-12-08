package dev.craftdeck.sdk.internal;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import com.google.gson.reflect.TypeToken;
import dev.craftdeck.sdk.Craftdeck;
import dev.craftdeck.sdk.GroupInfo;
import dev.craftdeck.sdk.KeyValueStore;
import dev.craftdeck.sdk.Module;
import dev.craftdeck.sdk.NetworkEvent;
import dev.craftdeck.sdk.PlayerInfo;
import dev.craftdeck.sdk.Scope;
import dev.craftdeck.sdk.ServiceInfo;
import dev.craftdeck.sdk.settings.Field;
import dev.craftdeck.sdk.settings.Section;
import dev.craftdeck.sdk.settings.Settings;
import dev.craftdeck.sdk.settings.SettingsSchema;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.lang.reflect.Type;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.function.BiConsumer;
import java.util.function.Consumer;
import java.util.function.Function;
import java.util.function.Supplier;
import java.util.logging.Level;

/**
 * SDK implementation shared by the bridge plugins: talks to the craftdeck node over HTTP (requests) and a
 * server-sent event stream (pushes), keeps a cache on disk so plugins keep working while the node is down.
 * Connection data comes from {@code .craftdeck/service.json} in the server folder (written by the node, mode 600).
 */
public final class SdkRuntime implements Craftdeck {
    private static final Type MAP = new TypeToken<Map<String, Object>>() { }.getType();

    private final Platform platform;
    private final Gson gson = new GsonBuilder().serializeNulls().create();
    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3)).build();
    private final ScheduledExecutorService exec = Executors.newScheduledThreadPool(2, r -> {
        Thread t = new Thread(r, "craftdeck-sdk");
        t.setDaemon(true);
        return t;
    });
    // admin requests of the proxy (/cloud) may take a while (exec, jobs) – own threads, never the stream threads
    private final java.util.concurrent.ExecutorService adminExec = Executors.newFixedThreadPool(4, r -> {
        Thread t = new Thread(r, "craftdeck-admin");
        t.setDaemon(true);
        return t;
    });
    // requests of the node ("perms.*", "player.send" …) and their answers: an own thread, so a request never holds up the
    // stream, the status push or a post that is waiting for the node, and its answer is never queued behind them. One
    // thread: handlers run one after another as before (perms changes in order); one that waits for something
    // (player.send) is async and does not hold it.
    private final java.util.concurrent.ExecutorService requestExec = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "craftdeck-request");
        t.setDaemon(true);
        return t;
    });
    private final String api, token;
    private volatile String serviceName, task;
    private volatile List<String> groups = List.of();
    private volatile boolean connected, stopped;
    private volatile Map<String, ServiceInfo> services = Map.of();
    private volatile Map<String, GroupInfo> groupInfos = Map.of();
    private volatile Map<UUID, PlayerInfo> players = Map.of();
    private volatile boolean maintenance;
    private final Map<String, Map<String, Object>> kv = new ConcurrentHashMap<>(); // "scope:id" -> values
    private final Map<String, List<BiConsumer<String, Object>>> kvWatch = new ConcurrentHashMap<>();
    private final Map<String, List<Consumer<NetworkEvent>>> listeners = new ConcurrentHashMap<>();
    private final Map<String, ModuleImpl> modules = new ConcurrentHashMap<>();
    private final Map<String, Supplier<String>> localPlaceholders = new ConcurrentHashMap<>();
    private volatile Map<String, String> remotePlaceholders = Map.of();
    private final Map<String, Function<Map<String, Object>, CompletableFuture<Map<String, Object>>>> requestHandlers = new ConcurrentHashMap<>();
    private static final java.util.regex.Pattern PLACEHOLDER = java.util.regex.Pattern.compile("[a-z0-9_]{1,48}");
    private volatile InputStream stream;

    public SdkRuntime(Platform platform) throws IOException {
        this.platform = platform;
        Path f = Path.of(".craftdeck", "service.json");
        Map<String, Object> conf = Files.exists(f) ? gson.fromJson(Files.readString(f), MAP) : Map.of();
        String a = env("CRAFTDECK_API", str(conf.get("api")));
        this.api = a == null || a.isBlank() ? "http://127.0.0.1:8420" : a.replaceAll("/+$", "");
        this.token = env("CRAFTDECK_SERVICE_TOKEN", str(conf.get("token")));
        this.serviceName = env("CRAFTDECK_SERVICE", str(conf.get("service")));
        this.task = env("CRAFTDECK_TASK", str(conf.get("task")));
        Object g = conf.get("groups");
        if (g instanceof List<?> l) groups = l.stream().map(String::valueOf).toList();
        if (serviceName == null || serviceName.isBlank()) serviceName = "unknown";
        loadCache();
    }

    private static String env(String k, String def) {
        String v = System.getenv(k);
        return v == null || v.isBlank() ? def : v;
    }

    private static String str(Object o) {
        return o == null ? null : String.valueOf(o);
    }

    public boolean configured() {
        return token != null && !token.isBlank();
    }

    /** Starts the connection loop. */
    public void start() {
        Craftdeck.Holder.set(this);
        if (!configured()) {
            platform.logger().warning("No .craftdeck/service.json (or CRAFTDECK_SERVICE_TOKEN) – this server is not managed by a craftdeck node; the SDK works with cached/default values only");
            return;
        }
        exec.execute(this::streamLoop);
        exec.scheduleAtFixedRate(this::pushStatus, 3, 5, TimeUnit.SECONDS);
    }

    public void stop() {
        stopped = true;
        try {
            if (stream != null) stream.close();
        } catch (IOException ignored) {
            // closing
        }
        if (configured()) {
            try {
                post("/sdk/bye", Map.of(), 2);
            } catch (Exception ignored) {
                // node down
            }
        }
        exec.shutdownNow();
        adminExec.shutdownNow();
        requestExec.shutdownNow();
        saveCache();
        Craftdeck.Holder.set(null);
    }

    // ------------------------------------------------------------------ HTTP

    private HttpRequest.Builder req(String path) {
        return HttpRequest.newBuilder(URI.create(api + "/api/v1" + path))
                .header("authorization", "Bearer " + token)
                .header("x-craftdeck-client", "sdk");
    }

    Map<String, Object> post(String path, Object body, int timeoutSeconds) throws IOException, InterruptedException {
        HttpRequest r = req(path).timeout(Duration.ofSeconds(timeoutSeconds)).header("content-type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(gson.toJson(body))).build();
        HttpResponse<String> res = http.send(r, HttpResponse.BodyHandlers.ofString());
        if (res.statusCode() >= 300) throw new IOException("node: HTTP " + res.statusCode() + " " + res.body());
        String b = res.body();
        return b == null || b.isBlank() || !b.trim().startsWith("{") ? Map.of() : gson.fromJson(b, MAP);
    }

    private CompletableFuture<Map<String, Object>> postAsync(String path, Object body) {
        return CompletableFuture.supplyAsync(() -> {
            try {
                return post(path, body, 10);
            } catch (Exception e) {
                throw new RuntimeException(e);
            }
        }, exec);
    }

    // ------------------------------------------------------------------ event stream

    private void streamLoop() {
        int backoff = 1;
        while (!stopped) {
            try {
                Map<String, Object> hello = post("/sdk/hello", Map.of("platform", platform.platform(), "modules", moduleDescriptors()), 5);
                applyHello(hello);
                HttpRequest r = req("/sdk/stream").header("accept", "text/event-stream").GET().build();
                HttpResponse<InputStream> res = http.send(r, HttpResponse.BodyHandlers.ofInputStream());
                if (res.statusCode() != 200) throw new IOException("stream: HTTP " + res.statusCode());
                stream = res.body();
                if (!connected) platform.logger().info("Connected to the craftdeck node " + api + " as " + serviceName);
                connected = true;
                backoff = 1;
                // modules registered while the connection was being set up: (re)send them all
                for (ModuleImpl m : modules.values()) registerModule(m);
                try (BufferedReader in = new BufferedReader(new InputStreamReader(stream, StandardCharsets.UTF_8))) {
                    String line, event = "message";
                    StringBuilder data = new StringBuilder();
                    while ((line = in.readLine()) != null && !stopped) {
                        if (line.isEmpty()) {
                            if (data.length() > 0) dispatch(event, data.toString());
                            event = "message";
                            data.setLength(0);
                        } else if (line.startsWith("event:")) event = line.substring(6).trim();
                        else if (line.startsWith("data:")) data.append(line.substring(5).trim());
                    }
                }
                throw new IOException("stream closed");
            } catch (Exception e) {
                if (stopped) return;
                if (connected) platform.logger().warning("Connection to the craftdeck node lost (" + e.getMessage() + ") – using cached data, retrying");
                connected = false;
                saveCache();
                try {
                    Thread.sleep(backoff * 1000L);
                } catch (InterruptedException ie) {
                    return;
                }
                backoff = Math.min(15, backoff * 2);
            }
        }
    }

    @SuppressWarnings("unchecked")
    private void applyHello(Map<String, Object> h) {
        if (h.get("service") instanceof Map<?, ?> s) {
            serviceName = str(((Map<String, Object>) s).get("name"));
            task = str(((Map<String, Object>) s).get("task"));
            Object g = ((Map<String, Object>) s).get("groups");
            if (g instanceof List<?> l) groups = l.stream().map(String::valueOf).toList();
        }
        if (h.get("network") instanceof Map<?, ?> n) applyNetwork((Map<String, Object>) n);
        if (h.get("kv") instanceof Map<?, ?> k) {
            for (Map.Entry<?, ?> e : k.entrySet()) {
                if (e.getValue() instanceof Map<?, ?> vals) kv.put(String.valueOf(e.getKey()), new ConcurrentHashMap<>((Map<String, Object>) vals));
            }
        }
        if (h.get("settings") instanceof Map<?, ?> st) {
            for (Map.Entry<?, ?> e : st.entrySet()) {
                ModuleImpl m = modules.get(String.valueOf(e.getKey()));
                if (m != null && e.getValue() instanceof Map<?, ?> vals) m.applyValues((Map<String, Object>) vals);
            }
        }
        saveCache();
    }

    @SuppressWarnings("unchecked")
    private void dispatch(String event, String json) {
        Map<String, Object> d;
        try {
            d = gson.fromJson(json, MAP);
        } catch (RuntimeException e) {
            return;
        }
        if (d == null) return;
        switch (event) {
            case "network" -> applyNetwork(d);
            case "settings" -> {
                ModuleImpl m = modules.get(str(d.get("module")));
                if (m != null && d.get("values") instanceof Map<?, ?> v) m.applyValues((Map<String, Object>) v);
            }
            case "action" -> {
                ModuleImpl m = modules.get(str(d.get("module")));
                String id = str(d.get("request"));
                if (m == null) return;
                m.runAction(str(d.get("action")), d.get("params") instanceof Map<?, ?> p ? (Map<String, Object>) p : Map.of(), id);
            }
            case "kv" -> {
                String k = str(d.get("scope")) + ":" + str(d.get("scopeId"));
                String key = str(d.get("key"));
                Object v = d.get("value");
                Map<String, Object> m = kv.computeIfAbsent(k, x -> new ConcurrentHashMap<>());
                if (v == null) m.remove(key);
                else m.put(key, v);
                List<BiConsumer<String, Object>> ls = kvWatch.get(k + "|" + key);
                if (ls != null) for (BiConsumer<String, Object> l : ls) platform.runMain(() -> l.accept(key, v));
            }
            case "event" -> {
                NetworkEvent ev = new NetworkEvent(str(d.get("type")), d.get("time") instanceof Number n ? n.longValue() : System.currentTimeMillis(),
                        d.get("data") instanceof Map<?, ?> m ? (Map<String, Object>) m : Map.of());
                fire(ev.type(), ev);
                fire("*", ev);
            }
            case "channel" -> {
                NetworkEvent ev = new NetworkEvent("channel:" + str(d.get("channel")), System.currentTimeMillis(),
                        d.get("data") instanceof Map<?, ?> m ? (Map<String, Object>) m : Map.of());
                fire(ev.type(), ev);
            }
            case "request" -> handleRequest(str(d.get("request")), str(d.get("op")), d.get("params") instanceof Map<?, ?> p ? (Map<String, Object>) p : Map.of());
            case "ping" -> { /* keep-alive */ }
            default -> platform.runMain(() -> platform.onPlatformEvent(event, d));
        }
    }

    /**
     * Internal (bridges only): handles a request of the node ("op") and answers it. The handler runs on the request
     * thread of the SDK (one request after another), not on the main thread; it returns {ok, message, data}.
     */
    public void handle(String op, Function<Map<String, Object>, Map<String, Object>> handler) {
        requestHandlers.put(op, params -> CompletableFuture.completedFuture(handler.apply(params)));
    }

    /**
     * Internal (bridges only): like {@link #handle}, for a handler that waits for something (a connection, a backend):
     * it returns at once and completes the future with {ok, message, data} later, without holding the request thread.
     */
    public void handleAsync(String op, Function<Map<String, Object>, CompletableFuture<Map<String, Object>>> handler) {
        requestHandlers.put(op, handler);
    }

    private void handleRequest(String id, String op, Map<String, Object> params) {
        if (id == null) return;
        requestExec.execute(() -> {
            Function<Map<String, Object>, CompletableFuture<Map<String, Object>>> h = requestHandlers.get(op);
            CompletableFuture<Map<String, Object>> f;
            try {
                f = h == null ? CompletableFuture.completedFuture(Map.of("ok", false, "message", "unsupported here: " + op)) : h.apply(params);
            } catch (RuntimeException e) {
                f = CompletableFuture.failedFuture(e);
            }
            if (f == null) f = CompletableFuture.completedFuture(Map.of());
            f.whenCompleteAsync((r, e) -> answer(id, r, e), requestExec);
        });
    }

    /** Posts the answer to a request of the node (on the request thread, never queued behind other posts). */
    private void answer(String id, Map<String, Object> r, Throwable e) {
        Map<String, Object> body = new LinkedHashMap<>();
        if (e != null) {
            Throwable c = e instanceof java.util.concurrent.CompletionException && e.getCause() != null ? e.getCause() : e;
            body.put("ok", false);
            body.put("message", "error: " + c.getMessage());
        } else if (r != null) body.putAll(r);
        body.putIfAbsent("ok", true);
        body.putIfAbsent("message", "");
        body.putIfAbsent("data", Map.of());
        try {
            post("/sdk/actions/" + id, body, 10);
        } catch (Exception ignored) {
            // node gone: it answers the request itself after its timeout
        }
    }

    @Override
    public void placeholder(String name, Supplier<String> value) {
        if (name == null || !PLACEHOLDER.matcher(name).matches()) throw new IllegalArgumentException("placeholder name: a-z, 0-9, _ (max 48)");
        if (value == null) localPlaceholders.remove(name);
        else localPlaceholders.put(name, value);
    }

    @Override
    public String placeholderValue(String name) {
        Supplier<String> s = localPlaceholders.get(name);
        if (s != null) {
            try {
                String v = s.get();
                return v == null ? "" : v;
            } catch (RuntimeException e) {
                return "";
            }
        }
        return remotePlaceholders.getOrDefault(name, "");
    }

    @Override
    public Map<String, String> placeholders() {
        Map<String, String> out = new LinkedHashMap<>(remotePlaceholders);
        for (String k : localPlaceholders.keySet()) out.put(k, placeholderValue(k));
        return out;
    }

    private Map<String, String> evaluateLocalPlaceholders() {
        Map<String, String> out = new LinkedHashMap<>();
        for (String k : localPlaceholders.keySet()) {
            String v = placeholderValue(k);
            out.put(k, v.length() > 256 ? v.substring(0, 256) : v);
        }
        return out;
    }

    private void fire(String type, NetworkEvent ev) {
        List<Consumer<NetworkEvent>> ls = listeners.get(type);
        if (ls != null) for (Consumer<NetworkEvent> l : ls) platform.runMain(() -> l.accept(ev));
    }

    @SuppressWarnings("unchecked")
    private void applyNetwork(Map<String, Object> n) {
        Map<String, ServiceInfo> sv = new LinkedHashMap<>();
        if (n.get("services") instanceof List<?> l) {
            for (Object o : l) {
                if (!(o instanceof Map<?, ?> m0)) continue;
                Map<String, Object> m = (Map<String, Object>) m0;
                List<String> gs = m.get("groups") instanceof List<?> gl ? gl.stream().map(String::valueOf).toList() : List.of();
                String type = str(m.get("type"));
                // nodes before craftdeck 0.6 send no "proxied": then only Paper services were behind the proxy
                boolean proxied = m.get("proxied") instanceof Boolean b ? b : "paper".equals(type);
                ServiceInfo s = new ServiceInfo(str(m.get("name")), str(m.get("task")), gs, str(m.get("node")), str(m.get("host")),
                        num(m.get("port")), type, Boolean.TRUE.equals(m.get("dynamic")), str(m.get("state")),
                        num(m.get("players")), num(m.get("maxPlayers")), Boolean.TRUE.equals(m.get("maintenance")), proxied);
                sv.put(s.name(), s);
            }
        }
        Map<String, GroupInfo> gr = new LinkedHashMap<>();
        if (n.get("groups") instanceof List<?> l) {
            for (Object o : l) {
                if (!(o instanceof Map<?, ?> m0)) continue;
                Map<String, Object> m = (Map<String, Object>) m0;
                GroupInfo g = new GroupInfo(str(m.get("name")), Boolean.TRUE.equals(m.get("fallback")), num(m.get("services")), num(m.get("running")), num(m.get("players")), Boolean.TRUE.equals(m.get("maintenance")));
                gr.put(g.name(), g);
            }
        }
        Map<UUID, PlayerInfo> pl = new LinkedHashMap<>();
        if (n.get("players") instanceof List<?> l) {
            for (Object o : l) {
                if (!(o instanceof Map<?, ?> m0)) continue;
                Map<String, Object> m = (Map<String, Object>) m0;
                try {
                    UUID u = UUID.fromString(str(m.get("uuid")));
                    pl.put(u, new PlayerInfo(u, str(m.get("name")), str(m.get("service")), str(m.get("proxy")), (long) num(m.get("since"))));
                } catch (RuntimeException ignored) {
                    // bad uuid
                }
            }
        }
        if (n.get("placeholders") instanceof Map<?, ?> ph) {
            Map<String, String> m = new LinkedHashMap<>();
            for (Map.Entry<?, ?> e : ph.entrySet()) m.put(String.valueOf(e.getKey()), String.valueOf(e.getValue()));
            remotePlaceholders = m;
        }
        services = sv;
        groupInfos = gr;
        maintenance = Boolean.TRUE.equals(n.get("maintenance"));
        players = pl;
        fire("network", new NetworkEvent("network", System.currentTimeMillis(), Map.of()));
    }

    private static int num(Object o) {
        return o instanceof Number n ? n.intValue() : 0;
    }

    private void pushStatus() {
        if (!connected) return;
        CompletableFuture<Map<String, Object>> statuses = new CompletableFuture<>();
        platform.runMain(() -> {
            Map<String, Object> out = new LinkedHashMap<>();
            for (ModuleImpl m : modules.values()) {
                if (m.status == null) continue;
                try {
                    Module.Status st = m.status.get();
                    List<Map<String, Object>> tables = new ArrayList<>();
                    for (Module.Table t : st.tables()) tables.add(Map.of("title", t.title(), "columns", t.columns(), "rows", t.rows()));
                    out.put(m.id, Map.of("values", st.values(), "tables", tables));
                } catch (RuntimeException e) {
                    platform.logger().log(Level.FINE, "status of " + m.id, e);
                }
            }
            Map<String, Object> server;
            try {
                server = platform.serverStatus();
            } catch (RuntimeException e) {
                server = Map.of();
            }
            statuses.complete(Map.of("modules", out, "server", server, "placeholders", evaluateLocalPlaceholders()));
        });
        try {
            post("/sdk/status", statuses.get(5, TimeUnit.SECONDS), 5);
        } catch (Exception e) {
            // the stream loop notices a broken connection
        }
    }

    // ------------------------------------------------------------------ cache

    private Path cacheFile() {
        return platform.dataDir().resolve("cache.json");
    }

    @SuppressWarnings("unchecked")
    private void loadCache() {
        try {
            Path f = cacheFile();
            if (!Files.exists(f)) return;
            Map<String, Object> c = gson.fromJson(Files.readString(f), MAP);
            if (c.get("network") instanceof Map<?, ?> n) applyNetwork((Map<String, Object>) n);
            if (c.get("kv") instanceof Map<?, ?> k) for (Map.Entry<?, ?> e : k.entrySet())
                if (e.getValue() instanceof Map<?, ?> v) kv.put(String.valueOf(e.getKey()), new ConcurrentHashMap<>((Map<String, Object>) v));
            if (c.get("settings") instanceof Map<?, ?> s) cachedSettings.putAll((Map<String, Object>) s);
        } catch (Exception e) {
            platform.logger().warning("craftdeck cache unreadable: " + e);
        }
    }

    private final Map<String, Object> cachedSettings = new ConcurrentHashMap<>();

    private synchronized void saveCache() {
        try {
            Map<String, Object> net = new LinkedHashMap<>();
            net.put("services", services.values().stream().map(s -> {
                Map<String, Object> m = new LinkedHashMap<>();
                m.put("name", s.name()); m.put("task", s.task()); m.put("groups", s.groups()); m.put("node", s.node());
                m.put("host", s.host()); m.put("port", s.port()); m.put("type", s.type()); m.put("dynamic", s.dynamic());
                m.put("state", s.state()); m.put("players", s.players()); m.put("maxPlayers", s.maxPlayers()); m.put("maintenance", s.maintenance());
                m.put("proxied", s.proxied());
                return m;
            }).toList());
            net.put("groups", groupInfos.values().stream().map(g -> Map.of("name", g.name(), "fallback", g.fallback(), "services", g.services(), "running", g.runningServices(), "players", g.players(), "maintenance", g.maintenance())).toList());
            net.put("maintenance", maintenance);
            Map<String, Object> st = new LinkedHashMap<>(cachedSettings);
            for (ModuleImpl m : modules.values()) st.put(m.id, m.nodeValues);
            Map<String, Object> c = Map.of("network", net, "kv", kv, "settings", st);
            Files.createDirectories(platform.dataDir());
            Path tmp = cacheFile().resolveSibling("cache.json.tmp");
            Files.writeString(tmp, gson.toJson(c));
            Files.move(tmp, cacheFile(), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
        } catch (IOException e) {
            platform.logger().warning("craftdeck cache not written: " + e);
        }
    }

    // ------------------------------------------------------------------ API

    @Override
    public ServiceInfo self() {
        ServiceInfo s = services.get(serviceName);
        return s != null ? s : new ServiceInfo(serviceName, task == null ? "" : task, groups, "", "", 0, platform.platform(), false, "running", 0, 0, false);
    }

    @Override
    public boolean networkMaintenance() {
        return maintenance;
    }

    @Override
    public boolean connected() {
        return connected;
    }

    @Override
    public Collection<ServiceInfo> services() {
        return services.values();
    }

    @Override
    public Optional<ServiceInfo> service(String name) {
        return Optional.ofNullable(services.get(name));
    }

    @Override
    public Collection<GroupInfo> groups() {
        return groupInfos.values();
    }

    @Override
    public Optional<GroupInfo> group(String name) {
        return Optional.ofNullable(groupInfos.get(name));
    }

    @Override
    public Collection<PlayerInfo> players() {
        return players.values();
    }

    @Override
    public Optional<PlayerInfo> player(UUID uuid) {
        return Optional.ofNullable(players.get(uuid));
    }

    @Override
    public CompletableFuture<Boolean> sendPlayer(UUID player, String target) {
        CompletableFuture<Boolean> local = platform.sendPlayerLocal(player, target);
        if (local != null) return local;
        if (!connected) return CompletableFuture.completedFuture(false);
        // the node waits for the proxy that has the player (up to 15 s): not on the stream threads, longer than that
        return CompletableFuture.supplyAsync(() -> {
            try {
                return Boolean.TRUE.equals(post("/sdk/send", Map.of("uuid", player.toString(), "target", target), 20).get("ok"));
            } catch (Exception e) {
                throw new RuntimeException(e);
            }
        }, adminExec);
    }

    @Override
    public KeyValueStore kv(Scope scope, String scopeId) {
        String id = switch (scope) {
            case NETWORK -> "";
            case GROUP -> scopeId == null || scopeId.isEmpty() ? (groups.isEmpty() ? "" : groups.get(0)) : scopeId;
            case TASK -> scopeId == null || scopeId.isEmpty() ? (task == null ? "" : task) : scopeId;
            case SERVICE -> scopeId == null || scopeId.isEmpty() ? serviceName : scopeId;
        };
        String key = scope.id() + ":" + id;
        return new KeyValueStore() {
            @Override
            public Optional<Object> get(String k) {
                return Optional.ofNullable(kv.getOrDefault(key, Map.of()).get(k));
            }

            @Override
            public Map<String, Object> all() {
                return Map.copyOf(kv.getOrDefault(key, Map.of()));
            }

            @Override
            public boolean set(String k, Object value) {
                Map<String, Object> m = kv.computeIfAbsent(key, x -> new ConcurrentHashMap<>());
                if (value == null) m.remove(k);
                else m.put(k, value);
                if (!connected) return false;
                Map<String, Object> body = new LinkedHashMap<>();
                body.put("scope", scope.id());
                body.put("scopeId", id);
                body.put("key", k);
                body.put("value", value);
                postAsync("/sdk/kv", body);
                return true;
            }

            @Override
            public void watch(String k, BiConsumer<String, Object> listener) {
                kvWatch.computeIfAbsent(key + "|" + k, x -> new CopyOnWriteArrayList<>()).add(listener);
            }
        };
    }

    @Override
    public void on(String type, Consumer<NetworkEvent> listener) {
        listeners.computeIfAbsent(type, x -> new CopyOnWriteArrayList<>()).add(listener);
    }

    @Override
    public boolean publish(String channel, Map<String, Object> data) {
        if (!connected) return false;
        postAsync("/sdk/channel", Map.of("channel", channel, "data", data));
        return true;
    }

    @Override
    public void subscribe(String channel, Consumer<NetworkEvent> listener) {
        on("channel:" + channel, listener);
        if (connected) postAsync("/sdk/subscribe", Map.of("channel", channel));
    }

    @Override
    public Module module(String id, String displayName) {
        if (!id.matches("[a-z0-9][a-z0-9_-]{0,47}")) throw new IllegalArgumentException("module id: lower case letters, digits, - and _");
        return modules.computeIfAbsent(id, k -> new ModuleImpl(k, displayName));
    }

    /**
     * Internal (proxy bridge): an in-game admin request (POST /sdk/admin). Never throws: completes with the parsed
     * answer, or with {"status": code, "error": message} when the node refuses it or is not reachable.
     */
    public CompletableFuture<Map<String, Object>> admin(Map<String, Object> body, int timeoutSeconds) {
        return CompletableFuture.supplyAsync(() -> {
            if (!configured()) return Map.<String, Object>of("status", 0, "error", "this proxy is not managed by a craftdeck node");
            try {
                HttpRequest r = req("/sdk/admin").timeout(Duration.ofSeconds(timeoutSeconds)).header("content-type", "application/json")
                        .POST(HttpRequest.BodyPublishers.ofString(gson.toJson(body))).build();
                HttpResponse<String> res = http.send(r, HttpResponse.BodyHandlers.ofString());
                String b = res.body() == null ? "" : res.body().trim();
                Map<String, Object> m = b.startsWith("{") ? gson.fromJson(b, MAP) : new LinkedHashMap<>();
                if (res.statusCode() >= 300) {
                    Object msg = m.get("statusMessage") != null ? m.get("statusMessage") : m.get("message");
                    Map<String, Object> err = new LinkedHashMap<>();
                    err.put("status", res.statusCode());
                    err.put("error", msg != null ? String.valueOf(msg) : "HTTP " + res.statusCode());
                    return err;
                }
                return m;
            } catch (java.net.http.HttpTimeoutException e) {
                return Map.<String, Object>of("status", 0, "error", "the panel did not answer in time");
            } catch (Exception e) {
                return Map.<String, Object>of("status", 0, "error", "panel not reachable (" + e.getClass().getSimpleName() + ")");
            }
        }, adminExec);
    }

    /**
     * Internal (proxy bridge): server list icons by id (POST /sdk/icons) – id -> base64 PNG. Ids the node does not
     * know are left out; completes with an empty map when the node is not reachable.
     */
    public CompletableFuture<Map<String, String>> icons(List<String> ids) {
        if (!configured() || ids.isEmpty()) return CompletableFuture.completedFuture(Map.of());
        return CompletableFuture.supplyAsync(() -> {
            try {
                Map<String, Object> r = post("/sdk/icons", Map.of("ids", ids), 10);
                Map<String, String> out = new LinkedHashMap<>();
                if (r.get("icons") instanceof Map<?, ?> m) for (Map.Entry<?, ?> e : m.entrySet()) out.put(String.valueOf(e.getKey()), String.valueOf(e.getValue()));
                return out;
            } catch (Exception e) {
                return Map.<String, String>of();
            }
        }, adminExec);
    }

    /** Reports an event of this platform to the node (e.g. player joins on the proxy). */
    public void report(String type, Map<String, Object> data) {
        if (!connected) return;
        postAsync("/sdk/event", Map.of("type", type, "data", data));
    }

    public Platform platform() {
        return platform;
    }

    private List<Map<String, Object>> moduleDescriptors() {
        List<Map<String, Object>> l = new ArrayList<>();
        for (ModuleImpl m : modules.values()) l.add(m.descriptor());
        return l;
    }

    private void registerModule(ModuleImpl m) {
        if (!connected) return;
        postAsync("/sdk/module", m.descriptor()).thenAccept(r -> {
            if (r.get("values") instanceof Map<?, ?> v) {
                @SuppressWarnings("unchecked") Map<String, Object> vals = (Map<String, Object>) v;
                m.applyValues(vals);
            }
        });
    }

    // ------------------------------------------------------------------ modules

    static Map<String, Object> schemaJson(SettingsSchema s) {
        List<Map<String, Object>> sections = new ArrayList<>();
        for (Section sec : s.sections()) {
            List<Map<String, Object>> fields = new ArrayList<>();
            for (Field f : sec.fields()) {
                Map<String, Object> m = new LinkedHashMap<>();
                m.put("key", f.key());
                m.put("type", f.type().id());
                m.put("label", f.label());
                if (!f.description().isEmpty()) m.put("description", f.description());
                m.put("default", f.defaultValue());
                if (f.min() != null) m.put("min", f.min());
                if (f.max() != null) m.put("max", f.max());
                if (!f.options().isEmpty()) m.put("options", f.options());
                if (f.itemType() != null) m.put("itemType", f.itemType().id());
                if (f.pattern() != null) m.put("pattern", f.pattern());
                fields.add(m);
            }
            Map<String, Object> sm = new LinkedHashMap<>();
            sm.put("id", sec.id());
            sm.put("label", sec.label());
            if (!sec.description().isEmpty()) sm.put("description", sec.description());
            sm.put("fields", fields);
            sections.add(sm);
        }
        return Map.of("sections", sections);
    }

    private final class ModuleImpl implements Module {
        final String id, name;
        SettingsSchema schema = SettingsSchema.empty();
        Consumer<Settings> onChange;
        volatile Map<String, Object> nodeValues = Map.of();
        volatile Settings current = new Settings(Map.of());
        final Map<String, ActionDef> actions = new LinkedHashMap<>();
        Supplier<Status> status;

        record ActionDef(String id, String label, SettingsSchema params, Function<Map<String, Object>, ActionResult> handler) {
        }

        @SuppressWarnings("unchecked")
        ModuleImpl(String id, String name) {
            this.id = id;
            this.name = name;
            if (cachedSettings.get(id) instanceof Map<?, ?> v) nodeValues = (Map<String, Object>) v;
        }

        Map<String, Object> descriptor() {
            List<Map<String, Object>> acts = new ArrayList<>();
            for (ActionDef a : actions.values()) acts.add(Map.of("id", a.id(), "label", a.label(), "params", schemaJson(a.params())));
            Map<String, Object> d = new LinkedHashMap<>();
            d.put("id", id);
            d.put("name", name);
            d.put("schema", schemaJson(schema));
            d.put("actions", acts);
            d.put("hasStatus", status != null);
            return d;
        }

        void applyValues(Map<String, Object> vals) {
            nodeValues = vals;
            Map<String, Object> merged = new LinkedHashMap<>(schema.defaults());
            merged.putAll(vals);
            current = new Settings(merged);
            Consumer<Settings> c = onChange;
            Settings s = current;
            if (c != null) platform.runMain(() -> {
                try {
                    c.accept(s);
                } catch (RuntimeException e) {
                    platform.logger().log(Level.WARNING, "settings of module " + id, e);
                }
            });
        }

        void runAction(String action, Map<String, Object> params, String requestId) {
            ActionDef a = actions.get(action);
            platform.runMain(() -> {
                ActionResult r;
                try {
                    r = a == null ? ActionResult.fail("unknown action " + action) : a.handler().apply(params);
                } catch (RuntimeException e) {
                    r = ActionResult.fail("error: " + e.getMessage());
                }
                Map<String, Object> body = new LinkedHashMap<>();
                body.put("ok", r.ok());
                body.put("message", r.message());
                body.put("data", r.data());
                postAsync("/sdk/actions/" + requestId, body);
            });
        }

        @Override
        public String id() {
            return id;
        }

        @Override
        public Module settings(SettingsSchema s, Consumer<Settings> change) {
            schema = s;
            onChange = change;
            applyValues(nodeValues);
            registerModule(this);
            return this;
        }

        @Override
        public Settings settings() {
            return current;
        }

        @Override
        public Map<String, Object> overrides() {
            return Map.copyOf(nodeValues);
        }

        @Override
        public boolean setSetting(Scope scope, String key, Object value) {
            Map<String, Object> local = new LinkedHashMap<>(nodeValues);
            if (value == null) local.remove(key);
            else local.put(key, value);
            applyValues(local);
            if (!connected) return false;
            Map<String, Object> body = new LinkedHashMap<>();
            body.put("module", id);
            body.put("scope", scope.id());
            body.put("key", key);
            body.put("value", value);
            postAsync("/sdk/setting", body);
            return true;
        }

        @Override
        public Module action(String aid, String label, SettingsSchema params, Function<Map<String, Object>, ActionResult> handler) {
            actions.put(aid, new ActionDef(aid, label, params == null ? SettingsSchema.empty() : params, handler));
            registerModule(this);
            return this;
        }

        @Override
        public Module status(Supplier<Status> s) {
            status = s;
            registerModule(this);
            return this;
        }
    }
}
