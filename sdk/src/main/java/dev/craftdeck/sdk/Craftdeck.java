package dev.craftdeck.sdk;

import java.util.Collection;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.Consumer;

/**
 * Entry point of the craftdeck SDK. Available on every server that runs the craftdeck bridge plugin
 * (Paper: CraftdeckBridge, Velocity: craftdeck-bridge); declare a dependency on it and call {@link #get()}.
 * All information comes from the craftdeck node; the bridge keeps a cache, so it stays readable while the node is
 * restarting. Listener callbacks run on the server's main thread (Paper) or on a proxy thread (Velocity).
 */
public interface Craftdeck {

    static Craftdeck get() {
        Craftdeck c = Holder.instance;
        if (c == null) throw new IllegalStateException("craftdeck bridge is not loaded");
        return c;
    }

    static boolean available() {
        return Holder.instance != null;
    }

    /** This service. */
    ServiceInfo self();

    /** Maintenance flag of the whole network (set in the panel; enforced by a plugin, e.g. a maintenance module). */
    boolean networkMaintenance();

    /** True while the connection to the node is up. */
    boolean connected();

    Collection<ServiceInfo> services();

    Optional<ServiceInfo> service(String name);

    Collection<GroupInfo> groups();

    Optional<GroupInfo> group(String name);

    Collection<PlayerInfo> players();

    Optional<PlayerInfo> player(UUID uuid);

    /** Sends a player to "group:NAME" (the best service of the group) or "service:NAME". */
    CompletableFuture<Boolean> sendPlayer(UUID player, String target);

    /** Key-value store of a scope; scopeId is ignored for NETWORK ("" = the own group/task/service). */
    KeyValueStore kv(Scope scope, String scopeId);

    /** Subscribes to network events by type ("service.connected", "player.join", "plugin.<type>", ... or "*" for all). */
    void on(String type, Consumer<NetworkEvent> listener);

    /** Sends a message on a channel to every service that listens to it (data: JSON-like). */
    boolean publish(String channel, java.util.Map<String, Object> data);

    /** Listens to a channel. */
    void subscribe(String channel, Consumer<NetworkEvent> listener);

    /**
     * Registers a placeholder for the texts the proxy shows (server list, tab list, maintenance): {@code {name}}.
     * Names: lower case letters, digits and "_" (prefix them with your plugin, e.g. "myplugin_round"). Values are read
     * often – keep the supplier cheap. On the proxy the value is read live; values of other services reach the proxy
     * with the next status update (every few seconds).
     */
    void placeholder(String name, java.util.function.Supplier<String> value);

    /** Current value of a placeholder registered anywhere in the network, "" if unknown. */
    String placeholderValue(String name);

    /** All placeholders known here: local ones (evaluated now) and the ones other services reported. */
    java.util.Map<String, String> placeholders();

    /** The panel presence (settings, actions, status) of a plugin. id: lower case, e.g. "my-plugin". */
    Module module(String id, String displayName);

    /** Set by the bridge plugin. Not for plugins. */
    final class Holder {
        static volatile Craftdeck instance;

        private Holder() {
        }

        public static void set(Craftdeck c) {
            instance = c;
        }
    }
}
