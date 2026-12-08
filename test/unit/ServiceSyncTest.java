// Unit test: which services the proxy bridge registers – static services behind the proxy like dynamic ones,
// never a second time when velocity.toml has them (same name or same address), never vanilla or the proxy:
//   ./build.sh bridge-velocity
//   java -cp "dist/craftdeck-bridge-velocity-1.0.0.jar:.cache/velocity.jar" test/unit/ServiceSyncTest.java
import dev.craftdeck.bridge.velocity.ServiceSync;
import dev.craftdeck.sdk.ServiceInfo;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

public class ServiceSyncTest {
    static int bad = 0;

    static void check(String name, boolean ok, Object got) {
        if (!ok) bad++;
        System.out.println((ok ? "OK   " : "FAIL ") + name + (ok ? "" : " -> " + got));
    }

    static ServiceInfo svc(String name, String task, String type, boolean dynamic, String state, String host, int port) {
        boolean proxied = !"velocity".equals(type) && !"vanilla".equals(type); // as the panel sends it (behindProxy)
        return new ServiceInfo(name, task, List.of(task.toLowerCase()), "local", host, port, type, dynamic, state, 0, 0, false, proxied);
    }

    /** A service on a remote node (reached by the proxy at the node's address). */
    static ServiceInfo remote(String name, String task, boolean dynamic, String state, String node, String host, int port) {
        return new ServiceInfo(name, task, List.of(task.toLowerCase()), node, host, port, "paper", dynamic, state, 0, 0, false, true);
    }

    static InetSocketAddress addr(String host, int port) {
        return new InetSocketAddress(host, port);
    }

    static List<String> names(ServiceSync.Plan p) {
        return p.register().stream().map(ServiceSync.Register::name).toList();
    }

    /** Applies a plan like VelocityBridge.syncServers does. */
    static void apply(ServiceSync.Plan p, Map<String, InetSocketAddress> proxy, Set<String> registered) {
        for (ServiceSync.Register r : p.register()) {
            proxy.put(r.name(), r.address());
            registered.add(r.name());
        }
        for (String n : p.unregister()) {
            proxy.remove(n);
            registered.remove(n);
        }
    }

    public static void main(String[] args) {
        // the network of the issue: proxy (static), lobby (dynamic), smp-1 (static Paper task, created by craftdeck)
        ServiceInfo proxySvc = svc("proxy", "Proxy", "velocity", false, "running", "127.0.0.1", 25565);
        ServiceInfo lobby = svc("lobby-1", "Lobby", "paper", true, "running", "127.0.0.1", 30000);
        ServiceInfo smp = svc("smp-1", "smp", "paper", false, "running", "127.0.0.1", 30001);
        List<ServiceInfo> network = List.of(proxySvc, lobby, smp);

        // empty velocity.toml ([servers] empty, try = [])
        ServiceSync.Plan p = ServiceSync.plan(network, Map.of(), Set.of());
        check("static Paper service smp-1 is registered", names(p).contains("smp-1"), names(p));
        check("dynamic lobby-1 is registered (as before)", names(p).contains("lobby-1"), names(p));
        check("the proxy itself is never registered", !names(p).contains("proxy"), names(p));
        ServiceSync.Register r = p.register().stream().filter(x -> x.name().equals("smp-1")).findFirst().orElseThrow();
        check("smp-1 at 127.0.0.1:30001, group smp, new", r.address().equals(addr("127.0.0.1", 30001)) && r.group().equals("smp") && !r.replace(), r);
        check("nothing to unregister, nothing skipped", p.unregister().isEmpty() && p.skipped().isEmpty(), p);

        // every software behind the proxy, static: Paper, Purpur, Folia, Fabric yes – vanilla no
        for (String type : List.of("paper", "purpur", "folia", "fabric")) {
            ServiceSync.Plan q = ServiceSync.plan(List.of(svc("s-1", "S", type, false, "running", "127.0.0.1", 30010)), Map.of(), Set.of());
            check("static " + type + " is registered", names(q).equals(List.of("s-1")), names(q));
        }
        ServiceSync.Plan van = ServiceSync.plan(List.of(svc("v-1", "V", "vanilla", false, "running", "127.0.0.1", 30011)), Map.of(), Set.of());
        check("static vanilla is not registered (not behind the proxy)", van.register().isEmpty(), names(van));

        // only running services with a port
        for (String state : List.of("prepared", "starting", "stopping", "stopped", "crashed", "unreachable")) {
            ServiceSync.Plan q = ServiceSync.plan(List.of(svc("smp-1", "smp", "paper", false, state, "127.0.0.1", 30001)), Map.of(), Set.of());
            check("static service in state " + state + " is not registered", q.register().isEmpty(), names(q));
        }
        ServiceSync.Plan noPort = ServiceSync.plan(List.of(svc("smp-1", "smp", "paper", false, "running", "127.0.0.1", 0)), Map.of(), Set.of());
        check("no port: not registered", noPort.register().isEmpty(), names(noPort));

        // velocity.toml has smp-1 already (same name, same address): not a second time, nothing changed
        Map<String, InetSocketAddress> toml = new LinkedHashMap<>(Map.of("smp-1", addr("127.0.0.1", 30001)));
        ServiceSync.Plan t1 = ServiceSync.plan(network, toml, Set.of());
        check("velocity.toml smp-1: not registered again", !names(t1).contains("smp-1"), names(t1));
        check("velocity.toml smp-1: skipped without warning", t1.skipped().containsKey("smp-1") && !t1.skipped().get("smp-1").warning(), t1.skipped());
        check("velocity.toml smp-1: never unregistered", t1.unregister().isEmpty(), t1.unregister());

        // velocity.toml has it under another name ("survival" = "localhost:30001"): same address -> not a second time
        ServiceSync.Plan t2 = ServiceSync.plan(network, Map.of("survival", addr("localhost", 30001)), Set.of());
        check("velocity.toml as survival (localhost): smp-1 not registered", !names(t2).contains("smp-1"), names(t2));
        check("velocity.toml as survival: reason names it", t2.skipped().get("smp-1").reason().contains("survival"), t2.skipped());
        ServiceSync.Plan t2b = ServiceSync.plan(network, Map.of("survival", InetSocketAddress.createUnresolved("localhost", 30001)), Set.of());
        check("velocity.toml as survival (unresolved localhost): not registered", !names(t2b).contains("smp-1"), names(t2b));

        // velocity.toml has the name with another address: never replaced, a warning
        ServiceSync.Plan t3 = ServiceSync.plan(network, Map.of("smp-1", addr("127.0.0.1", 25570)), Set.of());
        check("velocity.toml smp-1 with another address: not touched", t3.register().stream().noneMatch(x -> x.name().equals("smp-1")) && t3.unregister().isEmpty(), t3);
        check("velocity.toml smp-1 with another address: warning", t3.skipped().get("smp-1").warning(), t3.skipped());

        // names without case (Velocity looks them up that way)
        ServiceSync.Plan t4 = ServiceSync.plan(network, Map.of("SMP-1", addr("127.0.0.1", 30001)), Set.of());
        check("velocity.toml SMP-1: smp-1 not registered again", !names(t4).contains("smp-1"), names(t4));

        // another velocity.toml server on another port stays and is never unregistered
        ServiceSync.Plan t5 = ServiceSync.plan(network, Map.of("main", addr("127.0.0.1", 25570)), Set.of());
        check("other velocity.toml servers: smp-1 registered, main untouched", names(t5).contains("smp-1") && !t5.unregister().contains("main"), t5);

        // registered by the bridge, then stopped: unregistered; started again: registered again
        Map<String, InetSocketAddress> proxy = new LinkedHashMap<>(Map.of("main", addr("127.0.0.1", 25570)));
        Set<String> registered = new HashSet<>();
        apply(ServiceSync.plan(network, proxy, registered), proxy, registered);
        check("after the first sync: lobby-1 and smp-1 at the proxy", proxy.keySet().containsAll(List.of("lobby-1", "smp-1", "main")), proxy);
        ServiceSync.Plan again = ServiceSync.plan(network, proxy, registered);
        check("second sync changes nothing", again.register().isEmpty() && again.unregister().isEmpty() && again.skipped().isEmpty(), again);
        List<ServiceInfo> stopped = new ArrayList<>(List.of(proxySvc, lobby, svc("smp-1", "smp", "paper", false, "stopped", "127.0.0.1", 30001)));
        ServiceSync.Plan st = ServiceSync.plan(stopped, proxy, registered);
        check("smp-1 stopped: unregistered", st.unregister().equals(List.of("smp-1")), st.unregister());
        apply(st, proxy, registered);
        check("main (velocity.toml) still there", proxy.containsKey("main"), proxy);
        ServiceSync.Plan back = ServiceSync.plan(network, proxy, registered);
        check("smp-1 running again: registered again", names(back).equals(List.of("smp-1")), names(back));

        // a service the bridge registered that moved to another port: registered again with the new address
        apply(back, proxy, registered);
        ServiceSync.Plan moved = ServiceSync.plan(List.of(proxySvc, lobby, svc("smp-1", "smp", "paper", false, "running", "127.0.0.1", 30005)), proxy, registered);
        check("smp-1 on another port: replaced", moved.register().size() == 1 && moved.register().get(0).replace() && moved.register().get(0).address().getPort() == 30005, moved);

        // services of a node on another machine (host = node address)
        ServiceSync.Plan remote = ServiceSync.plan(List.of(svc("far-1", "Far", "paper", false, "running", "203.0.113.7", 30000)), Map.of("lobby-1", addr("127.0.0.1", 30000)), Set.of("lobby-1"));
        check("same port on another host is another server", names(remote).equals(List.of("far-1")), names(remote));

        check("sameAddress 127.0.0.1 / localhost", ServiceSync.sameAddress(addr("127.0.0.1", 1), InetSocketAddress.createUnresolved("localhost", 1)), null);
        check("sameAddress other port", !ServiceSync.sameAddress(addr("127.0.0.1", 1), addr("127.0.0.1", 2)), null);
        check("sameAddress other host", !ServiceSync.sameAddress(addr("127.0.0.1", 1), addr("203.0.113.7", 1)), null);

        // remote nodes: static and dynamic services of another machine are registered with the node's address
        ServiceInfo farm = remote("farm-1", "farm", false, "running", "node-b", "10.0.0.2", 30001);
        ServiceInfo minigame = remote("minigame-1", "Minigame", true, "running", "node-b", "10.0.0.2", 30002);
        ServiceSync.Plan rp = ServiceSync.plan(List.of(farm, minigame), Map.of("smp-1", addr("127.0.0.1", 30001)), Set.of());
        check("static service of a remote node is registered", names(rp).contains("farm-1"), names(rp));
        check("dynamic service of a remote node is registered", names(rp).contains("minigame-1"), names(rp));
        ServiceSync.Register rr = rp.register().stream().filter(x -> x.name().equals("farm-1")).findFirst().orElseThrow();
        check("remote service gets the node's address, not the local one with the same port", rr.address().getHostString().equals("10.0.0.2") && rr.address().getPort() == 30001, rr.address());
        rp = ServiceSync.plan(List.of(farm), Map.of("farm", addr("10.0.0.2", 30001)), Set.of());
        check("remote service in velocity.toml under another name: registered by its name as before", names(rp).equals(List.of("farm-1")) && rp.skipped().isEmpty(), rp);
        rp = ServiceSync.plan(List.of(farm), Map.of("farm-1", addr("10.0.0.2", 30001)), Set.of());
        check("remote service in velocity.toml under its own name: not registered twice", names(rp).isEmpty() && rp.skipped().containsKey("farm-1"), rp);

        // review: a dynamic service is registered even when an old velocity.toml entry has its address
        // (Velocity's default velocity.toml: lobby = 127.0.0.1:30066, inside the default port range)
        Map<String, InetSocketAddress> defaults = Map.of("lobby", addr("127.0.0.1", 30066), "factions", addr("127.0.0.1", 30067), "minigames", addr("127.0.0.1", 30068));
        ServiceSync.Plan dyn = ServiceSync.plan(List.of(svc("bedwars-1", "Bedwars", "paper", true, "running", "127.0.0.1", 30066)), defaults, Set.of(), Set.of());
        check("dynamic service on the port of a velocity.toml entry: registered", names(dyn).equals(List.of("bedwars-1")) && dyn.skipped().isEmpty(), dyn);
        ServiceSync.Plan dynRemote = ServiceSync.plan(List.of(remote("bedwars-2", "Bedwars", true, "running", "node-b", "10.0.0.2", 30066)), Map.of("old", addr("10.0.0.2", 30066)), Set.of(), Set.of());
        check("dynamic service of a remote node with the address of a velocity.toml entry: registered", names(dynRemote).equals(List.of("bedwars-2")), dynRemote);
        ServiceSync.Plan stat = ServiceSync.plan(List.of(svc("smp-1", "smp", "paper", false, "running", "127.0.0.1", 30066)), defaults, Set.of(), Set.of());
        check("static service with the address of a velocity.toml entry: not twice", stat.register().isEmpty() && stat.skipped().get("smp-1").reason().contains("lobby"), stat);

        // review: the machine's own LAN address in velocity.toml is the same server as 127.0.0.1
        InetAddress lan = addr("192.168.1.5", 1).getAddress();
        ServiceSync.Plan viaLan = ServiceSync.plan(network, Map.of("survival", addr("192.168.1.5", 30001)), Set.of(), Set.of(lan));
        check("velocity.toml survival = LAN address of this machine: smp-1 not registered twice", !names(viaLan).contains("smp-1") && viaLan.skipped().get("smp-1").reason().contains("survival"), viaLan);
        ServiceSync.Plan otherLan = ServiceSync.plan(network, Map.of("survival", addr("192.168.1.6", 30001)), Set.of(), Set.of(lan));
        check("velocity.toml survival = another machine in the LAN: smp-1 registered", names(otherLan).contains("smp-1"), otherLan);
        ServiceSync.Plan lanService = ServiceSync.plan(List.of(svc("smp-1", "smp", "paper", false, "running", "192.168.1.5", 30001)), Map.of("survival", addr("127.0.0.1", 30001)), Set.of(), Set.of(lan));
        check("service at the LAN address, velocity.toml at 127.0.0.1: not twice", lanService.register().isEmpty(), lanService);
        check("sameAddress LAN address of this machine / loopback", ServiceSync.sameAddress(addr("192.168.1.5", 1), addr("127.0.0.1", 1), Set.of(lan)), null);
        check("sameAddress LAN address without knowing it is local: different", !ServiceSync.sameAddress(addr("192.168.1.5", 1), addr("127.0.0.1", 1), Set.of()), null);
        check("localAddresses() can be read", ServiceSync.localAddresses() != null, null);

        // a server the bridge registered keeps its exact address: moved from 127.0.0.1 to the LAN address -> replaced
        Map<String, InetSocketAddress> mineAt = new LinkedHashMap<>(Map.of("smp-1", addr("127.0.0.1", 30001)));
        ServiceSync.Plan moveLan = ServiceSync.plan(List.of(svc("smp-1", "smp", "paper", false, "running", "192.168.1.5", 30001)), mineAt, Set.of("smp-1"), Set.of(lan));
        check("own registration with another host text: replaced", moveLan.register().size() == 1 && moveLan.register().get(0).replace(), moveLan);
        rp = ServiceSync.plan(List.of(remote("farm-1", "farm", false, "unreachable", "node-b", "10.0.0.2", 30001)), Map.of("farm-1", addr("10.0.0.2", 30001)), Set.of("farm-1"));
        check("service of an unreachable node is unregistered", rp.unregister().contains("farm-1"), rp);

        System.out.println(bad == 0 ? "\nall passed" : "\n" + bad + " failed");
        System.exit(bad == 0 ? 0 : 1);
    }
}
