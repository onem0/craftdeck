package dev.craftdeck.bridge.velocity;

import com.velocitypowered.api.proxy.Player;
import com.velocitypowered.api.proxy.server.RegisteredServer;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.CopyOnWriteArrayList;
import net.kyori.adventure.text.Component;

/** Proxy-only additions to the craftdeck SDK (connection guards, best service of a group). */
public final class CraftdeckProxy {
    static final List<ConnectGuard> GUARDS = new CopyOnWriteArrayList<>();
    static volatile VelocityBridge bridge;

    private CraftdeckProxy() {
    }

    public static void addGuard(ConnectGuard guard) {
        GUARDS.add(guard);
    }

    public static void removeGuard(ConnectGuard guard) {
        GUARDS.remove(guard);
    }

    /** First denial reason of all guards, or empty. */
    public static Optional<Component> check(Player player, String server, boolean initial) {
        VelocityBridge b = bridge;
        String group = b == null ? "" : b.groupOf(server);
        for (ConnectGuard g : GUARDS) {
            Optional<Component> r = g.check(player, server, group, initial);
            if (r.isPresent()) return r;
        }
        return Optional.empty();
    }

    /** The service of a group with the fewest players that is running and allowed for the player. */
    public static Optional<RegisteredServer> best(Player player, String group, String exclude) {
        VelocityBridge b = bridge;
        return b == null ? Optional.empty() : b.best(player, group, exclude, false);
    }
}
