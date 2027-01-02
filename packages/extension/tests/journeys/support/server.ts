import { spawn, type ChildProcess } from 'node:child_process'
import path from 'node:path'

import { plainFetch } from './network'

const API = path.resolve(import.meta.dirname, '../../../../api/tests/journeys')
const START_TIMEOUT_MS = 20_000

/** The real API in its own process: see packages/api/tests/journeys/server.ts */
export class Server {
  private constructor(
    private process: ChildProcess,
    readonly port: number,
    private controlPort: number
  ) {}

  static async start(): Promise<Server> {
    // Not from packages/api: Bun would read the .env file that is there
    const child = spawn('bun', ['run', path.join(API, 'server.ts')], {
      cwd: API,
      stdio: ['pipe', 'pipe', 'pipe']
    })
    let output = ''
    const ports = await new Promise<{ api: number; control: number }>(
      (resolve, reject) => {
        const fail = (why: string) => {
          child.kill()
          reject(
            new Error(
              `The API did not start: ${why}. The journeys need Bun and the dependencies of packages/api.\n${output}`
            )
          )
        }
        const timer = setTimeout(
          () => fail('no answer in time'),
          START_TIMEOUT_MS
        )
        child.on('error', (error) => fail(error.message))
        child.on('exit', (code) => fail(`exit code ${code}`))
        child.stderr.on('data', (data) => (output += data))
        child.stdout.on('data', (data) => {
          output += data
          const line = /^\{"api".*\}$/m.exec(output)
          if (!line) return
          clearTimeout(timer)
          child.removeAllListeners('exit')
          resolve(JSON.parse(line[0]))
        })
      }
    )
    const server = new Server(child, ports.api, ports.control)
    child.stderr.on('data', (data) => (server.errors += data))
    return server
  }

  private errors = ''

  /** What the API wrote to its error log since the last time */
  takeErrors() {
    const { errors } = this
    this.errors = ''
    // Each request with a token that expired, which is how a device finds out
    return errors.replaceAll(/^Token verification failed: .*\n/gm, '')
  }

  stop() {
    this.process.kill()
  }

  private async ask<T>(what: string, body: object): Promise<T> {
    const response = await plainFetch(
      `http://127.0.0.1:${this.controlPort}${what}`,
      { method: 'POST', body: JSON.stringify(body) }
    )
    const answer = (await response.json()) as { result: T; error?: string }
    if (answer.error) throw new Error(answer.error)
    return answer.result
  }

  moveClock = (ms: number) => this.ask('/clock', { ms })

  /** Read the database */
  rows = <T = Record<string, unknown>>(sql: string, ...params: string[]) =>
    this.ask<T[]>('/rows', { sql, params })

  /** Turn an account into one from before login keys, with the same vault */
  makeOlder = (login: string, password: string) =>
    this.ask('/make-older', { login, password })
}

/** The server of this test file */
export let server: Server

export const startServer = async () => void (server = await Server.start())
export const stopServer = () => server.stop()
