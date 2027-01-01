/**
 * API client for secure extension
 */

import type { AuthSession } from '@/components/hooks/providers/useAuthSessionProvider'
import { STORAGE_KEYS } from '@/lib/constants'
import { clearStorageItem, getApiUrl, getStorageItem } from '@/lib/storage'

/**
 * API client types
 */
export type ApiClientOptions = {
  method?: string
  headers?: Record<string, string>
  body?: unknown
  signal?: AbortSignal
  /** Let the request finish even if the page closes (the popup does on blur) */
  keepalive?: boolean
}

export type ApiSuccess<T = unknown> = {
  data: T
  status: number
}

export type ApiError = {
  status: number
  message: string
  details?: unknown
}

/**
 * Create an ApiError object
 */
export function createApiError(
  status: number,
  message: string,
  details?: unknown
): ApiError {
  return {
    status,
    message,
    details
  }
}

/**
 * Helper functions for API client
 */

/**
 * Get API URL from storage (global setting)
 * Uses the global API URL stored separately from user settings
 */
async function getApiUrlFromStorage(): Promise<string> {
  const apiUrl = await getApiUrl()
  if (!apiUrl || apiUrl.trim() === '') {
    throw createApiError(
      -1,
      'API URL not configured',
      'NETWORK_ERROR_CONFIGURE_API'
    )
  }
  return apiUrl
}

/**
 * Build full API URL from path
 * @param path - API endpoint path
 * @returns Full URL
 */
async function buildUrl(path: string): Promise<string> {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`
  const apiUrl = await getApiUrlFromStorage()
  return `${apiUrl}${normalizedPath}`
}

/**
 * Get authorization header if session exists
 * @returns Bearer token header or undefined
 */
async function getAuthHeader(): Promise<string | undefined> {
  const session = await getStorageItem<AuthSession>(STORAGE_KEYS.SESSION)
  return session?.token ? `Bearer ${session.token}` : undefined
}

/**
 * Parse response body (handles JSON and text)
 * @param response - Fetch response
 * @returns Parsed data
 */
async function parseResponseBody(response: Response): Promise<unknown> {
  const text = await response.text()
  if (text.length === 0) return null

  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

/**
 * Handle 401 Unauthorized response
 * NOTE: We do NOT clear session here - session persistence is intentional.
 * Users should only be logged out on explicit logout action.
 * The extension will attempt token refresh on next popup open.
 */
async function handle401Error(data: unknown): Promise<never> {
  const errorData = data as {
    message?: string
    error?: string
    details?: unknown
  }
  throw createApiError(
    401,
    errorData?.message || errorData?.error || 'Unauthorized',
    errorData?.details
  )
}

/**
 * Main API client function
 * Makes HTTP requests with automatic auth header injection and error handling
 * @param path - API endpoint path
 * @param options - Request options
 * @returns Promise with response data and status
 * @throws ApiError on failure
 */
export async function apiClient<T = unknown>(
  path: string,
  options: ApiClientOptions = {}
): Promise<ApiSuccess<T>> {
  const { method = 'GET', headers = {}, body, signal, keepalive } = options

  const requestHeaders: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    ...headers
  }

  if (!requestHeaders['Authorization']) {
    const authHeader = await getAuthHeader()
    if (authHeader) {
      requestHeaders['Authorization'] = authHeader
    }
  }

  const requestBody = body !== undefined ? JSON.stringify(body) : undefined
  let response: Response
  try {
    const url = await buildUrl(path)
    response = await fetch(url, {
      method,
      headers: requestHeaders,
      body: requestBody,
      signal,
      keepalive,
      credentials: 'omit',
      mode: 'cors'
    })
  } catch (err: unknown) {
    // Check if it's already an ApiError (from getApiUrl)
    if (
      err &&
      typeof err === 'object' &&
      'status' in err &&
      'message' in err &&
      (err as ApiError).status === -1 &&
      typeof (err as ApiError).message === 'string' &&
      (err as ApiError).message.includes('API URL')
    ) {
      throw err as ApiError
    }
    // Handle network errors or other unknown errors
    const errorMessage =
      err instanceof Error ? err.message : 'Network request failed'
    throw createApiError(-1, 'Network connection failed', 'NETWORK_ERROR_FAILED')
  }

  const data = await parseResponseBody(response)

  if (response.status === 401) {
    await handle401Error(data)
  }

  if (!response.ok) {
    const errorData = data as {
      message?: string
      error?: string
      details?: unknown
    }
    throw createApiError(
      response.status,
      errorData?.message || errorData?.error || 'Request failed',
      errorData?.details
    )
  }

  return {
    data: data as T,
    status: response.status
  }
}
