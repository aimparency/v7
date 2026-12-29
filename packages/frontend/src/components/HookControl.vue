<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useDropdown } from '../composables/useDropdown'
import { Check, ChevronDown } from 'lucide-vue-next'
import HookLoopsModal from './HookLoopsModal.vue'
import { useProjectStore } from '../stores/project-store'
import { useToastStore } from '../stores/toast'
import { trpc } from '../trpc'
import { HOOK_AGENTS, NO_HOOK_STATE, type HookAgent, type HookState } from '../utils/hook-loops'

// The agents' Stop continuation hook of the space's repository: off, or on with
// one of its loops (what it tells the agent when it tries to stop).

const props = defineProps<{ space?: string }>()
const projectStore = useProjectStore()
const space = computed(() => props.space ?? projectStore.projectPath)
const state = ref<HookState>(NO_HOOK_STATE)
const { root, menuOpen } = useDropdown()
const manageOpen = ref(false)
const saving = ref(false)
const status = ref<'loading' | 'ready' | 'error'>('loading')
let request = 0

const refresh = async () => {
  if (saving.value || manageOpen.value || !space.value) return
  const id = ++request
  try {
    const next = await trpc.continueHook.get.query({ space: space.value })
    if (id !== request) return
    state.value = next
    status.value = 'ready'
  } catch {
    if (id !== request) return
    status.value = 'error'
    menuOpen.value = false
  }
}
watch(space, () => {
  request++
  saving.value = menuOpen.value = manageOpen.value = false
  state.value = NO_HOOK_STATE
  status.value = 'loading'
  void refresh()
}, { immediate: true })
onMounted(() => window.addEventListener('focus', refresh))
onBeforeUnmount(() => window.removeEventListener('focus', refresh))

// "none", "default" or a saved loop's slug.
const selected = computed(() => !state.value.enabled ? 'none' : state.value.loop ?? 'default')
const label = computed(() => {
  if (status.value === 'loading') return 'Hook…'
  if (status.value === 'error') return 'Hook unavailable'
  if (selected.value === 'none') return 'Hook off'
  return `Hook: ${state.value.loops.find(loop => loop.slug === selected.value)?.title ?? 'Default'}`
})

const select = async (loop: string, agent?: HookAgent) => {
  menuOpen.value = false
  const id = ++request
  saving.value = true
  try {
    const next = await trpc.continueHook.select.mutate({ space: space.value, loop, agent })
    if (id === request) state.value = next
  } catch (failure) {
    useToastStore().error('Could not change the hook', failure)
  } finally {
    if (id === request) saving.value = false
  }
}

const openMenu = () => {
  menuOpen.value = !menuOpen.value
  if (menuOpen.value) void refresh()
}
const focusRow = () => {
  if (!props.space || menuOpen.value || manageOpen.value) return
  root.value?.closest('.history-item')?.querySelector<HTMLButtonElement>('.history-open-button')?.focus()
}
const openManage = () => {
  menuOpen.value = false
  request++
  manageOpen.value = true
}

// A list row clips overflow. Place its menu in the viewport, above the
// trigger when there is too little space below it.
const menu = ref<HTMLElement | null>(null)
watch(menu, (panel, _, cleanup) => {
  if (!panel || !props.space || !root.value) return
  const anchor = root.value
  const place = () => {
    const box = anchor.getBoundingClientRect()
    const below = window.innerHeight - box.bottom - 8
    const above = box.top - 8
    const up = below < panel.scrollHeight + 4 && above > below
    panel.style.maxHeight = Math.max(0, (up ? above : below) - 4) + 'px'
    panel.style.top = up ? 'auto' : box.bottom + 4 + 'px'
    panel.style.bottom = up ? window.innerHeight - box.top + 4 + 'px' : 'auto'
    panel.style.right = Math.max(8, Math.min(window.innerWidth - box.right, window.innerWidth - panel.offsetWidth - 8)) + 'px'
  }
  const onScroll = (event: Event) => {
    if (event.target !== panel) menuOpen.value = false
  }
  place()
  window.addEventListener('resize', place)
  window.addEventListener('scroll', onScroll, true)
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place)
  observer?.observe(panel)
  cleanup(() => {
    observer?.disconnect()
    window.removeEventListener('resize', place)
    window.removeEventListener('scroll', onScroll, true)
  })
}, { flush: 'post' })
</script>

<template>
  <div ref="root" class="hook-control menu-anchor" :class="{ row: props.space }" @keydown.stop>
    <button
      class="icon-btn text"
      :class="{ on: status === 'ready' && state.enabled }"
      :disabled="saving || status === 'loading'"
      aria-haspopup="menu"
      :aria-expanded="menuOpen"
      title="The Stop hook of your coding agent (Claude Code, Codex) in this repository: when the agent finishes, the chosen loop sends it back to work. Applies from its next stop, only in this clone."
      @keydown.left="focusRow"
      @keydown.esc="focusRow"
      @click="openMenu"
    ><span>{{ label }}</span> <ChevronDown /></button>
    <div v-if="menuOpen && status === 'ready'" ref="menu" class="menu" role="menu">
      <button class="menu-item" role="menuitemradio" :aria-checked="selected === 'none'" @click="select('none')">
        <Check :class="{ hidden: selected !== 'none' }" /> Off
      </button>
      <template v-if="state.installed">
        <button
          v-for="loop in state.loops"
          :key="loop.slug"
          class="menu-item"
          role="menuitemradio"
          :aria-checked="selected === loop.slug"
          @click="select(loop.slug)"
        ><Check :class="{ hidden: selected !== loop.slug }" /> {{ loop.title }}</button>
      </template>
      <template v-else>
        <div class="menu-separator"></div>
        <div class="menu-label">Not installed in this repository. Install for</div>
        <button
          v-for="agent in HOOK_AGENTS"
          :key="agent.id"
          class="menu-item"
          role="menuitem"
          @click="select(state.loop ?? 'default', agent.id)"
        >{{ agent.label }}</button>
      </template>
      <div class="menu-separator"></div>
      <button class="menu-item" role="menuitem" @click="openManage">Manage loops…</button>
    </div>
    <HookLoopsModal v-if="manageOpen" :state="state" :space="space" @update="state = $event" @close="manageOpen = false" />
  </div>
</template>

<style scoped>
.hook-control {
  &.row { flex: none; margin-right: 0.5rem; }
  &.row .menu {
    position: fixed;
    overflow: auto;
    max-width: calc(100vw - 16px);
    .menu-item { white-space: normal; overflow-wrap: anywhere; }
  }
  .icon-btn span {
    max-width: min(12rem, 27vw);
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .icon-btn.on {
    background: #163d30;
    border-color: #39986d;
    color: #90e9b5;
    &::before {
      content: '';
      width: 0.48rem;
      height: 0.48rem;
      border-radius: 50%;
      background: #4ade80;
    }
    &:hover { background: #21543e; }
  }
  .hidden { visibility: hidden; }
}
</style>
