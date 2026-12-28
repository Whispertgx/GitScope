# GitScope

把 Git 仓库读成一份可以随身带走的 HTML 报告。点一条依赖看原文，沿调用链找回归测试，或选两次提交，看看架构从哪里开始变化。

**[在线体验](https://whispertgx.github.io/GitScope/)**　·　[对比三个仓库](https://whispertgx.github.io/GitScope/explore.html?view=compare)　·　[离线示例](https://whispertgx.github.io/GitScope/GitScope-offline.html)　·　[技术指南](docs/guide.md)　·　[版本记录](https://github.com/Whispertgx/GitScope/releases)

[![GitScope 追踪自己从 collectCalls 到命令行入口的影响路径](docs/impact.svg)](https://whispertgx.github.io/GitScope/explore.html?repo=gitscope&view=impact&file=src/calls.js&fn=collectCalls)

## 从一个问题开始

| 项目                                                                                                                       | 可以直接试的操作                                                                                   |
| -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| [GitScope](https://whispertgx.github.io/GitScope/explore.html?repo=gitscope&view=impact&file=src/calls.js&fn=collectCalls) | 改了 `collectCalls`，哪些地方需要复测？搜索 `cli.js`，点开一条最短调用路径，再看哪些测试经过这里。 |
| [FieldLab](https://whispertgx.github.io/GitScope/explore.html?repo=fieldlab&view=quality&file=project.js&fn=decode)        | `decode` 只有 34 行，圈复杂度为什么是 28？点第 24 行，看看 `if` 和 `\|\|` 分别贡献了什么。         |
| [WaveLink](https://whispertgx.github.io/GitScope/explore.html?repo=wavelink&view=evolution)                                | 从 4 个文件增长到 89 个，依赖发生了哪些变化？点两次提交，打开起点和终点的架构图。                  |

在首页按 `/`，输入 `wavelink ofdm_modulate` 并回车，就能看到 [Python 定义](https://whispertgx.github.io/GitScope/explore.html?repo=wavelink&view=source&file=src%2Fwavelink%2Fbaseband.py&fn=ofdm_modulate&line=34)。想查代码里的字符串，切到「源码正文」。输入行号可以跨段跳转，在线版地址栏会保留位置。

## 在本机试一遍

需要 Git、Node.js 22+ 和 npm。分析带 Python 源码的提交还需要 Python 3.10+。不必安装目标项目的依赖。

```sh
git clone https://github.com/Whispertgx/GitScope.git
cd GitScope
npm ci --ignore-scripts
node src/cli.js .
```

双击 `dist/index.html`，第一份报告分析的是 GitScope 自己。也可以传入其他本地仓库。

```sh
# 不收录历史，单独保存这份报告
node src/cli.js --history 0 --output dist/current.html .

# 同时查看两个仓库，沿各自的第一父提交回溯
node src/cli.js --history 150 . ../FieldLab
```

默认写入并覆盖 `dist/index.html`，指定 `--output` 时只创建新文件。默认回看 100 次提交，最多 500 次。工作区未提交的修改不进入报告。

**分享前先检查内容。** 报告内含源码，开启历史后还可能包含已删除的代码、提交标题和作者姓名。只想体验工具，可以在[首页](https://whispertgx.github.io/GitScope/)底部下载三个公开项目的离线报告。

## 分析结果怎么读

- **源码与架构**　文件图保留直接依赖，调用图追到具体定义。展开目录、拖动节点，可以导出当前布局的 SVG。
- **质量与影响**　逐行核对分支和短路运算，查看循环依赖组。以函数、文件或提交为起点反查调用方，导出带路径和测试文件的 JSON。
- **历史与对比**　追踪改名，比较任意两个已收录端点。文件依赖按有向文件对去重，同一文件中的四处导入可能只画一条线。

![WaveLink 前 28 次主线提交的文件依赖趋势，从 3 条到 346 条](docs/evolution.svg)

图中截止到 `adcd1c7`。在线示例多收录了 4 次提交，到 [`c1da039`](https://github.com/Whispertgx/wavelink/tree/c1da039816b0e5e307eb53b489dcac9e575d94a2) 共有 359 条依赖、597 处引用。

GitScope 解析 Python、JavaScript、TypeScript、JSX、TSX 和 HTML，也显示 CSS 源码。动态分派、运行时拼出的路径、构建别名和 CSS 内部依赖可能缺失。索引说明会列出解析提示。影响路径适合挑选测试，运行时行为仍要靠测试确认。

[分析方法与边界](docs/guide.md#解析范围) · [性能测量](docs/guide.md#性能测量) · [本地构建在线版](docs/guide.md#在线版怎么更新) · [运行测试](docs/guide.md#数据与测试)
