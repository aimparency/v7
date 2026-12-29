import { createApp } from 'vue'
import { createPinia } from 'pinia'

import './style.css'
import { loadRuntimeConfig } from './utils/runtime-config'
import { useToastStore } from './stores/toast'
import { blockBackspaceNavigation } from './utils/backspace-navigation'

await loadRuntimeConfig()

// Registered before any component, so no dialog's capture handler can hide Backspace from it.
blockBackspaceNavigation()

const { default: App } = await import('./App.vue').catch(error => {
  // Vue and the toast handler aren't mounted yet.
  const status = document.getElementById('startup-status')
  const reload = document.getElementById('startup-reload')
  if (status) status.textContent = 'Aimparency could not load.'
  if (reload) {
    reload.hidden = false
    reload.addEventListener('click', () => window.location.reload())
  }
  throw error
})

const app = createApp(App)

app.use(createPinia())

// Last line of defense: an error nobody caught still reaches the human.
const toastStore = useToastStore()
app.config.errorHandler = error => toastStore.error('Unexpected error', error)
window.addEventListener('unhandledrejection', event => toastStore.error('Unexpected error', event.reason))

app.mount('#app')
