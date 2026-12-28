<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { checkRun, ciEvidence, type Verdict } from '../utils/ci-evidence'

const props = defineProps<{ comment: string }>()
const claim = computed(() => ciEvidence(props.comment))
const verdict = ref<Verdict>()
const checking = ref(false)
watch(claim, () => {
  verdict.value = undefined
  checking.value = false
})
async function verify() {
  const current = claim.value
  if (!current || checking.value) return
  checking.value = true
  const result = await checkRun(current)
  if (claim.value !== current) return
  checking.value = false
  verdict.value = result
}
</script>

<template>
  <div class="evidence" @click.stop>
    <template v-if="claim">
      <button type="button" :disabled="checking" @click="verify"
        :title="'Query GitHub for ' + claim.repo + ' run ' + claim.run">
        {{ checking ? 'Checking…' : verdict ? 'Recheck CI' : 'Check CI' }}
      </button>
      <span aria-live="polite" :class="verdict">{{ verdict }} · {{ claim.repo }} #{{ claim.run }} · {{ claim.sha.slice(0, 8) }}</span>
    </template>
    <details v-else>
      <summary>CI unverifiable</summary>
      Add one line to the status comment with a public GitHub Actions run and its full commit hash.
      <code>CI: https://github.com/owner/repo/actions/runs/123 &lt;40-character SHA&gt;</code>
    </details>
  </div>
</template>

<style scoped>
.evidence { margin-top: 6px; font-size: 12px; overflow-wrap: anywhere; }
button, summary { cursor: pointer; }
button { margin-right: 6px; }
code { display: block; user-select: text; }
.verified-good { color: var(--status-implemented, #36ba89); }
.verified-bad { color: var(--status-failed, #f57676); }
</style>
