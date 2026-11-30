// World routes: dimensions, gamerules, time/weather, world border, new/switch/archive.

export function registerWorldRoutes (): void {
  function paper (id: string): ServerEntry {
    const s = getServer(id)
    if (!isGameServer(s)) throw createError({ statusCode: 400, statusMessage: 'Worlds exist on Minecraft servers (not on the proxy)' })
    return s
  }

  route('GET', '/servers/:id/worlds', 'Worlds and dimensions (size)', (_e, p) => {
    const s = paper(p.id!)
    return {
      levelName: levelName(s),
      dimensions: dimensions(s),
      folders: worldFolders(s),
      running: !!javaPid(s.dir),
      properties: (({ 'level-seed': seed, 'level-type': type, 'generator-settings': gen, 'generate-structures': structures, hardcore }) => ({ seed, type, gen, structures, hardcore }))(readProperties(s.dir))
    }
  })

  route('GET', '/servers/:id/worlds/gamerules', 'Gamerules of a dimension (query: dim) via RCON', (event, p) => gamerules(paper(p.id!), String(getQuery(event).dim || 'minecraft:overworld')))

  route('PUT', '/servers/:id/worlds/gamerule', 'Set a gamerule (body: dim, rule, value)', async (event, p) => {
    const s = paper(p.id!)
    const b = await body<{ dim: string; rule: string; value: string }>(event)
    const out = await setGamerule(s, b.dim || 'minecraft:overworld', b.rule, String(b.value))
    audit(actorOf(event), 'world.gamerule', s.id, b)
    return { output: out }
  })

  route('GET', '/servers/:id/worlds/border', 'World border of a dimension (query: dim)', (event, p) => worldBorder(paper(p.id!), String(getQuery(event).dim || 'minecraft:overworld')))

  route('PUT', '/servers/:id/worlds/border', 'Set the world border (body: dim, size, centerX?, centerZ?)', async (event, p) => {
    const s = paper(p.id!)
    const b = await body<{ dim: string; size: number; centerX?: number; centerZ?: number }>(event)
    const out = await setWorldBorder(s, b.dim || 'minecraft:overworld', Number(b.size), b.centerX, b.centerZ)
    audit(actorOf(event), 'world.border', s.id, b)
    return { output: out }
  })

  route('POST', '/servers/:id/worlds/time-weather', 'Set time and/or weather (body: dim, time, weather)', async (event, p) => {
    const s = paper(p.id!)
    const b = await body<{ dim: string; time?: string; weather?: string }>(event)
    const out = await setTimeWeather(s, b.dim || 'minecraft:overworld', b)
    audit(actorOf(event), 'world.time-weather', s.id, b)
    return { output: out }
  })

  route('POST', '/servers/:id/worlds/new', 'New world (server stopped): body name, seed, type, generatorSettings, archiveOld', async (event, p) => {
    const s = paper(p.id!)
    const b = await body<NewWorldOptions>(event)
    const r = newWorld(s, b)
    audit(actorOf(event), 'world.new', s.id, { ...b, archived: r.archived })
    return { ...r, restartRequired: true }
  })

  route('POST', '/servers/:id/worlds/switch', 'Switch level-name to an existing world (server stopped): body name', async (event, p) => {
    const s = paper(p.id!)
    const b = await body<{ name: string }>(event)
    switchWorld(s, str(b.name, 'name', 64))
    audit(actorOf(event), 'world.switch', s.id, b)
    return { ok: true }
  })

  route('POST', '/servers/:id/worlds/archive', 'Archive a world folder (server stopped; moved to world-archive/, never deleted): body name', async (event, p) => {
    const s = paper(p.id!)
    const b = await body<{ name: string }>(event)
    const dest = archiveWorld(s, str(b.name, 'name', 64))
    audit(actorOf(event), 'world.archive', s.id, { name: b.name, dest })
    return { archived: dest }
  })
}
