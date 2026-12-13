import { parseArgs } from 'node:util'
import { resolve } from 'node:path'
import { existsSync } from 'node:fs'
import { openProject } from './project.js'
import { exportMaps } from './export.js'
import { serve } from './server.js'

async function main() {
  const {
    positionals: [command, dir],
    values,
  } = parseArgs({
    allowPositionals: true,
    options: {
      out: { type: 'string', short: 'o' },
      scale: { type: 'string' },
      time: { type: 'string' },
      map: { type: 'string' },
      ir: { type: 'boolean' },
      'no-sprites': { type: 'boolean' },
      port: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (values.help || (!dir && command !== 'serve') || !['inspect', 'export', 'serve'].includes(command)) {
    console.log(
      'UniversalRPGMapper · Node.js\n  inspect <游戏目录>\n  export <游戏目录> [-o 目录] [--scale 1..4] [--time 毫秒] [--map 编号] [--ir] [--no-sprites]\n  --no-sprites  隐藏事件外观，保留事件和传送数据\n  serve [游戏目录] [--port 5173]',
    )
    if (!values.help) process.exitCode = 1
    return
  }
  if (command === 'serve') {
    const server = await serve(
      dir ?? (existsSync('.local/demo') ? '.local/demo' : undefined),
      Number(values.port ?? 5173),
    )
    const addr = server.address()
    if (addr && typeof addr === 'object')
      console.log('只读查看器  http://127.0.0.1:' + addr.port + '/   Ctrl+C 退出')
    return
  }
  const session = await openProject(dir)
  if (command === 'inspect') {
    console.log(JSON.stringify(await session.scan(), null, 2))
    return
  }
  const dest = resolve(values.out ?? 'exports')
  const { files, project } = await exportMaps(session, dest, {
    scale: Number(values.scale ?? 1),
    time: Number(values.time ?? 0),
    map: values.map === undefined ? undefined : Number(values.map),
    ir: values.ir,
    sprites: !values['no-sprites'],
  })
  for (const issue of project.warnings) console.warn('告警 · ' + issue)
  console.log(
    project.name +
      ' [' +
      project.engine +
      ']  ' +
      files.length +
      ' 张 PNG，' +
      project.transfers.length +
      ' 条传送，' +
      project.warnings.length +
      ' 条告警\n' +
      dest +
      '  world_graph.json',
  )
  if (files.length !== (values.map === undefined ? project.maps.length : 1)) process.exitCode = 2
}
main().catch((error) => {
  console.error('无法完成：' + error.message)
  process.exitCode = 1
})
