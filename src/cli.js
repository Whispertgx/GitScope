import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { scan } from './repository.js'

const args = process.argv.slice(2)
if (!args.length || args.includes('--help')) {
  console.log(
    'node src/cli.js <local-git-repo> [other-repo ...]\nReports include local source code. Do not publish without review.',
  )
} else {
  try {
    const repos = []
    for (const dir of args) repos.push(scan(dir))
    const ui = (name) => readFileSync(new URL('../ui/' + name, import.meta.url), 'utf8')
    const data = JSON.stringify(repos).replaceAll('<', '\\u003c')
    const template = ui('index.html')
    const style = /<link\s+rel="stylesheet"\s+href="style\.css"\s*\/?>/
    const viewer = /<script\s+src="viewer\.js"\s*>\s*<\/script>/
    if (!style.test(template) || !viewer.test(template)) throw Error('缺少报告模板资源')
    const html = template
      .replace(style, () => '<style>' + ui('style.css') + '</style>')
      .replace(
        viewer,
        () =>
          '<script type="application/json" id="data">' +
          data +
          '</script><script>' +
          ui('viewer.js') +
          '</script>',
      )
    mkdirSync('dist', { recursive: true })
    writeFileSync('dist/index.html', html)
    for (const r of repos)
      console.log(
        r.name,
        r.rev.slice(0, 7),
        r.files.length + ' files',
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
