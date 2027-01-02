import http from 'node:http'

export const EXTENSION_ID = 'abcdefghijklmnopabcdefghijklmnop'
const ORIGIN = `chrome-extension://${EXTENSION_ID}`

/** Readable in a browser even if the server does not expose them */
const ALWAYS_READABLE = ['content-type', 'content-length', 'cache-control']

type Answer = {
  status: number
  headers: http.IncomingHttpHeaders
  body: string
}

function send(
  url: URL,
  method: string,
  headers: Record<string, string>,
  body?: string
): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const request = http.request(url, { method, headers }, (response) => {
      const parts: Buffer[] = []
      response.on('data', (part) => parts.push(part))
      response.on('error', reject)
      response.on('end', () =>
        resolve({
          status: response.statusCode!,
          headers: response.headers,
          body: Buffer.concat(parts).toString('utf8')
        })
      )
    })
    request.on('error', reject)
    request.end(body)
  })
}

/** For what is not part of a page, such as controlling the server */
export const plainFetch = (async (input: string, init: RequestInit = {}) => {
  const answer = await send(
    new URL(input),
    init.method ?? 'GET',
    {},
    init.body as string
  )
  return new Response(answer.body || null, { status: answer.status })
}) as unknown as typeof fetch

const list = (header: unknown) =>
  String(header ?? '')
    .toLowerCase()
    .split(',')
    .map((name) => name.trim())

/**
 * What `fetch` does in a page of the extension: ask first if the server allows the
 * request (CORS), refuse what it does not, and hide the headers it does not expose.
 * @param address - Where the device is: limits of the server are per address
 */
export async function browserFetch(
  url: URL,
  init: RequestInit,
  { address, userAgent }: { address: string; userAgent: string }
): Promise<Response> {
  const method = init.method ?? 'GET'
  const own = (init.headers ?? {}) as Record<string, string>
  const device = {
    Origin: ORIGIN,
    'User-Agent': userAgent,
    'X-Forwarded-For': address
  }
  const isAllowedBy = ({ headers }: Answer) =>
    ['*', ORIGIN].includes(headers['access-control-allow-origin'] ?? '')
  const blocked = (why: string) => {
    console.error(`Blocked by CORS: ${method} ${url.pathname}: ${why}`)
    return new TypeError('Failed to fetch')
  }

  const asked = Object.keys(own).filter((name) => !/^accept$/i.test(name))
  const preflight = await send(url, 'OPTIONS', {
    ...device,
    'Access-Control-Request-Method': method,
    'Access-Control-Request-Headers': asked.join(',').toLowerCase()
  })
  const allowed = preflight.headers
  if (preflight.status >= 300 || !isAllowedBy(preflight)) {
    throw blocked('origin')
  }
  if (
    !list(allowed['access-control-allow-methods']).includes(
      method.toLowerCase()
    )
  )
    throw blocked('method')
  const allowedHeaders = list(allowed['access-control-allow-headers'])
  if (!asked.every((name) => allowedHeaders.includes(name.toLowerCase())))
    throw blocked('headers')

  const body = init.body as string | undefined
  const answer = await send(
    url,
    method,
    {
      ...own,
      ...device,
      ...(body === undefined
        ? {}
        : { 'Content-Length': String(Buffer.byteLength(body)) })
    },
    body
  )
  if (!isAllowedBy(answer)) throw blocked('origin of the answer')

  const readable = [
    ...ALWAYS_READABLE,
    ...list(answer.headers['access-control-expose-headers'])
  ]
  return new Response(answer.body || null, {
    status: answer.status,
    headers: Object.entries(answer.headers)
      .filter(([name]) => readable.includes(name))
      .map(([name, value]): [string, string] => [name, String(value)])
  })
}
