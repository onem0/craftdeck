package dev.craftdeck.bridge.velocity;

import dev.craftdeck.sdk.ServiceInfo;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.net.SocketException;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;

/**
 * Which services the bridge registers at the proxy – without Velocity types, so it can be tested on its own.
 * <p>
 * Every running service that sits behind the proxy (Paper, Purpur, Folia, Fabric – not vanilla, not the proxy) is
 * registered, dynamic and static alike. A server the proxy already knows from elsewhere (velocity.toml, another
 * plugin) under the same name is never registered a second time and never changed or removed.
 * <p>
 * A static service of this machine that velocity.toml lists under another name with the same address is not
 * registered a second time either (before, the bridge left all of them to velocity.toml). Dynamic services and
 * services of remote nodes are registered as before, whatever velocity.toml lists: the bridge finds services by name
 * (fallback, /hub, service: sends), and a dynamic service may get a port that an old velocity.toml entry still names.
 */
public final class ServiceSync {

    /** A service to register (again, if {@code replace}: the bridge registered it before with another address). */
    public record Register(String name, InetSocketAddress address, String group, boolean replace) {
    }

    /**
     * What to do: register, unregister (names the bridge registered before), and services left out because the proxy
     * knows them from elsewhere (name -> reason; {@code warning} when the existing entry points somewhere else).
     */
    public record Plan(List<Register> register, List<String> unregister, Map<String, Skip> skipped) {
    }

    public record Skip(String reason, boolean warning) {
    }

    private ServiceSync() {
    }

    /**
     * @param services   the services as the node sees them
     * @param current    all servers the proxy knows now (name -> address)
     * @param registered names the bridge registered itself
     */
    public static Plan plan(Collection<ServiceInfo> services, Map<String, InetSocketAddress> current, Set<String> registered) {
        return plan(services, current, registered, localAddresses());
    }

    /** @param local the addresses of this machine (besides loopback): they reach the same servers as 127.0.0.1 */
    public static Plan plan(Collection<ServiceInfo> services, Map<String, InetSocketAddress> current, Set<String> registered,
                            Set<InetAddress> local) {
        // Velocity looks server names up without case
        Map<String, InetSocketAddress> known = new TreeMap<>(String.CASE_INSENSITIVE_ORDER);
        known.putAll(current);
        Set<String> ours = new HashSet<>();
        for (String n : registered) ours.add(n.toLowerCase(Locale.ROOT));
        List<Register> register = new ArrayList<>();
        Map<String, Skip> skipped = new LinkedHashMap<>();
        Set<String> want = new HashSet<>();
        for (ServiceInfo s : services) {
            if (!s.proxied() || !s.running() || s.port() <= 0) continue;
            String name = s.name();
            want.add(name.toLowerCase(Locale.ROOT));
            InetSocketAddress addr = new InetSocketAddress(s.host() == null || s.host().isBlank() ? "127.0.0.1" : s.host(), s.port());
            InetSocketAddress cur = known.get(name);
            boolean mine = ours.contains(name.toLowerCase(Locale.ROOT));
            if (cur != null) {
                if (mine) {
                    if (!exact(cur, addr)) register.add(new Register(name, addr, s.group(), true));
                } else if (sameAddress(cur, addr, local)) {
                    skipped.put(name, new Skip("in velocity.toml", false));
                } else {
                    skipped.put(name, new Skip("the proxy knows a server " + name + " with another address (" + text(cur)
                            + ", velocity.toml?) – not registered", true));
                }
                continue;
            }
            // a static service of this machine that velocity.toml lists under another name: the same server
            String other = localStatic(s) ? otherName(known, ours, addr, local) : null;
            if (other != null) {
                skipped.put(name, new Skip("in velocity.toml as " + other, false));
                continue;
            }
            register.add(new Register(name, addr, s.group(), false));
        }
        List<String> unregister = new ArrayList<>();
        for (String n : registered) if (!want.contains(n.toLowerCase(Locale.ROOT))) unregister.add(n);
        return new Plan(register, unregister, skipped);
    }

    private static boolean localStatic(ServiceInfo s) {
        return !s.dynamic() && (s.node() == null || s.node().isBlank() || "local".equals(s.node()));
    }

    /** The name of a server the bridge did not register that has this address, or null. */
    private static String otherName(Map<String, InetSocketAddress> known, Set<String> ours, InetSocketAddress addr, Set<InetAddress> local) {
        for (Map.Entry<String, InetSocketAddress> e : known.entrySet()) {
            if (!ours.contains(e.getKey().toLowerCase(Locale.ROOT)) && sameAddress(e.getValue(), addr, local)) return e.getKey();
        }
        return null;
    }

    /** {@link #sameAddress(InetSocketAddress, InetSocketAddress, Set)} without the addresses of this machine. */
    public static boolean sameAddress(InetSocketAddress a, InetSocketAddress b) {
        return sameAddress(a, b, Set.of());
    }

    /**
     * Same port and the same host: the same text, the same resolved address, or both on this machine (a loopback
     * address or one of {@code local}, e.g. 127.0.0.1 and the machine's LAN address).
     */
    public static boolean sameAddress(InetSocketAddress a, InetSocketAddress b, Set<InetAddress> local) {
        if (exact(a, b)) return true;
        if (a == null || b == null || a.getPort() != b.getPort()) return false;
        return thisMachine(a, local) && thisMachine(b, local);
    }

    /** Same port and the same host text or resolved address – for servers the bridge registered itself. */
    private static boolean exact(InetSocketAddress a, InetSocketAddress b) {
        if (a == null || b == null || a.getPort() != b.getPort()) return false;
        if (a.getHostString().equalsIgnoreCase(b.getHostString())) return true;
        InetAddress x = a.getAddress(), y = b.getAddress();
        return x != null && y != null && x.equals(y);
    }

    private static boolean thisMachine(InetSocketAddress a, Set<InetAddress> local) {
        InetAddress x = a.getAddress();
        if (x != null) return x.isLoopbackAddress() || x.isAnyLocalAddress() || local.contains(x);
        String h = a.getHostString().toLowerCase(Locale.ROOT);
        return h.equals("localhost") || h.startsWith("127.") || h.equals("::1") || h.equals("[::1]");
    }

    private static volatile Set<InetAddress> localCache = Set.of();
    private static volatile long localTime;

    /** The addresses of this machine's network interfaces (read at most once a minute; empty if they cannot be read). */
    public static Set<InetAddress> localAddresses() {
        long now = System.currentTimeMillis();
        if (now - localTime < 60_000) return localCache;
        Set<InetAddress> out = new HashSet<>();
        try {
            for (NetworkInterface ni : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                out.addAll(Collections.list(ni.getInetAddresses()));
            }
        } catch (SocketException | RuntimeException e) {
            // no interfaces readable: only loopback counts as this machine
        }
        localCache = Set.copyOf(out);
        localTime = now;
        return localCache;
    }

    private static String text(InetSocketAddress a) {
        return a.getHostString() + ":" + a.getPort();
    }
}
