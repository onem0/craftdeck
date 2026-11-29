package dev.craftdeck.bridge.velocity;

import com.velocitypowered.api.proxy.Player;
import java.util.Optional;
import net.kyori.adventure.text.Component;

/**
 * Lets a plugin veto connections (e.g. a gate that keeps a group closed until an opening time, or maintenance).
 * The bridge asks every guard for every connection – initial join, fallback, /hub, /server, SDK sendPlayer – and
 * skips denied services when it picks the best service of a group.
 *
 * <pre>{@code
 * CraftdeckProxy.addGuard((player, server, group, initial) ->
 *     closed && group.equals("main") && !player.hasPermission("gate.bypass")
 *         ? Optional.of(Component.text("Not open yet")) : Optional.empty());
 * }</pre>
 */
@FunctionalInterface
public interface ConnectGuard {

    /**
     * @param server  target server name
     * @param group   main craftdeck group of the target ("" if the server is not a craftdeck service)
     * @param initial true for the first server after login
     * @return a reason to deny the connection, or empty to allow it
     */
    Optional<Component> check(Player player, String server, String group, boolean initial);
}
