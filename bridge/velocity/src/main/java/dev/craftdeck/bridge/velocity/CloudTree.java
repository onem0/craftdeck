package dev.craftdeck.bridge.velocity;

import com.mojang.brigadier.arguments.StringArgumentType;
import com.mojang.brigadier.builder.LiteralArgumentBuilder;
import com.mojang.brigadier.builder.RequiredArgumentBuilder;
import com.mojang.brigadier.suggestion.Suggestions;
import com.mojang.brigadier.suggestion.SuggestionsBuilder;
import com.velocitypowered.api.command.CommandSource;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.Locale;
import java.util.TreeSet;
import java.util.concurrent.CompletableFuture;

/**
 * Structure of the in-game admin command (/cloud): sub commands with their permission, usage and tab completion.
 * It does not touch the proxy or the node (see {@link CloudCommand} for that), so it can be unit tested.
 * <p>Every sub command takes the rest of the line as one argument and parses it itself: names like
 * {@code group:lobby} are no valid Brigadier words, and the suggestions depend on the earlier words.
 */
final class CloudTree {
    static final String PERM = "craftdeck.command.cloud";

    /** Live data for the tab completion (must answer from memory, without waiting). */
    interface Data {
        Collection<String> services();

        Collection<String> tasks();

        Collection<String> groups();

        Collection<String> players();

        Collection<String> templates();
    }

    interface Runner {
        void run(Sub sub, CommandSource source, List<String> args);
    }

    @FunctionalInterface
    interface Completer {
        Collection<String> complete(int index, List<String> before, Data data);
    }

    /** A sub command; {@code perm} is the last part of craftdeck.command.cloud.&lt;perm&gt; (null = only the base permission). */
    record Sub(String name, String perm, String usage, String description, boolean args, Completer completer) {
        String permission() {
            return perm == null ? PERM : PERM + "." + perm;
        }
    }

    static final List<String> EXEC_WORDS = List.of("status", "cloud", "server", "module", "network", "events", "audit", "jobs", "job",
            "rules", "perms", "proxy", "priority", "player", "whitelist", "plugin", "world", "version", "update");

    static List<Sub> subs() {
        List<Sub> l = new ArrayList<>();
        l.add(new Sub("help", null, "", "this list", false, null));
        Completer groupOrTask = (i, b, d) -> i == 0 ? join(d.groups(), d.tasks()) : List.of();
        l.add(new Sub("list", "list", "[group|task]", "services with state, players, RAM, uptime", true, groupOrTask));
        l.add(new Sub("services", "list", "[group|task]", "same as list", true, groupOrTask));
        l.add(new Sub("service", "service", "<service>", "details of a service", true, (i, b, d) -> i == 0 ? d.services() : List.of()));
        l.add(new Sub("tasks", "tasks", "", "tasks with their services", false, null));
        l.add(new Sub("task", "task", "<task> [set min|max <n> | enable | disable]", "details of a task, change min/max, switch it on/off", true, (i, b, d) -> switch (i) {
            case 0 -> d.tasks();
            case 1 -> List.of("set", "enable", "disable");
            case 2 -> "set".equals(b.get(1)) ? List.of("min", "max") : List.of();
            case 3 -> "set".equals(b.get(1)) ? List.of("0", "1", "2", "3", "5") : List.of();
            default -> List.of();
        }));
        l.add(new Sub("groups", "groups", "", "groups", false, null));
        l.add(new Sub("start", "start", "<task> [count]", "start new services of a task", true, (i, b, d) -> i == 0 ? d.tasks() : i == 1 ? List.of("1", "2", "3") : List.of()));
        l.add(new Sub("stop", "stop", "<service> [--no-restart] [--warn <seconds>]", "stop a service", true, (i, b, d) -> i == 0 ? d.services() : List.of("--no-restart", "--warn")));
        l.add(new Sub("restart", "restart", "<service> [--warn <seconds>]", "restart a service (a dynamic one is replaced)", true, (i, b, d) -> i == 0 ? d.services() : List.of("--warn")));
        l.add(new Sub("confirm", null, "", "confirm the last action that asked for it", false, null));
        l.add(new Sub("send", "send", "<player|all|here|service:NAME|group:NAME> <service|group:NAME>", "move players to another service", true, (i, b, d) -> switch (i) {
            case 0 -> join(d.players(), List.of("all", "here"), prefixed("service:", d.services()), prefixed("group:", d.groups()));
            case 1 -> join(d.services(), prefixed("group:", d.groups()));
            default -> List.of();
        }));
        l.add(new Sub("connect", "connect", "<service|group:NAME>", "go to a service yourself", true, (i, b, d) -> i == 0 ? join(d.services(), prefixed("group:", d.groups())) : List.of()));
        l.add(new Sub("find", "find", "<player>", "where is a player", true, (i, b, d) -> i == 0 ? d.players() : List.of()));
        l.add(new Sub("players", "players", "[service]", "who is where", true, (i, b, d) -> i == 0 ? d.services() : List.of()));
        l.add(new Sub("cmd", "cmd", "<service> <command…>", "run a console command on a service", true, (i, b, d) -> i == 0 ? d.services() : List.of()));
        l.add(new Sub("copy", "copy", "<service> [group/template]", "copy a service into a template", true, (i, b, d) -> i == 0 ? d.services() : i == 1 ? d.templates() : List.of()));
        l.add(new Sub("maintenance", "maintenance", "[on|off] [group:NAME|task:NAME] | bypass add|remove|list [player]", "maintenance and its bypass list", true, (i, b, d) -> switch (i) {
            case 0 -> List.of("on", "off", "bypass");
            case 1 -> "bypass".equals(b.get(0)) ? List.of("add", "remove", "list") : join(prefixed("group:", d.groups()), prefixed("task:", d.tasks()));
            case 2 -> "bypass".equals(b.get(0)) && !"list".equals(b.get(1)) ? d.players() : List.of();
            default -> List.of();
        }));
        l.add(new Sub("notify", "notify", "[on|off]", "live messages about services", true, (i, b, d) -> i == 0 ? List.of("on", "off") : List.of()));
        l.add(new Sub("exec", "exec", "<craftdeck CLI arguments…>", "anything else the craftdeck CLI can do", true, (i, b, d) -> i == 0 ? EXEC_WORDS : List.of()));
        return l;
    }

    static boolean allowed(CommandSource s, Sub sub) {
        return s.hasPermission(PERM) && s.hasPermission(sub.permission());
    }

    /** The Brigadier tree for one name (the command and each alias get their own). */
    static LiteralArgumentBuilder<CommandSource> build(String name, List<Sub> subs, Data data, Runner runner) {
        Sub help = subs.stream().filter(s -> s.name().equals("help")).findFirst().orElseThrow();
        LiteralArgumentBuilder<CommandSource> root = LiteralArgumentBuilder.<CommandSource>literal(name)
                .requires(s -> s.hasPermission(PERM))
                .executes(ctx -> {
                    runner.run(help, ctx.getSource(), List.of());
                    return 1;
                });
        for (Sub sub : subs) {
            LiteralArgumentBuilder<CommandSource> lit = LiteralArgumentBuilder.<CommandSource>literal(sub.name())
                    .requires(s -> allowed(s, sub))
                    .executes(ctx -> {
                        runner.run(sub, ctx.getSource(), List.of());
                        return 1;
                    });
            if (sub.args()) {
                lit.then(RequiredArgumentBuilder.<CommandSource, String>argument("args", StringArgumentType.greedyString())
                        .suggests((ctx, b) -> suggest(sub, data, b))
                        .executes(ctx -> {
                            runner.run(sub, ctx.getSource(), tokens(StringArgumentType.getString(ctx, "args")));
                            return 1;
                        }));
            }
            root.then(lit);
        }
        return root;
    }

    /** Suggestions for the word that is being typed, from the words before it. */
    static CompletableFuture<Suggestions> suggest(Sub sub, Data data, SuggestionsBuilder b) {
        if (sub.completer() == null) return b.buildFuture();
        String rem = b.getRemaining();
        int cut = rem.lastIndexOf(' ');
        String cur = rem.substring(cut + 1).toLowerCase(Locale.ROOT);
        List<String> before = cut < 0 ? List.of() : tokens(rem.substring(0, cut));
        SuggestionsBuilder at = b.createOffset(b.getStart() + cut + 1);
        Collection<String> cands;
        try {
            cands = sub.completer().complete(before.size(), before, data);
        } catch (RuntimeException e) {
            cands = List.of();
        }
        int n = 0;
        for (String c : new TreeSet<>(cands)) {
            if (c == null || !c.toLowerCase(Locale.ROOT).startsWith(cur)) continue;
            at.suggest(c);
            if (++n >= 60) break;
        }
        return at.buildFuture();
    }

    /** Splits on spaces; "double quotes" keep spaces inside one word. */
    static List<String> tokens(String s) {
        List<String> out = new ArrayList<>();
        StringBuilder cur = new StringBuilder();
        boolean quoted = false, any = false;
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '"') {
                quoted = !quoted;
                any = true;
            } else if (c == ' ' && !quoted) {
                if (any) out.add(cur.toString());
                cur.setLength(0);
                any = false;
            } else {
                cur.append(c);
                any = true;
            }
        }
        if (any) out.add(cur.toString());
        return out;
    }

    @SafeVarargs
    static List<String> join(Collection<String>... cs) {
        List<String> l = new ArrayList<>();
        for (Collection<String> c : cs) l.addAll(c);
        return l;
    }

    static List<String> prefixed(String p, Collection<String> c) {
        return c.stream().map(x -> p + x).toList();
    }
}
