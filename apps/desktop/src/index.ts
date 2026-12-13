import { serve } from '../../../packages/cli/src/server.js'

import type { ViewerOptions } from '../../../packages/cli/src/projectHost.js'

/** Use the OS-selected port directly. There is no probe-and-bind race or child server. */
export async function createDesktopSession(gameDir: string, options: ViewerOptions = {}) {
  const server = await serve(gameDir, 0, options)
  const address = server.address()
  if (!address || typeof address === 'string') {
    server.close()
    throw new Error('无法分配本地查看器端口')
  }
  let closing: Promise<void> | undefined
  return {
    url: 'http://127.0.0.1:' + address.port + '/',
    close: () =>
      (closing ??= new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
        server.closeAllConnections()
      })),
  }
}
