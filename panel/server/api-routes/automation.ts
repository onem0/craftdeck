// Automation routes: rules with triggers and actions.

export function registerAutomationRoutes (): void {
  route('GET', '/automation', 'All rules with next run, last result, missed state', () => ({ rules: listRules(), timezone: getConfig().panel.timezone, modules: listModules().map(m => ({ id: m.id, name: m.name, actions: m.actions })) }))

  route('POST', '/automation', 'Create a rule (body: name, enabled, trigger, actions, catchUp)', async (event) => {
    const b = await body<any>(event)
    const r = saveRule({ name: b.name, enabled: !!b.enabled, trigger: b.trigger, actions: b.actions, catchUp: b.catchUp })
    audit(actorOf(event), 'automation.create', `rule:${r.id}`, b)
    return r
  })

  route('PUT', '/automation/:rule', 'Update a rule', async (event, p) => {
    const b = await body<any>(event)
    const r = saveRule({ id: Number(p.rule), name: b.name, enabled: !!b.enabled, trigger: b.trigger, actions: b.actions, catchUp: b.catchUp })
    audit(actorOf(event), 'automation.update', `rule:${r.id}`, b)
    return r
  })

  route('POST', '/automation/:rule/enable', 'Enable a rule', (event, p) => {
    const r = setRuleEnabled(Number(p.rule), true)
    audit(actorOf(event), 'automation.enable', `rule:${r.id}`)
    return r
  })

  route('POST', '/automation/:rule/disable', 'Disable a rule', (event, p) => {
    const r = setRuleEnabled(Number(p.rule), false)
    audit(actorOf(event), 'automation.disable', `rule:${r.id}`)
    return r
  })

  route('POST', '/automation/:rule/run', 'Run a rule now (job)', (event, p) => runRule(getRule(Number(p.rule)), actorOf(event), 'manual'))

  route('DELETE', '/automation/:rule', 'Delete a rule', (event, p) => {
    deleteRule(Number(p.rule))
    audit(actorOf(event), 'automation.delete', `rule:${p.rule}`)
    return { ok: true }
  })
}
