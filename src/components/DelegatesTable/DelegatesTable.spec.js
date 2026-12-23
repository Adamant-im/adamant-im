import { describe, expect, it } from 'vitest'
import { shallowMount } from '@vue/test-utils'
import { createStore } from 'vuex'
import DelegatesTable from './DelegatesTable.vue'

describe('DelegatesTable', () => {
  const delegates = { U1: { username: 'lynx', rank: 1 }, U2: { username: 'kpeo', rank: 2 } }

  it.each([['Lynx'], [' lynx '], ['LY']])('finds a delegate by "%s"', (searchQuery) => {
    const wrapper = shallowMount(DelegatesTable, {
      props: { waitingForConfirmation: false, searchQuery, page: 1 },
      global: {
        plugins: [
          createStore({ modules: { delegates: { namespaced: true, state: { delegates } } } })
        ]
      }
    })

    expect(wrapper.vm.searchDelegates.map(({ username }) => username)).toEqual(['lynx'])
  })
})
