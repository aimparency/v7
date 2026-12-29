<script setup lang="ts">
import { computed, onMounted, ref, useId } from 'vue'
import { toBowmanPath } from 'shared'
import type { ProjectMeta } from 'shared'
import { trpc } from '../trpc'
import { hasAccounts } from '../utils/runtime-config'

const props = defineProps<{
  destination: string
  localProjects?: Array<{ path: string, bowmanPath: string, name?: string }>
}>()
const emit = defineEmits<{ merged: [statuses: NonNullable<ProjectMeta['statuses']>] }>()
const busy = defineModel<boolean>('busy', { required: true })
const accounts = hasAccounts()
const sourceInput = ref<HTMLInputElement | null>(null)
const sourceId = useId()
const sourceListId = `${sourceId}-options`
const source = ref('')
const error = ref('')
type MergeResult = Awaited<ReturnType<typeof trpc.space.mergeIdeaSpace.mutate>>
const result = ref<MergeResult | null>(null)
const serverSources = ref<Array<{ address: string, label: string }>>([])
const localProjects = ref<NonNullable<typeof props.localProjects>>([])
const sources = computed(() => accounts ? serverSources.value : (props.localProjects ?? localProjects.value)
  .filter(project => project.bowmanPath !== toBowmanPath(props.destination))
  .map(project => ({
    address: project.path,
    label: project.name ?? project.path.split('/').filter(Boolean).pop() ?? project.path
  })))

onMounted(async () => {
  sourceInput.value?.focus()
  try {
    if (accounts) {
      serverSources.value = (await trpc.spaces.list.query())
        .filter(space => space.slug !== props.destination && !space.missing)
        .map(space => ({ address: space.slug, label: space.name }))
    } else if (props.localProjects === undefined) {
      localProjects.value = (await trpc.project.discoverLocalProjects.query()).projects
    }
  } catch {
    // The address can be entered directly when suggestions are unavailable.
  }
})

function resetPreview() {
  result.value = null
  error.value = ''
}

function countLabel(count: number, label: string) {
  return `${count} ${label}${count === 1 ? '' : 's'}`
}

function confirmMerge() {
  if (result.value?.state === 'preview') return mergeSpace(result.value.confirmationToken)
}

async function mergeSpace(confirmationToken?: string) {
  const sourceSpace = source.value.trim()
  const space = props.destination
  if (!sourceSpace || busy.value) return
  busy.value = true
  resetPreview()
  try {
    const response = await trpc.space.mergeIdeaSpace.mutate({ space, sourceSpace, confirmationToken })
    if (props.destination !== space) return
    result.value = response
    if (response.state === 'merged') emit('merged', response.statuses)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="merge-form" :aria-busy="busy">
    <label :for="sourceId">Source idea space</label>
    <p class="merge-hint">Copy ideas, connections, and phases into the open space.</p>
    <div class="merge-source-row">
      <input :id="sourceId" ref="sourceInput" v-model="source" type="text" :list="sourceListId"
        :placeholder="accounts ? 'Space slug on this server' : 'Space slug or local project path'"
        :disabled="busy" @input="resetPreview" @keydown.enter.prevent="mergeSpace()" />
      <datalist :id="sourceListId">
        <option v-for="candidate in sources" :key="candidate.address" :value="candidate.address">{{ candidate.label }}</option>
      </datalist>
      <button type="button" class="btn-secondary" :disabled="busy || !source.trim()" @click="mergeSpace()">Preview merge</button>
    </div>
    <p v-if="error" role="alert">{{ error }}</p>
    <div v-if="result" aria-live="polite">
      <template v-if="result.state === 'preview'">
        <p>
          Copy {{ countLabel(result.ideas, 'active idea') }}, {{ countLabel(result.archived, 'archived idea') }},
          and {{ countLabel(result.phases, 'phase') }} from {{ result.source }} into {{ result.destination }}.
        </p>
        <p v-if="result.skippedSelfLinks">
          {{ countLabel(result.skippedSelfLinks, 'link') }} back to the destination will be skipped.
        </p>
        <button type="button" class="btn-primary" :disabled="busy" @click="confirmMerge">Confirm merge</button>
      </template>
      <p v-else-if="result.state === 'merged'">Merged {{ result.source }} into {{ result.destination }}.</p>
      <p v-else-if="result.state === 'alreadyMerged'">This source has already been merged here.</p>
      <p v-else-if="result.state === 'empty'">This source has no ideas or phases to merge.</p>
    </div>
  </div>
</template>

<style scoped>
.merge-form label { display: block; font-weight: 600; }
.merge-hint { color: #bbb; font-size: 0.875rem; margin: 0.25rem 0 0.625rem; }
.merge-source-row { display: flex; flex-wrap: wrap; gap: 0.5rem; }
.merge-source-row input {
  flex: 1;
  min-width: min(14rem, 100%);
  padding: 0.5rem;
  background: #1a1a1a;
  border: 1px solid #555;
  border-radius: 3px;
  color: #e0e0e0;
}
.merge-form p[role="alert"] { color: #ff9a9a; }
</style>
