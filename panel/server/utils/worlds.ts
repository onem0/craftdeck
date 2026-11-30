// Worlds of a Minecraft server (Paper, Purpur, Folia, Fabric, vanilla): dimensions with size, gamerules, time/weather, world border,
// creating a new world (the old one is archived, never deleted), switching and archiving worlds.
import { existsSync, readdirSync, readFileSync, renameSync, statSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { parse as parseYaml } from 'yaml'

export interface Dimension { key: string; bukkitName: string; folder: string; exists: boolean; sizeBytes: number | null }

const sizeCache = new Map<string, { t: number; bytes: number | null; running?: Promise<void> }>()

/** Size of a directory via du (cached for 10 minutes, computed in the background – worlds can be huge). */
function dirSize (path: string): number | null {
  const c = sizeCache.get(path)
  if (c && (Date.now() - c.t < 600_000 || c.running)) return c.bytes
  const entry = { t: c?.t || 0, bytes: c?.bytes ?? null, running: undefined as Promise<void> | undefined }
  entry.running = tryRun('nice', ['-n', '19', 'du', '-sb', path], { timeout: 600_000 }).then((r) => {
    entry.bytes = r.ok ? Number(r.stdout.split('\t')[0]) : null
    entry.t = Date.now()
    entry.running = undefined
  })
  sizeCache.set(path, entry)
  return entry.bytes
}

export function levelName (s: ServerEntry): string {
  return readProperties(s.dir)['level-name'] || 'world'
}

export function dimensions (s: ServerEntry): Dimension[] {
  const level = levelName(s)
  const base = join(s.dir, level)
  const modern = join(base, 'dimensions', 'minecraft')
  const dims: { key: string; bukkit: string; legacy: string }[] = [
    { key: 'minecraft:overworld', bukkit: level, legacy: level },
    { key: 'minecraft:the_nether', bukkit: `${level}_nether`, legacy: `${level}_nether` },
    { key: 'minecraft:the_end', bukkit: `${level}_the_end`, legacy: `${level}_the_end` }
  ]
  return dims.map((d) => {
    const modernFolder = join(modern, d.key.split(':')[1]!)
    const folder = existsSync(modernFolder) ? modernFolder : join(s.dir, d.legacy)
    const exists = existsSync(folder)
    return { key: d.key, bukkitName: d.bukkit, folder, exists, sizeBytes: exists ? dirSize(folder) : null }
  })
}

export function worldFolders (s: ServerEntry): { name: string; active: boolean; sizeBytes: number | null; archived: boolean }[] {
  const level = levelName(s)
  const out: { name: string; active: boolean; sizeBytes: number | null; archived: boolean }[] = []
  for (const f of readdirSync(s.dir)) {
    const p = join(s.dir, f)
    if (statSync(p).isDirectory() && existsSync(join(p, 'level.dat'))) out.push({ name: f, active: f === level, sizeBytes: dirSize(p), archived: false })
  }
  const arch = join(s.dir, 'world-archive')
  if (existsSync(arch)) for (const f of readdirSync(arch)) out.push({ name: `world-archive/${f}`, active: false, sizeBytes: dirSize(join(arch, f)), archived: true })
  return out
}

// ---------------------------------------------------------------- live values over RCON

const RULE = /^[a-z_]{2,60}$/
const DIM = /^minecraft:(overworld|the_nether|the_end)$/

export async function gamerules (s: ServerEntry, dim = 'minecraft:overworld'): Promise<Record<string, string>> {
  if (!DIM.test(dim)) throw createError({ statusCode: 400, statusMessage: 'Invalid dimension' })
  const names = ['advance_time', 'advance_weather', 'keep_inventory', 'pvp', 'spawn_mobs', 'spawn_monsters', 'mob_griefing',
    'fall_damage', 'fire_damage', 'immediate_respawn', 'show_death_messages', 'locator_bar', 'random_tick_speed',
    'players_sleeping_percentage', 'respawn_radius', 'tnt_explodes', 'natural_health_regeneration']
  const out: Record<string, string> = {}
  for (const n of names) {
    const r = await tryRcon(s, `execute in ${dim} run gamerule ${n}`)
    const m = r && /is (?:currently )?set to:?\s*(\S+)/i.exec(r)
    if (m) out[n] = m[1]!.replace(/[.,]$/, '')
  }
  return out
}


/** RCON with its output, or – on servers without RCON (all interfaces) – the console, whose output goes to the log. */
async function run (s: ServerEntry, cmd: string): Promise<string> {
  return (await command(s, cmd)) ?? `${cmd} (sent to the console – the output is in the log)`
}

export async function setGamerule (s: ServerEntry, dim: string, rule: string, value: string): Promise<string> {
  if (!DIM.test(dim) || !RULE.test(rule) || !/^[\w.\-]{1,20}$/.test(value)) throw createError({ statusCode: 400, statusMessage: 'Invalid gamerule' })
  return run(s, `execute in ${dim} run gamerule ${rule} ${value}`)
}

export async function worldBorder (s: ServerEntry, dim: string): Promise<{ size: number | null; raw: string | null }> {
  if (!DIM.test(dim)) throw createError({ statusCode: 400, statusMessage: 'Invalid dimension' })
  const r = await tryRcon(s, `execute in ${dim} run worldborder get`)
  const m = r && /([\d.]+)\s*block/i.exec(r)
  return { size: m ? Number(m[1]) : null, raw: r }
}

export async function setWorldBorder (s: ServerEntry, dim: string, size: number, centerX?: number, centerZ?: number): Promise<string[]> {
  if (!DIM.test(dim) || !(size >= 1 && size <= 59_999_968)) throw createError({ statusCode: 400, statusMessage: 'Invalid world border' })
  const out = [await run(s, `execute in ${dim} run worldborder set ${Math.round(size)}`)]
  if (centerX !== undefined && centerZ !== undefined) out.push(await run(s, `execute in ${dim} run worldborder center ${Number(centerX)} ${Number(centerZ)}`))
  return out
}

export async function setTimeWeather (s: ServerEntry, dim: string, opts: { time?: string; weather?: string }): Promise<string[]> {
  if (!DIM.test(dim)) throw createError({ statusCode: 400, statusMessage: 'Invalid dimension' })
  const out: string[] = []
  if (opts.time) {
    if (!/^(day|noon|night|midnight|\d{1,6})$/.test(opts.time)) throw createError({ statusCode: 400, statusMessage: 'Invalid time' })
    out.push(await run(s, `execute in ${dim} run time set ${opts.time}`))
  }
  if (opts.weather) {
    if (!/^(clear|rain|thunder)$/.test(opts.weather)) throw createError({ statusCode: 400, statusMessage: 'Invalid weather' })
    out.push(await run(s, `execute in ${dim} run weather ${opts.weather}`))
  }
  return out
}

// ---------------------------------------------------------------- create / switch / archive (server must be stopped)

const WORLD = /^[\w\-]{1,64}$/

function requireStopped (s: ServerEntry) {
  if (javaPid(s.dir)) throw createError({ statusCode: 409, statusMessage: `Stop ${s.name} first` })
}

export function archiveWorld (s: ServerEntry, name: string): string {
  requireStopped(s)
  if (!WORLD.test(name)) throw createError({ statusCode: 400, statusMessage: 'Invalid world name' })
  const src = join(s.dir, name)
  if (!existsSync(join(src, 'level.dat'))) throw createError({ statusCode: 404, statusMessage: 'World not found' })
  const arch = join(s.dir, 'world-archive')
  mkdirSync(arch, { recursive: true })
  const dest = join(arch, `${name}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}`)
  renameSync(src, dest)
  for (const suffix of ['_nether', '_the_end']) if (existsSync(src + suffix)) renameSync(src + suffix, dest + suffix)
  return dest
}

export interface NewWorldOptions { name: string; seed?: string; type?: string; generatorSettings?: string; generateStructures?: boolean; hardcore?: boolean; archiveOld?: boolean }

/** Points level-name to a (new) world; the server generates it on the next start. The old world is archived if asked. */
export function newWorld (s: ServerEntry, o: NewWorldOptions): { archived: string | null } {
  requireStopped(s)
  if (!WORLD.test(o.name)) throw createError({ statusCode: 400, statusMessage: 'Invalid world name' })
  const types = ['minecraft:normal', 'minecraft:flat', 'minecraft:large_biomes', 'minecraft:amplified', 'minecraft:single_biome_surface']
  if (o.type && !types.includes(o.type)) throw createError({ statusCode: 400, statusMessage: 'Invalid world type' })
  if (o.seed && !/^-?[\w]{1,64}$/.test(o.seed)) throw createError({ statusCode: 400, statusMessage: 'Invalid seed' })
  if (o.generatorSettings) { oneLine(o.generatorSettings, 4000); JSON.parse(o.generatorSettings) }
  let archived: string | null = null
  const target = join(s.dir, o.name)
  if (existsSync(target)) {
    if (!o.archiveOld) throw createError({ statusCode: 409, statusMessage: 'A world with this name exists – archive it first' })
    archived = archiveWorld(s, o.name)
  }
  const f = join(s.dir, 'server.properties')
  const text = readFileSync(f, 'utf8')
  const changes: Record<string, string | null> = { 'level-name': o.name, 'level-seed': o.seed ?? '' }
  if (o.type) changes['level-type'] = o.type
  if (o.generatorSettings !== undefined) changes['generator-settings'] = o.generatorSettings || '{}'
  if (o.generateStructures !== undefined) changes['generate-structures'] = String(o.generateStructures)
  if (o.hardcore !== undefined) changes.hardcore = String(o.hardcore)
  writeServerFile(s, f, updatePropertiesText(text, changes))
  return { archived }
}

export function switchWorld (s: ServerEntry, name: string): void {
  requireStopped(s)
  if (!WORLD.test(name) || !existsSync(join(s.dir, name, 'level.dat'))) throw createError({ statusCode: 404, statusMessage: 'World not found' })
  const f = join(s.dir, 'server.properties')
  writeServerFile(s, f, updatePropertiesText(readFileSync(f, 'utf8'), { 'level-name': name }))
}
