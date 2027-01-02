import { app } from './app'
import { config } from './config'
import { startSessionCleanUp } from './services/session-cleanup.service'

// Start server bound to loopback only (127.0.0.1) unless HOST says otherwise
// @ts-ignore - Bun is available at runtime
const server = Bun.serve({
  port: config.server.port,
  hostname: config.server.host,
  // Backstop for the app's own body limit, which answers with a JSON error.
  // Bun does not apply it to chunked requests.
  maxRequestBodySize: 2 * config.bodyLimit.default,
  fetch: app.fetch
})

startSessionCleanUp()
