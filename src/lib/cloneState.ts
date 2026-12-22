import { toRaw } from 'vue'

/** Removes Vue proxies on every level: a raw array may hold reactive items */
function toDeepRaw(value: unknown): unknown {
  const raw = toRaw(value)
  if (Array.isArray(raw)) return raw.map(toDeepRaw)
  if (raw === null || typeof raw !== 'object') return raw

  const prototype = Object.getPrototypeOf(raw)
  if (prototype !== Object.prototype && prototype !== null) return raw

  return Object.fromEntries(Object.entries(raw).map(([key, item]) => [key, toDeepRaw(item)]))
}

/**
 * Clone Vuex state without retaining Vue proxies or references to mutable nested values.
 */
export function cloneState<T>(value: T): T {
  return structuredClone(toDeepRaw(value)) as T
}
