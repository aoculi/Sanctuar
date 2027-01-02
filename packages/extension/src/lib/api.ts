/**
 * API client for secure extension
 */

import type { AuthSession } from '@/components/hooks/providers/useAuthSessionProvider'
import { reportConnection } from '@/lib/connection'
import { STORAGE_KEYS } from '@/lib/constants'
import { storeRefreshedToken } from '@/lib/sessionBootstrap'
import {
  endSession,
  getSessionEnd,
  isUnexplainedRefusal,
  markSessionUnknown
} from '@/lib/sessionEnd'
import { getApiUrl, getStorageItem } from '@/lib/storage'

/**
 * API client types
 */
export type ApiClientOptions = {
  method?: string
  headers?: Record<string, string>
  body?: unknown
  /** Give up when the server has been silent for this long */
  timeoutMs?: number
  /** Let the request finish even if the page closes (the popup does on blur) */
  keepalive?: boolean
  /** Without the token of the stored session: signing in has nothing to do with it */
  anonymous?: boolean
}

export type ApiSuccess<T = unknown> = {
  data: T
  status: number
}

export type ApiError = {
  status: number
  message: string
  details?: unknown
  /** Why a token was refused, see packages/api/README.md */
  code?: string
  /** With a 429: seconds until the server accepts such requests again */
  retryAfter?: number
}

/** Long enough for a slow connection, as it starts again with each byte received */
const DEFAULT_TIMEOUT_MS = 20_000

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

/** Rounded up, so that it is never too early */
export function formatWait(seconds: number): string {
  const inMinutes = seconds > 90
  const count = Math.max(1, Math.ceil(inMinutes ? seconds / 60 : seconds))
  return `${count} ${inMinutes ? 'minute' : 'second'}${count === 1 ? '' : 's'}`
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
 * Parse response body (handles JSON and text)
 * @param response - Fetch response
 * @param onProgress - Called each time a part of it arrives
 * @returns Parsed data
 */
async function parseResponseBody(
  response: Response,
  onProgress: () => void
): Promise<unknown> {
  const reader = response.body?.getReader()
  const parts: Uint8Array<ArrayBuffer>[] = []
  for (;;) {
    const part = await reader?.read()
    if (!part || part.done) break
    onProgress()
    parts.push(part.value)
  }
  const text = await new Blob(parts).text()
  if (text.length === 0) return null

  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

/**
 * Main API client function
 *
 * Uses the token of the stored session, unless the caller gives an
 * `Authorization` header or asks for none. If the server refuses the stored one:
 * - an expired access token is refreshed, and the request sent again. Servers of
 *   earlier versions do not say that it expired, so this is tried whenever there
 *   is no other reason
 * - if the session itself is over, this device is signed out before this throws
 *   (see lib/sessionEnd)
 * - for any other reason the session stays, marked as unknown to the server, and
 *   so does the copy of the vault: see the README of the API
 * @param path - API endpoint path
 * @param options - Request options
 * @returns Promise with response data and status
 * @throws ApiError on failure
 */
export async function apiClient<T = unknown>(
  path: string,
  options: ApiClientOptions = {}
): Promise<ApiSuccess<T>> {
  const session =
    options.anonymous || options.headers?.Authorization
      ? null
      : await getStorageItem<AuthSession>(STORAGE_KEYS.SESSION)
  if (!session?.token) return sendRequest(path, options)

  let { token } = session
  try {
    return await sendRequest(path, options, token)
  } catch (error) {
    let refusal = error
    if (isUnexplainedRefusal(error) && path !== REFRESH_PATH) {
      // Only refusing the refresh marks the session as unknown, below
      const refreshed = await refreshToken(session)
      if (!refreshed) throw error
      token = refreshed
      try {
        return await sendRequest(path, options, token)
      } catch (retryError) {
        refusal = retryError
      }
    }
    const reason = getSessionEnd(refusal)
    if (reason) {
      await endSession(token, reason).catch((endError) => {
        console.error('Failed to sign out:', endError)
      })
    } else if (isUnexplainedRefusal(refusal) && path === REFRESH_PATH) {
      await markSessionUnknown(token, refusal).catch((markError) => {
        console.error('Failed to mark the session:', markError)
      })
    }
    throw refusal
  }
}

const REFRESH_PATH = '/auth/refresh'

/**
 * @returns A new token for the same account, or null if there is none
 * @throws ApiError if the server says that the session is over
 */
async function refreshToken(session: AuthSession): Promise<string | null> {
  try {
    const { data } = await apiClient<{ token: string; expires_at: number }>(
      REFRESH_PATH,
      { method: 'POST' }
    )
    const current = await storeRefreshedToken(session.token, data)
    // Someone else may have signed in meanwhile
    return current?.userId === session.userId ? current.token : null
  } catch (error) {
    if (getSessionEnd(error)) throw error
    return null
  }
}

/** Send one request and turn a failure into an ApiError */
async function sendRequest<T>(
  path: string,
  options: ApiClientOptions,
  token?: string
): Promise<ApiSuccess<T>> {
  const {
    method = 'GET',
    headers = {},
    body,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    keepalive
  } = options

  const requestHeaders: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...headers
  }

  const requestBody = body !== undefined ? JSON.stringify(body) : undefined
  const silence = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const waitAgain = () => {
    clearTimeout(timer)
    timer = setTimeout(() => silence.abort(), timeoutMs)
  }

  let response: Response
  let data: unknown
  try {
    const url = await buildUrl(path)
    waitAgain()
    response = await fetch(url, {
      method,
      headers: requestHeaders,
      body: requestBody,
      signal: silence.signal,
      keepalive,
      credentials: 'omit',
      mode: 'cors'
    })
    waitAgain()
    data = await parseResponseBody(response, waitAgain)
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
    reportConnection(false)
    throw createApiError(
      -1,
      'Network connection failed',
      'NETWORK_ERROR_FAILED'
    )
  } finally {
    clearTimeout(timer)
  }
  reportConnection(true)

  if (!response.ok) {
    const errorData = data as {
      message?: string
      error?: string
      details?: unknown
      code?: string
    } | null
    const apiError = createApiError(
      response.status,
      errorData?.message ||
        errorData?.error ||
        (response.status === 401 ? 'Unauthorized' : 'Request failed'),
      errorData?.details
    )
    if (typeof errorData?.code === 'string') apiError.code = errorData.code
    const retryAfter = response.headers.get('Retry-After')
    if (response.status === 429 && retryAfter && /^\d+$/.test(retryAfter)) {
      apiError.retryAfter = Number(retryAfter)
      apiError.message = `Too many tries. Try again in ${formatWait(apiError.retryAfter)}.`
    }
    throw apiError
  }

  return {
    data: data as T,
    status: response.status
  }
}
