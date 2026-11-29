package dev.craftdeck.bridge.velocity;

import com.mojang.brigadier.CommandDispatcher;
import com.mojang.brigadier.suggestion.Suggestion;
import com.velocitypowered.api.command.CommandSource;
import com.velocitypowered.api.permission.Tristate;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.Set;

/** Unit test of the /cloud tree (permissions, tab completion, argument parsing) – run by test/cloudtree/run.sh. */
public final class CloudTreeTest {
    static int fails = 0;

    record Src(Set<String> perms) implements CommandSource {
        @Override
        public Tristate getPermissionValue(String permission) {
            return perms.contains("*") || perms.contains(permission) ? Tristate.TRUE : Tristate.UNDEFINED;
        }
    }

    static final CloudTree.Data DATA = new CloudTree.Data() {
        public Collection<String> services() { return List.of("lobby-1", "lobby-2", "main", "proxy"); }
        public Collection<String> tasks() { return List.of("Lobby", "Main", "Proxy"); }
        public Collection<String> groups() { return List.of("lobby", "main", "proxy"); }
        public Collection<String> players() { return List.of("Alice", "Bob"); }
        public Collection<String> templates() { return List.of("lobby/default", "main/default"); }
    };

    static void check(String name, boolean ok, Object info) {
        System.out.println((ok ? "OK   " : "FAIL ") + name + (ok ? "" : "  -> " + info));
        if (!ok) fails++;
    }

    static List<String> sugg(CommandDispatcher<CommandSource> d, String line, CommandSource s) {
        List<String> out = new ArrayList<>();
        for (Suggestion x : d.getCompletionSuggestions(d.parse(line, s)).join().getList()) out.add(x.getText());
        return out;
    }

    public static void main(String[] a) throws Exception {
        List<String> ran = new ArrayList<>();
        CommandDispatcher<CommandSource> d = new CommandDispatcher<>();
        d.register(CloudTree.build("cloud", CloudTree.subs(), DATA, (sub, src, args) -> ran.add(sub.name() + " " + args)));
        Src admin = new Src(Set.of("*"));
        Src none = new Src(Set.of());
        Src onlyList = new Src(Set.of("craftdeck.command.cloud", "craftdeck.command.cloud.list"));

        check("no permission: /cloud is not even visible", !d.getRoot().getChild("cloud").canUse(none), "visible");
        try {
            d.execute("cloud list", none);
            check("no permission: execution refused", false, "executed");
        } catch (com.mojang.brigadier.exceptions.CommandSyntaxException e) {
            check("no permission: execution refused", true, null);
        }
        // Velocity sends each client only the nodes it may use (requires) – the same filter as here
        List<String> l = d.getRoot().getChild("cloud").getChildren().stream().filter(n -> n.canUse(onlyList)).map(n -> n.getName()).toList();
        check("only the sub commands with permission are suggested", l.contains("list") && l.contains("services") && l.contains("help") && !l.contains("stop") && !l.contains("exec"), l);
        List<String> all = d.getRoot().getChild("cloud").getChildren().stream().filter(n -> n.canUse(admin)).map(n -> n.getName()).toList();
        check("admin sees every sub command", all.containsAll(List.of("list", "service", "tasks", "task", "groups", "start", "stop", "restart", "confirm", "send", "connect", "find", "players", "cmd", "copy", "maintenance", "notify", "exec")), all);
        check("prefix completion: cloud st -> start, stop", sugg(d, "cloud st", admin).equals(List.of("start", "stop")), sugg(d, "cloud st", admin));
        check("start <task>: tasks", sugg(d, "cloud start L", admin).equals(List.of("Lobby")), sugg(d, "cloud start L", admin));
        check("start <task> [count]", sugg(d, "cloud start Lobby ", admin).contains("2"), sugg(d, "cloud start Lobby ", admin));
        check("stop <service>: services", sugg(d, "cloud stop lo", admin).equals(List.of("lobby-1", "lobby-2")), sugg(d, "cloud stop lo", admin));
        check("stop flags", sugg(d, "cloud stop lobby-1 --", admin).containsAll(List.of("--no-restart", "--warn")), sugg(d, "cloud stop lobby-1 --", admin));
        List<String> who = sugg(d, "cloud send ", admin);
        check("send <who>: players, all, here, service:, group:", who.containsAll(List.of("Alice", "Bob", "all", "here", "service:lobby-1", "group:lobby")), who);
        check("send <who> <target>: services and groups", sugg(d, "cloud send all gr", admin).equals(List.of("group:lobby", "group:main", "group:proxy")), sugg(d, "cloud send all gr", admin));
        check("send: case-insensitive player names", sugg(d, "cloud send al", admin).containsAll(List.of("Alice", "all")), sugg(d, "cloud send al", admin));
        check("task <t> set min|max", sugg(d, "cloud task Lobby set ", admin).equals(List.of("max", "min")), sugg(d, "cloud task Lobby set ", admin));
        check("maintenance on group:/task:", sugg(d, "cloud maintenance on t", admin).equals(List.of("task:Lobby", "task:Main", "task:Proxy")), sugg(d, "cloud maintenance on t", admin));
        check("maintenance bypass add <player>", sugg(d, "cloud maintenance bypass add B", admin).equals(List.of("Bob")), sugg(d, "cloud maintenance bypass add B", admin));
        check("copy <service> <template>", sugg(d, "cloud copy lobby-1 l", admin).equals(List.of("lobby/default")), sugg(d, "cloud copy lobby-1 l", admin));
        check("find <player>", sugg(d, "cloud find A", admin).equals(List.of("Alice")), sugg(d, "cloud find A", admin));
        check("exec <cli>", sugg(d, "cloud exec clo", admin).equals(List.of("cloud")), sugg(d, "cloud exec clo", admin));

        d.execute("cloud start Lobby 2", admin);
        d.execute("cloud send group:lobby service:main", admin);
        d.execute("cloud exec cloud task set Lobby \"memory=1G\"", admin);
        d.execute("cloud", admin);
        d.execute("cloud list", onlyList);
        check("arguments reach the runner", ran.equals(List.of("start [Lobby, 2]", "send [group:lobby, service:main]", "exec [cloud, task, set, Lobby, memory=1G]", "help []", "list []")), ran);
        check("tokens: quotes keep spaces", CloudTree.tokens("cmd main say \"hello world\"").equals(List.of("cmd", "main", "say", "hello world")), CloudTree.tokens("cmd main say \"hello world\""));

        System.out.println(fails == 0 ? "RESULT: all OK" : "RESULT: " + fails + " FAILURES");
        System.exit(fails == 0 ? 0 : 1);
    }
}
