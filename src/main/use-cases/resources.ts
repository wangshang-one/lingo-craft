import type { RegisteredAsset } from '../modules/resources'
export interface ResourceTransaction {
  listAssets(): readonly RegisteredAsset[]
  findAsset(assetId: string): RegisteredAsset | null
}
export interface ResourceStore {
  transaction<T>(work: (tx: ResourceTransaction) => T): T
}

export function createResourceOperations(deps: {
  readonly store: ResourceStore
  readonly newId: () => string
  readonly now: () => Date
}) {
  const { store } = deps
  function list(): readonly RegisteredAsset[] {
    return store.transaction((tx) => tx.listAssets())
  }

  function find(assetId: string): RegisteredAsset | null {
    return store.transaction((tx) => tx.findAsset(assetId))
  }

  return { list, find }
}
