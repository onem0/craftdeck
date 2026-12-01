package dev.craftdeck.sdk;

import java.util.List;

/**
 * A service of the network as the node sees it.
 *
 * @param name    service id, e.g. "lobby-1" (also the server name at the proxy)
 * @param task    task name, e.g. "Lobby"
 * @param groups  groups of the task, the first one is the main group
 * @param type    server software: paper | purpur | folia | fabric | vanilla | velocity
 * @param state   prepared | starting | running | stopping | stopped | crashed | unreachable (its remote node does not answer)
 * @param players players on the service (reported by the proxy bridge)
 * @param maintenance the task, a group of it or the whole network is in maintenance
 * @param proxied the service is reached through the proxy (a Minecraft server with Velocity forwarding – not the proxy
 *                itself, not a vanilla server)
 */
public record ServiceInfo(String name, String task, List<String> groups, String node, String host, int port,
                          String type, boolean dynamic, String state, int players, int maxPlayers, boolean maintenance,
                          boolean proxied) {

    /** Without {@code proxied} (SDK 1.0): every service except the proxy counts as reachable through the proxy. */
    public ServiceInfo(String name, String task, List<String> groups, String node, String host, int port,
                       String type, boolean dynamic, String state, int players, int maxPlayers, boolean maintenance) {
        this(name, task, groups, node, host, port, type, dynamic, state, players, maxPlayers, maintenance, !"velocity".equals(type));
    }

    public boolean running() {
        return "running".equals(state);
    }

    public String group() {
        return groups.isEmpty() ? "" : groups.get(0);
    }
}
