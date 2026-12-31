// Registration of files in the source folder (M5, 0074/0081). Pages send relative
// paths taken from the current folder scan; the host looks up the file details.

export const resourcesChannels = {
  status: 'resources:status',
  register: 'resources:register',
  relocate: 'resources:relocate',
  importFiles: 'resources:import'
} as const

export interface MissingResource {
  readonly assetId: string
  readonly relativePath: string
  readonly name: string
  // Unregistered files in the folder with the same name and size: likely the moved file.
  readonly candidates: readonly string[]
}

export type ResourcesStatus =
  | {
      readonly available: true
      // Registered files found at their path; the asset ID opens them (0083).
      readonly registered: readonly { readonly relativePath: string; readonly assetId: string }[]
      // Registered files whose size differs from when they were registered.
      readonly changed: readonly string[]
      readonly missing: readonly MissingResource[]
    }
  | { readonly available: false; readonly reason: 'database_unavailable' | 'no_library' }

export type ResourceActionResult =
  | {
      readonly ok: true
      readonly registered: number
      readonly skipped: number
      // Files registered now, including existing registrations, in selection order.
      readonly imported: readonly string[]
      readonly unsupported: readonly string[]
    }
  | {
      readonly ok: false
      readonly code:
        | 'database_unavailable'
        | 'no_library'
        | 'invalid_request'
        | 'not_found'
        | 'path_taken'
        | 'record_newer'
        | 'failed'
    }

export type ResourceImportResult =
  | (Extract<ResourceActionResult, { ok: true }> & {
      readonly copied: number
      readonly unregistered: readonly string[]
    })
  | Extract<ResourceActionResult, { ok: false }>

export interface ResourcesApi {
  status(): Promise<ResourcesStatus>
  register(relativePaths: readonly string[]): Promise<ResourceActionResult>
  relocate(assetId: string, relativePath: string): Promise<ResourceActionResult>
  importFiles(): Promise<ResourceImportResult>
}
