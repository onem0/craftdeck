package dev.craftdeck.sdk;

import java.util.List;

/**
 * A service of the network as the node sees it.
 *
 * @param name    service id, e.g. "lobby-1" (also the server name at the proxy)
 * @param task    task name, e.g. "Lobby"
 * @param groups  groups of the task, the first one is the main group
 * @param state   prepared | starting | running | stopping | stopped | crashed
 * @param players players on the service (reported by the proxy bridge)
 * @param maintenance the task, a group of it or the whole network is in maintenance
 */
public record ServiceInfo(String name, String task, List<String> groups, String node, String host, int port,
                          String type, boolean dynamic, String state, int players, int maxPlayers, boolean maintenance) {

    public boolean running() {
        return "running".equals(state);
    }

    public String group() {
        return groups.isEmpty() ? "" : groups.get(0);
    }
}
