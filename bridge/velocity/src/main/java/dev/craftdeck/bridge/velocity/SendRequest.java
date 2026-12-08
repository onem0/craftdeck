package dev.craftdeck.bridge.velocity;

import com.velocitypowered.api.proxy.ConnectionRequestBuilder;
import com.velocitypowered.api.proxy.Player;
import com.velocitypowered.api.proxy.ProxyServer;
import com.velocitypowered.api.proxy.server.RegisteredServer;
import dev.craftdeck.sdk.Craftdeck;
import dev.craftdeck.sdk.ServiceInfo;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;

/**
 * "player.send" requests of the panel (craftdeck send, /cloud exec send, MCP, SDK sendPlayer from other servers):
 * the proxy tries the connection and answers whether the player arrived. An unknown or unreachable target, a guard
 * that denies it or a server that refuses the player is an error with the reason – never "ok".
 * <p>
 * Answers asynchronously: no thread waits for the connection, at most {@link #TIMEOUT_SECONDS}. The player sees the same
 * as with {@link VelocityBridge#connect}: a guard's reason, "unreachable", or why the server refused them.
 */
public final class SendRequest {

    public static final String OP = "player.send";
    public static final int TIMEOUT_SECONDS = 10;

    private SendRequest() {
    }

    static CompletableFuture<Map<String, Object>> handle(VelocityBridge bridge, ProxyServer proxy, Map<String, Object> params) {
        UUID uuid;
        try {
            uuid = UUID.fromString(String.valueOf(params.get("uuid")));
        } catch (IllegalArgumentException e) {
            return done(false, "invalid player uuid", null);
        }
        String target = String.valueOf(params.getOrDefault("target", "")).trim();
        Player p = proxy.getPlayer(uuid).orElse(null);
        if (p == null) return done(false, "the player is not on this proxy", Map.of("here", false));
        Optional<RegisteredServer> rs = bridge.resolve(p, target);
        if (rs.isEmpty()) {
            if (target.startsWith("group:") && Craftdeck.available()) {
                String g = target.substring(6);
                for (ServiceInfo s : Craftdeck.get().services()) {
                    if (!s.groups().contains(g) || !s.running()) continue;
                    Optional<Component> deny = CraftdeckProxy.check(p, s.name(), false);
                    if (deny.isPresent()) {
                        p.sendMessage(deny.get());
                        return done(false, plain(deny.get()), null);
                    }
                }
                p.sendMessage(bridge.msg("messages.unreachable", null, null));
                return done(false, "no reachable service in group " + g, null);
            }
            p.sendMessage(bridge.msg("messages.unreachable", null, null));
            return done(false, "the proxy does not know " + name(target) + " (unknown or not running)", null);
        }
        String to = rs.get().getServerInfo().getName();
        if (p.getCurrentServer().map(s -> s.getServerInfo().getName().equals(to)).orElse(false)) {
            return done(true, p.getUsername() + " is already on " + to, Map.of("server", to));
        }
        Optional<Component> deny = CraftdeckProxy.check(p, to, false);
        if (deny.isPresent()) {
            p.sendMessage(deny.get());
            return done(false, plain(deny.get()), null);
        }
        // copy(): the timeout ends our wait, not Velocity's own future
        return p.createConnectionRequest(rs.get()).connect().copy()
                .orTimeout(TIMEOUT_SECONDS, TimeUnit.SECONDS)
                .handle((r, e) -> {
                    if (e == null) {
                        Component reason = r.getReasonComponent().orElse(null);
                        String key = notice(r.getStatus(), reason != null);
                        if (key != null) p.sendMessage(bridge.msg(key, to, reason));
                        return outcome(r.getStatus(), p.getUsername(), to, reason == null ? null : plain(reason));
                    }
                    Throwable c = e instanceof CompletionException && e.getCause() != null ? e.getCause() : e;
                    if (c instanceof TimeoutException) {
                        return answer(false, to + " did not answer within " + TIMEOUT_SECONDS + " s (" + p.getUsername() + " may still arrive)", null);
                    }
                    p.sendMessage(bridge.msg("messages.unreachable", to, null));
                    return answer(false, to + " is not reachable" + (c.getMessage() == null ? "" : ": " + c.getMessage()), null);
                });
    }

    /** The answer for the result of a connection attempt. */
    public static Map<String, Object> outcome(ConnectionRequestBuilder.Status status, String player, String to, String reason) {
        return switch (status) {
            case SUCCESS -> answer(true, player + " sent to " + to, Map.of("server", to));
            case ALREADY_CONNECTED -> answer(true, player + " is already on " + to, Map.of("server", to));
            case CONNECTION_IN_PROGRESS -> answer(false, player + " is already connecting to a server", null);
            case CONNECTION_CANCELLED -> answer(false, "the connection to " + to + " was cancelled" + (reason == null ? "" : ": " + reason), null);
            case SERVER_DISCONNECTED -> answer(false, to + " refused " + player + (reason == null ? "" : ": " + reason), null);
        };
    }

    /**
     * The message the player gets after a connection attempt (a setting of the bridge), or null: a server that refused
     * them names its reason ("messages.refused"); a cancelled connection was cancelled by a plugin that tells the player
     * itself (a guard, see {@link VelocityBridge#onPreConnect}); a connection in progress is not an error for them.
     */
    public static String notice(ConnectionRequestBuilder.Status status, boolean reason) {
        if (status != ConnectionRequestBuilder.Status.SERVER_DISCONNECTED) return null;
        return reason ? "messages.refused" : "messages.unreachable";
    }

    static Map<String, Object> answer(boolean ok, String message, Map<String, Object> data) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("ok", ok);
        m.put("message", message);
        m.put("data", data == null ? Map.of() : data);
        return m;
    }

    private static CompletableFuture<Map<String, Object>> done(boolean ok, String message, Map<String, Object> data) {
        return CompletableFuture.completedFuture(answer(ok, message, data));
    }

    private static String name(String target) {
        int i = target.indexOf(':');
        return i >= 0 && !target.startsWith("group:") ? target.substring(i + 1) : target;
    }

    private static String plain(Component c) {
        return PlainTextComponentSerializer.plainText().serialize(c);
    }
}
