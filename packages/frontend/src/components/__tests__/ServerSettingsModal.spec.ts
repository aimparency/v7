import { describe, it, expect, vi, beforeEach } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import ServerSettingsModal from '../ServerSettingsModal.vue'

const { auth } = vi.hoisted(() => ({
  auth: {
    getServerSettings: { query: vi.fn() },
    setServerSettings: { mutate: vi.fn() },
    me: { query: vi.fn(async () => null) }
  }
}))
vi.mock('../../trpc', () => ({ trpc: { auth } }))

const current = {
  publicUrl: null,
  spaceCreation: 'everyone',
  signUp: { open: false, browserKey: false, wallet: false },
  notes: 'everyone',
  read: 'everyone'
}

const mountModal = async () => {
  const wrapper = mount(ServerSettingsModal)
  await flushPromises()
  return wrapper
}

describe('ServerSettingsModal', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    auth.getServerSettings.query.mockResolvedValue(current)
    auth.setServerSettings.mutate.mockReset().mockResolvedValue(undefined)
  })

  it('saves and closes on Save', async () => {
    const wrapper = await mountModal()
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(auth.setServerSettings.mutate).toHaveBeenCalledWith(expect.objectContaining({ publicUrl: '' }))
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('saves and closes with Enter in a field', async () => {
    const wrapper = await mountModal()
    const address = wrapper.find('input[placeholder="https://spaces.example.org"]')
    await address.setValue(' https://spaces.example.org ')
    await address.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(auth.setServerSettings.mutate).toHaveBeenCalledWith(expect.objectContaining({ publicUrl: 'https://spaces.example.org' }))
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('stays open and shows the error when saving fails', async () => {
    auth.setServerSettings.mutate.mockRejectedValue(new Error('not an admin'))
    const wrapper = await mountModal()
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(wrapper.text()).toContain('not an admin')
    expect(wrapper.emitted('close')).toBeUndefined()
  })

  it('closes without saving on Cancel', async () => {
    const wrapper = await mountModal()
    await wrapper.findAll('button').find((button) => button.text() === 'Cancel')!.trigger('click')
    expect(auth.setServerSettings.mutate).not.toHaveBeenCalled()
    expect(wrapper.emitted('close')).toHaveLength(1)
  })
})
