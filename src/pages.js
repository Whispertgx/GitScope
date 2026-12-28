import { mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { scan } from './repository.js'
import { offlineReport, reportShell, scriptData, ui, viewerCode } from './report.js'
import { graphAt } from '../ui/evolution.js'

export const projects = [
  {
    name: 'GitScope',
    github: 'Whispertgx/GitScope',
    description: '源码分析与依赖追踪',
    view: 'impact',
    file: 'src/calls.js',
    fn: 'collectCalls',
    prompt: '改动 collectCalls 会影响谁？',
  },
  {
    name: 'FieldLab',
    github: 'Whispertgx/FieldLab',
    rev: 'a4e34f88126e6b26c2556901e89a97958a23ac66',
    description: '电磁场与波动仿真',
    view: 'quality',
    file: 'project.js',
    fn: 'decode',
    prompt: 'decode 的复杂度为何是 28？',
  },
  {
    name: 'WaveLink',
    github: 'Whispertgx/wavelink',
    rev: 'c1da039816b0e5e307eb53b489dcac9e575d94a2',
    description: 'OFDM 通信链路仿真',
    view: 'evolution',
    prompt: '从 4 个文件到 89 个，依赖怎么变？',
  },
]

export function publicSnapshot(repo, project, sha) {
  if (!sha || repo.rev !== sha || repo.github !== project.github)
    throw Error(project.name + ' 的来源或提交不符合发布清单')
  const history = repo.history
  if (!history?.frames?.length || history.shallow || history.frames.some((f) => f.gap))
    throw Error(
      project.name +
        ' 需要完整的公开历史快照 · ' +
        (history?.frames?.find((f) => f.gap)?.gap ?? '请检查克隆深度'),
    )
  if (
    project.fn &&
    !repo.files.find((f) => f.name === project.file)?.routines.some((fn) => fn.name === project.fn)
  )
    throw Error('示例函数已变更，请更新入口 ' + project.fn)
  // Public history uses stable per-project aliases. The local report is untouched.
  const authors = new Map()
  const commits = history.commits.map((c) => {
    if (!authors.has(c.author)) authors.set(c.author, '贡献者 ' + (authors.size + 1))
    return { ...c, author: authors.get(c.author) }
  })
  return { ...repo, name: project.name, history: { ...history, commits } }
}

function projectCard(repo, project) {
  const slug = project.name.toLowerCase()
  const link = 'explore.html?repo=' + slug + '&amp;view='
  const history = repo.history.commits
  const counts = history.map(
    (_, i) => new Set(graphAt(repo, i).edges.map((e) => JSON.stringify([e.from, e.to]))).size,
  )
  const peak = Math.max(1, ...counts)
  const step = 300 / counts.length
  const bars = counts
    .map((v, i) => {
      const h = Math.max(1, Math.round((v * 76) / peak))
      return (
        '<rect x="' +
        (step * i).toFixed(2) +
        '" y="' +
        (80 - h) +
        '" width="' +
        (step * 0.78).toFixed(2) +
        '" height="' +
        h +
        '"><title>' +
        history[i].sha.slice(0, 7) +
        ' · ' +
        v +
        ' 条依赖</title></rect>'
      )
    })
    .join('')
  const entry =
    link + project.view + (project.fn ? '&amp;file=' + project.file + '&amp;fn=' + project.fn : '')
  return `<article class="${slug}">
    <div class="heading"><h2><a href="${link}architecture">${project.name}</a></h2><a class="hash" href="https://github.com/${project.github}/tree/${repo.rev}">${repo.rev.slice(0, 7)} ↗</a></div>
    <p>${project.description}</p>
    <a class="graph" href="${link}evolution" aria-label="查看 ${project.name} 的架构演化">
      <div><span>文件依赖</span><strong>${counts.at(-1)}</strong></div>
      <svg viewBox="0 0 300 82" preserveAspectRatio="none" aria-hidden="true">${bars}</svg>
      <div class="axis"><span>${history[0].date}</span><span>${history.at(-1).date}</span></div>
      <div><span>${repo.files.length} 个文件</span><span>${history.length} 次提交</span></div>
    </a>
    <nav><a href="${link}source">源码地图</a><a href="${link}architecture">架构图</a><a href="${link}history">提交历史</a></nav>
    <a class="example" href="${entry}">${project.prompt}<span>→</span></a>
  </article>`
}

export function buildSite(dirs, output, sha) {
  if (dirs.length !== 3) throw Error('需要依次指定 GitScope、FieldLab、WaveLink 三个公开仓库')
  mkdirSync(output, { recursive: true })
  if (readdirSync(output).length) throw Error('发布目录必须为空，请指定新的输出目录')
  const emit = (name, data) => writeFileSync(resolve(output, name), data, { flag: 'wx' })
  const search = [],
    catalog = [],
    snapshots = [],
    cards = []
  for (const [i, project] of projects.entries()) {
    let snapshot = scan(dirs[i], { history: 150 })
    // Retry an interrupted interpreter once. A persistent gap still fails publication.
    if (snapshot.history?.frames.some((f) => f.gap === '历史 Python 解析未完成')) {
      console.warn(project.name, '历史 Python 解析中断，重试一次')
      snapshot = scan(dirs[i], { history: 150 })
    }
    if (!i) sha ??= snapshot.rev
    const repo = publicSnapshot(snapshot, project, project.rev ?? sha)
    const filename = project.name.toLowerCase() + '-' + repo.rev.slice(0, 12) + '.json.gz'
    const data = JSON.stringify(repo)
    if (/\/(?:Users|home)\/[\w.-]+\/|\/private\/tmp\//.test(data))
      throw Error('检测到本机路径，请检查 ' + project.name)
    const compressed = gzipSync(data, { level: 9 })
    emit(filename, compressed)
    snapshots.push(repo)
    console.log(project.name, Buffer.byteLength(data), 'bytes ->', compressed.length, 'gzip')
    catalog.push({ name: project.name, rev: repo.rev, filename })
    cards.push(projectCard(repo, project))
    for (const f of repo.files) {
      search.push([repo.name, f.name])
      for (const fn of f.routines) {
        if (!['module', 'anonymous'].includes(fn.kind))
          search.push([repo.name, f.name, fn.name, fn.line])
      }
    }
    console.log(
      repo.name,
      repo.rev,
      repo.files.length + ' files',
      repo.history.frames.length + ' snapshots',
    )
  }
  const offline = offlineReport(snapshots)
  emit('GitScope-offline.html', offline)
  const tag = sha.slice(0, 12)
  emit(
    'index.html',
    ui('home.html')
      .replace('<!--projects-->', () => cards.join('\n'))
      .replace('<!--search-->', () => scriptData(search))
      .replaceAll('SITE_VERSION', tag)
      .replace('OFFLINE_SIZE', (Buffer.byteLength(offline) / 1048576).toFixed(1)),
  )
  emit('site.js', ui('site.js'))
  emit('viewer.js', `import {createSite,entryFor} from './site.js?v=${tag}'\n` + viewerCode())
  emit('style.css', ui('style.css'))
  emit('explore.html', hostedShell(catalog, tag))
}

export function hostedShell(catalog, tag) {
  return reportShell(
    '<link rel="stylesheet" href="style.css?v=' + tag + '">',
    '<script type="application/json" id="catalog">' +
      scriptData(catalog) +
      '</script><script type="module" src="viewer.js?v=' +
      tag +
      '"></script>',
  )
    .replace("style-src 'unsafe-inline'", "style-src 'self' 'unsafe-inline'")
    .replace("script-src 'unsafe-inline'", "script-src 'self'; connect-src 'self'")
    .replace(
      '<body>',
      `<body class="public-report">
      <div id="loading" role="status"><strong>正在读取公开快照…</strong><a href="GitScope-offline.html" download>下载离线报告</a><a href="./">返回仓库索引</a></div>
      <noscript><style>#loading{display:none}</style>请开启 JavaScript 后查看报告。</noscript>`,
    )
    .replace('<div class="brand">', '<a href="./" class="brand" aria-label="返回仓库索引">')
    .replace(/GitScope\s*<\/div>/, 'GitScope</a>')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [fieldlab, wavelink, output = 'dist/site'] = process.argv.slice(2)
  if (!fieldlab || !wavelink) throw Error('npm run pages -- <FieldLab> <WaveLink> [output]')
  buildSite(['.', fieldlab, wavelink], output, process.env.GITHUB_SHA)
}
