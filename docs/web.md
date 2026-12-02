# Web pages of the servers

Many plugins open a small web server of their own: maps (BlueMap, Dynmap, squaremap, Pl3xMap), statistics (Plan),
shops, dashboards. craftdeck makes every such port reachable through **one port of its own**, with a login in front of
it and without opening further ports:

```
http://<panel machine>:<web port>/<server>/<port>/      e.g. http://192.168.1.10:8421/survival/8100/
https://web.example.net/<server>/<port>/                  behind a tunnel or reverse proxy
```

- **Which ports:** every TCP port the server's own java process listens on – except its game port and its RCON port.
  Nothing else on the machine is reachable (not the panel, not SSH, not a database), and a stopped server has no
  pages. The *Web* tab of a server lists its ports, whether they answer HTTP, and the links.
- **Tasks:** `/<task>/<port>/` (the task name in lower case) leads to the first running service of the task – a
  stable address for dynamic services whose ids change (`/earth/8100/` instead of `/earth-2/8100/`).
- **Remote nodes:** services on [remote nodes](nodes.md) work the same way. The panel connects through the node's SSH
  tunnel; the agent opens the connection on the node and only to a port one of its services listens on. No port of
  the node has to be opened.
- **WebSockets** (live maps, chats) are passed through.

## Who may open a page

Set per port in the *Web* tab (or `craftdeck web set`); for a service of a task either for this service or for all
services of its task.

| Access | |
|---|---|
| **Panel password** (default) | only for panel users: **Open** in the *Web* tab (or `craftdeck web link`) logs the browser in with a one-time link (a minute, once). The web port itself never asks for the panel password – a page on the same origin could read the form. A page opened directly shows a link to the panel instead. Without a panel password: the addresses of the panel's allowlist, without a login (like the panel itself) – also when `web.allowlist` lets more addresses in for public pages. |
| **Own password** | its own password, for people without panel access (e.g. a map for the players). Only a bcrypt hash is stored; a new password ends all logins to that page. The panel password does not open it. |
| **Everybody** | no login – only for pages that show nothing private. |
| **Nobody** | the page is not reachable through craftdeck. |

Logins last as long as panel sessions (`sessionHours`, default a week) and are kept in HttpOnly cookies of the web
port: one for panel users (path `/`), one per page with its own password (path of that page). They are signed grants
for the web pages only – never a panel session – and a new panel password or page password ends them. The panel's
own session cookie is not accepted on the web port. 5 wrong page passwords per minute and address are refused for a
minute; logins (also failed ones), one-time links and changes are in the audit log. `/_craftdeck/logout` logs out.
The login pages of the web port cannot be framed (`X-Frame-Options: DENY`, `frame-ancestors 'none'`) and keep no
window handle to other pages (`Cross-Origin-Opener-Policy: same-origin`).

## Settings

Panel → **Settings → Web pages** (or `craftdeck settings set 'web={"publicUrl":"https://web.example.net"}'`):

| Setting | Default | |
|---|---|---|
| `web.enabled` | `true` | the web port is open |
| `web.port` | panel port + 1 (8421) | the port; it is opened on the panel's bind addresses (`panel.bind`) |
| `web.publicUrl` | – | the address the web port is reached under from outside (a tunnel or reverse proxy, e.g. `https://web.example.net`): the panel links there, its host name is accepted, and pages are told they are served over HTTPS |
| `web.allowlist` | the panel's allowlist | who may connect to the web port (CIDR); `0.0.0.0/0` and `::/0` for pages the whole internet may open |

Changes apply at once, without a restart. Host names are checked like on the panel (local addresses,
`panel.allowedHosts`, the host of `web.publicUrl`) – that blocks DNS rebinding.

### Behind a tunnel or reverse proxy

Give the web port a host name of its own and point it at `127.0.0.1:8421` – **never a path below the panel's host
name**. With Cloudflare Tunnel: a public hostname `web.example.net` → `http://127.0.0.1:8421`, then set
`web.publicUrl` to `https://web.example.net`. With nginx/Caddy the same: a server block or site for the web port's
host name that passes everything (including WebSocket upgrades) to `127.0.0.1:8421`.

## What craftdeck changes on the way

To the page:
- the path without the prefix (`/survival/8100/tiles/1.png` → `/tiles/1.png`), the query unchanged;
- `Host: 127.0.0.1:<port>`, plus `X-Forwarded-For`, `X-Forwarded-Host`, `X-Forwarded-Proto` and
  `X-Forwarded-Prefix: /<server>/<port>` (pages that support a prefix can use it);
- **without the cookies of the panel and of the web port** (`craftdeck_*`, `cdweb_*`) – a page never sees a login.

From the page:
- redirects to a path (`Location: /login`) or to the page's own address get the prefix;
- cookies get paths below the prefix and lose their `Domain`; cookies with the names of the panel or the web port are
  dropped;
- `Clear-Site-Data` (it could wipe the panel's cookies of the same host) and `Service-Worker-Allowed` (a service worker
  for other pages) are dropped; everything else stays as the page sends it.

**Pages need relative links.** A page that loads `/assets/app.js` (absolute) instead of `assets/app.js` breaks below
a prefix. Maps like BlueMap and Dynmap work below a sub path; for other pages look for a "base path"/"subdirectory"/
"reverse proxy" setting of the plugin and set it to `/<server>/<port>/`.

## Security

- **Another origin than the panel.** The pages run on the web port, not on the panel's port or host name. A script
  of a page – a plugin, or text a player managed to get into a map or a chat – can neither read the panel nor use its
  API: the panel refuses requests whose `Origin` is not its own, answers no CORS, and its CSRF header cannot be sent
  cross-origin; the session cookie is HttpOnly. This is why pages are never served below the panel's own address.
- What a page *can* do on the same host: set or flood cookies of that host (browsers share cookies between ports).
  At worst that logs you out of the panel; it cannot log anybody in or act as you.
- **All pages share the web port's origin.** Browsers isolate origins, not paths: a script of one page can read and
  use the other pages with the logins of the visitor (e.g. a map with a hole for scripts could read a statistics page
  an admin is logged in to). Give pages you do not trust "Nobody", and do not expose pages of untrusted plugins next
  to pages with private data. Real isolation would need an origin (host name or port) per page.
- The panel password is never typed on the web port (one-time links from the panel instead) – a form on the web
  port that asks for it is not from craftdeck. A page's own password is typed there; it only protects that page.
- Behind a tunnel every visitor arrives from `127.0.0.1`: the allowlist and the login throttle see one address. The
  logins (bcrypt, cost 12 for own passwords) are what protects pages then.
- A service on a node cannot use the agent's connections: they need the agent token and only lead to ports of the
  node's services.

## CLI and API

```sh
craftdeck web                                   # all pages: server, port, HTTP, access, URL
craftdeck web show survival                     # one server (and its task address)
craftdeck web set survival 8100 public          # everybody
craftdeck web set earth-2 8100 password --for task --password 'map-for-players'   # all services of its task
craftdeck web set survival 8804 off
craftdeck web set survival 8100 default         # back to the panel password
craftdeck web link survival 8804                # one-time link (a minute) that logs a browser in for panel users
```

`GET /api/v1/servers/:id/web`, `PUT /api/v1/servers/:id/web/:port`, `GET /api/v1/webs`, `POST /api/v1/web/ticket`
(one-time link); the settings are `web` in
`GET/PUT /api/v1/settings` ([api.md](api.md)).
