import 'dotenv/config'
import { createServer } from 'node:http'
import app from './app'
import { pool } from './config/database'
import { getBalls, getBallsThrough, getReplayBoundary } from './repositories/match.repository'
import { LiveMatchWebSocketServer } from './websocket/live-match-websocket-server'
import { simulator } from './simulator/simulator.service'
import { recoverPredictionRounds } from './services/prediction.service'
import { parseHttpPort, safeListenErrorCode } from './config/server'
import { commentaryWorker } from './services/commentary-runtime'

const port = parseHttpPort(process.env.PORT)
const nodeEnv = process.env.NODE_ENV ?? 'development'

const server = createServer(app)
const liveMatches = new LiveMatchWebSocketServer(server, { getBalls, getBallsThrough, getReplayBoundary })
let serverReady = false

server.listen(port, () => {
  serverReady = true
  console.log(`Krikbuzz backend listening on port ${port} (${nodeEnv})`)
  commentaryWorker.start()
  void recoverPredictionRounds()
    .catch(() => { console.error('Prediction settlement recovery failed; backend remains available') })
    .finally(() => {
      void simulator.start().catch(() => {
        console.error('Simulator startup failed; backend remains available')
      })
    })
})

server.on('error', (error: NodeJS.ErrnoException) => {
  console.error(`HTTP server failed (${safeListenErrorCode(error)})`)
  if (!serverReady) {
    process.exitCode = 1
    void liveMatches.close().then(() => commentaryWorker.stop()).then(() => pool.end()).catch(() => { process.exitCode = 1 })
  } else shutdown('SIGTERM')
})

let isShuttingDown = false

function shutdown(signal: NodeJS.Signals): void {
  if (isShuttingDown) return
  isShuttingDown = true
  console.log(`Received ${signal}; shutting down`)

  void (async () => {
    await simulator.shutdown()
    await liveMatches.close()
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve())
    })
    await commentaryWorker.stop()
    await pool.end()
  })().catch(() => {
    console.error('Server shutdown failed')
    process.exitCode = 1
  })
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
