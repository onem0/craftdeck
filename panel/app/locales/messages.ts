// UI texts. craftdeck ships English; add another language by adding a dictionary with the same keys.
export type Lang = 'en'

const en = {
  common: {
    save: 'Save', cancel: 'Cancel', delete: 'Delete', edit: 'Edit', add: 'Add', reload: 'Reload', refresh: 'Refresh',
    yes: 'Yes', no: 'No', on: 'On', off: 'Off', error: 'Error', done: 'Done', saved: 'Saved', loading: 'Loading …', search: 'Search',
    running: 'running', stopped: 'stopped', starting: 'starting', online: 'online', offline: 'offline', none: 'none', actions: 'Actions',
    start: 'Start', stop: 'Stop', restart: 'Restart', confirm: 'Confirm', close: 'Close', details: 'Details', name: 'Name', value: 'Value',
    restartRequired: 'Restart needed for the change to take effect', players: 'Players', version: 'Version', unknown: 'unknown', enabled: 'enabled', disabled: 'disabled',
    open: 'open', closed: 'closed', raw: 'Raw', form: 'Form', back: 'Back', next: 'Next', create: 'Create', server: 'Server', all: 'All'
  },
  nav: { dashboard: 'Dashboard', cloud: 'Cloud', servers: 'Servers', modules: 'Modules', automation: 'Automation', mcp: 'MCP', audit: 'Audit log', settings: 'Settings', updates: 'Updates', proxy: 'Proxy', permissions: 'Permissions', logout: 'Log out' },
  login: { title: 'Log in', password: 'Password', submit: 'Log in', wrong: 'Wrong password' },
  dashboard: {
    services: 'Services running',
    title: 'Dashboard', host: 'Host', cpu: 'CPU', temp: 'Temperature', fan: 'Fan', load: 'Load', memory: 'RAM', disk: 'Disk', uptime: 'Uptime',
    ok: 'ok', tps: 'TPS', mspt: 'MSPT', ram: 'RAM', proc: 'Process', noPlayers: 'nobody online',
    network: 'Network'
  },
  server: {
    tabs: { overview: 'Overview', console: 'Console', players: 'Players', properties: 'server.properties', files: 'Files', jvm: 'JVM & CPU', plugins: 'Plugins', mods: 'Mods', worlds: 'Worlds', updates: 'Updates', logs: 'Logs' },
    software: 'Software',
    status: 'Status', pid: 'PID', tmux: 'tmux session', port: 'Port', dir: 'Directory', autostart: 'Autostart after a reboot', autostartHint: 'Starts the server once after every boot (default: off).',
    stopWarning: 'Warning time when players are online (seconds)', displayName: 'Display name', warnTitle: 'Players online', warnText: '{n} player(s) online. They are warned and disconnected after {s} s (on a restart they are sent to the lobby).',
    stopConfirm: 'Really stop {name}?', restartConfirm: 'Really restart {name}?', new: 'New server', remove: 'Remove server',
    forceStop: 'Force stop', forceStopHint: 'Kills the process of {name} at once – for a server that hangs and does not react to stop. Whatever it has not saved yet is lost.', forceStopped: '{name} was force stopped',
    removeText: 'The server is stopped, removed from Velocity and its directory is moved to ~/.craftdeck/archive (not deleted). Type the id to confirm:',
    pending: 'Changes are waiting for a restart', productionHint: 'Production server – players may be online.',
    register: 'Register an existing server', registerHint: 'For servers that already exist. Nothing in the directory is changed (if start.sh is missing, a simple one is created).', role: 'Role', type: 'Type', unregister: 'Remove from the panel'
  },
  console: { placeholder: 'Command (without /) …', send: 'Send', paused: 'paused', follow: 'Follow', clear: 'Clear', rcon: 'Output', viaConsole: 'Commands go to the server console; the output appears in the log.' },
  players: { online: 'Online', kick: 'Kick', ban: 'Ban', pardon: 'Pardon', op: 'Make op', deop: 'Remove op', whitelistAdd: 'Add to whitelist', whitelistRemove: 'Remove from whitelist', gamemode: 'Game mode', reason: 'Reason', ops: 'Operators', whitelist: 'Whitelist', banned: 'Banned', whitelistOn: 'Whitelist enabled', network: 'Whole network (Velocity)', name: 'Player name' },
  props: { search: 'Search setting …', unknownKeys: 'Other entries', saveHint: 'Saved. Restart the server for it to take effect.', categories: { network: 'Network', gameplay: 'Gameplay', world: 'World', players: 'Players', performance: 'Performance', security: 'Security', other: 'Other' } },
  files: {
    up: 'Up', editing: 'Editing', notEditable: 'Not editable in the editor', saved: 'Saved (backup created)', download: 'Download', size: 'Size', modified: 'Modified', unsaved: 'Unsaved changes',
    yamlEditor: 'YAML editor', discard: 'Discard changes', newFolder: 'New folder', newFile: 'New file', upload: 'Upload files', uploadFolder: 'Upload folder', refresh: 'Refresh',
    rename: 'Rename', delete: 'Delete', name: 'Name', selected: '{n} selected', selectAll: 'Select all', empty: 'This folder is empty',
    deleteConfirm: 'Delete {n} item(s)? They are moved to the panel backups, not deleted for good.', deleted: '{n} item(s) deleted (kept in the backups)',
    uploading: 'Uploading {i}/{n}: {name}', uploaded: '{n} file(s) uploaded', uploadFailed: '{n} file(s) failed', replaceConfirm: 'These already exist and will be replaced (the old files are backed up): {names}. Continue?',
    dropHere: 'Drop files or folders to upload them into {path}', root: 'the top folder', newFileHint: 'Only text files (.yml, .json, .txt, …) can be created here'
  },
  yaml: {
    search: 'Search key or value …', expandAll: 'Expand all', collapseAll: 'Collapse all', undo: 'Undo', header: 'Comment at the top of the file',
    parseError: 'The file is not valid YAML – the YAML editor cannot show it', line: 'line {n}', editAsText: 'Edit as text', multiDoc: 'Files with several YAML documents (---) can only be edited as text',
    empty: 'The file is empty.', noMatch: 'Nothing found', addKey: 'Add key', addItem: 'Add item', remove: 'Remove', keyName: 'Key',
    types: { text: 'Text', number: 'Number', bool: 'On/Off', list: 'List', section: 'Section' },
    reformatted: 'This change could not be made in place – the file was rewritten by the YAML library (formatting may differ).', readonly: 'Shown only – edit this value as text',
    invalidNumber: 'Not a number'
  },
  jvm: { title: 'Java (start.sh)', xms: 'Initial RAM (-Xms)', xmx: 'Max RAM (-Xmx)', flags: 'Other JVM flags', line: 'Start line', cpuTitle: 'CPU & priority', cpus: 'CPU cores (taskset)', cpusHint: 'e.g. 0,1 or 2-3, empty = all', weight: 'CPU weight (1–10000)', memoryLow: 'RAM protection (MemoryLow)', now: 'Current', apply: 'Apply', applyAll: 'Apply all priorities' },
  plugins: { installed: 'Installed', search: 'Search Modrinth', upload: 'Upload jar', enable: 'Enable', disable: 'Disable', remove: 'Remove', install: 'Install', checkUpdates: 'Check for updates', update: 'Update', updateAvailable: 'Update available', upToDate: 'up to date', notOnModrinth: 'not on Modrinth', config: 'Configuration', fits: 'Fitting for {v}', downloads: 'downloads', removeConfirm: 'Remove {name}? The jar is moved to ~/.craftdeck/backups.', deps: 'Required dependencies are installed too.' },
  worlds: { level: 'Active world', dimensions: 'Dimensions', size: 'Size', gamerules: 'Gamerules', loadRules: 'Load gamerules', border: 'World border', borderSize: 'Diameter', time: 'Time', weather: 'Weather', radius: 'Radius', shape: 'Shape', center: 'Centre', progress: 'Progress', start: 'Start', pause: 'Pause', continue: 'Continue', cancel: 'Cancel', paused: 'paused/cancelled', nether: 'Nether', end: 'End', openIt: 'Open', closeIt: 'Close', newWorld: 'New world', seed: 'Seed', type: 'World type', generator: 'Generator settings (JSON)', archiveOld: 'Archive an existing world with the same name', folders: 'World folders', switch: 'Activate', archive: 'Archive', mustStop: 'The server must be stopped for this.', worldName: 'World name' },
  updates: { current: 'Installed', latest: 'Latest stable build', check: 'Check', install: 'Install', hint: 'Downloads the latest stable build of the same version (hash verified), the old jar is kept as a backup. Restart afterwards.', newer: 'Newer versions (manual)', unknownJar: 'Jar not known to the download API (custom/older build?)' },
  wizard: {
    software: 'Server software', memoryHint: 'Maximum heap (-Xmx), e.g. 512M, 1536M or 2G', memoryInvalid: 'Whole MB or GB, at least 128M – e.g. 512M or 2G',
    allInterfaces: 'all interfaces', versionsFailed: 'The versions could not be loaded (download API not reachable) – try again later.',
    noProxy: '{s} cannot sit behind the Velocity proxy (it has no forwarding): it becomes a server of its own with online mode on this port (all interfaces), and players connect to it directly. It gets no RCON – the panel sends commands to its console.',
    fabricProxy: 'Behind the proxy, craftdeck puts FabricProxy-Lite and the Fabric API into mods/ (Modrinth, sha512) for Velocity forwarding.',
    title: 'New server', id: 'Id (short, e.g. survival2)', name: 'Display name', version: 'Minecraft version', memory: 'Max RAM', port: 'Port', world: 'World', gamemode: 'Game mode', difficulty: 'Difficulty', maxPlayers: 'Max players', viewDistance: 'View distance', motd: 'MOTD', velocity: 'Register in Velocity (modern forwarding)', tryList: 'Add to the try list (fallback)', autostart: 'Autostart after boot', eula: 'I accept the Minecraft EULA (aka.ms/MinecraftEULA)', create: 'Create server', log: 'Progress' },
  cloud: {
    title: 'Cloud', services: 'Services', tasks: 'Tasks', groups: 'Groups', nodes: 'Nodes', templates: 'Templates', events: 'Recent events',
    maintenance: 'Network maintenance', maintenanceOn: 'Maintenance', maintenanceHint: 'A flag for the whole network; plugins enforce it (e.g. a maintenance module).',
    state: 'State', desired: 'Desired', task: 'Task', group: 'Group', node: 'Node', port: 'Port', players: 'Players', dynamic: 'dynamic', static: 'static',
    launch: 'Start one more', stopAll: 'Stop all', newTask: 'New task', newGroup: 'New group', newTemplate: 'New template', edit: 'Edit', save: 'Save',
    min: 'Min', max: 'Max', memory: 'Memory', version: 'Version', type: 'Type', templatesOf: 'Templates (group/name, in order)', fallback: 'Fallback group (players land here)',
    restart: 'Restart policy', restartMode: 'When a service stops by itself', restartModes: { always: 'always restart / replace', 'on-crash': 'only after a crash', never: 'never' },
    delay: 'Delay (s)', maxRestarts: 'Max restarts', window: 'within (minutes)', inMaintenance: 'During maintenance', autoscale: 'Autoscaling', playersPerService: 'Players per service', scaleUpAt: 'Scale up at (load 0–1)', scaleDown: 'Stop empty extra services after (min)',
    ram: 'RAM budget (MB)', portRange: 'Ports', usage: 'In use', copyToTemplate: 'Copy into template', deleteConfirm: 'Delete {name}?', json: 'Advanced (JSON)', jsonHint: 'All fields of the task/group as JSON – validated by the node.',
    upload: 'Upload file', uploadZip: 'Upload ZIP (unpack)', uploadWorld: 'Upload world (ZIP)', download: 'Download ZIP', from: 'Copy from server (optional)', eula: 'I accept the Minecraft EULA (aka.ms/MinecraftEULA)', enabled: 'Enabled (the manager keeps minServices running)', static_: 'Static (persistent folder)',
    noNetwork: 'No proxy running – dynamic services are only kept running with autostart.',
    notProxied: '{s} services cannot sit behind the proxy: each one is a server of its own with online mode on its port from the node\'s port range, and players connect to it directly. No craftdeck bridge, LuckPerms, plugins, autoscaling or RCON (commands go to the console).',
    noBridge: '{s} cannot load the craftdeck bridge: plugins on its services cannot use the SDK (the proxy still tracks their players).',
    fabricHint: 'Fabric services get FabricProxy-Lite and the Fabric API (Velocity forwarding). They run without the craftdeck bridge (no SDK modules on the service; the proxy still tracks their players) and without LuckPerms.'
  },
  modules: {
    title: 'Modules', none: 'No module yet. Plugins that use the craftdeck SDK appear here when a server with them connects.', settings: 'Settings', actions: 'Actions', status: 'Status',
    scope: 'Applies to', scopes: { network: 'Whole network', group: 'Group', task: 'Task', service: 'Service' }, inherited: 'inherited', reset: 'Reset to inherited', run: 'Run', onService: 'On service', allServices: 'all services with the module',
    saved: 'Saved – the services apply it now', runsOn: 'Runs on', offline: 'not connected', fields: 'settings', jsonInvalid: 'Invalid JSON', oneLine: 'one entry per line',
    providers: 'Provided by', refused: '{p} also offers this module but is not a provider – its registration was refused. Allow it only if you trust the plugins of that task.', allow: 'Allow'
  },
  auto: { title: 'Automation', new: 'New rule', trigger: 'Trigger', at: 'Date/time', cron: 'Recurring (cron)', actions: 'Actions', addAction: 'Add action', nextRun: 'Next run', lastRun: 'Last run', result: 'Result', runNow: 'Run now', catchUp: 'Catch up a missed run (panel was off)', missed: 'missed on {d}', enable: 'Enable', disable: 'Disable', deleteConfirm: 'Delete rule "{name}"?', types: { command: 'Console command', broadcast: 'Message to everyone', restart: 'Restart (with warning)', start: 'Start', stop: 'Stop', module: 'Module action' }, warnSeconds: 'Warning (s)', message: 'Message', module: 'Module', moduleAction: 'Action' },
  selfUpdate: {
    title: 'Updates', checkNow: 'Check now', installed: 'Installed', version: 'Version', channel: 'Channel', lastCheck: 'Last check', never: 'never', service: 'Service',
    available: 'Update available: {v}', upToDate: 'craftdeck is up to date', nothing: 'No update on this channel.', off: 'Updates are switched off.',
    skippedHint: '{v} was skipped – a newer one will be offered again.', diverged: 'history diverged', checkFailed: 'Check failed',
    newRelease: 'Release {v} – see the notes.', newCommits: '{n} new commit(s) – latest: {s}',
    applyRestart: 'Update & restart', details: 'Details', later: 'Later', skip: 'Skip this version', apply: 'Update', rollback: 'Rollback',
    applyHint: 'Builds or downloads the version, verifies it, tests it, switches and restarts only the panel. Minecraft services keep running; on a failed health check it goes back automatically.',
    installing: 'Installing {v} …', restarting: 'The panel restarts …', working: 'Update running', failed: 'Update failed', servicesKeepRunning: 'Minecraft services keep running.',
    nowRunning: 'craftdeck {v} is running', failedBack: 'Update failed – back on {v}', noAnswer: 'The panel did not answer with the new version within 4 minutes.',
    lastOk: 'Last update {from} → {to} succeeded', lastFailed: 'Update {from} → {to} failed and was rolled back', dbRestored: 'database restored from the snapshot',
    notManaged: 'Updates are not available for this installation', notManagedHint: 'craftdeck is not installed with a versions folder (e.g. a development build). Install it with scripts/install.sh to use updates – see docs/updates.md.',
    bridges: 'Bridge plugins', bridgesHint: 'The bridge in each service compared with the one this craftdeck version ships. Jars are only swapped while a server is stopped; static services are never restarted without you.',
    state: 'Bridge', players: 'Players', restartNow: 'Restart now', swapNow: 'Swap now', onRestart: 'On next restart', onRestartSet: 'swap on next restart',
    rolling: 'Replace {task} (rolling)', rollingConfirm: 'Replace the services of {task} with fresh ones that run the new bridge? Empty services go first; a new service starts before an old one stops; players get the usual warning.',
    bridgeNowConfirm: 'Restart {s} now to swap its bridge? {n} player(s) online – they get the usual warning.',
    bridgeState: { current: 'current', outdated: 'outdated', missing: 'missing', unknown: 'unknown' },
    versions: 'Installed versions', current: 'current', previous: 'previous', failedVersion: 'failed health check', rollbackTo: 'Switch to', rollbackConfirm: 'Switch to {v} and restart the panel? (The database is kept.)',
    settings: 'Update settings', sourceDir: 'Local git checkout', branch: 'Branch', interval: 'Check every … minutes (0 = only manually)',
    autoInstall: 'Install panel updates automatically', autoInstallHint: 'Only inside the time window, only the panel – bridges and services are never restarted automatically.',
    window: 'Time window (HH:MM-HH:MM)', prerelease: 'Offer pre-releases', keep: 'Installed versions to keep', repoHint: 'Default: the repository this build comes from ({r}).',
    channels: { release: 'Releases (GitHub)', source: 'Local source (git)', branch: 'Branch (GitHub)', off: 'Off' },
    channelHint: {
      release: 'Published releases; the package is verified with SHA256SUMS.',
      source: 'Every new commit on the branch of a local checkout is an update; it is built on this machine. Uncommitted changes do not count.',
      branch: 'The newest commit of a GitHub branch, built on this machine.',
      off: 'No checks.'
    }
  },
  setup: {
    title: 'Set up your network', intro: 'craftdeck creates what your network still needs: a proxy players connect to and a lobby they land in.',
    proxyTitle: 'No proxy yet', proxyText: 'A Velocity proxy (online mode, modern forwarding) is created and started.',
    proxyPort: 'Proxy port', portHint: 'Players connect to this port. 25565 is the Minecraft default.', proxyRunning: 'The proxy runs on port {port}. A new port restarts it.',
    lobbyMemory: 'Lobby memory', lobbyHint: 'A lobby service (Paper) is created from the template lobby/default – more start automatically when it gets full.',
    eula: 'I accept the Minecraft EULA', permissionsHint: 'Permissions (LuckPerms on every server) can be switched on later on the Permissions page.',
    start: 'Set up', done: 'Your network is ready', doneText: 'The lobby starts in a moment.', connect: 'Players connect to:',
    connectHint: 'From the internet you need a port forwarding or a tunnel to this port – the panel itself stays in your LAN/VPN.',
    finishTitle: 'Finish the setup', finishText: 'Accept the Minecraft EULA to start the lobby – then players can join.', finishTextNoLobby: 'Confirm the Minecraft EULA to finish the setup.',
    open: 'Open setup', noProxy: 'No proxy configured', noProxyText: 'Players need a proxy to join the network – create the default proxy.',
    createProxy: 'Create the default proxy', creatingProxy: 'Creating the default proxy …', bootstrapFailed: 'Creating the default proxy failed: {e}'
  },
  perms: {
    title: 'Permissions', on: 'on', off: 'off', overview: 'Overview', groups: 'Groups', users: 'Players', who: 'Who has what', check: 'Check', tracks: 'Tracks',
    settings: 'LuckPerms for the whole network', enable: 'Network permissions', enableHint: 'craftdeck installs LuckPerms into every service and gives all of them the same storage – the same permissions on every server.',
    storageType: 'Database', address: 'Address (host:port)', database: 'Database name', username: 'User', credentialsFile: 'Password file',
    credentialsOk: 'exists (mode 600)', credentialsMissing: 'missing – set a password or create a database', password: 'New password', passwordHint: 'Stored only in the password file (mode 600).',
    messaging: 'Messaging', sync: 'Sync every … minutes (-1 = off)', container: 'Create a PostgreSQL container (Docker)', containerConfirm: 'Create a PostgreSQL container on 127.0.0.1 for LuckPerms? The settings above are replaced by it.',
    applyHint: 'Applied on the next start of each service (restart them when it suits you).', checkVersion: 'Check for a newer LuckPerms', latest: 'Newest on Modrinth', use: 'Use {v}',
    service: 'Service', context: 'Server context', live: 'Running LuckPerms', nextStart: 'next start', noEnv: 'start.sh does not load .craftdeck/env',
    noProxy: 'No connected proxy with LuckPerms yet – restart the proxy after switching permissions on.',
    newGroup: 'new group', deleteGroup: 'Delete the group {g}?', weight: 'Weight', prefix: 'Prefix', suffix: 'Suffix', parents: 'Inherits from', memberOf: 'Groups',
    addGroup: 'add …', node: 'Permission', value: 'Value', server: 'Server', world: 'World', expires: 'Expires', permanent: 'permanent', contexts: 'Contexts',
    contextHint: 'Server = the group of a service (e.g. lobby, main, proxy). Empty = everywhere.', playerName: 'Player name or UUID', primary: 'primary group',
    type: 'Type', name: 'Name', inherited: 'inherited', result: 'Result', checkHint: 'Every running service asks its own LuckPerms – the same result everywhere means the same permissions everywhere.',
    newTrack: 'new track', appendGroup: 'append group …', deleteTrack: 'Delete the track {t}?'
  },
  proxyPage: {
    title: 'Proxy', noBridge: 'The proxy bridge has not connected yet – start the proxy.', serverList: 'Server list', tablist: 'Tab list', maintenance: 'Maintenance', placeholders: 'Placeholders',
    networkMaintenance: 'Network maintenance', networkMaintenanceHint: 'Only players with the bypass may join.', groupMaintenance: 'Maintenance of groups (their services are closed for others)',
    bypassPermission: 'Bypass permission', bypassPlayers: 'Bypass list (names or UUIDs)', onePerLine: 'one per line', maintenanceTexts: 'Maintenance texts',
    kick: 'Kick message', denied: 'Message for a service in maintenance', motdLine1: 'Server list, line 1', motdLine2: 'Server list, line 2',
    versionText: 'Version text', versionTextMaint: 'Shown instead of the player count during maintenance.', versionTextHint: 'Shown to clients with another version (empty = Velocity default).',
    maintenanceIcon: 'Icon during maintenance', maintenanceIconHint: 'Empty = the usual icon of the server list.', usualIcon: 'usual icon',
    motdEnabled: 'Set the server list', line1: 'Line 1 (MiniMessage)', line2: 'Line 2', condition: 'Only if placeholder … (optional, "!name" = not)',
    oldBridge: 'The proxy runs an older bridge', oldBridgeHint: 'Icons, conditions and priorities need the bridge of this craftdeck version – restart the proxy with the new bridge (Updates → Bridge plugins).',
    fixFirst: 'Some conditions are written wrongly – fix the entries marked red first.',
    preview: 'Preview', showsMaintenance: 'Network maintenance: the server list shows the maintenance texts (tab Maintenance).', previous: 'Previous', next: 'Next',
    textOf: 'Text {name} – {n} of {total} taking turns', textOnly: 'Text {name} – the only one that holds', noTextNow: 'No text holds now – Velocity\'s own text is shown',
    iconOf: 'Icon {name} – {n} of {total} taking turns', iconOnly: 'Icon {name} – the only one that holds', noIconNow: 'No icon holds now – Velocity\'s server-icon.png is shown', iconPinned: 'Icon chosen by the text',
    motdOff: 'The server list is not set – switch it on above, then the proxy shows these texts and icons.',
    sim: {
      title: 'Try it out', when: 'Date and time', now: 'now', online: 'Players online', current: 'now {n}', host: 'Address the player uses', version: 'Client version',
      maintenance: 'Network maintenance', hint: 'Times in {zone}. The badges of the entries show what holds for these values.'
    },
    browserZone: 'the time zone of this browser',
    texts: 'Texts', textsHint: 'The texts whose conditions hold and that have the highest priority take turns.', addText: 'Add a text',
    noTexts: 'No text – Velocity\'s own text is shown.', entryName: 'Name (optional)', enabled: 'On/off', moveUp: 'Move up', moveDown: 'Move down', duplicate: 'Duplicate',
    extras: 'Own icon, version text, hover', ownIcon: 'Own icon', ownIconHint: 'Shown with this text instead of the icon rotation.', iconRotation: 'from the icon list',
    ownVersion: 'Own version text', ownVersionHint: 'Instead of the version text of the options.', ownHover: 'Own hover lines', ownHoverHint: 'Shown on hover together with this text (also when the player list on hover is off).',
    icons: 'Icons', iconsHint: 'The picture next to the server. Upload or drop pictures here; they take turns like the texts.', addIcon: 'Add an icon',
    removeIcon: 'Remove from the list', noIconEntries: 'No icon – Velocity\'s server-icon.png is shown (if there is one).', missingIcon: 'icon missing',
    chooseIcon: 'Choose an icon', uploadIcons: 'Upload', fitCover: 'Crop to a square', fitContain: 'Whole picture', noIcons: 'Nothing uploaded yet.',
    iconHint: 'PNG, JPEG, GIF, WebP, SVG … – scaled to 64×64 pixels in the browser; small pixel art stays sharp. You can drop files here.', iconFailed: '{name} could not be used',
    listOptions: 'Options', mode: 'Change the text', iconMode: 'Change the icon', seconds: 'seconds',
    modeRotate: 'every few seconds', modeSequence: 'next one per refresh', modeRandom: 'random',
    modeHint: 'Players see the server list when they open the multiplayer screen and on every refresh. Every few seconds: everybody sees the same one at a time. Next one per refresh: each player gets the next one every time. Random: any of them on every refresh.',
    timezone: 'Time zone', timezoneHint: 'Of the days, times and dates in the conditions, and of {date} and {time}.', proxyZone: 'the proxy\'s ({zone})', clear: 'Clear',
    maxPlayers: 'Shown max players (0 = unchanged)', hover: 'Player list on hover', hoverLines: 'Own hover lines', hoverLinesHint: 'Empty = the names of the players online.',
    when: 'When:', always: 'always', priorityN: 'priority {n}', editConditions: 'Conditions', hideConditions: 'Hide', min: 'min', max: 'max',
    cond: {
      days: 'Days', time: 'Time of day', timeHint: 'From – to; past midnight works too (22:00 – 06:00).', timeBad: 'Like 18:00-23:00',
      dates: 'Dates', datesHint: '12-24 = every year, 2026-12-24 = once; a time may follow (2026-12-24 18:00).', datesBad: 'Like 12-24 or 2026-12-24 18:00',
      online: 'Players online', version: 'Client version', versionHint: 'Like 1.20.5. When the version is unknown neither limit holds.',
      hosts: 'Address', hostsHint: 'The address the player added the server with; * = anything (*.example.net). Several separated by commas.',
      if: 'Placeholder', ifHint: 'name (set), !name (not set), name=value, name!=value, name>5, name<=5 – several joined with &&.', ifBad: 'Like event, !event, state=running or players>5',
      priority: 'Priority', priorityHint: 'Of the entries that hold, only those with the highest priority are shown – e.g. 10 for Christmas texts, so the usual texts pause.'
    },
    day: { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' },
    state: { shown: 'shown', inTurn: 'takes turns', outranked: 'outranked', outrankedHint: 'Its conditions hold, but entries with a higher priority are shown.', notNow: 'not now', off: 'off', invalid: 'check the conditions' },
    why: { enabled: 'switched off', days: 'other day', time: 'other time of day', from: 'not yet', until: 'over', minOnline: 'too few players', maxOnline: 'too many players', hosts: 'other address', minVersion: 'older client', maxVersion: 'newer client', if: 'placeholder condition' },
    bad: { days: 'days', time: 'time of day', from: 'date from', until: 'date until', minOnline: 'players online (min)', maxOnline: 'players online (max)', if: 'placeholder', priority: 'priority' },
    tablistEnabled: 'Set header and footer', headerFrames: 'Header frames', footerFrames: 'Footer frames', framesHint: 'Several frames are shown in turn: separate them with a line "---".',
    interval: 'Milliseconds per frame', perGroup: 'Per group (JSON)', perGroupHint: '{"lobby": {"header": ["…"], "footer": ["…"]}} – players on services of that group see these.',
    placeholdersHint: 'Write {name} in any text above. Built-in ones, and the ones plugins provide through the SDK:', fromPlugins: 'From plugins', currentValue: 'Current value',
    conditionPlaceholders: 'Conditions of server list entries can use every placeholder too – e.g. online>50, or event_state=running of a plugin.'
  },
  mcp: {
    title: 'MCP server', on: 'on', off: 'off', server: 'MCP server', enable: 'MCP server on',
    enableHint: 'AI assistants and tools that speak the Model Context Protocol (Claude, IDEs, bots) connect to /mcp with a token. Each token can only use the tools you allow it below – nothing else.',
    offHint: 'While it is off, /mcp answers 404 and no token works.', endpoints: 'Endpoint', endpointHint: 'Streamable HTTP, header Authorization: Bearer <token>. Only from the allowed networks of the panel (Settings → Access).',
    tokens: 'Tokens', newToken: 'New token', noTokens: 'No token yet. Create one per assistant or tool and give it only what it needs.',
    name: 'Name', expires: 'Expires', never: 'never', expired: 'expired', lastUsed: 'Last used', from: 'from', permissions: 'Permissions', tools: 'tools', noPermissions: 'no permissions – it can only see get_my_permissions',
    edit: 'Edit token', disable: 'Disable', enableToken: 'Enable', regenerate: 'New secret', delete: 'Delete',
    deleteConfirm: 'Delete the token "{name}"? Clients that use it lose access at once.', regenerateConfirm: 'Create a new secret for "{name}"? The old one stops working at once; the permissions stay.',
    enabled: 'Enabled', expiresHint: 'empty = never', presets: 'Start from', presetRead: 'Read only', presetModeration: 'Moderation', presetOps: 'Operations', presetNone: 'Nothing',
    all: 'all', limitTo: 'Only for', limitHint: 'empty = all', suggestions: 'add', noLimit: 'no limit', limitCount: '{n} limit(s)',
    risk: { read: 'read', change: 'change', high: 'high risk' }, summary: '{p} permission(s) · {n} tool(s)',
    secretTitle: 'Token for "{name}"', secretHint: 'Copy it now – it is shown only once. Only its hash is stored.', copy: 'Copy', copied: 'Copied',
    configClaude: 'Claude Code', configJson: 'Other clients (JSON config)', save: 'Save', create: 'Create token', groupAll: 'all in this section',
    scopes: {
      servers: 'Server ids, globs, task:NAME or group:NAME – e.g. main, lobby-*, task:Lobby',
      tasks: 'Task names, e.g. Lobby', maintenance: 'network, group:NAME, task:NAME', modules: 'Module ids', actions: 'module/action or a module id – e.g. shop/reload',
      rules: 'Rule ids or names', lpgroups: 'LuckPerms groups, e.g. vip, builder', destinations: 'group:NAME, service:NAME'
    },
    deniedHint: 'Refused calls are written to the audit log as mcp.denied.',
    mod: {
      all: { read: 'Every module (also modules that register later)', action: 'Every action of every module (also modules that register later)', settings: 'Every setting of every module (also modules that register later)' },
      none: 'No module has registered yet – modules appear here (as on the Modules page) when a server with them connects.',
      offline: 'not connected', allSettings: 'all settings', allActions: 'all actions', count: '{n} of {total}',
      everywhere: 'Everywhere: the whole network, every group, task and service', everyService: 'On every service that runs the module',
      network: 'Network', wholeNetwork: 'whole network', groups: 'Groups', everyGroup: 'every group', tasks: 'Tasks', everyTask: 'every task', services: 'Services', everyServiceShort: 'every service',
      extra: 'Also set through the API/CLI (kept as they are):',
      problem: { nothing: 'Tick at least one entry – or the first box for everything.', where: 'Tick at least one place – or "everywhere".' },
      blocked: 'Complete the list of: {p}'
    }
  },
  audit: { title: 'Audit log', when: 'Time', who: 'Who', action: 'Action', target: 'Target', more: 'Load older', search: 'Search …' },
  settings: { title: 'Settings', detected: 'Detected', password: 'Password (optional)', passwordOn: 'Password protection enabled', passwordOff: 'No password – access only from LAN/Tailscale (allowlist).', setPassword: 'Set password', newPassword: 'New password (at least 8 characters)', disablePassword: 'Remove password', access: 'Access', port: 'Port', bind: 'Bind (IPs or interfaces)', resolved: 'Current', allowlist: 'IP allowlist (CIDR)', hosts: 'Allowed host names', restartPanel: 'Restart panel', restartHint: 'Bind/port/allowlist apply after a panel restart. Minecraft servers keep running.', token: 'API token (CLI)', tokenHint: 'Stored in {file} (mode 600). Creating a new one invalidates the old one.', rotate: 'Create new', language: 'Language', defaultLang: 'Default panel language', timezone: 'Time zone', stopWarning: 'Default warning time (s)', stopMessage: 'Stop announcement', restartMessage: 'Restart announcement', messageHint: '{server} = name, {seconds} = time left', extra: 'Other tmux sessions (priority)', extraHint: 'e.g. a heavy background job with a low weight. Cores empty = all.', session: 'Session', label: 'Label', oom: 'oom_score_adj' }
}

export type Dict = typeof en
export const messages: Record<Lang, Dict> = { en }
