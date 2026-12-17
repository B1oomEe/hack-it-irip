import type { components } from '../../src/api/schema'

export type Page = components['schemas']['SdoPage']
export type Summary = components['schemas']['SdoSummary']
export type Detail = components['schemas']['SdoDetail']

export const catalog = '/api/integration/v1/hackathons'
export const cardUrl = (id: string) => `${catalog}/${encodeURIComponent(id)}`

export function get(url: string, signal?: AbortSignal) {
  return fetch(url, { credentials: 'omit', cache: 'no-store', mode: 'same-origin', redirect: 'error', signal })
}

export class ApiError extends Error {
  readonly status: number

  constructor(status: number) {
    super(`HTTP ${status}`)
    this.status = status
  }
}

export async function read<T>(url: string, signal: AbortSignal): Promise<T> {
  const response = await get(url, signal)
  if (!response.ok) throw new ApiError(response.status)
  return response.json()
}
