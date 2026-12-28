import { ui, viewerCode, scriptData, reportShell } from './report.js'
import { depthOf, defaultDepth } from './history.js'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { scan } from './repository.js'

const args = process.argv.slice(2)
if (!args.length || args.includes('--help')) {
  console.log(
    'node src/cli.js [--history 0..500] <local-git-repo> [other-repo ...]\nDefault: 100 first-parent commits. Use 0 to exclude history.\nReports can include previous source, author names and commit titles. Review before sharing.',
  )
} else {
  try {
    const repos = []
    let history = defaultDepth
    const dirs = []
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '--history') history = depthOf(args[++i])
      else if (args[i].startsWith('--history=')) history = depthOf(args[i].slice(10))
      else if (args[i] === '--') {
        dirs.push(...args.slice(i + 1))
        break
      } else if (args[i].startsWith('--')) throw Error('未知选项 ' + args[i])
      else dirs.push(args[i])
    }
    if (!dirs.length) throw Error('请指定本地 Git 仓库')
    for (const dir of dirs) repos.push(scan(dir, { history }))
    const html = reportShell(
      '<style>' + ui('style.css') + '</style>',
      '<script type="application/json" id="data">' +
        scriptData(repos) +
        '</script><script type="module">' +
        viewerCode() +
        '</script>',
    )
    mkdirSync('dist', { recursive: true })
    writeFileSync('dist/index.html', html)
    for (const r of repos)
      console.log(
        r.name,
        r.rev.slice(0, 7),
        (r.history?.commits.length ?? 0) + ' commits',
        (r.history?.frames?.filter((f) => !f.gap).length ?? 0) + ' snapshots',
        r.files.length + ' files',
        r.files.reduce((n, f) => n + f.routines.filter((fn) => fn.complexity > 10).length, 0) +
          ' functions above CC 10 (incl. tests)',
        r.edges.length + ' references',
        r.calls.length + ' linked calls',
        r.unresolved.length + ' unlinked calls',
        r.issues.length + ' issues',
      )
    console.log(path.resolve('dist/index.html'))
  } catch (e) {
    console.error(e.stderr?.toString().trim() || e.message)
    process.exitCode = 1
  }
}
