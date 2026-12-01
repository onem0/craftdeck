# Proxy: server list, tab list, maintenance

The Velocity bridge does what CloudNet's SyncProxy does – configured on the **Proxy** page of the panel (or
`craftdeck proxy …`), applied live without a restart. All texts are [MiniMessage](https://docs.advntr.dev/minimessage/format.html)
and may contain **placeholders** `{name}`.

## Server list (MOTD)

What players see next to the server in their multiplayer list: two lines of **text**, an **icon** (64×64 picture),
the version text, the player count and the hover list. Texts and icons are two lists; every entry can have
**conditions**, and the entries whose conditions hold now take turns.

### Texts and icons

- **Texts** (`motd.variants`): `line1`, `line2` (MiniMessage, placeholders), optional a `name`, an **own icon**
  (`icon`: shown with this text instead of the icon list), an **own version text** (`version`) and **own hover
  lines** (`hover`).
- **Icons** (`motd.icons`): uploaded on the Proxy page (any picture – PNG, JPEG, GIF, WebP, SVG; the browser scales it
  to 64×64, small pixel art stays sharp) or with `craftdeck proxy icon add icon.png` (a 64×64 PNG). Each entry
  refers to an uploaded icon by its id. Without a matching icon the proxy shows Velocity's `server-icon.png`.
- **Maintenance icon** (`maintenance.icon`): the icon during network maintenance (empty = the usual one).

Icons are stored in the panel's database (at most 20 KB each, so the whole server list answer stays below what a
client reads). The proxy fetches the icons it needs once and keeps them in `plugins/craftdeck-bridge/icons/` – they
also work while the panel is down. Icons nothing refers to are removed after a day.

### Conditions

All conditions of an entry must hold; an entry without conditions always holds.

| Condition | Example | Holds … |
|---|---|---|
| `days` | `["sat", "sun"]` | on these days of the week |
| `time` | `"18:00-23:00"`, `"22:00-06:00"` | in this time of day (the end is excluded; past midnight works) |
| `from`, `until` | `"12-24"` … `"12-26"`, `"2026-12-24 18:00"` | from/until this date – without a year every year (also across new year: `12-28` … `01-02`), with a year once; a time may follow; a date without a time counts to the end of that day |
| `minOnline`, `maxOnline` | `50`, `0` | with at least / at most this many players online |
| `hosts` | `["play.example.net", "*.example.org"]` | when the player added the server with this address (`*` = anything; port, case and a trailing dot do not matter) |
| `minVersion`, `maxVersion` | `"1.20.5"`, `"1.20.4"` | for clients of at least / at most this version (unknown versions match neither) |
| `if` | `"event"`, `"!event"`, `"state=running"`, `"state!=off"`, `"count>5"`, `"tps<=19.5"`, `"a && b>2"` | placeholder conditions: set (not empty, `false` or `0`), not set, equal (case ignored), not equal, numbers compared; `&&` joins several |
| `enabled` | `false` | never – the entry is switched off |

Days, times and dates are in the **time zone** `motd.timezone` (empty = the proxy's); `{date}` and `{time}` use it
too. Conditions that are written wrongly never hold (the panel marks them red and does not save them).

### Priority and taking turns

Of the entries that hold, only those with the **highest `priority`** are shown (default 0). Give holiday or event
texts a priority of 10 and the usual texts pause while they hold; a negative priority makes a fallback that is only
shown when nothing else holds. The entries that are left take turns – texts and icons each with their own setting:

| `motd.mode` / `motd.icon-mode` | |
|---|---|
| `rotate` (default) | every `motd.rotate-seconds` / `motd.icon-seconds` the next one – the same for everybody |
| `sequence` | every refresh of a player shows the next one (counted per address, only in memory) |
| `random` | any of them on every refresh |

Players see the server list when they open the multiplayer screen and on every refresh.

The **preview** of the Proxy page shows what the proxy would show for a date and time, a player count, an address
and a client version you choose; badges on every entry say whether it is shown, takes turns, is outranked by a
higher priority, or why it does not hold.

### Other settings

- **Version text** (`motd.version-text`): shown by clients of another version (empty = Velocity's default).
- **Max players** (`motd.max-players`): the shown maximum (0 = unchanged).
- **Hover** (`motd.hover`): the player list in the server list – the names of the players online, or your own lines
  (`motd.hover-lines`).

```sh
craftdeck proxy icon add logo.png --name logo                 # prints the id, e.g. 3f2a…
craftdeck proxy set motd.enabled=true motd.timezone=Europe/Berlin 'motd.icons=[{"icon":"3f2a…"}]' \
  'motd.variants=[{"line1":"<gold>My network","line2":"<gray>{online} online"},
                  {"line1":"<red>Merry Christmas!","line2":"","from":"12-24","until":"12-26","priority":10},
                  {"line1":"<yellow>Please update","line2":"<gray>1.20.5 or newer","maxVersion":"1.20.4","priority":20}]'
```

## Tab list

Header and footer for every player, with **frames** (an animation: the frames take turns every *interval*
milliseconds) and optionally **per group**: players on a service of group `lobby` see the texts set for `lobby`.

```json
{ "lobby": { "header": ["<aqua>Lobby"], "footer": ["{online} online"] } }
```

## Maintenance

- **Network maintenance** (panel → Proxy or Cloud, `craftdeck cloud maintenance on`): nobody may join except players
  with the bypass permission (`craftdeck.maintenance.bypass`, configurable) or on the bypass list (names/UUIDs).
  The server list shows the maintenance texts and the version text (e.g. a red "Maintenance" instead of the player
  count).
- **Group/task maintenance** (`craftdeck cloud group set lobby maintenance=true`): the services of that group/task are
  closed for everybody without bypass; the bridge does not send anyone there.
- **In the game:** `/cloud maintenance on|off [group:NAME|task:NAME]` and `/cloud maintenance bypass add|remove|list`
  – see [commands.md](commands.md).

## Admin command (/cloud)

The bridge also brings the in-game admin command – everything the panel and the CLI do with the cloud, from every
server and the proxy console: [commands.md](commands.md). Settings (section **Admin command**): `command.name`,
`command.aliases`, `command.prefix`, `command.confirm-seconds`, `command.notify`, `command.exec-timeout-seconds`.

## Placeholders

| Placeholder | |
|---|---|
| `{online}`, `{max}` | players on the proxy, shown maximum |
| `{version}` | version text of the ping / the player's version (tab list) |
| `{proxy}`, `{services}` | name of the proxy service, running services |
| `{date}`, `{time}` | date and time (time zone `motd.timezone`, else the proxy's) |
| `{player}`, `{ping}` | tab list: the player and its ping |
| `{server}`, `{group}`, `{group_online}` | tab list: the player's service, its group, players in that group |

Plugins add their own with the SDK – see [sdk.md](sdk.md#placeholders). The Placeholders tab lists all of them with
their current values.
