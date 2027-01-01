import { app } from './app'
import { config } from './config'

// Start server bound to loopback only (127.0.0.1) unless HOST says otherwise
// @ts-ignore - Bun is available at runtime
const server = Bun.serve({
  port: config.server.port,
  hostname: config.server.host,
  fetch: app.fetch
})
