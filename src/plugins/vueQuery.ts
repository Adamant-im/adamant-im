import { QueryClient } from '@tanstack/vue-query'

export const queryClient = new QueryClient()

export function clearQueryClient() {
  void queryClient.cancelQueries()
  queryClient.clear()
}
