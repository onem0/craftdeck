// Server software craftdeck can run. One place that says, per type, where the jar comes from (always hash-verified,
// see sources.ts), whether its services can sit behind the Velocity proxy, and which craftdeck features work on it
// (bridge plugin, LuckPerms, plugins/mods from Modrinth, Paperclip runtime, config/paper-global.yml).

export type ServerType = 'paper' | 'purpur' | 'folia' | 'fabric' | 'vanilla' | 'velocity'

export interface SoftwareInfo {
  id: ServerType
  label: string
  kind: 'server' | 'proxy'
  /** file name of the server jar in a server folder */
  jar: string
  /** program arguments after the jar */
  args: string[]
  /** how a server gets Velocity modern forwarding: Paper config / FabricProxy-Lite mod; null = never behind the proxy */
  forwarding: 'paper' | 'fabric' | null
  /** the craftdeck bridge plugin on the service (SDK runtime for its plugins) – null: the software cannot load it */
  bridge: BridgePlatform | null
  /** LuckPerms build for the network permissions – null: not installed by craftdeck */
  luckperms: BridgePlatform | null
  /** extensions from Modrinth: folder, loaders and project type */
  addons: { dir: 'plugins' | 'mods'; loaders: string[]; projectType: 'plugin' | 'mod' } | null
  /** Paperclip jar: libraries/versions are extracted once per build into the cache and linked into services */
  paperclip: boolean
  /** has config/paper-global.yml */
  paperConfig: boolean
  /** where the jars come from (shown in the panel) */
  source: string
  /** builds can be pinned per task (Fill/Purpur build number) */
  builds: boolean
}

const PAPER_LOADERS = ['paper', 'bukkit', 'spigot']

export const SOFTWARE: Record<ServerType, SoftwareInfo> = {
  paper: {
    id: 'paper', label: 'Paper', kind: 'server', jar: 'paper.jar', args: ['--nogui'], forwarding: 'paper', bridge: 'paper', luckperms: 'paper',
    addons: { dir: 'plugins', loaders: [...PAPER_LOADERS, 'purpur', 'folia'], projectType: 'plugin' }, paperclip: true, paperConfig: true, source: 'PaperMC (sha256)', builds: true
  },
  purpur: {
    id: 'purpur', label: 'Purpur', kind: 'server', jar: 'purpur.jar', args: ['--nogui'], forwarding: 'paper', bridge: 'paper', luckperms: 'paper',
    addons: { dir: 'plugins', loaders: [...PAPER_LOADERS, 'purpur'], projectType: 'plugin' }, paperclip: true, paperConfig: true, source: 'PurpurMC (md5)', builds: true
  },
  folia: {
    // Folia only loads plugins marked "folia-supported" – the craftdeck bridge is not (yet), LuckPerms is
    id: 'folia', label: 'Folia', kind: 'server', jar: 'folia.jar', args: ['--nogui'], forwarding: 'paper', bridge: null, luckperms: 'paper',
    addons: { dir: 'plugins', loaders: ['folia'], projectType: 'plugin' }, paperclip: true, paperConfig: true, source: 'PaperMC (sha256)', builds: true
  },
  fabric: {
    // behind the proxy through FabricProxy-Lite (+ Fabric API), which craftdeck installs from Modrinth
    id: 'fabric', label: 'Fabric', kind: 'server', jar: 'fabric-server-launch.jar', args: ['--nogui'], forwarding: 'fabric', bridge: null, luckperms: null,
    addons: { dir: 'mods', loaders: ['fabric'], projectType: 'mod' }, paperclip: false, paperConfig: false, source: 'FabricMC installer (sha256) + Mojang (sha1)', builds: false
  },
  vanilla: {
    // the vanilla server has no proxy forwarding: it is always its own server with online-mode=true
    id: 'vanilla', label: 'Vanilla', kind: 'server', jar: 'server.jar', args: ['--nogui'], forwarding: null, bridge: null, luckperms: null,
    addons: null, paperclip: false, paperConfig: false, source: 'Mojang (sha1)', builds: false
  },
  velocity: {
    id: 'velocity', label: 'Velocity', kind: 'proxy', jar: 'velocity.jar', args: [], forwarding: null, bridge: 'velocity', luckperms: 'velocity',
    addons: { dir: 'plugins', loaders: ['velocity'], projectType: 'plugin' }, paperclip: false, paperConfig: false, source: 'PaperMC (sha256)', builds: true
  }
}

export const SERVER_TYPES = Object.keys(SOFTWARE) as ServerType[]

export function isServerType (v: unknown): v is ServerType {
  return typeof v === 'string' && v in SOFTWARE
}

export function software (type: ServerType | string | undefined): SoftwareInfo {
  return SOFTWARE[(type && type in SOFTWARE ? type : 'paper') as ServerType]
}

/** The proxy itself (Velocity). */
export function isProxyType (type: ServerType | string | undefined): boolean {
  return software(type).kind === 'proxy'
}

/** A Minecraft server (not the proxy): server.properties, RCON, worlds, players. */
export function isGameServer (s: { type: ServerType }): boolean {
  return software(s.type).kind === 'server'
}

/** Services of this type are reached through the proxy (registered there, online-mode=false + forwarding). */
export function behindProxy (type: ServerType | string | undefined): boolean {
  return software(type).forwarding !== null
}

/** For the panel and the API: everything the UI needs to know about a type. */
export function softwareList () {
  return SERVER_TYPES.map(id => {
    const s = SOFTWARE[id]
    return { id, label: s.label, kind: s.kind, proxied: s.forwarding !== null, bridge: !!s.bridge, luckperms: !!s.luckperms, addons: s.addons ? { dir: s.addons.dir, projectType: s.addons.projectType } : null, source: s.source, builds: s.builds }
  })
}
