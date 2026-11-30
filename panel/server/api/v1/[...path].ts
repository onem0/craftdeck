// Entry point for all /api/v1 routes (see server/api-routes).
import { registerCoreRoutes } from '../../api-routes/core'
import { registerServerRoutes } from '../../api-routes/servers'
import { registerPluginRoutes } from '../../api-routes/plugins'
import { registerWorldRoutes } from '../../api-routes/worlds'
import { registerAutomationRoutes } from '../../api-routes/automation'
import { registerCloudRoutes } from '../../api-routes/cloud'
import { registerSdkRoutes } from '../../api-routes/sdk'
import { registerModuleRoutes } from '../../api-routes/modules'
import { registerUpdateRoutes } from '../../api-routes/updates'
import { registerSetupRoutes } from '../../api-routes/setup'
import { registerPermissionRoutes } from '../../api-routes/permissions'
import { registerProxyRoutes } from '../../api-routes/proxy'
import { registerMcpRoutes } from '../../api-routes/mcp'

if (!routeTable.length) {
  registerCoreRoutes()
  registerServerRoutes()
  registerPluginRoutes()
  registerWorldRoutes()
  registerAutomationRoutes()
  registerCloudRoutes()
  registerSdkRoutes()
  registerModuleRoutes()
  registerUpdateRoutes()
  registerSetupRoutes()
  registerPermissionRoutes()
  registerProxyRoutes()
  registerMcpRoutes()
}

export default defineEventHandler(async (event) => {
  const path = '/' + (event.context.params?.path || '')
  const m = matchRoute(event.method.toUpperCase(), path)
  if (!m) throw createError({ statusCode: 404, statusMessage: `No route ${event.method} /api/v1${path}` })
  let res: unknown
  try {
    res = await m.def.handler(event, m.params)
  } catch (e: any) {
    if (e?.statusCode && e?.statusMessage) throw e
    console.error('[craftdeck]', event.method, path, e)
    throw createError({ statusCode: e?.statusCode || 500, statusMessage: String(e?.message || e).slice(0, 300) })
  }
  if (m.def.audit) audit(actorOf(event), m.def.audit, m.params.id ?? null, undefined, true)
  return res ?? { ok: true }
})
