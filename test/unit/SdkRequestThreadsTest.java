// Unit test: requests of the node never wait for each other or for the SDK's own posts. A fake node (HTTP server
// with /sdk/hello, /sdk/stream, /sdk/actions, /sdk/send) sends "request" events to a real SdkRuntime:
//   - slow requests (an async handler, like player.send) run side by side and do not hold up a quick one
//   - other requests (perms.*) run one after another, in order
//   - a sendPlayer that the node answers only after asking this same service (player.send) does not stall
//   - unknown ops and failing handlers are answered with an error
//   ./build.sh bridge-velocity
//   java -cp "dist/craftdeck-bridge-velocity-1.0.0.jar:.cache/velocity.jar" test/unit/SdkRequestThreadsTest.java
// The test starts itself a second time with CRAFTDECK_API / CRAFTDECK_SERVICE_TOKEN (the SDK reads them at start);
// that process runs the fake node and the service.
import com.google.gson.Gson;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import dev.craftdeck.sdk.internal.Platform;
import dev.craftdeck.sdk.internal.SdkRuntime;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.logging.Logger;

public class SdkRequestThreadsTest {
    static int bad = 0;
    static final Gson GSON = new Gson();

    static void check(String name, boolean ok, Object got) {
        if (!ok) bad++;
        System.out.println((ok ? "OK   " : "FAIL ") + name + (ok ? "" : " -> " + got));
    }

    // ---------------------------------------------------------------- fake node

    static final BlockingQueue<String> events = new LinkedBlockingQueue<>();
    static final Map<String, CompletableFuture<Map<String, Object>>> answers = new ConcurrentHashMap<>();

    /** Sends a request to the service through the stream; the future completes with its answer. */
    static CompletableFuture<Map<String, Object>> request(String op, Map<String, Object> params) {
        String id = UUID.randomUUID().toString();
        CompletableFuture<Map<String, Object>> f = new CompletableFuture<>();
        answers.put(id, f);
        events.add("event: request\ndata: " + GSON.toJson(Map.of("request", id, "op", op, "params", params)) + "\n\n");
        return f;
    }

    static void reply(HttpExchange x, Object body) throws IOException {
        byte[] b = GSON.toJson(body).getBytes(StandardCharsets.UTF_8);
        x.getResponseHeaders().set("content-type", "application/json");
        x.sendResponseHeaders(200, b.length);
        try (OutputStream o = x.getResponseBody()) {
            o.write(b);
        }
    }

    @SuppressWarnings("unchecked")
    static HttpServer node(int port) throws IOException {
        HttpServer s = HttpServer.create(new InetSocketAddress("127.0.0.1", port), 0);
        s.setExecutor(Executors.newCachedThreadPool());
        s.createContext("/", x -> {
            String path = x.getRequestURI().getPath();
            String body = new String(x.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
            try {
                if (path.equals("/api/v1/sdk/hello")) {
                    reply(x, Map.of("service", Map.of("name", "proxy", "task", "Proxy", "groups", List.of())));
                } else if (path.equals("/api/v1/sdk/stream")) {
                    x.getResponseHeaders().set("content-type", "text/event-stream");
                    x.sendResponseHeaders(200, 0);
                    OutputStream o = x.getResponseBody();
                    o.write(": hi\n\n".getBytes(StandardCharsets.UTF_8));
                    o.flush();
                    while (true) {
                        String ev = events.poll(1, TimeUnit.SECONDS);
                        o.write((ev == null ? "event: ping\ndata: {}\n\n" : ev).getBytes(StandardCharsets.UTF_8));
                        o.flush();
                    }
                } else if (path.startsWith("/api/v1/sdk/actions/")) {
                    CompletableFuture<Map<String, Object>> f = answers.remove(path.substring("/api/v1/sdk/actions/".length()));
                    if (f != null) f.complete(GSON.fromJson(body, Map.class));
                    reply(x, Map.of("ok", true));
                } else if (path.equals("/api/v1/sdk/send")) {
                    // the node asks the proxy that has the player – here the service that is asking (the old way)
                    Map<String, Object> params = GSON.fromJson(body, Map.class);
                    Map<String, Object> a = request("player.send", params).get(15, TimeUnit.SECONDS);
                    reply(x, Map.of("ok", a.get("ok"), "message", a.get("message")));
                } else {
                    reply(x, Map.of());
                }
            } catch (Exception e) {
                x.sendResponseHeaders(500, -1);
            } finally {
                x.close();
            }
        });
        s.start();
        return s;
    }

    // ---------------------------------------------------------------- service side

    static Platform platform(Path dir) {
        return new Platform() {
            public String platform() { return "velocity"; }
            public void runMain(Runnable task) { task.run(); }
            public CompletableFuture<Boolean> sendPlayerLocal(UUID player, String target) { return null; } // not on this proxy
            public Map<String, Object> serverStatus() { return Map.of(); }
            public void onPlatformEvent(String type, Map<String, Object> data) { }
            public Logger logger() { return Logger.getLogger("test"); }
            public Path dataDir() { return dir; }
        };
    }

    static long ms(long start) {
        return (System.nanoTime() - start) / 1_000_000;
    }

    static void child() throws Exception {
        HttpServer node = node(Integer.parseInt(System.getenv("CRAFTDECK_API").replaceAll(".*:", "")));
        SdkRuntime rt = new SdkRuntime(platform(Files.createTempDirectory("cd-sdk-test")));
        java.util.concurrent.Executor later = CompletableFuture.delayedExecutor(3, TimeUnit.SECONDS);
        rt.handleAsync("slow", p -> CompletableFuture.supplyAsync(() -> Map.<String, Object>of("ok", true, "message", "slow done"), later));
        rt.handle("quick", p -> Map.of("ok", true, "message", "quick done"));
        rt.handle("broken", p -> { throw new IllegalStateException("boom"); });
        List<String> order = java.util.Collections.synchronizedList(new java.util.ArrayList<>());
        java.util.concurrent.atomic.AtomicInteger inside = new java.util.concurrent.atomic.AtomicInteger(), most = new java.util.concurrent.atomic.AtomicInteger();
        rt.handle("change", p -> {
            most.accumulateAndGet(inside.incrementAndGet(), Math::max);
            try {
                Thread.sleep(50);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            order.add(String.valueOf(p.get("n")));
            inside.decrementAndGet();
            return Map.of("ok", true);
        });
        rt.handleAsync("player.send", p -> CompletableFuture.supplyAsync(() -> Map.<String, Object>of("ok", true, "message", "sent"),
                CompletableFuture.delayedExecutor(300, TimeUnit.MILLISECONDS)));
        rt.start();
        long t0 = System.nanoTime();
        while (!rt.connected() && ms(t0) < 10_000) Thread.sleep(50);
        check("connected to the fake node", rt.connected(), null);

        // three slow requests (like three sends in a row), then a quick one (like perms.*)
        long t = System.nanoTime();
        List<CompletableFuture<Map<String, Object>>> slow = List.of(request("slow", Map.of()), request("slow", Map.of()), request("slow", Map.of()));
        Map<String, Object> q = request("quick", Map.of()).get(10, TimeUnit.SECONDS);
        long quick = ms(t);
        check("a quick request is answered while three slow ones wait (" + quick + " ms)", quick < 1500 && "quick done".equals(q.get("message")), q);
        CompletableFuture.allOf(slow.toArray(CompletableFuture[]::new)).get(15, TimeUnit.SECONDS);
        long all = ms(t);
        check("three slow requests run side by side (" + all + " ms, each 3 s)", all < 5000, all);
        check("slow answers are complete", slow.stream().allMatch(f -> "slow done".equals(f.join().get("message"))), null);

        // sendPlayer of a plugin on this proxy for a player elsewhere: the node asks this proxy before it answers
        t = System.nanoTime();
        Boolean sent = rt.sendPlayer(UUID.randomUUID(), "service:smp-1").get(25, TimeUnit.SECONDS);
        long send = ms(t);
        check("sendPlayer while the node asks this same proxy: no stall (" + send + " ms)", Boolean.TRUE.equals(sent) && send < 3000, sent + " after " + send + " ms");

        // changes (like perms.apply) one after another, in the order the node sent them – as before
        List<CompletableFuture<Map<String, Object>>> changes = new java.util.ArrayList<>();
        for (int i = 1; i <= 5; i++) changes.add(request("change", Map.of("n", String.valueOf(i))));
        CompletableFuture.allOf(changes.toArray(CompletableFuture[]::new)).get(10, TimeUnit.SECONDS);
        check("changes in order, one at a time", order.equals(List.of("1", "2", "3", "4", "5")) && most.get() == 1, order + " max " + most.get() + " at once");

        Map<String, Object> u = request("nope", Map.of()).get(10, TimeUnit.SECONDS);
        check("unknown op: unsupported here", Boolean.FALSE.equals(u.get("ok")) && "unsupported here: nope".equals(u.get("message")), u);
        Map<String, Object> b = request("broken", Map.of()).get(10, TimeUnit.SECONDS);
        check("failing handler: error with its message", Boolean.FALSE.equals(b.get("ok")) && "error: boom".equals(b.get("message")), b);
        rt.stop();
        node.stop(0);
    }

    public static void main(String[] args) throws Exception {
        if (args.length > 0 && args[0].equals("child")) {
            child();
            System.out.println(bad == 0 ? "\nall passed" : "\n" + bad + " failed");
            System.exit(bad == 0 ? 0 : 1);
        }
        int port;
        try (java.net.ServerSocket free = new java.net.ServerSocket(0, 0, java.net.InetAddress.getLoopbackAddress())) {
            port = free.getLocalPort();
        }
        String self = Path.of("test", "unit", "SdkRequestThreadsTest.java").toString();
        String java = Path.of(System.getProperty("java.home"), "bin", "java").toString();
        ProcessBuilder pb = new ProcessBuilder(java, "-cp", System.getProperty("java.class.path"), self, "child").inheritIO();
        pb.environment().put("CRAFTDECK_API", "http://127.0.0.1:" + port);
        pb.environment().put("CRAFTDECK_SERVICE_TOKEN", "test-token");
        pb.environment().put("CRAFTDECK_SERVICE", "proxy");
        Process p = pb.start();
        boolean done = p.waitFor(90, TimeUnit.SECONDS);
        if (!done) p.destroyForcibly();
        System.exit(done ? p.exitValue() : 1);
    }
}
