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
  nav: { dashboard: 'Dashboard', cloud: 'Cloud', servers: 'Servers', modules: 'Modules', automation: 'Automation', audit: 'Audit log', settings: 'Settings', logout: 'Log out' },
  login: { title: 'Log in', password: 'Password', submit: 'Log in', wrong: 'Wrong password' },
  dashboard: {
    services: 'Services running',
    title: 'Dashboard', host: 'Host', cpu: 'CPU', temp: 'Temperature', fan: 'Fan', load: 'Load', memory: 'RAM', disk: 'Disk', uptime: 'Uptime',
    ok: 'ok', tps: 'TPS', mspt: 'MSPT', ram: 'RAM', proc: 'Process', noPlayers: 'nobody online',
    network: 'Network'
  },
  server: {
    tabs: { overview: 'Overview', console: 'Console', players: 'Players', properties: 'server.properties', files: 'Files', jvm: 'JVM & CPU', plugins: 'Plugins', worlds: 'Worlds', updates: 'Updates', logs: 'Logs' },
    status: 'Status', pid: 'PID', tmux: 'tmux session', port: 'Port', dir: 'Directory', autostart: 'Autostart after a reboot', autostartHint: 'Starts the server once after every boot (default: off).',
    stopWarning: 'Warning time when players are online (seconds)', displayName: 'Display name', warnTitle: 'Players online', warnText: '{n} player(s) online. They are warned and disconnected after {s} s (on a restart they are sent to the lobby).',
    stopConfirm: 'Really stop {name}?', restartConfirm: 'Really restart {name}?', new: 'New server', remove: 'Remove server',
    removeText: 'The server is stopped, removed from Velocity and its directory is moved to ~/.craftdeck/archive (not deleted). Type the id to confirm:',
    pending: 'Changes are waiting for a restart', productionHint: 'Production server – players may be online.',
    register: 'Register an existing server', registerHint: 'For servers that already exist. Nothing in the directory is changed (if start.sh is missing, a simple one is created).', role: 'Role', type: 'Type', unregister: 'Remove from the panel'
  },
  console: { placeholder: 'Command (without /) …', send: 'Send', paused: 'paused', follow: 'Follow', clear: 'Clear', rcon: 'Output', viaConsole: 'Commands go to the server console; the output appears in the log.' },
  players: { online: 'Online', kick: 'Kick', ban: 'Ban', pardon: 'Pardon', op: 'Make op', deop: 'Remove op', whitelistAdd: 'Add to whitelist', whitelistRemove: 'Remove from whitelist', gamemode: 'Game mode', reason: 'Reason', ops: 'Operators', whitelist: 'Whitelist', banned: 'Banned', whitelistOn: 'Whitelist enabled', network: 'Whole network (Velocity)', name: 'Player name' },
  props: { search: 'Search setting …', unknownKeys: 'Other entries', saveHint: 'Saved. Restart the server for it to take effect.', categories: { network: 'Network', gameplay: 'Gameplay', world: 'World', players: 'Players', performance: 'Performance', security: 'Security', other: 'Other' } },
  files: { up: 'Up', editing: 'Editing', notEditable: 'Not editable in the editor', saved: 'Saved (backup created)', download: 'Download', size: 'Size', modified: 'Modified', unsaved: 'Unsaved changes' },
  jvm: { title: 'Java (start.sh)', xms: 'Initial RAM (-Xms)', xmx: 'Max RAM (-Xmx)', flags: 'Other JVM flags', line: 'Start line', cpuTitle: 'CPU & priority', cpus: 'CPU cores (taskset)', cpusHint: 'e.g. 0,1 or 2-3, empty = all', weight: 'CPU weight (1–10000)', memoryLow: 'RAM protection (MemoryLow)', now: 'Current', apply: 'Apply', applyAll: 'Apply all priorities' },
  plugins: { installed: 'Installed', search: 'Search Modrinth', upload: 'Upload jar', enable: 'Enable', disable: 'Disable', remove: 'Remove', install: 'Install', checkUpdates: 'Check for updates', update: 'Update', updateAvailable: 'Update available', upToDate: 'up to date', notOnModrinth: 'not on Modrinth', config: 'Configuration', fits: 'Fitting for {v}', downloads: 'downloads', removeConfirm: 'Remove {name}? The jar is moved to ~/.craftdeck/backups.', deps: 'Required dependencies are installed too.' },
  worlds: { level: 'Active world', dimensions: 'Dimensions', size: 'Size', gamerules: 'Gamerules', loadRules: 'Load gamerules', border: 'World border', borderSize: 'Diameter', time: 'Time', weather: 'Weather', radius: 'Radius', shape: 'Shape', center: 'Centre', progress: 'Progress', start: 'Start', pause: 'Pause', continue: 'Continue', cancel: 'Cancel', paused: 'paused/cancelled', nether: 'Nether', end: 'End', openIt: 'Open', closeIt: 'Close', newWorld: 'New world', seed: 'Seed', type: 'World type', generator: 'Generator settings (JSON)', archiveOld: 'Archive an existing world with the same name', folders: 'World folders', switch: 'Activate', archive: 'Archive', mustStop: 'The server must be stopped for this.', worldName: 'World name' },
  updates: { current: 'Installed', latest: 'Latest stable build', check: 'Check', install: 'Install', hint: 'Downloads the latest stable build of the same version (sha256 verified), the old jar is kept as a backup. Restart afterwards.', newer: 'Newer versions (manual)', unknownJar: 'Jar not found in the Fill API (custom/older build?)' },
  wizard: { title: 'New Paper server', id: 'Id (short, e.g. survival2)', name: 'Display name', version: 'Minecraft version', memory: 'Max RAM', port: 'Port', world: 'World', gamemode: 'Game mode', difficulty: 'Difficulty', maxPlayers: 'Max players', viewDistance: 'View distance', motd: 'MOTD', velocity: 'Register in Velocity (modern forwarding)', tryList: 'Add to the try list (fallback)', autostart: 'Autostart after boot', eula: 'I accept the Minecraft EULA (aka.ms/MinecraftEULA)', create: 'Create server', log: 'Progress' },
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
    noNetwork: 'No proxy running – dynamic services are only kept running with autostart.'
  },
  modules: {
    title: 'Modules', none: 'No module yet. Plugins that use the craftdeck SDK appear here when a server with them connects.', settings: 'Settings', actions: 'Actions', status: 'Status',
    scope: 'Applies to', scopes: { network: 'Whole network', group: 'Group', task: 'Task', service: 'Service' }, inherited: 'inherited', reset: 'Reset to inherited', run: 'Run', onService: 'On service', allServices: 'all services with the module',
    saved: 'Saved – the services apply it now', runsOn: 'Runs on', offline: 'not connected', fields: 'settings', jsonInvalid: 'Invalid JSON', oneLine: 'one entry per line',
    providers: 'Provided by', refused: '{p} also offers this module but is not a provider – its registration was refused. Allow it only if you trust the plugins of that task.', allow: 'Allow'
  },
  auto: { title: 'Automation', new: 'New rule', trigger: 'Trigger', at: 'Date/time', cron: 'Recurring (cron)', actions: 'Actions', addAction: 'Add action', nextRun: 'Next run', lastRun: 'Last run', result: 'Result', runNow: 'Run now', catchUp: 'Catch up a missed run (panel was off)', missed: 'missed on {d}', enable: 'Enable', disable: 'Disable', deleteConfirm: 'Delete rule "{name}"?', types: { command: 'Console command', broadcast: 'Message to everyone', restart: 'Restart (with warning)', start: 'Start', stop: 'Stop', module: 'Module action' }, warnSeconds: 'Warning (s)', message: 'Message', module: 'Module', moduleAction: 'Action' },
  audit: { title: 'Audit log', when: 'Time', who: 'Who', action: 'Action', target: 'Target', more: 'Load older', search: 'Search …' },
  settings: { title: 'Settings', detected: 'Detected', password: 'Password (optional)', passwordOn: 'Password protection enabled', passwordOff: 'No password – access only from LAN/Tailscale (allowlist).', setPassword: 'Set password', newPassword: 'New password (at least 8 characters)', disablePassword: 'Remove password', access: 'Access', port: 'Port', bind: 'Bind (IPs or interfaces)', resolved: 'Current', allowlist: 'IP allowlist (CIDR)', hosts: 'Allowed host names', restartPanel: 'Restart panel', restartHint: 'Bind/port/allowlist apply after a panel restart. Minecraft servers keep running.', token: 'API token (CLI)', tokenHint: 'Stored in {file} (mode 600). Creating a new one invalidates the old one.', rotate: 'Create new', language: 'Language', defaultLang: 'Default panel language', timezone: 'Time zone', stopWarning: 'Default warning time (s)', stopMessage: 'Stop announcement', restartMessage: 'Restart announcement', messageHint: '{server} = name, {seconds} = time left', extra: 'Other tmux sessions (priority)', extraHint: 'e.g. a heavy background job with a low weight. Cores empty = all.', session: 'Session', label: 'Label', oom: 'oom_score_adj' }
}

export type Dict = typeof en
export const messages: Record<Lang, Dict> = { en }
