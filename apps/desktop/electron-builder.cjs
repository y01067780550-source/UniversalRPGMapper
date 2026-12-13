const { join } = require('node:path')
const { existsSync } = require('node:fs')
// Use the lockfile-pinned zip tool without fetching an extra release from GitHub.
process.env.ELECTRON_BUILDER_7ZIP_PATH ??= require('7zip-bin').path7za
const base = join(__dirname, '../../release')
// Never let a subsequent pack erase portable data from an already launched build.
const output = existsSync(join(base, 'win-unpacked/user-data')) ? join(base, 'build-' + Date.now()) : base
module.exports = {
  appId: 'org.universalrpgmapper.desktop',
  productName: 'UniversalRPGMapper',
  electronVersion: require('electron/package.json').version,
  electronDist: require('node:path').dirname(require('electron')),
  directories: { app: 'dist', output },
  asar: true,
  asarUnpack: ['native/**'],
  afterPack: async ({ appOutDir }) => {
    await require('node:fs/promises').rm(join(appOutDir, 'resources', 'default_app.asar'), { force: true })
  },
  files: ['main.cjs', 'preload.cjs', 'viewer/**/*', 'native/**/*', 'icon.ico', 'package.json'],
  extraResources: [
    { from: 'dist/demo', to: 'demo', filter: ['**/*.png', '**/*.json'] },
    { from: 'dist/THIRD-PARTY-NOTICES.txt', to: 'THIRD-PARTY-NOTICES.txt' },
  ],
  npmRebuild: false,
  nodeGypRebuild: false,
  artifactName: 'UniversalRPGMapper-${version}-win-${arch}.zip',
  win: {
    icon: 'assets/icon.ico',
    target: ['dir', 'zip'],
  },
  publish: null,
}
