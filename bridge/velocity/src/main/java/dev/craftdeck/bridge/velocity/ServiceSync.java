package dev.craftdeck.bridge.velocity;

import dev.craftdeck.sdk.ServiceInfo;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.util.ArrayList;
import java.util.Collection;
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
 * plugin) is never registered a second time – neither under its name nor under another name with the same address –
 * and never changed or removed.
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
                    if (!sameAddress(cur, addr)) register.add(new Register(name, addr, s.group(), true));
                } else if (sameAddress(cur, addr)) {
                    skipped.put(name, new Skip("in velocity.toml", false));
                } else {
                    skipped.put(name, new Skip("the proxy knows a server " + name + " with another address (" + text(cur)
                            + ", velocity.toml?) – not registered", true));
                }
                continue;
            }
            String other = null;
            for (Map.Entry<String, InetSocketAddress> e : known.entrySet()) {
                if (ours.contains(e.getKey().toLowerCase(Locale.ROOT))) continue;
                if (sameAddress(e.getValue(), addr)) {
                    other = e.getKey();
                    break;
                }
            }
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

    /** Same port and the same host: the same text, the same resolved address, or both a loopback address. */
    public static boolean sameAddress(InetSocketAddress a, InetSocketAddress b) {
        if (a == null || b == null || a.getPort() != b.getPort()) return false;
        if (a.getHostString().equalsIgnoreCase(b.getHostString())) return true;
        InetAddress x = a.getAddress(), y = b.getAddress();
        if (x != null && y != null && x.equals(y)) return true;
        return loopback(a) && loopback(b);
    }

    private static boolean loopback(InetSocketAddress a) {
        if (a.getAddress() != null) return a.getAddress().isLoopbackAddress();
        String h = a.getHostString().toLowerCase(Locale.ROOT);
        return h.equals("localhost") || h.startsWith("127.") || h.equals("::1") || h.equals("[::1]");
    }

    private static String text(InetSocketAddress a) {
        return a.getHostString() + ":" + a.getPort();
    }
}
