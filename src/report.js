import { readFileSync } from 'node:fs'

export const ui = (name) => readFileSync(new URL('../ui/' + name, import.meta.url), 'utf8')
export const scriptData = (value) => JSON.stringify(value).replaceAll('<', '\\u003c')

export function viewerCode() {
  return ['history', 'quality', 'impact', 'architecture', 'evolution', 'source', 'viewer']
    .map((name) => ui(name + '.js'))
    .join('\n')
}

export function reportShell(style, script) {
  const template = ui('index.html')
  const css = /<link\s+rel="stylesheet"\s+href="style\.css"\s*\/?>/
  const js = /<script\s+src="viewer\.js"\s*>\s*<\/script>/
  if (!css.test(template) || !js.test(template)) throw Error('缺少报告模板资源')
  return template.replace(css, () => style).replace(js, () => script)
}

export function offlineReport(repos) {
  return reportShell(
    '<style>' + ui('style.css') + '</style>',
    '<script type="application/json" id="data">' +
      scriptData(repos) +
      '</script><script type="module">' +
      viewerCode() +
      '</script>',
  )
}
