import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile, access } from 'node:fs/promises'
import path from 'node:path'
import { AdapterRegistry, ProjectSession, readBytes, readText } from '@urm/core/node'
import { TiledAdapter } from '@urm/tiled'
import { RpgMakerAdapter } from '@urm/mv-mz'
import { exportMaps } from '../packages/cli/src/export.js'
import { createDesktopSession } from '../apps/desktop/src/index.js'
import { generateTiled } from './tiled-fixture.js'

async function temporary(run: (root: string) => Promise<void>) {
  await mkdir('.local', { recursive: true })
  const parent = await realpath('.local')
  const root = await mkdtemp(path.join(parent, 'test-core-'))
  try {
    await run(root)
  } finally {
    assert.equal(path.dirname(await realpath(root)), parent)
    assert.match(path.basename(root), /^test-core-[a-z0-9]{6}$/i)
    await rm(root, { recursive: true })
  }
}
test('Registry · 拒绝重复 ID，探测器失败后继续，保留只读挂载边界', () =>
  temporary(async (root) => {
    const registry = new AdapterRegistry()
    const broken = new RpgMakerAdapter()
    broken.detect = async () => {
      throw new Error('探测失败')
    }
    registry.register(broken).register(new TiledAdapter())
    assert.throws(() => registry.register(new TiledAdapter()), /重复/)
    const game = path.join(root, 'fixture')
    await generateTiled(game)
    const session = await ProjectSession.open(registry, game)
    assert.equal(session.project.engineLabel, 'Tiled')
    await writeFile(path.join(root, 'outer.txt'), 'outer')
    await assert.rejects(readBytes(game, '../outer.txt'), /越界/)
    await assert.rejects(readText(game, path.join(root, 'outer.txt')), /相对路径/)
    const other = path.join(root, 'external')
    await mkdir(other)
    await symlink(other, path.join(game, 'link'), 'junction')
    await writeFile(path.join(other, 'private.txt'), 'outside')
    await assert.rejects(readText(game, 'link/private.txt'), /越界/)
    const alias = path.join(root, 'alias')
    await symlink(game, alias, 'junction')
    await assert.rejects(exportMaps(session, path.join(alias, 'nested', 'out')), /只读保护/)
    await assert.rejects(access(path.join(game, 'nested')))
  }))

test('Tiled · 兼容隐藏 doors / chests 元数据，忽略不可见美术层', () =>
  temporary(async (root) => {
    const doc =
      '<map orientation="orthogonal" width="8" height="6" tilewidth="16" tileheight="16">' +
      '<layer name="hidden" visible="0"><data encoding="csv">80</data></layer>' +
      '<objectgroup name="doors" visible="0"><object type="portal" x="16" y="48"><properties>' +
      '<property name="x" value="7"/><property name="y" value="4"/></properties></object></objectgroup>' +
      '<objectgroup name="chests" visible="0"><object x="32" y="64"/></objectgroup></map>'
    await writeFile(path.join(root, 'doors.tmx'), doc)
    const parsed = await new TiledAdapter().parseMap(root, 1)
    assert.deepEqual(
      parsed.events.map((e) => e.kind),
      ['transfer', 'chest'],
    )
    assert.deepEqual(parsed.transfers, [
      { sourceMapId: 1, sourceX: 1, sourceY: 3, targetMapId: 1, targetX: 7, targetY: 4 },
    ])
    assert.ok(parsed.layers.every((l) => l.data.every((n) => !n)))
    assert.ok(parsed.warnings.some((s) => s.includes('同图传送')))
  }))

test('Desktop · 本地会话使用随机端口、限制读资源、可正常关闭', () =>
  temporary(async (root) => {
    await generateTiled(root)
    const desktop = await createDesktopSession(root)
    try {
      assert.match(desktop.url, /^http:\/\/127\.0\.0\.1:\d+\/$/)
      assert.equal((await fetch(desktop.url + 'api/project')).status, 200)
      assert.equal((await fetch(desktop.url + 'api/asset?ref=unknown.png')).status, 404)
      assert.equal((await fetch(desktop.url + 'api/project', { method: 'POST' })).status, 403)
      assert.equal(
        (await fetch(desktop.url + 'api/project', { headers: { Origin: 'https://example.org' } })).status,
        403,
      )
    } finally {
      await desktop.close()
    }
  }))
