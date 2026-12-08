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
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;

/**
 * "player.send" requests of the panel (craftdeck send, /cloud exec send, MCP, SDK sendPlayer from other servers):
 * the proxy tries the connection and answers whether the player arrived. An unknown or unreachable target, a guard
 * that denies it or a server that refuses the player is an error with the reason – never "ok".
 * <p>
 * Runs on an SDK thread (not the proxy's), waits at most {@link #TIMEOUT_SECONDS} for the connection.
 */
public final class SendRequest {

    public static final String OP = "player.send";
    public static final int TIMEOUT_SECONDS = 10;

    private SendRequest() {
    }

    static Map<String, Object> handle(VelocityBridge bridge, ProxyServer proxy, Map<String, Object> params) {
        UUID uuid;
        try {
            uuid = UUID.fromString(String.valueOf(params.get("uuid")));
        } catch (IllegalArgumentException e) {
            return answer(false, "invalid player uuid", null);
        }
        String target = String.valueOf(params.getOrDefault("target", "")).trim();
        Player p = proxy.getPlayer(uuid).orElse(null);
        if (p == null) return answer(false, "the player is not on this proxy", Map.of("here", false));
        Optional<RegisteredServer> rs = bridge.resolve(p, target);
        if (rs.isEmpty()) {
            if (target.startsWith("group:") && Craftdeck.available()) {
                String g = target.substring(6);
                for (ServiceInfo s : Craftdeck.get().services()) {
                    if (!s.groups().contains(g) || !s.running()) continue;
                    Optional<Component> deny = CraftdeckProxy.check(p, s.name(), false);
                    if (deny.isPresent()) return answer(false, plain(deny.get()), null);
                }
                return answer(false, "no reachable service in group " + g, null);
            }
            return answer(false, "the proxy does not know " + name(target) + " (unknown or not running)", null);
        }
        String to = rs.get().getServerInfo().getName();
        if (p.getCurrentServer().map(s -> s.getServerInfo().getName().equals(to)).orElse(false)) {
            return answer(true, p.getUsername() + " is already on " + to, Map.of("server", to));
        }
        Optional<Component> deny = CraftdeckProxy.check(p, to, false);
        if (deny.isPresent()) return answer(false, plain(deny.get()), null);
        try {
            ConnectionRequestBuilder.Result r = p.createConnectionRequest(rs.get()).connect().get(TIMEOUT_SECONDS, TimeUnit.SECONDS);
            Map<String, Object> a = outcome(r.getStatus(), p.getUsername(), to, r.getReasonComponent().map(SendRequest::plain).orElse(null));
            if (!Boolean.TRUE.equals(a.get("ok"))) p.sendMessage(bridge.msg("messages.unreachable", to, null));
            return a;
        } catch (TimeoutException e) {
            return answer(false, to + " did not answer within " + TIMEOUT_SECONDS + " s", null);
        } catch (ExecutionException e) {
            p.sendMessage(bridge.msg("messages.unreachable", to, null));
            Throwable c = e.getCause() == null ? e : e.getCause();
            return answer(false, to + " is not reachable" + (c.getMessage() == null ? "" : ": " + c.getMessage()), null);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return answer(false, "interrupted", null);
        }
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

    static Map<String, Object> answer(boolean ok, String message, Map<String, Object> data) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("ok", ok);
        m.put("message", message);
        m.put("data", data == null ? Map.of() : data);
        return m;
    }

    private static String name(String target) {
        int i = target.indexOf(':');
        return i >= 0 && !target.startsWith("group:") ? target.substring(i + 1) : target;
    }

    private static String plain(Component c) {
        return PlainTextComponentSerializer.plainText().serialize(c);
    }
}
