export class TypedStorage<K extends string, S = unknown> {
  constructor(
    private storageKey: K,
    private defaultValue: S,
    private storage: Storage
  ) {}

  getItem(): S {
    const rawData = this.storage.getItem(this.storageKey)
    if (rawData === null) {
      return this.getDefaultValue()
    }

    try {
      return JSON.parse(rawData) ?? this.getDefaultValue()
    } catch {
      this.storage.removeItem(this.storageKey)

      return this.getDefaultValue()
    }
  }

  /**
   * Always a fresh copy: callers modify the returned value before saving it, and a shared
   * default would keep those changes in memory after `removeItem()`.
   */
  private getDefaultValue(): S {
    return structuredClone(this.defaultValue)
  }

  setItem(value: S) {
    const rawData = JSON.stringify(value)

    this.storage.setItem(this.storageKey, rawData)
  }

  removeItem() {
    this.storage.removeItem(this.storageKey)
  }
}
