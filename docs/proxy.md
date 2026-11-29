# Proxy: server list, tab list, maintenance

The Velocity bridge does what CloudNet's SyncProxy does – configured on the **Proxy** page of the panel (or
`craftdeck proxy …`), applied live without a restart. All texts are [MiniMessage](https://docs.advntr.dev/minimessage/format.html)
and may contain **placeholders** `{name}`.

## Server list (MOTD)

- **Variants:** any number of two-line texts. With *rotate* the matching variants take turns every few seconds, with
  *random* every ping shows one of them.
- **Conditions:** a variant with `if: name` is only used while the placeholder `{name}` is non-empty and not
  `false`/`0`; `if: !name` is the opposite. Plugins use that for states – e.g. a variant for "before the opening".
- **Version text:** shown by clients of another version (empty = Velocity's default).
- **Max players:** the shown maximum (0 = unchanged).
- **Hover:** the player list in the server list – the names of the players online, or your own lines.

```sh
craftdeck proxy set motd.enabled=true 'motd.variants=[{"line1":"<gold>My network","line2":"<gray>{online} online"}]'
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
| `{date}`, `{time}` | local date and time of the proxy |
| `{player}`, `{ping}` | tab list: the player and its ping |
| `{server}`, `{group}`, `{group_online}` | tab list: the player's service, its group, players in that group |

Plugins add their own with the SDK – see [sdk.md](sdk.md#placeholders). The Placeholders tab lists all of them with
their current values.
