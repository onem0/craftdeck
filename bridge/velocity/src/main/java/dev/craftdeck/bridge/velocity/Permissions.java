package dev.craftdeck.bridge.velocity;

import dev.craftdeck.sdk.internal.SdkRuntime;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;
import net.luckperms.api.LuckPerms;
import net.luckperms.api.LuckPermsProvider;
import net.luckperms.api.context.Context;
import net.luckperms.api.context.ImmutableContextSet;
import net.luckperms.api.model.PermissionHolder;
import net.luckperms.api.model.group.Group;
import net.luckperms.api.model.user.User;
import net.luckperms.api.node.Node;
import net.luckperms.api.node.NodeType;
import net.luckperms.api.node.matcher.NodeMatcher;
import net.luckperms.api.node.types.InheritanceNode;
import net.luckperms.api.node.types.MetaNode;
import net.luckperms.api.node.types.PrefixNode;
import net.luckperms.api.node.types.SuffixNode;
import net.luckperms.api.node.types.WeightNode;
import net.luckperms.api.query.QueryOptions;
import net.luckperms.api.track.Track;
import net.luckperms.api.util.Tristate;

/**
 * Permissions of the whole network through LuckPerms on the proxy. Everything goes through the LuckPerms API (never
 * around it into the database); LuckPerms' messaging tells the other servers about changes. Only loaded when the
 * LuckPerms plugin is present. Requests come from the node ("perms.*").
 */
final class Permissions {
    private static final long TIMEOUT = 10;

    private Permissions() {
    }

    static void register(SdkRuntime rt) {
        rt.handle("perms.info", p -> ok(info()));
        rt.handle("perms.group", p -> ok(group(need(p, "group"))));
        rt.handle("perms.users", p -> ok(users()));
        rt.handle("perms.user", p -> ok(user(need(p, "user"))));
        rt.handle("perms.who", p -> ok(who(need(p, "node"))));
        rt.handle("perms.check", p -> ok(check(need(p, "user"), need(p, "node"), str(p.get("server")))));
        rt.handle("perms.apply", Permissions::apply);
    }

    private static LuckPerms lp() {
        return LuckPermsProvider.get();
    }

    // ------------------------------------------------------------------ read

    private static Map<String, Object> info() {
        List<Map<String, Object>> groups = new ArrayList<>();
        for (Group g : lp().getGroupManager().getLoadedGroups().stream().sorted(Comparator.comparing(Group::getName)).toList()) {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("name", g.getName());
            m.put("displayName", g.getDisplayName() == null ? "" : g.getDisplayName());
            m.put("weight", g.getWeight().orElse(0));
            m.put("prefix", nz(g.getCachedData().getMetaData().getPrefix()));
            m.put("suffix", nz(g.getCachedData().getMetaData().getSuffix()));
            m.put("parents", g.getNodes(NodeType.INHERITANCE).stream().map(InheritanceNode::getGroupName).distinct().toList());
            m.put("nodes", g.getNodes().stream().filter(n -> n.getType() == NodeType.PERMISSION).count());
            groups.add(m);
        }
        List<Map<String, Object>> tracks = lp().getTrackManager().getLoadedTracks().stream().sorted(Comparator.comparing(Track::getName))
                .map(t -> Map.<String, Object>of("name", t.getName(), "groups", t.getGroups())).toList();
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("server", lp().getServerName());
        out.put("version", lp().getPluginMetadata().getVersion());
        out.put("messaging", lp().getMessagingService().map(ms -> ms.getName()).orElse("none"));
        out.put("groups", groups);
        out.put("tracks", tracks);
        return out;
    }

    private static Map<String, Object> group(String name) {
        Group g = loadGroup(name);
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("name", g.getName());
        m.put("displayName", g.getDisplayName() == null ? "" : g.getDisplayName());
        m.put("weight", g.getWeight().orElse(0));
        m.put("nodes", nodes(g.getNodes()));
        return m;
    }

    private static List<Map<String, Object>> nodes(Collection<Node> nodes) {
        List<Map<String, Object>> out = new ArrayList<>();
        for (Node n : nodes) {
            if (n.getKey().startsWith("meta.lp-editor")) continue;
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("type", n.getType().name().toLowerCase());
            m.put("key", n.getKey());
            m.put("value", n.getValue());
            if (n instanceof InheritanceNode i) m.put("group", i.getGroupName());
            if (n instanceof PrefixNode x) { m.put("text", x.getMetaValue()); m.put("priority", x.getPriority()); }
            if (n instanceof SuffixNode x) { m.put("text", x.getMetaValue()); m.put("priority", x.getPriority()); }
            if (n instanceof MetaNode x) { m.put("metaKey", x.getMetaKey()); m.put("metaValue", x.getMetaValue()); }
            if (n instanceof WeightNode x) m.put("weight", x.getWeight());
            Map<String, List<String>> ctx = new LinkedHashMap<>();
            for (Context c : n.getContexts()) ctx.computeIfAbsent(c.getKey(), k -> new ArrayList<>()).add(c.getValue());
            m.put("contexts", ctx);
            m.put("expiry", n.getExpiry() == null ? null : n.getExpiry().getEpochSecond());
            out.add(m);
        }
        out.sort(Comparator.comparing((Map<String, Object> x) -> String.valueOf(x.get("type"))).thenComparing(x -> String.valueOf(x.get("key"))));
        return out;
    }

    /** Users that have any group or node of their own (everyone else only has "default"). */
    private static List<Map<String, Object>> users() {
        Map<UUID, Collection<Node>> all = get(lp().getUserManager().searchAll(NodeMatcher.type(NodeType.INHERITANCE)).thenApply(m -> {
            Map<UUID, Collection<Node>> c = new LinkedHashMap<>();
            m.forEach((k, v) -> c.put(k, new ArrayList<>(v)));
            return c;
        }));
        List<Map<String, Object>> out = new ArrayList<>();
        for (Map.Entry<UUID, Collection<Node>> e : all.entrySet()) {
            String name = get(lp().getUserManager().lookupUsername(e.getKey()));
            out.add(Map.of("uuid", e.getKey().toString(), "name", name == null ? "" : name,
                    "groups", e.getValue().stream().map(n -> ((InheritanceNode) n).getGroupName() + (n.getContexts().isEmpty() ? "" : " " + n.getContexts())).toList()));
        }
        out.sort(Comparator.comparing(x -> String.valueOf(x.get("name")).toLowerCase()));
        return out;
    }

    private static Map<String, Object> user(String nameOrUuid) {
        User u = loadUser(nameOrUuid);
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("uuid", u.getUniqueId().toString());
        m.put("name", nz(u.getUsername()));
        m.put("primaryGroup", u.getPrimaryGroup());
        m.put("nodes", nodes(u.getNodes()));
        m.put("prefix", nz(u.getCachedData().getMetaData().getPrefix()));
        return m;
    }

    /** Who has a node directly (groups and users, with contexts) – inherited holders are found with "check". */
    private static List<Map<String, Object>> who(String node) {
        List<Map<String, Object>> out = new ArrayList<>();
        NodeMatcher<Node> nm = NodeMatcher.key(node);
        get(lp().getGroupManager().searchAll(nm)).forEach((g, ns) -> ns.forEach(n -> out.add(holder("group", g, n))));
        Map<UUID, ? extends Collection<? extends Node>> users = get(lp().getUserManager().searchAll(nm));
        users.forEach((u, ns) -> {
            String name = get(lp().getUserManager().lookupUsername(u));
            ns.forEach(n -> { Map<String, Object> h = holder("user", name == null ? u.toString() : name, n); h.put("uuid", u.toString()); out.add(h); });
        });
        // groups that inherit one of the holder groups get it too
        Set<String> direct = new java.util.HashSet<>();
        for (Map<String, Object> h : out) if ("group".equals(h.get("type")) && Boolean.TRUE.equals(h.get("value"))) direct.add(String.valueOf(h.get("name")));
        for (Group g : lp().getGroupManager().getLoadedGroups()) {
            if (direct.contains(g.getName())) continue;
            Tristate t = g.getCachedData().getPermissionData(QueryOptions.nonContextual()).checkPermission(node);
            if (t != Tristate.UNDEFINED && !out.stream().anyMatch(h -> "group".equals(h.get("type")) && g.getName().equals(h.get("name")))) {
                Map<String, Object> h = new LinkedHashMap<>();
                h.put("type", "group");
                h.put("name", g.getName());
                h.put("value", t.asBoolean());
                h.put("contexts", Map.of());
                h.put("inherited", true);
                out.add(h);
            }
        }
        return out;
    }

    private static Map<String, Object> holder(String type, String name, Node n) {
        Map<String, Object> h = new LinkedHashMap<>();
        h.put("type", type);
        h.put("name", name);
        h.put("value", n.getValue());
        Map<String, List<String>> ctx = new LinkedHashMap<>();
        for (Context c : n.getContexts()) ctx.computeIfAbsent(c.getKey(), k -> new ArrayList<>()).add(c.getValue());
        h.put("contexts", ctx);
        h.put("expiry", n.getExpiry() == null ? null : n.getExpiry().getEpochSecond());
        return h;
    }

    /** The effective value of a node for a user in a server context (default: this proxy's server name). */
    private static Map<String, Object> check(String user, String node, String server) {
        User u = loadUser(user);
        String ctx = server == null || server.isBlank() ? lp().getServerName() : server;
        QueryOptions q = QueryOptions.contextual(ImmutableContextSet.of("server", ctx));
        Tristate t = u.getCachedData().getPermissionData(q).checkPermission(node);
        return Map.of("user", nz(u.getUsername()), "node", node, "server", ctx, "result", t.name().toLowerCase());
    }

    // ------------------------------------------------------------------ write

    /** Applies one change: {op, ...}. */
    private static Map<String, Object> apply(Map<String, Object> p) {
        String op = need(p, "op");
        String msg = switch (op) {
            case "group.create" -> { get(lp().getGroupManager().createAndLoadGroup(group(p))); yield "group " + group(p) + " created"; }
            case "group.delete" -> { get(lp().getGroupManager().deleteGroup(loadGroup(group(p)))); yield "group " + group(p) + " deleted"; }
            case "group.node.set" -> modGroup(p, h -> h.data().add(node(p)));
            case "group.node.unset" -> modGroup(p, h -> h.data().remove(nodeForRemoval(p)));
            case "group.parent.add" -> modGroup(p, h -> h.data().add(inherit(p)));
            case "group.parent.remove" -> modGroup(p, h -> h.data().remove(inherit(p)));
            case "group.weight" -> modGroup(p, h -> { h.data().clear(NodeType.WEIGHT::matches); h.data().add(WeightNode.builder(num(p.get("weight"))).build()); });
            case "group.displayname" -> modGroup(p, h -> { h.data().clear(NodeType.DISPLAY_NAME::matches); String v = str(p.get("value")); if (!v.isBlank()) h.data().add(net.luckperms.api.node.types.DisplayNameNode.builder(v).build()); });
            case "group.prefix", "user.prefix" -> modHolder(p, h -> { h.data().clear(ctx(p), NodeType.PREFIX::matches); String v = str(p.get("value")); if (!v.isEmpty()) h.data().add(PrefixNode.builder(v, num(p.get("priority"))).context(ctx(p)).build()); });
            case "group.suffix", "user.suffix" -> modHolder(p, h -> { h.data().clear(ctx(p), NodeType.SUFFIX::matches); String v = str(p.get("value")); if (!v.isEmpty()) h.data().add(SuffixNode.builder(v, num(p.get("priority"))).context(ctx(p)).build()); });
            case "group.meta.set", "user.meta.set" -> modHolder(p, h -> { String k = need(p, "key"); h.data().clear(ctx(p), NodeType.META.predicate(m -> m.getMetaKey().equals(k))); h.data().add(MetaNode.builder(k, str(p.get("value"))).context(ctx(p)).build()); });
            case "group.meta.unset", "user.meta.unset" -> modHolder(p, h -> { String k = need(p, "key"); h.data().clear(ctx(p), NodeType.META.predicate(m -> m.getMetaKey().equals(k))); });
            case "user.node.set" -> modUser(p, h -> h.data().add(node(p)));
            case "user.node.unset" -> modUser(p, h -> h.data().remove(nodeForRemoval(p)));
            case "user.group.add" -> modUser(p, h -> h.data().add(inherit(p)));
            case "user.group.remove" -> modUser(p, h -> h.data().remove(inherit(p)));
            case "user.primary" -> modUser(p, h -> { if (!h.setPrimaryGroup(need(p, "group")).wasSuccessful()) throw new IllegalArgumentException("the user is not in that group"); });
            case "track.create" -> {
                String n = need(p, "track").toLowerCase();
                if (get(lp().getTrackManager().loadTrack(n)).isPresent()) throw new IllegalArgumentException("track " + n + " already exists");
                get(lp().getTrackManager().createAndLoadTrack(n));
                pushTracks();
                yield "track " + n + " created";
            }
            case "track.delete" -> { get(lp().getTrackManager().deleteTrack(track(p))); pushTracks(); yield "track deleted"; }
            case "track.append" -> { Track t = track(p); String m = TrackOps.append(t, loadGroup(group(p))); saveTrack(t); yield m; }
            case "track.remove" -> { Track t = track(p); String m = TrackOps.remove(t, group(p)); saveTrack(t); yield m; }
            case "track.insert" -> { Track t = track(p); String m = TrackOps.insert(t, loadGroup(group(p)), TrackOps.position(p.get("position"))); saveTrack(t); yield m; }
            case "user.promote" -> {
                Track t = track(p);
                User u = loadUser(need(p, "user"));
                var r = t.promote(u, ctx(p));
                get(lp().getUserManager().saveUser(u));
                push(u);
                yield "promote: " + r.getStatus().name().toLowerCase() + r.getGroupTo().map(g -> " -> " + g).orElse("");
            }
            case "user.demote" -> {
                Track t = track(p);
                User u = loadUser(need(p, "user"));
                var r = t.demote(u, ctx(p));
                get(lp().getUserManager().saveUser(u));
                push(u);
                yield "demote: " + r.getStatus().name().toLowerCase() + r.getGroupTo().map(g -> " -> " + g).orElse("");
            }
            default -> throw new IllegalArgumentException("unknown op " + op);
        };
        return Map.of("ok", true, "message", msg, "data", Map.of());
    }

    private static String modGroup(Map<String, Object> p, Consumer<Group> change) {
        String name = group(p);
        loadGroup(name);
        get(lp().getGroupManager().modifyGroup(name, change));
        lp().getMessagingService().ifPresent(ms -> ms.pushUpdate());
        return "group " + name + " updated";
    }

    /** Saves a changed track and tells the other servers through LuckPerms' messaging (like group changes). */
    private static void saveTrack(Track t) {
        get(lp().getTrackManager().saveTrack(t));
        pushTracks();
    }

    private static void pushTracks() {
        lp().getMessagingService().ifPresent(ms -> ms.pushUpdate());
    }

    private static String modUser(Map<String, Object> p, Consumer<User> change) {
        User u = loadUser(need(p, "user"));
        get(lp().getUserManager().modifyUser(u.getUniqueId(), change));
        push(lp().getUserManager().getUser(u.getUniqueId()));
        return "user " + nz(u.getUsername()) + " updated";
    }

    private static String modHolder(Map<String, Object> p, Consumer<PermissionHolder> change) {
        return need(p, "op").startsWith("user.") ? modUser(p, change::accept) : modGroup(p, change::accept);
    }

    private static void push(User u) {
        if (u != null) lp().getMessagingService().ifPresent(ms -> ms.pushUserUpdate(u));
    }

    // ------------------------------------------------------------------ helpers

    private static Node node(Map<String, Object> p) {
        var b = Node.builder(need(p, "node")).value(!Boolean.FALSE.equals(p.get("value"))).context(ctx(p));
        Long exp = expiry(p);
        if (exp != null) b.expiry(exp);
        return b.build();
    }

    private static Node nodeForRemoval(Map<String, Object> p) {
        // removal matches key + contexts; the value and expiry of the stored node do not matter
        Long exp = expiry(p);
        var b = Node.builder(need(p, "node")).context(ctx(p));
        if (exp != null) b.expiry(exp);
        return b.build();
    }

    private static InheritanceNode inherit(Map<String, Object> p) {
        String g = p.containsKey("parent") ? need(p, "parent") : need(p, "group");
        var b = InheritanceNode.builder(g).context(ctx(p));
        Long exp = expiry(p);
        if (exp != null) b.expiry(exp);
        return b.build();
    }

    /** Absolute expiry (epoch seconds) from "expiry" or "duration" (seconds from now); null = permanent. */
    private static Long expiry(Map<String, Object> p) {
        if (p.get("expiry") instanceof Number n && n.longValue() > 0) return n.longValue();
        if (p.get("duration") instanceof Number n && n.longValue() > 0) return Instant.now().getEpochSecond() + n.longValue();
        return null;
    }

    /** Contexts: {"server": "lobby", "world": "world"} (values may be lists). */
    @SuppressWarnings("unchecked")
    private static ImmutableContextSet ctx(Map<String, Object> p) {
        var b = ImmutableContextSet.builder();
        if (p.get("contexts") instanceof Map<?, ?> m) {
            for (Map.Entry<?, ?> e : m.entrySet()) {
                String k = String.valueOf(e.getKey()).trim().toLowerCase();
                if (k.isEmpty()) continue;
                if (e.getValue() instanceof List<?> l) { for (Object v : l) if (!String.valueOf(v).isBlank()) b.add(k, String.valueOf(v).trim()); }
                else if (e.getValue() != null && !String.valueOf(e.getValue()).isBlank()) b.add(k, String.valueOf(e.getValue()).trim());
            }
        }
        String server = str(p.get("server"));
        if (!server.isBlank()) b.add("server", server);
        return b.build();
    }

    private static Group loadGroup(String name) {
        Group g = get(lp().getGroupManager().loadGroup(name)).orElse(null);
        if (g == null) throw new IllegalArgumentException("unknown group " + name);
        return g;
    }

    private static Track track(Map<String, Object> p) {
        Track t = get(lp().getTrackManager().loadTrack(need(p, "track"))).orElse(null);
        if (t == null) throw new IllegalArgumentException("unknown track " + p.get("track"));
        return t;
    }

    private static User loadUser(String nameOrUuid) {
        UUID id;
        try {
            id = UUID.fromString(nameOrUuid);
        } catch (IllegalArgumentException e) {
            id = get(lp().getUserManager().lookupUniqueId(nameOrUuid));
        }
        if (id == null) throw new IllegalArgumentException("unknown player " + nameOrUuid + " (LuckPerms only knows players that joined once)");
        return get(lp().getUserManager().loadUser(id));
    }

    private static String group(Map<String, Object> p) {
        String g = need(p, "group").toLowerCase();
        if (!g.matches("[a-z0-9_-]{1,36}")) throw new IllegalArgumentException("group name: a-z, 0-9, _ or -");
        return g;
    }

    private static <T> T get(CompletableFuture<T> f) {
        try {
            return f.get(TIMEOUT, TimeUnit.SECONDS);
        } catch (Exception e) {
            Throwable c = e.getCause() != null ? e.getCause() : e;
            throw new IllegalStateException(c.getMessage() == null ? c.toString() : c.getMessage(), c);
        }
    }

    private static String need(Map<String, Object> p, String k) {
        String v = str(p.get(k));
        if (v.isBlank()) throw new IllegalArgumentException(k + " missing");
        return v.trim();
    }

    private static int num(Object o) {
        return o instanceof Number n ? n.intValue() : o == null ? 0 : Integer.parseInt(String.valueOf(o).trim());
    }

    private static String str(Object o) {
        return o == null ? "" : String.valueOf(o);
    }

    private static String nz(String s) {
        return s == null ? "" : s;
    }

    private static Map<String, Object> ok(Object data) {
        return Map.of("ok", true, "message", "", "data", data);
    }

    /** Status for the panel (used by the bridge's serverStatus): version and server name of LuckPerms. */
    static Map<String, Object> status() {
        return Map.of("version", lp().getPluginMetadata().getVersion(), "server", lp().getServerName());
    }
}
