// API application: global middleware and routes, without the server
import { Hono } from 'hono'
import { cors } from './middleware/cors.middleware'
import authRoutes from './routes/auth.routes'
import bookmarkTagRoutes from './routes/bookmark-tag.routes'
import bookmarkRoutes from './routes/bookmark.routes'
import tagRoutes from './routes/tag.routes'
import userRoutes from './routes/user.routes'
import vaultRoutes from './routes/vault.routes'

export const app = new Hono()

// Applies to all routes, including 404s
app.use('*', cors)

// Mount routes
app.route('/auth', authRoutes)
app.route('/user', userRoutes)
app.route('/vault', vaultRoutes)
app.route('/bookmarks', bookmarkRoutes)
app.route('/tags', tagRoutes)
app.route('/bookmark-tags', bookmarkTagRoutes)

// Health check endpoint
app.get('/', (c) => {
  return c.json({
    status: 'ok',
    message: 'Bookmarks API - Secure authentication system'
  })
})
