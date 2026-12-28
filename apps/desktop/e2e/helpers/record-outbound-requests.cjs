/**
 * Records every outbound request the app makes, for
 * `spec/outbound-requests.e2e.ts`. Electron loads it with `-r`, before the
 * app's own code, so nothing the app sends at launch is missed. CommonJS,
 * because `-r` calls `require`.
 *
 * Each entry on `globalThis.outboundRequests` is one of:
 *   - `node host:port`: a TCP connection from Node (`fetch`, `http`, `net`)
 *   - `chromium <url>`: a request from a window, or from Electron's `net`
 *   - `process <file>`: a child process, which could make requests of its own
 *     (for `execSync` the whole command line, because a shell runs it)
 *
 * Chromium requests to another machine are cancelled after they are recorded,
 * so a test run never reaches a third-party server.
 */
const childProcess = require('node:child_process')
const { syncBuiltinESMExports } = require('node:module')
const { Socket } = require('node:net')

const { app } = require('electron')

const LOOPBACK_HOSTS = ['127.0.0.1', '[::1]', 'localhost']

const outboundRequests = []
globalThis.outboundRequests = outboundRequests

const connect = Socket.prototype.connect
Socket.prototype.connect = function recordConnect(...args) {
  // `net.connect` passes its already normalized `[options, callback]` array as
  // the only argument; a direct call passes the options, or a port and a host.
  const first = Array.isArray(args[0]) ? args[0][0] : args[0]
  const options =
    typeof first === 'number'
      ? { port: first, host: typeof args[1] === 'string' ? args[1] : undefined }
      : first
  // A `path` is a local pipe, not the network.
  if (options?.port) {
    outboundRequests.push(`node ${options.host ?? 'localhost'}:${options.port}`)
  }
  return connect.apply(this, args)
}

// `spawn`, `exec`, `execFile` and `fork` all end up here.
const { ChildProcess } = childProcess
const spawn = ChildProcess.prototype.spawn
ChildProcess.prototype.spawn = function recordSpawn(options) {
  outboundRequests.push(`process ${options.file}`)
  return spawn.call(this, options)
}

// The synchronous calls never build a ChildProcess, so each has its own wrapper.
for (const name of ['spawnSync', 'execFileSync', 'execSync']) {
  const original = childProcess[name]
  childProcess[name] = function recordSyncProcess(file, ...rest) {
    outboundRequests.push(`process ${file}`)
    return original.call(this, file, ...rest)
  }
}
// Without this, the app's `import { execFileSync }` still gets the original.
syncBuiltinESMExports()

app.on('session-created', (session) => {
  session.webRequest.onBeforeRequest(({ url }, callback) => {
    const { protocol, hostname } = new URL(url)
    // file:, data: and devtools: never leave the machine.
    const isNetwork = ['http:', 'https:', 'ws:', 'wss:'].includes(protocol)
    if (isNetwork) outboundRequests.push(`chromium ${url}`)
    callback({ cancel: isNetwork && !LOOPBACK_HOSTS.includes(hostname) })
  })
})
