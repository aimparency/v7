import { ref, watch } from 'vue'

export function useDropdown() {
  const root = ref<HTMLElement | null>(null)
  const menuOpen = ref(false)

  watch(menuOpen, (open, _, cleanup) => {
    if (!open || !root.value) return
    const anchor = root.value
    const outside = (event: Event) => {
      if (!anchor.contains(event.target as Node)) menuOpen.value = false
    }
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        menuOpen.value = false
        anchor.querySelector('button')?.focus()
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        const items = [...anchor.querySelectorAll<HTMLButtonElement>('.menu-item:not(:disabled)')]
        if (!items.length) return
        event.preventDefault()
        event.stopPropagation()
        const index = items.findIndex(item => item === document.activeElement)
        const next = event.key === 'ArrowDown' ? index + 1 : index <= 0 ? items.length - 1 : index - 1
        items[next % items.length]?.focus()
      }
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside)
    document.addEventListener('keydown', keydown, true)
    cleanup(() => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside)
      document.removeEventListener('keydown', keydown, true)
    })
  })

  return { root, menuOpen }
}
