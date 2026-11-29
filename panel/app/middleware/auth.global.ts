// Redirects to /login if the optional password is enabled and this browser is not logged in.
export default defineNuxtRouteMiddleware(async (to) => {
  if (import.meta.server) return
  const { initFromServer } = useT()
  try {
    const s = await $fetch<{ passwordEnabled: boolean; loggedIn: boolean; language: 'de' | 'en' }>('/api/v1/auth/status')
    initFromServer(s.language)
    if (s.passwordEnabled && !s.loggedIn && to.path !== '/login') return navigateTo('/login')
    if ((!s.passwordEnabled || s.loggedIn) && to.path === '/login') return navigateTo('/')
  } catch {}
})
