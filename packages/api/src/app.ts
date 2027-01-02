// API application: global middleware and routes, without the server
import { Hono } from 'hono'
import { config } from './config'
import { rememberPeerAddress } from './libs/client-ip'
import { limitBody } from './middleware/body-limit.middleware'
import { cors } from './middleware/cors.middleware'
import authRoutes from './routes/auth.routes'
import pinRoutes from './routes/pin.routes'
import userRoutes from './routes/user.routes'
import vaultRoutes from './routes/vault.routes'

export const app = new Hono()

app.use('*', async (c, next) => {
  rememberPeerAddress(c)
  await next()
})

// Applies to all routes, including 404s
app.use('*', cors)
app.use('*', limitBody(config.bodyLimit.default))

// Mount routes
app.route('/auth', authRoutes)
app.route('/user', userRoutes)
app.route('/pin', pinRoutes)
app.route('/vault', vaultRoutes)

// Health check endpoint
app.get('/', (c) => {
  return c.json({
    status: 'ok',
    message: 'Bookmarks API - Secure authentication system'
  })
})
