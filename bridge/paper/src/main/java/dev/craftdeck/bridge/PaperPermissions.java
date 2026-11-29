package dev.craftdeck.bridge;

import dev.craftdeck.sdk.internal.SdkRuntime;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import net.luckperms.api.LuckPerms;
import net.luckperms.api.LuckPermsProvider;
import net.luckperms.api.model.user.User;
import net.luckperms.api.query.QueryOptions;
import net.luckperms.api.util.Tristate;

/**
 * LuckPerms on a Paper service: answers the panel's permission check with this server's own LuckPerms (its own
 * server context and cached data) – so the panel can show that a node has the same result on every service.
 * Only loaded when LuckPerms is installed; changes are made on the proxy.
 */
final class PaperPermissions {
    private PaperPermissions() {
    }

    static void register(SdkRuntime rt) {
        rt.handle("perms.check", p -> {
            LuckPerms lp = LuckPermsProvider.get();
            String user = String.valueOf(p.getOrDefault("user", "")).trim();
            String node = String.valueOf(p.getOrDefault("node", "")).trim();
            if (user.isEmpty() || node.isEmpty()) return Map.of("ok", false, "message", "user and node needed");
            try {
                UUID id;
                try {
                    id = UUID.fromString(user);
                } catch (IllegalArgumentException e) {
                    id = lp.getUserManager().lookupUniqueId(user).get(10, TimeUnit.SECONDS);
                }
                if (id == null) return Map.of("ok", false, "message", "unknown player " + user);
                User u = lp.getUserManager().loadUser(id).get(10, TimeUnit.SECONDS);
                QueryOptions q = lp.getContextManager().getStaticQueryOptions();
                Tristate t = u.getCachedData().getPermissionData(q).checkPermission(node);
                return Map.of("ok", true, "message", "", "data", Map.of("user", u.getUsername() == null ? user : u.getUsername(), "node", node,
                        "server", lp.getServerName(), "result", t.name().toLowerCase()));
            } catch (Exception e) {
                return Map.of("ok", false, "message", String.valueOf(e.getCause() != null ? e.getCause().getMessage() : e.getMessage()));
            }
        });
    }

    static Map<String, Object> status() {
        LuckPerms lp = LuckPermsProvider.get();
        return Map.of("version", lp.getPluginMetadata().getVersion(), "server", lp.getServerName());
    }
}
