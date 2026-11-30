# Plugin SDK

Every service in a craftdeck network runs the bridge plugin (`CraftdeckBridge` on Paper, `craftdeck-bridge` on
Velocity). The bridge contains the SDK runtime and connects the service to its node. Your plugins compile against the
small SDK jar (`sdk/dist/craftdeck-sdk-<version>.jar`, Java 21) and use it to:

- **declare settings** – the panel renders a form from your schema and lets admins set values per network, group,
  task or service; your plugin gets the merged values immediately and after every change (live reload),
- offer **actions** (buttons with a parameter form) and report a **status** (values and tables),
- read the **network** (services, groups, players), **send players**, use a **key-value store**, listen to
  **events** and talk to other services over **channels**,
- on Velocity: **deny connections** with a connect guard (gates, maintenance, whitelists …).

Settings, actions and status work the same in the panel, in the CLI (`craftdeck module …`) and in the API
(`/api/v1/modules/…`).

## Setup

`plugin.yml` (Paper) – load after the bridge:

```yaml
depend: [CraftdeckBridge]        # or softdepend, and check Craftdeck.available()
```

Velocity:

```java
@Plugin(id = "my-plugin", dependencies = { @Dependency(id = "craftdeck-bridge") })
```

Compile with the SDK jar on the classpath but do **not** shade it – the bridge provides it at runtime:

```sh
javac --release 21 -cp "craftdeck-sdk-1.0.0.jar:<paper or velocity api>" -d build $(find src -name '*.java')
```

## Settings

```java
import dev.craftdeck.sdk.*;
import dev.craftdeck.sdk.settings.*;

SettingsSchema schema = SettingsSchema.builder()
    .section("general", "General")
        .bool("enabled", true, "Enabled")
        .integer("max-players", 20, "Max players").min(1).max(500)
        .minimessage("messages.welcome", "<green>Welcome, <player>!</green>", "Welcome message")
        .description("Shown on join. MiniMessage, <player> = name.")
    .section("spawn", "Spawn")
        .position("spawn", Map.of("world", "world", "x", 0.5, "y", 64, "z", 0.5), "Spawn point")
        .enumeration("mode", "normal", List.of("easy", "normal", "hard"), "Difficulty")
        .duration("cooldown", "30s", "Cooldown")
        .list("worlds", FieldType.STRING, List.of("world"), "Worlds")
    .build();

Module module = Craftdeck.get().module("greeter", "Greeter");
module.settings(schema, s -> {               // now, and after every change (main thread)
    enabled = s.getBool("enabled", true);
    welcome = s.getString("messages.welcome", "");
    cooldown = s.getDuration("cooldown", Duration.ofSeconds(30));
});
```

Field types: `bool`, `integer`, `decimal`, `string`, `text` (multi-line), `minimessage`, `color` (`#rrggbb`),
`block` (`minecraft:stone`), `material`, `duration` (`30s`, `5m`, `2h`, `1d`), `datetime` (local date-time),
`timezone`, `position` (world, x, y, z, yaw, pitch), `enumeration`, `list` (of a field type), `map`, `json`
(anything structured that has no form of its own). Per field: `.description(…)`, `.min(…)`, `.max(…)`,
`.pattern(regex)`, and translations with `.label(lang, text)` / `.description(lang, text)` (the panel ships
English).

The node validates values against the schema before it stores them. Values are resolved
**defaults < network < group (main group last) < task < service**; `module.settings()` returns the merged values,
`module.overrides()` only what was set at the node.

**Keeping `config.yml`:** plugins that already have a config can build the schema from it and lay the node values
over it – the file stays the fallback and the place for defaults:

```java
SettingsSchema schema = SettingsSchema.fromTree(getConfig().getValues(false) /* nested maps */, Set.of("rewards"));
```

`fromTree` creates a section per top-level key and picks the field type from the value (`messages.*` / `texts.*`
and strings with tags become MiniMessage fields, `#rrggbb` a color, `minecraft:…` a block, `x/y/z` maps a position).
Keys in the second argument stay one JSON field.

**From the game:** `module.setSetting(Scope.TASK, "max-players", 30)` changes a value (only the own service or task
scope); the change comes back through the `onChange` callback on every service of that scope.

## Actions and status

```java
SettingsSchema params = SettingsSchema.builder()
    .section("p", "Parameters").string("player", "", "Player").build();

module.action("reset", "Reset counter", params, p -> {
    counter.reset((String) p.get("player"));
    return Module.ActionResult.ok("reset");
});

module.status(() -> Module.Status.of("greeted", count, "enabled", enabled)
    .table("Top", List.of("Player", "Count"), topRows()));
```

The panel shows actions as buttons (on one or all services that run the module) and polls the status every few
seconds. Handlers run on the main thread. Actions can also be scheduled (automation rule action
`{"type":"module","module":"greeter","action":"reset","params":{}}`) and run from the CLI:

```sh
craftdeck module action greeter reset player=Alex --service lobby-1
craftdeck module set greeter max-players=50 --scope task:Lobby
```

## Network, players, key-value store, events

```java
Craftdeck cd = Craftdeck.get();
ServiceInfo me = cd.self();                       // name "lobby-1", task "Lobby", groups, port, state, players,
                                                  // type (paper, purpur, folia, fabric, vanilla, velocity),
                                                  // proxied() = reachable through the proxy (not vanilla)
cd.group("main").filter(GroupInfo::online)        // is any service of the group running?
    .ifPresent(g -> …);
cd.sendPlayer(player.getUniqueId(), "group:main"); // best service of the group (through the proxy)

KeyValueStore kv = cd.kv(Scope.TASK, "");           // "" = the own task (also GROUP, SERVICE; NETWORK)
kv.set("record", 42);
kv.watch("record", (k, v) -> …);                    // changes from the panel or other services

cd.on("player.join", e -> getLogger().info(e.string("name") + " joined"));
cd.on("service.disconnected", e -> …);          // also service.connected, service.starting/online/stopped/crashed,
                                                 // player.switch/quit, plugin.<type>
cd.subscribe("greeter:sync", e -> …);
cd.publish("greeter:sync", Map.of("hello", "world"));
```

A service may read every scope but only write the network scope and its own scopes (its service, task and groups). Use
`cd.connected()` to tell whether the node is reachable – while it is not, reads come from the bridge's cache and
writes fail (`false`).

## Placeholders

Plugins can add placeholders for the proxy's server list, tab list and maintenance texts ([proxy](proxy.md)):

```java
Craftdeck.get().placeholder("myplugin_round", () -> Integer.toString(round));
Craftdeck.get().placeholder("myplugin_open", () -> open ? "true" : "");   // usable as a server list condition
```

Names: lower case letters, digits and `_`, prefixed with your plugin. On the proxy the value is read live; values of
other services reach the proxy with the next status update (every few seconds). `placeholderValue(name)` and
`placeholders()` read what is known (also other plugins' placeholders).

## Velocity: connect guards

A guard can deny any connection the proxy makes – the first server after login, fallbacks, `/hub`, `/server`, SDK
`sendPlayer`. When the bridge looks for the best service of a group it skips services a guard denies.

```java
import dev.craftdeck.bridge.velocity.CraftdeckProxy;

CraftdeckProxy.addGuard((player, server, group, initial) ->
    closed && group.equals("main") && !player.hasPermission("myplugin.bypass")
        ? Optional.of(Component.text("Not open yet"))
        : Optional.empty());
```

Compile Velocity plugins that use guards against the bridge jar as well (`craftdeck-bridge-velocity-<v>.jar`).

## Conventions

- Module ids: lower case, `a-z0-9-`, one per plugin. Keep keys stable – they are stored at the node.
- A module is owned by the task that registered it first. Running the same plugin on services of a second task needs
  an admin's OK (`craftdeck module providers <id> task:First task:Second`) – otherwise that registration is refused.
- Put defaults into the schema, not into the node; leave the network scope empty unless an admin sets something.
- Never put secrets into settings or the key-value store – they are visible in the panel. Use environment files
  (`envFiles` of a task, mode 600) for credentials.
